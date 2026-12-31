import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILD_STUDIO_MAX_RESPONSE_BYTES, BUILD_STUDIO_MAX_PNG_BYTES, createStudioDraft, previewBuildStudioToolExport } from '@tmrxjd/platform/tools/build-studio'
import { createStudioDevExecutionTransport, createStudioProdExecutionTransport } from './build-studio-function-execution'
import { createBuildStudioFunction } from './build-studio-function'
import { STUDIO_GUEST_TEST } from './build-studio-guest-test'

const sdk = vi.hoisted(() => ({ account:vi.fn(), execute:vi.fn(), session:vi.fn(), endpoint:vi.fn(), project:vi.fn() }))
vi.mock('node-appwrite',()=>({
  Client:class { setEndpoint(value:string){sdk.endpoint(value);return this} setProject(value:string){sdk.project(value);return this} setSession(value:string){sdk.session(value);return this} },
  Account:class {get=sdk.account},Functions:class {createExecution=sdk.execute},ExecutionMethod:{POST:'POST',GET:'GET'},
}))
const config = { endpoint:'https://internal-api.example/v1',publicStorageEndpoint:'https://public-api.example/v1',projectId:'dev-project',functionId:'build-studio-dev-links' as const,serviceUserId:'dev-service',session:'synthetic-session'.repeat(4) }
const token='synthetic-bot-bearer'.repeat(3),discord='100000000000000001',code='ABC123'
const completed=(body:unknown,status=200)=>({status:'completed',responseStatusCode:status,responseBody:JSON.stringify(body)})
const snapshot=createStudioDraft({...previewBuildStudioToolExport(Buffer.from(JSON.stringify({VersionNumber:1330,ResearchLevel:[1]}))),sdkVersion:'0.14.4'}).snapshot()
const share={code,snapshot,pngAvailable:true,publishedAt:'2026-12-30T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z'}
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUm8AAAAASUVORK5CYII=','base64')
const imageUrl=config.publicStorageEndpoint+'/storage/buckets/build-studio-dev-png/files/'+code+'/view?project='+config.projectId+'&token='+('a'.repeat(40))
beforeEach(()=>{vi.clearAllMocks();sdk.account.mockResolvedValue({$id:config.serviceUserId});sdk.execute.mockResolvedValue(completed({ownerId:'qa-owner'}))})

afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers()})

