import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Events, type Client } from 'discord.js'
import type { BuildCommandRuntime, BuildRenderSession } from '../commands/build'
import { createBuildShareReservation } from './build-studio-adapter'
import { createBuildStudioFunction } from './build-studio-function'
import { createBuildStudioJobHandler, startBuildStudioJobPoller } from './build-studio-jobs'
import { createAppwriteLatestBuildExportLoader } from './build-studio-latest-export'
import type { readBuildStudioRuntimeConfig } from './build-studio-runtime-config'

type Config = NonNullable<ReturnType<typeof readBuildStudioRuntimeConfig>>
type CanonicalClient = Pick<BuildCommandRuntime, 'prepare' | 'render' | 'gameBackground'> & {createSession?():BuildRenderSession;warmup?:BuildRenderSession['warmup'];close?:BuildRenderSession['close']}

// This project emits CommonJS; a plain TypeScript import() is rewritten to
// require(). Keep Node's native ESM import for these two trusted resolved files.
const nativeImport = new Function('specifier','return import(specifier)') as (specifier:string)=>Promise<unknown>

export async function loadCanonicalClient(config: Pick<Config, 'renderModule' | 'renderOrigin' | 'renderAssetPath'>): Promise<CanonicalClient> {
  const require = createRequire(__filename)
  const managed = config.renderModule.endsWith('.json')
    ? (await nativeImport(pathToFileURL(require.resolve('@tmrxjd/platform/build-studio/renderer-integrity')).href) as {
      verifyManagedRenderer(root: string, receipt: string): { directory: string; module: string }
    }).verifyManagedRenderer(process.cwd(), config.renderModule)
    : undefined
  const artifact: unknown = await nativeImport(pathToFileURL(managed?.module ?? config.renderModule).href)
  if (!artifact || typeof artifact !== 'object' || !('createStudioRenderer' in artifact)
    || typeof artifact.createStudioRenderer !== 'function') throw new Error('Invalid canonical Build Studio renderer artifact.')
  const client: unknown = artifact.createStudioRenderer({ origin: config.renderOrigin, modulePath: config.renderAssetPath, ...(managed ? { directory: managed.directory } : {}) })
  if (!client || typeof client !== 'object' || !('prepare' in client) || typeof client.prepare !== 'function'
    || !('render' in client) || typeof client.render !== 'function') throw new Error('Invalid canonical Build Studio renderer client.')
  return client as CanonicalClient
}

export async function installBuildStudioRuntime(input: {
  client: Client
  config: Config
  onReady: (runtime: BuildCommandRuntime) => void
  onError: () => void
  pollJobs?: boolean
  loadRenderer?: (config: Config) => CanonicalClient | Promise<CanonicalClient>
}) {
  const { config, client } = input
  const guildIds = config.guildIds ?? [config.guildId]
  const installed = (id: string | null | undefined) => !!id && client.guilds.cache.get(id)?.available === true
  // Production follows live installation membership, including newly joined guilds.
  // Dev remains restricted to the single explicitly configured guild.
  const scope = config.allInstalledGuilds
    ? { allowGuild: installed }
    : { allowedGuildIds: guildIds, ...(guildIds.length === 1 ? { allowedGuildId: config.guildId } : {}) }
  const renderer=await (input.loadRenderer??loadCanonicalClient)(config)
  const {prepare,render,gameBackground}=renderer
  const warmup=renderer.warmup?.().then(()=>true,()=>false)
  const sessions=new Set<BuildRenderSession>()
  const createRenderSession=renderer.createSession?()=>{
    const session=renderer.createSession!()
    const tracked:BuildRenderSession={...session,close:async()=>{sessions.delete(tracked);await session.close()}}
    sessions.add(tracked);return tracked
  }:undefined
  const backend = createBuildStudioFunction(config)
  const reserve = createBuildShareReservation(config.deliveryDirectory)
  const latest = config.latestExport ? createAppwriteLatestBuildExportLoader(config.latestExport) : undefined
  let stopped = false
  const ready = () => !stopped && client.isReady() && client.application?.id === config.applicationId
    && (config.allInstalledGuilds ? [...client.guilds.cache.values()].some(guild => guild.available) : guildIds.some(installed))
  let stopPolling: (() => void) | undefined
  const activate = () => {
    if (!ready()) { input.onError(); return }
    input.onReady({
      ...scope, sdkVersion: config.sdkVersion, siteBaseUrl: config.siteBaseUrl, functionPreviewUrl: config.functionUrl,
      latest, listPublished: backend.list, readPublished: backend.read, publishedCover: backend.cover, readPublishedWithCover:backend.readWithCover, readPublic:backend.readPublic, backendForOwner: backend.backendForOwner, reserveDelivery: reserve, prepare, render,gameBackground,createRenderSession,
      ...(config.allInstalledGuilds ? { allowDeliveryDestination: (destination: string) => installed(destination.split('/')[0]) } : {}),
    })
    if(input.pollJobs===false)return
    const handle = createBuildStudioJobHandler({
      client, backend, ...scope, allInstalledGuilds: config.allInstalledGuilds, applicationId: config.applicationId,
      ...(config.allInstalledGuilds ? { allowDestination: (destination: string) => installed(destination.split('/')[0]) } : {}),
      siteBaseUrl: config.siteBaseUrl, functionPreviewUrl: config.functionUrl, reserve, ready,
    })
    stopPolling = startBuildStudioJobPoller({ backend, applicationId: config.applicationId, handle, ready, onError: input.onError })
  }
  const start=()=>{if(warmup){void warmup.then(ok=>{if(stopped)return;if(ok)activate();else input.onError()})}else activate()}
  client.once(Events.ClientReady, start)
  return () => {
    stopped = true
    client.off(Events.ClientReady, start)
    stopPolling?.()
    void Promise.allSettled([...sessions].map(session=>session.close())).then(()=>renderer.close?.()).catch(input.onError)
  }
}
