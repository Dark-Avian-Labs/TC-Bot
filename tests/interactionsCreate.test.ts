import { MessageFlags } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import interactionsCreate from '../src/events/interactionsCreate.js';
import * as usageTracker from '../src/helper/usageTracker.js';
import type { Command, CommandUsage } from '../src/types/index.js';
import { createFakeClient, createFakeInteraction, lastCallArg, silenceConsole, type AsyncFn } from './fakes.js';

vi.mock('../src/helper/usageTracker.js', () => ({
  logCommandUsage: vi.fn<(usage: CommandUsage) => void>(),
  tryAcquireEventLock: vi.fn<(key: string, ttlMs: number, nowMs?: number) => boolean>(() => true),
}));

const logCommandUsage = vi.mocked(usageTracker.logCommandUsage);
const tryAcquireEventLock = vi.mocked(usageTracker.tryAcquireEventLock);

const UNAVAILABLE = 'That command is currently unavailable. Please try again in a moment.';
const GENERIC_ERROR = 'There was an error while executing this command!';

function makeCommand(name: string, overrides: Partial<Command> = {}) {
  const execute = vi.fn<AsyncFn>(async (..._args: unknown[]) => undefined);
  const command = {
    data: { name, toJSON: () => ({ name }) },
    execute,
    ...overrides,
  } as unknown as Command;
  return { command, execute };
}

function chatInput(
  commands: Command[],
  init: Parameters<typeof createFakeInteraction>[0] & { commandName: string },
) {
  return createFakeInteraction({ ...init, client: createFakeClient({ commands }) });
}

function select(commands: Command[], customId: string, init: Parameters<typeof createFakeInteraction>[0] = {}) {
  return createFakeInteraction({ ...init, customId, values: ['Pick'], client: createFakeClient({ commands }) });
}

