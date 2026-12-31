import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppConfig } from '../config'
import { requireStudioGuestTestContext, STUDIO_GUEST_TEST } from './build-studio-guest-test'
import { readBuildStudioRuntimeConfig } from './build-studio-runtime-config'

const context=()=>({projectId:STUDIO_GUEST_TEST.projectId,functionId:STUDIO_GUEST_TEST.functionId,applicationId:STUDIO_GUEST_TEST.applicationId,guildId:STUDIO_GUEST_TEST.guildId,
  endpoint:'https://appwrite.athyen.pl/v1',publicStorageEndpoint:'https://appwrite.the-tower-run-tracker.com/v1',guestUntil:new Date(Date.now()+10*60_000).toISOString()})
export function guestRunnerEnvironment(until:string):NodeJS.ProcessEnv{return{
  BUILD_STUDIO_DEV_GUEST_EXECUTION_TEST_ONLY:'1',BUILD_STUDIO_DEV_GUEST_UNTIL:until,BUILD_STUDIO_DEV_SDK_ONLY:'true',BUILD_STUDIO_MODE:'dev',DEPLOYMENT_MODE:'dev',
  GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'push',GITHUB_REPOSITORY:STUDIO_GUEST_TEST.repository,GITHUB_REF:STUDIO_GUEST_TEST.branch,GITHUB_RUN_ID:'123',GITHUB_SHA:'a'.repeat(40),
  RUNNER_NAME:STUDIO_GUEST_TEST.runner,RUNNER_OS:'Windows',RUNNER_ENVIRONMENT:'self-hosted',COMPUTERNAME:'JD-PC',TOOLSBOT_ENV_DIR:'D:/Actions/ToolsBot-Dev/private',
}}

describe('bounded guest-execution test guard',()=>{
  it('accepts only the explicit exact positive Dev identity and dedicated runner window',()=>{
    const value=context();expect(()=>requireStudioGuestTestContext(value,guestRunnerEnvironment(value.guestUntil))).not.toThrow()
  })
  it.each([{GITHUB_ACTIONS:'false'},{GITHUB_EVENT_NAME:'repository_dispatch'},{GITHUB_REF:'refs/heads/main'},{RUNNER_NAME:'Runner-ToolsBot'},
    {RUNNER_ENVIRONMENT:'github-hosted'},{COMPUTERNAME:'other'},{GITHUB_RUN_ID:''},{BUILD_STUDIO_MODE:'prod'},{BUILD_STUDIO_DEV_SDK_ONLY:'false'},
    {BUILD_STUDIO_DEV_GUEST_EXECUTION_TEST_ONLY:'0'},{BUILD_STUDIO_DEV_GUEST_UNTIL:undefined},{TOOLSBOT_ENV_DIR:'D:/Actions/ToolsBot-Prod/private'}])('rejects an unapproved runner/mode/window %j',changed=>{
    const value=context();expect(()=>requireStudioGuestTestContext(value,{...guestRunnerEnvironment(value.guestUntil),...changed})).toThrow('restricted')
  })
  it.each([{projectId:'other'},{functionId:'build-studio-prod-links'},{applicationId:'100000000000000001'},{guildId:'100000000000000002'},
    {endpoint:'https://untrusted.example/v1'},{publicStorageEndpoint:'https://untrusted.example/v1'},{guestUntil:'invalid'},
    {guestUntil:'2000-01-01T00:00:00.000Z'}])('rejects mismatched positive pins/deadlines %j',changed=>{
    const value={...context(),...changed};expect(()=>requireStudioGuestTestContext(value,guestRunnerEnvironment(value.guestUntil))).toThrow('restricted')
  })
  it('rejects an overlong test window',()=>{
    const value={...context(),guestUntil:new Date(Date.now()+16*60_000).toISOString()};expect(()=>requireStudioGuestTestContext(value,guestRunnerEnvironment(value.guestUntil))).toThrow()
  })
  it('permits absent production guild IDs only for this pinned guest test and forbids credentials',()=>{
    const value=context(),app={deploymentMode:'dev',discord:{clientId:value.applicationId,guildId:value.guildId},appwrite:{endpoint:value.endpoint,projectId:value.projectId}} as AppConfig
    const env={...guestRunnerEnvironment(value.guestUntil),BUILD_STUDIO_DEV_ENABLED:'1',BUILD_STUDIO_DEV_SAME_PROJECT:'true',BUILD_STUDIO_DEV_APPWRITE_PROJECT_ID:value.projectId,
      BUILD_STUDIO_PRODUCTION_APPWRITE_PROJECT_ID:value.projectId,BUILD_STUDIO_DEV_DISCORD_APPLICATION_ID:value.applicationId,BUILD_STUDIO_DEV_DISCORD_GUILD_ID:value.guildId,
      BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID:'100000000000000003',BUILD_STUDIO_DEV_FUNCTION_ID:value.functionId,BUILD_STUDIO_DEV_PUBLIC_STORAGE_ENDPOINT:value.publicStorageEndpoint,
      BUILD_STUDIO_FUNCTION_TOKEN:'synthetic-bearer'.repeat(4),BUILD_STUDIO_SITE_URL:'https://dev.the-tower-run-tracker.com',BUILD_STUDIO_RENDERER_MODULE:resolve('temp/renderer.json'),
      BUILD_STUDIO_RENDER_ORIGIN:'http://127.0.0.1/',BUILD_STUDIO_RENDER_ASSET_PATH:'/assets/renderer.js',BUILD_STUDIO_DELIVERY_DIRECTORY:resolve('temp/delivery'),BUILD_STUDIO_SDK_VERSION:'0.14.4'}
    const result=readBuildStudioRuntimeConfig(app,env);expect(result?.sdkOnlyDev).toMatchObject({guestExecutionTestOnly:true,projectId:value.projectId})
    expect(result?.sdkOnlyDev).not.toHaveProperty('session');expect(result?.sdkOnlyDev).not.toHaveProperty('serviceUserId');expect(result?.functionUrl).toBeUndefined()
    expect(()=>readBuildStudioRuntimeConfig({...app,appwrite:{...app.appwrite!,apiKey:'forbidden'}},env)).toThrow()
    expect(()=>readBuildStudioRuntimeConfig(app,{...env,BUILD_STUDIO_DEV_FUNCTION_SESSION:'forbidden'.repeat(8)})).toThrow()
    expect(()=>readBuildStudioRuntimeConfig(app,{...env,BUILD_STUDIO_PROD_DISCORD_APPLICATION_ID:value.applicationId})).toThrow()
    expect(()=>readBuildStudioRuntimeConfig(app,{...env,BUILD_STUDIO_DEV_GUEST_EXECUTION_TEST_ONLY:'0',BUILD_STUDIO_DEV_SERVICE_USER_ID:'service',BUILD_STUDIO_DEV_FUNCTION_SESSION:'synthetic-session'.repeat(4)})).toThrow()
  })
})
