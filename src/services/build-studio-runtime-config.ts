import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { AppConfig } from '../config'

const id = z.string().regex(/^\d{17,20}$/)
const environment = z.object({
  BUILD_STUDIO_DEV_APPWRITE_PROJECT_ID: z.string().min(1),
  BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID: z.string().min(1),
  BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID: id,
  BUILD_STUDIO_DEV_DISCORD_GUILD_ID: id,
  CLIENT_ID: id,
  GUILD_ID: id,
  BUILD_STUDIO_FUNCTION_URL: z.url(),
  BUILD_STUDIO_FUNCTION_TOKEN: z.string().min(32),
  BUILD_STUDIO_SITE_URL: z.url(),
  BUILD_STUDIO_RENDERER_MODULE: z.string().refine(value => isAbsolute(value) && value.endsWith('.mjs')),
  BUILD_STUDIO_RENDER_ORIGIN: z.url(),
  BUILD_STUDIO_RENDER_ASSET_PATH: z.string().regex(/^\/assets\/[A-Za-z0-9_.-]+\.js$/),
  BUILD_STUDIO_DELIVERY_DIRECTORY: z.string().refine(isAbsolute),
  BUILD_STUDIO_SDK_VERSION: z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/),
  BUILD_STUDIO_DEV_EXPORT_READ_KEY: z.string().min(32).optional(),
  BUILD_STUDIO_EXPORT_MAX_AGE_HOURS: z.coerce.number().int().min(1).max(168).default(24),
})

function local(url: URL) { return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) }

export function readBuildStudioRuntimeConfig(app: AppConfig, env: NodeJS.ProcessEnv) {
  if (env.BUILD_STUDIO_DEV_ENABLED !== '1') return undefined
  const parsed = environment.safeParse(env)
  if (!parsed.success) throw new Error('Invalid Build Studio Dev configuration: ' + parsed.error.issues.map(issue => issue.path.join('.')).join(', '))
  const config = parsed.data
  if (app.deploymentMode !== 'dev' || app.discord.clientId !== config.BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID
    || app.discord.guildId !== config.BUILD_STUDIO_DEV_DISCORD_GUILD_ID
    || app.discord.clientId === config.CLIENT_ID || app.discord.guildId === config.GUILD_ID
    || app.appwrite?.projectId !== config.BUILD_STUDIO_DEV_APPWRITE_PROJECT_ID
    || app.appwrite.projectId === config.BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID) {
    throw new Error('Build Studio requires a separate Dev Appwrite project, Discord application, and Discord guild.')
  }
  const fn = new URL(config.BUILD_STUDIO_FUNCTION_URL)
  const site = new URL(config.BUILD_STUDIO_SITE_URL)
  const renderer = new URL(config.BUILD_STUDIO_RENDER_ORIGIN)
  const endpoint = new URL(app.appwrite.endpoint)
  if ([fn, site, renderer, endpoint].some(url => url.username || url.password || url.search || url.hash)
    || ![fn, site, endpoint].every(url => url.protocol === 'https:' || (url.protocol === 'http:' && local(url)))
    || renderer.protocol !== 'http:' || !local(renderer) || renderer.pathname !== '/') {
    throw new Error('Invalid Build Studio service address.')
  }
  return {
    functionUrl: fn.href, siteBaseUrl: site.href, token: config.BUILD_STUDIO_FUNCTION_TOKEN,
    guildId: config.BUILD_STUDIO_DEV_DISCORD_GUILD_ID, applicationId: config.BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID,
    renderModule: config.BUILD_STUDIO_RENDERER_MODULE, renderOrigin: renderer.href,
    renderAssetPath: config.BUILD_STUDIO_RENDER_ASSET_PATH,
    deliveryDirectory: config.BUILD_STUDIO_DELIVERY_DIRECTORY, sdkVersion: config.BUILD_STUDIO_SDK_VERSION,
    latestExport: config.BUILD_STUDIO_DEV_EXPORT_READ_KEY && {
      endpoint: endpoint.href, projectId: app.appwrite.projectId, key: config.BUILD_STUDIO_DEV_EXPORT_READ_KEY,
      maxAgeMs: config.BUILD_STUDIO_EXPORT_MAX_AGE_HOURS * 60 * 60_000,
    },
  }
}
