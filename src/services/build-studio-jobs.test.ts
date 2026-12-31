import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { ChannelType, Events, PermissionFlagsBits, PermissionsBitField, type Client } from 'discord.js'
import { getLabResearchCatalog } from 'thetowersdk/data'
import { buildStudioCommandSchema, createStudioDraft, previewBuildStudioToolExport, type StudioDiscordJob } from '@tmrxjd/platform/tools/build-studio'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBuildStudioFunction } from './build-studio-function'
import { createBuildStudioJobHandler, createStudioDevQueueGate, startBuildStudioJobPoller } from './build-studio-jobs'
import { installBuildStudioRuntime } from './build-studio-runtime'

const owner = 'fixture-owner', discordUserId = '100000000000000001', applicationId = '100000000000000002'
const guildId = '100000000000000003', channelId = '100000000000000004', threadId = '100000000000000005', code = 'ABC123'
const end = () => new Date(Date.now() + 120_000).toISOString()
const config = {
  functionUrl: 'https://functions.example.test/studio', token: 'fixture-token', siteBaseUrl: 'https://tracker.example.test',
  guildId, guildIds:[guildId], applicationId, allInstalledGuilds:false, deliveryDirectory: 'unused', sdkVersion: '0.14.2-dev.1', renderOrigin: 'http://localhost:9000',
  renderAssetPath: '/assets/studio.js', renderModule: 'unused', latestExport: undefined,
}
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUm8AAAAASUVORK5CYII=', 'base64')