describe('isolated Dev normal-session execution transport',()=>{
  it('uses no Account, session or key during the exact bounded guest runner test, retaining the independent bearer',async()=>{
    const guestUntil=new Date(Date.now()+10*60_000).toISOString()
    const env={BUILD_STUDIO_DEV_GUEST_EXECUTION_TEST_ONLY:'1',BUILD_STUDIO_DEV_GUEST_UNTIL:guestUntil,BUILD_STUDIO_DEV_SDK_ONLY:'true',BUILD_STUDIO_MODE:'dev',DEPLOYMENT_MODE:'dev',
      GITHUB_ACTIONS:'true',GITHUB_EVENT_NAME:'push',GITHUB_REPOSITORY:STUDIO_GUEST_TEST.repository,GITHUB_REF:STUDIO_GUEST_TEST.branch,GITHUB_RUN_ID:'123',GITHUB_SHA:'a'.repeat(40),
      RUNNER_NAME:STUDIO_GUEST_TEST.runner,RUNNER_OS:'Windows',RUNNER_ENVIRONMENT:'self-hosted',COMPUTERNAME:'JD-PC',TOOLSBOT_ENV_DIR:'D:/Actions/ToolsBot-Dev/private'}
    for(const [key,value] of Object.entries(env))vi.stubEnv(key,value)
    const transport=createStudioDevExecutionTransport({endpoint:'https://appwrite.athyen.pl/v1',publicStorageEndpoint:'https://appwrite.the-tower-run-tracker.com/v1',
      projectId:STUDIO_GUEST_TEST.projectId,functionId:'build-studio-dev-links',applicationId:STUDIO_GUEST_TEST.applicationId,guildId:STUDIO_GUEST_TEST.guildId,guestExecutionTestOnly:true,guestUntil},token)
    await transport.command({action:'bot-owner',discordUserId:discord})
    expect(sdk.session).not.toHaveBeenCalled();expect(sdk.account).not.toHaveBeenCalled()
    expect(sdk.execute).toHaveBeenCalledExactlyOnceWith('build-studio-dev-links',JSON.stringify({action:'bot-owner',discordUserId:discord}),false,'/','POST',{authorization:'Bearer '+token})
    vi.useFakeTimers();vi.setSystemTime(new Date(guestUntil))
    await expect(transport.command({action:'bot-owner',discordUserId:discord})).rejects.toThrow('restricted')
    expect(sdk.execute).toHaveBeenCalledOnce()
  })

  it('uses a verified normal service session, fixed Function and independent bot bearer, without a project key',async()=>{
    const transport=createStudioDevExecutionTransport(config,token)
    const response=await transport.command({action:'bot-owner',discordUserId:discord})
    expect(await response.json()).toEqual({ownerId:'qa-owner'})
    expect(sdk.session).toHaveBeenCalledExactlyOnceWith(config.session)
    expect(sdk.account).toHaveBeenCalledOnce()
    expect(sdk.execute).toHaveBeenCalledExactlyOnceWith('build-studio-dev-links',JSON.stringify({action:'bot-owner',discordUserId:discord}),false,'/','POST',{authorization:'Bearer '+token})
    await transport.imageUrl(code)
    expect(sdk.execute).toHaveBeenLastCalledWith('build-studio-dev-links','',false,'/s/'+code+'/image-url','GET',{authorization:'Bearer '+token})
    expect(sdk.account).toHaveBeenCalledOnce()
  })
  it('lists only through the existing bearer-linked owner endpoint, with validated cursor', async()=>{
    sdk.execute.mockResolvedValue(completed({shares:[],nextCursor:null}))
    const backend=createBuildStudioFunction({sdkOnlyDev:config,token})
    expect(await backend.list(discord,code)).toEqual({shares:[],nextCursor:null})
    expect(sdk.execute).toHaveBeenCalledExactlyOnceWith('build-studio-dev-links',JSON.stringify({action:'bot-list',discordUserId:discord,cursor:code}),false,'/','POST',{authorization:'Bearer '+token})
  })
  it('refuses the wrong or expired service identity without executing a Function or exposing SDK errors',async()=>{
    sdk.account.mockResolvedValueOnce({$id:'qa-owner'}).mockRejectedValueOnce(new Error(config.session))
    for(let i=0;i<2;i++){
      const transport=createStudioDevExecutionTransport(config,token)
      await expect(transport.command({action:'bot-owner',discordUserId:discord})).rejects.toThrow('service session could not be verified')
    }
    expect(sdk.execute).not.toHaveBeenCalled()
  })
  it('rejects owner operations, arbitrary Function IDs and conflicting direct transports',()=>{
    const transport=createStudioDevExecutionTransport(config,token)
    expect(()=>transport.command({action:'list'})).toThrow('restricted to bot')
    expect(()=>createStudioDevExecutionTransport({...config,functionId:'other' as never},token)).toThrow('Invalid isolated')
    expect(()=>createBuildStudioFunction({functionUrl:'https://unconfigured.example',sdkOnlyDev:config,token})).toThrow('exactly one')
    expect(()=>transport.imageUrl('../other')).toThrow()
  })
  it.each([{status:'waiting',responseStatusCode:200,responseBody:'{}'}, {status:'completed',responseStatusCode:100,responseBody:'{}'},
    {status:'completed',responseStatusCode:200,responseBody:'x'.repeat(BUILD_STUDIO_MAX_RESPONSE_BYTES+1)},
    {status:'completed',responseStatusCode:200,responseBody:'é'.repeat(BUILD_STUDIO_MAX_RESPONSE_BYTES)}])('rejects incomplete or oversized execution metadata',async result=>{
    sdk.execute.mockResolvedValue(result)
    await expect(createStudioDevExecutionTransport(config,token).command({action:'bot-owner',discordUserId:discord})).rejects.toThrow('Invalid Build Studio Dev execution response')
  })
  it('fetches only an owner-checked exact private-file PNG link and rechecks the publication after fetching',async()=>{
    sdk.execute.mockImplementation(async(_id,body,_async,_path,method)=>method==='GET'?completed({url:imageUrl}):completed({share}))
    const request=vi.fn(async()=>new Response(png,{headers:{'Content-Type':'image/png'}}))
    const backend=createBuildStudioFunction({sdkOnlyDev:config,token},request)
    expect(await backend.cover(code,discord)).toEqual(png)
    expect(request).toHaveBeenCalledExactlyOnceWith(imageUrl,expect.objectContaining({redirect:'error',cache:'no-store'}))
    expect((request.mock.calls[0] as unknown[])[1]).not.toHaveProperty('headers')
    const reads=sdk.execute.mock.calls.filter(([,body])=>body&&JSON.parse(body).action==='bot-read')
    expect(reads).toHaveLength(2)
    expect(reads.every(([,body])=>JSON.parse(body).discordUserId===discord)).toBe(true)
  })
  it('loads an owner-checked selected publication and exact cover from a single combined Function request',async()=>{
    sdk.execute.mockResolvedValue(completed({share,imageUrl}))
    const request=vi.fn(async()=>new Response(png,{headers:{'Content-Type':'image/png'}}))
    const backend=createBuildStudioFunction({sdkOnlyDev:config,token},request)
    expect(await backend.readWithCover(discord,'abc123')).toEqual({share,png})
    expect(sdk.execute).toHaveBeenCalledExactlyOnceWith('build-studio-dev-links',JSON.stringify({action:'bot-preview',discordUserId:discord,code:'abc123'}),false,'/','POST',{authorization:'Bearer '+token})
    expect(request).toHaveBeenCalledExactlyOnceWith(imageUrl,expect.objectContaining({redirect:'error',cache:'no-store'}))
    expect((request.mock.calls[0] as unknown[])[1]).not.toHaveProperty('headers')
  })
  it('does not request a file for a verified code-only preview and rejects a mismatched cover',async()=>{
    const request=vi.fn()
    const backend=createBuildStudioFunction({sdkOnlyDev:config,token},request)
    sdk.execute.mockResolvedValue(completed({share:{...share,pngAvailable:false},imageUrl:null}))
    expect(await backend.readWithCover(discord,code)).toMatchObject({share:{pngAvailable:false}})
    sdk.execute.mockResolvedValue(completed({share,imageUrl:null}))
    await expect(backend.readWithCover(discord,code)).rejects.toThrow('cover unavailable')
    sdk.execute.mockResolvedValue(completed({share,imageUrl:imageUrl.replace('public-api.example','untrusted.example')}))
    await expect(backend.readWithCover(discord,code)).rejects.toThrow('Invalid published image address')
    expect(request).not.toHaveBeenCalled()
  })
  it('resolves short codes case-insensitively but validates the exact stored image ID and legacy spelling',async()=>{
    const storedCode='AbC123',storedShare={...share,code:storedCode}
    const storedImage=imageUrl.replace('/'+code+'/view','/'+storedCode+'/view')
    sdk.execute.mockImplementation(async(_id,_body,_async,_path,method)=>method==='GET'?completed({url:storedImage}):completed({share:storedShare}))
    const request=vi.fn(async()=>new Response(png,{headers:{'Content-Type':'image/png'}}))
    const backend=createBuildStudioFunction({sdkOnlyDev:config,token},request)
    expect((await backend.read(discord,'abc123')).code).toBe(storedCode)
    expect(await backend.cover('ABC123',discord)).toEqual(png)
    expect(request).toHaveBeenCalledExactlyOnceWith(storedImage,expect.objectContaining({redirect:'error'}))
    expect(sdk.execute.mock.calls.some(([,_,__,path,method])=>path==='/s/'+storedCode+'/image-url'&&method==='GET')).toBe(true)
    sdk.execute.mockResolvedValue(completed({share:{...share,code:'AbC123xyz456'}}))
    await expect(backend.read(discord,'ABC123XYZ456')).rejects.toThrow('Build unavailable')
  })
  it.each([imageUrl.replace('public-api.example','untrusted.example'),imageUrl.replace('/build-studio-dev-png/','/build-studio-prod-png/'),imageUrl.replace('project=dev-project','project=production'),imageUrl+'&other=1'])('rejects unconfigured image addresses before a file request',async url=>{
    sdk.execute.mockImplementation(async(_id,_body,_async,_path,method)=>method==='GET'?completed({url}):completed({share}))
    const request=vi.fn()
    await expect(createBuildStudioFunction({sdkOnlyDev:config,token},request).cover(code,discord)).rejects.toThrow('Invalid published image address')
    expect(request).not.toHaveBeenCalled()
  })
  it('blocks an SDK media read without an invoking owner and a revocation during the file fetch',async()=>{
    sdk.execute.mockImplementation(async(_id,_body,_async,_path,method)=>method==='GET'?completed({url:imageUrl}):completed({share}))
    const request=vi.fn(async()=>{sdk.execute.mockResolvedValue(completed({error:'missing'},404));return new Response(png,{headers:{'Content-Type':'image/png'}})})
    const backend=createBuildStudioFunction({sdkOnlyDev:config,token},request)
    await expect(backend.cover(code)).rejects.toThrow('unavailable')
    expect(sdk.execute).not.toHaveBeenCalled()
    await expect(backend.cover(code,discord)).rejects.toThrow('request failed')
    expect(request).toHaveBeenCalledOnce()
  })
})


