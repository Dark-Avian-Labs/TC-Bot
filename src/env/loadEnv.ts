import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { config: loadEnvFile } = require('@dotenvx/dotenvx') as typeof import('@dotenvx/dotenvx');

/**
 * Env files for one process, in load order (the first file that defines a name wins; a real
 * `process.env` value beats every file). Layout (enforced by scripts/ci/check-env-files.mjs):
 *
 *   .env.<env>          encrypted with dotenvx, secrets only. Required in production.
 *   .env.config.<env>   plaintext, non-secret values that differ per environment.
 *   .env.config         plaintext, non-secret values shared by both environments.
 *
 * NODE_ENV=test loads only `.env.test` when it exists.
 */
export function resolveEnvFilePaths(projectRoot: string, nodeEnv = process.env.NODE_ENV): string[] {
  const normalized = (nodeEnv ?? '').trim().toLowerCase();

  if (normalized === 'test') {
    const testPath = path.join(projectRoot, '.env.test');
    return fs.existsSync(testPath) ? [testPath] : [];
  }

  if (normalized && normalized !== 'production' && normalized !== 'development') {
    throw new Error(
      `[Config] Unsupported NODE_ENV "${nodeEnv}". Use production, development, or test.`,
    );
  }

  const envName = normalized === 'production' ? 'production' : 'development';
  const secretsPath = path.join(projectRoot, `.env.${envName}`);
  if (envName === 'production' && !fs.existsSync(secretsPath)) {
    throw new Error('[Config] Missing .env.production. Refusing to start production without it.');
  }
  return [
    secretsPath,
    path.join(projectRoot, `.env.config.${envName}`),
    path.join(projectRoot, '.env.config'),
  ].filter((candidate) => fs.existsSync(candidate));
}

/** Loads `.env.keys` (when present) and then the layered env files for the current NODE_ENV. */
export function loadAppEnv(projectRoot = process.cwd()): string[] {
  const keysPath = path.join(projectRoot, '.env.keys');
  if (fs.existsSync(keysPath)) {
    loadEnvFile({ path: keysPath, quiet: true });
  }

  const envFilePaths = resolveEnvFilePaths(projectRoot);
  if (envFilePaths.length === 0) {
    console.debug(`[Config] No env files found in "${projectRoot}", skipping.`);
    return envFilePaths;
  }
  try {
    loadEnvFile({ path: envFilePaths, quiet: true });
  } catch (error) {
    console.error(
      `[Config] Failed to load environment from ${envFilePaths.map((f) => `"${path.basename(f)}"`).join(', ')}.`,
    );
    throw error;
  }
  return envFilePaths;
}

if (process.env.TC_BOT_SKIP_LOAD_ENV !== '1') {
  loadAppEnv(path.resolve(process.cwd()));
}
