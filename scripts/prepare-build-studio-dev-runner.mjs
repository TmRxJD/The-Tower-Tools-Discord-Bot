import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {appendFileSync,existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import path from 'node:path'
const runner='JD-PC-ToolsBot-Dev-20261230', branch='refs/heads/platform-registry-check/build-studio-dev-20261230'
const repo='TmRxJD/The-Tower-Tools-Discord-Bot', home='D:/Actions/ToolsBot-Dev', source=home+'/website-assets'
const revision='51a549a8a02c96e5a9d91bdce7ed511efa72fcd9'
const norm=p=>path.resolve(p).replaceAll('\\','/').toLowerCase()
const root=realpathSync(process.cwd())
function git(args,dir=root){return execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim()}
assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.GITHUB_EVENT_NAME,'push');assert.equal(process.env.GITHUB_REPOSITORY,repo);assert.equal(process.env.GITHUB_REF,branch);assert.equal(process.env.RUNNER_NAME,runner);assert.equal(process.env.COMPUTERNAME?.toUpperCase(),'JD-PC');assert.match(process.env.GITHUB_SHA??'',/^[a-f0-9]{40}$/);assert.equal(git(['rev-parse','HEAD']),process.env.GITHUB_SHA);assert.ok(norm(root).startsWith(norm(home+'/_work')+'/'));assert.equal(norm(process.env.TOOLSBOT_ENV_DIR??''),norm(home+'/private'));assert.equal(process.env.DEPLOYMENT_MODE,'dev');assert.equal(process.env.BUILD_STUDIO_MODE,'dev')
assert.ok(existsSync(home+'/private/.env.dev'));for(const name of ['.env','.env.local','.env.prod','.env.prod.local'])assert.ok(!existsSync(home+'/private/'+name),'Unexpected private environment file')
assert.equal(git(['rev-parse','HEAD'],source),revision);git(['diff','--quiet','HEAD','--','packages/tower-assets/assets','src/assets'],source)
if(process.argv.includes('--preflight')){console.log('Exact pushed Dev revision, exclusive JD-PC runner, private source and mode verified.');process.exit(0)}
if(process.argv.includes('--wait')){
  const require=createRequire(path.join(root,'package.json')), {parse}=require('dotenv')
  const end=Date.now()+5*60_000
  console.log('PREPARED: canonical renderer and compiled exact revision ready; awaiting bounded Dev authorization.')
  while(Date.now()<end){
    const v=parse(readFileSync(home+'/private/.env.dev'))
    const until=Date.parse(v.BUILD_STUDIO_DEV_GUEST_UNTIL??'')
    if(v.BUILD_STUDIO_FUNCTION_TOKEN?.length>=32&&/^\d{17,20}$/.test(v.BUILD_STUDIO_DEV_TEST_DISCORD_ID??'')&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(v.BUILD_STUDIO_DEV_TEST_OWNER_ID??'')&&Number.isFinite(until)&&until-Date.now()>60_000&&until-Date.now()<=15*60_000){
      console.log('Bounded Dev acceptance handoff is ready.');process.exit(0)
    }
    await new Promise(resolve=>setTimeout(resolve,2000))
  }
  throw new Error('No valid bounded Dev authorization arrived; no Discord registration or login.')
}
assert.ok(process.argv.includes('--prepare'));assert.ok(process.env.GITHUB_ENV)
const require=createRequire(path.join(root,'package.json'))
const integrity=require('@tmrxjd/platform/build-studio/renderer-integrity'), {verifyRendererPackages,verifyRendererArtifact,sha256}=integrity
const packages=verifyRendererPackages(root,{registryOnly:true})
const artifactRoot=path.join(root,'.data','build-studio-renderer'),directory=packages.platform.version+'-'+process.env.GITHUB_SHA.slice(0,12)+'-'+process.env.GITHUB_RUN_ID+'-'+process.env.GITHUB_RUN_ATTEMPT
assert.match(directory,/^[A-Za-z0-9_.-]+$/);mkdirSync(artifactRoot,{recursive:true});const output=path.join(artifactRoot,directory),receipt=path.join(artifactRoot,'current.json');assert.ok(!existsSync(output)&&!existsSync(receipt))
execFileSync(process.execPath,[require.resolve('@tmrxjd/platform/build-studio/prepare-renderer'),root,output,source,revision],{stdio:'inherit'})
const manifestSha256=sha256(path.join(output,'renderer-static-manifest.json'))
const verified=verifyRendererArtifact(root,output,manifestSha256)
const {createStudioRenderer}=require(verified.module), renderer=createStudioRenderer({directory:verified.directory})
const image=await renderer.gameBackground('forest-of-cats')
const snapshot={schemaVersion:3,sdkVersion:packages.sdk.version,preset:'custom',theme:'graphite',sections:['labs'],missingSections:[],profile:{labs:{facts:[{id:'attack',title:'Attack',category:'Attack',rows:[{id:'damage',label:'Damage',value:12,level:12,max:100}]}]}},layout:{orientation:'landscape',detail:'full',graphicStyle:'game-infographic-v1',canvasWidth:640,order:['labs'],pins:[],variants:{},surface:'glass',glassOpacity:.82,background:{image,fit:'cover',dim:.45,x:.5,y:.5}}}
const prepared=await renderer.prepare(snapshot,[]),posters=await renderer.render(prepared,'AbC123',[])
assert.equal(posters.length,1);assert.equal(Buffer.from(posters[0].png).subarray(0,8).toString('hex'),'89504e470d0a1a0a')
writeFileSync(receipt,JSON.stringify({directory,manifestSha256})+'\n',{flag:'wx'})
const values={BUILD_STUDIO_RENDERER_MODULE:receipt,BUILD_STUDIO_RENDER_ORIGIN:'http://127.0.0.1/',BUILD_STUDIO_RENDER_ASSET_PATH:'/assets/canonical-studio.js',BUILD_STUDIO_DELIVERY_DIRECTORY:path.join(root,'.data','build-studio-dev-delivery'),BUILD_STUDIO_SDK_VERSION:packages.sdk.version}
appendFileSync(process.env.GITHUB_ENV,Object.entries(values).map(([k,v])=>k+'='+v).join('\n')+'\n')
console.log('Exact installed renderer and synthetic PNG verified; no Discord login.')
