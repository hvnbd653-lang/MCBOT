'use strict'
// Pure helpers for the auto shard withdraw feature (see bot.js).
// Kept dependency-free so test/logic.test.js can require them directly.

// Balance check commands, tried in order. On HavenCraft /shard alone
// opens a GUI and sends no chat response, so the bot falls through to
// the explicit balance subcommands and parses any chat reply.
const SHARD_BALANCE_CMDS = ['/shard', '/shards balance', '/shard balance']
const SHARD_BALANCE_CMD = SHARD_BALANCE_CMDS[0]
const SHARD_WITHDRAW_CMD = '/shard withdraw 500'
const SHARD_WITHDRAW_AMOUNT = 500
const SHARD_DAILY_LIMIT = 1000
const SHARD_MAX_WITHDRAWS_PER_DAY = 2 // 1000 daily limit / 500 each

// Daily withdraw allowance for an Asia/Dhaka date string. State from a
// previous day resets to zero.
function shardWithdrawAllowance (state, today) {
  const count = state && state.date === today && Number.isFinite(state.count)
    ? Math.max(0, Math.floor(state.count))
    : 0
  const remaining = Math.max(0, SHARD_MAX_WITHDRAWS_PER_DAY - count)
  return { date: today, count, remaining, allowed: remaining > 0 }
}

function recordShardWithdraw (state, today) {
  const allowance = shardWithdrawAllowance(state, today)
  return { date: today, count: allowance.count + 1 }
}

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

module.exports = {
  parseShardBalance,
  isShardLimitMessage,
  shardWithdrawAllowance,
  recordShardWithdraw,
  SHARD_BALANCE_CMD,
  SHARD_BALANCE_CMDS,
  SHARD_WITHDRAW_CMD,
  SHARD_WITHDRAW_AMOUNT,
  SHARD_DAILY_LIMIT,
  SHARD_MAX_WITHDRAWS_PER_DAY
}
