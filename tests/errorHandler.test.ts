import { MessageFlags } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleCommandError, handleMessageError } from '../src/helper/errorHandler.js';
import { createFakeInteraction, lastCallArg, silenceConsole, type AsyncFn } from './fakes.js';

const GENERIC = 'There was an error while executing this command!';

function discordError(code: number) {
  return Object.assign(new Error(`Discord error ${code}`), { code });
}

let consoleSpies: ReturnType<typeof silenceConsole>;

beforeEach(() => {
  consoleSpies = silenceConsole();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('handleCommandError', () => {
  it('answers a fresh interaction with one ephemeral error reply', async () => {
    const { interaction, reply, followUp } = createFakeInteraction();

    await handleCommandError(interaction, new Error('sheet exploded'));

    expect(reply).toHaveBeenCalledOnce();
    expect(lastCallArg(reply)).toEqual({ content: GENERIC, flags: MessageFlags.Ephemeral });
    expect(followUp).not.toHaveBeenCalled();
    expect(consoleSpies.error).toHaveBeenCalledWith('[ERROR] Command execution failed:', expect.any(Error));
  });

  it.each([
    ['replied', { replied: true }],
    ['deferred', { deferred: true }],
  ])('follows up instead of replying when the interaction is already %s', async (_label, init) => {
    const { interaction, reply, followUp } = createFakeInteraction(init);

    await handleCommandError(interaction, new Error('late failure'));

    expect(reply).not.toHaveBeenCalled();
    expect(lastCallArg(followUp)).toEqual({ content: GENERIC, flags: MessageFlags.Ephemeral });
  });

  it.each([
    ['Unknown interaction', 10062],
    ['interaction already acknowledged', 40060],
  ])('stays quiet when Discord reports %s', async (_label, code) => {
    const { interaction, reply, followUp } = createFakeInteraction();

    await handleCommandError(interaction, discordError(code));

    expect(reply).not.toHaveBeenCalled();
    expect(followUp).not.toHaveBeenCalled();
    expect(consoleSpies.warn).toHaveBeenCalledWith(
      '[ERROR] Command failed after interaction expired:',
      expect.any(Error),
    );
    expect(consoleSpies.error).not.toHaveBeenCalled();
  });

  it('does not throw when the error reply itself fails', async () => {
    const { interaction, reply } = createFakeInteraction();
    reply.mockRejectedValueOnce(new Error('network down'));

    await expect(handleCommandError(interaction, new Error('first'))).resolves.toBeUndefined();

    expect(consoleSpies.error).toHaveBeenCalledWith('[ERROR] Failed to send error message:', expect.any(Error));
  });

  it('only warns when the error reply fails because the interaction expired meanwhile', async () => {
    const { interaction, reply } = createFakeInteraction();
    reply.mockRejectedValueOnce(discordError(10062));

    await handleCommandError(interaction, new Error('first'));

    expect(consoleSpies.warn).toHaveBeenCalledWith('[ERROR] Failed to send error message: interaction expired');
    expect(consoleSpies.error).toHaveBeenCalledTimes(1);
  });
});

describe('handleMessageError', () => {
  it('replies to the failing message', async () => {
    const reply = vi.fn<AsyncFn>(async (..._args: unknown[]) => ({
      id: 'reply-1',
      channel: null,
      channelId: 'c1',
      client: { user: null },
    }));

    await handleMessageError({ id: 'm1', reply } as never, new Error('bad command'));

    expect(lastCallArg(reply)).toEqual({ content: GENERIC });
    expect(consoleSpies.error).toHaveBeenCalledWith('[ERROR] Message command execution failed:', expect.any(Error));
  });

  it('does not throw when the reply fails', async () => {
    const reply = vi.fn<AsyncFn>(async (..._args: unknown[]) => {
      throw new Error('cannot reply');
    });

    await expect(handleMessageError({ id: 'm1', reply } as never, new Error('bad command'))).resolves.toBeUndefined();

    expect(consoleSpies.error).toHaveBeenCalledWith('[ERROR] Failed to send error message:', expect.any(Error));
  });
});
