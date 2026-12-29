import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import damage, { calculateDamage } from '../src/commands/aow/damage.js';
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

const rifleman = {
  troopName: 'Rifleman',
  troopTier: 12,
  troopType: 'Infantry',
  troopUnits: 100,
  isNPC: 'N',
  troopAtk: 1000,
  troopDef: 500,
  troopHp: 2000,
};
const walker = {
  troopName: 'Walker Alpha',
  troopTier: 12,
  troopType: 'Walker',
  troopUnits: 100,
  isNPC: 'N',
  troopAtk: 600,
  troopDef: 800,
  troopHp: 4000,
};

const baseOptions = { amount: 10, atk_tier: 12, atk_type: 'Infantry', def_tier: 12, def_type: 'Walker' };

function clientWith(rows: Record<string, unknown>[]) {
  const sheet = createFakeSheetsClient({ sheetId: SHEET_ID, title: 'Troops', values: sheetValues(rows) });
  return { ...sheet, discord: createFakeClient({ sheets: sheet.client }) };
}

type SelectPayload = {
  content?: string;
  components: { toJSON(): { components: { custom_id: string; options: { value: string }[] }[] } }[];
};

function menuOf(mock: { mock: { calls: unknown[][] } }) {
  return lastCallArg<SelectPayload>(mock).components[0].toJSON().components[0];
}

beforeEach(() => {
  vi.stubEnv('GOOGLE_SHEET_ID', String(SHEET_ID));
  vi.stubEnv('GOOGLE_SHEET_NAME', '');
  silenceConsole();
});

