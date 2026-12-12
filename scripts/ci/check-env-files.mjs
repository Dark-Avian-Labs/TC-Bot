#!/usr/bin/env node
// Fails when a tracked dotenv file could leak a secret. Never prints values, only file and variable names.
// Same layout as Arsenal (Dark-Avian-Labs/Arsenal scripts/ci/check-env-files.mjs), for a single-app repo:
//   .env.config, .env.config.development, .env.config.production   PLAINTEXT, committed, never secret:
//        no DOTENV_PUBLIC_KEY, no "encrypted:" values, no secret-looking NAME, no secret-looking VALUE.
//   .env.development, .env.production   ENCRYPTED (dotenvx), only names from SECRET_NAMES, every value "encrypted:".
//   .env.<env>.template   names only (`NAME=` with no value), names from SECRET_NAMES.
//   A variable name lives in exactly ONE file per environment (so the load order cannot matter).
//   No tracked .env.keys / *.keys / client_secret.json, and .gitignore must ignore .env.keys.
// Run from the repo root: node scripts/ci/check-env-files.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split('\0')
  .filter(Boolean);

const SECRET_NAMES = new Set([
  'TOKEN',
  'SENTINEL_INGEST_TOKEN',
  'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY',
]);
const SECRET_NAME_RE = /(SECRET|TOKEN|PRIVATE|PASSWORD|WEBHOOK|CREDENTIAL|SIGNING|_KEY$|^KEY$)/i;
const SECRET_VALUE_RE =
  /^(sk_|rk_|whsec_|ghp_|gho_|github_pat_|glpat-|xox[bap]-)|-----BEGIN [A-Z ]*PRIVATE KEY|:\/\/[^/\s:@]+:[^/\s@]+@/;
const DISCORD_TOKEN_RE = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}$/;

const parseEnv = (p) => {
  const out = [];
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/);
    if (m) out.push([m[1], m[2].trim().replace(/^["']|["']$/g, '')]);
  }
  return out;
};

const problems = [];
const has = (p) => tracked.includes(p);

for (const p of tracked) {
  const b = p.split('/').pop();
  if (b === '.env.keys' || b.endsWith('.keys') || b.startsWith('.env.keys.'))
    problems.push(`${p}: key file is tracked`);
  if (b === 'client_secret.json') problems.push(`${p}: Google service account file is tracked`);
  if (b === '.env' || b === '.env.local') problems.push(`${p}: local env file is tracked`);
}

const envsOf = (n) =>
  n.endsWith('.development')
    ? ['development']
    : n.endsWith('.production')
      ? ['production']
      : ['development', 'production'];
const seenByEnv = { development: new Map(), production: new Map() };

for (const n of [
  '.env.config',
  '.env.config.development',
  '.env.config.production',
  '.env.development',
  '.env.production',
]) {
  if (!has(n)) {
    problems.push(`${n}: missing`);
    continue;
  }
  const encryptedFile = n === '.env.development' || n === '.env.production';
  let hasPublicKey = false;
  for (const [name, value] of parseEnv(n)) {
    if (name.startsWith('DOTENV_PUBLIC_KEY')) {
      hasPublicKey = true;
      if (!encryptedFile)
        problems.push(`${n}: plaintext config file carries ${name} (it must not be encrypted)`);
      continue;
    }
    for (const env of envsOf(n)) {
      const seen = seenByEnv[env];
      if (seen.has(name))
        problems.push(
          `${n}: ${name} is also defined in ${seen.get(name)} (one file per variable and environment)`,
        );
      else seen.set(name, n);
    }
    if (encryptedFile) {
      if (!value.startsWith('encrypted:')) problems.push(`${n}: ${name} is not encrypted`);
      if (!SECRET_NAMES.has(name))
        problems.push(
          `${n}: ${name} is not a known secret (allowed: SECRET_NAMES in scripts/ci/check-env-files.mjs); config belongs in .env.config*`,
        );
    } else {
      if (value.startsWith('encrypted:'))
        problems.push(`${n}: ${name} is encrypted but this is a plaintext config file`);
      if (SECRET_NAMES.has(name) || SECRET_NAME_RE.test(name))
        problems.push(`${n}: secret-looking name ${name} in a plaintext config file`);
      if (SECRET_VALUE_RE.test(value) || DISCORD_TOKEN_RE.test(value))
        problems.push(`${n}: ${name} has a secret-looking value`);
    }
  }
  if (encryptedFile && !hasPublicKey) problems.push(`${n}: no DOTENV_PUBLIC_KEY (not encrypted)`);
}

for (const p of tracked.filter((q) => /^\.env\.(development|production)\.template$/.test(q))) {
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) {
      problems.push(`${p}: unparsable line`);
      continue;
    }
    if (m[2].trim() !== '') problems.push(`${p}: ${m[1]} has a value (templates list names only)`);
    if (!SECRET_NAMES.has(m[1])) problems.push(`${p}: ${m[1]} is not in the secret allowlist`);
  }
}

const gitignore = fs.existsSync('.gitignore') ? fs.readFileSync('.gitignore', 'utf8') : '';
if (!/\.env\.keys/.test(gitignore)) problems.push('.gitignore: does not ignore .env.keys');

if (problems.length > 0) {
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    '[env-check] FAILED. Fix the files listed above (if a real secret was committed, rotate it first).',
  );
  process.exit(1);
}
console.log('[env-check] ok: env layout valid, no plaintext secrets, no tracked key files');
