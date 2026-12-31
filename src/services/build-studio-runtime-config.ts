import { isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import type { AppConfig } from '../config'
import { requireStudioGuestTestContext } from './build-studio-guest-test'
import type { StudioDevExecutionConfig, StudioProdExecutionConfig } from './build-studio-function-execution'

const id = z.string().regex(/^\d{17,20}$/)
const environment = z.object({
  BUILD_STUDIO_DEV_APPWRITE_PROJECT_ID: z.string().min(1).optional(),
  BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID: z.string().min(1),
  BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID: id.optional(),
  BUILD_STUDIO_DEV_DISCORD_GUILD_ID: id.optional(),
  BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID: id.optional(),
  BUILD_STUDIO_PROD_DISCORD_GUILD_IDS: z.string().optional(),
  CLIENT_ID: id.optional(),
  GUILD_ID: id.optional(),
  BUILD_STUDIO_FUNCTION_URL: z.url().optional(),
  BUILD_STUDIO_DEV_PUBLIC_STORAGE_ENDPOINT: z.url().optional(),
  BUILD_STUDIO_PROD_PUBLIC_STORAGE_ENDPOINT: z.url().optional(),
  BUILD_STUDIO_PROD_APPWRITE_ENDPOINT: z.url().optional(),
  BUILD_STUDIO_PROD_FUNCTION_ID: z.literal('build-studio-prod-links').optional(),
  // Reject these legacy experimental settings in production SDK mode.
  BUILD_STUDIO_PROD_SERVICE_USER_ID: z.string().optional(),
  BUILD_STUDIO_PROD_FUNCTION_SESSION: z.string().optional(),
  BUILD_STUDIO_DEV_GUEST_EXECUTION_TEST_ONLY: z.enum(['0', '1']).optional(),
  BUILD_STUDIO_DEV_GUEST_UNTIL: z.iso.datetime({ offset: true }).optional(),
  BUILD_STUDIO_DEV_FUNCTION_ID: z.literal('build-studio-dev-links').optional(),
  BUILD_STUDIO_DEV_SERVICE_USER_ID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/).optional(),
  BUILD_STUDIO_DEV_FUNCTION_SESSION: z.string().min(32).max(4096).regex(/^\S+$/).optional(),
  BUILD_STUDIO_FUNCTION_TOKEN: z.string().min(32).max(256).regex(/^\S+$/),
  BUILD_STUDIO_SITE_URL: z.url(),
  BUILD_STUDIO_RENDERER_MODULE: z.string().refine(value => isAbsolute(value) && /\.(?:mjs|json)$/.test(value)).optional(),
  BUILD_STUDIO_RENDER_ORIGIN: z.url().optional(),
  BUILD_STUDIO_RENDER_ASSET_PATH: z.string().regex(/^\/assets\/[A-Za-z0-9_.-]+\.js$/).optional(),
  BUILD_STUDIO_DELIVERY_DIRECTORY: z.string().refine(isAbsolute),
  BUILD_STUDIO_SDK_VERSION: z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/),
  BUILD_STUDIO_DEV_EXPORT_READ_KEY: z.string().min(32).optional(),
  BUILD_STUDIO_PROD_EXPORT_READ_KEY: z.string().min(32).optional(),
  BUILD_STUDIO_EXPORT_MAX_AGE_HOURS: z.coerce.number().int().min(1).max(168).default(24),
})

function local(url: URL) { return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) }