afterEach(() => {
  clearAllSheetCache();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('/damage execute', () => {
  it('calculates damage from the sheet stats and the options, and reports kills', async () => {
    const { discord } = clientWith([rifleman, walker]);
    const options = {
      ...baseOptions,
      bonus_atk: 50,
      bonus_def: 25,
      crit_dmg: 100,
      crit_wither: 20,
      pen: 10,
      damage_mod: 5,
    };
    const { interaction, deferReply, editReply } = createFakeInteraction({ options, client: discord });

    await damage.execute(interaction);

    expect(deferReply).toHaveBeenCalledOnce();
    const expected = calculateDamage({
      troopsAmount: 10,
      baseAtk: 1000,
      bonusAtk: 50,
      critDmg: 100,
      critWither: 20,
      crit: true,
      baseDef: 800,
      bonusDef: 25,
      pen: 10,
      ignoreDef: 0,
      absDef: 0,
      damageModPercent: 5,
    });
    expect(expected).not.toBeNull();
    const embed = lastEmbed(editReply);
    expect(embed.title).toBe('Damage');
    const [selection, result, breakdown] = embed.fields ?? [];
    expect(selection.value).toContain('10x Rifleman (T12 Infantry)\nvs Walker Alpha (T12 Walker)');
    expect(result.value).toContain('Damage (crit)::');
    expect(result.value).toContain(
      `Kills:: ${Math.floor(expected!.damage / 4000).toLocaleString('en-US')}  (4,000 HP each)`,
    );
    expect(breakdown.value).toContain('ATK::    1,000 + 50% = 1,500');
    expect(breakdown.value).toContain('Crit::   2 + 80% = 2.80');
    expect(breakdown.value).toContain('Troops:: 10');
    expect(lastCallArg<{ components: unknown[] }>(editReply).components).toEqual([]);
  });

  it('replies directly without deferring when the sheet cache is already warm', async () => {
    const { discord } = clientWith([rifleman, walker]);
    const cold = createFakeInteraction({ options: baseOptions, client: discord });
    await damage.execute(cold.interaction);
    expect(cold.deferReply).toHaveBeenCalledOnce();

    const warm = createFakeInteraction({ options: baseOptions, client: discord });
    await damage.execute(warm.interaction);
    expect(warm.deferReply).not.toHaveBeenCalled();
    expect(warm.reply).toHaveBeenCalledOnce();
  });

  it('can leave the crit out', async () => {
    const { discord } = clientWith([rifleman, walker]);
    const { interaction, editReply } = createFakeInteraction({
      options: { ...baseOptions, crit: false },
      client: discord,
    });

    await damage.execute(interaction);

    const [, result, breakdown] = lastEmbed(editReply).fields ?? [];
    expect(result.value).toContain('Damage (non-crit)::');
    expect(breakdown.value).toContain('Crit::   1 (left out)');
  });

  it.each([
    ['no attacker type', { ...baseOptions, atk_type: null }, 'Missing required parameters'],
    ['no amount', { ...baseOptions, amount: null }, 'Missing required parameters'],
    ['an attacker tier out of range', { ...baseOptions, atk_tier: 13 }, 'Attacker tier must be between 1 and 12.'],
    ['a defender tier out of range', { ...baseOptions, def_tier: 0 }, 'Defender tier must be between 1 and 12.'],
  ])('rejects %s without reading the sheet', async (_label, options, content) => {
    const { discord, valuesGet } = clientWith([rifleman, walker]);
    const { interaction, reply, deferReply } = createFakeInteraction({ options, client: discord });

    await damage.execute(interaction);

    expect(lastCallArg(reply)).toMatchObject({ content, flags: 64 });
    expect(deferReply).not.toHaveBeenCalled();
    expect(valuesGet).not.toHaveBeenCalled();
  });

  it('says so when the sheet is unavailable or unconfigured', async () => {
    const noSheets = createFakeInteraction({ options: baseOptions, client: createFakeClient({ sheets: null }) });
    await damage.execute(noSheets.interaction);
    expect(lastCallArg(noSheets.reply)).toMatchObject({ content: 'Google Sheets is not available.' });

    vi.stubEnv('GOOGLE_SHEET_ID', '');
    const { discord } = clientWith([rifleman, walker]);
    const noId = createFakeInteraction({ options: baseOptions, client: discord });
    await damage.execute(noId.interaction);
    expect(lastCallArg(noId.reply)).toMatchObject({
      content: 'Google Sheet is not configured (missing GOOGLE_SHEET_ID).',
    });
  });

  it.each([
    ['attacker rows', [walker], 'Troop data not found for attacker T12 Infantry.'],
    ['defender rows', [rifleman], 'Troop data not found for defender T12 Walker.'],
    [
      'an attack column',
      [{ ...rifleman, troopAtk: '' }, walker],
      'Attacker troops are missing base attack in the spreadsheet. Add a troopAtk column (aliases: baseATK, ATK).',
    ],
    [
      'a defense column',
      [rifleman, { ...walker, troopDef: '' }],
      'Defender troops are missing base defense in the spreadsheet. Add a troopDef column (aliases: baseDEF, DEF).',
    ],
  ])('explains missing %s', async (_label, rows, content) => {
    const { discord } = clientWith(rows);
    const { interaction, editReply } = createFakeInteraction({ options: baseOptions, client: discord });

    await damage.execute(interaction);

    expect(lastCallArg(editReply)).toEqual({ content });
  });

  describe('choosing between troop variants', () => {
    const attackers = [
      { ...rifleman, troopName: 'Rifleman B' },
      { ...rifleman, troopName: 'Rifleman A', troopAtk: 900 },
    ];
    const defenders = [walker, { ...walker, troopName: 'Walker Beta', troopDef: 700 }];

    it('asks for the attacker first, then the defender, then shows the result', async () => {
      const { discord } = clientWith([...attackers, ...defenders]);
      const first = createFakeInteraction({ id: 'calc-1', userId: 'user-7', options: baseOptions, client: discord });

      await damage.execute(first.interaction);

      expect(lastEmbed(first.editReply).title).toBe('Damage — choose attacker');
      expect(menuOf(first.editReply).custom_id).toBe('damage:calc-1:atk');
      expect(menuOf(first.editReply).options.map((option) => option.value)).toEqual(['Rifleman A', 'Rifleman B']);

      const pickAttacker = createFakeInteraction({
        customId: 'damage:calc-1:atk',
        values: ['Rifleman A'],
        userId: 'user-7',
        client: discord,
      });
      await damage.handleSelect!(pickAttacker.interaction as never);

      expect(lastEmbed(pickAttacker.update).title).toBe('Damage — choose defender');
      expect(menuOf(pickAttacker.update).custom_id).toBe('damage:calc-1:def');

      const pickDefender = createFakeInteraction({
        customId: 'damage:calc-1:def',
        values: ['Walker Beta'],
        userId: 'user-7',
        client: discord,
      });
      await damage.handleSelect!(pickDefender.interaction as never);

      const embed = lastEmbed(pickDefender.update);
      expect(embed.title).toBe('Damage');
      const [selection] = embed.fields ?? [];
      expect(selection.value).toContain('10x Rifleman A (T12 Infantry)\nvs Walker Beta (T12 Walker)');
      expect(lastCallArg<{ content: string }>(pickDefender.update).content).toBe('');

      const again = createFakeInteraction({
        customId: 'damage:calc-1:def',
        values: ['Walker Beta'],
        userId: 'user-7',
        client: discord,
      });
      await damage.handleSelect!(again.interaction as never);
      expect(lastCallArg(again.update)).toEqual({
        content: 'This damage calculation expired. Run /damage again.',
        components: [],
      });
    });

    it('only lets the user who ran the command answer, and keeps the calculation open for them', async () => {
      const { discord } = clientWith([...attackers, walker]);
      const first = createFakeInteraction({ id: 'calc-2', userId: 'user-7', options: baseOptions, client: discord });
      await damage.execute(first.interaction);

      const stranger = createFakeInteraction({
        customId: 'damage:calc-2:atk',
        values: ['Rifleman A'],
        userId: 'user-8',
        client: discord,
      });
      await damage.handleSelect!(stranger.interaction as never);

      expect(lastCallArg(stranger.reply)).toMatchObject({
        content: 'Only the user who ran the command can make this selection.',
        flags: 64,
      });
      expect(stranger.update).not.toHaveBeenCalled();

      const owner = createFakeInteraction({
        customId: 'damage:calc-2:atk',
        values: ['Rifleman B'],
        userId: 'user-7',
        client: discord,
      });
      await damage.handleSelect!(owner.interaction as never);
      expect(lastEmbed(owner.update).title).toBe('Damage');
    });

    it('forgets an unanswered calculation after the interaction token lifetime', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const { discord } = clientWith([...attackers, walker]);
      const first = createFakeInteraction({ id: 'calc-3', userId: 'user-7', options: baseOptions, client: discord });
      await damage.execute(first.interaction);

      vi.advanceTimersByTime(15 * 60 * 1000 + 1);
      const late = createFakeInteraction({
        customId: 'damage:calc-3:atk',
        values: ['Rifleman A'],
        userId: 'user-7',
        client: discord,
      });
      await damage.handleSelect!(late.interaction as never);

      expect(lastCallArg(late.update)).toEqual({
        content: 'This damage calculation expired. Run /damage again.',
        components: [],
      });
    });

    it.each([
      ['a malformed custom id', 'damage:oops', ['Rifleman A'], 'Invalid selection.'],
      [
        'an unknown calculation',
        'damage:never-existed:atk',
        ['Rifleman A'],
        'This damage calculation expired. Run /damage again.',
      ],
    ])('answers %s', async (_label, customId, values, content) => {
      const { discord } = clientWith([...attackers, walker]);
      const { interaction, update } = createFakeInteraction({ customId, values, client: discord });

      await damage.handleSelect!(interaction as never);

      expect(lastCallArg(update)).toEqual({ content, components: [] });
    });

    it('drops the calculation when the chosen troop left the sheet', async () => {
      const { discord } = clientWith([...attackers, walker]);
      const first = createFakeInteraction({ id: 'calc-4', userId: 'user-7', options: baseOptions, client: discord });
      await damage.execute(first.interaction);

      const pick = createFakeInteraction({
        customId: 'damage:calc-4:atk',
        values: ['Deleted Troop'],
        userId: 'user-7',
        client: discord,
      });
      await damage.handleSelect!(pick.interaction as never);

      expect(lastCallArg(pick.update)).toEqual({
        content: 'No attacker rows found for that troop name anymore.',
        components: [],
      });

      const retry = createFakeInteraction({
        customId: 'damage:calc-4:atk',
        values: ['Rifleman A'],
        userId: 'user-7',
        client: discord,
      });
      await damage.handleSelect!(retry.interaction as never);
      expect(lastCallArg<{ content: string }>(retry.update).content).toBe(
        'This damage calculation expired. Run /damage again.',
      );
    });

    it('defers on a cold cache and falls back to a plain message when the sheet read fails mid-selection', async () => {
      const { discord, valuesGet } = clientWith([...attackers, walker]);
      const first = createFakeInteraction({ id: 'calc-5', userId: 'user-7', options: baseOptions, client: discord });
      await damage.execute(first.interaction);

      valuesGet.mockRejectedValue(new Error('quota exceeded'));
      clearAllSheetCache();
      const pick = createFakeInteraction({
        customId: 'damage:calc-5:atk',
        values: ['Rifleman A'],
        userId: 'user-7',
        client: discord,
      });
      await damage.handleSelect!(pick.interaction as never);

      expect(pick.deferUpdate).toHaveBeenCalledOnce();
      expect(lastCallArg(pick.editReply)).toEqual({ content: 'Failed to render selection.', components: [] });
    });
  });
});
