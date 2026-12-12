# TC-Bot

`Dark-Avian-Labs/TC-Bot` is the Ark of War theorycrafting Discord bot. It is a long-running Node process with slash commands, not a DAL web app, so there is no Clerk, no browser sign-in and no shared UI package.

Run `pnpm run validate` before every PR. It runs format check, lint, typecheck and tests. Commits follow Angular style. `feat` releases a minor, `fix`, `perf`, `chore`, `ci` and `revert` release a patch, and `docs`, `test`, `style`, `refactor` and `build` release nothing (`release.mjs`).

## Runtime and env

`src/env/loadEnv.ts` loads `.env.production` only when `NODE_ENV=production`, otherwise `.env.development`. Both files are committed and dotenvx-encrypted, so a missing `DOTENV_PRIVATE_KEY_*` leaves values as ciphertext. `ENV_FILE` picks another file inside the working directory and ignores absolute paths and traversal. `pnpm start` runs `dist/tc-bot.js` and does not set `NODE_ENV`, so it reads `.env.development`. PM2 (`ecosystem.config.cjs`) sets `NODE_ENV=production`.

Boot needs `TOKEN`, `CLIENT_ID`, `GUILD_ID`, `GOOGLE_SPREADSHEET_ID` and `GOOGLE_SHEET_ID`, and reads `client_secret.json` from the working directory. It prefetches the sheet before it logs in to Discord, so a bad credential or sheet id stops the process. `GOOGLE_SHEET_ID` is the numeric tab id from the sheet URL, not the tab name. Never print or commit tokens, `client_secret.json` or `.env.keys`.

Some modules read env once at import time: the `usageTracker` database path and flush settings, the `sheetsCache` TTL, and `ENABLE_LEGACY_MESSAGE_COMMANDS`. A test that needs other values sets them before a dynamic import.

## Commands and build

The runtime loads commands and events from `dist/**/*.js`, so run `pnpm run build` after a change. `pnpm run deploy` runs `src/deployCommands.ts` with `tsx`, forces `.env.production`, registers commands globally and then clears the guild commands for `GUILD_ID`. Restarting the bot never publishes a new or changed command. Run the deploy after a command change.

`mopup` timing uses the host timezone through `getTimezoneOffset`. The channel renames and announcements only start when `CHANNEL_ID1` and `CHANNEL_ID2`, or `CHANNEL_ID3`, are set. `/reboot` needs Administrator, `GUILD_ID` as the guild and `confirm:true`, then exits and lets PM2 restart the process.

Legacy `!` message commands run only when `ENABLE_LEGACY_MESSAGE_COMMANDS` is `true` or `1`. That also turns on the message content intent.

## Guardrails and tests

Replies go through `src/helper/safeDiscordResponse.ts`. Lint bans raw `reply`, `deferReply`, `followUp` and `send` in `src/` so the duplicate-message guard always runs. Command failures go through `handleCommandError`, which sends one ephemeral error and stays quiet when the interaction already expired.

Tests live in `tests/` and run with Vitest. Do not import `src/tc-bot.ts` or `src/deployCommands.ts` in a test. Both boot the bot or touch Discord on import, and lint blocks the import. Write a test for behavior a user or the sheet can break: formulas, parsing, caching, persistence, handler routing. Do not add tests that only restate a mock. Use real temp files for SQLite and delete them after the test. Coverage covers `src/helper` and `src/commands`, and it is report-only with no threshold.
