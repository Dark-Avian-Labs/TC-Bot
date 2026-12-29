import type {
  ChatInputCommandInteraction,
  InteractionEditReplyOptions,
  InteractionUpdateOptions,
  StringSelectMenuInteraction,
} from 'discord.js';

import type { ExtendedClient, TroopRow } from '../types/index.js';
import { safeDeferReply, safeInteractionReply } from './safeDiscordResponse.js';
import { getSheetRowsCached, peekCachedSheetRows } from './sheetsCache.js';

export type SheetLoadResult = { ok: true; rows: TroopRow[] } | { ok: false; message: string };

export type CommandResponsePayload = Pick<
  InteractionEditReplyOptions,
  'content' | 'embeds' | 'components'
>;

export type SelectResponsePayload = Pick<
  InteractionUpdateOptions,
  'content' | 'embeds' | 'components'
>;

export function parseSheetNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  const raw = String(value).replace(/,/g, '').trim();
  if (raw === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function findPlayerTroopRows(rows: TroopRow[], tier: number, type?: string): TroopRow[] {
  const tierStr = String(tier);
  return rows.filter(
    (row) =>
      String(row.get('troopTier')) === tierStr &&
      row.get('isNPC') === 'N' &&
      (type === undefined || row.get('troopType') === type),
  );
}

function resolveSheetConfig(
  client: ExtendedClient,
  logTag: string,
):
  | { ok: true; googleSheets: NonNullable<ExtendedClient['GoogleSheets']>; sheetId: string }
  | { ok: false; message: string } {
  const googleSheets = client.GoogleSheets;
  if (!googleSheets) {
    return { ok: false, message: 'Google Sheets is not available.' };
  }
  const sheetId = process.env.GOOGLE_SHEET_ID?.trim();
  if (!sheetId) {
    console.error(`[${logTag}] Missing GOOGLE_SHEET_ID: cannot call getSheetRowsCached.`);
    return { ok: false, message: 'Google Sheet is not configured (missing GOOGLE_SHEET_ID).' };
  }
  return { ok: true, googleSheets, sheetId };
}

export async function loadTroopRowsForCommand(
  interaction: ChatInputCommandInteraction,
  logTag: string,
): Promise<SheetLoadResult> {
  const config = resolveSheetConfig(interaction.client as ExtendedClient, logTag);
  if (!config.ok) return config;

  const cached = peekCachedSheetRows(config.googleSheets, config.sheetId);
  if (cached) {
    return { ok: true, rows: cached };
  }

  await safeDeferReply(interaction);
  const rows = await getSheetRowsCached(config.googleSheets, config.sheetId);
  return { ok: true, rows };
}

export async function loadTroopRowsForSelect(
  interaction: StringSelectMenuInteraction,
  logTag: string,
): Promise<SheetLoadResult> {
  const config = resolveSheetConfig(interaction.client as ExtendedClient, logTag);
  if (!config.ok) return config;

  const cached = peekCachedSheetRows(config.googleSheets, config.sheetId);
  if (cached) {
    return { ok: true, rows: cached };
  }

  await interaction.deferUpdate();
  const rows = await getSheetRowsCached(config.googleSheets, config.sheetId);
  return { ok: true, rows };
}

export async function respondCommand(
  interaction: ChatInputCommandInteraction,
  payload: CommandResponsePayload | string,
): Promise<void> {
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply(payload);
    return;
  }
  if (typeof payload === 'string') {
    await safeInteractionReply(interaction, payload);
    return;
  }
  await safeInteractionReply(interaction, {
    content: payload.content ?? undefined,
    embeds: payload.embeds,
    components: payload.components,
  });
}

export async function respondSelect(
  interaction: StringSelectMenuInteraction,
  payload: SelectResponsePayload,
): Promise<void> {
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply(payload);
    return;
  }
  await interaction.update(payload);
}
