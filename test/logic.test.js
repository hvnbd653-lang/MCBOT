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

// ---- auto shard withdraw (lib/shards.js)
const {
  isShardLimitMessage,
  shardWithdrawAllowance,
  recordShardWithdraw,
  msUntilNextDhakaMidnight,
  nextDhakaMidnight,
  SHARD_WITHDRAW_CMD,
  SHARD_MAX_WITHDRAWS_PER_DAY,
  SHARD_WITHDRAW_GAP_MS
} = require('../lib/shards')
check('shard daily-limit / insufficient / error messages detected', () => {
  assert.strictEqual(isShardLimitMessage('You have reached your daily limit'), true)
  assert.strictEqual(isShardLimitMessage('You cannot withdraw more shards today'), true)
  assert.strictEqual(isShardLimitMessage('Withdraw limit reached'), true)
  assert.strictEqual(isShardLimitMessage('Error: insufficient shards'), true)
  assert.strictEqual(isShardLimitMessage('Successfully withdrew 500 shards'), false)
  assert.strictEqual(isShardLimitMessage('Shards: 1,250'), false)
})
check('midnight schedule: next 00:00 Asia/Dhaka (UTC+6)', () => {
  const H = 60 * 60 * 1000
  // 2026-12-31 01:27 Dhaka = 2026-12-30 19:27 UTC -> 22h33m to midnight
  assert.strictEqual(
    msUntilNextDhakaMidnight(new Date('2026-12-30T19:27:00Z')),
    (22 * 60 + 33) * 60 * 1000)
  // 23:59:30 Dhaka -> 30 seconds
  assert.strictEqual(
    msUntilNextDhakaMidnight(new Date('2026-12-31T17:59:30Z')), 30 * 1000)
  // exactly midnight Dhaka -> a full day (never withdraw immediately)
  assert.strictEqual(
    msUntilNextDhakaMidnight(new Date('2026-12-31T18:00:00Z')), 24 * H)
  // just after midnight Dhaka (00:00:01) -> almost a full day
  assert.strictEqual(
    msUntilNextDhakaMidnight(new Date('2026-12-31T18:00:01Z')), 24 * H - 1000)
  // next midnight lands on 00:00 Dhaka = 18:00 UTC the previous day
  assert.strictEqual(
    nextDhakaMidnight(new Date('2026-12-30T19:27:00Z')).toISOString(),
    '2026-12-31T18:00:00.000Z')
})
check('shard withdraw command, gap and daily cap of 2 withdraws', () => {
  assert.strictEqual(SHARD_WITHDRAW_CMD, '/shard withdraw 500')
  assert.strictEqual(SHARD_WITHDRAW_GAP_MS, 10000)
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

// ---- Madara-style relay format + Rafi mention (lib/relay-format.js)
const {
  formatRelayLine,
  mentionsRafi,
  buildRelayMessage,
  RAFI_MENTION_LINE
} = require('../lib/relay-format')
check('player chat relays as <Name> message, rank/team tags stripped', () => {
  assert.strictEqual(formatRelayLine('Elite ELITE Fardinax » kiyer level').text, '<Fardinax> kiyer level')
  assert.strictEqual(formatRelayLine('PLAYER NAPA_EXTEND [Newbie] » srry srry').text, '<NAPA_EXTEND> srry srry')
  assert.strictEqual(formatRelayLine('PLAYER SABBIR8790 [Newbie] » yoo', 'SABBIR8790').text, '<SABBIR8790> yoo')
  assert.strictEqual(formatRelayLine('[ADMIN] SaimongamerZ » hi').text, '<SaimongamerZ> hi')
  assert.strictEqual(formatRelayLine('MEDIA Exoriccc [ELITE] » hello').text, '<Exoriccc> hello')
  assert.strictEqual(formatRelayLine('<Fardinax> okk').text, '<Fardinax> okk')
  assert.strictEqual(formatRelayLine('§cELITE §fFardinax » §ahi').text, '<Fardinax> hi')
  assert.strictEqual(formatRelayLine('Fardinax: hello', 'Fardinax').text, '<Fardinax> hello')
})
check('server/system lines pass through as readable text', () => {
  assert.strictEqual(
    formatRelayLine('<TEAM> NAPA_EXTEND has joined team LEAGUE').text,
    '<TEAM> NAPA_EXTEND has joined team LEAGUE')
  assert.strictEqual(formatRelayLine('Fardinax joined the game').isPlayerChat, false)
  assert.strictEqual(formatRelayLine('[Server] Restart in 5 minutes').text, '[Server] Restart in 5 minutes')
})
check('Rafi mention matching is word-ish and case-insensitive', () => {
  assert.strictEqual(mentionsRafi('rafi vai aso'), true)
  assert.strictEqual(mentionsRafi('@Rafi!'), true)
  assert.strictEqual(mentionsRafi('.Rafi_PRX koi'), true)
  assert.strictEqual(mentionsRafi('RAFI_PRX'), true)
  assert.strictEqual(mentionsRafi('alxxq aso'), true)
  assert.strictEqual(mentionsRafi('rafiq aso'), false)
  assert.strictEqual(mentionsRafi('xrafi'), false)
  assert.strictEqual(mentionsRafi('alxxq2'), false)
  assert.strictEqual(mentionsRafi('hello everyone'), false)
})
check('mention line prepended only for Rafi mentions in player chat', () => {
  const hit = buildRelayMessage('ELITE Fardinax » rafi vai aso')
  assert.strictEqual(hit.pingRafi, true)
  assert.strictEqual(hit.content, RAFI_MENTION_LINE + '\n<Fardinax> rafi vai aso')
  assert.ok(hit.content.startsWith('<@1462853359714308340> 🔔'))
  // no mention, Rafi's own chat, and system lines never ping
  assert.strictEqual(buildRelayMessage('ELITE Fardinax » hello').pingRafi, false)
  assert.strictEqual(buildRelayMessage('ADMIN .Rafi_PRX » rafi').pingRafi, false)
  assert.strictEqual(buildRelayMessage('alxxq » alxxq').pingRafi, false)
  assert.strictEqual(buildRelayMessage('.Rafi_PRX joined the game').pingRafi, false)
  // other @s in relayed text are neutralised, never real mentions
  const everyone = buildRelayMessage('ELITE Fardinax » @everyone rafi')
  assert.strictEqual(everyone.pingRafi, true)
  assert.ok(!everyone.content.includes('@everyone'))
  assert.ok(everyone.content.includes('@\u200beveryone'))
})


// ---- Discord channel routing (lib/channels.js)
const {
  PANEL_CHANNEL_ID,
  LOG_CHANNEL_ID,
  shardWithdrawLogLine
} = require('../lib/channels')
check('bot-panel is the main channel, general gets only the withdraw line', () => {
  assert.strictEqual(PANEL_CHANNEL_ID, '1587898875086250177')
  assert.strictEqual(LOG_CHANNEL_ID, '1587896535620919348')
  assert.strictEqual(shardWithdrawLogLine(1, 2), '💎 /shard withdraw 500 hoyeche (today 1/2).')
  assert.strictEqual(shardWithdrawLogLine(2, 2), '💎 /shard withdraw 500 hoyeche (today 2/2).')
})

console.log(`\nAll ${passed} logic tests passed.`)
