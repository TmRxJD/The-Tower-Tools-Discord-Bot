import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChannelType, PermissionFlagsBits, PermissionsBitField, type ButtonInteraction, type ChatInputCommandInteraction, type MessageComponentInteraction } from 'discord.js'
import { getLabResearchCatalog } from 'thetowersdk/data'
import { describe, expect, it, vi } from 'vitest'
import type { BuildStudioSnapshot } from '@tmrxjd/platform/tools/build-studio'
import { ScopedInteractionSessionRegistry } from '../core/scoped-interaction-session-registry'
import { createBuildShareReservation, parseBuildPublicAction, buildStudioPublicActions, buildPublicAttribution } from '../services/build-studio-adapter'
import { loadCanonicalClient } from '../services/build-studio-runtime'
import { buildControls } from './build-controls'
import { createBuildCommand, handleBuildPublicButton, type BuildCommandRuntime } from './build'
import { createBuildStudioFunction } from '../services/build-studio-function'

const legacyExecution=vi.hoisted(()=>vi.fn())
vi.mock('node-appwrite',async importOriginal=>{
  const actual=await importOriginal<typeof import('node-appwrite')>()
  return {...actual,Functions:class {createExecution=legacyExecution}}
})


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

async function harness(upload?: boolean, overrides?: Partial<BuildCommandRuntime>, options: Record<string,string> = {}, start = true, operation: 'create'|'share' = 'create', publicAction?:string) {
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
      const id = getComponent('customize')?.custom_id??getComponent('upload')?.custom_id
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
    members: { fetch: vi.fn(async ({ user }: { user: string }) => ({ id: user, displayName: 'Fixture guild name', displayAvatarURL:()=> 'https://cdn.discordapp.com/avatars/100000000000000001/fixture.png', isCommunicationDisabled: () => false })) },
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
  type Payload = { content: string; files?: { attachment: Buffer }[]; embeds?: { toJSON(): { image?: { url: string };author?:{name:string};thumbnail?:{url:string};title?:string;description?:string;footer?:{text:string} } }[];
    components?: { toJSON(): { components: { custom_id: string; label?:string; url?:string; options?: { label: string; value: string; default?: boolean }[] }[] } }[] }
  const edits: Payload[] = []
  const deferReply = vi.fn(async () => {})
  const editReply = vi.fn(async (payload: Payload | string) => { edits.push(typeof payload === 'string' ? {content:payload} : payload) })
  const reply = vi.fn(async (payload: Payload) => { edits.push(payload) })
  const showModal=vi.fn(async(_modal:unknown)=>{})
  let renameValue:string|undefined
  let editPreset:string|undefined
  let modalActor=owner
  let initialModal=true
  type TestModal={toJSON():{custom_id:string;title:string;components:{component:{custom_id:string;value?:string;options?:{label:string;value:string;default?:boolean}[];max_length?:number}}[]}}
  function modalData(){return (showModal.mock.calls.at(-1)?.[0] as TestModal).toJSON()}
  async function awaitModalSubmit({filter}:{filter:(item:unknown)=>boolean},fromMessage:boolean){
    const modal=modalData()
    const isUpload=modal.title==='Import build'||modal.title==='Compare export'
    if(!initialModal&&renameValue===undefined&&!isUpload)throw Error('Test modal canceled')
    const field=modal.components.find(x=>x.component.custom_id==='name')?.component
    const preset=modal.components.find(x=>x.component.custom_id==='preset')?.component
    const name=initialModal||isUpload?options.name??field?.value:renameValue
    const selection=(initialModal?options.preset:editPreset)??preset?.options?.find(x=>x.default)?.value??'current'
    if(isUpload)initialModal=true;else initialModal=false
    const submitted={attachmentSizeLimit:options.attachmentLimit?Number(options.attachmentLimit):undefined,customId:modal.custom_id,user:{id:modalActor,username:'Fixture username',globalName:'Fixture global name'},member:{nickname:'Fixture nickname'},guildId,channelId,client,isModalSubmit:()=>true,isButton:()=>false,isStringSelectMenu:()=>false,isUserSelectMenu:()=>false,isRoleSelectMenu:()=>false,isChannelSelectMenu:()=>false,isMentionableSelectMenu:()=>false,isFromMessage:()=>fromMessage,message:{id:message.id},deferUpdate:vi.fn(async()=>{}),reply,editReply,fetchReply:async()=>message,fields:{getTextInputValue:()=>name,getStringSelectValues:()=>[selection],getUploadedFiles:()=>{const file={name:'tool_export.json',size:123};return{size:1,first:()=>file}}}}
    if(!filter(submitted))throw Error('Modal scope failure')
    return submitted
  }
  const interaction = {
    user: {id:owner,username:'Fixture username',globalName:'Fixture global name'},member:{nickname:'Fixture nickname'},options: {getSubcommand:()=>operation,getAttachment:()=>upload?{name:'tool_export.json'}:null}, guildId, channelId, client,
    deferReply, editReply, reply, showModal,
    awaitModalSubmit:(opts:{filter:(item:unknown)=>boolean})=>awaitModalSubmit(opts,false),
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
    prepare: vi.fn(async (snapshot:BuildStudioSnapshot) => ({ ...snapshot,layout:{ ...snapshot.layout,pins:snapshot.layout.order.map((tileId,index)=>({tileId,x:0,y:index*114,width:Math.min(1000,snapshot.layout.canvasWidth??1360),height:100})) } })), render, reserveDelivery,
    backendForOwner: vi.fn(() => ({
      reserve: async (value: BuildStudioSnapshot) => { snapshot = value; return { code } }, finalize, discard, prepareArtwork: async()=>{},
    })),
    ...overrides,
  }
  const module = await import('@tmrxjd/platform/tools/build-studio')
  expect(module.previewBuildStudioToolExport(latest).profile.labs).toBeDefined()
  if(publicAction)await handleBuildPublicButton({...interaction,customId:publicAction,message:{id:'public-message',author:{id:options.publicAuthor??botId},embeds:options.publicSharer?[{author:{name:'JD shared a build'},thumbnail:{url:'https://cdn.discordapp.com/avatars/'+options.publicSharer+'/fixture.png'}}]:[]}} as unknown as ButtonInteraction,()=>dependencies)
  else await createBuildCommand(() => dependencies).execute(interaction as unknown as ChatInputCommandInteraction)
  function getComponent(action: string) {
    return edits.at(-1)?.components?.flatMap(row => row.toJSON().components).find(component => component.custom_id.endsWith(':' + action))
  }
  function makeComponent(id: string, input?: { actor?: string; message?: string; values?: string[]; force?: boolean }) {
    const select = Boolean(input?.values)
    return {
      attachmentSizeLimit: options.attachmentLimit?Number(options.attachmentLimit):undefined,
      user: {id:input?.actor??owner,username:'Fixture username',globalName:'Fixture global name'},member:{nickname:'Fixture nickname'},client,reply,editReply,fetchReply:async()=>message,message:{id:input?.message??message.id,author:{id:botId}},
      customId: id, values: input?.values, isButton: () => !select, isStringSelectMenu: () => select,
      isModalSubmit: () => false, deferUpdate: vi.fn(async () => {}), update: editReply, showModal,
      guildId,channelId,awaitModalSubmit:(opts:{filter:(item:unknown)=>boolean})=>awaitModalSubmit(opts,true),
    } as unknown as MessageComponentInteraction
  }
  async function click(id: string | undefined, input?: { actor?: string; message?: string; values?: string[]; force?: boolean }) {
    expect(id).toBeDefined()
    const component=makeComponent(id!,input)
    if (filter(component) || input?.force) await update(component)
  }
  void start
  if(options.sections)await click(getComponent('sections')?.custom_id,{values:options.sections.split(',')})
  return {
    reply, showModal, modalData, setRename:(value:string|undefined,preset?:string,actor=owner)=>{renameValue=value;editPreset=preset;modalActor=actor},
    send, render, finalize, discard, deferReply, edits, dependencies, reserveDelivery, click,
    componentId: (action: string) => getComponent(action)?.custom_id,
    componentLabel:(action:string)=>getComponent(action)?.label,
    menuOptions: (action='pick') => getComponent(action)?.options ?? [],
    snapshot: () => snapshot,
    channel, setPrivateMember: (value: boolean) => { privateMember = value },
    replaceLatest: () => { latest = exportWithDamage(120) },
    setPermission: (value: boolean) => { canPost = value },
    payload: () => send.mock.calls[0][0] as Payload & { nonce: string; enforceNonce: boolean },
  }
}

