# MCBOT

A simple AFK Minecraft bot for the HavenCraft server
(`mc.hvnbd.net:2566`, version 1.20.1), controlled from Discord.

The bot just stands AFK in game. It reconnects automatically if the
connection drops (internet error, kick, server restart) and keeps
retrying until it is back in game.

## Discord control

- **General channel** — in-game chat is relayed here. Plain text typed
  here goes straight to in-game chat, exactly as typed. Slash commands
  work too — typing `/rtp` runs `/rtp` in game.
- **Panel channel** — same chat link, plus the special commands below.

The channels have no user allowlist (the Discord server is private), so
anyone in them can control the bot.

Special commands:

| Command | What it does |
| --- | --- |
| `!p` or `playerlist` | Online players card (auto-deletes after 1 minute) |
| `!s` or `status` | Status card with position, health, hunger, nearby players/entities and the bot's inventory (auto-deletes after 1 minute) |

Private messages sent to the bot in game are never relayed to Discord.

## Auto shard withdraw

Shortly after login, and then every 10 minutes, the bot checks its own
shards balance with `/shards`. While the balance is 500 or more it
automatically sends `/shard withdraw 500`, waits a few seconds,
re-checks the balance, and repeats (max 4 withdraws per check cycle).
If the server replies that the daily limit is reached, that it cannot
withdraw, or with an error, the bot stops attempting withdraws for the
rest of that day and tries again the next day. Each check, balance and
withdraw is logged to the Discord panel channel.

## Railway setup

1. Create a new Railway project and deploy from this GitHub repository.
2. Railway detects Node.js automatically. Start command: `node bot.js`
   (already set in `package.json`).
3. Add the environment variables below in the service's **Variables**
   tab.
4. Deploy. The bot joins the game and posts a bridge-online message in
   the general channel.

The Discord bot needs the **Message Content Intent** enabled in the
Discord Developer Portal, and permission to read/send messages and add
reactions in both channels.

## Environment variables

No secrets are in the code. Set all five in Railway Variables:

| Variable | Value |
| --- | --- |
| `MC_USER` | The Minecraft username the bot joins with |
| `MC_LOGIN_CMD` | The full AuthMe login command, e.g. `/login <password>` |
| `DISCORD_TOKEN` | The Discord bot token |
| `GENERAL_CHANNEL_ID` | Optional, already set in code (1587896535620919348) |
| `PANEL_CHANNEL_ID` | Optional, already set in code (1587898875086250177) |

To get a channel ID: Discord Settings → Advanced → turn on Developer
Mode, then right-click the channel → Copy Channel ID.

If any variable is missing, the bot logs a clear error naming the
missing variable instead of crash-looping.
