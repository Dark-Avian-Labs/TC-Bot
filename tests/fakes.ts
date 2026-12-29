import { Collection, Message, type EmbedBuilder } from 'discord.js';
import { vi } from 'vitest';

import type { Command, ExtendedClient, GoogleSheetsClient } from '../src/types/index.js';

type OptionValue = string | number | boolean | null | undefined;

export type AsyncFn<R = unknown> = (...args: unknown[]) => Promise<R>;

export interface FakeInteractionInit {
  id?: string;
  userId?: string;
  guildId?: string | null;
  options?: Record<string, OptionValue>;
  client?: unknown;
  replied?: boolean;
  deferred?: boolean;
  customId?: string;
  values?: string[];
  commandName?: string;
  memberPermissions?: unknown;
}

let interactionCounter = 0;
let spreadsheetCounter = 0;

/**
 * A chat-input / select-menu interaction that records every Discord call. `reply` and `deferReply`
 * flip the `replied` / `deferred` flags like discord.js does, and return an empty response so the
 * safe* wrappers skip the history scan.
 */
export function createFakeInteraction(init: FakeInteractionInit = {}) {
  const options = init.options ?? {};
  const read = (name: string): OptionValue => options[name] ?? null;
  const state = { replied: init.replied ?? false, deferred: init.deferred ?? false };

  const reply = vi.fn<AsyncFn>(async (..._args: unknown[]) => {
    state.replied = true;
    return { resource: null };
  });
  const deferReply = vi.fn<AsyncFn>(async (..._args: unknown[]) => {
    state.deferred = true;
    return { resource: null };
  });
  const deferUpdate = vi.fn<AsyncFn>(async (..._args: unknown[]) => {
    state.deferred = true;
    return { resource: null };
  });
  const editReply = vi.fn<AsyncFn>(async (..._args: unknown[]) => undefined);
  const followUp = vi.fn<AsyncFn>(async (..._args: unknown[]) => ({ resource: null }));
  const update = vi.fn<AsyncFn>(async (..._args: unknown[]) => undefined);

  const interaction = {
    id: init.id ?? `interaction-${++interactionCounter}`,
    type: 2,
    user: { id: init.userId ?? 'user-1', tag: 'user#0001', username: 'user' },
    guild: init.guildId === null ? null : { name: 'Test Guild' },
    guildId: init.guildId === undefined ? 'guild-1' : init.guildId,
    channelId: 'channel-1',
    createdTimestamp: Date.now(),
    client: init.client ?? {},
    customId: init.customId,
    values: init.values,
    commandName: init.commandName,
    memberPermissions: init.memberPermissions ?? null,
    member: null,
    get replied() {
      return state.replied;
    },
    get deferred() {
      return state.deferred;
    },
    options: {
      data: Object.entries(options).map(([name, value]) => ({ name, value })),
      getInteger: vi.fn<(name: string) => OptionValue>(read),
      getNumber: vi.fn<(name: string) => OptionValue>(read),
      getString: vi.fn<(name: string) => OptionValue>(read),
      getBoolean: vi.fn<(name: string) => OptionValue>(read),
    },
    inGuild: () => false,
    isStringSelectMenu: () => init.customId !== undefined,
    isChatInputCommand: () => init.customId === undefined,
    reply,
    deferReply,
    deferUpdate,
    editReply,
    followUp,
    update,
  };

  return {
    interaction: interaction as never,
    raw: interaction,
    reply,
    deferReply,
    deferUpdate,
    editReply,
    followUp,
    update,
  };
}

/** A Google Sheets client whose tab is `sheet`; values are served exactly as the API would. */
export function createFakeSheetsClient(sheet: {
  sheetId: number;
  title: string;
  values: unknown[][];
}) {
  const get = vi.fn<AsyncFn>(async (..._args: unknown[]) => ({
    data: { sheets: [{ properties: { sheetId: sheet.sheetId, title: sheet.title } }] },
  }));
  const valuesGet = vi.fn<AsyncFn>(async (..._args: unknown[]) => ({
    data: { values: sheet.values },
  }));
  const client = {
    spreadsheetId: `fake-spreadsheet-${++spreadsheetCounter}`,
    sheetsApi: { spreadsheets: { get, values: { get: valuesGet } } },
  } as unknown as GoogleSheetsClient;
  return { client, get, valuesGet };
}

/** Turns row objects into a header row plus value rows, like the officers' sheet. */
export function sheetValues(rows: Record<string, unknown>[]): unknown[][] {
  const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return [headers, ...rows.map((row) => headers.map((header) => row[header] ?? ''))];
}

export function createFakeClient(options: {
  sheets?: GoogleSheetsClient | null;
  commands?: Command[];
}): ExtendedClient {
  const commands = new Collection<string, Command>();
  for (const command of options.commands ?? []) {
    commands.set(command.data.name, command);
  }
  return {
    GoogleSheets: options.sheets ?? null,
    commands,
    ws: { ping: 42 },
  } as unknown as ExtendedClient;
}

/** A value that passes `instanceof Message`, which the safe* wrappers use to find the sent message. */
export function createFakeSentMessage(props: Record<string, unknown>): Message {
  const message = Object.create(Message.prototype) as Message;
  for (const [key, value] of Object.entries(props)) {
    Object.defineProperty(message, key, { value, configurable: true, writable: true });
  }
  return message;
}

export function createFakeChannelMessage(props: {
  id: string;
  content?: string;
  authorId?: string;
  interactionId?: string;
  referenceId?: string;
  createdTimestamp?: number;
  embeds?: EmbedBuilder[];
}) {
  const remove = vi.fn<AsyncFn<void>>(async () => undefined);
  const message = {
    id: props.id,
    content: props.content ?? '',
    author: { id: props.authorId ?? 'bot-1' },
    interaction: props.interactionId ? { id: props.interactionId } : null,
    reference: props.referenceId ? { messageId: props.referenceId } : null,
    createdTimestamp: props.createdTimestamp ?? 0,
    embeds: props.embeds ?? [],
    delete: remove,
  };
  return { message, remove };
}

export function lastCallArg<T = unknown>(mock: { mock: { calls: unknown[][] } }, argIndex = 0): T {
  const call = mock.mock.calls.at(-1);
  if (!call) throw new Error('mock was never called');
  return call[argIndex] as T;
}

/** The first embed of the last `editReply` / `update` payload, as plain API data. */
export function lastEmbed(mock: { mock: { calls: unknown[][] } }) {
  const payload = lastCallArg<{ embeds?: EmbedBuilder[] }>(mock);
  const embed = payload.embeds?.[0];
  if (!embed) throw new Error('last call carried no embed');
  return embed.toJSON();
}

export function silenceConsole() {
  return {
    log: vi.spyOn(console, 'log').mockImplementation(() => {}),
    warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    error: vi.spyOn(console, 'error').mockImplementation(() => {}),
    debug: vi.spyOn(console, 'debug').mockImplementation(() => {}),
  };
}
