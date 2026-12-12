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
