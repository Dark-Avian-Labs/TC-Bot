import { pathToFileURL } from 'node:url';

import type { Command } from '../types/index.js';
import { discoverCommandFiles } from './commandDiscovery.js';

/** The application id is the base64 of the first segment of a bot token. */
export function applicationIdFromBotToken(token: string): string | null {
  const part = token.split('.')[0];
  if (!part) return null;
  const padded = part + '='.repeat((4 - (part.length % 4)) % 4);
  const id = Buffer.from(padded, 'base64').toString('utf8');
  return /^\d{17,20}$/.test(id) ? id : null;
}

export function assertTokenMatchesClientId(token: string, clientId: string): void {
  const tokenAppId = applicationIdFromBotToken(token);
  if (tokenAppId && tokenAppId !== clientId) {
    throw new Error(
      `TOKEN belongs to application ${tokenAppId}, but CLIENT_ID is ${clientId}. They must be the same Discord app.`,
    );
  }
}

/** Imports every command file under `root` and returns the slash command JSON Discord expects. */
export async function loadCommandDefinitions(
  root: string,
  extension: '.js' | '.ts',
): Promise<unknown[]> {
  const commands: unknown[] = [];
  const files = await discoverCommandFiles(root, extension);
  for (const filePath of files) {
    try {
      const mod = await import(pathToFileURL(filePath).href);
      const command = mod.default ?? mod;
      if (command?.data && command?.execute) {
        commands.push((command as Command).data.toJSON());
      } else {
        console.warn(`[DEPLOY] Skipping invalid command: ${filePath}`);
      }
    } catch (err) {
      console.error(`[DEPLOY] Failed to load command: ${filePath}`, err);
    }
  }
  return commands;
}

/** Reads NAME=value pairs from a plaintext env file (comments and blank lines skipped, quotes stripped). */
export function readEnvConfigValues(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

export interface DevDeployTarget {
  nodeEnv: string | undefined;
  token: string;
  clientId: string;
  guildId: string;
  prodClientId?: string;
  prodGuildId?: string;
}

/**
 * Guard for `pnpm run deploy:dev`: only ever the dev app and the dev guild. Throws when NODE_ENV is
 * production, when the token's application cannot be read or is not CLIENT_ID, or when the app or guild
 * is the production one from .env.config.production.
 */
export function assertDevDeployTarget(target: DevDeployTarget): void {
  if ((target.nodeEnv ?? '').trim().toLowerCase() === 'production') {
    throw new Error('deploy:dev refuses to run with NODE_ENV=production');
  }
  const tokenAppId = applicationIdFromBotToken(target.token);
  if (!tokenAppId) {
    throw new Error('deploy:dev could not read the application id from TOKEN; refusing to deploy');
  }
  if (tokenAppId !== target.clientId) {
    throw new Error(
      `TOKEN belongs to application ${tokenAppId}, but the development CLIENT_ID is ${target.clientId}; refusing to deploy`,
    );
  }
  if (target.prodClientId && target.clientId === target.prodClientId) {
    throw new Error(`deploy:dev refuses the production application ${target.clientId}`);
  }
  if (target.prodGuildId && target.guildId === target.prodGuildId) {
    throw new Error(`deploy:dev refuses the production guild ${target.guildId}`);
  }
}
