# MCBOT

A simple AFK Minecraft bot for the HavenCraft server
(`mc.hvnbd.net:2566`, version 1.20.1), controlled from Discord.

The bot just stands AFK in game. It reconnects automatically if the
connection drops (internet error, kick, server restart) and keeps
retrying until it is back in game.

## Discord control

- **Bot-panel channel** — the single main channel. All in-game
  chat/server relay, bot status/login events and shard withdraw
  events appear here. Relayed chat never pings anyone. Plain text typed here goes straight
  to in-game chat, exactly as typed. Slash commands work too — typing
  `/rtp` runs `/rtp` in game. The special commands below also work here.
- **General channel** — receives only one specific message: the
  shard-withdraw line (`💎 /shard withdraw 500 hoyeche (today 1/2).`)
  when a withdraw is sent. No chat, no status, nothing else.

Bot-panel has no user allowlist (the Discord server is private), so
anyone in it can control the bot.

Special commands:

| Command | What it does |
| --- | --- |
| `!p` or `playerlist` | Online players card (auto-deletes after 1 minute) |
| `!s` or `status` | Status card with position, health, hunger, nearby players/entities and the bot's inventory (auto-deletes after 1 minute) |
| `/logout` or `!logout` | Bot leaves the Minecraft server and stays offline. Hosting and Discord stay online, no auto-reconnect — the account is free to use from a launcher |
| `/login` or `!login` | Bot joins the server again (AuthMe login, AFK and the midnight shard schedule resume) |

While logged out, panel messages other than `/login` just get a short
"bot is offline" reply. If midnight passes while logged out, that
night's shard withdraw is skipped and logged in bot-panel.

Private messages sent to the bot in game are never relayed to Discord.

Relay format is Madara-style: player chat appears as
`<PlayerName> message` with no rank/team tags, and server/system
lines (join/leave, team notices, announcements) appear as readable
text. Nothing in the relay can ping — `@everyone` and other mentions
in in-game text are neutralised, and there is no mention alert.

## Auto shard withdraw

Every day at **00:00 Asia/Dhaka** the bot withdraws twice:
`/shard withdraw 500`, waits about 10 seconds, then
`/shard withdraw 500` again — 1000 in total, the daily limit. There
are no balance checks. If the bot starts after midnight it does not
withdraw immediately; it waits for the next midnight, and on startup
it logs the next withdraw time in bot-panel. Each withdraw posts the
update line to the general channel (the only message general ever
receives) and a short line in bot-panel. If the server replies that
the limit is reached, shards are insufficient, or with an error, the
bot stops for that night and logs it in bot-panel.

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
reactions in the bot-panel channel, and to send messages in general.

## Environment variables

No secrets are in the code. Set them in Railway Variables:

| Variable | Value |
| --- | --- |
| `MC_USER` | The Minecraft username the bot joins with |
| `MC_LOGIN_CMD` | The full AuthMe login command, e.g. `/login <password>` |
| `DISCORD_TOKEN` | The Discord bot token |
| `PANEL_CHANNEL_ID` | Optional, already set in code (1587898875086250177) — the single main channel |
| `LOG_CHANNEL_ID` | Optional, already set in code (1587896535620919348) — shard-withdraw line only |
| `GENERAL_CHANNEL_ID` | Optional, already set in code (1587896535620919348) — no longer used |

To get a channel ID: Discord Settings → Advanced → turn on Developer
Mode, then right-click the channel → Copy Channel ID.

If any variable is missing, the bot logs a clear error naming the
missing variable instead of crash-looping.
