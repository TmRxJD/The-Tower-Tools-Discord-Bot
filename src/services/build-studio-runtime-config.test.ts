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
  it('permits explicitly scoped same-project Dev but still requires distinct Discord identities', () => {
    const dev = { ...env, BUILD_STUDIO_MODE: 'dev', BUILD_STUDIO_DEV_SAME_PROJECT: 'true', BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID: app.appwrite?.projectId }
    expect(readBuildStudioRuntimeConfig(app, dev)?.guildIds).toEqual([app.discord.guildId])
    expect(() => readBuildStudioRuntimeConfig(app, { ...dev, BUILD_STUDIO_DEV_SAME_PROJECT: undefined })).toThrow()
    expect(() => readBuildStudioRuntimeConfig(app, { ...dev, BUILD_STUDIO_PROD_DISCORD_GUILD_IDS: app.discord.guildId })).toThrow()
  })

  it('requires an explicit Dev-only service session and fixed Function without a URL or API key fallback', () => {
    const sdk = { ...env, BUILD_STUDIO_MODE:'dev', BUILD_STUDIO_DEV_SDK_ONLY:'true', BUILD_STUDIO_FUNCTION_URL:undefined,
      BUILD_STUDIO_DEV_FUNCTION_ID:'build-studio-dev-links',BUILD_STUDIO_DEV_SERVICE_USER_ID:'dev-studio-service',
      BUILD_STUDIO_DEV_FUNCTION_SESSION:'synthetic-session'.repeat(4),BUILD_STUDIO_DEV_PUBLIC_STORAGE_ENDPOINT:'https://public-storage.example/v1' }
    expect(readBuildStudioRuntimeConfig(app,sdk)).toMatchObject({ functionUrl:undefined,sdkOnlyDev:{ functionId:'build-studio-dev-links',serviceUserId:'dev-studio-service',projectId:app.appwrite!.projectId } })
    for (const changed of [{BUILD_STUDIO_MODE:undefined},{BUILD_STUDIO_FUNCTION_URL:env.BUILD_STUDIO_FUNCTION_URL},{BUILD_STUDIO_DEV_FUNCTION_ID:'build-studio-prod-links'},
      {BUILD_STUDIO_DEV_FUNCTION_SESSION:undefined},{BUILD_STUDIO_DEV_SERVICE_USER_ID:undefined},{BUILD_STUDIO_DEV_PUBLIC_STORAGE_ENDPOINT:'http://public-storage.example/v1'},
      {BUILD_STUDIO_DEV_PUBLIC_STORAGE_ENDPOINT:'https://public-storage.example/other'},{BUILD_STUDIO_DEV_PUBLIC_STORAGE_ENDPOINT:'https://user:password@public-storage.example/v1'}]) {
      expect(()=>readBuildStudioRuntimeConfig(app,{...sdk,...changed})).toThrow()
    }
    expect(()=>readBuildStudioRuntimeConfig({...app,deploymentMode:'prod'},{...sdk,BUILD_STUDIO_MODE:'prod',BUILD_STUDIO_PROD_ENABLED:'1'})).toThrow()
  })

  it('requires explicit production enablement, exact app identity, and finite approved guild allowlist', () => {
    const prodApp = { ...app, deploymentMode: 'prod', appwrite: { ...app.appwrite!, projectId: env.BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID }, discord: { ...app.discord, clientId: env.CLIENT_ID, guildId: undefined } } as AppConfig
    const prod = { ...env, BUILD_STUDIO_MODE: 'prod', BUILD_STUDIO_PROD_ENABLED: '1',
      BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID: env.CLIENT_ID,
      BUILD_STUDIO_PROD_DISCORD_GUILD_IDS: env.GUILD_ID + ',100000000000000005',
      BUILD_STUDIO_RENDERER_MODULE: undefined, BUILD_STUDIO_RENDER_ORIGIN: undefined, BUILD_STUDIO_RENDER_ASSET_PATH: undefined,
    }
    expect(readBuildStudioRuntimeConfig(prodApp, prod)).toMatchObject({
      guildIds: [env.GUILD_ID, '100000000000000005'], allInstalledGuilds:true,
      renderModule: resolve('.data/build-studio-renderer/current.json'),
      renderOrigin: 'http://127.0.0.1/',
    })
    expect(readBuildStudioRuntimeConfig(prodApp, { ...prod, BUILD_STUDIO_PROD_ENABLED: undefined })).toBeUndefined()
    for (const value of ['', '*', env.BUILD_STUDIO_DEV_DISCORD_GUILD_ID, env.GUILD_ID + ',' + env.GUILD_ID]) {
      expect(() => readBuildStudioRuntimeConfig(prodApp, { ...prod, BUILD_STUDIO_PROD_DISCORD_GUILD_IDS: value })).toThrow()
    }
    expect(() => readBuildStudioRuntimeConfig(prodApp, { ...prod, BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID: env.BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID })).toThrow()
  })

  it('uses explicit anonymous production SDK execution with an independent bearer only for the approved production Function and endpoint',()=>{
    const prodApp={...app,deploymentMode:'prod',appwrite:{...app.appwrite!,endpoint:'https://prod-appwrite.example/v1',projectId:env.BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID},discord:{...app.discord,clientId:env.CLIENT_ID,guildId:undefined}} as AppConfig
    const prod={
      ...env,BUILD_STUDIO_MODE:'prod',BUILD_STUDIO_PROD_ENABLED:'1',BUILD_STUDIO_PROD_SDK_ONLY:'true',
      BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID:env.CLIENT_ID,BUILD_STUDIO_PROD_DISCORD_GUILD_IDS:env.GUILD_ID,
      BUILD_STUDIO_FUNCTION_URL:undefined,BUILD_STUDIO_PROD_FUNCTION_ID:'build-studio-prod-links',
      BUILD_STUDIO_PROD_APPWRITE_ENDPOINT:'https://prod-appwrite.example/v1',
      BUILD_STUDIO_PROD_PUBLIC_STORAGE_ENDPOINT:'https://approved-public.example/v1',
    }
    expect(readBuildStudioRuntimeConfig(prodApp,prod)).toMatchObject({functionUrl:undefined,sdkOnlyProd:{functionId:'build-studio-prod-links',projectId:'production',publicStorageEndpoint:'https://approved-public.example/v1'}})
    expect(readBuildStudioRuntimeConfig(prodApp,prod)?.sdkOnlyDev).toBeUndefined()
    expect(readBuildStudioRuntimeConfig(prodApp,prod)?.sdkOnlyProd).not.toHaveProperty('session')
    expect(readBuildStudioRuntimeConfig(prodApp,prod)?.sdkOnlyProd).not.toHaveProperty('serviceUserId')
    for(const changed of [
      {BUILD_STUDIO_PROD_SDK_ONLY:undefined},{BUILD_STUDIO_FUNCTION_URL:env.BUILD_STUDIO_FUNCTION_URL},
      {BUILD_STUDIO_PROD_FUNCTION_ID:'build-studio-dev-links'},{BUILD_STUDIO_PROD_FUNCTION_ID:undefined},
      {BUILD_STUDIO_PROD_APPWRITE_ENDPOINT:'https://dev-appwrite.example/v1'},{BUILD_STUDIO_PROD_APPWRITE_ENDPOINT:undefined},
      {BUILD_STUDIO_PROD_PUBLIC_STORAGE_ENDPOINT:'https://approved-public.example/other'},{BUILD_STUDIO_PROD_PUBLIC_STORAGE_ENDPOINT:'http://approved-public.example/v1'},
      {BUILD_STUDIO_PROD_FUNCTION_SESSION:'synthetic-session'.repeat(4)},{BUILD_STUDIO_PROD_SERVICE_USER_ID:'prod-service'},
      {BUILD_STUDIO_FUNCTION_TOKEN:undefined},{BUILD_STUDIO_FUNCTION_TOKEN:'short'},{BUILD_STUDIO_FUNCTION_TOKEN:'invalid whitespace'.repeat(3)},
      {BUILD_STUDIO_DEV_SDK_ONLY:'true'},{BUILD_STUDIO_DEV_GUEST_EXECUTION_TEST_ONLY:'1'},
      {BUILD_STUDIO_DEV_GUEST_UNTIL:'2099-01-01T00:00:00Z'},
      {BUILD_STUDIO_DEV_FUNCTION_SESSION:'unsafe-dev-session'.repeat(3)},{BUILD_STUDIO_DEV_SERVICE_USER_ID:'dev-studio-service'},
    ])expect(()=>readBuildStudioRuntimeConfig(prodApp,{...prod,...changed})).toThrow()
    expect(()=>readBuildStudioRuntimeConfig(app,{...prod,BUILD_STUDIO_MODE:'dev'})).toThrow()
  })

})
