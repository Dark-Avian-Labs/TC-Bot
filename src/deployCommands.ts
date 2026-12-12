import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REST, Routes } from 'discord.js';

import { assertTokenMatchesClientId, loadCommandDefinitions } from './helper/deployHelpers.js';

process.env.ENV_FILE = '.env.production';
await import('./env/loadEnv.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const token = process.env.TOKEN;
if (!token) {
  console.error('[DEPLOY] Missing TOKEN in environment variables.');
  throw new Error('Missing TOKEN in environment variables');
}
const TOKEN = token;

const rest = new REST({ version: '10' }).setToken(TOKEN);

(async function deployCommands(): Promise<void> {
  try {
    const commands = await loadCommands();
    await deployNewCommands(commands);
  } catch (error) {
    console.error('[DEPLOY] Failed to deploy commands:', error);
    process.exitCode = 1;
  }
})();

async function loadCommands(): Promise<unknown[]> {
  const commands = await loadCommandDefinitions(path.join(__dirname, 'commands'), '.ts');
  console.log(`[DEPLOY] Loaded ${commands.length} commands.`);
  return commands;
}

async function deployNewCommands(commands: unknown[]): Promise<void> {
  console.log(`[DEPLOY] About to deploy ${commands.length} commands.`);
  console.log(`[DEPLOY] Commands: ${commands.map((c) => (c as { name: string }).name).join(', ')}`);

  const clientId = process.env.CLIENT_ID;
  if (!clientId) {
    throw new Error('Missing CLIENT_ID in environment variables');
  }

  const guildId = process.env.GUILD_ID;
  if (!guildId) {
    throw new Error('Missing GUILD_ID in environment variables');
  }

  assertTokenMatchesClientId(TOKEN, clientId);

  console.log(`[DEPLOY] Target: global deployment via .env.production.`);
  console.log(`[DEPLOY] Guild commands will be cleared (${guildId}).`);
  console.log('[DEPLOY] Starting in 3 seconds... (Ctrl+C to cancel)');
  await new Promise((resolve) => setTimeout(resolve, 3000));

  const globalData = (await rest.put(Routes.applicationCommands(clientId), {
    body: commands,
  })) as unknown[];
  console.log(`[DEPLOY] Successfully deployed ${globalData.length} global commands.`);

  await rest.put(Routes.applicationGuildCommands(clientId, guildId), {
    body: [],
  });
  console.log(`[DEPLOY] Cleared guild commands (${guildId}).`);
}
