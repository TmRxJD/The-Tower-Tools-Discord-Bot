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
  applicationId: string
  siteBaseUrl: string
  functionPreviewUrl?: string
  reserve: StudioDelivery['reserve']
  now?: () => number
  ready?: () => boolean
}) {
  const now = input.now ?? Date.now
  if (!input.allowedGuildId && !input.allowedGuildIds?.length) throw new Error('Missing Build Studio guild allowlist.')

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
    if (!request.guildId || !isBuildGuildAllowed(request.guildId, input.allowedGuildId, input.allowedGuildIds)) return { status: 'error', error: 'permissions' }
    if (request.action === 'channels') {
      const choices = await buildChannels(input.client, job.discordUserId, request.guildId)
      return { status: 'choices', choices: choices.slice(0, 1000) }
    }
    if (!request.channelId) return { status: 'error', error: 'permissions' }
    const destination = request.guildId + '/' + request.channelId
    const delivery = createBuildDiscordDelivery({
      client: input.client, ownerId: job.discordUserId, siteBaseUrl: input.siteBaseUrl, functionPreviewUrl: input.functionPreviewUrl,
      allowedGuildId: input.allowedGuildId, allowedGuildIds: input.allowedGuildIds, reserve: input.reserve,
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

export function startBuildStudioJobPoller(input: {
  backend: BuildStudioFunction
  applicationId: string
  handle: ReturnType<typeof createBuildStudioJobHandler>
  ready: () => boolean
  onError: () => void
  intervalMs?: number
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
        const result = await input.handle(job).catch((): StudioDiscordResult => ({ status: 'error', error: 'unavailable' }))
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
