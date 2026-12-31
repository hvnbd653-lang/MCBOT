'use strict'
// Command parsing + pure helpers for the MCBOT AFK bot.
//
// Pure functions only — no Discord, no mineflayer — so the whole command
// surface can be unit-tested without connecting anything (see
// test/logic.test.js). bot.js wires these to the real transports.
//
// The Discord channels have NO user allowlist (the server is private —
// anyone in the general/panel channels may use them). There are no
// in-game /msg commands; private messages to the bot are never relayed.

// ------------------------------------------------------- Discord panel
// Returns one of:
//   { type: 'playerlist' }         — playerlist / !p (card)
//   { type: 'status' }             — status / !s (card, with inventory)
//   { type: 'login' }              — /login or !login: join the server
//   { type: 'logout' }             — /logout or !logout: leave the server
//                                    and stay offline until /login
//   { type: 'relay', text }        — plain message -> game chat, exactly as
//                                    typed (so "/rtp" runs as an in-game
//                                    command); newlines collapsed to spaces
//                                    because one chat packet is one line
//   { type: 'unknown-command' }    — starts with ! but is not a known command
//   { type: 'ignore' }             — empty
function parsePanelCommand (raw) {
  const text = String(raw || '').trim()
  if (!text) return { type: 'ignore' }
  const low = text.toLowerCase().replace(/\s+/g, ' ')

  if (low === 'playerlist' || low === '!p') return { type: 'playerlist' }
  if (low === 'status' || low === '!s') return { type: 'status' }
  // Exact match only: "/login <password>" typed in the panel is still
  // relayed to the game as an AuthMe command, not treated as panel login.
  if (low === '/login' || low === '!login') return { type: 'login' }
  if (low === '/logout' || low === '!logout') return { type: 'logout' }
  if (low.startsWith('!')) return { type: 'unknown-command' }

  return { type: 'relay', text: text.replace(/\s*\n\s*/g, ' ').trim() }
}

// --------------------------------------------- private-message extraction
// Extract { sender, text } from a raw chat/system line that is a private
// message TO the bot, across the formats seen in the wild:
//   vanilla:            "Name whispers to you: text"
//   Essentials bracket: "[PlayerOne -> me] text"
//                       "[ADMIN PlayerOne -> me] text"        (rank-decorated sender)
//                       "[PlayerOne -> BotName] text"
//                       "[PlayerOne -> PRIME BotName] text"   (rank-decorated receiver)
//                       "[[ADMIN] PlayerOne -> me] text"      (nested rank brackets)
//   plain arrow:        "Name -> me: text"
//
// Carried over from the Madara build: the sender is resolved by (1) finding
// an allowlisted username inside the sender segment (case-insensitive,
// name-boundary aware, leading dot preserved), else (2) the last
// username-shaped token in the segment, leading dot kept. The receiver
// segment only has to CONTAIN the bot's name or the word "me" as a token,
// so rank decoration on either side is tolerated.
// Returns null when the line is not a private message to the bot.
function escapeRegExp (s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// True when `name` occurs in `segment` as a whole name (the characters
// around it are not name characters; '.' counts as a name character on
// the left so a search for "Rafi_PRX" cannot match inside ".Rafi_PRX").
function segmentHasName (segment, name) {
  if (!name) return false
  const re = new RegExp('(^|[^A-Za-z0-9_.])' + escapeRegExp(name) + '([^A-Za-z0-9_]|$)', 'i')
  return re.test(segment)
}

function resolveSender (segment, allowlist) {
  if (Array.isArray(allowlist)) {
    for (const name of allowlist) {
      if (name && segmentHasName(segment, name)) return String(name)
    }
  }
  const toks = String(segment || '').split(/\s+/)
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i].replace(/^[^A-Za-z0-9_.]+/, '').replace(/[^A-Za-z0-9_]+$/, '')
    if (/^\.?[A-Za-z0-9_]{3,16}$/.test(t) && t.toLowerCase() !== 'me') return t
  }
  return null
}

function receiverIsMe (segment, meName) {
  if (!segment) return false
  if (meName && segmentHasName(segment, meName)) return true
  return segment.split(/\s+/).some(tok => {
    const t = tok.replace(/^[^A-Za-z0-9_.]+/, '').replace(/[^A-Za-z0-9_]+$/, '')
    return t.toLowerCase() === 'me'
  })
}

function parsePrivateMessage (raw, opts) {
  const meName = (opts && opts.meName) || ''
  const allowlist = (opts && opts.allowlist) || []
  const clean = String(raw || '').replace(/§[0-9a-fk-or]/gi, '').trim()
  if (!clean) return null
  // Arrow formats: "[sender -> receiver] text" and "sender -> me: text".
  const arrow = clean.indexOf('->')
  if (arrow > 0) {
    const left = clean.slice(0, arrow)
    const right = clean.slice(arrow + 2)
    const closeIdx = right.indexOf(']')
    const recvSeg = (closeIdx >= 0 ? right.slice(0, closeIdx) : right).trim()
    if (receiverIsMe(recvSeg, meName)) {
      let text
      if (closeIdx >= 0) {
        text = right.slice(closeIdx + 1).replace(/^\s*:?\s*/, '').trim()
      } else {
        const colon = right.indexOf(':')
        text = colon >= 0 ? right.slice(colon + 1).trim() : ''
      }
      const senderSeg = left.includes('[') ? left.slice(left.lastIndexOf('[') + 1) : left
      const sender = resolveSender(senderSeg, allowlist)
      if (sender) return { sender, text }
    }
  }
  // Vanilla whisper: "Name whispers to you: text" (sender may be a
  // dotted Bedrock name).
  const wm = clean.match(/^(\.?[A-Za-z0-9_]{3,16})\s+whispers(?:\s+to\s+you)?\s*:\s*([\s\S]*)$/i)
  if (wm) return { sender: wm[1], text: wm[2].trim() }
  return null
}

// Decide what to do with one raw in-game message line:
//   { action: 'whisper', sender, text } — private /msg to the bot
//   { action: 'relay' }                 — show it in the Discord panel
//   { action: 'skip' }                  — drop it silently
// Server/system lines in square brackets ("[Server] ...",
// "[HavenCraft] ...") MUST relay — they are announcements, not private
// messages. Lines mentioning the bot's own username also relay (welcome
// messages, join notices); only the echo of something the bot itself
// just said is skipped, and the login command never relays.
function relayDecision (raw, opts) {
  const o = opts || {}
  const s = String(raw || '').trim()
  if (!s) return { action: 'skip' }
  if (o.loginCommand && s.includes(o.loginCommand)) return { action: 'skip' }
  const now = typeof o.now === 'number' ? o.now : Date.now()
  const ownEcho = !!(o.lastBotSayText && now - (o.lastBotSayAt || 0) < 8000 && s.includes(o.lastBotSayText))
  const priv = parsePrivateMessage(s, { meName: o.meName || '', allowlist: o.allowlist || [] })
  if (priv) {
    if (ownEcho) return { action: 'skip' }
    return { action: 'whisper', sender: priv.sender, text: priv.text }
  }
  if (ownEcho) return { action: 'skip' }
  return { action: 'relay' }
}

module.exports = {
  parsePanelCommand,
  parsePrivateMessage,
  relayDecision
}
