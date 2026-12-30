'use strict'
// Discord channel routing for MCBOT (see bot.js).
// Single main channel: bot-panel carries everything — in-game chat
// relay, Rafi mention pings, panel control (!p / !s / plain text to
// in-game chat), status/login events and shard check events.
// bot-logs receives ONLY the shard-withdraw line below, nothing else.
// The general channel id is kept for reference/env compatibility but
// nothing is sent there any more.

const PANEL_CHANNEL_ID = '1587898875086250177'
const LOG_CHANNEL_ID = '1587898878924169216'
const GENERAL_CHANNEL_ID = '1587896535620919348' // unused, kept harmless

// The one and only message type posted to bot-logs.
function shardWithdrawLogLine (count, maxPerDay) {
  return '💎 /shard withdraw 500 hoyeche (today ' + count + '/' + maxPerDay + ').'
}

module.exports = {
  PANEL_CHANNEL_ID,
  LOG_CHANNEL_ID,
  GENERAL_CHANNEL_ID,
  shardWithdrawLogLine
}
