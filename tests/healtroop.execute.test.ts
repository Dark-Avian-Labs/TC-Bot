import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import healtroop from '../src/commands/aow/healtroop.js';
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

const riflemanRow = {
  troopName: 'Rifleman',
  troopTier: 12,
  troopType: 'Infantry',
  troopUnits: 100,
  isNPC: 'N',
  foodCost: '1,000',
  smCost: 10,
  mchealCost: '5',
};

function clientWith(rows: Record<string, unknown>[]) {
  const sheet = createFakeSheetsClient({ sheetId: SHEET_ID, title: 'Troops', values: sheetValues(rows) });
  return { ...sheet, discord: createFakeClient({ sheets: sheet.client }) };
}

type EmbedField = { name: string; value: string };

function fields(embed: { fields?: EmbedField[] }): EmbedField[] {
  return embed.fields ?? [];
}

let consoleSpies: ReturnType<typeof silenceConsole>;

beforeEach(() => {
  vi.stubEnv('GOOGLE_SHEET_ID', String(SHEET_ID));
  vi.stubEnv('GOOGLE_SHEET_NAME', '');
  consoleSpies = silenceConsole();
});

afterEach(() => {
  clearAllSheetCache();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('/healtroop execute', () => {
  it('prices the injured troops from the sheet, with the discount tier and a cheaper-batch tip', async () => {
    const { discord } = clientWith([
      riflemanRow,
      { ...riflemanRow, troopName: 'Rifleman NPC', isNPC: 'Y' },
      { ...riflemanRow, troopName: 'Tier 11 Rifleman', troopTier: 11 },
    ]);
    const { interaction, deferReply, editReply } = createFakeInteraction({
      options: { amount: 100, tier: 12, type: 'Infantry' },
      client: discord,
    });

    await healtroop.execute(interaction);

    expect(deferReply).toHaveBeenCalledOnce();
    const embed = lastEmbed(editReply);
    expect(embed.title).toBe('Healing cost:');
    expect(fields(embed)[0].value).toContain('100x Rifleman (T12 Infantry)');
    const [, cost] = fields(embed);
    expect(cost.name).toBe('Rifleman — 100x @ 100 units each');
    expect(cost.value).toContain('Total Units: 10,000 @ 25% of training costs.');
    expect(cost.value).toContain('Food::  25,000');
    expect(cost.value).toContain('SM::    250');
    expect(cost.value).toContain('MC Heal::');
    expect(cost.value).toContain('TIP: Heal 2x troops at a time to heal at 10% of training costs:');
    expect(cost.value).toContain('Food::  10,000');
    expect(cost.value).toContain('SM::    100');
    expect(lastCallArg<{ components: unknown[] }>(editReply).components).toEqual([]);
    expect(embed.fields).toHaveLength(2);
  });

  it('replies directly without deferring when the sheet cache is already warm', async () => {
    const { discord } = clientWith([riflemanRow]);
    const cold = createFakeInteraction({
      options: { amount: 100, tier: 12, type: 'Infantry' },
      client: discord,
    });
    await healtroop.execute(cold.interaction);
    expect(cold.deferReply).toHaveBeenCalledOnce();

    const warm = createFakeInteraction({
      options: { amount: 50, tier: 12, type: 'Infantry' },
      client: discord,
    });
    await healtroop.execute(warm.interaction);
    expect(warm.deferReply).not.toHaveBeenCalled();
    expect(warm.reply).toHaveBeenCalledOnce();
  });

  it('rejects negative troop amounts before touching the sheet', async () => {
    const { discord, valuesGet } = clientWith([riflemanRow]);
    const { interaction, reply, deferReply } = createFakeInteraction({
      options: { amount: -5, tier: 12, type: 'Infantry' },
      client: discord,
    });

    await healtroop.execute(interaction);

    expect(lastCallArg(reply)).toMatchObject({
      content: 'Amount must be between 1 and 1,000,000.',
      flags: 64,
    });
    expect(deferReply).not.toHaveBeenCalled();
    expect(valuesGet).not.toHaveBeenCalled();
  });

  it('rejects a tier outside 1-12 before talking to Discord or the sheet', async () => {
    const { discord, valuesGet } = clientWith([riflemanRow]);
    const { interaction, reply, deferReply } = createFakeInteraction({
      options: { amount: 100, tier: 13, type: 'Infantry' },
      client: discord,
    });

    await healtroop.execute(interaction);

    expect(lastCallArg(reply)).toMatchObject({ content: 'Tier must be between 1 and 12.', flags: 64 });
    expect(deferReply).not.toHaveBeenCalled();
    expect(valuesGet).not.toHaveBeenCalled();
  });

  it.each([
    ['no amount', { amount: null, tier: 12, type: 'Infantry' }],
    ['no type', { amount: 10, tier: 12, type: null }],
  ])('asks for the missing parameters when there is %s', async (_label, options) => {
    const { interaction, reply } = createFakeInteraction({ options });

    await healtroop.execute(interaction);

    expect(lastCallArg(reply)).toMatchObject({ content: 'Missing required parameters', flags: 64 });
  });

  it('says so when the Google Sheets client never initialized', async () => {
    const { interaction, reply } = createFakeInteraction({
      options: { amount: 10, tier: 12, type: 'Infantry' },
      client: createFakeClient({ sheets: null }),
    });

    await healtroop.execute(interaction);

    expect(lastCallArg(reply)).toMatchObject({ content: 'Google Sheets is not available.' });
  });

  it('says so when GOOGLE_SHEET_ID is not configured', async () => {
    vi.stubEnv('GOOGLE_SHEET_ID', '  ');
    const { discord, valuesGet } = clientWith([riflemanRow]);
    const { interaction, reply } = createFakeInteraction({
      options: { amount: 10, tier: 12, type: 'Infantry' },
      client: discord,
    });

    await healtroop.execute(interaction);

    expect(lastCallArg(reply)).toMatchObject({
      content: 'Google Sheet is not configured (missing GOOGLE_SHEET_ID).',
    });
    expect(valuesGet).not.toHaveBeenCalled();
    expect(consoleSpies.error).toHaveBeenCalledWith(expect.stringContaining('Missing GOOGLE_SHEET_ID'));
  });

  it('reports when no troop matches the tier and type', async () => {
    const { discord } = clientWith([riflemanRow]);
    const { interaction, editReply } = createFakeInteraction({
      options: { amount: 10, tier: 12, type: 'Airship' },
      client: discord,
    });

    await healtroop.execute(interaction);

    expect(lastCallArg(editReply)).toEqual({ content: 'Troop data not found!' });
  });

  it('reports when the matching rows have no usable costs', async () => {
    const { discord } = clientWith([{ ...riflemanRow, troopUnits: 0 }]);
    const { interaction, editReply } = createFakeInteraction({
      options: { amount: 10, tier: 12, type: 'Infantry' },
      client: discord,
    });

    await healtroop.execute(interaction);

    expect(lastCallArg(editReply)).toEqual({
      content: 'No usable troop data found for that selection (rows are empty or missing costs).',
    });
  });

  it('lets the user pick when several troop variants match', async () => {
    const { discord } = clientWith([
      { ...riflemanRow, troopName: 'Walker Beta', troopType: 'Walker' },
      { ...riflemanRow, troopName: 'Walker Alpha', troopType: 'Walker' },
      { ...riflemanRow, troopName: 'Walker Alpha', troopType: 'Walker', troopUnits: 200 },
    ]);
    const { interaction, editReply } = createFakeInteraction({
      options: { amount: 50, tier: 12, type: 'Walker' },
      userId: 'user-9',
      client: discord,
    });

    await healtroop.execute(interaction);

    const payload = lastCallArg<{
      content?: string;
      components: { toJSON(): { components: { custom_id: string; options: { label: string }[] }[] } }[];
    }>(editReply);
    const embed = lastEmbed(editReply);
    expect(embed.title).toBe('Healing cost — choose troop');
    expect(embed.description).toBe('Found 2 troop variants for T12 Walker. Choose one to see detailed costs.');
    expect(payload.content).toBeUndefined();
    const menu = payload.components[0].toJSON().components[0];
    expect(menu.custom_id).toBe('healtroop:12|Walker|50|user-9');
    expect(menu.options.map((option) => option.label)).toEqual(['Walker Alpha', 'Walker Beta']);
  });

  it('shows at most 25 variants and says how many were cut', async () => {
    const rows = Array.from({ length: 26 }, (_, i) => ({
      ...riflemanRow,
      troopName: `Walker ${String(i).padStart(2, '0')}`,
      troopType: 'Walker',
    }));
    const { discord } = clientWith(rows);
    const { interaction, editReply } = createFakeInteraction({
      options: { amount: 5, tier: 12, type: 'Walker' },
      client: discord,
    });

    await healtroop.execute(interaction);

    const payload = lastCallArg<{
      content?: string;
      components: { toJSON(): { components: { options: unknown[] }[] } }[];
    }>(editReply);
    expect(payload.content).toBe('Showing first 25 of 26 troops.');
    expect(payload.components[0].toJSON().components[0].options).toHaveLength(25);
  });

  it('notes how many extra matching rows were left out of the answer', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ ...riflemanRow, foodCost: 1000 + i }));
    const { discord } = clientWith(rows);
    const { interaction, editReply } = createFakeInteraction({
      options: { amount: 10, tier: 12, type: 'Infantry' },
      client: discord,
    });

    await healtroop.execute(interaction);

    const embed = lastEmbed(editReply);
    expect(fields(embed).at(-1)).toEqual({ name: 'Note:', value: 'Showing first 10 matches. +2 more rows omitted.' });
    expect(fields(embed)).toHaveLength(12);
  });
});

