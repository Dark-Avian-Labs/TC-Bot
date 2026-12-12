import { describe, expect, it } from 'vitest';

import gearcheck from '../src/commands/aow/gearcheck.js';
import { createFakeInteraction, lastCallArg, lastEmbed } from './fakes.js';

describe('/gearcheck execute', () => {
  it('projects the stat to every upgrade level from the current one', async () => {
    const { interaction, deferReply, editReply } = createFakeInteraction({ options: { stat: 120, level: 20 } });

    await gearcheck.execute(interaction);

    expect(deferReply).toHaveBeenCalledOnce();
    const embed = lastEmbed(editReply);
    expect(embed.title).toBe('Gearcheck');
    const [current, calculated] = embed.fields ?? [];
    expect(current.value).toBe('```asciidoc\n+20: 120.00%```');
    // +20 is 3x the base stat, so the base is 40.
    expect(calculated.value).toBe(
      [
        '```asciidoc',
        '+0:: 40.00%',
        '+10:: 80.00%',
        '+13:: 92.00%',
        '+20:: 120.00%',
        '+30:: 160.00%',
        '+40:: 200.00%',
        '+50:: 240.00%```',
      ].join('\n'),
    );
  });

  it('treats an unupgraded piece (+0) as the base stat and keeps decimals', async () => {
    const { interaction, editReply } = createFakeInteraction({ options: { stat: 85.5, level: 0 } });

    await gearcheck.execute(interaction);

    const [current, calculated] = lastEmbed(editReply).fields ?? [];
    expect(current.value).toContain('+0: 85.50%');
    expect(calculated.value).toContain('+50:: 513.00%');
  });

  it('formats large values with thousands separators', async () => {
    const { interaction, editReply } = createFakeInteraction({ options: { stat: 12_345.5, level: 0 } });

    await gearcheck.execute(interaction);

    expect(lastEmbed(editReply).fields?.[0].value).toContain('12,345.50%');
  });

  it.each([
    ['no stat', { stat: null, level: 10 }, 'Stat value must be greater than 0'],
    ['a zero stat', { stat: 0, level: 10 }, 'Stat value must be greater than 0'],
    ['a negative stat', { stat: -4, level: 10 }, 'Stat value must be greater than 0'],
    ['no level', { stat: 10, level: null }, 'Gear level cannot be negative'],
    ['a negative level', { stat: 10, level: -1 }, 'Gear level cannot be negative'],
    ['an absurd level', { stat: 10, level: 101 }, 'Gear level 101 is unreasonably high (max expected: 100).'],
  ])('rejects %s', async (_label, options, content) => {
    const { interaction, editReply } = createFakeInteraction({ options });

    await gearcheck.execute(interaction);

    expect(lastCallArg(editReply)).toEqual({ content });
  });

  it('accepts the maximum level', async () => {
    const { interaction, editReply } = createFakeInteraction({ options: { stat: 11, level: 100 } });

    await gearcheck.execute(interaction);

    expect(lastEmbed(editReply).title).toBe('Gearcheck');
  });
});
