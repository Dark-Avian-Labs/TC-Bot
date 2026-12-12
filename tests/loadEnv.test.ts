import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const LOAD_ENV_URL = pathToFileURL(path.resolve(process.cwd(), 'src/env/loadEnv.ts')).href;

function runLoadEnv(cwd: string, nodeEnv: string | undefined, names: string[]): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of [
    ...names,
    'DOTENV_PRIVATE_KEY_DEVELOPMENT',
    'DOTENV_PRIVATE_KEY_PRODUCTION',
    'TC_BOT_SKIP_LOAD_ENV',
  ]) {
    delete env[name];
  }
  if (nodeEnv === undefined) delete env.NODE_ENV;
  else env.NODE_ENV = nodeEnv;
  return execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `process.chdir(${JSON.stringify(cwd)}); await import(${JSON.stringify(LOAD_ENV_URL)}); console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map((n) => [n, process.env[n] ?? null]))));`,
    ],
    { cwd: process.cwd(), env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
    .trim()
    .split('\n')
    .at(-1) as string;
}

describe('loadEnv', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-bot-loadenv-'));
    fs.writeFileSync(path.join(dir, '.env.production'), 'TC_SECRET=prod-secret\n');
    fs.writeFileSync(path.join(dir, '.env.development'), 'TC_SECRET=dev-secret\n');
    fs.writeFileSync(path.join(dir, '.env.config.production'), 'TC_WHICH=prod\n');
    fs.writeFileSync(path.join(dir, '.env.config.development'), 'TC_WHICH=dev\n');
    fs.writeFileSync(path.join(dir, '.env.config'), 'TC_SHARED=both\n');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const names = ['TC_SECRET', 'TC_WHICH', 'TC_SHARED'];

  it('layers .env.production, .env.config.production and .env.config in production', () => {
    expect(JSON.parse(runLoadEnv(dir, 'production', names))).toEqual({
      TC_SECRET: 'prod-secret',
      TC_WHICH: 'prod',
      TC_SHARED: 'both',
    });
  });

  it('uses the development files for NODE_ENV=development and when NODE_ENV is unset', () => {
    const expected = { TC_SECRET: 'dev-secret', TC_WHICH: 'dev', TC_SHARED: 'both' };
    expect(JSON.parse(runLoadEnv(dir, 'development', names))).toEqual(expected);
    expect(JSON.parse(runLoadEnv(dir, undefined, names))).toEqual(expected);
  });

  it('loads no project env files under NODE_ENV=test', () => {
    expect(JSON.parse(runLoadEnv(dir, 'test', names))).toEqual({ TC_SECRET: null, TC_WHICH: null, TC_SHARED: null });
  });

  it('refuses to start production without .env.production', () => {
    fs.rmSync(path.join(dir, '.env.production'));
    expect(() => runLoadEnv(dir, 'production', names)).toThrow(/Missing \.env\.production/);
  });

  it('refuses an unknown NODE_ENV', () => {
    expect(() => runLoadEnv(dir, 'staging', names)).toThrow(/Unsupported NODE_ENV/);
  });

  it('decrypts the secrets file with the key from .env.keys', async () => {
    const require = (await import('node:module')).createRequire(import.meta.url);
    const { set } = require('@dotenvx/dotenvx') as typeof import('@dotenvx/dotenvx');
    const prodFile = path.join(dir, '.env.production');
    fs.writeFileSync(prodFile, '');
    await set('TC_SECRET', 'line1\nline2', {
      path: prodFile,
      envKeysFile: path.join(dir, '.env.keys'),
      encrypt: true,
      quiet: true,
    } as never);
    expect(fs.readFileSync(prodFile, 'utf8')).toMatch(/TC_SECRET="?encrypted:/);
    // dotenvx writes the generated private key to .env.keys next to the file
    expect(fs.existsSync(path.join(dir, '.env.keys'))).toBe(true);
    expect(JSON.parse(runLoadEnv(dir, 'production', names)).TC_SECRET).toBe('line1\nline2');
  });
});
