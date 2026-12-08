import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { discoverCommandFiles } from '../src/helper/commandDiscovery.js';
import type { Command } from '../src/types/index.js';

const SRC_COMMANDS_DIR = path.resolve(process.cwd(), 'src', 'commands');
const DIST_COMMANDS_DIR = path.resolve(process.cwd(), 'dist', 'commands');

function relativeStems(rootDir: string, files: string[], ext: string): string[] {
  return files.map((file) => path.relative(rootDir, file).slice(0, -ext.length));
}

describe('commandDiscovery', () => {
  it('discovers valid, uniquely named commands under src/commands', async () => {
    const files = await discoverCommandFiles(SRC_COMMANDS_DIR, '.ts');
    expect(files.length).toBeGreaterThan(0);

    const names = new Set<string>();
    for (const filePath of files) {
      const mod = await import(pathToFileURL(filePath).href);
      const command = (mod.default ?? mod) as Partial<Command>;
      expect(typeof command.execute, `missing execute in ${filePath}`).toBe('function');
      expect(typeof command.data?.toJSON, `missing data.toJSON in ${filePath}`).toBe('function');

      const json = command.data!.toJSON() as { name?: string };
      expect(typeof json.name).toBe('string');
      expect(names.has(json.name!), `duplicate command name: ${json.name}`).toBe(false);
      names.add(json.name!);
    }
  });

  it('discovers nested .ts and .js trees symmetrically', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-bot-discovery-'));
    try {
      await fs.mkdir(path.join(tmpRoot, 'aow'), { recursive: true });
      await fs.mkdir(path.join(tmpRoot, 'utility'), { recursive: true });
      await fs.writeFile(path.join(tmpRoot, 'aow', 'alpha.ts'), '');
      await fs.writeFile(path.join(tmpRoot, 'aow', 'alpha.js'), '');
      await fs.writeFile(path.join(tmpRoot, 'utility', 'beta.ts'), '');
      await fs.writeFile(path.join(tmpRoot, 'utility', 'beta.js'), '');
      await fs.writeFile(path.join(tmpRoot, 'utility', 'notes.md'), '');

      const tsFiles = await discoverCommandFiles(tmpRoot, '.ts');
      const jsFiles = await discoverCommandFiles(tmpRoot, '.js');

      expect(relativeStems(tmpRoot, tsFiles, '.ts')).toEqual([path.join('aow', 'alpha'), path.join('utility', 'beta')]);
      expect(relativeStems(tmpRoot, jsFiles, '.js')).toEqual(relativeStems(tmpRoot, tsFiles, '.ts'));
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('matches dist/commands/**/*.js when built', async () => {
    try {
      await fs.access(DIST_COMMANDS_DIR);
    } catch {
      return;
    }

    const srcFiles = await discoverCommandFiles(SRC_COMMANDS_DIR, '.ts');
    const distFiles = await discoverCommandFiles(DIST_COMMANDS_DIR, '.js');

    expect(relativeStems(DIST_COMMANDS_DIR, distFiles, '.js')).toEqual(
      relativeStems(SRC_COMMANDS_DIR, srcFiles, '.ts'),
    );
  });
});