describe('production SDK transport mode',()=>{
  const prod={endpoint:config.endpoint,publicStorageEndpoint:config.publicStorageEndpoint,functionId:'build-studio-prod-links' as const,projectId:'prod-project'}
  const prodImage=imageUrl.replace('/build-studio-dev-png/','/build-studio-prod-png/').replace('project=dev-project','project=prod-project')
  it('uses anonymous execution for the exact production Function with independent owner-scoped bot bearer',async()=>{
    sdk.execute.mockResolvedValue(completed({share,imageUrl:prodImage}))
    const request=vi.fn(async()=>new Response(png,{headers:{'Content-Type':'image/png'}}))
    const backend=createBuildStudioFunction({sdkOnlyProd:prod,token},request)
    expect(await backend.readWithCover(discord,'abc123')).toEqual({share,png})
    expect(sdk.session).not.toHaveBeenCalled()
    expect(sdk.account).not.toHaveBeenCalled()
    expect(sdk.execute).toHaveBeenCalledExactlyOnceWith('build-studio-prod-links',JSON.stringify({action:'bot-preview',discordUserId:discord,code:'abc123'}),false,'/','POST',{authorization:'Bearer '+token})
    expect(request).toHaveBeenCalledExactlyOnceWith(prodImage,expect.objectContaining({redirect:'error',cache:'no-store'}))
    expect((request.mock.calls[0] as unknown[])[1]).not.toHaveProperty('headers')
    expect(()=>createStudioProdExecutionTransport(prod,token).command({action:'list'})).toThrow('restricted to bot')
  })
  it('uses the strict legacy owner-authorized preview shape, exact URL and fresh owner read after bytes',async()=>{
    sdk.execute.mockImplementation(async(_id,_body,_async,path,method)=>method==='GET'?completed({url:prodImage}):completed({share}))
    const request=vi.fn(async()=>new Response(png,{headers:{'Content-Type':'image/png'}}))
    const backend=createBuildStudioFunction({sdkOnlyProd:prod,token},request)
    expect(await backend.readWithCover(discord,'abc123')).toEqual({share,png})
    expect(sdk.execute.mock.calls.map(([,body,,path,method])=>({action:body?JSON.parse(body).action:null,path,method}))).toEqual([
      {action:'bot-preview',path:'/',method:'POST'},{action:null,path:'/s/'+code+'/image-url',method:'GET'},{action:'bot-read',path:'/',method:'POST'},
    ])
    expect(sdk.execute.mock.calls.filter(([,body])=>body).every(([,body])=>JSON.parse(body).discordUserId===discord)).toBe(true)
    expect(request).toHaveBeenCalledExactlyOnceWith(prodImage,expect.objectContaining({redirect:'error',cache:'no-store'}))
    expect(request.mock.invocationCallOrder[0]).toBeLessThan(sdk.execute.mock.invocationCallOrder[2])
  })
  it('uses a strict legacy code-only owner response without a file request',async()=>{
    const noCover={...share,pngAvailable:false}
    sdk.execute.mockResolvedValue(completed({share:noCover}))
    const request=vi.fn()
    expect(await createBuildStudioFunction({sdkOnlyProd:prod,token},request).readWithCover(discord,code)).toEqual({share:noCover,png:undefined})
    expect(sdk.execute).toHaveBeenCalledOnce();expect(request).not.toHaveBeenCalled()
  })
  it.each([
    completed({share},401),completed({share},404),completed({share,imageUrl:42}),completed({share,imageUrl:null}),
    completed({share:{...share,code:'DEF456'}}),completed({share:{...share,expiresAt:'2000-01-01T00:00:00Z'}}),completed({share,unexpected:true}),
  ])('rejects unauthorized or malformed legacy/combined preview without public fallback',async response=>{
    sdk.execute.mockResolvedValue(response)
    const request=vi.fn()
    await expect(createBuildStudioFunction({sdkOnlyProd:prod,token},request).readWithCover(discord,code)).rejects.toThrow()
    expect(sdk.execute).toHaveBeenCalledOnce()
    expect(request).not.toHaveBeenCalled()
  })
  it('never exposes legacy bytes after the owner recheck fails or publication is replaced',async()=>{
    for(const changed of [completed({error:'missing'},404),completed({share:{...share,publishedAt:'2026-12-31T00:00:00Z'}})]){
      sdk.execute.mockReset().mockResolvedValueOnce(completed({share})).mockResolvedValueOnce(completed({url:prodImage})).mockResolvedValueOnce(changed)
      const request=vi.fn(async()=>new Response(png,{headers:{'Content-Type':'image/png'}}))
      await expect(createBuildStudioFunction({sdkOnlyProd:prod,token},request).readWithCover(discord,code)).rejects.toThrow()
      expect(request).toHaveBeenCalledOnce()
      expect(sdk.execute).toHaveBeenCalledTimes(3)
    }
  })
  it('rejects Dev Function, guest/session credentials, missing bearer and dual transports; forwards provider401 without bypass',async()=>{
    expect(()=>createStudioProdExecutionTransport({...prod,functionId:'build-studio-dev-links' as never},token)).toThrow('Invalid isolated')
    expect(()=>createStudioProdExecutionTransport({...prod,guestExecutionTestOnly:true as never},token)).toThrow('Invalid isolated')
    expect(()=>createStudioProdExecutionTransport({...prod,session:'forbidden-service-session'.repeat(2) as never},token)).toThrow('Invalid isolated')
    expect(()=>createStudioProdExecutionTransport({...prod,serviceUserId:'forbidden-service' as never},token)).toThrow('Invalid isolated')
    expect(()=>createStudioProdExecutionTransport(prod,'short')).toThrow('Invalid isolated')
    expect(()=>createBuildStudioFunction({sdkOnlyDev:config,sdkOnlyProd:prod,token})).toThrow('exactly one')
    expect(()=>createBuildStudioFunction({sdkOnlyProd:prod,functionUrl:'https://direct.example',token})).toThrow('exactly one')
    expect(sdk.execute).not.toHaveBeenCalled()
    sdk.execute.mockResolvedValue(completed({error:'Unauthorized'},401))
    await expect(createBuildStudioFunction({sdkOnlyProd:prod,token}).owner(discord)).rejects.toThrow('request failed')
    expect(sdk.execute).toHaveBeenCalledExactlyOnceWith('build-studio-prod-links',JSON.stringify({action:'bot-owner',discordUserId:discord}),false,'/','POST',{authorization:'Bearer '+token})
    expect(sdk.session).not.toHaveBeenCalled()
    expect(sdk.account).not.toHaveBeenCalled()
  })
  it.each([prodImage.replace('/build-studio-prod-png/','/build-studio-dev-png/'),prodImage.replace('project=prod-project','project=dev-project'),prodImage.replace('public-api.example','dev-api.example')])('rejects cross-environment PNG URL before fetching',async url=>{
    sdk.execute.mockResolvedValue(completed({share,imageUrl:url}))
    const request=vi.fn()
    await expect(createBuildStudioFunction({sdkOnlyProd:prod,token},request).readWithCover(discord,code)).rejects.toThrow('Invalid published image address')
    expect(request).not.toHaveBeenCalled()
  })
})