describe('/healtroop select menu', () => {
  const walkers = [
    { ...riflemanRow, troopName: 'Walker Alpha', troopType: 'Walker' },
    { ...riflemanRow, troopName: 'Walker Beta', troopType: 'Walker', foodCost: 2000 },
  ];

  it('defers a cold select menu, shows the chosen troop, and updates directly when warm', async () => {
    const { discord } = clientWith(walkers);
    const cold = createFakeInteraction({
      customId: 'healtroop:12|Walker|50|user-1',
      values: ['Walker Beta'],
      client: discord,
    });

    await healtroop.handleSelect!(cold.interaction as never);

    expect(cold.deferUpdate).toHaveBeenCalledOnce();
    const payload = lastCallArg<{ content: string; components: unknown[] }>(cold.editReply);
    expect(payload.content).toBe('');
    expect(payload.components).toEqual([]);
    const embed = lastEmbed(cold.editReply);
    expect(embed.title).toBe('Healing cost:');
    expect(fields(embed)[0].value).toContain('50x Walker Beta (T12 Walker)');
    expect(fields(embed)[1].value).toContain('Food::  25,000');

    const warm = createFakeInteraction({
      customId: 'healtroop:12|Walker|50|user-1',
      values: ['Walker Beta'],
      client: discord,
    });
    await healtroop.handleSelect!(warm.interaction as never);
    expect(warm.deferUpdate).not.toHaveBeenCalled();
    expect(warm.update).toHaveBeenCalledOnce();
  });

  it('only lets the user who ran the command choose', async () => {
    const { discord } = clientWith(walkers);
    const { interaction, reply, update } = createFakeInteraction({
      customId: 'healtroop:12|Walker|50|user-1',
      values: ['Walker Beta'],
      userId: 'someone-else',
      client: discord,
    });

    await healtroop.handleSelect!(interaction as never);

    expect(lastCallArg(reply)).toMatchObject({
      content: 'Only the user who ran the command can make this selection.',
      flags: 64,
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('answers invalid custom ids and missing values without deferring', async () => {
    const { discord } = clientWith(walkers);
    for (const [customId, values] of [
      ['healtroop:x|Walker|50|user-1', ['Walker Beta']],
      ['healtroop:12|Walker|50|user-1', []],
    ] as [string, string[]][]) {
      const { interaction, update } = createFakeInteraction({ customId, values, client: discord });
      await healtroop.handleSelect!(interaction as never);
      expect(lastCallArg(update)).toEqual({ content: 'Invalid selection.', components: [] });
    }
  });

  it('answers a name that left the sheet after deferring on a cold cache', async () => {
    const { discord } = clientWith(walkers);
    const { interaction, deferUpdate, editReply } = createFakeInteraction({
      customId: 'healtroop:12|Walker|50|user-1',
      values: ['Gone'],
      client: discord,
    });

    await healtroop.handleSelect!(interaction as never);

    expect(deferUpdate).toHaveBeenCalledOnce();
    expect(lastCallArg(editReply)).toEqual({
      content: 'No rows found for that troop name anymore.',
      components: [],
    });
  });

  it('falls back to a plain message when the sheet read fails', async () => {
    const { discord, valuesGet } = clientWith(walkers);
    valuesGet.mockRejectedValue(new Error('quota exceeded'));
    const { interaction, deferUpdate, editReply } = createFakeInteraction({
      customId: 'healtroop:12|Walker|50|user-1',
      values: ['Walker Beta'],
      client: discord,
    });

    await healtroop.handleSelect!(interaction as never);

    expect(deferUpdate).toHaveBeenCalledOnce();
    expect(lastCallArg(editReply)).toEqual({ content: 'Failed to render selection.', components: [] });
  });
});
