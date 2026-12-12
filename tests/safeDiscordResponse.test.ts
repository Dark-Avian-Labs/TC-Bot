import { MessageFlags, PermissionFlagsBits, PermissionsBitField } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  INTERACTION_EXEC_LOCK_TTL_MS,
  safeChannelSend,
  safeDeferReply,
  safeInteractionFollowUp,
  safeInteractionReply,
  safeMessageReply,
} from '../src/helper/safeDiscordResponse.js';
import {
  createFakeChannelMessage,
  createFakeInteraction,
  createFakeSentMessage,
  lastCallArg,
  type AsyncFn,
} from './fakes.js';

const READ_HISTORY = new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory]);

type HistoryMessage = Record<string, unknown>;

/** A text channel whose recent history is `history`; `send` returns a bot message that is not in that history. */
function createChannel(history: HistoryMessage[] = []) {
  const fetch = vi.fn<AsyncFn<Map<string, unknown>>>(
    async () => new Map(history.map((message) => [String(message.id), message])),
  );
  let self: unknown = null;
  const channel = {
    id: 'channel-1',
    isTextBased: () => true,
    appPermissions: READ_HISTORY,
    messages: { fetch },
    client: { user: { id: 'bot-1' } },
    send: vi.fn<(options: { content?: string }) => Promise<unknown>>(async (options) => ({
      id: 'sent-1',
      content: options.content ?? '',
      embeds: [],
      author: { id: 'bot-1' },
      interaction: null,
      reference: null,
      createdTimestamp: 100,
      channel: null,
      channelId: 'channel-1',
      client: { user: { id: 'bot-1' }, channels: { fetch: vi.fn<AsyncFn>(async () => self) } },
    })),
  };
  self = channel;
  return { channel, fetch };
}

