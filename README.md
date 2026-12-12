<p align="center">
  <img src="https://raw.githubusercontent.com/Dark-Avian-Labs/.github/refs/heads/main/banner.png" alt="Dark Avian Labs">
</p>

# TC-Bot

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-7.x-3178C6?logo=typescript&logoColor=white&style=flat-square)
[![Cursor](https://img.shields.io/badge/Cursor-IDE-141414?logo=cursor&logoColor=white&style=flat-square)](https://cursor.com)

TC-Bot sits in [Diplomacy of War](https://discord.gg/YMAhCNjkgp) and answers the Ark of War questions that used to mean opening the theorycrafters' sheet. Healing, gear, damage, iTS. You type a slash command in Discord.

It is for officers and players on that server who want the sheet's numbers without scrolling a tab at 2am.

## Features

**Slash commands for the usual checks.** `/healtroop` prices a stack of injured troops. `/gearcheck` projects a stat at a higher upgrade. `/its` checks an iTS setup. `/damage` runs a hit with the bonuses you pass in. `/help` lists what the bot will take.

**Mopup, on a clock.** `/mopup` says when the next window opens. When the channels are configured, the bot renames them as the window moves and posts into the announcement channel when it opens. Timing uses the clock of the machine the bot runs on.

**The sheet the officers already keep.** Troop stats and costs are read from that Google Sheet. Change the sheet, and the next command sees it after the cache refreshes. The bot keeps a local metrics database for its own `/metrics` command. Troop numbers still come from the sheet.

## What you should know

There is no website to sign in to. The bot only answers inside the Discord server it was invited to.

Slash commands are registered by a separate deploy step. Restarting the bot does not publish a new command. Mopup timing follows the host timezone, so a box set to the wrong zone will announce the window early or late.

## Self-hosting

The committed `.env.development` and `.env.production` are dotenvx-encrypted for the maintainer's keys, and `.env.config*` carry the maintainer's ids. For your own bot, copy `.env.example` to `.env.development`, fill in your values, and delete or edit `.env.config*` (a value from your own environment always wins).

```
pnpm install
pnpm run build
pnpm start
```

Google Sheets access needs a service account. Set `GOOGLE_SERVICE_ACCOUNT_EMAIL` and `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` (the key may be one line with `\n` escapes), or put the JSON key at `client_secret.json` in the project root (or point `GOOGLE_SERVICE_ACCOUNT_FILE` at it). `GOOGLE_SHEET_ID` is the numeric tab id from the sheet URL, not the tab's name.

Slash commands are published by a separate step. `pnpm run deploy:dev` registers them on the development guild only. `pnpm run deploy` loads the production env, registers them globally and clears the guild commands for `GUILD_ID`. A production process needs `NODE_ENV=production` and `.env.production`.

## License

MIT
