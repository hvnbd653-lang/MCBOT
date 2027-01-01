'use strict'
// MCBOT — simple AFK Minecraft bot for HavenCraft, controlled from Discord.
//
// The bot just stands AFK in game. No PvP and no
// anti-AFK (HavenCraft has no AFK kick). It reconnects automatically if
// the connection drops (internet error, kick, server restart) and keeps
// retrying until it is back in game.
//
// Discord control (private server, no user allowlist):
//   - Single main channel: bot-panel. ALL in-game chat/server relay
//     goes there Madara-style: player chat as "<PlayerName> message"
//     (no rank/team tags), server lines as readable text. Relayed
//     text never pings anyone. Status/login events and shard
//     withdraw events also post there.
//   - Plain text typed in bot-panel goes to in-game chat exactly as
//     typed, so "/rtp" (or any slash command) runs as an in-game
//     command.
//   - Special commands in bot-panel: !p / playerlist and !s / status
//     image cards (status also shows the bot's inventory; cards
//     auto-delete after 1 minute), /logout (or !logout) to leave the
//     Minecraft server and stay offline — hosting and Discord stay
//     online, no auto-reconnect — and /login (or !login) to join
//     again (AuthMe login, AFK and the midnight shard schedule
//     resume). While logged out, other panel messages just get a
//     short "bot is offline" reply.
//   - general receives ONLY one specific message: the shard-withdraw
//     line when /shard withdraw 500 is sent. No chat, no status, no
//     balance checks go there. The general channel gets nothing.
//   - Auto shard withdraw: every day at 00:00 Asia/Dhaka the bot
//     withdraws twice — /shard withdraw 500, waits ~10 seconds, then
//     /shard withdraw 500 again (total 1000, the daily limit). No
//     balance checks. Starting after midnight never withdraws
//     immediately; it waits for the next midnight and logs the next
//     withdraw time in bot-panel on startup. If the server replies
//     limit / insufficient / error, it stops for that night.
//
// Configuration comes from environment variables (Railway Variables):
//   MC_USER            — Minecraft username the bot joins with
//   MC_LOGIN_CMD       — full AuthMe login command, e.g. "/login <password>"
//   DISCORD_TOKEN      — Discord bot token
//   PANEL_CHANNEL_ID   — Discord bot-panel channel ID (the one main
//                        channel: relay + control + cards + status)
//   LOG_CHANNEL_ID     — Discord general channel ID (shard-withdraw
//                        line only, nothing else)
//   GENERAL_CHANNEL_ID — kept for compatibility, no longer used
// plus PORT if the host provides one (health server). No secrets in code.

const mineflayer = require('mineflayer')
const http = require('http')
const {
  parsePanelCommand,
  relayDecision
} = require('./lib/panel-commands')
const {
  isShardLimitMessage,
  shardWithdrawAllowance,
  recordShardWithdraw,
  msUntilNextDhakaMidnight,
  nextDhakaMidnight,
  SHARD_WITHDRAW_CMD,
  SHARD_MAX_WITHDRAWS_PER_DAY,
  SHARD_WITHDRAW_GAP_MS
} = require('./lib/shards')
const { buildRelayMessage } = require('./lib/relay-format')
const {
  PANEL_CHANNEL_ID,
  LOG_CHANNEL_ID,
  GENERAL_CHANNEL_ID,
  shardWithdrawLogLine
} = require('./lib/channels')
const { createMissionRunner } = require('./lib/sabbir_mission-runner');

// ------------------------------------------------------------- config
const MC_HOST = 'mc.hvnbd.net'
const MC_PORT = 2566
const MC_VERSION = '1.20.1'
const VIEW_DISTANCE = 2
const CARD_MAX_PLAYERS = 50

const env = {
  username: (process.env.MC_USER || '').trim(),
  loginCommand: (process.env.MC_LOGIN_CMD || '').trim(),
  discordToken: (process.env.DISCORD_TOKEN || '').trim(),
  generalChannelId: (process.env.GENERAL_CHANNEL_ID || GENERAL_CHANNEL_ID).trim(),
  panelChannelId: (process.env.PANEL_CHANNEL_ID || PANEL_CHANNEL_ID).trim(),
  logChannelId: (process.env.LOG_CHANNEL_ID || LOG_CHANNEL_ID).trim()
}
const missingEnv = []
if (!env.username) missingEnv.push('MC_USER')
if (!env.loginCommand) missingEnv.push('MC_LOGIN_CMD')
if (!env.discordToken) missingEnv.push('DISCORD_TOKEN')
if (!env.generalChannelId) missingEnv.push('GENERAL_CHANNEL_ID')
if (!env.panelChannelId) missingEnv.push('PANEL_CHANNEL_ID')
if (!env.logChannelId) missingEnv.push('LOG_CHANNEL_ID')