function harness(allowedGuildIds?: string[], functionPreviewUrl?: string) {
  const damage = getLabResearchCatalog().find(stat => stat.displayName === 'Damage')!
  const research = Array<number>(damage.index + 1).fill(0)
  research[damage.index] = 12
  const source = previewBuildStudioToolExport(Buffer.from(JSON.stringify({ VersionNumber: 1330, ResearchLevel: research })))
  const snapshot = createStudioDraft({ ...source, sdkVersion: config.sdkVersion }).snapshot()
  snapshot.layout.background = { image: { id: 'a'.repeat(64), width: 1, height: 1 }, fit: 'cover', dim: 0.5, x: 0.5, y: 0.5 }
  const share = { code, snapshot, pngAvailable: true, publishedAt: new Date().toISOString(), expiresAt: end() }
  const job: StudioDiscordJob = {
    id: randomUUID(), ownerId: owner, discordUserId, applicationId, createdAt: new Date().toISOString(), expiresAt: end(),
    request: { action: 'send', guildId, channelId, code },
  }
  let active = true, linked = owner, allowed = true, privateAccess = true
  const transport = vi.fn(async (_url: string | URL | Request, options?: RequestInit) => {
    if (!options?.body) return new Response(png, { headers: { 'Content-Type': 'image/png' } })
    const command = buildStudioCommandSchema.parse(JSON.parse(String(options.body)))
    expect(options.headers).toMatchObject({ Authorization: 'Bearer fixture-token' })
    if (command.action === 'bot-owner') return Response.json({ ownerId: linked })
    if (command.action === 'bot-read') {
      expect(command).toEqual({ action: 'bot-read', code, discordUserId })
      return active ? Response.json({ share }) : new Response(null, { status: 404 })
    }
    if (command.action === 'bot-jobs') {
      expect(command).toEqual({ action: 'bot-jobs', applicationId })
      return Response.json({ jobs: [job] })
    }
    return Response.json({})
  })
  const backend = createBuildStudioFunction(config, transport)
  const guild = {
    id: guildId, name: 'Dev', available: true,
    members: { fetch: vi.fn(async ({ user }: { user: string }) => ({ id: user, displayName:'Queue Discord actor',displayAvatarURL:()=> 'https://cdn.discordapp.com/avatars/100000000000000001/queue.png',isCommunicationDisabled: () => false })) },
    channels: { fetch: vi.fn(), fetchActiveThreads: vi.fn() },
  }
  const permissions = new PermissionsBitField([
    PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
    PermissionFlagsBits.AttachFiles, PermissionFlagsBits.SendMessagesInThreads,
  ])
  const send = vi.fn(async (_payload: unknown) => {})
  const channel = {
    guildId, guild, id: channelId, type: ChannelType.GuildText, name: 'eligible',
    isDMBased: () => false, isSendable: () => true, isThread: () => false,
    permissionsFor: () => allowed ? permissions : new PermissionsBitField(), send,
  }
  const thread = {
    ...channel, id: threadId, type: ChannelType.PrivateThread, name: 'private', parentId: channelId,
    isThread: () => true, members: { fetch: vi.fn(async ({ member }: { member: string }) => privateAccess ? { id: member } : null) },
  }
  guild.channels.fetch.mockResolvedValue(new Map([[channelId, channel]]))
  guild.channels.fetchActiveThreads.mockResolvedValue({ threads: new Map([[threadId, thread]]) })
  const client = {
    user: { id: applicationId }, channels: { fetch: vi.fn(async (id: string) => id === threadId ? thread : channel) },
    guilds: { cache: new Map([[guildId, guild]]) },
  } as unknown as Client
  const claimed = new Set<string>()
  const reserve = vi.fn(async (key: string) => {
    if (claimed.has(key)) return false
    claimed.add(key)
    return true
  })
  const handle = createBuildStudioJobHandler({ ...config, allowedGuildId: allowedGuildIds ? undefined : guildId, allowedGuildIds, functionPreviewUrl, client, backend, reserve })
  return { handle, backend, client, job, transport, send, reserve, revoke: () => { active = false },
    relink: () => { linked = 'other-owner' }, revokePermission: () => { allowed = false }, revokePrivateAccess: () => { privateAccess = false } }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('outbound Build Studio delivery', () => {
  it('sends an already published artwork cover exactly once without preparing media again', async () => {
    const h = harness()
    expect(await h.handle(h.job)).toEqual({ status: 'sent' })
    expect(await h.handle({ ...h.job, id: randomUUID() })).toEqual({ status: 'duplicate' })
    expect(h.send).toHaveBeenCalledTimes(1)
    expect(h.send.mock.calls[0][0]).toMatchObject({
      enforceNonce: true, content: 'https://tracker.example.test/builds?code=ABC123',
      files: [{ attachment: png, name: 'build-1.png' }],
    })
  })

  it('shares the public Function preview URL for browser-equivalent unfurls', async () => {
    const h = harness([guildId], 'https://functions.example.test/studio/')
    expect(await h.handle(h.job)).toEqual({status:'sent'})
    expect(h.send.mock.calls[0][0]).toMatchObject({content:'https://functions.example.test/studio/preview/ABC123'})
  })

  it('rechecks permission and owner after a durable reservation, and rejects stale or mismatched jobs', async () => {
    const h = harness()
    expect(await h.handle({ ...h.job, expiresAt: new Date(0).toISOString() })).toEqual({ status: 'error', error: 'expired' })
    expect(await h.handle({ ...h.job, applicationId: discordUserId })).toEqual({ status: 'error', error: 'unavailable' })
    h.reserve.mockImplementationOnce(async () => { h.revokePermission(); return true })
    await expect(h.handle(h.job)).rejects.toThrow('permissions changed')
    expect(h.send).not.toHaveBeenCalled()

    for (const change of ['revoke', 'relink'] as const) {
      const other = harness()
      other.reserve.mockImplementationOnce(async () => { other[change](); return true })
      await expect(other.handle(other.job)).rejects.toThrow()
      expect(other.send).not.toHaveBeenCalled()
    }
  })

  it('lists only the isolated guild and threads both participants may use, then rechecks a selected thread', async () => {
    const h = harness()
    expect(await h.handle({ ...h.job, request: { action: 'guilds', code } })).toEqual({
      status: 'choices', choices: [{ id: guildId, title: 'Dev' }],
    })
    const list = { ...h.job, request: { action: 'channels' as const, code, guildId } }
    expect(await h.handle(list)).toEqual({
      status: 'choices', choices: [{ id: channelId, title: '#eligible' }, { id: threadId, title: '#private' }],
    })
    h.revokePrivateAccess()
    expect(await h.handle(list)).toEqual({ status: 'choices', choices: [{ id: channelId, title: '#eligible' }] })
    expect(await h.handle({ ...h.job, request: { action: 'send', code, guildId, channelId: threadId } })).toEqual({
      status: 'error', error: 'permissions',
    })
    expect(h.send).not.toHaveBeenCalled()
  })

  it('enforces the same finite production guild allowlist on picker, channels and send', async () => {
    const allowedOther = '100000000000000007', blocked = '100000000000000008'
    const h = harness([guildId, allowedOther])
    const source = h.client.guilds.cache.get(guildId)!
    h.client.guilds.cache.set(allowedOther, { ...source, id: allowedOther, name: 'Other' } as unknown as typeof source)
    h.client.guilds.cache.set(blocked, { ...source, id: blocked, name: 'Blocked' } as unknown as typeof source)
    expect(await h.handle({ ...h.job, request: { action: 'guilds', code } })).toEqual({
      status: 'choices', choices: [{ id: guildId, title: 'Dev' }, { id: allowedOther, title: 'Other' }],
    })
    expect(await h.handle({ ...h.job, request: { action: 'channels', code, guildId: blocked } })).toEqual({status:'error',error:'permissions'})
    expect(await h.handle({ ...h.job, request: { action: 'send', code, guildId: blocked, channelId } })).toEqual({status:'error',error:'permissions'})
    expect(h.send).not.toHaveBeenCalled()
    expect(await h.handle(h.job)).toEqual({status:'sent'})
  })

  it('isolates all three website acceptance jobs to one actual owner, actor, app, channel and deadline',async()=>{
    const h=harness(),clock=Date.now()
    let now=clock
    const gate=createStudioDevQueueGate({ownerId:owner,actorId:discordUserId,applicationId,guildId,channelId,startedAt:clock-1000,
      deadline:clock+60_000,now:()=>now,ready:()=>true,reserve:h.reserve})
    const canonical=createBuildStudioJobHandler({...config,allowedGuildId:guildId,client:h.client,backend:h.backend,
      reserve:gate.reserve,ready:gate.ready,allowDestination:gate.allowDestination,now:()=>now})
    const handle=gate.wrap(canonical)
    for(const job of [{...h.job,ownerId:'other-owner'},{...h.job,discordUserId:applicationId},{...h.job,applicationId:discordUserId},{...h.job,createdAt:new Date(clock-2000).toISOString()}]){
      expect(gate.accept(job)).toBe(false)
      expect(await handle(job)).toEqual({status:'error',error:'unavailable'})
    }
    expect(h.transport).not.toHaveBeenCalled()
    expect(await handle({...h.job,request:{action:'guilds',code}})).toEqual({status:'choices',choices:[{id:guildId,title:'Dev'}]})
    expect(await handle({...h.job,request:{action:'channels',guildId,code}})).toEqual({status:'choices',choices:[{id:channelId,title:'#eligible'}]})
    expect(await handle({...h.job,request:{action:'send',code,guildId,channelId:threadId}})).toEqual({status:'error',error:'permissions'})
    expect(await handle(h.job)).toEqual({status:'sent'})
    expect(await handle({...h.job,id:randomUUID()})).toEqual({status:'error',error:'permissions'})
    expect(h.send).toHaveBeenCalledOnce()
    expect(h.reserve).toHaveBeenCalledOnce()
    const payload=h.send.mock.calls[0][0] as {embeds:{toJSON:()=>{author:{name:string},thumbnail:{url:string}}}[]}
    expect(payload.embeds[0].toJSON().author.name).toBe('Queue Discord actor shared a build')
    expect(payload.embeds[0].toJSON().thumbnail.url).toBe('https://cdn.discordapp.com/avatars/100000000000000001/queue.png')
    expect((h.send.mock.calls[0][0] as {components:{toJSON:()=>{components:{label:string}[]}}[]}).components[0].toJSON().components.map(x=>x.label)).toEqual(['Compare','Create Build','Go to Website'])
    now=clock+60_000
    expect(gate.ready()).toBe(false)
    expect(gate.allowDestination(guildId+'/'+channelId)).toBe(false)
    expect(await handle(h.job)).toEqual({status:'error',error:'unavailable'})
    expect(h.send).toHaveBeenCalledOnce()
  })
  it('does not acknowledge or read unrelated queued jobs in isolated acceptance mode',async()=>{
    vi.useFakeTimers()
    const h=harness()
    const handle=vi.fn(async()=>({status:'sent'} as const))
    const stop=startBuildStudioJobPoller({backend:h.backend,applicationId,handle,ready:()=>true,accept:()=>false,onError:vi.fn(),intervalMs:100})
    await vi.advanceTimersByTimeAsync(0)
    stop()
    expect(handle).not.toHaveBeenCalled()
    expect(h.transport).toHaveBeenCalledTimes(1)
    expect(h.transport.mock.calls[0][1]?.body).toBe(JSON.stringify({action:'bot-jobs',applicationId}))
  })

  it('polls serially only while ready and stops scheduling on shutdown', async () => {
    vi.useFakeTimers()
    const h = harness()
    let ready = false
    let complete: () => void = () => { throw new Error('Job not running') }
    const handle = vi.fn(async () => {
      await new Promise<void>(resolve => { complete = resolve })
      return { status: 'sent' } as const
    })
    const stop = startBuildStudioJobPoller({ backend: h.backend, applicationId, handle, ready: () => ready, onError: vi.fn(), intervalMs: 100 })
    expect(h.transport).not.toHaveBeenCalled()
    ready = true
    await vi.advanceTimersByTimeAsync(100)
    expect(handle).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(500)
    expect(h.transport).toHaveBeenCalledTimes(1)
    complete()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.transport.mock.calls[1][1]?.body).toBe(JSON.stringify({ action: 'bot-job-result', id: h.job.id, result: { status: 'sent' } }))
    stop()
    await vi.advanceTimersByTimeAsync(500)
    expect(h.transport).toHaveBeenCalledTimes(2)
  })

  it('awaits global warmup before enabling Build Studio and closes the retained renderer at shutdown',async()=>{
    const h=harness(),onReady=vi.fn(),onError=vi.fn()
    let release!:()=>void
    const pending=new Promise<void>(resolve=>{release=resolve})
    const warmup=vi.fn(async()=>{await pending;return []}),close=vi.fn(async()=>{})
    const emitter=Object.assign(new EventEmitter(),h.client,{isReady:()=>true,application:{id:applicationId}})
    const stop=await installBuildStudioRuntime({client:emitter as unknown as Client,config,onReady,onError,pollJobs:false,
      loadRenderer:()=>({prepare:async snapshot=>snapshot,render:async()=>[],warmup,close})})
    expect(warmup).toHaveBeenCalledOnce()
    emitter.emit(Events.ClientReady)
    expect(onReady).not.toHaveBeenCalled()
    release();await vi.waitFor(()=>expect(onReady).toHaveBeenCalledOnce())
    stop();await vi.waitFor(()=>expect(close).toHaveBeenCalledOnce())
    expect(onError).not.toHaveBeenCalled()
  })
  it('production enables an ordinary newly installed guild dynamically, and denies missing/unavailable guilds and DMs', async()=>{
    const h=harness(),onReady=vi.fn(),onError=vi.fn()
    const emitter=Object.assign(new EventEmitter(),h.client,{isReady:()=>true,application:{id:applicationId}})
    const stop=await installBuildStudioRuntime({client:emitter as unknown as Client,config:{...config,allInstalledGuilds:true},onReady,onError,pollJobs:false,
      loadRenderer:()=>({prepare:async snapshot=>snapshot,render:async()=>[]})})
    emitter.emit(Events.ClientReady)
    const runtime=onReady.mock.calls[0][0]
    const ordinary='100000000000000099'
    expect(runtime.allowedGuildIds).toBeUndefined()
    expect(runtime.allowGuild(null)).toBe(false)
    expect(runtime.allowGuild(ordinary)).toBe(false)
    const source=h.client.guilds.cache.get(guildId)!
    h.client.guilds.cache.set(ordinary,{...source,id:ordinary,available:true} as unknown as typeof source)
    expect(runtime.allowGuild(ordinary)).toBe(true)
    expect(runtime.allowDeliveryDestination(ordinary+'/'+channelId)).toBe(true)
    h.client.guilds.cache.delete(ordinary)
    expect(runtime.allowDeliveryDestination(ordinary+'/'+channelId)).toBe(false)
    expect(onError).not.toHaveBeenCalled()
    stop()
  })
  it('global website picker shows installed ordinary guilds only and rejects a departed guild',async()=>{
    const h=harness(),ordinary='100000000000000099'
    const installed=(id:string|null|undefined)=>!!id&&h.client.guilds.cache.get(id)?.available===true
    const handle=createBuildStudioJobHandler({...config,allInstalledGuilds:true,allowGuild:installed,
      allowDestination:destination=>installed(destination.split('/')[0]),client:h.client,backend:h.backend,reserve:h.reserve})
    const source=h.client.guilds.cache.get(guildId)!
    h.client.guilds.cache.set(ordinary,{...source,id:ordinary,name:'Ordinary',available:true} as unknown as typeof source)
    expect(await handle({...h.job,request:{action:'guilds',code}})).toEqual({status:'choices',choices:[{id:guildId,title:'Dev'},{id:ordinary,title:'Ordinary'}]})
    h.client.guilds.cache.delete(ordinary)
    expect(await handle({...h.job,request:{action:'channels',code,guildId:ordinary}})).toEqual({status:'error',error:'permissions'})
    expect(h.send).not.toHaveBeenCalled()
  })
  it('installs the canonical runtime only after the isolated Discord application becomes ready', async () => {
    const h = harness()
    vi.stubGlobal('fetch', h.transport)
    const onReady = vi.fn(), onError = vi.fn()
    const emitter = Object.assign(new EventEmitter(), h.client, { isReady: () => true, application: { id: applicationId } })
    const stop = await installBuildStudioRuntime({
      client: emitter as unknown as Client, config, onReady, onError,
      loadRenderer: () => ({ prepare: async snapshot => snapshot, render: async () => [] }),
    })
    expect(onReady).not.toHaveBeenCalled()
    // Stop during the first poll: no fixture job should send or reach a live transport.
    emitter.emit(Events.ClientReady)
    stop()
    expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ allowedGuildId: guildId }))
    expect(h.send).not.toHaveBeenCalled()
  })
})
