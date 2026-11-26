import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EmbedBuilder, PermissionFlagsBits, PermissionsBitField, type ButtonInteraction } from 'discord.js'
import { chartCommand } from './chart'
import { chartSharePermissionStatus, requiredChartSharePermissions } from './chart-share-permissions'

const render = vi.hoisted(() => vi.fn())
vi.mock('../services/chart-render', () => ({
  renderChartAttachment: render,
  isChartRenderSuccess: (r: { status: string }) => r.status === 'success',
  isChartRenderError: (r: { status: string }) => r.status === 'error',
}))
vi.mock('../services/user-command-shared-state', () => ({ getUserCommandSharedState: vi.fn(), saveUserCommandSharedState: vi.fn() }))
vi.mock('../services/user-storage-resolution', () => ({ resolveUserStorageState: async () => ({ storageUserId: 'owner', state: { category: 'Bots', subcategory: 'Upgrades and Costs', item: 'Flame Bot', selectedStats: [] } }) }))
vi.mock('../core/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }))
vi.mock('./chart-command-helpers', async importOriginal => ({
  ...await importOriginal<typeof import('./chart-command-helpers')>(),
  createRenderedChartEmbed: () => new EmbedBuilder().setTitle('preview').setImage('attachment://chart.png'),
}))

const allPermissions = new PermissionsBitField(requiredChartSharePermissions(false).map(p => p.bit))

async function fixture(options: { permissions?: PermissionsBitField | null; sendError?: unknown; refreshed?: PermissionsBitField | null; refreshError?: boolean; thread?: boolean } = {}) {
  let collect: (button: unknown) => Promise<void> = async () => {}
  const send = options.sendError ? vi.fn().mockRejectedValue(options.sendError) : vi.fn().mockResolvedValue({ id: 'post' })
  const channel = { isTextBased: () => true, isThread: () => options.thread ?? false, send,
    permissionsFor: () => options.refreshed ?? null, fetch: vi.fn() }
  channel.fetch.mockImplementation(async () => { if (options.refreshError) throw new Error('unavailable'); return channel })
  const button = { customId: 'chart:session:share', user: { id: 'owner' }, isButton: () => true, channel,
    appPermissions: options.permissions === undefined ? allPermissions : options.permissions,
    guild: { members: { fetchMe: vi.fn().mockResolvedValue({}) } }, deferred: false, replied: false,
    reply: vi.fn().mockResolvedValue(undefined), followUp: vi.fn().mockResolvedValue(undefined),
    deferUpdate: vi.fn().mockImplementation(async () => { button.deferred = true }) }
  const interaction = { id: 'session', user: { id: 'owner' }, isChatInputCommand: () => true,
    deferReply: vi.fn(), editReply: vi.fn().mockResolvedValue(undefined), client: { scopedInteractionSessions: { register: vi.fn() } },
    fetchReply: async () => ({ id: 'preview', createMessageComponentCollector: () => ({ on: (event: string, cb: typeof collect) => { if (event === 'collect') collect = cb } }) }) }
  await chartCommand.execute(interaction as never)
  await collect(button)
  return { button, interaction, send }
}

beforeEach(() => { vi.clearAllMocks(); render.mockResolvedValue({ status: 'success', attachment: { imageBuffer: Buffer.from('test'), fileName: 'chart.png' } }) })

describe('chart Share permissions through /chart collector', () => {
  it('privately names missing permissions before render/send and retains preview', async () => {
    const f = await fixture({ permissions: new PermissionsBitField(PermissionFlagsBits.ViewChannel) })
    expect(f.button.reply).toHaveBeenCalledWith({ ephemeral: true, content: expect.stringContaining('Contact a server admin') })
    expect(f.button.reply.mock.calls[0][0].content).toContain('Send Messages, Embed Links, Attach Files')
    expect(f.send).not.toHaveBeenCalled(); expect(render).toHaveBeenCalledTimes(1)
    expect(f.interaction.editReply).toHaveBeenCalledTimes(1)
  })
  it('uses Send Messages in Threads rather than Send Messages', async () => {
    const f = await fixture({ thread: true, permissions: allPermissions })
    expect(f.button.reply.mock.calls[0][0].content).toContain('Send Messages in Threads')
    expect(f.send).not.toHaveBeenCalled()
  })
  it('shares in a thread when only the thread send bit is enabled', async () => {
    const f = await fixture({ thread: true, permissions: new PermissionsBitField(requiredChartSharePermissions(true).map(p => p.bit)) })
    expect(f.send).toHaveBeenCalledOnce(); expect(f.button.reply).not.toHaveBeenCalled()
  })
  it('handles a missing permission snapshot without inventing a precheck denial', async () => {
    const f = await fixture({ permissions: null })
    expect(f.send).toHaveBeenCalledOnce(); expect(f.button.reply).not.toHaveBeenCalled()
  })
  it('posts successfully without replacing private preview', async () => {
    const f = await fixture()
    expect(f.send).toHaveBeenCalledOnce(); expect(f.interaction.editReply).toHaveBeenCalledTimes(1)
    expect(f.button.followUp).not.toHaveBeenCalled()
  })
  it('handles a permission race privately and lists refreshed missing bits', async () => {
    const f = await fixture({ sendError: { code: 50013 }, refreshed: new PermissionsBitField(PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages | PermissionFlagsBits.EmbedLinks) })
    expect(f.button.followUp).toHaveBeenCalledWith({ ephemeral: true, content: expect.stringContaining('missing permissions for ToolsBot in this channel: Attach Files.') })
    expect(f.interaction.editReply).toHaveBeenCalledTimes(1)
  })
  it.each([false, true])('lists requirements without inventing missing bits when refresh has no proof (unavailable=%s)', async refreshError => {
    const f = await fixture({ sendError: { code: 50013 }, refreshed: allPermissions, refreshError })
    const reply = f.button.followUp.mock.calls[0][0]
    expect(reply.ephemeral).toBe(true); expect(reply.content).toContain('Required permissions: View Channel, Send Messages, Embed Links, Attach Files')
    expect(reply.content).not.toContain('missing permissions'); expect(f.interaction.editReply).toHaveBeenCalledTimes(1)
  })
  it('contains other send errors privately without destroying the preview', async () => {
    const f = await fixture({ sendError: new Error('network') })
    expect(f.button.followUp.mock.calls[0][0].content).toContain('private preview is still available')
    expect(f.interaction.editReply).toHaveBeenCalledTimes(1)
  })
  it('keeps render errors separate from send denial', async () => {
    render.mockResolvedValueOnce({ status: 'success', attachment: { imageBuffer: Buffer.from('test'), fileName: 'chart.png' } }).mockRejectedValueOnce(new Error('render failed'))
    const f = await fixture()
    expect(f.send).not.toHaveBeenCalled(); expect(f.interaction.editReply).toHaveBeenCalledTimes(2)
    expect(f.button.followUp).not.toHaveBeenCalled()
  })
  it('does not misapply guild permission requirements in DMs', async () => {
    expect((await chartSharePermissionStatus({ channel: { isThread: () => false }, guild: null, appPermissions: new PermissionsBitField() } as unknown as ButtonInteraction)).missing).toBeNull()
  })
})

