'use strict'
// Pure helpers for the auto shard withdraw feature (see bot.js).
// Kept dependency-free so test/logic.test.js can require them directly.
//
// Rafi's rule: every day at 00:00 Asia/Dhaka the bot withdraws twice,
// "/shard withdraw 500" then ~10 seconds later "/shard withdraw 500"
// again (total 1000, the daily limit). No balance checks.

const SHARD_WITHDRAW_CMD = '/shard withdraw 500'
const SHARD_WITHDRAW_AMOUNT = 500
const SHARD_DAILY_LIMIT = 1000
const SHARD_MAX_WITHDRAWS_PER_DAY = 2 // 1000 daily limit / 500 each
const SHARD_WITHDRAW_GAP_MS = 10 * 1000 // between the two midnight withdraws

// Milliseconds from `now` until the next 00:00 in Asia/Dhaka.
// Exactly midnight counts as a full day (the next midnight), so a bot
// starting after midnight never withdraws immediately — it waits for
// the next midnight. Asia/Dhaka has no DST, so a day is 24h.
function msUntilNextDhakaMidnight (now) {
  const at = now instanceof Date ? now : new Date(now == null ? Date.now() : now)
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }).formatToParts(at)
  const get = (type) => Number(parts.find((p) => p.type === type).value)
  const hour = get('hour') % 24 // en-GB can report midnight as 24
  const msIntoDay = ((hour * 60 + get('minute')) * 60 + get('second')) * 1000 +
    at.getMilliseconds()
  const DAY_MS = 24 * 60 * 60 * 1000
  return msIntoDay === 0 ? DAY_MS : DAY_MS - msIntoDay
}

function nextDhakaMidnight (now) {
  const at = now instanceof Date ? now : new Date(now == null ? Date.now() : now)
  return new Date(at.getTime() + msUntilNextDhakaMidnight(at))
}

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

// True when a server response says the daily withdraw limit is reached,
// the bot cannot withdraw, has insufficient shards, or the withdraw
// errored — the bot then stops for that night.
function isShardLimitMessage (text) {
  const clean = String(text || '').replace(/§[0-9a-fk-or]/gi, '')
  if (/daily limit|limit (?:has been )?reached|reached (?:the |your )?(?:daily )?limit/i.test(clean)) return true
  if (!/shard|withdraw/i.test(clean)) return false
  return /cannot withdraw|can't withdraw|can not withdraw|unable to withdraw|withdraw(?:al)? limit|not enough|insufficient|error|failed/i.test(clean)
}

module.exports = {
  isShardLimitMessage,
  shardWithdrawAllowance,
  recordShardWithdraw,
  msUntilNextDhakaMidnight,
  nextDhakaMidnight,
  SHARD_WITHDRAW_CMD,
  SHARD_WITHDRAW_AMOUNT,
  SHARD_DAILY_LIMIT,
  SHARD_MAX_WITHDRAWS_PER_DAY,
  SHARD_WITHDRAW_GAP_MS
}