function log (msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`)
}

if (missingEnv.length) {
  log(`CONFIG ERROR: missing environment variable(s): ${missingEnv.join(', ')}. ` +
    'Set them in Railway (Variables tab) and redeploy. ' +
    'The health server stays up so the problem is visible; the bot will not crash-loop.')
} else {
  log(`Config OK: joining ${MC_HOST}:${MC_PORT} as ${env.username}, bot-panel channel ${env.panelChannelId} (main), general channel ${env.logChannelId} (shard-withdraw line only).`)
}

// Health server: if the host provides a PORT (Railway does), answer HTTP
// on it so the service looks alive.
if (process.env.PORT) {
  const healthPort = parseInt(process.env.PORT, 10)
  http
    .createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      if (missingEnv.length) {
        res.end(`MCBOT is running but configuration is incomplete: missing ${missingEnv.join(', ')}.`)
      } else {
        res.end('MCBOT is running.')
      }
    })
    .listen(healthPort, () => log(`Health server listening on port ${healthPort}.`))
} else if (missingEnv.length) {
  // No PORT and incomplete config: stay alive quietly instead of exiting
  // into a crash-loop.
  setInterval(() => {}, 60 * 60 * 1000)
}

let discordClient = null
let discordChannel = null // bot-panel, the single main channel
let discordLogChannel = null // general, shard-withdraw line only

// general gets ONLY the shard-withdraw line (see doWithdraw).
// Nothing else may call this.
function sendToBotLogs (text) {
  if (!discordLogChannel) return
  discordLogChannel.send(sanitize(String(text)).slice(0, 1900)).catch(() => {})
}

// Console log + bot-panel, for bot status/login events.
function statusLog (msg) {
  log(msg)
  sendToDiscord(sanitize(msg))
}

let failCount = 0
let bot = null
let loggedOut = false // true after panel /logout: stay offline, no auto-reconnect
let lastLogoutAt = 0
let spawnWatchdogTimer = null // forces a reconnect if a connection hangs before spawn
let reconnectScheduled = false // prevents double-scheduling when kick+end fire together
let lastLoginSent = 0

// Track messages the bot itself sends, so the relay doesn't echo them back.
let lastBotSay = { text: '', at: 0 }
function botSay (text) {
  lastBotSay = { text: String(text), at: Date.now() }
  bot.chat(text)
}

function sendLogin () {
  if (!env.loginCommand) {
    log('Cannot login: MC_LOGIN_CMD secret is not set!')
    return
  }
  const now = Date.now()
  if (now - lastLoginSent < 10000) return // don't spam
  lastLoginSent = now
  try {
    botSay(env.loginCommand)
    statusLog('Sent login command.')
  } catch (e) { statusLog('Login chat failed: ' + e.message) }
}

/* ---------- auto shard withdraw ---------- */
// Rafi's rule: every day at 00:00 Asia/Dhaka, withdraw twice —
// "/shard withdraw 500", wait ~10 seconds, "/shard withdraw 500"
// again (total 1000, the daily limit). No balance checks. A bot that
// starts after midnight does NOT withdraw immediately; it waits for
// the next midnight. Each withdraw posts the update line to general
// (the only message general ever receives) and a short line in
// bot-panel. If the server replies limit / insufficient / error
// shortly after a withdraw, the bot stops for that night (the second
// withdraw is cancelled) and logs it in bot-panel. Only system/server
// messages in the short window after a withdraw count, so ordinary
// player chat mentioning shards can never trigger this.
const SHARD_RESPONSE_WINDOW_MS = 30000 // limit-message watch after a withdraw

let shardMidnightTimer = null
let shardSecondTimer = null
let shardNightActive = false // between the two midnight withdraws
let shardStoppedTonight = false
let shardLastWithdrawAt = 0
let shardWithdrawState = { date: '', count: 0 } // attempted withdraws today

function shardToday () {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date())
  } catch (e) {
    return new Date().toISOString().slice(0, 10)
  }
}

function shardLog (msg) {
  log('Shards: ' + msg)
  // Shard events go to bot-panel only, never general (the withdraw
  // line itself is the one exception, sent separately below).
  try {
    sendToDiscord(sanitize('💎 ' + msg))
  } catch (e) { /* console log above is enough */ }
}

function clearShardTimers () {
  if (shardMidnightTimer) { clearTimeout(shardMidnightTimer); shardMidnightTimer = null }
  if (shardSecondTimer) { clearTimeout(shardSecondTimer); shardSecondTimer = null }
  shardNightActive = false
}

function scheduleShardWithdraw () {
  clearShardTimers()
  const next = nextDhakaMidnight()
  const when = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka', dateStyle: 'medium', timeStyle: 'short'
  }).format(next)
  shardLog('next auto withdraw at 00:00 Asia/Dhaka (' + when + ') — 2 x ' +
    SHARD_WITHDRAW_CMD + '.')
  shardMidnightTimer = setTimeout(runShardWithdrawNight, msUntilNextDhakaMidnight())
}

function doShardWithdraw () {
  if (loggedOut) {
    shardLog('midnight withdraw skipped: bot is logged out (send /login in bot-panel to join again).')
    return false
  }
  if (!bot || !bot.entity) {
    shardLog('midnight withdraw skipped: bot is not in game.')
    return false
  }
  if (!shardWithdrawAllowance(shardWithdrawState, shardToday()).allowed) {
    shardLog('already withdrew ' + SHARD_MAX_WITHDRAWS_PER_DAY +
      ' times today (daily limit 1000), stopping for tonight.')
    return false
  }
  shardWithdrawState = recordShardWithdraw(shardWithdrawState, shardToday())
  shardLastWithdrawAt = Date.now()
  try {
    botSay(SHARD_WITHDRAW_CMD)
  } catch (e) {
    shardLog('withdraw failed to send: ' + e.message + ', stopping for tonight.')
    return false
  }
  // Update line to general only, plus a short line in bot-panel.
  const withdrawLine = shardWithdrawLogLine(
    shardWithdrawState.count, SHARD_MAX_WITHDRAWS_PER_DAY)
  log('Shards: ' + withdrawLine)
  sendToDiscord(withdrawLine)
  sendToBotLogs(withdrawLine)
  return true
}

function runShardWithdrawNight () {
  shardMidnightTimer = null
  shardStoppedTonight = false
  shardLog('midnight (Asia/Dhaka) — starting auto withdraw, 2 x ' +
    SHARD_WITHDRAW_CMD + '.')
  shardNightActive = true
  const firstSent = doShardWithdraw()
  if (firstSent && !shardStoppedTonight) {
    shardSecondTimer = setTimeout(() => {
      shardSecondTimer = null
      if (!shardStoppedTonight) doShardWithdraw()
      shardNightActive = false
      scheduleShardWithdraw()
    }, SHARD_WITHDRAW_GAP_MS)
  } else {
    shardNightActive = false
    scheduleShardWithdraw()
  }
}

// Called for every raw server message. senderName is the resolved
// player name when the message came from a player; limit/error
// responses are system messages, so player chat is ignored here.
function handleShardMessage (text, senderName) {
  if (senderName) return
  if (!shardLastWithdrawAt) return
  if (Date.now() - shardLastWithdrawAt > SHARD_RESPONSE_WINDOW_MS) return
  if (!isShardLimitMessage(text)) return
  shardStoppedTonight = true
  if (shardSecondTimer) { clearTimeout(shardSecondTimer); shardSecondTimer = null }
  shardLog('server says limit / insufficient / error, stopping for tonight: ' +
    String(text).slice(0, 160))
  if (shardNightActive) {
    shardNightActive = false
    scheduleShardWithdraw()
  }
}

function startBot () {
  if (loggedOut) {
    log('Minecraft connection not started: bot is logged out (panel /login joins again).')
    return
  }
  if (bot) {
    // Already connected/connecting (e.g. a reconnect timer firing
    // right after a panel /login) — never run two bots at once.
    log('Minecraft connection not started: a bot instance already exists.')
    return
  }
  if (!env.username || !env.loginCommand) {
    log('Minecraft connection not started: MC_USER and/or MC_LOGIN_CMD missing.')
    return
  }
  log(`Connecting as ${env.username} to ${MC_HOST}:${MC_PORT} (fails so far: ${failCount})`)
  bot = mineflayer.createBot({
    host: MC_HOST,
    port: MC_PORT,
    username: env.username,
    version: MC_VERSION,
    // Chunk view distance 2: the bot asks the server for only 2 chunks
    // around itself, which cuts chunk + entity traffic a lot.
    viewDistance: VIEW_DISTANCE
  })

  // Spawn watchdog: a connection can hang silently — no spawn, no error, no
  // kick (seen before with Madara) — and the event-based
  // reconnect would never fire. If this bot has not spawned within 90s,
  // force a reconnect.
  const thisBot = bot
  if (spawnWatchdogTimer) clearTimeout(spawnWatchdogTimer)
  spawnWatchdogTimer = setTimeout(() => {
    if (bot === thisBot) {
      log('Spawn watchdog: not spawned after 90s, forcing a reconnect.')
      scheduleReconnect()
    }
  }, 90000)

  bot.on('spawn', () => {
    if (spawnWatchdogTimer) { clearTimeout(spawnWatchdogTimer); spawnWatchdogTimer = null }
    statusLog(`Spawned. Server version: ${bot.version}`)
    failCount = 0
    lastLoginSent = 0
    setTimeout(sendLogin, 4000)
    // retry login a few times in case the auth plugin was slow
    setTimeout(sendLogin, 12000)
    setTimeout(sendLogin, 25000)
    scheduleShardWithdraw()
  })

  bot.on('chat', (username, message) => {
    if (username === bot.username) return
    // AuthMe-style prompt -> send login right away.
    if (/\/login|please login|log in/i.test(message)) {
      log('Server asked for login, sending command...')
      setTimeout(sendLogin, 1500)
    }
  })


  // Raw-message fallback: some servers use custom chat formats that
  // mineflayer's 'chat' event doesn't parse. This keeps the login-prompt
  // detection and the Discord relay working on those servers too.
  // Private messages to the bot are dropped silently — never relayed
  // as public chat, and there are no in-game /msg commands.
  bot.on('messagestr', (msgStr, _pos, _orig, sender) => {
    try {
      const s = (msgStr || '').trim()
      if (!s) return
      const senderName = nameForSender(sender)
      // skip the bot's own messages
      if (senderName === env.username) return
      // Auto shard withdraw: watch for limit/insufficient/error replies.
      // The line still relays to Discord below as usual.
      handleShardMessage(s, senderName)
      // Whisper vs relay vs skip — see relayDecision. Server/system
      // lines in square brackets ("[Server] ...") relay to Discord,
      // and so do lines mentioning the bot's username; only the echo
      // of the bot's own say and the login command are dropped.
      const decision = relayDecision(s, {
        meName: env.username,
        allowlist: [],
        loginCommand: env.loginCommand,
        lastBotSayText: lastBotSay.text,
        lastBotSayAt: lastBotSay.at
      })
      if (decision.action === 'skip') return
      if (decision.action === 'whisper') return // private messages are never relayed
      // AuthMe rejected the login -> log it.
      if (/wrong password|incorrect password|not registered|login failed/i.test(s)) {
        statusLog('AuthMe says the login failed (wrong password?). Check the MC_LOGIN_CMD secret.')
      }
      // login prompt fallback
      if (/\/login|please login|log in/i.test(s)) {
        log('Server asked for login (raw), sending command...')
        setTimeout(sendLogin, 1500)
      }
      // relay -> Discord Madara-style: "<PlayerName> message" with no
      // rank/team tags and no mention ping for anyone.
      const relay = buildRelayMessage(s, senderName)
      sendToDiscord(relay.content)
    } catch (e) { /* ignore */ }
  })

  // A shard command may open a GUI; close any window that opens
  // during the midnight withdraw so the bot stays AFK.
  bot.on('windowOpen', (window) => {
    if (shardNightActive) {
      try { bot.closeWindow(window) } catch (e) { /* ignore */ }
    }
  })

  bot.on('kicked', (reason) => {
    if (loggedOut) { log('Kicked after panel /logout, staying offline.'); return }
    statusLog('KICKED: ' + JSON.stringify(reason).slice(0, 300))
    scheduleReconnect()
  })

  bot.on('error', (err) => log('ERROR: ' + err.message))
  bot.on('end', () => {
    if (loggedOut) { log('Connection ended after panel /logout, staying offline.'); return }
    statusLog('Connection ended.')
    scheduleReconnect()
  })
}

/* ---------- reconnect logic ---------- */
function scheduleReconnect () {
  if (loggedOut) {
    // Panel /logout: hosting and Discord stay online, the bot stays
    // out of the game. No auto-reconnect. The midnight shard timer
    // is left running so a logged-out midnight is logged as skipped.
    if (spawnWatchdogTimer) { clearTimeout(spawnWatchdogTimer); spawnWatchdogTimer = null }
    bot = null
    return
  }
  if (reconnectScheduled) return // kick+end (or the watchdog) can race here
  if (!env.username || !env.loginCommand) return // nothing to reconnect
  reconnectScheduled = true
  clearShardTimers()
  try { if (bot) bot.quit() } catch (e) {}
  bot = null
  failCount++
  // Retry ladder (same as Madara): 5s, 10s, 30s, 1m, then every 5 minutes.
  const RETRY_LADDER_MS = [5000, 10000, 30000, 60000, 300000]
  const delay = RETRY_LADDER_MS[Math.min(failCount, RETRY_LADDER_MS.length) - 1]
  statusLog(`Reconnecting in ${delay / 1000}s ... (consecutive fails: ${failCount})`)
  setTimeout(() => { reconnectScheduled = false; startBot() }, delay)
}

/* ---------- panel /logout + /login ---------- */
// /logout: quit the Minecraft server and stay offline. Hosting and
// Discord stay online; nothing auto-reconnects. This frees the
// account so it can be used from a launcher; /login joins again.
function logoutBot () {
  if (loggedOut) {
    sendToDiscord('Bot is already logged out. Send /login to join again.')
    return
  }
  loggedOut = true
  lastLogoutAt = Date.now()
  reconnectScheduled = false
  if (spawnWatchdogTimer) { clearTimeout(spawnWatchdogTimer); spawnWatchdogTimer = null }
  const old = bot
  bot = null
  try { if (old) old.quit('Logged out from Discord panel') } catch (e) { /* already gone */ }
  // Keep the midnight shard schedule alive so a logged-out midnight
  // is skipped and logged in the panel instead of silently missed.
  if (!shardMidnightTimer && !shardNightActive) scheduleShardWithdraw()
  statusLog('Bot logged out. Send /login to join again.')
}

// /login: join the server again. Spawn handling sends the AuthMe
// login, AFK resumes and the midnight shard schedule is re-armed.
function loginBot () {
  if (!loggedOut) {
    sendToDiscord(bot && bot.entity
      ? 'Bot is already logged in.'
      : 'Bot is already joining, give it a moment.')
    return
  }
  loggedOut = false
  failCount = 0
  reconnectScheduled = false
  statusLog('Logging in again...')
  // Give the old session a moment to clear so the server does not
  // see a duplicate login right after a /logout.
  const wait = Math.max(0, 2000 - (Date.now() - lastLogoutAt))
  if (wait > 0) setTimeout(startBot, wait)
  else startBot()
}

/* ---------- Discord bridge (single main channel: #bot-panel) ---------- */

function sanitize (s) {
  return String(s).replace(/@/g, '@\u200b') // stop @everyone / @here pings
}
function sendToDiscord (text) {
  // Everything relays to bot-panel only — in-game chat/server lines,
  // status/login events and shard withdraw events. general
  // receives none of this. Relayed text never pings anyone.
  if (!discordChannel) return
  const payload = {
    content: String(text).slice(0, 1900),
    allowedMentions: { parse: [] }
  }
  discordChannel.send(payload).catch(() => {})
}

// Resolve a chat packet sender UUID -> player name via the tab list.
function nameForSender (sender) {
  if (!sender || !bot || !bot.players) return null
  const su = String(sender).toLowerCase().replace(/-/g, '')
  if (!su) return null
  for (const name of Object.keys(bot.players)) {
    const p = bot.players[name]
    const pu = String((p && p.uuid) || '').toLowerCase().replace(/-/g, '')
    if (pu && pu === su) return name
  }
  return null
}

/* ---------- panel info cards (Madara design) ---------- */
// Designed Playerlist + Status cards: rendered as PNG images in the
// HavenCraft purple style. Heads come from mc-heads (Java skins;
// Bedrock/unknown players get its default Steve face). Any failure
// anywhere falls back to the text versions. Both cards auto-delete after
// 1 minute — a reply to a deleted card gets a mention notice (see the
// panel handler). The Status card shows the bot's own position, standing
// block, HEALTH + HUNGER, nearby players/entities, and — only on this
// bot — its INVENTORY contents.
const CARD_DELETE_MS = 60 * 1000 // cards disappear 1 minute after posting
const headCache = new Map()
const deletedCardIds = new Map() // card message id -> deletion time (for reply notices)
let sharpModule // undefined = not tried yet, null = unavailable

function setupCardFonts () {
  try {
    const fs = require('fs')
    const os = require('os')
    const path = require('path')
    const dir = path.join(__dirname, 'fonts')
    // Fonts ship embedded (lib/fonts-data.js) so the repo stays text-only;
    // write them out once, then point fontconfig at the folder.
    const embedded = require('./lib/fonts-data')
    fs.mkdirSync(dir, { recursive: true })
    for (const [name, b64] of Object.entries(embedded)) {
      const file = path.join(dir, name)
      if (!fs.existsSync(file)) fs.writeFileSync(file, Buffer.from(b64, 'base64'))
    }
    const conf = path.join(os.tmpdir(), 'mcbot-fonts.conf')
    fs.writeFileSync(
      conf,
      `<?xml version="1.0"?><fontconfig><dir>${dir}</dir><cachedir>${os.tmpdir()}</cachedir></fontconfig>`
    )
    process.env.FONTCONFIG_FILE = conf
  } catch (_) {
    /* system fonts are fine too */
  }
}

function loadSharp () {
  if (sharpModule !== undefined) return sharpModule
  try {
    setupCardFonts()
    sharpModule = require('sharp')
  } catch (_) {
    sharpModule = null
  }
  return sharpModule
}

async function fetchHeadBase64 (name) {
  if (headCache.has(name)) return headCache.get(name)
  // Try several head services in order so the card shows the player's
  // Minecraft face; the letter tile is only the last resort. Bedrock
  // names carry a dot prefix (.Rafi_PRX) — also try without the dot.
  const variants = name.startsWith('.') ? [name, name.slice(1)] : [name]
  const sources = [
    (n) => 'https://mc-heads.net/avatar/' + encodeURIComponent(n) + '/100',
    (n) => 'https://crafthead.net/avatar/' + encodeURIComponent(n) + '/100',
    (n) => 'https://minotar.net/helm/' + encodeURIComponent(n) + '/100.png'
  ]
  let out = null
  outer:
  for (const variant of variants) {
    for (const source of sources) {
      try {
        const ctrl = new AbortController()
        const t = setTimeout(() => ctrl.abort(), 2500)
        const res = await fetch(source(variant), { signal: ctrl.signal })
        clearTimeout(t)
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer())
          if (buf.length > 100) {
            out = buf.toString('base64')
            break outer
          }
        }
      } catch (_) {
        /* try the next source */
      }
    }
  }
  headCache.set(name, out)
  return out
}

function cardPingColor (ping) {
  if (ping === null) return '#9ca3af'
  if (ping < 50) return '#4ade80'
  if (ping < 120) return '#fbbf24'
  return '#f87171'
}

function xmlEsc (s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Delete a card message 1 minute after it was posted, and remember its id
// so a later reply to it can be answered with the auto-delete notice.
function scheduleCardDelete (sentMsg) {
  if (!sentMsg || !sentMsg.id) return
  setTimeout(() => {
    sentMsg.delete().then(() => {
      deletedCardIds.set(sentMsg.id, Date.now())
      const cutoff = Date.now() - 60 * 60 * 1000
      for (const [id, at] of deletedCardIds) if (at < cutoff) deletedCardIds.delete(id)
    }).catch(() => {})
  }, CARD_DELETE_MS)
}

async function buildPlayerlistCard (players) {
  const sharp = loadSharp()
  if (!sharp) return null
  const W = 1280
  const PAD = 36
  const GAP = 16
  const CELL_W = (W - PAD * 2 - GAP) / 2
  const CELL_H = 78
  const GRID_Y = 100
  const rows = Math.max(1, Math.ceil(players.length / 2))
  const H = GRID_Y + rows * CELL_H + (rows - 1) * GAP + 30
  const heads = await Promise.all(players.map((p) => fetchHeadBase64(p.name)))
  const tileColors = ['#4c1d95', '#6d28d9', '#7c3aed', '#831843', '#581c87', '#701a75', '#5b21b6', '#9333ea']

  let cells = ''
  players.forEach((p, i) => {
    const x = PAD + (i % 2) * (CELL_W + GAP)
    const y = GRID_Y + Math.floor(i / 2) * (CELL_H + GAP)
    const pc = cardPingColor(p.ping)
    const pingText = p.ping === null ? '? ping' : `${p.ping} ping`
    const head = heads[i]
      ? `<clipPath id="hc${i}"><rect x="${x + 13}" y="${y + 13}" width="52" height="52" rx="10"/></clipPath><image x="${x + 13}" y="${y + 13}" width="52" height="52" clip-path="url(#hc${i})" href="data:image/png;base64,${heads[i]}"/>`
      : `<rect x="${x + 13}" y="${y + 13}" width="52" height="52" rx="10" fill="${tileColors[i % tileColors.length]}"/><text x="${x + 39}" y="${y + 51}" font-family="Poppins" font-weight="700" font-size="26" fill="#ffffff" text-anchor="middle">${xmlEsc(p.name[0].toUpperCase())}</text>`
    cells += `
    <g>
      <rect x="${x}" y="${y}" width="${CELL_W}" height="${CELL_H}" rx="16" fill="#12121f" stroke="#26263f"/>
      ${head}
      <text x="${x + 82}" y="${y + 50}" font-family="Poppins" font-weight="600" font-size="25" fill="#f4f4fa">${xmlEsc(p.name)}</text>
      <text x="${x + CELL_W - 24}" y="${y + 50}" font-family="Poppins" font-weight="600" font-size="23" fill="${pc}" text-anchor="end">${pingText}</text>
    </g>`
  })

  const badgeText = `${players.length} / ${CARD_MAX_PLAYERS}`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect x="2" y="2" width="${W - 4}" height="${H - 4}" rx="26" fill="#0a0a15" stroke="#3b2d5c" stroke-width="2"/>
  <text x="${PAD}" y="60" font-family="Poppins" font-weight="700" font-size="40" fill="#ffffff">Online Players</text>
  <rect x="${W - PAD - 132}" y="24" width="132" height="46" rx="23" fill="none" stroke="#22c55e" stroke-width="2"/>
  <text x="${W - PAD - 66}" y="57" font-family="Poppins" font-weight="600" font-size="24" fill="#4ade80" text-anchor="middle">${badgeText}</text>
  ${cells}
</svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

// One chip-grid section (Nearby Entities / Inventory) for the status card.
// pairs = [[name, count], ...]. Returns { svg, height } where height is
// the vertical space the section occupies starting at y.
function statusChipSection (title, pairs, emptyText, y, W, PAD) {
  const COLS = 3
  const GAP = 14
  const CHIP_W = (W - PAD * 2 - (COLS - 1) * GAP) / COLS
  const CHIP_H = 58
  const MAX_CHIPS = 18
  const shown = pairs.slice(0, MAX_CHIPS)
  const extra = pairs.length - shown.length
  let svg = `
  <rect x="${PAD}" y="${y}" width="7" height="26" rx="3" fill="#a855f7"/>
  <text x="${PAD + 18}" y="${y + 22}" font-family="Poppins" font-weight="700" font-size="23" fill="#ffffff">${xmlEsc(title)}</text>`
  if (!pairs.length) {
    svg += `
  <text x="${W - PAD}" y="${y + 22}" font-family="Poppins" font-weight="500" font-size="18" fill="#8f8fb0" text-anchor="end">${xmlEsc(emptyText)}</text>`
    return { svg, height: 34 }
  }
  const note = extra > 0 ? `${pairs.length} types (+${extra} more)` : `${pairs.length} types`
  svg += `
  <text x="${W - PAD}" y="${y + 22}" font-family="Poppins" font-weight="500" font-size="18" fill="#8f8fb0" text-anchor="end">${note}</text>`
  const gridY = y + 34
  shown.forEach(([name, count], i) => {
    const cx = PAD + (i % COLS) * (CHIP_W + GAP)
    const cy = gridY + Math.floor(i / COLS) * (CHIP_H + GAP)
    const countText = `${count}x`
    const pillW = Math.max(56, countText.length * 13 + 26)
    const label = name.length > 24 ? name.slice(0, 23) + '…' : name
    svg += `
      <g>
        <rect x="${cx}" y="${cy}" width="${CHIP_W}" height="${CHIP_H}" rx="14" fill="#12121f" stroke="#26263f"/>
        <text x="${cx + 18}" y="${cy + 37}" font-family="Poppins" font-weight="500" font-size="20" fill="#f4f4fa">${xmlEsc(label)}</text>
        <rect x="${cx + CHIP_W - 18 - pillW}" y="${cy + 14}" width="${pillW}" height="30" rx="15" fill="#3b1470"/>
        <text x="${cx + CHIP_W - 18 - pillW / 2}" y="${cy + 36}" font-family="Poppins" font-weight="700" font-size="17" fill="#d8b4fe" text-anchor="middle">${countText}</text>
      </g>`
  })
  const rows = Math.ceil(shown.length / COLS)
  return { svg, height: 34 + rows * CHIP_H + (rows - 1) * GAP }
}

// Status card: same style as the Playerlist card. HEALTH + HUNGER are the
// BOT's own values. INVENTORY section is this bot's addition.
async function buildStatusCard ({ position, block, health, food, nearbyPlayers, entities, inventory }) {
  const sharp = loadSharp()
  if (!sharp) return null
  const W = 1280
  const PAD = 36
  const panelW = (W - PAD * 2 - 16) / 2
  const playersJoined = nearbyPlayers.length ? nearbyPlayers.join(', ') : 'None nearby'
  const playersText = playersJoined.length > 90 ? playersJoined.slice(0, 90) + '…' : playersJoined
  const healthText = health === null || health === undefined ? '—' : `${health} / 20`
  const foodText = food === null || food === undefined ? '—' : `${food} / 20`

  const entitiesSection = statusChipSection('Nearby Entities', entities, 'None nearby', 378, W, PAD)
  const inventoryY = 378 + entitiesSection.height + 26
  const inventorySection = statusChipSection('Inventory', inventory || [], 'Empty', inventoryY, W, PAD)
  const H = inventoryY + inventorySection.height + 32

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect x="2" y="2" width="${W - 4}" height="${H - 4}" rx="26" fill="#0a0a15" stroke="#3b2d5c" stroke-width="2"/>
  <text x="${PAD}" y="60" font-family="Poppins" font-weight="700" font-size="40" fill="#ffffff">Status</text>
  <rect x="${W - PAD - 168}" y="24" width="168" height="46" rx="23" fill="none" stroke="#22c55e" stroke-width="2"/>
  <circle cx="${W - PAD - 140}" cy="47" r="6" fill="#4ade80"/>
  <text x="${W - PAD - 124}" y="56" font-family="Poppins" font-weight="600" font-size="21" fill="#4ade80">In Game</text>
  <rect x="${PAD}" y="92" width="${panelW}" height="98" rx="16" fill="#12121f" stroke="#26263f"/>
  <text x="${PAD + 22}" y="126" font-family="Poppins" font-weight="600" font-size="16" fill="#a78bfa" letter-spacing="3">POSITION</text>
  <text x="${PAD + 22}" y="168" font-family="Poppins" font-weight="600" font-size="31" fill="#f4f4fa">${xmlEsc(position)}</text>
  <rect x="${PAD + panelW + 16}" y="92" width="${panelW}" height="98" rx="16" fill="#12121f" stroke="#26263f"/>
  <text x="${PAD + panelW + 38}" y="126" font-family="Poppins" font-weight="600" font-size="16" fill="#a78bfa" letter-spacing="3">STANDING ON</text>
  <text x="${PAD + panelW + 38}" y="168" font-family="Poppins" font-weight="600" font-size="31" fill="#f4f4fa">${xmlEsc(block)}</text>
  <rect x="${PAD}" y="206" width="${panelW}" height="66" rx="16" fill="#12121f" stroke="#26263f"/>
  <text x="${PAD + 22}" y="232" font-family="Poppins" font-weight="600" font-size="15" fill="#f87171" letter-spacing="3">HEALTH</text>
  <text x="${PAD + 22}" y="262" font-family="Poppins" font-weight="600" font-size="25" fill="#f4f4fa">${xmlEsc(healthText)}</text>
  <rect x="${PAD + panelW + 16}" y="206" width="${panelW}" height="66" rx="16" fill="#12121f" stroke="#26263f"/>
  <text x="${PAD + panelW + 38}" y="232" font-family="Poppins" font-weight="600" font-size="15" fill="#fbbf24" letter-spacing="3">HUNGER</text>
  <text x="${PAD + panelW + 38}" y="262" font-family="Poppins" font-weight="600" font-size="25" fill="#f4f4fa">${xmlEsc(foodText)}</text>
  <rect x="${PAD}" y="288" width="${W - PAD * 2}" height="66" rx="16" fill="#12121f" stroke="#26263f"/>
  <text x="${PAD + 22}" y="329" font-family="Poppins" font-weight="600" font-size="16" fill="#a78bfa" letter-spacing="3">NEARBY PLAYERS</text>
  <text x="${PAD + 268}" y="330" font-family="Poppins" font-weight="500" font-size="22" fill="${nearbyPlayers.length ? '#f4f4fa' : '#8f8fb0'}">${xmlEsc(playersText)}</text>
  ${entitiesSection.svg}
  ${inventorySection.svg}
</svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

async function replyPlayerList (msg) {
  if (!bot || !bot.entity) {
    await msg.reply('MC bot is not connected right now, try again in a bit.').catch(() => {})
    return
  }
  // Every player in the tab list, no exclusions — including the bot itself.
  // A-Z order, case-insensitive.
  const names = Object.keys(bot.players || {}).sort((a, b) =>
    a.toLowerCase().localeCompare(b.toLowerCase())
  )
  const players = names.map((n) => {
    const p = bot.players[n]
    return { name: n, ping: p && typeof p.ping === 'number' ? p.ping : null }
  })
  // Designed image card first; the plain text list stays as the fallback.
  // Both forms auto-delete after 1 minute.
  try {
    const card = await buildPlayerlistCard(players)
    if (card) {
      const sent = await msg.reply({ files: [{ attachment: card, name: 'playerlist.png' }] })
      scheduleCardDelete(sent)
      log(`Discord playerlist card -> ${players.length} players.`)
      return
    }
  } catch (e) {
    log('Playerlist card failed, using text: ' + e.message)
  }
  const entries = players.map((p) => (p.ping === null ? `${p.name}-?ping` : `${p.name}-${p.ping}ping`))
  const text = entries.length
    ? `Online Players: ${entries.join(', ')}`
    : 'Online Players: N/A'
  const sentText = await msg.reply(text.slice(0, 1900)).catch(() => null)
  scheduleCardDelete(sentText)
  log(`Discord playerlist -> ${entries.length} players.`)
}

// 'iron_golem' -> 'Iron Golem', 'cobblestone' -> 'Cobblestone'.
function humanizeName (name) {
  return String(name || 'Unknown').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

// Aggregated inventory contents as [displayName, totalCount] pairs,
// biggest stacks first. Armor and offhand included.
function inventoryPairs () {
  const counts = {}
  if (bot && bot.inventory) {
    for (let slot = 5; slot <= 45; slot++) {
      const item = bot.inventory.slots[slot]
      if (!item) continue
      const key = humanizeName(item.name)
      counts[key] = (counts[key] || 0) + item.count
    }
  }
  return Object.keys(counts)
    .map((k) => [k, counts[k]])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

async function replyStatus (msg) {
  if (!bot || !bot.entity) {
    await msg.reply('MC bot is not connected right now, try again in a bit.').catch(() => {})
    return
  }
  // The status is the BOT's own: its position, health, hunger, inventory
  // and surroundings.
  const pos = bot.entity.position
  const x = Math.floor(pos.x); const y = Math.floor(pos.y); const z = Math.floor(pos.z)
  let blockName = 'Unknown'
  try {
    const b = bot.blockAt(pos.offset(0, -1, 0))
    if (b) blockName = b.displayName || b.name || 'Unknown'
  } catch (e) { /* keep Unknown */ }
  const health = typeof bot.health === 'number' ? Math.round(bot.health) : null
  const food = typeof bot.food === 'number' ? Math.round(bot.food) : null
  // 3D scan: 20 blocks in all directions, including above and below.
  const RADIUS = 20
  const nearbyPlayers = []
  const entityCounts = {}
  for (const e of Object.values(bot.entities || {})) {
    if (!e || !e.position) continue
    let d
    try { d = e.position.distanceTo(pos) } catch (err) { continue }
    if (d > RADIUS) continue
    if (e.type === 'player') {
      const un = e.username
      if (un && un !== bot.username) nearbyPlayers.push(un)
    } else {
      if (bot.entity && e.id === bot.entity.id) continue
      const key = humanizeName(e.name || 'Unknown')
      entityCounts[key] = (entityCounts[key] || 0) + 1
    }
  }
  nearbyPlayers.sort()
  const entityPairs = Object.keys(entityCounts).sort().map((k) => [k, entityCounts[k]])
  const invPairs = inventoryPairs()
  // Designed image card first; the plain text status stays as the fallback.
  // Both forms auto-delete after 1 minute.
  try {
    const card = await buildStatusCard({
      position: `${x} · ${y} · ${z}`,
      block: blockName,
      health,
      food,
      nearbyPlayers,
      entities: entityPairs,
      inventory: invPairs
    })
    if (card) {
      const sent = await msg.reply({ files: [{ attachment: card, name: 'status.png' }] })
      scheduleCardDelete(sent)
      log(`Discord status card -> bot at ${x} ${y} ${z}, HP ${health}, food ${food}, ${invPairs.length} inventory types.`)
      return
    }
  } catch (e) {
    log('Status card failed, using text: ' + e.message)
  }
  const entityList = entityPairs.map(([k, c]) => `${k} - ${c}x`)
  const invList = invPairs.map(([k, c]) => `${k} - ${c}x`)
  const lines = []
  lines.push(
    `Position: ${x} ${y} ${z}`,
    `Block: ${blockName}`,
    `Health: ${health === null ? 'N/A' : health + '/20'}`,
    `Hunger: ${food === null ? 'N/A' : food + '/20'}`,
    `Nearby Players: ${nearbyPlayers.length ? nearbyPlayers.join(', ') : 'N/A'}`,
    `Nearby Entities: ${entityList.length ? entityList.join(', ') : 'N/A'}`,
    `Inventory: ${invList.length ? invList.join(', ') : 'Empty'}`
  )
  const sentText = await msg.reply(lines.join('\n').slice(0, 1900)).catch(() => null)
  scheduleCardDelete(sentText)
  log(`Discord status -> bot at ${x} ${y} ${z}, ${invPairs.length} inventory types.`)
}

async function startDiscord () {
  if (!env.discordToken) {
    log('Discord bridge not started: DISCORD_TOKEN missing.')
    return
  }
  let Discord
  try {
    Discord = require('discord.js')
  } catch (e) {
    log('discord.js not installed, Discord bridge disabled.')
    return
  }
  discordClient = new Discord.Client({
    intents: [
      Discord.GatewayIntentBits.Guilds,
      Discord.GatewayIntentBits.GuildMessages,
      Discord.GatewayIntentBits.MessageContent
    ]
  })

  discordClient.on('ready', async () => {
    log(`Discord logged in as ${discordClient.user.tag}`)
    const guilds = [...discordClient.guilds.cache.values()]
    log('Discord guilds accessible: ' + (guilds.length
      ? guilds.map((g) => `${g.name} (${g.id})`).join(', ')
      : 'none — bot is not in any server yet'))
    const textChannels = [...discordClient.channels.cache.values()]
      .filter((c) => c && c.name)
      .slice(0, 50)
      .map((c) => `#${c.name} (${c.id})`)
    log('Discord channels accessible: ' + (textChannels.length ? textChannels.join(', ') : 'none'))
    const fetchChannel = async (label, id) => {
      try {
        const ch = await discordClient.channels.fetch(id)
        log(`Discord ${label} channel ready: #${ch.name || label} (${id})`)
        return ch
      } catch (e) {
        log(`Discord ${label} channel fetch failed (${id}): ${e.message}. ` +
          'Missing Access usually means this bot has not been invited to that ' +
          'server yet, or it lacks View Channel / Send Messages there. ' +
          'Invite the bot to the server and check channel permissions.')
        return null
      }
    }
    discordChannel = await fetchChannel('bot-panel', env.panelChannelId)
    discordLogChannel = await fetchChannel('general', env.logChannelId)
    if (discordChannel) {
      sendToDiscord('🟢 MCBOT bridge online.')
      sendToDiscord(sanitize(`🟢 Discord logged in as ${discordClient.user.tag}; guilds: ` +
        (guilds.length ? guilds.map((g) => g.name).join(', ') : 'none')))
    }
  })

  discordClient.on('messageCreate', async (msg) => {
    try {
      if (!msg || !msg.author || msg.author.bot) return
      if (msg.channelId !== env.panelChannelId) return // bot-panel is the only control channel
      // Reply to an auto-deleted card: tell the sender (with a mention)
      // that the card is gone, then keep processing their message.
      if (msg.reference && msg.reference.messageId && deletedCardIds.has(msg.reference.messageId)) {
        await msg.reply(`<@${msg.author.id}> That card was auto-deleted after 1 minute — send the command again for a fresh one.`).catch(() => {})
      }
      // NO user allowlist: the Discord server is private, anyone in
      // bot-panel may control the bot.
      const parsed = parsePanelCommand(msg.content)
      if (parsed.type === 'ignore') return
      if (parsed.type === 'login') {
        loginBot()
        return
      }
      if (loggedOut) {
        await msg.reply('Bot is offline. Send /login to join again.').catch(() => {})
        return
      }
      if (parsed.type === 'logout') {
        logoutBot()
        return
      }
      if (parsed.type === 'playerlist') {
        await replyPlayerList(msg)
        return
      }
      if (parsed.type === 'status') {
        await replyStatus(msg)
        return
      }
      if (parsed.type === 'unknown-command') {
        await msg.reply('Commands: !p / playerlist | !s / status | /logout (leave server, stay offline) | /login (join again) — anything else typed here goes straight to in-game chat (slash commands like /rtp run in game).').catch(() => {})
        return
      }
      // Plain message -> game chat exactly as typed (bridge). A leading
      // "/" therefore runs as an in-game command.
      if (parsed.type === 'relay') {
        if (!bot || !bot.entity) {
          await msg.reply('MC bot is not connected right now, try again in a bit.').catch(() => {})
          return
        }
        botSay(parsed.text)
        log(`Discord -> MC: ${parsed.text.slice(0, 80)}`)
        await msg.react('✅').catch(() => {})
      }
    } catch (e) {
      log('Discord message handler error: ' + e.message)
    }
  })

  discordClient.on('error', (e) => log('Discord ERROR: ' + (e && e.message)))
  try {
    await discordClient.login(env.discordToken)
  } catch (e) {
    log('Discord login failed: ' + e.message)
    discordClient = null
  }
}

process.on('uncaughtException', (err) => {
  log('UNCAUGHT: ' + err.message)
  scheduleReconnect()
})

// Graceful shutdown: just quit cleanly.
let sigtermHandled = false
process.on('SIGTERM', () => {
  if (sigtermHandled) return
  sigtermHandled = true
  log('SIGTERM received: shutting down.')
  try { if (bot) bot.quit('Shutting down') } catch (e) {}
  try { if (discordClient) discordClient.destroy() } catch (e) {}
  process.exit(0)
})

if (require.main === module) {
  startDiscord()
  startBot()
  const missions = createMissionRunner({ getBot: () => bot, isLoggedOut: () => loggedOut, username: 'SABBIR8790', log, notify: (msg) => sendToDiscord(msg) })
  missions.start()
}

// Test hooks (used by test/; harmless in production).
module.exports = {
  startBot,
  startDiscord,
  buildPlayerlistCard,
  buildStatusCard,
  isShardLimitMessage,
  getBot: () => bot
}
