import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

const LOAD_ENV_URL = pathToFileURL(path.resolve(process.cwd(), 'src/env/loadEnv.ts')).href;

describe('loadEnv', () => {
  it('loads ENV_FILE through the dotenvx config export', () => {
    const envFile = path.join('tests', 'loadenv-probe.env');
    fs.writeFileSync(envFile, 'TC_BOT_LOADENV_PROBE=ok\n');

    try {
      const output = execFileSync(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          "import './src/env/loadEnv.ts'; console.log(process.env.TC_BOT_LOADENV_PROBE ?? '');",
        ],
        {
          cwd: process.cwd(),
          env: { ...process.env, ENV_FILE: envFile, NODE_ENV: 'test' },
          encoding: 'utf8',
        },
      );

      expect(output.trim()).toBe('ok');
    } finally {
      fs.rmSync(envFile, { force: true });
    }
  });

  it('picks .env.production only when NODE_ENV=production, else .env.development', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-bot-loadenv-'));
    fs.writeFileSync(path.join(tmpDir, '.env.production'), 'TC_BOT_WHICH_ENV=prod\n');
    fs.writeFileSync(path.join(tmpDir, '.env.development'), 'TC_BOT_WHICH_ENV=dev\n');

    const runWithNodeEnv = (nodeEnv: string | undefined): string => {
      const env = { ...process.env };
      delete env.ENV_FILE;
      delete env.TC_BOT_WHICH_ENV;
      if (nodeEnv === undefined) {
        delete env.NODE_ENV;
      } else {
        env.NODE_ENV = nodeEnv;
      }
      return execFileSync(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '-e',
          `process.chdir(${JSON.stringify(tmpDir)}); await import(${JSON.stringify(LOAD_ENV_URL)}); console.log(process.env.TC_BOT_WHICH_ENV ?? '');`,
        ],
        { cwd: process.cwd(), env, encoding: 'utf8' },
      ).trim();
    };

    try {
      expect(runWithNodeEnv('production')).toBe('prod');
      expect(runWithNodeEnv('development')).toBe('dev');
      expect(runWithNodeEnv(undefined)).toBe('dev');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
