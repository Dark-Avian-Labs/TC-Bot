import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applicationIdFromBotToken,
  assertDevDeployTarget,
  assertTokenMatchesClientId,
  loadCommandDefinitions,
  readEnvConfigValues,
} from '../src/helper/deployHelpers.js';
import { silenceConsole } from './fakes.js';

/** Discord bot tokens start with the application id, base64-encoded without padding. */
function tokenFor(applicationId: string): string {
  const head = Buffer.from(applicationId).toString('base64').replace(/=+$/, '');
  return `${head}.GabcDe.not-a-real-secret-value`;
}

describe('applicationIdFromBotToken', () => {
  it.each(['123456789012345678', '12345678901234567', '12345678901234567890'])(
    'reads the application id %s out of the token',
    (id) => {
      expect(applicationIdFromBotToken(tokenFor(id))).toBe(id);
    },
  );

  it.each([
    ['an empty token', ''],
    ['a token without a first segment', '.abc.def'],
    ['a first segment that is not an id', 'bm90LWFuLWlk.abc.def'],
    ['an id that is too short', tokenFor('1234567890123456')],
    ['an id that is too long', tokenFor('123456789012345678901')],
  ])('returns null for %s', (_label, token) => {
    expect(applicationIdFromBotToken(token)).toBeNull();
  });
});

describe('assertTokenMatchesClientId', () => {
  it('accepts a token that belongs to the configured application', () => {
    expect(() => assertTokenMatchesClientId(tokenFor('123456789012345678'), '123456789012345678')).not.toThrow();
  });

  it('refuses to deploy commands with another application’s token', () => {
    expect(() => assertTokenMatchesClientId(tokenFor('123456789012345678'), '999999999999999999')).toThrow(
      'TOKEN belongs to application 123456789012345678, but CLIENT_ID is 999999999999999999. They must be the same Discord app.',
    );
  });

  it('lets a token it cannot decode through, because Discord will reject it itself', () => {
    expect(() => assertTokenMatchesClientId('opaque-token', '123456789012345678')).not.toThrow();
  });
});

describe('loadCommandDefinitions', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-bot-deploy-'));
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module' }));
    silenceConsole();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  async function writeCommand(relativePath: string, source: string) {
    const file = path.join(root, relativePath);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, source);
  }

  const validCommand = (name: string) =>
    `export default { data: { toJSON: () => ({ name: '${name}' }) }, execute: async () => {} };`;

  it('collects the JSON of every valid command in nested folders, in path order', async () => {
    await writeCommand('utility/zeta.js', validCommand('zeta'));
    await writeCommand('aow/alpha.js', validCommand('alpha'));
    await writeCommand('aow/notes.md', 'not a command');

    expect(await loadCommandDefinitions(root, '.js')).toEqual([{ name: 'alpha' }, { name: 'zeta' }]);
  });

  it('accepts a module that exports the command directly instead of as default', async () => {
    await writeCommand(
      'named.js',
      "export const data = { toJSON: () => ({ name: 'named' }) }; export const execute = async () => {};",
    );

    expect(await loadCommandDefinitions(root, '.js')).toEqual([{ name: 'named' }]);
  });

  it('skips files that are not commands and files that fail to load, but keeps the rest', async () => {
    const consoleSpies = silenceConsole();
    await writeCommand('good.js', validCommand('good'));
    await writeCommand('no-execute.js', "export default { data: { toJSON: () => ({ name: 'broken' }) } };");
    await writeCommand('throws.js', "throw new Error('boom at import');");

    expect(await loadCommandDefinitions(root, '.js')).toEqual([{ name: 'good' }]);
    expect(consoleSpies.warn).toHaveBeenCalledWith(expect.stringContaining('[DEPLOY] Skipping invalid command:'));
    expect(consoleSpies.error).toHaveBeenCalledWith(
      expect.stringContaining('[DEPLOY] Failed to load command:'),
      expect.objectContaining({ message: 'boom at import' }),
    );
  });

  it('returns the slash commands the bot really ships', async () => {
    const definitions = (await loadCommandDefinitions(path.resolve(process.cwd(), 'src', 'commands'), '.ts')) as {
      name: string;
      description: string;
    }[];

    expect(definitions.map((definition) => definition.name).sort()).toEqual([
      'damage',
      'gearcheck',
      'healtroop',
      'help',
      'its',
      'metrics',
      'mopup',
      'ping',
      'reboot',
    ]);
    for (const definition of definitions) {
      expect(definition.description.length, `${definition.name} needs a description`).toBeGreaterThan(0);
      expect(
        definition.description.length,
        `${definition.name} description is too long for Discord`,
      ).toBeLessThanOrEqual(100);
    }
  });
});

describe('readEnvConfigValues', () => {
  it('reads names and values and skips comments', () => {
    expect(readEnvConfigValues('# c\nCLIENT_ID=1\n\nGUILD_ID="2"\nexport X=3\n')).toEqual({
      CLIENT_ID: '1',
      GUILD_ID: '2',
      X: '3',
    });
  });
});

describe('assertDevDeployTarget', () => {
  const dev = '123456789012345678';
  const base = {
    nodeEnv: 'development',
    token: tokenFor(dev),
    clientId: dev,
    guildId: '111111111111111111',
    prodClientId: '999999999999999999',
    prodGuildId: '222222222222222222',
  };

  it('accepts the dev app on the dev guild', () => {
    expect(() => assertDevDeployTarget(base)).not.toThrow();
    expect(() => assertDevDeployTarget({ ...base, nodeEnv: undefined })).not.toThrow();
  });

  it('refuses NODE_ENV=production', () => {
    expect(() => assertDevDeployTarget({ ...base, nodeEnv: 'production' })).toThrow('NODE_ENV=production');
  });

  it('refuses a token it cannot read', () => {
    expect(() => assertDevDeployTarget({ ...base, token: 'opaque-token' })).toThrow(
      'could not read the application id',
    );
  });

  it('refuses a token of another application', () => {
    expect(() => assertDevDeployTarget({ ...base, token: tokenFor('999999999999999999') })).toThrow(
      'TOKEN belongs to application 999999999999999999',
    );
  });

  it('refuses the production application', () => {
    expect(() =>
      assertDevDeployTarget({ ...base, token: tokenFor('999999999999999999'), clientId: '999999999999999999' }),
    ).toThrow('production application');
  });

  it('refuses the production guild', () => {
    expect(() => assertDevDeployTarget({ ...base, guildId: '222222222222222222' })).toThrow('production guild');
  });
});
