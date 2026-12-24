import { describe, expect, it, vi } from 'vitest';
import type { SupportedCommandInteraction } from '../core/command-types';
import { defineCommand } from './define';
import { defineMessageCommand } from './define-message';

vi.mock('../services/idb', () => ({
  getToolsBotDb: () => ({
    acronymOverrides: { toArray: async () => [
      { key: 'it', expansion: 'infinity threshold', updatedAt: 1 },
      { key: 'tb', expansion: 'Thunder Bot or Tactical Barrage', updatedAt: 2 },
    ] },
    acronymRemovals: { toArray: async () => [] },
  }),
}));

describe.each([defineCommand, defineMessageCommand])('$data.name', command => {
  async function reply(text: string) {
    const editReply = vi.fn();
    await command.execute({
      isChatInputCommand: () => command === defineCommand,
      isMessageContextMenuCommand: () => command === defineMessageCommand,
      options: { getString: () => text, getBoolean: () => false },
      targetMessage: { content: text },
      deferReply: vi.fn(),
      editReply,
    } as unknown as SupportedCommandInteraction);
    return editReply.mock.calls[0][0].content as string;
  }

  it.each(['it', 'It', 'iT', 'BIT IT2 aIT ITs'])('leaves %s alone', async text => {
    expect(await reply(text)).not.toContain('infinity threshold');
  });

  it('expands uppercase IT alone and inside punctuation or markdown', async () => {
    expect(await reply('IT')).toContain('**infinity threshold**');
    expect(await reply('(IT), _IT_ it It iT dW')).toContain(
      '(**infinity threshold**), _**infinity threshold**_ it It iT **Death Wave**',
    );
  });

  it('shows both TB meanings once, alone and in a mixed message', async () => {
    const both = '**Thunder Bot / Tactical Barrage**';
    expect(await reply('TB')).toContain(both);
    expect(await reply('it (tb), Tb IT TB2')).toContain(
      `it (${both}), ${both} **infinity threshold** TB2`,
    );
  });

  it('preserves both pronouns while expanding the pasted message', async () => {
    const text = 'i have no idea i know only scout i have no idea what chips there are but it did more dmg then DW, PS and CL and ILM so it got me by surprise';
    expect(await reply(text)).toContain(
      'but it did more **Damage** then **Death Wave**, **Poison Swamp** and **Chain Lightning** and **Inner Land Mines** so it got me by surprise',
    );
  });
});
