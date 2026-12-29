import { createRequire } from 'node:module'
import { Events, type Client } from 'discord.js'
import type { BuildCommandRuntime } from '../commands/build'
import { createBuildShareReservation } from './build-studio-adapter'
import { createBuildStudioFunction } from './build-studio-function'
import { createBuildStudioJobHandler, startBuildStudioJobPoller } from './build-studio-jobs'
import { createAppwriteLatestBuildExportLoader } from './build-studio-latest-export'
import type { readBuildStudioRuntimeConfig } from './build-studio-runtime-config'

type Config = NonNullable<ReturnType<typeof readBuildStudioRuntimeConfig>>
type CanonicalClient = Pick<BuildCommandRuntime, 'prepare' | 'render' | 'gameBackground'>

export function loadCanonicalClient(config: Pick<Config, 'renderModule' | 'renderOrigin' | 'renderAssetPath'>): CanonicalClient {
  const artifact: unknown = createRequire(__filename)(config.renderModule)
  if (!artifact || typeof artifact !== 'object' || !('createStudioRenderer' in artifact)
    || typeof artifact.createStudioRenderer !== 'function') throw new Error('Invalid canonical Build Studio renderer artifact.')
  const client: unknown = artifact.createStudioRenderer({ origin: config.renderOrigin, modulePath: config.renderAssetPath })
  if (!client || typeof client !== 'object' || !('prepare' in client) || typeof client.prepare !== 'function'
    || !('render' in client) || typeof client.render !== 'function') throw new Error('Invalid canonical Build Studio renderer client.')
  return client as CanonicalClient
}

export function installBuildStudioRuntime(input: {
  client: Client
  config: Config
  onReady: (runtime: BuildCommandRuntime) => void
  onError: () => void
  loadRenderer?: (config: Config) => CanonicalClient
}) {
  const { config, client } = input
  const { prepare, render,gameBackground } = (input.loadRenderer ?? loadCanonicalClient)(config)
  const backend = createBuildStudioFunction(config)
  const reserve = createBuildShareReservation(config.deliveryDirectory)
  const latest = config.latestExport ? createAppwriteLatestBuildExportLoader(config.latestExport) : undefined
  let stopped = false
  const ready = () => !stopped && client.isReady() && client.application?.id === config.applicationId
    && client.guilds.cache.get(config.guildId)?.available === true
  let stopPolling: (() => void) | undefined
  const start = () => {
    if (!ready()) { input.onError(); return }
    input.onReady({
      allowedGuildId: config.guildId, sdkVersion: config.sdkVersion, siteBaseUrl: config.siteBaseUrl,
      latest, backendForOwner: backend.backendForOwner, reserveDelivery: reserve, prepare, render,gameBackground,
    })
    const handle = createBuildStudioJobHandler({
      client, backend, allowedGuildId: config.guildId, applicationId: config.applicationId,
      siteBaseUrl: config.siteBaseUrl, reserve, ready,
    })
    stopPolling = startBuildStudioJobPoller({ backend, applicationId: config.applicationId, handle, ready, onError: input.onError })
  }
  client.once(Events.ClientReady, start)
  return () => {
    stopped = true
    client.off(Events.ClientReady, start)
    stopPolling?.()
  }
}
