'use strict'
// Madara-style Discord relay formatting for MCBOT.
//
// Pure functions only — no Discord, no mineflayer — so the format and
// mention rules can be unit-tested (see test/logic.test.js).
//
// Player chat relays as exactly "<PlayerName> message": rank, team and
// tag decoration from the in-game format ("Elite ELITE Fardinax » hi",
// "PLAYER NAPA_EXTEND [Newbie] » hi") is stripped. Server/system lines
// (join/leave, team notices, announcements) pass through as readable
// text, unchanged apart from colour-code removal.
//
// Mention ping: only a player-chat message that mentions Rafi (rafi,
// .Rafi_PRX / Rafi_PRX, or alxxq — case-insensitive, word-ish match)
// gets a real Discord mention line prepended so it pings him. Rafi's
// own messages never ping him, system lines never ping, and every
// other @ in the relayed text is neutralised so nothing else can ping
// (bot.js also sends with allowedMentions restricted to match).

const RAFI_DISCORD_ID = '1462853359714308340'
const RAFI_MENTION_LINE = `<@${RAFI_DISCORD_ID}> 🔔 Someone mentioned you on the server!`

// In-game names that are Rafi himself — his own chat never pings him.
const RAFI_SELF_NAMES = new Set(['rafi', 'rafi_prx', '.rafi_prx', 'alxxq'])

function stripColors (s) {
  return String(s || '').replace(/§[0-9a-fk-or]/gi, '')
}

// Stop @everyone / @here / user mentions in relayed text from pinging.
// The one intentional mention line is added after this, never through it.
function sanitizeMentions (s) {
  return String(s).replace(/@/g, '@\u200b')
}

function escapeRegExp (s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const USERNAME_RE = /^\.?[A-Za-z0-9_]{3,16}$/

function cleanNameToken (tok) {
  return String(tok || '').replace(/^[^A-Za-z0-9_.]+/, '').replace(/[^A-Za-z0-9_]+$/, '')
}

// Extract the player name from the decorated prefix before "»":
// drop bracketed tags ("[Newbie]", "[ELITE]", "[ADMIN]") wherever they
// sit, then the last remaining token is the name — everything before
// it is team/rank decoration. Returns null if that token is not
// username-shaped (then the line is treated as a system line).
function nameFromPrefix (prefix) {
  const tokens = String(prefix || '')
    .split(/\s+/)
    .filter(tok => tok && !/^\[.*\]$/.test(tok))
  if (!tokens.length) return null
  const name = cleanNameToken(tokens[tokens.length - 1])
  return USERNAME_RE.test(name) ? name : null
}

// Format one raw in-game line for Discord.
// Returns { text, playerName, message, isPlayerChat } where message is
// the chat text without decoration (null for system lines).
function formatRelayLine (raw, senderName) {
  const clean = stripColors(raw).trim()
  const sender = senderName && USERNAME_RE.test(String(senderName).trim())
    ? String(senderName).trim()
    : null

  // HavenCraft chat format: "<decoration> Name [tag] » message".
  const arrow = clean.indexOf('»')
  if (arrow > 0) {
    const message = clean.slice(arrow + 1).trim()
    const name = sender || nameFromPrefix(clean.slice(0, arrow))
    if (name) {
      return { text: `<${name}> ${message}`, playerName: name, message, isPlayerChat: true }
    }
    return { text: clean, playerName: null, message: null, isPlayerChat: false }
  }

  // Vanilla chat format: "<Name> message".
  const vanilla = clean.match(/^<(\.?[A-Za-z0-9_]{3,16})>\s*([\s\S]*)$/)
  if (vanilla) {
    const name = sender || vanilla[1]
    const message = vanilla[2].trim()
    return { text: `<${name}> ${message}`, playerName: name, message, isPlayerChat: true }
  }

  if (sender) {
    // Known sender but an undecorated/colon format, e.g.
    // "RANK Name: message" or "Name message". Only strip a prefix when
    // the sender's name sits in the first few tokens (the decoration
    // area) so a message that merely mentions the sender later on is
    // never cut.
    const nameRe = new RegExp(
      '(^|\\s)' + escapeRegExp(sender) + '(?=$|[\\s:>\\-])', 'i')
    const m = clean.match(nameRe)
    if (m && clean.slice(0, m.index).trim().split(/\s+/).filter(Boolean).length <= 4) {
      const rest = clean.slice(m.index + m[0].length).replace(/^\s*[:>\-]\s*/, '').trim()
      if (rest) {
        return { text: `<${sender}> ${rest}`, playerName: sender, message: rest, isPlayerChat: true }
      }
    }
    return { text: `<${sender}> ${clean}`, playerName: sender, message: clean, isPlayerChat: true }
  }

  // Server/system line: readable text as-is.
  return { text: clean, playerName: null, message: null, isPlayerChat: false }
}

// True when chat text mentions Rafi: "rafi", ".Rafi_PRX" / "Rafi_PRX"
// or "alxxq", case-insensitive, as a word-ish token — "rafi!", "@rafi"
// and "rafi," match; "rafiq", "xrafi" and "alxxq2" do not. Note the
// lookahead also stops plain "rafi" matching inside "Rafi_PRX" (the
// full-name alternative above it handles that form).
function mentionsRafi (text) {
  return /(^|[^A-Za-z0-9_])(\.?rafi_prx|rafi|alxxq)(?![A-Za-z0-9_])/i.test(String(text || ''))
}

// Build the exact Discord message for one relayed line.
// Returns { content, pingRafi }: content is ready to send (relayed @s
// neutralised; the mention line, when present, is real markup), and
// pingRafi tells the sender to allow exactly Rafi's user mention.
function buildRelayMessage (raw, senderName) {
  const formatted = formatRelayLine(raw, senderName)
  const pingRafi = formatted.isPlayerChat &&
    !RAFI_SELF_NAMES.has(String(formatted.playerName || '').toLowerCase()) &&
    mentionsRafi(formatted.message)
  const body = sanitizeMentions(formatted.text)
  return {
    content: pingRafi ? `${RAFI_MENTION_LINE}\n${body}` : body,
    pingRafi
  }
}

module.exports = {
  RAFI_DISCORD_ID,
  RAFI_MENTION_LINE,
  formatRelayLine,
  mentionsRafi,
  buildRelayMessage,
  sanitizeMentions
}
