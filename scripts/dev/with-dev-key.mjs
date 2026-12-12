#!/usr/bin/env node
// Runs a command with DOTENV_PRIVATE_KEY_DEVELOPMENT in ITS environment only (never on argv, never printed),
// and NODE_ENV=development. Same idea as Arsenal's scripts/dev/with-dev-key.mjs.
//   node scripts/dev/with-dev-key.mjs -- tsx watch src/tc-bot.ts
// .env.development is encrypted with the shared Arsenal/t3-code dev key. Key source, first match wins:
//   1. DOTENV_PRIVATE_KEY_DEVELOPMENT already set in the environment (t3-code: Podman secret type=env)
//   2. DOTENV_DEV_KEYS_FILE=<path>, a file with one line DOTENV_PRIVATE_KEY_DEVELOPMENT=<64 hex>
//   3. ~/.config/dotenvx/tc-bot.keys, then ~/.config/dotenvx/arsenal.keys (same key)
//   4. /run/secrets/dotenvx_dev_key (Podman/Docker secret file; the bare key or the KEY=value line)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sep = process.argv.indexOf('--');
const cmd = sep === -1 ? process.argv.slice(2) : process.argv.slice(sep + 1);
if (cmd.length === 0) {
  console.error('usage: with-dev-key.mjs -- <command> [args...]');
  process.exit(2);
}
if ((process.env.NODE_ENV ?? '').trim().toLowerCase() === 'production') {
  console.error('[dev-key] refusing to run with NODE_ENV=production');
  process.exit(1);
}

const env = { ...process.env, NODE_ENV: 'development' };
if (!env.DOTENV_PRIVATE_KEY_DEVELOPMENT) {
  const candidates = [
    env.DOTENV_DEV_KEYS_FILE,
    path.join(os.homedir(), '.config', 'dotenvx', 'tc-bot.keys'),
    path.join(os.homedir(), '.config', 'dotenvx', 'arsenal.keys'),
    '/run/secrets/dotenvx_dev_key',
  ].filter(Boolean);
  for (const file of candidates) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const m =
      text.match(/^DOTENV_PRIVATE_KEY_DEVELOPMENT="?([0-9a-f]{64})"?\s*$/m) ??
      text.match(/^\s*([0-9a-f]{64})\s*$/);
    if (m) {
      env.DOTENV_PRIVATE_KEY_DEVELOPMENT = m[1];
      break;
    }
    console.error(`[dev-key] ${file} has no DOTENV_PRIVATE_KEY_DEVELOPMENT=<64 hex> line`);
  }
  if (!env.DOTENV_PRIVATE_KEY_DEVELOPMENT) {
    console.error(
      '[dev-key] no development key found; encrypted values stay encrypted (see scripts/dev/with-dev-key.mjs)',
    );
  }
}

const child = spawn(cmd[0], cmd.slice(1), {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32',
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
