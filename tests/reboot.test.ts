import { MessageFlags, PermissionFlagsBits, type ChatInputCommandInteraction } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import reboot from '../src/commands/utility/reboot.js';

function makeInteraction(overrides: {
  guild?: { name: string } | null;
  guildId?: string | null;
  confirm?: boolean | null;
}) {
  const reply = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
  const interaction = {
    guild: overrides.guild === undefined ? { name: 'DoW' } : overrides.guild,
    guildId: overrides.guildId === undefined ? 'guild-1' : overrides.guildId,
    user: { tag: 'admin#0001' },
    options: {
      getBoolean: vi.fn<(name: string) => boolean | null>((name) =>
        name === 'confirm' ? (overrides.confirm ?? null) : null,
      ),
    },
    reply,
  } as unknown as ChatInputCommandInteraction;
  return { interaction, reply };
}

describe('reboot command', () => {
  const originalGuildId = process.env.GUILD_ID;

  beforeEach(() => {
    vi.useFakeTimers();
    process.env.GUILD_ID = 'guild-1';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalGuildId === undefined) {
      delete process.env.GUILD_ID;
    } else {
      process.env.GUILD_ID = originalGuildId;
    }
  });

  it('requires Administrator permission in its slash command definition', () => {
    const json = reboot.data.toJSON() as { default_member_permissions?: string };
    expect(json.default_member_permissions).toBe(String(PermissionFlagsBits.Administrator));
  });

  it('rejects DMs, wrong guild, and confirm:false without emitting SIGTERM', async () => {
    const emitSpy = vi.spyOn(process, 'emit').mockImplementation(() => true);

    const dm = makeInteraction({ guild: null, guildId: null, confirm: true });
    await reboot.execute(dm.interaction);
    expect(dm.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));

    const wrongGuild = makeInteraction({ guildId: 'other-guild', confirm: true });
    await reboot.execute(wrongGuild.interaction);
    expect(wrongGuild.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));

    const unconfirmed = makeInteraction({ confirm: false });
    await reboot.execute(unconfirmed.interaction);
    expect(unconfirmed.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));

    vi.runAllTimers();
    expect(emitSpy).not.toHaveBeenCalledWith('SIGTERM');
  });

  it('emits SIGTERM only for matching GUILD_ID with confirm:true', async () => {
    const emitSpy = vi.spyOn(process, 'emit').mockImplementation(() => true);
    const ok = makeInteraction({ guildId: 'guild-1', confirm: true });

    await reboot.execute(ok.interaction);
    expect(ok.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
    expect(emitSpy).not.toHaveBeenCalledWith('SIGTERM');

    vi.advanceTimersByTime(500);
    expect(emitSpy).toHaveBeenCalledWith('SIGTERM');
  });
});
