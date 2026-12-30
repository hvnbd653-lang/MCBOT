'use strict'
// Logic tests for MCBOT's pure helpers (lib/panel-commands.js).
// Run: node test/logic.test.js   (no dependencies needed)
const assert = require('assert')
const {
  parsePanelCommand,
  parsePrivateMessage,
  relayDecision
} = require('../lib/panel-commands')

let passed = 0
function check (name, fn) {
  fn()
  passed++
  console.log(`ok ${passed} - ${name}`)
}

// ---- Discord panel parsing
check('playerlist / !p and status / !s cards', () => {
  assert.deepStrictEqual(parsePanelCommand('playerlist'), { type: 'playerlist' })
  assert.deepStrictEqual(parsePanelCommand('!p'), { type: 'playerlist' })
  assert.deepStrictEqual(parsePanelCommand('status'), { type: 'status' })
  assert.deepStrictEqual(parsePanelCommand('!s'), { type: 'status' })
})
check('plain text relays exactly as typed, slash commands included', () => {
  assert.deepStrictEqual(parsePanelCommand('hello everyone'), { type: 'relay', text: 'hello everyone' })
  assert.deepStrictEqual(parsePanelCommand('/rtp'), { type: 'relay', text: '/rtp' })
  assert.deepStrictEqual(parsePanelCommand('/msg PlayerOne hi there'), { type: 'relay', text: '/msg PlayerOne hi there' })
  assert.deepStrictEqual(parsePanelCommand('/home base'), { type: 'relay', text: '/home base' })
})
check('unknown ! command and empty message', () => {
  assert.deepStrictEqual(parsePanelCommand('!xyz'), { type: 'unknown-command' })
  assert.deepStrictEqual(parsePanelCommand(''), { type: 'ignore' })
  assert.deepStrictEqual(parsePanelCommand('   '), { type: 'ignore' })
})

// ---- private message extraction
check('Essentials bracket /msg format', () => {
  const opts = { meName: 'BotName', allowlist: [] }
  assert.deepStrictEqual(
    parsePrivateMessage('[PlayerOne -> me] hello', opts),
    { sender: 'PlayerOne', text: 'hello' }
  )
  assert.deepStrictEqual(
    parsePrivateMessage('[ADMIN PlayerTwo -> me] hello', opts),
    { sender: 'PlayerTwo', text: 'hello' }
  )
  assert.deepStrictEqual(
    parsePrivateMessage('[PlayerOne -> BotName] hello', opts),
    { sender: 'PlayerOne', text: 'hello' }
  )
})
check('vanilla whisper format and non-private lines', () => {
  const opts = { meName: 'BotName', allowlist: [] }
  assert.deepStrictEqual(
    parsePrivateMessage('PlayerOne whispers to you: hello', opts),
    { sender: 'PlayerOne', text: 'hello' }
  )
  assert.strictEqual(parsePrivateMessage('<PlayerOne> hello everyone', opts), null)
  assert.strictEqual(parsePrivateMessage('PlayerOne joined the game', opts), null)
})

// ---- relay decision: server bracket messages must reach Discord
check('server bracket messages relay to Discord', () => {
  const opts = { meName: 'BotName', allowlist: [], loginCommand: '/login secret' }
  assert.strictEqual(relayDecision('[Server] Restart in 5 minutes', opts).action, 'relay')
  assert.strictEqual(relayDecision('[HavenCraft] Vote party at spawn!', opts).action, 'relay')
  assert.strictEqual(relayDecision('[!] BotName joined the game', opts).action, 'relay')
  assert.strictEqual(relayDecision('Welcome BotName to HavenCraft', opts).action, 'relay')
  assert.strictEqual(relayDecision('ELITE PlayerOne » hello', opts).action, 'relay')
})

check('relay decision drops private messages, echoes and the login command', () => {
  const opts = {
    meName: 'BotName',
    allowlist: [],
    loginCommand: '/login secret',
    lastBotSayText: 'hello from panel',
    lastBotSayAt: 100000,
    now: 101000
  }
  const w = relayDecision('[PlayerOne -> BotName] hello', opts)
  assert.strictEqual(w.action, 'whisper')
  assert.strictEqual(w.sender, 'PlayerOne')
  assert.strictEqual(relayDecision('hello from panel', opts).action, 'skip')
  assert.strictEqual(relayDecision('/login secret', opts).action, 'skip')
  assert.strictEqual(relayDecision('', opts).action, 'skip')
})

// ---- auto shard withdraw parsing (lib/shards.js)
const {
  parseShardBalance,
  isShardLimitMessage,
  shardWithdrawAllowance,
  recordShardWithdraw,
  SHARD_BALANCE_CMD,
  SHARD_WITHDRAW_CMD,
  SHARD_MAX_WITHDRAWS_PER_DAY
} = require('../lib/shards')
check('shard balance formats parse, commas included', () => {
  assert.strictEqual(parseShardBalance('Shards: 1,250'), 1250)
  assert.strictEqual(parseShardBalance('Your shards balance is 500'), 500)
  assert.strictEqual(parseShardBalance('You have 2,000 shards'), 2000)
  assert.strictEqual(parseShardBalance('Balance: 750.5 Shards'), 750.5)
  assert.strictEqual(parseShardBalance('§aShards: §e1,000'), 1000)
  assert.strictEqual(parseShardBalance('hello everyone'), null)
  assert.strictEqual(parseShardBalance('You have 500 coins'), null)
})
check('shard daily-limit / error messages detected', () => {
  assert.strictEqual(isShardLimitMessage('You have reached your daily limit'), true)
  assert.strictEqual(isShardLimitMessage('You cannot withdraw more shards today'), true)
  assert.strictEqual(isShardLimitMessage('Withdraw limit reached'), true)
  assert.strictEqual(isShardLimitMessage('Error: insufficient shards'), true)
  assert.strictEqual(isShardLimitMessage('Successfully withdrew 500 shards'), false)
  assert.strictEqual(isShardLimitMessage('Shards: 1,250'), false)
})

check('shard commands and daily cap of 2 withdraws', () => {
  assert.strictEqual(SHARD_BALANCE_CMD, '/shard')
  assert.strictEqual(SHARD_WITHDRAW_CMD, '/shard withdraw 500')
  assert.strictEqual(SHARD_MAX_WITHDRAWS_PER_DAY, 2)
  let state = { date: '', count: 0 }
  assert.strictEqual(shardWithdrawAllowance(state, '2026-12-31').allowed, true)
  state = recordShardWithdraw(state, '2026-12-31')
  assert.strictEqual(shardWithdrawAllowance(state, '2026-12-31').remaining, 1)
  state = recordShardWithdraw(state, '2026-12-31')
  assert.strictEqual(shardWithdrawAllowance(state, '2026-12-31').allowed, false)
  // next Asia/Dhaka day resets
  assert.strictEqual(shardWithdrawAllowance(state, '2027-01-01').allowed, true)
  assert.strictEqual(shardWithdrawAllowance(state, '2027-01-01').count, 0)
})

console.log(`\nAll ${passed} logic tests passed.`)
