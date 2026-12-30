# MCBOT

A simple AFK Minecraft bot for the HavenCraft server
(`mc.hvnbd.net:2566`, version 1.20.1), controlled from Discord.

The bot just stands AFK in game. It reconnects automatically if the
connection drops (internet error, kick, server restart) and keeps
retrying until it is back in game.

## Discord control

- **Bot-panel channel** — the single main channel. All in-game
  chat/server relay, Rafi mention pings, bot status/login events and
  shard check events appear here. Plain text typed here goes straight
  to in-game chat, exactly as typed. Slash commands work too — typing
  `/rtp` runs `/rtp` in game. The special commands below also work here.
- **Bot-logs channel** — receives only one specific message: the
  shard-withdraw line (`💎 /shard withdraw 500 hoyeche (today 1/2).`)
  when a withdraw is sent. No chat, no status, no balance checks.
- **General channel** — no longer used; nothing is sent there.

Bot-panel has no user allowlist (the Discord server is private), so
anyone in it can control the bot.

Special commands:

| Command | What it does |
| --- | --- |
| `!p` or `playerlist` | Online players card (auto-deletes after 1 minute) |
| `!s` or `status` | Status card with position, health, hunger, nearby players/entities and the bot's inventory (auto-deletes after 1 minute) |

Private messages sent to the bot in game are never relayed to Discord.

Relay format is Madara-style: player chat appears as
`<PlayerName> message` with no rank/team tags, and server/system
lines (join/leave, team notices, announcements) appear as readable
text. If a player message mentions Rafi (`rafi`, `.Rafi_PRX` or
`alxxq`), a mention line is prepended so it pings him on Discord.
Nothing else in the relay can ping — `@everyone` and other mentions
in in-game text are neutralised.

## Auto shard withdraw

Shortly after login, and then every 10 minutes, the bot checks its own
shards balance. `/shard` alone opens a GUI and sends no chat response,
so the bot tries `/shard`, then `/shards balance`, then
`/shard balance`, waiting briefly for a chat reply to each and parsing
any balance it gets. If none of them answers, it logs that in
bot-panel and retries at the next check — it never withdraws blind.
While the balance is 500 or more it automatically sends
`/shard withdraw 500`, waits a few seconds, re-checks the balance, and
repeats. The daily limit is 1000, so the bot makes at most 2
withdraws of 500 per day (Asia/Dhaka date). If the server replies that
the daily limit is reached, that it cannot withdraw, or with an error,
the bot also stops attempting withdraws for the rest of that day and
tries again the next day. Balance checks are logged to bot-panel; the
withdraw line is posted to bot-panel and is the only message sent to
bot-logs.

## Railway setup

1. Create a new Railway project and deploy from this GitHub repository.
2. Railway detects Node.js automatically. Start command: `node bot.js`
   (already set in `package.json`).
3. Add the environment variables below in the service's **Variables**
   tab.
4. Deploy. The bot joins the game and posts a bridge-online message in
   the bot-panel channel.

The Discord bot needs the **Message Content Intent** enabled in the
Discord Developer Portal, and permission to read/send messages and add
reactions in the bot-panel channel, and to send messages in bot-logs.

## Environment variables

No secrets are in the code. Set them in Railway Variables:

| Variable | Value |
| --- | --- |
| `MC_USER` | The Minecraft username the bot joins with |
| `MC_LOGIN_CMD` | The full AuthMe login command, e.g. `/login <password>` |
| `DISCORD_TOKEN` | The Discord bot token |
| `PANEL_CHANNEL_ID` | Optional, already set in code (1587898875086250177) — the single main channel |
| `LOG_CHANNEL_ID` | Optional, already set in code (1587898878924169216) — shard-withdraw line only |
| `GENERAL_CHANNEL_ID` | Optional, already set in code (1587896535620919348) — no longer used |

To get a channel ID: Discord Settings → Advanced → turn on Developer
Mode, then right-click the channel → Copy Channel ID.

If any variable is missing, the bot logs a clear error naming the
missing variable instead of crash-looping.
