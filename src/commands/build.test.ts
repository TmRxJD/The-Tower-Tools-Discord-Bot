import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChannelType, PermissionFlagsBits, PermissionsBitField, type ChatInputCommandInteraction, type MessageComponentInteraction } from 'discord.js'
import { getLabResearchCatalog } from 'thetowersdk/data'
import { describe, expect, it, vi } from 'vitest'
import type { BuildStudioSnapshot } from '@tmrxjd/platform/tools/build-studio'
import { ScopedInteractionSessionRegistry } from '../core/scoped-interaction-session-registry'
import { createBuildShareReservation } from '../services/build-studio-adapter'
import { loadCanonicalClient } from '../services/build-studio-runtime'
import { buildControls } from './build-controls'
import { createBuildCommand, type BuildCommandRuntime } from './build'

const owner = '100000000000000001'
const botId = '100000000000000002'
const guildId = '100000000000000003'
const channelId = '100000000000000004'
const otherGuildId = '100000000000000005'
const otherChannelId = '100000000000000006'
const code = 'ABC123'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUm8AAAAASUVORK5CYII=', 'base64')
const fixtureRenderer = process.env.BUILD_STUDIO_FIXTURE_RENDERER
const fixtureOrigin = process.env.BUILD_STUDIO_FIXTURE_RENDER_ORIGIN
const fixtureAsset = process.env.BUILD_STUDIO_FIXTURE_RENDER_ASSET

function exportWithDamage(level: number) {
  const item = getLabResearchCatalog().find(stat => stat.displayName === 'Damage')!
  const research = Array.from({ length: item.index + 1 }, () => 0)
  research[item.index] = level
  return Buffer.from(JSON.stringify({ VersionNumber: 30, ResearchLevel: research, PlayerId: 'private-canary' }))
}

function exportWithModulePair() {
  return Buffer.from(JSON.stringify({
    VersionNumber: 1330,
    ModuleInventory: [],
    ModuleEquipped: [{ InfoIndex: 9, Level: 241, CurrentRarity: 15, Effects: [67, 72, 71, 18, 6, 30, 39, 42] }, null, null, null],
    AssistModuleSlots: [{
      Type: 0,
      EquippedModule: { InfoIndex: 41, Level: 222, CurrentRarity: 15, Effects: [58, 35, 75, 63, 22, 54, 78, 47] },
    }],
  }))
}