describe('/build command', () => {
  it('builds restart-safe public actions with normalized codes and the resolved website link',()=>{
    const row=buildStudioPublicActions('https://fixture.example','aBc123').toJSON()
    expect(row.components.map(x=>'label'in x?x.label:undefined)).toEqual(['Compare','Create Build','Go to Website'])
    expect(parseBuildPublicAction('build-public:compare:abc123')).toEqual({action:'compare',code:'ABC123'})
    expect(parseBuildPublicAction('build-public:create')).toEqual({action:'create'})
    const attributed=buildStudioPublicActions('https://fixture.example','aBc123',owner).toJSON()
    const compareButton=attributed.components[0]
    if(!('custom_id'in compareButton))throw Error('Missing comparison button')
    expect(parseBuildPublicAction(compareButton.custom_id)).toEqual({action:'compare',code:'ABC123',sharerId:owner})
    const embed={author:{name:'JD shared a build'},thumbnail:{url:'https://cdn.discordapp.com/avatars/'+owner+'/fixture.png'}}
    expect(buildPublicAttribution(undefined,embed,guildId)).toEqual({id:owner,name:'JD'})
    expect(buildPublicAttribution(otherGuildId,embed,guildId)).toBeUndefined()
    expect(buildPublicAttribution(undefined,{...embed,thumbnail:{url:'https://cdn.discordapp.com/embed/avatars/1.png'}},guildId)).toBeUndefined()
    expect(buildPublicAttribution(undefined,{...embed,thumbnail:{url:'https://untrusted.example/avatars/'+owner+'/fixture.png'}},guildId)).toBeUndefined()
    expect(buildPublicAttribution(undefined,{...embed,thumbnail:{url:'https://cdn.discordapp.com/guilds/'+otherGuildId+'/users/'+owner+'/avatars/fixture.png'}},guildId)).toBeUndefined()
    expect(parseBuildPublicAction('build-public:compare:../../bad')).toBeUndefined()
    expect(row.components[2]).toMatchObject({url:'https://fixture.example/builds?code=ABC123'})
  })
  it('compares the public reference against only viewer-owned saved facts in one image, with explicit share',async()=>{
    const p=await import('@tmrxjd/platform/tools/build-studio')
    const imported=p.previewBuildStudioToolExport(exportWithDamage(12))
    const draft=p.createStudioDraft({...imported,sdkVersion:'0.14.4'})
    const snap=draft.snapshot(),measured={...snap,layout:{...snap.layout,pins:snap.layout.order.map((tileId,index)=>({tileId,x:0,y:index*114,width:1000,height:100}))}}
    const source={code:'PUB123',snapshot:p.freezeStudioDraftTitle(measured,'Shared source'),pngAvailable:true,publishedAt:'2026-12-29T01:00:00Z',expiresAt:'2099-01-29T01:00:00Z'}
    const owned={...source,code:'OWN123',snapshot:p.freezeStudioDraftTitle(measured,'Your saved build')}
    const readPublic=vi.fn(async()=>source),readPublished=vi.fn(async()=>owned)
    const listPublished=vi.fn(async()=>({shares:[p.toBuildStudioShareSummary(source),p.toBuildStudioShareSummary(owned)],nextCursor:null}))
    const compare=vi.fn(async()=>[{boardId:'comparison',png}]),close=vi.fn(async()=>{})
    const createRenderSession=()=>({compare,prepare:async(snapshot:BuildStudioSnapshot)=>snapshot,render:async()=>[],preview:async()=>[],warmup:async()=>[],close})
    const h=await harness(false,{readPublic,readPublished,listPublished,createRenderSession},{publicSharer:otherGuildId},false,'share','build-public:compare:pub123:'+otherGuildId)
    expect(h.edits.at(-1)?.embeds?.map(x=>x.toJSON().title)).toEqual(['Build comparison'])
    expect(h.edits.at(-1)?.files).toHaveLength(1)
    expect(readPublic).toHaveBeenCalledExactlyOnceWith('PUB123')
    expect(listPublished).toHaveBeenCalledExactlyOnceWith(owner)
    expect(readPublished).toHaveBeenCalledExactlyOnceWith(owner,'OWN123')
    expect(compare).toHaveBeenCalledExactlyOnceWith(source.snapshot,owned.snapshot,expect.objectContaining({left:'JD’s Shared source',right:'Your saved build'}))
    expect(h.edits.at(-1)?.embeds?.[0].toJSON().description).toContain('<@'+otherGuildId+'>’s **Shared source**')
    expect(h.edits.at(-1)).toMatchObject({allowedMentions:{parse:[]}})
    expect(h.componentId('create-own')).toBeUndefined()
    expect(h.componentLabel('upload')).toBe('Upload Export')
    expect(h.menuOptions().find(o=>o.default)?.label).toBe('Your saved build - OWN123')
    expect(h.componentLabel('share')).toBe('Share Comparison')
    expect(h.render).not.toHaveBeenCalled()
    expect(h.finalize).not.toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
    await h.click(h.componentId('share'))
    expect(h.send).toHaveBeenCalledOnce()
    expect(h.payload().files).toHaveLength(1)
    expect(h.payload().embeds?.[0].toJSON().description).toContain('<@'+otherGuildId+'>’s **Shared source**')
    expect(h.payload()).toMatchObject({allowedMentions:{parse:[]}})
    expect(h.finalize).not.toHaveBeenCalled()
    expect(readPublic).toHaveBeenCalledTimes(2)
    expect(readPublished).toHaveBeenCalledTimes(2)
    const revoked=await harness(false,{readPublic,listPublished,readPublished,createRenderSession},{},false,'share','build-public:compare:PUB123')
    readPublic.mockRejectedValueOnce(Error('revoked'))
    await revoked.click(revoked.componentId('share'))
    expect(revoked.send).not.toHaveBeenCalled()
    expect(revoked.reserveDelivery).not.toHaveBeenCalled()
    const newOwn=await harness(false,{readPublic,listPublished:async()=>({shares:[],nextCursor:null}),readPublished,createRenderSession},{},false,'share','build-public:compare:PUB123')
    expect(newOwn.componentId('share')).toBeUndefined()
    await newOwn.click(newOwn.componentId('upload'))
    expect(newOwn.showModal).toHaveBeenCalledOnce()
    expect(newOwn.modalData().title).toBe('Compare export')
    expect(newOwn.modalData().components.map(x=>x.component.custom_id)).toEqual(['export'])
    expect(newOwn.componentLabel('share')).toBe('Share Comparison')
    expect(newOwn.finalize).not.toHaveBeenCalled()
    expect(newOwn.send).not.toHaveBeenCalled()
  })
  it('does not compare revoked or mismatched public sources or copied foreign buttons',async()=>{
    const readPublic=vi.fn(async()=>{throw Error('revoked')})
    const createRenderSession=()=>({compare:async()=>[{boardId:'comparison',png}],prepare:async(snapshot:BuildStudioSnapshot)=>snapshot,render:async()=>[],preview:async()=>[],warmup:async()=>[],close:async()=>{}})
    const h=await harness(false,{readPublic,readPublished:vi.fn(),listPublished:vi.fn(async()=>({shares:[],nextCursor:null})),createRenderSession},{},false,'share','build-public:compare:PUB123')
    expect(h.edits.at(-1)?.content).toBe('This shared build is unavailable.')
    expect(h.send).not.toHaveBeenCalled()
    const copied=await harness(false,{readPublic},{publicAuthor:otherGuildId},false,'share','build-public:compare:PUB123')
    expect(copied.edits.at(-1)?.content).toBe('Build collages are unavailable here.')
    expect(readPublic).toHaveBeenCalledTimes(1)
  })
  it('routes the persistent Create Build button into the existing preset/name workflow and native upload fallback',async()=>{
    const h=await harness(false,{},{},false,'create','build-public:create')
    expect(h.showModal).toHaveBeenCalledOnce()
    expect(h.modalData().title).toBe('Build settings')
    expect(h.componentId('share')).toBeDefined()
    expect(h.componentId('upload-new')).toBeDefined()
    await h.click(h.componentId('upload-new'))
    expect(h.showModal).toHaveBeenCalledTimes(2)
    expect(h.dependencies.readUpload).toHaveBeenCalledOnce()
    expect(h.send).not.toHaveBeenCalled()
    const upload=await harness(false,{latest:async()=>undefined},{},false,'create','build-public:create')
    expect(upload.showModal).toHaveBeenCalledTimes(1)
    expect(upload.modalData().title).toBe('Import build')
    expect(upload.dependencies.readUpload).toHaveBeenCalledOnce()
    expect(upload.componentId('share')).toBeDefined()
    expect(upload.send).not.toHaveBeenCalled()
  })

  it('opens the small settings modal directly then acknowledges before rendering', async () => {
    const h = await harness(true, {}, {}, false)
    const data = createBuildCommand(()=>undefined).data
    expect(data).toMatchObject({description:'Create or share a build collage',options:[{name:'create',type:1,options:[{type:11,name:'export'}]},{name:'share',type:1}]})
    expect(h.dependencies.readUpload).toHaveBeenCalledOnce()
    expect(h.showModal.mock.invocationCallOrder[0]).toBeLessThan(h.reply.mock.invocationCallOrder[0])
    expect(h.showModal).toHaveBeenCalledOnce()
    expect(h.componentId('sections')).toBeUndefined()
    expect(h.reply.mock.invocationCallOrder[0]).toBeLessThan(h.render.mock.invocationCallOrder[0])
    expect(h.componentId('share')).toBeDefined()
    expect(h.componentId('servers')).toBeUndefined()
    expect(h.componentId('here')).toBeUndefined()
    const before=h.render.mock.calls.length
    await h.click(h.componentId('share'))
    expect(h.edits.some(edit=>edit.content==='Sharing in this channel.')).toBe(true)
    expect(h.send).toHaveBeenCalledOnce()
    expect(h.render).toHaveBeenCalledTimes(before)
    expect(h.reserveDelivery).toHaveBeenCalledWith(expect.any(String),guildId+'/'+channelId)
  })
  it('uses fast private preview bytes only, then one exact final capture on Share and closes the warm session',async()=>{
    const prepare=vi.fn(async(snapshot:BuildStudioSnapshot)=>({...snapshot,layout:{...snapshot.layout,pins:snapshot.layout.order.map((tileId,index)=>({tileId,x:0,y:index*114,width:Math.min(1000,snapshot.layout.canvasWidth??1360),height:100}))}}))
    const fastPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
    const preview=vi.fn(async(_snapshot:BuildStudioSnapshot)=>[{boardId:'main',png:fastPng}])
    const render=vi.fn(async(_snapshot:BuildStudioSnapshot,_code?:string)=>[{boardId:'main',png}])
    const warmup=vi.fn(async()=>[]),close=vi.fn(async()=>{})
    const createRenderSession=vi.fn(()=>({prepare,preview,render,warmup,close}))
    const h=await harness(true,{createRenderSession},{},false)
    expect(createRenderSession).toHaveBeenCalledOnce()
    expect(warmup).not.toHaveBeenCalled()
    expect(prepare).toHaveBeenCalledWith(expect.anything(),[],{targetSchemaVersion:4})
    expect(preview).toHaveBeenCalledOnce()
    expect(render).not.toHaveBeenCalled()
    expect(h.snapshot()).toBeUndefined()
    expect(h.dependencies.prepare).not.toHaveBeenCalled()
    await h.click(h.componentId('shape'),{values:['portrait']})
    expect(preview).toHaveBeenCalledTimes(2)
    expect(h.discard).not.toHaveBeenCalled()
    expect(h.snapshot()).toBeUndefined()
    expect(h.edits.at(-1)?.files?.[0].attachment).toEqual(fastPng)
    const latest=preview.mock.calls.at(-1)![0]
    await h.click(h.componentId('share'))
    expect(render).toHaveBeenCalledExactlyOnceWith(latest,code,[],{includeNativePng:true})
    expect(h.finalize.mock.calls[0][0]).toBe(code)
    expect(Buffer.from(h.finalize.mock.calls[0][1]!)).toEqual(png)
    expect(close).toHaveBeenCalledOnce()
    expect(h.payload().files?.[0].attachment).toEqual(png)
    expect(h.payload().files?.[0].attachment).not.toEqual(fastPng)
  })
  it('populates real available sections from the scanned source and honors a multi-selection',async()=>{
    const combined=Buffer.from(JSON.stringify({...JSON.parse(exportWithDamage(12).toString()),...JSON.parse(exportWithModulePair().toString())}))
    const h=await harness(true,{readUpload:async()=>combined},{sections:'modules,labs'},false)
    const sections=h.menuOptions('sections')
    expect(sections.map(option=>option.value)).toEqual(expect.arrayContaining(['modules','labs']))
    expect(h.snapshot().layout.order).toEqual(expect.arrayContaining(['modules','labs']))
    expect(h.componentId('share')).toBeDefined()
  })
  it('offers only actually named saved presets and applies the chosen deck before rendering',async()=>{
    const source=Buffer.from(JSON.stringify({...JSON.parse(exportWithDamage(12).toString()),VersionNumber:1330,ModuleInventory:[],CardLevel:[7,7,7],CardCount:[80,80,80],CardUnlocked:[true,true,true],CardActive:[true,true,false],PresetName:['Farming example','Tournament example'],CurrentPreset:0,SlotPresetCardInt:[[0,1],[1,2]],SlotPresetCardAssignedBool:[[true,true],[true,true]]}))
    const h=await harness(true,{readUpload:async()=>source},{preset:'1'},false)
    const choices=h.modalData().components.find(row=>row.component.custom_id==='preset')?.component.options
    expect(choices?.map(option=>option.label)).toEqual(['Current loadout','Farming example','Tournament example'])
    expect(h.snapshot().boards?.[0].name).toBe('My Build - Fixture nickname')
    expect(h.componentId('share')).toBeDefined()
  })
  it('opens the preset/name modal directly and Edit preserves the same preview choices',async()=>{
    const source=Buffer.from(JSON.stringify({...JSON.parse(exportWithDamage(12).toString()),VersionNumber:1330,ModuleInventory:[],CardLevel:[7,7,7],CardCount:[80,80,80],CardUnlocked:[true,true,true],CardActive:[true,true,false],PresetName:['Farming example'],CurrentPreset:0,SlotPresetCardInt:[[0,1]],SlotPresetCardAssignedBool:[[true,true]]}))
    const h=await harness(true,{readUpload:async()=>source},{preset:'0'},false)
    expect(h.modalData().components[0].component.options?.map(option=>option.label)).toEqual(['Current loadout','Farming example'])
    expect(h.modalData().components[1].component).toMatchObject({value:'My Build - Fixture nickname',max_length:48})
    await h.click(h.componentId('card-color'),{values:['teal']})
    expect(h.componentLabel('edit')).toBe('Edit')
    expect(h.edits.at(-1)?.components?.at(-1)?.toJSON().components.map(component=>component.label)).toEqual(['Edit','Style: Solid','Share'])
    h.setRename('My farming build')
    await h.click(h.componentId('edit'))
    expect(h.modalData().title).toBe('Build settings')
    expect(h.modalData().components[0].component.options?.find(option=>option.default)?.value).toBe('0')
    expect(h.modalData().components[1].component.value).toBe('My Build - Fixture nickname')
    expect(h.snapshot().boards?.[0].name).toBe('My farming build')
    expect(h.snapshot().layout.cardColor).toBe('#173331')
    expect(h.componentId('share')).toBeDefined()
    h.setRename('Wrong actor',undefined,botId)
    await h.click(h.componentId('edit'))
    expect(h.snapshot().boards?.[0].name).toBe('My farming build')
    h.setRename(undefined)
    await h.click(h.componentId('edit'))
    expect(h.snapshot().boards?.[0].name).toBe('My farming build')
  })
  it('uses canonical adaptive width for a fuller fictional build',async()=>{
    const p=await import('@tmrxjd/platform/tools/build-studio')
    const bytes=await readFile(join(__dirname,'fixtures','build-studio-full-fictional.json'))
    const h=await harness(true,{readUpload:async()=>bytes},{preset:'1'},false)
    const snapshot=h.snapshot()
    const count=Object.values(snapshot.profile).reduce((n,domain)=>n+(domain?.facts??[]).reduce((m,g)=>m+g.rows.length,0),0)
    expect(count).toBeGreaterThan(500)
    expect(vi.mocked(h.dependencies.prepare).mock.calls[0][0].layout.canvasWidth).toBe(p.studioDefaultPosterWidth(count))
    expect(snapshot.layout.canvasWidth).toBeGreaterThan(1360)
    const landscapeWidth=h.snapshot().layout.canvasWidth
    await h.click(h.componentId('shape'),{values:['portrait']})
    expect(h.snapshot().layout.orientation).toBe('portrait')
    expect(h.snapshot().layout.canvasHeight).toBeUndefined()
    const beforeReturn=vi.mocked(h.dependencies.prepare).mock.calls.length
    await h.click(h.componentId('shape'),{values:['landscape']})
    expect(h.snapshot().layout.orientation).toBe('landscape')
    expect(h.snapshot().layout.canvasWidth).toBe(landscapeWidth)
    expect(vi.mocked(h.dependencies.prepare).mock.calls).toHaveLength(beforeReturn)
    expect(h.snapshot().layout.canvasHeight).toBeUndefined()
    expect(h.snapshot().boards?.[0].name).toBe('My Build - Fixture nickname')
  })
  it('rejects a closer-aspect alternate that creates a large new gap',async()=>{
    const bytes=await readFile(join(__dirname,'fixtures','build-studio-full-fictional.json'))
    const prepare=vi.fn(async(snapshot:BuildStudioSnapshot)=>{
      const width=snapshot.layout.canvasWidth!
      const gap=width>2560
      return {...snapshot,layout:{...snapshot.layout,pins:snapshot.layout.order.map((tileId,index)=>({tileId,x:0,y:index*184,width:Math.floor(width*(gap?.84:1)),height:180}))}}
    })
    const h=await harness(true,{readUpload:async()=>bytes,prepare},{},false)
    const widths=prepare.mock.calls.map(([snapshot])=>snapshot.layout.canvasWidth)
    expect(widths[0]).toBe(2560)
    expect(widths.length).toBeLessThanOrEqual(3)
    expect(new Set(widths).size).toBe(widths.length)
    expect(h.snapshot().layout.canvasWidth).toBe(2560)
    expect(h.render).toHaveBeenCalledOnce()
  })
  it.each(['improves','good','still-sparse','fallback-improves'] as const)('fits a low-fact default layout only when beneficial (%s)',async(mode)=>{
    const initialWidth=1360
    const prepare=vi.fn(async(snapshot:BuildStudioSnapshot)=>{
      const width=snapshot.layout.canvasWidth!
      const poor=mode!=='good'&&width===initialWidth
      const remainingGap=(mode==='still-sparse'||mode==='fallback-improves'&&width!==1200)&&width!==initialWidth
      const height=Math.round(width/1.52)-64
      const perTile=Math.floor(height/snapshot.layout.order.length)
      return {...snapshot,layout:{...snapshot.layout,pins:snapshot.layout.order.map((tileId,index)=>({
        tileId,x:0,y:index*perTile,width:Math.floor(width*(poor?.76:remainingGap?.79:1)),height:perTile,
      }))}}
    })
    const h=await harness(false,{prepare})
    const first=prepare.mock.calls[0][0]
    const count=Object.values(first.profile).reduce((n,domain)=>n+(domain?.facts??[]).reduce((m,g)=>m+g.rows.length,0),0)
    expect(count).toBeLessThanOrEqual(500)
    expect(first.layout.canvasWidth).toBe(initialWidth)
    expect(prepare.mock.calls.length).toBeLessThanOrEqual(3)
    const chosen=h.snapshot()
    const {studioShapeGeometry}=await import('@tmrxjd/platform/tools/build-studio')
    const actual=studioShapeGeometry(chosen.layout,'landscape')
    expect(Math.abs(actual.error)).toBeLessThan(.15)
    expect(chosen.layout.pins.map(pin=>pin.tileId).sort()).toEqual(chosen.layout.order.slice().sort())
    if(mode==='good'){
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(chosen.layout.canvasWidth).toBe(initialWidth)
    }else if(mode==='improves'||mode==='fallback-improves'){
      expect(actual.density).toBeGreaterThan(.94)
    }else expect(actual.density).toBeGreaterThanOrEqual(.75)
    const before=prepare.mock.calls.length
    await h.click(h.componentId('card-color'),{values:['teal']})
    expect(prepare).toHaveBeenCalledTimes(before)
  })
  it('acknowledges a slow import immediately and automatically opens the preview',async()=>{
    const h=await harness(true,{readUpload:async()=>{await new Promise(resolve=>setTimeout(resolve,1800));return exportWithDamage(20)}},{},false)
    expect(h.reply).toHaveBeenCalledOnce()
    expect(h.edits.some(edit=>edit.content==='Reading your export.')).toBe(true)
    expect(h.componentId('customize')).toBeUndefined()
    expect(h.showModal).toHaveBeenCalledOnce()
    expect(h.componentId('share')).toBeDefined()
  })
  it('offers only solid card colors, switches explicitly to Glass backgrounds, and remembers each mode',async()=>{
    const {STUDIO_GAME_BACKGROUND_ASSETS}=await import('@tmrxjd/platform/tools/build-studio/build-studio-background-catalog')
    const asset=STUDIO_GAME_BACKGROUND_ASSETS.find(item=>item.id==='arcade')!
    const artwork={id:asset.sha256,assetId:asset.id,width:asset.width,height:asset.height}
    const h=await harness(false,{gameBackground:async()=>artwork},{name:'Farming test'})
    expect(h.componentId('style-toggle')).toBeDefined()
    expect(h.componentId('background')).toBeUndefined()
    expect(h.menuOptions('card-color').map(o=>o.value)).toEqual(['slate','indigo','plum','teal','charcoal','umber'])
    await h.click(h.componentId('card-color'),{values:['teal']})
    expect(h.snapshot().layout.cardColor).toBe('#173331')
    expect(h.snapshot().layout.surface).toBe('solid')
    const oldStyle=h.componentId('style-toggle')
    await h.click(h.componentId('shape'),{values:['square']})
    expect(h.snapshot().layout.orientation).toBe('square')
    await h.click(oldStyle,{force:true})
    expect(h.snapshot().layout.surface).toBe('solid')
    await h.click(h.componentId('style-toggle'))
    expect(h.snapshot().layout.surface).toBe('glass')
    expect(h.componentId('card-color')).toBeUndefined()
    expect(h.menuOptions('background')).toHaveLength(25)
    const beforePrepare=vi.mocked(h.dependencies.prepare).mock.calls.length
    const beforePage=h.edits.length
    await h.click(h.componentId('background'),{values:['arcade']})
    expect(h.snapshot().layout.background?.image).toEqual(artwork)
    expect(h.snapshot().layout.backgroundColor).toBeUndefined()
    expect(vi.mocked(h.dependencies.prepare).mock.calls).toHaveLength(beforePrepare)
    expect(h.edits.length).toBe(beforePage+2)
    const beforeSame=h.edits.length
    await h.click(h.componentId('background'),{values:['arcade']})
    expect(h.edits.length).toBe(beforeSame)
    await h.click(h.componentId('background-next'))
    expect(h.edits.length).toBe(beforeSame+1)
    expect(h.menuOptions('background').filter(o=>o.value.startsWith('color:'))).toHaveLength(6)
    expect(h.menuOptions('background').length).toBeLessThanOrEqual(25)
    await h.click(h.componentId('background'),{values:['color:plum']})
    expect(h.snapshot().layout.backgroundColor).toBe('#302234')
    expect(h.snapshot().layout.background).toBeUndefined()
    await h.click(h.componentId('style-toggle'))
    expect(h.snapshot().layout.surface).toBe('solid')
    expect(h.snapshot().layout.cardColor).toBe('#173331')
    expect(h.snapshot().layout.backgroundColor).toBeUndefined()
    expect(h.componentId('background')).toBeUndefined()
    await h.click(h.componentId('style-toggle'))
    expect(h.snapshot().layout.surface).toBe('glass')
    expect(h.snapshot().layout.backgroundColor).toBe('#302234')
    expect(h.menuOptions('background').find(o=>o.default)?.value).toBe('color:plum')
    expect(h.snapshot().boards?.[0].name).toBe('Farming test')
    const count=h.render.mock.calls.length
    await h.click(h.componentId('background'),{values:['color:plum']})
    expect(h.render).toHaveBeenCalledTimes(count)
    expect(h.showModal).toHaveBeenCalledOnce()
    expect(h.componentId('share')).toBeDefined()
    expect(h.edits.at(-1)?.components?.length).toBeLessThanOrEqual(5)
  })
  it('fences stale visual actions while rendering and shares exactly the latest displayed preview',async()=>{
    const {STUDIO_GAME_BACKGROUND_ASSETS}=await import('@tmrxjd/platform/tools/build-studio/build-studio-background-catalog')
    const asset=STUDIO_GAME_BACKGROUND_ASSETS.find(item=>item.id==='arcade')!
    const artwork={id:asset.sha256,assetId:asset.id,width:asset.width,height:asset.height}
    const images=[png,png,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'),png]
    let release!:()=>void
    let started!:()=>void
    const entered=new Promise<void>(resolve=>{started=resolve})
    const gate=new Promise<void>(resolve=>{release=resolve})
    let count=0
    const render=vi.fn(async()=>{
      const index=count++
      if(index===2){started();await gate}
      return [{boardId:'main',png:images[index]!}]
    })
    const h=await harness(false,{render,gameBackground:async()=>artwork},{name:'Different Tower profile'},false)
    await h.click(h.componentId('style-toggle'))
    const shape=h.componentId('shape'),background=h.componentId('background'),share=h.componentId('share')
    const update=h.click(shape,{values:['square']})
    await entered
    // These belong to the previous preview while the shape render is pending.
    await h.click(background,{values:['arcade'],force:true})
    await h.click(share,{force:true})
    expect(render).toHaveBeenCalledTimes(3)
    expect(h.send).not.toHaveBeenCalled()
    release()
    await update
    expect(h.snapshot().layout.orientation).toBe('square')
    const oldShare=h.componentId('share')
    await h.click(h.componentId('background'),{values:['arcade']})
    expect(h.snapshot().layout.background?.image).toEqual(artwork)
    const displayed=h.edits.at(-1)?.files?.[0].attachment
    expect(displayed).toEqual(images[3])
    await h.click(oldShare,{force:true})
    expect(h.send).not.toHaveBeenCalled()
    await h.click(h.componentId('share'))
    expect(render).toHaveBeenCalledTimes(4)
    expect(h.send).toHaveBeenCalledOnce()
    expect(Buffer.from(h.finalize.mock.calls[0][1]!)).toEqual(displayed)
    const result=await h.finalize.mock.results[0].value
    expect(result.snapshot.layout.orientation).toBe('square')
    expect(result.snapshot.layout.background?.image).toEqual(artwork)
    expect(result.snapshot.boards?.[0].name).toBe('Different Tower profile')
    expect(h.payload().files?.[0].attachment).toEqual(displayed)
    expect(h.payload().embeds?.[0].toJSON().author?.name).toBe('Fixture guild name shared a build')
    expect(h.payload().embeds?.[0].toJSON().thumbnail?.url).toBe('https://cdn.discordapp.com/avatars/100000000000000001/fixture.png')
  })
  it('lists and shares only owner-scoped pre-existing frozen publications without reserving new codes or rendering', async () => {
    const p = await import('@tmrxjd/platform/tools/build-studio')
    const snapshot = p.createStudioDraft({...p.previewBuildStudioToolExport(exportWithModulePair()),sdkVersion:'0.14.4'}).snapshot()
    const share = {code,snapshot,pngAvailable:true,publishedAt:'2026-12-29T01:00:00.000Z',expiresAt:'2099-01-29T01:00:00.000Z'}
    const list = vi.fn(async()=>({shares:[{code,pngAvailable:true,publishedAt:share.publishedAt,expiresAt:share.expiresAt,preset:'farming' as const,sections:[]}],nextCursor:null}))
    const read = vi.fn(async()=>share), cover=vi.fn(async()=>png)
    const h=await harness(false,{listPublished:list,readPublished:read,publishedCover:cover},{},false,'share')
    expect(h.reply.mock.invocationCallOrder[0]).toBeLessThan(list.mock.invocationCallOrder[0])
    expect(list).toHaveBeenCalledExactlyOnceWith(owner,undefined)
    expect(h.componentId('pick')).toBeUndefined()
    expect(h.componentId('existing')).toBeUndefined()
    expect(read).toHaveBeenCalledWith(owner,code)
    expect(cover).toHaveBeenCalledWith(code,owner)
    await vi.waitFor(()=>expect(h.edits.at(-1)?.files?.[0].attachment).toEqual(png))
    await h.click(h.componentId('share'))
    expect(h.send).toHaveBeenCalledOnce()
    expect(h.payload().embeds?.[0].toJSON().author?.name).toBe('Fixture guild name shared a build')
    expect(h.payload().embeds?.[0].toJSON().thumbnail?.url).toContain('cdn.discordapp.com/avatars/')
    expect(h.payload().embeds?.[0].toJSON().footer?.text).toBe('Made with The Tower Run Tracker Build Studio\nUse /build to create a collage.')
    expect(h.payload().components?.[0].toJSON().components.map(x=>x.label)).toEqual(['Compare','Create Build','Go to Website'])
    expect(h.finalize).not.toHaveBeenCalled()
    expect(h.render).not.toHaveBeenCalled()
    expect(h.dependencies.latest).not.toHaveBeenCalled()
  })
  it('loads and switches published previews through the actual legacy production SDK owner fallback',async()=>{
    const p=await import('@tmrxjd/platform/tools/build-studio')
    const snapshot=p.createStudioDraft({...p.previewBuildStudioToolExport(exportWithModulePair()),sdkVersion:'0.14.5'}).snapshot()
    const share={code,snapshot,pngAvailable:true,publishedAt:'2026-12-29T02:00:00Z',expiresAt:'2099-01-29T00:00:00Z'}
    const older={...share,code:'DEF456',publishedAt:'2026-12-28T01:00:00Z'}
    const summary=(item:typeof share)=>({code:item.code,pngAvailable:true,publishedAt:item.publishedAt,expiresAt:item.expiresAt,preset:'custom' as const,sections:item.snapshot.sections})
    const cfg={endpoint:'https://internal.example/v1',publicStorageEndpoint:'https://public.example/v1',projectId:'fixture-prod',functionId:'build-studio-prod-links' as const}
    const mediaUrl=(value:string)=>cfg.publicStorageEndpoint+'/storage/buckets/build-studio-prod-png/files/'+value+'/view?project='+cfg.projectId+'&token='+'a'.repeat(40)
    const completed=(body:unknown)=>({status:'completed',responseStatusCode:200,responseBody:JSON.stringify(body)})
    legacyExecution.mockReset().mockImplementation(async(_id,body,_async,path,method)=>{
      if(method==='GET')return completed({url:mediaUrl(path.split('/')[2]!)})
      const call=JSON.parse(body)
      if(call.discordUserId!==owner)throw Error('Wrong mocked owner.')
      if(call.action==='bot-list')return completed({shares:[summary(older),summary(share)],nextCursor:null})
      if(call.action==='bot-preview'||call.action==='bot-read')return completed({share:call.code===code?share:older})
      throw Error('Unexpected mocked action.')
    })
    const file=vi.fn(async()=>new Response(png,{headers:{'Content-Type':'image/png'}}))
    const backend=createBuildStudioFunction({sdkOnlyProd:cfg,token:'synthetic-bot-bearer'.repeat(3)},file)
    const h=await harness(false,{listPublished:backend.list,readPublished:backend.read,readPublishedWithCover:backend.readWithCover},{},false,'share')
    await vi.waitFor(()=>expect(h.edits.at(-1)?.files?.[0].attachment).toEqual(png))
    expect(h.menuOptions().find(o=>o.default)?.label).toContain(code)
    await h.click(h.componentId('pick'),{values:['1']})
    await vi.waitFor(()=>expect(h.edits.at(-1)?.embeds?.[0].toJSON().description).toContain(older.code))
    expect(h.menuOptions().find(o=>o.default)?.label).toContain(older.code)
    expect(file).toHaveBeenCalledTimes(2)
    expect(h.render).not.toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
    expect(h.finalize).not.toHaveBeenCalled()
  })
  it('shows the sole saved build promptly and waits for its verified cover if Share is clicked early',async()=>{
    const p=await import('@tmrxjd/platform/tools/build-studio')
    const snapshot=p.createStudioDraft({...p.previewBuildStudioToolExport(exportWithModulePair()),sdkVersion:'0.14.4'}).snapshot()
    const share={code,snapshot,pngAvailable:true,publishedAt:'2026-12-29T01:00:00.000Z',expiresAt:'2099-01-29T01:00:00.000Z'}
    const list=vi.fn(async()=>({shares:[{code,pngAvailable:true,publishedAt:share.publishedAt,expiresAt:share.expiresAt,preset:'farming' as const,sections:[]}],nextCursor:null}))
    let release!:()=>void
    const pending=new Promise<void>(resolve=>{release=resolve})
    const hydrate=vi.fn(async()=>{await pending;return{share,png}})
    const read=vi.fn(async()=>share)
    const h=await harness(false,{listPublished:list,readPublished:read,readPublishedWithCover:hydrate},{},false,'share')
    expect(h.componentId('pick')).toBeUndefined()
    expect(h.componentId('share')).toBeDefined()
    expect(hydrate).toHaveBeenCalledExactlyOnceWith(owner,code)
    expect(h.send).not.toHaveBeenCalled()
    const clicking=h.click(h.componentId('share'))
    await vi.waitFor(()=>expect(h.edits.some(edit=>edit.content==='Sharing in this channel.')).toBe(true))
    expect(h.send).not.toHaveBeenCalled()
    release();await clicking
    expect(h.send).toHaveBeenCalledOnce()
    expect(h.payload().files?.[0].attachment).toEqual(png)
    expect(read).toHaveBeenCalledExactlyOnceWith(owner,code)
    expect(h.render).not.toHaveBeenCalled()
  })
  it('opens the newest saved build immediately, switches under the preview, and ignores an obsolete slow cover',async()=>{
    const p=await import('@tmrxjd/platform/tools/build-studio')
    const snapshot=p.createStudioDraft({...p.previewBuildStudioToolExport(exportWithModulePair()),sdkVersion:'0.14.4'}).snapshot()
    const latest={code,snapshot,pngAvailable:true,publishedAt:'2026-12-29T02:00:00.000Z',expiresAt:'2099-01-29T01:00:00.000Z'}
    const older={...latest,code:'DEF456',publishedAt:'2026-12-28T01:00:00.000Z'}
    const summary=(share:typeof latest)=>({code:share.code,pngAvailable:true,publishedAt:share.publishedAt,expiresAt:share.expiresAt,preset:'farming' as const,sections:[]})
    const list=vi.fn(async()=>({shares:[summary(older),summary(latest)],nextCursor:null}))
    let release!:()=>void
    const pending=new Promise<void>(resolve=>{release=resolve})
    const hydrate=vi.fn(async(_owner:string,value:string)=>{if(value===code)await pending;return{share:value===code?latest:older,png}})
    const read=vi.fn(async(_owner:string,value:string)=>value===code?latest:older)
    const h=await harness(false,{listPublished:list,readPublished:read,readPublishedWithCover:hydrate},{},false,'share')
    expect(hydrate).toHaveBeenCalledExactlyOnceWith(owner,code)
    expect(h.menuOptions().find(o=>o.default)?.label).toContain(code)
    const choice=h.menuOptions().find(o=>o.label.includes(older.code))!
    await h.click(h.componentId('pick'),{values:[choice.value]})
    await vi.waitFor(()=>expect(h.edits.at(-1)?.files?.[0].attachment).toEqual(png))
    expect(h.menuOptions().find(o=>o.default)?.label).toContain(older.code)
    expect(hydrate).toHaveBeenCalledTimes(2)
    release();await new Promise(resolve=>setTimeout(resolve,0))
    expect(h.menuOptions().find(o=>o.default)?.label).toContain(older.code)
    await h.click(h.componentId('share'))
    expect(h.send).toHaveBeenCalledOnce()
    expect(h.payload().content).toContain(older.code)
    expect(read).toHaveBeenCalledExactlyOnceWith(owner,older.code)
  })
  it('edits a saved projected build into a distinct publication without changing the original or inventing presets',async(context)=>{
    const p=await import('@tmrxjd/platform/tools/build-studio')
    if(typeof(p as unknown as {createStudioDraftFromSnapshot?:unknown}).createStudioDraftFromSnapshot!=='function'){context.skip();return}
    const combined=Buffer.from(JSON.stringify({...JSON.parse(exportWithDamage(12).toString()),...JSON.parse(exportWithModulePair().toString())}))
    const original=p.createStudioDraft({...p.previewBuildStudioToolExport(combined),sdkVersion:'0.14.4'}).snapshot()
    const measured={...original,layout:{...original.layout,pins:original.layout.order.map((tileId,index)=>({tileId,x:0,y:index*114,width:1000,height:100}))}}
    const snapshot=p.freezeStudioDraftTitle(measured,'Original named build')
    const saved={code:'OLD123',snapshot,pngAvailable:true,publishedAt:'2026-12-29T01:00:00.000Z',expiresAt:'2099-01-29T01:00:00.000Z'}
    const before=JSON.stringify(saved)
    const list=vi.fn(async()=>({shares:[{code:saved.code,pngAvailable:true,publishedAt:saved.publishedAt,expiresAt:saved.expiresAt,preset:'custom' as const,sections:[]}],nextCursor:null}))
    const read=vi.fn(async()=>saved),hydrate=vi.fn(async()=>({share:saved,png}))
    const h=await harness(false,{listPublished:list,readPublished:read,readPublishedWithCover:hydrate},{},false,'share')
    await vi.waitFor(()=>expect(h.componentId('edit-saved')).toBeDefined())
    await h.click(h.componentId('edit-saved'))
    expect(read).toHaveBeenCalledExactlyOnceWith(owner,saved.code)
    expect(h.componentId('preset')).toBeUndefined()
    expect(h.componentId('sections')).toBeDefined()
    expect(h.snapshot().boards?.[0].name).toBe('Original named build')
    expect(h.snapshot().profile).toEqual(saved.snapshot.profile)
    await h.click(h.componentId('sections'),{values:['modules']})
    expect(h.snapshot().layout.order).toEqual(['modules'])
    expect(JSON.stringify(saved)).toBe(before)
    expect(h.discard).not.toHaveBeenCalledWith(saved.code)
    await h.click(h.componentId('share'))
    expect(h.finalize.mock.calls[0][0]).toBe(code)
    expect(h.payload().content).toContain(code)
    expect(h.payload().content).not.toContain(saved.code)
    expect(JSON.stringify(saved)).toBe(before)
  })
  it('opens multi-board saved facts explicitly as one board and requires replacement of inaccessible uploaded art',async(context)=>{
    const p=await import('@tmrxjd/platform/tools/build-studio')
    if(typeof(p as unknown as {createStudioDraftFromSnapshot?:unknown}).createStudioDraftFromSnapshot!=='function'){context.skip();return}
    const combined=Buffer.from(JSON.stringify({...JSON.parse(exportWithDamage(12).toString()),...JSON.parse(exportWithModulePair().toString())}))
    const original=p.createStudioDraft({...p.previewBuildStudioToolExport(combined),sdkVersion:'0.14.4'}).snapshot()
    const base={...original.layout,surface:'glass' as const,glassOpacity:.52,cardColor:'#182334'}
    const first={...base,order:['modules' as const],pins:[{tileId:'modules' as const,x:0,y:0,width:1000,height:100}],
      background:{image:{id:'a'.repeat(64),width:1,height:1},fit:'cover' as const,dim:.6,x:.5,y:.5}}
    const second={...base,order:['labs' as const],pins:[{tileId:'labs' as const,x:0,y:0,width:1000,height:100}]}
    const snapshot=p.buildStudioSnapshotSchema.parse({...original,schemaVersion:4,layout:first,boards:[{id:'main',name:'Original multi-board',layout:first},{id:'board-abcdef123456',name:'Research',layout:second}]})
    const saved={code:'OLD123',snapshot,pngAvailable:true,publishedAt:'2026-12-29T01:00:00.000Z',expiresAt:'2099-01-29T01:00:00.000Z'}
    const before=JSON.stringify(saved)
    const list=vi.fn(async()=>({shares:[{code:saved.code,pngAvailable:true,publishedAt:saved.publishedAt,expiresAt:saved.expiresAt,preset:'custom' as const,sections:[]}],nextCursor:null}))
    const read=vi.fn(async()=>saved),hydrate=vi.fn(async()=>({share:saved,png}))
    const prepare=vi.fn(async(source:BuildStudioSnapshot)=>({...source,layout:{...source.layout,pins:source.layout.order.map((tileId,index)=>({tileId,x:0,y:index*114,width:Math.min(1000,source.layout.canvasWidth??1360),height:100}))}}))
    const privatePreview=vi.fn(async(_source:BuildStudioSnapshot)=>[{boardId:'main',png}])
    const render=vi.fn(async()=>[{boardId:'main',png}])
    const h=await harness(false,{listPublished:list,readPublished:read,readPublishedWithCover:hydrate,
      createRenderSession:()=>({prepare,preview:privatePreview,render,warmup:async()=>[],close:async()=>{}})},{},false,'share')
    await vi.waitFor(()=>expect(h.componentId('edit-saved')).toBeDefined())
    expect(h.componentLabel('edit-saved')).toBe('Edit as one board')
    await h.click(h.componentId('edit-saved'))
    const firstPreview=privatePreview.mock.calls.at(-1)![0]
    expect(firstPreview.boards).toHaveLength(1)
    expect(firstPreview.profile).toEqual(saved.snapshot.profile)
    expect(firstPreview.layout.background).toBeUndefined()
    expect(h.snapshot()).toBeUndefined()
    expect(h.componentId('share')).toBeUndefined()
    expect(h.edits.at(-1)?.content).toContain('Choose a replacement')
    await h.click(h.componentId('background'),{values:['color:teal']})
    expect(privatePreview.mock.calls.at(-1)![0].layout.backgroundColor).toBe('#173331')
    expect(h.componentId('share')).toBeDefined()
    await h.click(h.componentId('share'))
    expect(render).toHaveBeenCalledOnce()
    expect(h.finalize.mock.calls[0][0]).toBe(code)
    expect(h.discard).not.toHaveBeenCalledWith(saved.code)
    expect(JSON.stringify(saved)).toBe(before)
  })
  it('keeps the previous preview and source when a selected background is unavailable',async()=>{
    const h=await harness(true,{gameBackground:async()=>{throw new Error('unavailable')}},{},false)
    await h.click(h.componentId('style-toggle'))
    await h.click(h.componentId('background'),{values:['arcade']})
    expect(h.edits.at(-1)?.content).toContain('Could not update the preview')
    expect(h.dependencies.readUpload).toHaveBeenCalledOnce()
    expect(h.render).toHaveBeenCalledTimes(2)
    expect(h.componentId('share')).toBeDefined()
  })
  it('keeps explicitly selected Cards visible after selecting a named flat-matrix farming export',async()=>{
    const raw=JSON.parse(await readFile(join(__dirname,'fixtures','build-studio-full-fictional.json'),'utf8'))
    raw.SlotPresetCardInt=raw.SlotPresetCardInt.flat()
    raw.SlotPresetCardAssignedBool=raw.SlotPresetCardAssignedBool.flat()
    const bytes=Buffer.from(JSON.stringify(raw))
    const h=await harness(true,{readUpload:async()=>bytes},{preset:'0'},false)
    expect(h.modalData().components.find(x=>x.component.custom_id==='preset')?.component.options).toContainEqual(expect.objectContaining({value:'0',label:'Farming example'}))
    await h.click(h.componentId('sections'),{values:['labs','modules']})
    expect(h.menuOptions('sections').find(o=>o.value==='cards')?.default).toBe(false)
    await h.click(h.componentId('sections'),{values:['labs','modules','cards']})
    expect(h.snapshot().layout.order.sort()).toEqual(['cards','labs','modules'])
    expect(h.snapshot().profile.cards?.facts?.filter(group=>group.asset?.kind==='card')).toHaveLength(20)
    expect(h.menuOptions('sections').filter(o=>o.default).map(o=>o.value).sort()).toEqual(['cards','labs','modules'])
    expect(h.send).not.toHaveBeenCalled()
    expect(h.finalize).not.toHaveBeenCalled()
  })
  it('offers all relevant controls in one preview, preserves live multiselection and fits five Discord rows',async()=>{
    const bytes=await readFile(join(__dirname,'fixtures','build-studio-full-fictional.json'))
    const {STUDIO_GAME_BACKGROUND_ASSETS}=await import('@tmrxjd/platform/tools/build-studio/build-studio-background-catalog')
    const asset=STUDIO_GAME_BACKGROUND_ASSETS.find(item=>item.id==='arcade')!
    const h=await harness(true,{readUpload:async()=>bytes,gameBackground:async()=>({id:asset.sha256,assetId:asset.id,width:asset.width,height:asset.height})},{},false)
    for(const id of ['sections','shape','card-color','style-toggle','edit','share'])expect(h.componentId(id)).toBeDefined()
    expect(h.edits.at(-1)?.components?.length).toBe(4)
    await h.click(h.componentId('sections'),{values:['modules','labs']})
    expect(h.snapshot().layout.order.sort()).toEqual(['labs','modules'])
    expect(h.menuOptions('sections').filter(o=>o.default).map(o=>o.value).sort()).toEqual(['labs','modules'])
    const before=h.render.mock.calls.length
    await h.click(h.componentId('sections'),{values:['modules','labs']})
    expect(h.render).toHaveBeenCalledTimes(before)
    await h.click(h.componentId('style-toggle'))
    const glassCount=h.render.mock.calls.length
    await h.click(h.componentId('background-next'))
    expect(h.componentId('background-prev')).toBeDefined()
    expect(h.render).toHaveBeenCalledTimes(glassCount)
    expect(h.edits.at(-1)?.components?.length).toBe(4)
    expect(h.showModal).toHaveBeenCalledOnce()
    expect(h.componentId('edit')).toBeDefined()
    expect(h.componentId('share')).toBeDefined()
  })
  it.skipIf(!fixtureRenderer || !fixtureOrigin || !fixtureAsset)('delivers actual canonical Vue PNG pixels through the exact handler after a newer export', async () => {
    const client = await loadCanonicalClient({ renderModule: fixtureRenderer!, renderOrigin: fixtureOrigin!, renderAssetPath: fixtureAsset! })
    const render = vi.fn(client.render)
    const prepare = vi.fn(client.prepare)
    const artwork=await client.gameBackground!('arcade')
    const h = await harness(false,{prepare,render,gameBackground:async()=>artwork})
    await h.click(h.componentId('style-toggle'))
    await h.click(h.componentId('background'),{values:['arcade']})
    const snapshot = render.mock.calls.at(-1)![0]
    expect(snapshot.boards?.[0].name).toBeTruthy()
    expect(snapshot.layout.surface).toBe('glass')
    expect(snapshot.layout.background?.image).toEqual(artwork)
    expect(render.mock.calls.at(-1)![2]).toEqual([])
    await expect(render.mock.results.at(-1)!.value).resolves.toEqual(expect.any(Array))
    const image = h.edits.at(-1)?.files?.[0].attachment
    expect(Buffer.isBuffer(image)).toBe(true)
    expect((image as Buffer).length).toBeGreaterThan(1000)
    expect((image as Buffer).subarray(0,8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]))
    const [websiteImage] = await client.render(snapshot, code,[])
    expect(image).toEqual(Buffer.from(websiteImage.png))
    h.replaceLatest()
    await h.click(h.componentId('share'))
    expect(h.send).toHaveBeenCalledOnce()
    expect(render).toHaveBeenCalledTimes(3)
    expect(h.payload().files?.[0].attachment).toEqual(image)
    expect(Buffer.from(h.finalize.mock.calls[0][1]!)).toEqual(image)
    expect(h.payload().embeds?.[0].toJSON().image?.url).toBe('attachment://build-1.png')
    expect(h.payload().content).toBe('https://fixture.example/builds?code=' + code)
    expect(h.payload().enforceNonce).toBe(true)
  },120000)

  it('sends the frozen preview once directly to the invoking channel, independently of a newer export', async () => {
    const h = await harness()
    expect(h.dependencies.latest).toHaveBeenCalledWith(owner)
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
    expect(h.payload().embeds?.[0].toJSON().author?.name).toBe('Fixture guild name shared a build')
    expect(h.payload().embeds?.[0].toJSON().thumbnail?.url).toContain('cdn.discordapp.com/avatars/')
    expect(h.payload().embeds?.[0].toJSON().footer?.text).toBe('Made with The Tower Run Tracker Build Studio\nUse /build to create a collage.')
    expect(h.payload().components?.[0].toJSON().components.map(x=>x.label)).toEqual(['Compare','Create Build','Go to Website'])
    expect(h.payload().nonce).toMatch(/^[0-9a-f]{25}$/)
    expect(h.payload().enforceNonce).toBe(true)
    expect(JSON.stringify(await h.finalize.mock.results[0].value)).not.toContain('private-canary')
  })

  it('invalidates stale controls and denies changed permissions after reserving', async () => {
    const h = await harness()
    const previous = h.componentId('share')
    await h.click(h.componentId('shape'),{values:['landscape']})
    expect(h.discard).not.toHaveBeenCalled()
    expect(h.render).toHaveBeenCalledOnce()
    expect(h.componentId('share')).toBe(previous)
    await h.click(h.componentId('shape'),{values:['square']})
    expect(h.componentId('share')).not.toBe(previous)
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


describe('native publication attachment contract',()=>{
 it.each([20*1024*1024,1_500_000])('uploads only cover to Appwrite and delivers bounded native at %i',async limit=>{
  const native=Buffer.alloc(2_147_242);png.copy(native)
  const render=vi.fn(async()=>[{boardId:'main',png,nativePng:native}])
  const h=await harness(false,{render},{attachmentLimit:String(limit)})
  expect(render).toHaveBeenCalledWith(expect.anything(),code,expect.any(Array),{includeNativePng:true})
  const calls=render.mock.calls.length
  await h.click(h.componentId('share'))
  expect(render).toHaveBeenCalledTimes(calls)
  expect(h.finalize.mock.calls[0]?.[0]).toBe(code)
  expect(Buffer.from(h.finalize.mock.calls[0]![1]!).equals(png)).toBe(true)
  expect(h.send).toHaveBeenCalledOnce()
  expect(Buffer.from(h.payload().files![0].attachment as Uint8Array).equals(limit>native.length?native:png)).toBe(true)
 })
})
