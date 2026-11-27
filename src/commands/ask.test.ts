import { describe, expect, it, vi } from 'vitest';
import type { ChatInputCommandInteraction } from 'discord.js';
import { askCommand } from './ask';

vi.mock('../services/trackerai-kb-artifact', () => ({
  loadTrackerAiKbArtifactBundle: vi.fn(() => { throw new Error('Calculator should not load the KB'); }),
}));
vi.mock('../services/trackerai-cloud-ai', () => ({
  runTrackerAiCloudAnswer: vi.fn(() => { throw new Error('Calculator should not call the provider'); }),
}));

describe('/ask entry point', () => {
  it('privately replies with the real CF catalog total and keeps Share available', async () => {
    const editReply = vi.fn().mockResolvedValue(undefined);
    const reply = vi.fn();
    const deferReply = vi.fn().mockImplementation(() => { input.deferred = true; });
    const input = {
      id: 'test-interaction',
      isChatInputCommand: () => true,
      user: { id: 'test-user', username: 'test-user' },
      deferred: false,
      replied: false,
      options: { getString: () => 'how much to max CF', getBoolean: () => false },
      deferReply,
      reply,
      editReply,
      fetchReply: vi.fn().mockResolvedValue({}),
    };
    await askCommand.execute(input as unknown as ChatInputCommandInteraction);
    expect(deferReply).toHaveBeenCalledWith({ ephemeral: true });
    expect(reply).not.toHaveBeenCalled();
    expect(editReply).toHaveBeenCalledOnce();
    const payload = editReply.mock.calls[0][0];
    expect(payload.embeds[0].data.description).toContain('9,946 stones');
    expect(payload.embeds[0].data.description).toContain('Cooldown: 1,506 stones');
    expect(payload.components[0].toJSON().components[0].custom_id).toBe('ask_share');
  });
});