async function harness(upload?: boolean, overrides?: Partial<BuildCommandRuntime>, options: Record<string,string> = {}, start = true, operation: 'create'|'share' = 'create') {
  const registry = new ScopedInteractionSessionRegistry()
  let update: (interaction: MessageComponentInteraction) => Promise<void> = async () => {}
  let end = (_collected: unknown, _reason: string) => {}
  let filter = (_interaction: MessageComponentInteraction) => false
  const collector = {
    on(event: string, listener: typeof update | typeof end) {
      if (event === 'collect') update = listener as typeof update
      if (event === 'end') end = listener as typeof end
    },
    stop(reason: string) { end([], reason) },
  }
  const message = {
    id: 'private-message',
    createMessageComponentCollector(options: { filter: typeof filter }) { filter = options.filter; return collector },
    async awaitMessageComponent(options: { filter: (item: unknown) => boolean }) {
      const id = getComponent('customize')?.custom_id
      const item = makeComponent(id!)
      if (!options.filter(item)) throw new Error('Invalid test customize')
      return item
    },
  }
  const valid = new PermissionsBitField([
    PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.SendMessagesInThreads,
    PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.AttachFiles,
  ])
  let canPost = true
  let privateMember = true
  const send = vi.fn(async (_payload: unknown) => {})
  const makeGuild = (id: string, name: string) => ({
    id, name, available: true,
    members: { fetch: vi.fn(async ({ user }: { user: string }) => ({ id: user, isCommunicationDisabled: () => false })) },
    channels: { fetch: vi.fn(), fetchActiveThreads: vi.fn(async () => ({ threads: new Map() })) },
  })
  const makeChannel = (guild: ReturnType<typeof makeGuild>, id: string, name: string) => ({
    id, name, guild, guildId: guild.id, type: ChannelType.GuildText as ChannelType,
    archived: false, locked: false, parentId: channelId,
    isDMBased: () => false, isSendable: () => true,
    isThread() { return this.type === ChannelType.PrivateThread },
    members: { fetch: vi.fn(async ({ member }: { member: string }) => privateMember ? { id: member } : null) },
    permissionsFor: ({ id: memberId }: { id: string }) => canPost || memberId === botId ? valid : new PermissionsBitField(),
    send,
  })
  const guild = makeGuild(guildId, 'Invoking server')
  const other = makeGuild(otherGuildId, 'Another server')
  const channel = makeChannel(guild, channelId, 'invoking-channel')
  const otherChannel = makeChannel(other, otherChannelId, 'another-channel')
  guild.channels.fetch.mockResolvedValue(new Map([[channelId, channel]]))
  other.channels.fetch.mockResolvedValue(new Map([[otherChannelId, otherChannel]]))
  const client = {
    user: { id: botId }, scopedInteractionSessions: registry,
    channels: { fetch: vi.fn(async (id: string) => id === channelId ? channel : id === otherChannelId ? otherChannel : null) },
    guilds: { cache: new Map([[guildId, guild], [otherGuildId, other]]) },
  }
  type Payload = { content: string; files?: { attachment: Buffer }[]; embeds?: { toJSON(): { image?: { url: string } } }[];
    components?: { toJSON(): { components: { custom_id: string; options?: { label: string; value: string; default?: boolean }[] }[] } }[] }
  const edits: Payload[] = []
  const deferReply = vi.fn(async () => {})
  const editReply = vi.fn(async (payload: Payload | string) => { edits.push(typeof payload === 'string' ? {content:payload} : payload) })
  const reply = vi.fn(async (payload: Payload) => { edits.push(payload) })
  let shownModal: { custom_id: string; components: { type:number; component?: { type:number;custom_id:string;value?:string;options?:{label:string;value:string;default?:boolean}[] } }[] } | undefined
  const modalAck = vi.fn(async (payload?: Payload) => { if(payload) edits.push(payload) })
  const showModal = vi.fn(async (modal: { toJSON(): typeof shownModal }) => { shownModal = modal.toJSON() })
  const makeModal = async ({ filter }: { filter: (item: unknown) => boolean }, actor=owner) => {
    const select = (id:string) => shownModal?.components.find(label=>label.component?.custom_id===id)?.component
    const item = { customId: shownModal!.custom_id, user: { id: actor }, guildId, channelId,
      isButton: () => false, isStringSelectMenu: () => false, isUserSelectMenu: () => false, isRoleSelectMenu: () => false, isMentionableSelectMenu: () => false, isChannelSelectMenu: () => false, isModalSubmit: () => true, isFromMessage: () => true,
      deferUpdate: modalAck, reply: modalAck, editReply, fetchReply: async()=>message, replied:true, deferred:false,
      fields: {
        getTextInputValue: (id:string) => options.name ?? select(id)?.value ?? '',
        getStringSelectValues: (id:string) => {
          if (id==='sections') return options.sections ? options.sections.split(',') : select(id)?.options?.filter(option=>option.default).map(option=>option.value) ?? []
          if (id==='style') return [options.style ?? select(id)?.options?.find(option=>option.default)?.value ?? 'solid']
          if (id==='background') return [options.background ?? 'none']
          if (id==='preset') return [options.preset ?? 'current']
          return []
        },
      },
    }
    if (!filter(item)) throw new Error('Rejected test modal')
    return item
  }
  const interaction = {
    user: { id: owner }, options: {getSubcommand:()=>operation,getAttachment:()=>upload?{name:'tool_export.json'}:null}, guildId, channelId, client,
    deferReply, editReply, reply, showModal, awaitModalSubmit:makeModal,
    fetchReply: async () => message,
  }
  let latest = exportWithDamage(12)
  let snapshot: BuildStudioSnapshot
  const render = vi.fn(async () => [{ boardId: 'main', png }])
  const discard = vi.fn(async () => {})
  const reserveDelivery = vi.fn(async (_key: string, _destination: string) => true)
  const finalize = vi.fn(async (_code: string, _png?: Uint8Array) => ({
    code, snapshot, pngAvailable: _png!==undefined, publishedAt: '2026-12-29T01:00:00.000Z', expiresAt: '2027-01-29T01:00:00.000Z',
  }))
  const dependencies: BuildCommandRuntime = {
    sdkVersion: '0.14.2-dev.1', siteBaseUrl: 'https://fixture.example',
    latest: vi.fn(async () => latest), readUpload: vi.fn(async () => exportWithDamage(20)),
    prepare: async snapshot => ({ ...snapshot,layout:{ ...snapshot.layout,pins:snapshot.layout.order.map((tileId,index)=>({tileId,x:0,y:index*114,width:1000,height:100})) } }), render, reserveDelivery,
    backendForOwner: vi.fn(() => ({
      reserve: async (value: BuildStudioSnapshot) => { snapshot = value; return { code } }, finalize, discard, prepareArtwork: async()=>{},
    })),
    ...overrides,
  }
  const module = await import('@tmrxjd/platform/tools/build-studio')
  expect(module.previewBuildStudioToolExport(latest).profile.labs).toBeDefined()
  await createBuildCommand(() => dependencies).execute(interaction as unknown as ChatInputCommandInteraction)
  function getComponent(action: string) {
    return edits.at(-1)?.components?.flatMap(row => row.toJSON().components).find(component => component.custom_id.endsWith(':' + action))
  }
  function makeComponent(id: string, input?: { actor?: string; message?: string; values?: string[]; force?: boolean }) {
    const select = Boolean(input?.values)
    return {
      user: { id: input?.actor ?? owner }, message: { id: input?.message ?? message.id },
      customId: id, values: input?.values, isButton: () => !select, isStringSelectMenu: () => select,
      isModalSubmit: () => false, deferUpdate: vi.fn(async () => {}), showModal,
      awaitModalSubmit: (options: { filter:(item:unknown)=>boolean })=>makeModal(options,input?.actor ?? owner),
    } as unknown as MessageComponentInteraction
  }
  async function click(id: string | undefined, input?: { actor?: string; message?: string; values?: string[]; force?: boolean }) {
    expect(id).toBeDefined()
    const component=makeComponent(id!,input)
    if (filter(component) || input?.force) await update(component)
  }
  if(start && operation==='create' && getComponent('edit')) await click(getComponent('edit')?.custom_id)
  return {
    shownModal: () => shownModal, modalAck, reply, showModal,
    send, render, finalize, discard, deferReply, edits, dependencies, reserveDelivery, click,
    componentId: (action: string) => getComponent(action)?.custom_id,
    menuOptions: () => getComponent('pick')?.options ?? [],
    snapshot: () => snapshot,
    channel, setPrivateMember: (value: boolean) => { privateMember = value },
    replaceLatest: () => { latest = exportWithDamage(120) },
    setPermission: (value: boolean) => { canPost = value },
    payload: () => send.mock.calls[0][0] as Payload & { nonce: string; enforceNonce: boolean },
  }
}

