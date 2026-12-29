import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppConfig } from '../config'
import { readBuildStudioRuntimeConfig } from './build-studio-runtime-config'

const env = {
  BUILD_STUDIO_DEV_ENABLED: '1', BUILD_STUDIO_DEV_APPWRITE_PROJECT_ID: 'dev-dedicated',
  BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID: 'production',
  BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID: '100000000000000001', BUILD_STUDIO_DEV_DISCORD_GUILD_ID: '100000000000000002',
  CLIENT_ID: '100000000000000003', GUILD_ID: '100000000000000004',
  BUILD_STUDIO_FUNCTION_URL: 'https://functions.example.test/studio', BUILD_STUDIO_FUNCTION_TOKEN: 'fixture'.repeat(5),
  BUILD_STUDIO_SITE_URL: 'https://dev.example.test', BUILD_STUDIO_RENDERER_MODULE: resolve('local-renderer.mjs'),
  BUILD_STUDIO_RENDER_ORIGIN: 'http://127.0.0.1:9999', BUILD_STUDIO_RENDER_ASSET_PATH: '/assets/renderer.js',
  BUILD_STUDIO_DELIVERY_DIRECTORY: resolve('temp/reservations'), BUILD_STUDIO_SDK_VERSION: '0.14.2-dev.1',
}
const app = {
  deploymentMode: 'dev', appwrite: { endpoint: 'https://dev-appwrite.example/v1', projectId: env.BUILD_STUDIO_DEV_APPWRITE_PROJECT_ID },
  discord: { clientId: env.BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID, guildId: env.BUILD_STUDIO_DEV_DISCORD_GUILD_ID },
} as AppConfig

describe('Build Studio Dev configuration', () => {
  it('defaults off and accepts only explicit isolated deployment configuration', () => {
    expect(readBuildStudioRuntimeConfig(app, {})).toBeUndefined()
    expect(readBuildStudioRuntimeConfig(app, env)).toMatchObject({
      guildId: app.discord.guildId, functionUrl: env.BUILD_STUDIO_FUNCTION_URL, latestExport: undefined,
    })
  })

  it('rejects production, shared identifiers, credential-bearing URLs and remote renderers', () => {
    expect(() => readBuildStudioRuntimeConfig({ ...app, deploymentMode: 'prod' }, env)).toThrow()
    expect(() => readBuildStudioRuntimeConfig(app, { ...env, CLIENT_ID: app.discord.clientId })).toThrow()
    expect(() => readBuildStudioRuntimeConfig(app, { ...env, GUILD_ID: app.discord.guildId })).toThrow()
    expect(() => readBuildStudioRuntimeConfig(app, { ...env, BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID: app.appwrite?.projectId })).toThrow()
    expect(() => readBuildStudioRuntimeConfig(app, { ...env, BUILD_STUDIO_FUNCTION_URL: 'https://username@example.test' })).toThrow()
    expect(() => readBuildStudioRuntimeConfig(app, { ...env, BUILD_STUDIO_RENDER_ORIGIN: 'https://remote.example.test' })).toThrow()
  })
})
