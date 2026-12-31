import type { Client } from 'discord.js'
import {
  studioDiscordJobsResponseSchema, studioDiscordResultSchema, createStudioPublicationSession, studioPublicationCoverBoardId,
  type StudioDiscordJob, type StudioDiscordResult, type StudioDelivery,
} from '@tmrxjd/platform/tools/build-studio'
import { buildChannels, buildServers } from '../commands/build-destinations'
import { createBuildDiscordDelivery, isBuildGuildAllowed } from './build-studio-adapter'
import type { BuildStudioFunction } from './build-studio-function'

export function createBuildStudioJobHandler(input: {
  client: Client
  backend: BuildStudioFunction
  allowedGuildId?: string
  allowedGuildIds?: readonly string[]
  allInstalledGuilds?: boolean
  allowGuild?: (guildId: string | null | undefined) => boolean
  applicationId: string
  siteBaseUrl: string
  functionPreviewUrl?: string
  reserve: StudioDelivery['reserve']
  now?: () => number
  ready?: () => boolean
  allowDestination?: (destination:string)=>boolean
}) {
  const now = input.now ?? Date.now
  if ((!input.allowedGuildId && !input.allowedGuildIds?.length) && !(input.allInstalledGuilds && input.allowGuild)) throw new Error('Missing Build Studio guild scope.')

  return async (job: StudioDiscordJob): Promise<StudioDiscordResult> => {
    const expires = Date.parse(job.expiresAt)
    const request = job.request
    if (job.applicationId !== input.applicationId) return { status: 'error', error: 'unavailable' }
    if (expires <= now()) return { status: 'error', error: 'expired' }
    async function read() {
      if (expires <= now() || input.ready?.() === false) throw new Error('Sharing request unavailable.')
      if (await input.backend.owner(job.discordUserId) !== job.ownerId) throw new Error('Build unavailable.')
      const share = await input.backend.read(job.discordUserId, request.code)
      if (expires <= now() || input.ready?.() === false) throw new Error('Build unavailable.')
      return share
    }

    const share = await read()
    if (request.action === 'guilds') {
      const choices = await buildServers(input.client, job.discordUserId, input.allowedGuildId, input.allowedGuildIds)
      return { status: 'choices', choices: choices.slice(0, 1000) }
    }
    if (!request.guildId || !isBuildGuildAllowed(request.guildId, input.allowedGuildId, input.allowedGuildIds) || input.allowGuild?.(request.guildId) === false) return { status: 'error', error: 'permissions' }
    if (request.action === 'channels') {
      const choices = await buildChannels(input.client, job.discordUserId, request.guildId)
      return { status: 'choices', choices: choices.slice(0, 1000) }
    }
    if (!request.channelId) return { status: 'error', error: 'permissions' }
    const destination = request.guildId + '/' + request.channelId
    const delivery = createBuildDiscordDelivery({
      client: input.client, ownerId: job.discordUserId, siteBaseUrl: input.siteBaseUrl, functionPreviewUrl: input.functionPreviewUrl,
      allowedGuildId: input.allowedGuildId, allowedGuildIds: input.allowedGuildIds, reserve: input.reserve, allowDestination: input.allowDestination,
    })
    if (!await delivery.authorize(job.discordUserId, destination)) return { status: 'error', error: 'permissions' }
    // Reuse the confirmed-publication state machine. This publication already exists,
    // so finalization rechecks its ownership and liveness and never writes it again.
    const session = createStudioPublicationSession({
      ownerId: job.discordUserId, sessionId: job.id, expiresAt: expires, now,
      backend: { reserve: async () => ({ code: share.code }), prepareArtwork: async () => { await read() }, finalize: read, discard: async () => {} },
      render: async snapshot => share.pngAvailable ? [{
        boardId: studioPublicationCoverBoardId(snapshot),
        png: await input.backend.cover(share.code, job.discordUserId),
      }] : [],
    })
    const preview = await session.preview(job.discordUserId, share.snapshot)
    const status = await session.confirm(job.discordUserId, preview.previewId, destination, delivery)
    return { status }
  }
}

/**
 * Guest acceptance only: one linked tester, one application/destination,
 * one send reservation, one absolute deadline. Never acknowledge unrelated jobs.
 */
export function createStudioDevQueueGate(input:{
  ownerId:string;actorId:string;applicationId:string;guildId:string;channelId:string
  startedAt:number;deadline:number;ready:()=>boolean;reserve:StudioDelivery['reserve'];now?:()=>number
}){
  const now=input.now??Date.now,destination=input.guildId+'/'+input.channelId
  let attempted=false
  const ready=()=>now()<input.deadline&&input.ready()
  const accept=(job:StudioDiscordJob)=>ready()&&job.ownerId===input.ownerId&&job.discordUserId===input.actorId
    &&job.applicationId===input.applicationId&&Date.parse(job.createdAt)>=input.startedAt&&Date.parse(job.createdAt)<input.deadline
  const allowDestination=(value:string)=>ready()&&value===destination
  const reserve:StudioDelivery['reserve']=async(key,value)=>{
    if(attempted||!allowDestination(value))return false
    attempted=true
    return input.reserve(key,value)
  }
  function wrap(handle:ReturnType<typeof createBuildStudioJobHandler>){
    return async(job:StudioDiscordJob):Promise<StudioDiscordResult>=>{
      if(!accept(job))return {status:'error',error:'unavailable'}
      if(Date.parse(job.expiresAt)<=now())return {status:'error',error:'expired'}
      const request=job.request
      if(request.action!=='guilds'&&request.guildId!==input.guildId)return {status:'error',error:'permissions'}
      if(request.action==='send'&&(request.channelId!==input.channelId||attempted))return {status:'error',error:'permissions'}
      const result=await handle({...job,expiresAt:new Date(Math.min(Date.parse(job.expiresAt),input.deadline)).toISOString()})
      if(result.status==='choices'){
        const id=request.action==='guilds'?input.guildId:input.channelId
        return {status:'choices',choices:result.choices.filter(choice=>choice.id===id)}
      }
      return result
    }
  }
  return{ready,accept,allowDestination,reserve,wrap}
}

export function startBuildStudioJobPoller(input: {
  backend: BuildStudioFunction
  applicationId: string
  handle: ReturnType<typeof createBuildStudioJobHandler>
  ready: () => boolean
  onError: () => void
  intervalMs?: number
  accept?: (job:StudioDiscordJob)=>boolean
}) {
  let stopped = false
  let timer: NodeJS.Timeout | undefined
  let failures = 0
  const interval = input.intervalMs ?? 2_000
  async function poll() {
    try {
      if (!input.ready()) return
      const jobs = studioDiscordJobsResponseSchema.parse(await input.backend.command({ action: 'bot-jobs', applicationId: input.applicationId })).jobs
      for (const job of jobs) {
        if (stopped || !input.ready()) break
        if(input.accept&&!input.accept(job))continue
        const result = await input.handle(job).catch((): StudioDiscordResult => ({ status: 'error', error: 'unavailable' }))
        if(input.accept&&(stopped||!input.ready()||!input.accept(job)))break
        await input.backend.command({ action: 'bot-job-result', id: job.id, result: studioDiscordResultSchema.parse(result) })
      }
      failures = 0
    } catch {
      if (!stopped && failures === 0) input.onError()
      failures = Math.min(failures + 1, 4)
    } finally {
      if (!stopped) timer = setTimeout(() => void poll(), interval * 2 ** failures).unref()
    }
  }

  void poll()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