describe('public build comparison source retrieval',()=>{
  it('uses only the public GET resolver and exact stored file token, never owner POST commands',async()=>{
    const storedCode='AbC123',storedShare={...share,code:storedCode}
    const storedImage=imageUrl.replace('/'+code+'/view','/'+storedCode+'/view')
    sdk.execute.mockImplementation(async(_id,_body,_async,path)=>path.endsWith('/image-url')?completed({url:storedImage}):completed({share:storedShare}))
    const request=vi.fn(async()=>new Response(png,{headers:{'Content-Type':'image/png'}}))
    const backend=createBuildStudioFunction({sdkOnlyDev:config,token},request)
    expect(await backend.readPublicWithCover('abc123')).toEqual({share:storedShare,png})
    expect(sdk.execute.mock.calls.map(([,body,,path,method])=>({body,path,method}))).toEqual([
      {body:'',path:'/s/abc123',method:'GET'},
      {body:'',path:'/s/'+storedCode+'/image-url',method:'GET'},
      {body:'',path:'/s/'+storedCode,method:'GET'},
    ])
    expect(request).toHaveBeenCalledExactlyOnceWith(storedImage,expect.objectContaining({redirect:'error',cache:'no-store'}))
    expect((request.mock.calls[0] as unknown[])[1]).not.toHaveProperty('headers')
  })
  it('uses only direct public GETs for public Function publications without SDK or bearer headers',async()=>{
    const base='https://share.example/functions/build/'
    const request=vi.fn(async(url:RequestInfo|URL)=>String(url).endsWith('.png')?new Response(png,{headers:{'Content-Type':'image/png'}}):Response.json({share}))
    expect(await createBuildStudioFunction({functionUrl:base,token},request).readPublicWithCover('abc123')).toEqual({share,png})
    expect(request.mock.calls.map(([url])=>String(url))).toEqual([base+'s/abc123',base+'s/'+code+'.png',base+'s/'+code])
    expect(request.mock.calls.every(call=>(call as unknown[])[1]&& !('headers' in ((call as unknown[])[1] as object)))).toBe(true)
    expect(sdk.execute).not.toHaveBeenCalled()
  })
  it('does not fetch an image for a code-only public publication',async()=>{
    const noCover={...share,pngAvailable:false}
    sdk.execute.mockResolvedValue(completed({share:noCover}))
    const request=vi.fn()
    expect(await createBuildStudioFunction({sdkOnlyDev:config,token},request).readPublicWithCover(code)).toEqual({share:noCover,png:undefined})
    expect(sdk.execute).toHaveBeenCalledTimes(1)
    expect(request).not.toHaveBeenCalled()
  })
  it.each([{code:'../owner'}, {code:'!ABC123'}, {code:'12345'}, {code:'ABCDEFGHIJKLM'}])('rejects invalid references before any transport $code',async({code})=>{
    const request=vi.fn()
    await expect(createBuildStudioFunction({sdkOnlyDev:config,token},request).readPublicWithCover(code)).rejects.toThrow()
    expect(sdk.execute).not.toHaveBeenCalled();expect(request).not.toHaveBeenCalled()
  })
  it.each([{...share,code:'XYZ789'}, {...share,code:'AbC123xyz456'}, {...share,expiresAt:'2000-01-01T00:00:00Z'}, {...share,ownerId:'should-never-be-exposed'}])('rejects wrong exact code, expired or private response shape',async invalid=>{
    sdk.execute.mockResolvedValue(completed({share:invalid}))
    const request=vi.fn()
    const supplied=invalid.code.length===12?'ABC123XYZ456':code
    await expect(createBuildStudioFunction({sdkOnlyDev:config,token},request).readPublicWithCover(supplied)).rejects.toThrow('Build unavailable')
    expect(request).not.toHaveBeenCalled()
  })
  it.each([imageUrl.replace('public-api.example','untrusted.example'),imageUrl.replace('/'+code+'/view','/abc123/view'),imageUrl.replace('project=dev-project','project=production'),imageUrl+'&token='+'b'.repeat(40)])('rejects non-exact token URL without fetching',async url=>{
    sdk.execute.mockImplementation(async(_id,_body,_async,path)=>path.endsWith('/image-url')?completed({url}):completed({share}))
    const request=vi.fn()
    await expect(createBuildStudioFunction({sdkOnlyDev:config,token},request).readPublicWithCover(code)).rejects.toThrow('Invalid published image address')
    expect(request).not.toHaveBeenCalled()
  })
  it.each(['missing','token revoked','expired','changed'] as const)('rejects stale public cover after file retrieval: %s',async failure=>{
    sdk.execute.mockResolvedValueOnce(completed({share})).mockResolvedValueOnce(completed({url:imageUrl}))
    if(failure==='missing')sdk.execute.mockResolvedValueOnce(completed({error:'missing'},404))
    else if(failure==='token revoked')sdk.execute.mockResolvedValueOnce(completed({share:{...share,pngAvailable:false}}))
    else if(failure==='expired')sdk.execute.mockResolvedValueOnce(completed({share:{...share,expiresAt:'2000-01-01T00:00:00Z'}}))
    else sdk.execute.mockResolvedValueOnce(completed({share:{...share,publishedAt:'2026-12-31T00:00:00Z'}}))
    const request=vi.fn(async()=>new Response(png,{headers:{'Content-Type':'image/png'}}))
    await expect(createBuildStudioFunction({sdkOnlyDev:config,token},request).readPublicWithCover(code)).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(1)
  })
  it.each(['other content','invalid signature','oversized bytes','oversized dimensions'] as const)('rejects invalid public PNG bounds: %s',async failure=>{
    sdk.execute.mockResolvedValueOnce(completed({share})).mockResolvedValueOnce(completed({url:imageUrl}))
    let body=Buffer.from(png)
    if(failure==='invalid signature')body[0]=0
    if(failure==='oversized bytes')body=Buffer.alloc(BUILD_STUDIO_MAX_PNG_BYTES+1)
    if(failure==='oversized dimensions')body.writeUInt32BE(0xffffffff,16)
    const request=vi.fn(async()=>new Response(body,{headers:{'Content-Type':failure==='other content'?'text/plain':'image/png'}}))
    await expect(createBuildStudioFunction({sdkOnlyDev:config,token},request).readPublicWithCover(code)).rejects.toThrow()
    expect(sdk.execute).toHaveBeenCalledTimes(2)
  })
})