describe('/build command', () => {
  it('scans explicit upload before the native preset/section modal, then shows one Share with immediate ack and no extra target screen', async () => {
    const h = await harness(true, {}, {}, false)
    const data = createBuildCommand(()=>undefined).data
    expect(data).toMatchObject({description:'Create or share a build collage',options:[{name:'create',type:1,options:[{type:11,name:'export'}]},{name:'share',type:1}]})
    expect(h.dependencies.readUpload).toHaveBeenCalledOnce()
    expect(h.showModal.mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(h.dependencies.readUpload!).mock.invocationCallOrder[0])
    expect(h.shownModal()?.components.some(label=>label.component?.custom_id==='sections')).toBe(false)
    expect(h.modalAck).toHaveBeenCalledOnce()
    expect(h.modalAck.mock.invocationCallOrder[0]).toBeLessThan(h.render.mock.invocationCallOrder[0])
    expect(h.componentId('share')).toBeDefined()
    expect(h.componentId('servers')).toBeUndefined()
    expect(h.componentId('here')).toBeUndefined()
    const before=h.render.mock.calls.length
    await h.click(h.componentId('share'))
    expect(h.edits.some(edit=>edit.content==='Sharing in this channel…')).toBe(true)
    expect(h.send).toHaveBeenCalledOnce()
    expect(h.render).toHaveBeenCalledTimes(before)
    expect(h.reserveDelivery).toHaveBeenCalledWith(expect.any(String),guildId+'/'+channelId)
  })
  it('populates real available sections from the scanned source and honors a multi-selection',async()=>{
    const combined=Buffer.from(JSON.stringify({...JSON.parse(exportWithDamage(12).toString()),...JSON.parse(exportWithModulePair().toString())}))
    const h=await harness(true,{readUpload:async()=>combined},{sections:'modules,labs'},false)
    const sections=h.shownModal()?.components.find(label=>label.component?.custom_id==='sections')?.component
    expect(sections?.options?.map(option=>option.value)).toEqual(expect.arrayContaining(['modules','labs']))
    expect(h.snapshot().layout.order).toEqual(expect.arrayContaining(['modules','labs']))
    expect(h.componentId('share')).toBeDefined()
  })
  it('offers only actually named saved presets and applies the chosen deck before rendering',async()=>{
    const source=Buffer.from(JSON.stringify({...JSON.parse(exportWithDamage(12).toString()),VersionNumber:1330,ModuleInventory:[],CardLevel:[7,7,7],CardCount:[80,80,80],CardUnlocked:[true,true,true],CardActive:[true,true,false],PresetName:['Farming example','Tournament example'],CurrentPreset:0,SlotPresetCardInt:[[0,1],[1,2]],SlotPresetCardAssignedBool:[[true,true],[true,true]]}))
    const h=await harness(true,{readUpload:async()=>source},{preset:'1'},false)
    const choices=h.shownModal()?.components.find(label=>label.component?.custom_id==='preset')?.component?.options
    expect(choices?.map(option=>option.label)).toEqual(['Current loadout','Farming example','Tournament example'])
    expect(h.snapshot().boards?.[0].name).toBe('Tournament example')
    expect(h.componentId('share')).toBeDefined()
  })
  it('acknowledges a slow import before the deadline and offers exactly one Customize action',async()=>{
    const h=await harness(true,{readUpload:async()=>{await new Promise(resolve=>setTimeout(resolve,1800));return exportWithDamage(20)}},{},false)
    expect(h.reply).toHaveBeenCalledOnce()
    expect(h.edits.some(edit=>edit.content==='Scanning your export…')).toBe(true)
    expect(h.edits.some(edit=>edit.content==='Export ready.'&&edit.components?.length===1)).toBe(true)
    expect(h.componentId('share')).toBeDefined()
  })
  it('sets title, style and genuine immutable background in the editor instead of slash options', async () => {
    const {STUDIO_GAME_BACKGROUND_ASSETS}=await import('@tmrxjd/platform/tools/build-studio/build-studio-background-catalog')
    const asset=STUDIO_GAME_BACKGROUND_ASSETS.find(item=>item.id==='arcade')!
    const artwork={id:asset.sha256,assetId:asset.id,width:asset.width,height:asset.height}
    const h=await harness(false,{gameBackground:async()=>artwork},{name:'Farming test',style:'glass',background:'arcade'})
    await h.click(h.componentId('preview'))
    expect(h.snapshot().layout.surface).toBe('glass')
    expect(h.snapshot().layout.background?.image).toEqual(artwork)
    expect(h.snapshot().boards?.[0].name).toBe('Farming test')
  })
  it('lists and shares only owner-scoped pre-existing frozen publications without reserving new codes or rendering', async () => {
    const p = await import('@tmrxjd/platform/tools/build-studio')
    const snapshot = p.createStudioDraft({...p.previewBuildStudioToolExport(exportWithModulePair()),sdkVersion:'0.14.4'}).snapshot()
    const share = {code,snapshot,pngAvailable:true,publishedAt:'2026-12-29T01:00:00.000Z',expiresAt:'2099-01-29T01:00:00.000Z'}
    const list = vi.fn(async()=>({shares:[{code,pngAvailable:true,publishedAt:share.publishedAt,expiresAt:share.expiresAt,preset:'farming' as const,sections:[]}],nextCursor:null}))
    const read = vi.fn(async()=>share), cover=vi.fn(async()=>png)
    const h=await harness(false,{listPublished:list,readPublished:read,publishedCover:cover},{},false,'share')
    expect(list).toHaveBeenCalledExactlyOnceWith(owner,undefined)
    expect(h.componentId('pick')).toBeUndefined()
    expect(h.componentId('existing')).toBeUndefined()
    expect(read).toHaveBeenCalledWith(owner,code)
    expect(cover).toHaveBeenCalledWith(code,owner)
    expect(h.edits.at(-1)?.files?.[0].attachment).toEqual(png)
    await h.click(h.componentId('share'))
    expect(h.send).toHaveBeenCalledOnce()
    expect(h.finalize).not.toHaveBeenCalled()
    expect(h.render).not.toHaveBeenCalled()
    expect(h.dependencies.latest).not.toHaveBeenCalled()
  })
  it('retains the scanned draft when a selected background is unavailable',async()=>{
    const h=await harness(true,{gameBackground:async()=>{throw new Error('unavailable')}},{background:'arcade'},false)
    expect(h.edits.at(-1)?.content).toContain('Review your available options')
    expect(h.componentId('appearance')).toBeDefined()
    expect(h.dependencies.readUpload).toHaveBeenCalledOnce()
    expect(h.render).not.toHaveBeenCalled()
    await h.click(h.componentId('preview'))
    expect(h.componentId('share')).toBeDefined()
    expect(h.dependencies.readUpload).toHaveBeenCalledOnce()
  })
  it('uses one Substats option for every primary and assist substat before publication', async () => {
    const h = await harness(true, { readUpload: async () => exportWithModulePair() })
    expect(h.edits.at(-1)?.content).toMatch(/^Build cards/)
    async function openModuleOptions() {
      await h.click(h.componentId('contents'))
      const choice = h.menuOptions().find(option => option.label === 'Modules')
      expect(choice).toBeDefined()
      await h.click(h.componentId('pick'), { values: [choice!.value] })
      const options = h.menuOptions()
      expect(options.filter(option => option.label === 'Substats')).toHaveLength(1)
      expect(options.map(option => option.label).join(' ')).not.toMatch(/Being Annihilator|Shrink Ray|Damage \/ Meter|Bounce Shot Targets/)
      return options
    }

    const options = await openModuleOptions()
    const staleMenu = h.componentId('pick')
    const visible = options.filter(option => option.default || option.label === 'Substats').map(option => option.value)
    await h.click(staleMenu, { values: visible })
    await h.click(h.componentId('preview'))
    const before = h.snapshot().profile.modules?.facts
    expect(before?.map(group => group.id)).toEqual(['primary:Cannon', 'assist:Cannon'])
    expect(before?.map(group => group.rows.filter(row => /^substat-\d+$/.test(row.id)).length)).toEqual([8, 8])

    await h.click(h.componentId('edit'))
    const currentOptions = await openModuleOptions()
    expect(currentOptions.find(option => option.label === 'Substats')?.default).toBe(true)
    const currentMenu = h.componentId('pick')
    const hidden = currentOptions.filter(option => option.default && option.label !== 'Substats').map(option => option.value)
    await h.click(staleMenu, { values: hidden, force: true })
    await h.click(currentMenu, { actor: botId, values: hidden, force: true })
    expect(h.componentId('pick')).toBe(currentMenu)
    expect(h.menuOptions().find(option => option.label === 'Substats')?.default).toBe(true)
    await h.click(currentMenu, { values: hidden })
    expect(h.menuOptions().find(option => option.label === 'Substats')?.default).toBe(false)
    await h.click(h.componentId('cards'))
    await h.click(h.componentId('link'))
    await h.click(h.componentId('share'))
    expect(h.finalize).toHaveBeenCalledOnce()
    const shared = await h.finalize.mock.results[0].value
    expect(shared.snapshot.profile.modules?.facts).toEqual(before?.map(group => ({
      ...group, rows: group.rows.filter(row => !/^substat-\d+$/.test(row.id)),
    })))
    expect(shared.pngAvailable).toBe(false)
    expect(h.payload().files).toHaveLength(0)
  })

  it.skipIf(!fixtureRenderer || !fixtureOrigin || !fixtureAsset)('delivers actual canonical Vue PNG pixels through the exact handler after a newer export', async () => {
    const client = loadCanonicalClient({ renderModule: fixtureRenderer!, renderOrigin: fixtureOrigin!, renderAssetPath: fixtureAsset! })
    const render = vi.fn(client.render)
    const prepare = vi.fn(client.prepare)
    const artwork=await client.gameBackground!('arcade')
    const h = await harness(false,{prepare,render,gameBackground:async()=>artwork},{style:'glass',background:'arcade'})
    await h.click(h.componentId('preview'))
    const snapshot = render.mock.calls[0][0]
    expect(snapshot.boards?.[0].name).toBeTruthy()
    expect(snapshot.layout.surface).toBe('glass')
    expect(snapshot.layout.background?.image).toEqual(artwork)
    expect(render.mock.calls[0][2]).toEqual([])
    await expect(render.mock.results[0].value).resolves.toEqual(expect.any(Array))
    const image = h.edits.at(-1)?.files?.[0].attachment
    expect(Buffer.isBuffer(image)).toBe(true)
    expect((image as Buffer).length).toBeGreaterThan(1000)
    expect((image as Buffer).subarray(0,8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]))
    const [websiteImage] = await client.render(snapshot, code,[])
    expect(image).toEqual(Buffer.from(websiteImage.png))
    h.replaceLatest()
    await h.click(h.componentId('share'))
    expect(h.send).toHaveBeenCalledOnce()
    expect(render).toHaveBeenCalledOnce()
    expect(h.payload().files?.[0].attachment).toEqual(image)
    expect(Buffer.from(h.finalize.mock.calls[0][1]!)).toEqual(image)
    expect(h.payload().embeds?.[0].toJSON().image?.url).toBe('attachment://build-1.png')
    expect(h.payload().content).toBe('https://fixture.example/builds?code=' + code)
    expect(h.payload().enforceNonce).toBe(true)
  },120000)

  it('sends the frozen preview once directly to the invoking channel, independently of a newer export', async () => {
    const h = await harness()
    expect(h.dependencies.latest).toHaveBeenCalledWith(owner)
    await h.click(h.componentId('preview'))
    const image = h.edits.at(-1)?.files?.[0].attachment
    expect(image).toEqual(png)
    h.replaceLatest()
    expect(h.send).not.toHaveBeenCalled()
    const share = h.componentId('share')
    await h.click(share, { actor: botId, force: true })
    await h.click(share, { message: 'wrong', force: true })
    expect(h.send).not.toHaveBeenCalled()
    await Promise.all([h.click(share), h.click(share)])
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.render).toHaveBeenCalledOnce()
    expect(h.reserveDelivery).toHaveBeenCalledWith(expect.any(String), guildId + '/' + channelId)
    expect(h.finalize.mock.calls[0][0]).toBe(code)
    expect(Buffer.from(h.finalize.mock.calls[0][1]!)).toEqual(image)
    expect(h.payload().content).toBe('https://fixture.example/builds?code=' + code)
    expect(h.payload().files?.[0].attachment).toEqual(image)
    expect(h.payload().embeds?.[0].toJSON().image?.url).toBe('attachment://build-1.png')
    expect(h.payload().nonce).toMatch(/^[0-9a-f]{25}$/)
    expect(h.payload().enforceNonce).toBe(true)
    expect(JSON.stringify(await h.finalize.mock.results[0].value)).not.toContain('private-canary')
  })

  it('invalidates Back to Edit controls and denies changed permissions after reserving', async () => {
    const h = await harness()
    await h.click(h.componentId('preview'))
    const previous = h.componentId('share')
    await h.click(h.componentId('edit'))
    expect(h.discard).not.toHaveBeenCalled()
    await h.click(h.componentId('preview'))
    expect(h.render).toHaveBeenCalledOnce()
    await h.click(previous, { force: true })
    expect(h.send).not.toHaveBeenCalled()
    h.reserveDelivery.mockImplementationOnce(async () => { h.setPermission(false); return true })
    await h.click(h.componentId('share'))
    expect(h.finalize).not.toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
    expect(h.componentId('share')).toBeUndefined()
  })

  it('denies a private thread after losing membership and stops duplicate reservations', async () => {
    const h = await harness()
    h.channel.type = ChannelType.PrivateThread
    await h.click(h.componentId('preview'))
    h.setPrivateMember(false)
    await h.click(h.componentId('share'))
    expect(h.reserveDelivery).not.toHaveBeenCalled()
    h.setPrivateMember(true)
    h.reserveDelivery.mockResolvedValueOnce(false)
    await h.click(h.componentId('share'))
    expect(h.finalize).not.toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
  })

  it('imports an explicit upload and offers a link-only preview after media rejection', async () => {
    const render = vi.fn(async()=>[{boardId:'main',png:Buffer.alloc(1_250_001)}])
    const h = await harness(true,{render},{},false)
    expect(h.dependencies.readUpload).toHaveBeenCalledOnce()
    expect(h.dependencies.latest).not.toHaveBeenCalled()
    expect(h.edits.at(-1)?.content).toContain('smaller collage')
    expect(h.discard).toHaveBeenCalledWith(code)
    await h.click(h.componentId('link'))
    expect(h.componentId('share')).toBeDefined()
    await h.click(h.componentId('share'))
    expect(h.finalize).toHaveBeenCalledWith(code, undefined)
    expect(render).toHaveBeenCalledOnce()
    expect(h.payload().files).toEqual([])
    expect(h.payload().content).toBe('https://fixture.example/builds?code=' + code)
  })

  it('pages choice controls safely and persists only one cross-instance reservation', async () => {
    const choices = Array.from({ length: 26 }, (_, i) => ({ id: String(i), title: String(i) }))
    const control = buildControls('fixture', { choices, picker: 'Cards', page: 1, multiple: true, buttons: [] })
    expect(control.pageChoices).toEqual([choices[25]])
    expect(control.ids).toEqual(['fixture:pick', 'fixture:prev'])
    const directory = await mkdtemp(join(tmpdir(), 'toolsbot-build-test-'))
    try {
      const a = createBuildShareReservation(directory), b = createBuildShareReservation(directory)
      expect((await Promise.all([a('key'), b('key')])).sort()).toEqual([false, true])
      expect(await createBuildShareReservation(directory)('key')).toBe(false)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
