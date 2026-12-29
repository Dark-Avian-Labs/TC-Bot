import {
  Colors,
  PermissionFlagsBits,
  PermissionsBitField,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import mopupCommand from '../src/commands/aow/mopup.js';
import help from '../src/commands/utility/help.js';
import metrics from '../src/commands/utility/metrics.js';
import ping from '../src/commands/utility/ping.js';
import * as usageTracker from '../src/helper/usageTracker.js';
import type { Command, MetricsTopCommand, MetricsTotals } from '../src/types/index.js';
import { createFakeClient, createFakeInteraction, lastCallArg, lastEmbed, silenceConsole } from './fakes.js';

vi.mock('../src/helper/usageTracker.js', () => ({
  getMetricsTotals: vi.fn<(since: string) => MetricsTotals>(),
  getTopCommands: vi.fn<(since: string, limit: number) => MetricsTopCommand[]>(),
}));

function makeCommand(
  name: string,
  description: string,
  options: { admin?: boolean; examples?: string[] } = {},
): Command {
  const data = new SlashCommandBuilder().setName(name).setDescription(description);
  if (options.admin) data.setDefaultMemberPermissions(PermissionFlagsBits.Administrator);
  return { data, examples: options.examples, execute: async () => undefined };
}

function helpInteraction(
  commands: Command[],
  init: { guildId?: string | null; permissions?: PermissionsBitField | null } = {},
) {
  return createFakeInteraction({
    client: createFakeClient({ commands }),
    guildId: init.guildId,
    memberPermissions: init.permissions ?? null,
  });
}

beforeEach(() => {
  silenceConsole();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('/help', () => {
  const ping = makeCommand('ping', 'Replies with Pong.', { examples: ['/ping'] });
  const reboot = makeCommand('reboot', 'Shuts the bot down.', { admin: true });

  it('says so when no command is registered', async () => {
    const { interaction, reply } = helpInteraction([]);

    await help.execute(interaction);

    expect(lastCallArg(reply)).toMatchObject({ content: 'No commands are currently available.', flags: 64 });
  });

  it('lists each command with its examples', async () => {
    const { interaction, reply } = helpInteraction([
      ping,
      makeCommand('its', 'Kills with iTS.', { examples: ['/its a', '/its b'] }),
    ]);

    await help.execute(interaction);

    const embed = lastEmbed(reply);
    expect(embed.title).toBe('📜 Available Commands');
    expect(embed.color).toBe(Colors.Green);
    expect(embed.description).toBe(
      '**/ping** — Replies with Pong.\n   _Example:_ /ping\n\n**/its** — Kills with iTS.\n   _Example:_ /its a | /its b',
    );
    expect(lastCallArg<{ flags: number }>(reply).flags).toBe(64);
  });

  it('hides admin-only commands from members without the permission', async () => {
    const member = helpInteraction([ping, reboot], {
      permissions: new PermissionsBitField(PermissionFlagsBits.SendMessages),
    });
    await help.execute(member.interaction);
    expect(lastEmbed(member.reply).description).not.toContain('/reboot');

    const admin = helpInteraction([ping, reboot], {
      permissions: new PermissionsBitField(PermissionFlagsBits.Administrator),
    });
    await help.execute(admin.interaction);
    expect(lastEmbed(admin.reply).description).toContain('/reboot');
  });

  it('hides admin-only commands outside a server and when permissions are unknown', async () => {
    const dm = helpInteraction([ping, reboot], {
      guildId: null,
      permissions: new PermissionsBitField(PermissionFlagsBits.Administrator),
    });
    await help.execute(dm.interaction);
    expect(lastEmbed(dm.reply).description).not.toContain('/reboot');

    const unknown = helpInteraction([ping, reboot], { permissions: null });
    await help.execute(unknown.interaction);
    expect(lastEmbed(unknown.reply).description).not.toContain('/reboot');
  });

  it('says so when nothing is visible to the member', async () => {
    const { interaction, reply } = helpInteraction([reboot], { permissions: new PermissionsBitField() });

    await help.execute(interaction);

    expect(lastCallArg(reply)).toMatchObject({
      content: 'No commands available for your permissions in this server.',
      flags: 64,
    });
  });

  it('cuts an oversized list at a command boundary and marks the cut', async () => {
    const commands = Array.from({ length: 80 }, (_, i) => makeCommand(`command${i}`, 'x'.repeat(90)));
    const { interaction, reply } = helpInteraction(commands);

    await help.execute(interaction);

    const description = lastEmbed(reply).description ?? '';
    expect(description.length).toBeLessThanOrEqual(4000);
    expect(description.endsWith('\n…')).toBe(true);
    const lastEntry = description.slice(0, -2).split('\n\n').at(-1) ?? '';
    expect(lastEntry).toBe(`**/${/command\d+/.exec(lastEntry)?.[0]}** — ${'x'.repeat(90)}`);
  });
});

describe('/metrics', () => {
  const totals = vi.mocked(usageTracker.getMetricsTotals);
  const top = vi.mocked(usageTracker.getTopCommands);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-31T12:30:45Z'));
    totals.mockReset();
    top.mockReset();
    totals.mockReturnValue({ total_count: 3, success_count: 2, failure_count: 1 });
    top.mockReturnValue([
      { command_name: 'healtroop', cnt: 1234 },
      { command_name: 'ping', cnt: 2 },
    ]);
  });

  it('requires Manage Server', () => {
    const json = metrics.data.toJSON() as { default_member_permissions?: string };
    expect(json.default_member_permissions).toBe(String(PermissionFlagsBits.ManageGuild));
  });

  it.each([
    [null, '2026-03-30 12:30:45', 'Daily (last 24h)'],
    ['daily', '2026-03-30 12:30:45', 'Daily (last 24h)'],
    ['weekly', '2026-03-24 12:30:45', 'Weekly (last 7 days)'],
    // 31 March minus one month clamps to the end of February instead of overflowing into March.
    ['monthly', '2026-02-28 12:30:45', 'Monthly (last month)'],
    ['yearly', '2025-03-31 12:30:45', 'Yearly (last year)'],
  ])('queries %s metrics since %s without deferring', async (period, since, label) => {
    const { interaction, deferReply, reply } = createFakeInteraction({ options: { period } });

    await metrics.execute(interaction);

    expect(deferReply).not.toHaveBeenCalled();
    expect(totals).toHaveBeenCalledWith(since);
    expect(top).toHaveBeenCalledWith(since, 10);
    const embed = lastEmbed(reply);
    expect(embed.title).toBe('Command Metrics');
    expect(embed.description).toBe(`Timeframe: ${label}`);
  });

  it('reports totals, success rate and the most used commands', async () => {
    const { interaction, reply } = createFakeInteraction({ options: { period: 'weekly' } });

    await metrics.execute(interaction);

    const [totalsField, topField] = lastEmbed(reply).fields ?? [];
    expect(totalsField.value).toBe('Total: 3\nSuccess: 2\nFailed: 1\nSuccess rate: 66.7%');
    expect(topField.name).toBe('Top 10 Commands');
    expect(topField.value).toBe('01. healtroop — 1,234\n02. ping — 2');
  });

  it('shows an empty state without dividing by zero', async () => {
    totals.mockReturnValue({ total_count: 0, success_count: 0, failure_count: 0 });
    top.mockReturnValue([]);
    const { interaction, reply } = createFakeInteraction({ options: {} });

    await metrics.execute(interaction);

    const [totalsField, topField] = lastEmbed(reply).fields ?? [];
    expect(totalsField.value).toContain('Success rate: 0.0%');
    expect(topField.value).toBe('No data yet.');
  });

  it('rejects a period that is not one of the choices', async () => {
    const { interaction, reply } = createFakeInteraction({ options: { period: 'hourly' } });

    await metrics.execute(interaction);

    expect(lastCallArg(reply)).toMatchObject({
      content: expect.stringContaining('Invalid timeframe.'),
      flags: 64,
    });
    expect(totals).not.toHaveBeenCalled();
  });

  it('apologizes instead of failing when the metrics database errors', async () => {
    totals.mockImplementation(() => {
      throw new Error('database is locked');
    });
    const { interaction, reply } = createFakeInteraction({ options: {} });

    await metrics.execute(interaction);

    expect(lastCallArg(reply)).toMatchObject({
      content: expect.stringContaining('Metrics are temporarily unavailable.'),
      flags: 64,
    });
  });
});

describe('/ping', () => {
  it('answers Pong, then edits in the round-trip and gateway latency', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.500Z'));
    const { interaction, reply, editReply, raw } = createFakeInteraction({
      client: createFakeClient({ commands: [] }),
    });
    raw.createdTimestamp = Date.parse('2026-01-01T00:00:00.380Z');
    (raw.client as unknown as { ws: { ping: number } }).ws.ping = 41.6;

    await ping.execute(interaction as ChatInputCommandInteraction);

    expect(lastCallArg(reply)).toEqual({ content: 'Pong!', withResponse: true });
    expect(lastCallArg(editReply)).toBe('Pong! Latency is 120ms. API latency is 42ms');
  });
});

describe('/mopup', () => {
  it('replies publicly with the current mopup status', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const { interaction, reply } = createFakeInteraction();

    await mopupCommand.execute(interaction);

    const payload = lastCallArg<{
      embeds: { toJSON(): { title: string; fields: { name: string; value: string }[] } }[];
    }>(reply);
    const embed = payload.embeds[0].toJSON();
    expect(embed.title).toBe('Mopup');
    expect(embed.fields.map((field) => field.name)).toEqual(['Status:', 'Time remaining:', 'Local time:']);
    expect(embed.fields[0].value).toMatch(/ACTIVE|INACTIVE/);
  });
});
