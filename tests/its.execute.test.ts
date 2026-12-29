import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import its from '../src/commands/aow/its.js';
import { clearAllSheetCache } from '../src/helper/sheetsCache.js';
import {
  createFakeClient,
  createFakeInteraction,
  createFakeSheetsClient,
  lastCallArg,
  lastEmbed,
  sheetValues,
  silenceConsole,
} from './fakes.js';

const SHEET_ID = 42;

const troops = [
  { troopName: 'Rifleman', troopTier: 12, troopType: 'Infantry', troopUnits: 100, isNPC: 'N' },
  { troopName: 'Sniper', troopTier: 12, troopType: 'Walker', troopUnits: 1000, isNPC: 'N' },
  { troopName: 'Pilot', troopTier: 12, troopType: 'Airship', troopUnits: 5000, isNPC: 'N' },
  { troopName: 'Rifleman NPC', troopTier: 12, troopType: 'Infantry', troopUnits: 1, isNPC: 'Y' },
  { troopName: 'Tier 11 Rifleman', troopTier: 11, troopType: 'Infantry', troopUnits: 1, isNPC: 'N' },
];

function clientWith(rows: Record<string, unknown>[]) {
  const sheet = createFakeSheetsClient({ sheetId: SHEET_ID, title: 'Troops', values: sheetValues(rows) });
  return { ...sheet, discord: createFakeClient({ sheets: sheet.client }) };
}

beforeEach(() => {
  vi.stubEnv('GOOGLE_SHEET_ID', String(SHEET_ID));
  vi.stubEnv('GOOGLE_SHEET_NAME', '');
  silenceConsole();
});

afterEach(() => {
  clearAllSheetCache();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('/its execute', () => {
  it('lists what the skill can kill, most kills first, ignoring NPCs and other tiers', async () => {
    const { discord } = clientWith(troops);
    const { interaction, deferReply, editReply } = createFakeInteraction({
      options: { level: 30, leadership: 500_000, tier: 12 },
      client: discord,
    });

    await its.execute(interaction);

    expect(deferReply).toHaveBeenCalledOnce();
    const embed = lastEmbed(editReply);
    expect(embed.title).toBe('Ignore Tier Suppression');
    const [field] = embed.fields ?? [];
    expect(field.name).toBe('500,000 leadership with level 30 iTS skill vs 0% TDR can kill:');
    // 0.005 * 500000 * 30 = 75000 damage; 75000 / units per troop, rounded down.
    expect(field.value).toBe('```\n- 750x Rifleman (T12 INF)\n- 75x Sniper (T12 WLK)\n- 15x Pilot (T12 AIR)```');
  });

  it('replies directly without deferring when the sheet cache is already warm', async () => {
    const { discord } = clientWith(troops);
    const cold = createFakeInteraction({
      options: { level: 30, leadership: 500_000, tier: 12 },
      client: discord,
    });
    await its.execute(cold.interaction);
    expect(cold.deferReply).toHaveBeenCalledOnce();

    const warm = createFakeInteraction({
      options: { level: 30, leadership: 500_000, tier: 12 },
      client: discord,
    });
    await its.execute(warm.interaction);
    expect(warm.deferReply).not.toHaveBeenCalled();
    expect(warm.reply).toHaveBeenCalledOnce();
  });

  it('scales the kill count by the target damage reduction', async () => {
    const { discord } = clientWith(troops);
    const { interaction, editReply } = createFakeInteraction({
      options: { level: 30, leadership: 500_000, tier: 12, tdr: 20 },
      client: discord,
    });

    await its.execute(interaction);

    const [field] = lastEmbed(editReply).fields ?? [];
    expect(field.name).toContain('vs 20% TDR');
    expect(field.value).toContain('- 600x Rifleman');
  });

  it.each([
    ['above 100% is capped', 150, 'No usable troop data found'],
    ['below 0% is treated as none', -30, '- 750x Rifleman'],
  ])('a TDR %s', async (_label, tdr, expected) => {
    const { discord } = clientWith(troops);
    const { interaction, editReply } = createFakeInteraction({
      options: { level: 30, leadership: 500_000, tier: 12, tdr },
      client: discord,
    });

    await its.execute(interaction);

    const embed = lastEmbed(editReply);
    expect(JSON.stringify(embed)).toContain(expected);
  });

  it.each([null, 0, 61])('rejects skill level %s', async (level) => {
    const { discord, valuesGet } = clientWith(troops);
    const { interaction, reply, deferReply } = createFakeInteraction({
      options: { level, leadership: 1000, tier: 12 },
      client: discord,
    });

    await its.execute(interaction);

    expect(lastCallArg<{ content: string; flags: number }>(reply).content).toContain(
      `You entered skill level ${level}.`,
    );
    expect(lastCallArg<{ flags: number }>(reply).flags).toBe(64);
    expect(deferReply).not.toHaveBeenCalled();
    expect(valuesGet).not.toHaveBeenCalled();
  });

  it('rejects missing or non-positive leadership', async () => {
    const missing = createFakeInteraction({ options: { level: 10, leadership: null, tier: 12 } });
    await its.execute(missing.interaction);
    expect(lastCallArg(missing.reply)).toMatchObject({ content: 'Missing required parameters', flags: 64 });

    for (const leadership of [0, -100]) {
      const invalid = createFakeInteraction({ options: { level: 10, leadership, tier: 12 } });
      await its.execute(invalid.interaction);
      expect(lastCallArg(invalid.reply)).toMatchObject({ content: 'Leadership must be at least 1.', flags: 64 });
    }
  });

  it.each([0, 13])('rejects tier %s', async (tier) => {
    const { interaction, reply } = createFakeInteraction({ options: { level: 10, leadership: 1000, tier } });

    await its.execute(interaction);

    expect(lastCallArg(reply)).toMatchObject({ content: 'Tier must be between 1 and 12.', flags: 64 });
  });

  it('accepts the boundary values: skill level 60 and tiers 1 and 12', async () => {
    const { discord } = clientWith([{ ...troops[0], troopTier: 1 }]);
    const { interaction, editReply } = createFakeInteraction({
      options: { level: 60, leadership: 1000, tier: 1 },
      client: discord,
    });

    await its.execute(interaction);

    expect(JSON.stringify(lastEmbed(editReply))).toContain('- 3x Rifleman (T1 INF)');
  });

  it('explains an empty result', async () => {
    const { discord } = clientWith(troops);
    const { interaction, editReply } = createFakeInteraction({
      options: { level: 1, leadership: 10, tier: 12 },
      client: discord,
    });

    await its.execute(interaction);

    expect(lastEmbed(editReply).description).toBe(
      'No usable troop data found (rows are empty, invalid, or would result in 0 kills).',
    );
  });

  it('says so when the sheet is unavailable or unconfigured', async () => {
    const noSheets = createFakeInteraction({
      options: { level: 10, leadership: 1000, tier: 12 },
      client: createFakeClient({ sheets: null }),
    });
    await its.execute(noSheets.interaction);
    expect(lastCallArg(noSheets.reply)).toMatchObject({ content: 'Google Sheets is not available.' });

    vi.stubEnv('GOOGLE_SHEET_ID', '');
    const { discord } = clientWith(troops);
    const noId = createFakeInteraction({ options: { level: 10, leadership: 1000, tier: 12 }, client: discord });
    await its.execute(noId.interaction);
    expect(lastCallArg(noId.reply)).toMatchObject({
      content: 'Google Sheet is not configured (missing GOOGLE_SHEET_ID).',
    });
  });
});