export function readBuildStudioRuntimeConfig(app: AppConfig, env: NodeJS.ProcessEnv) {
  const mode = env.BUILD_STUDIO_MODE ?? 'dev'
  if (mode !== 'dev' && mode !== 'prod') throw new Error('Invalid Build Studio mode.')
  if (env[mode === 'prod' ? 'BUILD_STUDIO_PROD_ENABLED' : 'BUILD_STUDIO_DEV_ENABLED'] !== '1') return undefined
  const parsed = environment.safeParse(env)
  if (!parsed.success) throw new Error('Invalid Build Studio configuration: ' + parsed.error.issues.map(issue => issue.path.join('.')).join(', '))
  const config = parsed.data
  const guestTest = config.BUILD_STUDIO_DEV_GUEST_EXECUTION_TEST_ONLY === '1'
  if (guestTest && (mode !== 'dev' || env.BUILD_STUDIO_MODE !== 'dev' || env.BUILD_STUDIO_DEV_SDK_ONLY !== 'true')) throw new Error('Guest execution is Dev SDK-only.')
  if (!app.appwrite || app.deploymentMode !== mode) throw new Error('Unexpected Build Studio deployment mode or project.')
  const devApplicationId = config.BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID
  const devGuildId = config.BUILD_STUDIO_DEV_DISCORD_GUILD_ID
  const prodApplicationId = config.BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID ?? config.CLIENT_ID
  const prodGuildIds = config.BUILD_STUDIO_PROD_DISCORD_GUILD_IDS?.split(',').map(value => value.trim()).filter(Boolean)
    ?? (config.GUILD_ID ? [config.GUILD_ID] : [])
  const productionGuildsValid = prodGuildIds.length > 0 && prodGuildIds.length <= 50
    && new Set(prodGuildIds).size === prodGuildIds.length && prodGuildIds.every(value => id.safeParse(value).success)
  let applicationId: string, guildIds: string[]
  if (mode === 'dev') {
    const sameProject = app.appwrite.projectId === config.BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID
    if (!devApplicationId || !devGuildId || !prodApplicationId || (!guestTest && !productionGuildsValid)
      || app.discord.clientId !== devApplicationId || devApplicationId === prodApplicationId
      || app.discord.guildId !== devGuildId || (!guestTest && prodGuildIds.includes(devGuildId))
      || app.appwrite.projectId !== config.BUILD_STUDIO_DEV_APPWRITE_PROJECT_ID
      || (sameProject && (env.BUILD_STUDIO_MODE !== 'dev' || env.BUILD_STUDIO_DEV_SAME_PROJECT !== 'true'))) {
      throw new Error('Build Studio requires an isolated Dev application, guild, and explicitly configured Appwrite project.')
    }
    applicationId = devApplicationId
    guildIds = [devGuildId]
  } else {
    if (env.BUILD_STUDIO_MODE !== 'prod' || !config.BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID || !devApplicationId || !devGuildId
      || !productionGuildsValid || !config.BUILD_STUDIO_PROD_DISCORD_GUILD_IDS
      || app.discord.clientId !== prodApplicationId || prodApplicationId === devApplicationId
      || prodGuildIds.includes(devGuildId) || app.appwrite.projectId !== config.BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID) {
      throw new Error('Build Studio production requires a named application and nonempty approved production guild allowlist.')
    }
    applicationId = config.BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID
    guildIds = prodGuildIds
  }
  const devSdkOnly = env.BUILD_STUDIO_DEV_SDK_ONLY === 'true'
  const prodSdkOnly = env.BUILD_STUDIO_PROD_SDK_ONLY === 'true'
  const sdkOnly = devSdkOnly||prodSdkOnly
  if(devSdkOnly&&prodSdkOnly)throw new Error('Build Studio SDK modes are mutually exclusive.')
  if (devSdkOnly && (mode !== 'dev' || env.BUILD_STUDIO_MODE !== 'dev' || config.BUILD_STUDIO_FUNCTION_URL
    || !config.BUILD_STUDIO_DEV_FUNCTION_ID || !config.BUILD_STUDIO_DEV_PUBLIC_STORAGE_ENDPOINT
    || (!guestTest && (!config.BUILD_STUDIO_DEV_SERVICE_USER_ID || !config.BUILD_STUDIO_DEV_FUNCTION_SESSION))
    || (guestTest && (config.BUILD_STUDIO_DEV_SERVICE_USER_ID || config.BUILD_STUDIO_DEV_FUNCTION_SESSION || app.appwrite.apiKey || config.BUILD_STUDIO_DEV_EXPORT_READ_KEY)))) {
    throw new Error('SDK-only execution requires an explicit isolated Dev Function and service session, without a direct URL.')
  }
  if (prodSdkOnly && (mode!=='prod'||env.BUILD_STUDIO_MODE!=='prod'||config.BUILD_STUDIO_FUNCTION_URL||guestTest||config.BUILD_STUDIO_DEV_GUEST_UNTIL
    ||config.BUILD_STUDIO_DEV_FUNCTION_SESSION||config.BUILD_STUDIO_DEV_SERVICE_USER_ID
    ||!config.BUILD_STUDIO_PROD_FUNCTION_ID||!config.BUILD_STUDIO_PROD_PUBLIC_STORAGE_ENDPOINT||!config.BUILD_STUDIO_PROD_APPWRITE_ENDPOINT
    ||config.BUILD_STUDIO_PROD_SERVICE_USER_ID!==undefined||config.BUILD_STUDIO_PROD_FUNCTION_SESSION!==undefined)) {
    throw new Error('SDK-only production requires the exact production Function and independent bearer without service sessions, Dev credentials or a direct URL.')
  }
  if (!sdkOnly && !config.BUILD_STUDIO_FUNCTION_URL) throw new Error('Missing Build Studio Function URL.')
  const fn = config.BUILD_STUDIO_FUNCTION_URL ? new URL(config.BUILD_STUDIO_FUNCTION_URL) : undefined
  const site = new URL(config.BUILD_STUDIO_SITE_URL)
  const renderModule = mode === 'prod' ? resolve('.data/build-studio-renderer/current.json') : config.BUILD_STUDIO_RENDERER_MODULE
  const renderOrigin = mode === 'prod' ? 'http://127.0.0.1/' : config.BUILD_STUDIO_RENDER_ORIGIN
  const renderAssetPath = mode === 'prod' ? '/assets/canonical-studio.js' : config.BUILD_STUDIO_RENDER_ASSET_PATH
  if (!renderModule || !renderOrigin || !renderAssetPath) throw new Error('Missing isolated Dev renderer configuration.')
  const renderer = new URL(renderOrigin)
  const endpoint = new URL(app.appwrite.endpoint)
  if(prodSdkOnly&&new URL(config.BUILD_STUDIO_PROD_APPWRITE_ENDPOINT!).href.replace(/\/$/,'')!==endpoint.href.replace(/\/$/,''))throw new Error('Unexpected production Appwrite endpoint.')
  const publicStorage = sdkOnly ? new URL(prodSdkOnly?config.BUILD_STUDIO_PROD_PUBLIC_STORAGE_ENDPOINT!:config.BUILD_STUDIO_DEV_PUBLIC_STORAGE_ENDPOINT!) : undefined
  if (publicStorage && (publicStorage.protocol !== 'https:' || publicStorage.pathname.replace(/\/$/, '') !== endpoint.pathname.replace(/\/$/, ''))) throw new Error('Invalid Build Studio public storage endpoint.')
  const addresses = [site, endpoint, ...(fn ? [fn] : []), ...(publicStorage ? [publicStorage] : [])]
  if ([...addresses, renderer].some(url => url.username || url.password || url.search || url.hash)
    || !addresses.every(url => url.protocol === 'https:' || (mode === 'dev' && url.protocol === 'http:' && local(url)))
    || renderer.protocol !== 'http:' || !local(renderer) || renderer.pathname !== '/') {
    throw new Error('Invalid Build Studio service address.')
  }
  let sdkOnlyDev: StudioDevExecutionConfig | undefined
  if (devSdkOnly) {
    const base = { endpoint: endpoint.href, publicStorageEndpoint: publicStorage!.href, projectId: app.appwrite.projectId, functionId: config.BUILD_STUDIO_DEV_FUNCTION_ID! }
    if (guestTest) {
      sdkOnlyDev = { ...base, guestExecutionTestOnly: true, applicationId, guildId: guildIds[0]!, guestUntil: config.BUILD_STUDIO_DEV_GUEST_UNTIL! }
      requireStudioGuestTestContext(sdkOnlyDev, env)
    } else sdkOnlyDev = { ...base, serviceUserId: config.BUILD_STUDIO_DEV_SERVICE_USER_ID!, session: config.BUILD_STUDIO_DEV_FUNCTION_SESSION! }
  }
  const sdkOnlyProd:StudioProdExecutionConfig|undefined=prodSdkOnly?{
    endpoint:endpoint.href,publicStorageEndpoint:publicStorage!.href,projectId:app.appwrite.projectId,
    functionId:config.BUILD_STUDIO_PROD_FUNCTION_ID!,
  }:undefined
  const exportKey = mode === 'prod' ? config.BUILD_STUDIO_PROD_EXPORT_READ_KEY : config.BUILD_STUDIO_DEV_EXPORT_READ_KEY
  return {
    functionUrl: fn?.href, siteBaseUrl: site.href, token: config.BUILD_STUDIO_FUNCTION_TOKEN,
    ...(sdkOnlyDev ? { sdkOnlyDev } : {}), ...(sdkOnlyProd?{sdkOnlyProd}:{}),
    guildId: guildIds[0]!, guildIds, applicationId, allInstalledGuilds: mode === 'prod',
    renderModule, renderOrigin: renderer.href,
    renderAssetPath,
    deliveryDirectory: config.BUILD_STUDIO_DELIVERY_DIRECTORY, sdkVersion: config.BUILD_STUDIO_SDK_VERSION,
    latestExport: exportKey && {
      endpoint: endpoint.href, projectId: app.appwrite.projectId, key: exportKey,
      maxAgeMs: config.BUILD_STUDIO_EXPORT_MAX_AGE_HOURS * 60 * 60_000,
    },
  }
}
