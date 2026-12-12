import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REST, Routes } from 'discord.js';

import {
  assertDevDeployTarget,
  assertTokenMatchesClientId,
  loadCommandDefinitions,
  readEnvConfigValues,
} from './helper/deployHelpers.js';

// Production (`pnpm run deploy`, on the server via /usr/local/sbin/tc-bot-deploy-commands as pm2-user):
//   registers global commands, then clears the production guild's commands.
// Development (`pnpm run deploy:dev`, `--dev`): registers guild commands for the dev guild only and never
//   touches global commands. Refuses NODE_ENV=production and any production app or guild id.
const isDev = process.argv.includes('--dev');
const startNodeEnv = process.env.NODE_ENV;
if (isDev && (startNodeEnv ?? '').trim().toLowerCase() === 'production') {
  throw new Error('[DEPLOY] deploy:dev refuses to run with NODE_ENV=production');
}
process.env.NODE_ENV = isDev ? 'development' : 'production';
await import('./env/loadEnv.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const COMMAND_EXTENSION = __filename.endsWith('.ts') ? '.ts' : '.js';

const token = process.env.TOKEN;
if (!token || token.startsWith('encrypted:')) {
  console.error(
    `[DEPLOY] Missing or still encrypted TOKEN (is DOTENV_PRIVATE_KEY_${isDev ? 'DEVELOPMENT' : 'PRODUCTION'} available?).`,
  );
  throw new Error('Missing TOKEN in environment variables');
}
const TOKEN = token;

const rest = new REST({ version: '10' }).setToken(TOKEN);

(async function deployCommands(): Promise<void> {
  try {
    const commands = await loadCommandDefinitions(
      path.join(__dirname, 'commands'),
      COMMAND_EXTENSION,
    );
    console.log(`[DEPLOY] Loaded ${commands.length} commands.`);
    if (commands.length === 0) {
      throw new Error('No commands loaded; refusing to overwrite the command list with nothing');
    }
    console.log(
      `[DEPLOY] Commands: ${commands.map((c) => (c as { name: string }).name).join(', ')}`,
    );
    if (isDev) await deployDev(commands);
    else await deployProduction(commands);
  } catch (error) {
    console.error('[DEPLOY] Failed to deploy commands:', error);
    process.exitCode = 1;
  }
})();

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name} in environment variables`);
  return value;
}

async function deployDev(commands: unknown[]): Promise<void> {
  const clientId = requireEnv('CLIENT_ID');
  const guildId = requireEnv('GUILD_ID');
  const prodConfigPath = path.join(process.cwd(), '.env.config.production');
  const prod = fs.existsSync(prodConfigPath)
    ? readEnvConfigValues(fs.readFileSync(prodConfigPath, 'utf8'))
    : {};
  assertDevDeployTarget({
    nodeEnv: startNodeEnv,
    token: TOKEN,
    clientId,
    guildId,
    prodClientId: prod.CLIENT_ID,
    prodGuildId: prod.GUILD_ID,
  });

  console.log(
    `[DEPLOY] Target: guild ${guildId} for application ${clientId} (development, no global commands).`,
  );
  const data = (await rest.put(Routes.applicationGuildCommands(clientId, guildId), {
    body: commands,
  })) as unknown[];
  console.log(`[DEPLOY] Successfully deployed ${data.length} guild commands to ${guildId}.`);
}

async function deployProduction(commands: unknown[]): Promise<void> {
  const clientId = requireEnv('CLIENT_ID');
  const guildId = requireEnv('GUILD_ID');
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
