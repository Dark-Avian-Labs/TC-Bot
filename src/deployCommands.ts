import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REST, Routes } from 'discord.js';

import { assertTokenMatchesClientId, loadCommandDefinitions } from './helper/deployHelpers.js';

// Production registration: global commands, then clear the production guild's commands.
// Runs on the server (/usr/local/sbin/tc-bot-deploy-commands as pm2-user), where .env.keys points at the
// server-only production key. CI never holds that key.
process.env.NODE_ENV = 'production';
await import('./env/loadEnv.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const COMMAND_EXTENSION = __filename.endsWith('.ts') ? '.ts' : '.js';

const token = process.env.TOKEN;
if (!token || token.startsWith('encrypted:')) {
  console.error(
    '[DEPLOY] Missing or still encrypted TOKEN (is DOTENV_PRIVATE_KEY_PRODUCTION available?).',
  );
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
  const commands = await loadCommandDefinitions(
    path.join(__dirname, 'commands'),
    COMMAND_EXTENSION,
  );
  console.log(`[DEPLOY] Loaded ${commands.length} commands.`);
  return commands;
}

async function deployNewCommands(commands: unknown[]): Promise<void> {
  if (commands.length === 0) {
    throw new Error(
      'No commands loaded; refusing to overwrite the global command list with nothing',
    );
  }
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

  console.log(`[DEPLOY] Target: global deployment for application ${clientId} (production).`);
  console.log(`[DEPLOY] Guild commands will be cleared (${guildId}).`);

  const globalData = (await rest.put(Routes.applicationCommands(clientId), {
    body: commands,
  })) as unknown[];
  console.log(`[DEPLOY] Successfully deployed ${globalData.length} global commands.`);

  await rest.put(Routes.applicationGuildCommands(clientId, guildId), {
    body: [],
  });
  console.log(`[DEPLOY] Cleared guild commands (${guildId}).`);
}