function botMessageIn(channel: unknown, props: HistoryMessage) {
  return {
    content: '',
    embeds: [],
    author: { id: 'bot-1' },
    interaction: null,
    reference: null,
    channel,
    channelId: 'channel-1',
    client: { user: { id: 'bot-1' } },
    delete: vi.fn<AsyncFn<void>>(async () => undefined),
    ...props,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('safeInteractionReply', () => {
  it('passes ephemeral replies straight through and skips the duplicate scan', async () => {
    const { interaction, reply } = createFakeInteraction();
    const options = { content: 'only you', flags: MessageFlags.Ephemeral } as const;

    const result = await safeInteractionReply(interaction, options);

    expect(result).toBeUndefined();
    expect(reply).toHaveBeenCalledOnce();
    expect(lastCallArg(reply)).toBe(options);
  });

  it('turns a plain string into message content and asks Discord for the sent message', async () => {
    const { interaction, reply } = createFakeInteraction();

    await safeInteractionReply(interaction, 'Pong!');

    expect(lastCallArg(reply)).toEqual({ content: 'Pong!', withResponse: true });
  });

  it('returns the sent message of a public reply', async () => {
    const { channel } = createChannel();
    const sent = createFakeSentMessage(botMessageIn(channel, { id: 'm1', content: 'hello' }));
    channel.messages.fetch.mockResolvedValueOnce(new Map([['m1', sent]]));
    const { interaction, reply } = createFakeInteraction();
    reply.mockResolvedValueOnce({ resource: { message: sent } } as never);

    expect(await safeInteractionReply(interaction, 'hello')).toBe(sent);
  });

  it('removes an earlier identical reply to the same interaction, keeping the one it just sent', async () => {
    const duplicate = createFakeChannelMessage({
      id: 'older',
      content: 'hello',
      interactionId: 'i-1',
      createdTimestamp: 10,
    });
    const otherInteraction = createFakeChannelMessage({
      id: 'other',
      content: 'hello',
      interactionId: 'i-2',
      createdTimestamp: 5,
    });
    const { channel } = createChannel();
    const sent = createFakeSentMessage(
      botMessageIn(channel, { id: 'newer', content: 'hello', interaction: { id: 'i-1' }, createdTimestamp: 20 }),
    );
    channel.messages.fetch.mockResolvedValueOnce(
      new Map<string, unknown>([
        ['older', duplicate.message],
        ['other', otherInteraction.message],
        ['newer', sent],
      ]),
    );
    const { interaction, reply } = createFakeInteraction({ id: 'i-1' });
    reply.mockResolvedValueOnce({ resource: { message: sent } } as never);

    const result = await safeInteractionReply(interaction, 'hello');

    expect(result).toBe(sent);
    expect(duplicate.remove).toHaveBeenCalledOnce();
    expect(otherInteraction.remove).not.toHaveBeenCalled();
    expect(sent.delete).not.toHaveBeenCalled();
  });

  it('does not read channel history in a guild where the bot cannot read it', async () => {
    const { channel } = createChannel([]);
    const sent = createFakeSentMessage(botMessageIn(channel, { id: 'm1', content: 'hi' }));
    const { interaction, reply, raw } = createFakeInteraction();
    raw.inGuild = () => true;
    (raw as unknown as { appPermissions: PermissionsBitField }).appPermissions = new PermissionsBitField(
      PermissionFlagsBits.ViewChannel,
    );
    reply.mockResolvedValueOnce({ resource: { message: sent } } as never);

    await safeInteractionReply(interaction, 'hi');

    expect(channel.messages.fetch).not.toHaveBeenCalled();
  });

  it('propagates Discord errors so the caller can handle them', async () => {
    const { interaction, reply } = createFakeInteraction();
    reply.mockRejectedValueOnce(new Error('Unknown interaction'));

    await expect(safeInteractionReply(interaction, 'late')).rejects.toThrow('Unknown interaction');
  });
});

describe('safeDeferReply', () => {
  it('defers ephemerally with the options it was given', async () => {
    const { interaction, deferReply } = createFakeInteraction();

    await safeDeferReply(interaction, { flags: MessageFlags.Ephemeral });

    expect(lastCallArg(deferReply)).toEqual({ flags: MessageFlags.Ephemeral });
  });

  it('defers publicly and asks for the response message', async () => {
    const { interaction, deferReply, raw } = createFakeInteraction();

    await safeDeferReply(interaction);

    expect(lastCallArg(deferReply)).toEqual({ withResponse: true });
    expect(raw.deferred).toBe(true);
  });
});

describe('safeInteractionFollowUp', () => {
  it('sends ephemeral follow-ups unchanged', async () => {
    const { interaction, followUp } = createFakeInteraction({ deferred: true });

    await safeInteractionFollowUp(interaction, { content: 'psst', flags: MessageFlags.Ephemeral });

    expect(lastCallArg(followUp)).toEqual({ content: 'psst', flags: MessageFlags.Ephemeral });
  });

  it('requests the sent message for public follow-ups and accepts plain strings', async () => {
    const { interaction, followUp } = createFakeInteraction({ deferred: true });

    await safeInteractionFollowUp(interaction, 'done');

    expect(lastCallArg(followUp)).toEqual({ content: 'done', withResponse: true });
  });
});

describe('safeMessageReply', () => {
  it('replies, then removes earlier identical replies to the same message', async () => {
    const duplicate = createFakeChannelMessage({
      id: 'older',
      content: 'hi',
      referenceId: 'parent-1',
      createdTimestamp: 1,
    });
    const { channel } = createChannel([duplicate.message]);
    const sent = {
      id: 'newer',
      content: 'hi',
      embeds: [],
      author: { id: 'bot-1' },
      interaction: null,
      reference: { messageId: 'parent-1' },
      createdTimestamp: 2,
      channel,
      channelId: 'channel-1',
      client: { user: { id: 'bot-1' } },
    };
    channel.messages.fetch.mockResolvedValueOnce(
      new Map<string, unknown>([
        ['older', duplicate.message],
        ['newer', sent],
      ]),
    );
    const reply = vi.fn<AsyncFn>(async () => sent);

    const result = await safeMessageReply({ id: 'parent-1', reply } as never, 'hi');

    expect(result).toBe(sent);
    expect(lastCallArg(reply)).toEqual({ content: 'hi' });
    expect(duplicate.remove).toHaveBeenCalledOnce();
  });
});

describe('safeChannelSend', () => {
  it('refuses to send into a channel that is not text based', async () => {
    const send = vi.fn<AsyncFn>();

    const result = await safeChannelSend({ isTextBased: () => false, send } as never, 'hello');

    expect(result).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('sends the message and returns it', async () => {
    const { channel } = createChannel([]);

    const result = await safeChannelSend(channel as never, 'Mopup is open');

    expect(channel.send).toHaveBeenCalledWith({ content: 'Mopup is open' });
    expect(result?.id).toBe('sent-1');
  });

  it('skips an announcement the bot already posted in the channel', async () => {
    const existing = createFakeChannelMessage({ id: 'prev', content: 'Mopup is open', createdTimestamp: 1 });
    const { channel } = createChannel([existing.message]);

    const result = await safeChannelSend(channel as never, 'Mopup is open', { type: 'announce', key: 'mopup' });

    expect(result).toBeNull();
    expect(channel.send).not.toHaveBeenCalled();
  });

  it('still announces when the earlier identical message came from someone else', async () => {
    const existing = createFakeChannelMessage({ id: 'prev', content: 'Mopup is open', authorId: 'human-1' });
    const { channel } = createChannel([existing.message]);

    const result = await safeChannelSend(channel as never, 'Mopup is open', { type: 'announce', key: 'mopup' });

    expect(result?.id).toBe('sent-1');
    expect(channel.send).toHaveBeenCalledOnce();
  });

  it('removes a duplicate of what it just sent when two workers raced', async () => {
    const racer = createFakeChannelMessage({ id: 'racer', content: 'Mopup is open', createdTimestamp: 50 });
    const { channel } = createChannel([]);
    channel.messages.fetch.mockResolvedValue(
      new Map<string, unknown>([
        ['racer', racer.message],
        [
          'sent-1',
          {
            id: 'sent-1',
            content: 'Mopup is open',
            embeds: [],
            author: { id: 'bot-1' },
            interaction: null,
            reference: null,
            createdTimestamp: 100,
            delete: vi.fn<AsyncFn>(),
          },
        ],
      ]),
    );

    await safeChannelSend(channel as never, 'Mopup is open');

    expect(racer.remove).toHaveBeenCalledOnce();
  });
});

describe('INTERACTION_EXEC_LOCK_TTL_MS', () => {
  it('covers the 15 minutes an interaction token stays valid', () => {
    expect(INTERACTION_EXEC_LOCK_TTL_MS).toBe(15 * 60 * 1000);
  });
});
