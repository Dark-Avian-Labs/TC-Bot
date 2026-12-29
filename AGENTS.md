# TC-Bot

`Dark-Avian-Labs/TC-Bot` is the Ark of War theorycrafting Discord bot. It is a long-running Node process with slash commands, not a DAL web app, so there is no Clerk, no browser sign-in and no shared UI package.

Run `pnpm run validate` before every PR. It runs the env-file check, format check, lint, typecheck and tests. Commits follow Angular style. `feat` releases a minor, `fix`, `perf`, `chore`, `ci` and `revert` release a patch, and `docs`, `test`, `style`, `refactor` and `build` release nothing (`release.mjs`).

## Env layout

Same split as Arsenal, enforced by `scripts/ci/check-env-files.mjs`. `.env.config` holds non-secret values shared by both environments, `.env.config.development` and `.env.config.production` hold the per-environment ones. All three are plaintext and committed. `.env.development` and `.env.production` are dotenvx-encrypted and hold only `TOKEN`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` and, in production, `SENTINEL_INGEST_TOKEN`. A name lives in exactly one file per environment. Add a new secret to `SECRET_NAMES` in the check script and to the matching `.env.<env>.template`, then `pnpm exec dotenvx set -f .env.<env> NAME`.

`src/env/loadEnv.ts` loads `.env.keys` when present, then `.env.<env>`, `.env.config.<env>` and `.env.config`. `NODE_ENV=production` picks production and refuses to start without `.env.production`. Anything else except `test` is development, and `test` loads nothing. A real `process.env` value beats every file.

`.env.development` uses the shared Arsenal/t3-code dev key, so `DOTENV_PRIVATE_KEY_DEVELOPMENT` in t3-code decrypts it. The production key exists only on Shockwave at `/etc/pm2-user/secrets/tc-bot.keys` (`root:pm2-user`, `0440`), and the deploy symlinks `.env.keys` to it. CI holds no production secret. Never print or commit tokens, private keys, `client_secret.json` or `.env.keys`.

Development talks to the `tc-bot-dev` app and the dev guild only. Its mopup channels, announcement channel and `!tcmu` channel are dev channels, it writes `./data/metrics.dev.db`, and Sentinel stays off because `SENTINEL_INGEST_*` is unset.

## Google Sheets

Boot reads the service account from `GOOGLE_SERVICE_ACCOUNT_EMAIL` (`.env.config`) and `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` (encrypted, literal `\n` escapes are turned into newlines) through `src/helper/googleCredentials.ts`. Only when one of them is unset does it fall back to `GOOGLE_SERVICE_ACCOUNT_FILE` or `client_secret.json` in the working directory. The account is read-only and dev and production share it and the sheet. `GOOGLE_SHEET_ID` is the numeric tab id from the sheet URL, not the tab name, and `GOOGLE_SHEET_NAME` in `.env.config` skips the metadata lookup when set. Boot seeds the sheet cache from the last SQLite snapshot when present and refreshes from Google in the background; on a fresh DB with no snapshot it prefetches the sheet before logging in to Discord.

Some modules read env once at import time: the `usageTracker` database path and flush settings, the `sheetsCache` TTL, and `ENABLE_LEGACY_MESSAGE_COMMANDS`. A test that needs other values sets them before a dynamic import.

## Running it

`pnpm dev` runs `tsx watch src/tc-bot.ts` through `scripts/dev/with-dev-key.mjs`, which sets `NODE_ENV=development` and finds the dev key in `DOTENV_PRIVATE_KEY_DEVELOPMENT`, `DOTENV_DEV_KEYS_FILE`, `~/.config/dotenvx/tc-bot.keys`, `~/.config/dotenvx/arsenal.keys` or `/run/secrets/dotenvx_dev_key`. It refuses `NODE_ENV=production`. The bot loads commands and events from `.ts` under tsx and from `dist/**/*.js` after `pnpm run build`. PM2 (`ecosystem.config.cjs`) sets `NODE_ENV=production` and runs `dist/tc-bot.js`.

Restarting the bot never publishes a new or changed command. `pnpm run deploy:dev` registers the commands as guild commands on the dev guild. It refuses `NODE_ENV=production`, a token whose app id is not the dev `CLIENT_ID`, and the production app or guild from `.env.config.production`, and it never touches global commands. `pnpm run deploy` is production: global commands, then it clears the production guild's commands. CI runs it on Shockwave after each deploy as `sudo -n -u pm2-user /usr/local/sbin/tc-bot-deploy-commands` (`node dist/deployCommands.js`), because only `pm2-user` can read the production key.

`mopup` timing uses the host timezone through `getTimezoneOffset`. Channel renames start when `CHANNEL_ID1` and `CHANNEL_ID2` are set, and `CHANNEL_ID3` receives the status announcements. `/reboot` needs Administrator, `GUILD_ID` as the guild and `confirm:true`, then exits and lets PM2 restart the process.

Legacy `!` message commands run only when `ENABLE_LEGACY_MESSAGE_COMMANDS` is `true` or `1`, in `MESSAGE_COMMAND_CHANNEL_ID`. That also turns on the message content intent.

## Guardrails and tests

Replies go through `src/helper/safeDiscordResponse.ts`. Lint bans raw `reply`, `deferReply`, `followUp` and `send` in `src/` so the duplicate-message guard always runs. Command failures go through `handleCommandError`, which sends one ephemeral error and stays quiet when the interaction already expired.

Tests live in `tests/` and run with Vitest. Do not import `src/tc-bot.ts` or `src/deployCommands.ts` in a test. Both boot the bot or touch Discord on import, and lint blocks the import. Write a test for behavior a user or the sheet can break: formulas, parsing, caching, persistence, handler routing, env and deploy guards. Do not add tests that only restate a mock. Use real temp files for SQLite and delete them after the test. Coverage covers `src/helper` and `src/commands`, and it is report-only with no threshold.
