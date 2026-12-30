'use strict'
// Pure helpers for the auto shard withdraw feature (see bot.js).
// Kept dependency-free so test/logic.test.js can require them directly.

// Parse a shards balance out of a server response. Handles common
// formats, with commas and decimals:
//   "Shards: 1,250"  "Your shards balance is 1,250.5"
//   "You have 1,250 shards"  "Balance: 1,250 Shards"
function parseShardBalance (text) {
  const clean = String(text || '').replace(/§[0-9a-fk-or]/gi, '')
  if (!/shard/i.test(clean)) return null
  const patterns = [
    /shards?\s*(?:balance)?\s*(?:is|:|-|=)?\s*([\d,]+(?:\.\d+)?)/i,
    /([\d,]+(?:\.\d+)?)\s*shards?/i,
    /balance\s*(?:is|:|-|=)?\s*([\d,]+(?:\.\d+)?)/i,
    /you have\s+([\d,]+(?:\.\d+)?)/i
  ]
  for (const re of patterns) {
    const m = clean.match(re)
    if (m) {
      const value = parseFloat(m[1].replace(/,/g, ''))
      if (Number.isFinite(value)) return value
    }
  }
  return null
}

// True when a server response says the daily withdraw limit is reached,
// the bot cannot withdraw, or the withdraw errored — the bot then stops
// attempting withdraws for the rest of the day.
function isShardLimitMessage (text) {
  const clean = String(text || '').replace(/§[0-9a-fk-or]/gi, '')
  if (/daily limit|limit (?:has been )?reached|reached (?:the |your )?(?:daily )?limit/i.test(clean)) return true
  if (!/shard|withdraw/i.test(clean)) return false
  return /cannot withdraw|can't withdraw|can not withdraw|unable to withdraw|withdraw(?:al)? limit|not enough|insufficient|error|failed/i.test(clean)
}

module.exports = { parseShardBalance, isShardLimitMessage }