beforeEach(() => {
  silenceConsole();
  logCommandUsage.mockReset();
  tryAcquireEventLock.mockReset();
  tryAcquireEventLock.mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('InteractionCreate: slash commands', () => {
  it('runs the matching command and records a successful usage event', async () => {
    const { command, execute } = makeCommand('ping');
    const { interaction } = chatInput([command], { commandName: 'ping', userId: 'user-3', guildId: 'guild-9' });

    await interactionsCreate.execute(interaction);

    expect(execute).toHaveBeenCalledExactlyOnceWith(interaction);
    expect(logCommandUsage).toHaveBeenCalledExactlyOnceWith({
      commandName: 'ping',
      userId: 'user-3',
      guildId: 'guild-9',
      success: true,
    });
  });

  it('dispatches by command name when several are registered', async () => {
    const ping = makeCommand('ping');
    const help = makeCommand('help');
    const { interaction } = chatInput([ping.command, help.command], { commandName: 'help' });

    await interactionsCreate.execute(interaction);

    expect(help.execute).toHaveBeenCalledOnce();
    expect(ping.execute).not.toHaveBeenCalled();
  });

  it('tells the user a command that is not registered is unavailable', async () => {
    const { command, execute } = makeCommand('ping');
    const { interaction, reply } = chatInput([command], { commandName: 'ghost' });

    await interactionsCreate.execute(interaction);

    expect(lastCallArg(reply)).toEqual({ content: UNAVAILABLE, flags: MessageFlags.Ephemeral });
    expect(execute).not.toHaveBeenCalled();
    expect(logCommandUsage).not.toHaveBeenCalled();
  });

  it('follows up instead of replying when the unregistered command was already acknowledged', async () => {
    const { interaction, reply, followUp } = chatInput([], { commandName: 'ghost', deferred: true });

    await interactionsCreate.execute(interaction);

    expect(reply).not.toHaveBeenCalled();
    expect(lastCallArg(followUp)).toEqual({ content: UNAVAILABLE, flags: MessageFlags.Ephemeral });
  });

  it('runs an interaction delivered twice only once', async () => {
    const { command, execute } = makeCommand('ping');
    const { interaction } = chatInput([command], { id: 'dup-1', commandName: 'ping' });

    await interactionsCreate.execute(interaction);
    await interactionsCreate.execute(interaction);

    expect(execute).toHaveBeenCalledOnce();
    expect(logCommandUsage).toHaveBeenCalledOnce();
    expect(tryAcquireEventLock).toHaveBeenCalledOnce();
  });

  it('skips an interaction another bot process already claimed', async () => {
    tryAcquireEventLock.mockReturnValue(false);
    const { command, execute } = makeCommand('ping');
    const { interaction, reply } = chatInput([command], { id: 'claimed-1', commandName: 'ping' });

    await interactionsCreate.execute(interaction);

    expect(tryAcquireEventLock).toHaveBeenCalledWith('interaction:exec:claimed-1', 15 * 60 * 1000);
    expect(execute).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });

  it('answers a failing command with the generic error and records the failure', async () => {
    const { command } = makeCommand('damage', {
      execute: vi.fn<AsyncFn>(async () => {
        throw new Error('sheet exploded');
      }),
    });
    const { interaction, reply } = chatInput([command], { commandName: 'damage', userId: 'user-3', guildId: null });

    await interactionsCreate.execute(interaction);

    expect(lastCallArg(reply)).toEqual({ content: GENERIC_ERROR, flags: MessageFlags.Ephemeral });
    expect(logCommandUsage).toHaveBeenCalledExactlyOnceWith({
      commandName: 'damage',
      userId: 'user-3',
      guildId: undefined,
      success: false,
      errorMessage: 'sheet exploded',
    });
  });

  it('follows up with the error when the failing command had already deferred', async () => {
    const { command } = makeCommand('its', {
      execute: vi.fn<AsyncFn>(async () => {
        throw new Error('late failure');
      }),
    });
    const { interaction, reply, followUp } = chatInput([command], { commandName: 'its', deferred: true });

    await interactionsCreate.execute(interaction);

    expect(reply).not.toHaveBeenCalled();
    expect(lastCallArg(followUp)).toEqual({ content: GENERIC_ERROR, flags: MessageFlags.Ephemeral });
  });

  it('does not reply to an interaction that expired while the command ran, but still records the failure', async () => {
    const expired = Object.assign(new Error('Unknown interaction'), { code: 10062 });
    const { command } = makeCommand('its', {
      execute: vi.fn<AsyncFn>(async () => {
        throw expired;
      }),
    });
    const { interaction, reply, followUp } = chatInput([command], { commandName: 'its' });

    await interactionsCreate.execute(interaction);

    expect(reply).not.toHaveBeenCalled();
    expect(followUp).not.toHaveBeenCalled();
    expect(logCommandUsage).toHaveBeenCalledWith(
      expect.objectContaining({ commandName: 'its', success: false, errorMessage: 'Unknown interaction' }),
    );
  });

  it('ignores interactions that are neither slash commands nor select menus', async () => {
    const { command, execute } = makeCommand('ping');
    const { interaction, raw, reply } = chatInput([command], { commandName: 'ping' });
    raw.isChatInputCommand = () => false;

    await interactionsCreate.execute(interaction);

    expect(execute).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
    expect(logCommandUsage).not.toHaveBeenCalled();
  });
});

describe('InteractionCreate: select menus', () => {
  it('hands the menu to the command named before the first colon', async () => {
    const handleSelect = vi.fn<AsyncFn>(async (..._args: unknown[]) => undefined);
    const { command, execute } = makeCommand('damage', { handleSelect });
    const { interaction } = select([command], 'damage:calc-1:atk');

    await interactionsCreate.execute(interaction);

    expect(handleSelect).toHaveBeenCalledExactlyOnceWith(interaction);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    ['no command by that name', []],
    ['a command without a select handler', [makeCommand('damage').command]],
  ])('tells the user the selector is gone for %s', async (_label, commands) => {
    const { interaction, reply } = select(commands, 'damage:calc-1:atk');

    await interactionsCreate.execute(interaction);

    expect(lastCallArg(reply)).toEqual({ content: 'Selector not available.', flags: MessageFlags.Ephemeral });
  });

  it('answers a failing select handler with the generic error', async () => {
    const { command } = makeCommand('healtroop', {
      handleSelect: vi.fn<AsyncFn>(async () => {
        throw new Error('render failed');
      }),
    });
    const { interaction, reply } = select([command], 'healtroop:12|Walker|50|user-1');

    await interactionsCreate.execute(interaction);

    expect(lastCallArg(reply)).toEqual({ content: GENERIC_ERROR, flags: MessageFlags.Ephemeral });
  });

  it('does not run a select menu twice either', async () => {
    const handleSelect = vi.fn<AsyncFn>(async (..._args: unknown[]) => undefined);
    const { command } = makeCommand('damage', { handleSelect });
    const { interaction } = select([command], 'damage:calc-1:atk', { id: 'dup-select' });

    await interactionsCreate.execute(interaction);
    await interactionsCreate.execute(interaction);

    expect(handleSelect).toHaveBeenCalledOnce();
  });
});
