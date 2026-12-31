import assert from 'node:assert/strict'
import{readFileSync,realpathSync}from'node:fs'
import{createHash}from'node:crypto'
import{resolve,relative,isAbsolute}from'node:path'
import{createRequire}from'node:module'
const expected='sha512-EKTqF/K6Ig2tfnUllTPIrRdUVCnbkMUGqBKWbP5iiCrLG30rK5x4g5WGt9X9JCA0tNNpqwKzPJEZcNhbEGajeg=='
const manifest=JSON.parse(readFileSync('package.json','utf8'))
assert.equal(manifest.dependencies['@tmrxjd/platform'],'0.2.15')
assert.equal(manifest.dependencies.thetowersdk,'0.14.4')
const response=await fetch('https://registry.npmjs.org/@tmrxjd%2fplatform/0.2.15',{signal:AbortSignal.timeout(15000)})
assert.equal(response.status,200)
const metadata=await response.json()
assert.equal(metadata.dist.integrity,expected)
if(process.argv.includes('--installed')){
 const require=createRequire(new URL('../package.json',import.meta.url))
 const root=realpathSync(resolve('node_modules/@tmrxjd/platform'))
 const nodeModules=realpathSync(resolve('node_modules'))
 const within=(parent,child)=>{const path=relative(parent,child);return Boolean(path)&&!path.startsWith('..')&&!isAbsolute(path)}
 assert(within(nodeModules,root),'Platform must resolve within this runner node_modules')
 assert.equal(JSON.parse(readFileSync(resolve(root,'package.json'),'utf8')).version,'0.2.15')
 const pins={
  '@tmrxjd/platform/tools/build-studio':'02a5fff8098959b15f0afaa67e86bd32afdac0925e20a3d0fdda040e65c9fb81',
  '@tmrxjd/platform/build-studio/browser':'48976b5c21263be19fd6c29934163429dbe81a3076245649cd3e1276e7176b0a',
  '@tmrxjd/platform/build-studio/browser/style.css':'ad6d1180e7312ccdfda8f2f73a4a352eb16ef6cd36b69f3e4936ee4c17f8301f',
  '@tmrxjd/platform/build-studio/renderer':'bfbf3b2d75d5477fd9f81aafce41a489c0430fb04cf5dda174428b0e692f7b97',
 }
 for(const[name,hash]of Object.entries(pins)){
  const resolved=realpathSync(require.resolve(name))
  assert(within(root,resolved),'Platform export must resolve within the pinned package')
  assert.equal(createHash('sha256').update(readFileSync(resolved)).digest('hex'),hash)
 }
 assert.equal(createHash('sha256').update(readFileSync(resolve(root,'scripts/build-studio-installed-renderer.mjs'))).digest('hex'),'4d3152ff0f9bc744e93c7293528310afaae8fe28aff6e5299ec784263a1fcb52')
 for(const [name,hash] of Object.entries({
  'dist/tools/build-studio/build-studio-surfaces.js':'c714ac04ed17bf184e68bb29e0048580068bc4c49e028243273d089939d91376',
  'dist/tools/build-studio/build-studio-snapshot.js':'bf6e48b21bf2534980d71de5452aeef77b95bf3edbc9c2596919f4c61d0484b3',
  'dist/tools/build-studio/build-studio-draft.js':'869093f904fe9094a645e7e2af876cf6ea8d1a414350802cb55791a4002e51d4',
  'dist/tools/build-studio/build-studio-reference.js':'4c3685d2a464e81e148aea9b32a324a86591dd37c6a70633b5992869f414739c',
  'dist/tools/build-studio/build-studio-service.js':'f33e3a5eb05c1d23ead3596f84b493a58f8479da10f14e16a53883001b13a633',
 }))assert.equal(createHash('sha256').update(readFileSync(resolve(root,name))).digest('hex'),hash)
 const{createStudioDraft,createStudioDraftFromSnapshot,studioSetAppearance,buildStudioBotPreviewResponseSchema,BUILD_STUDIO_MAX_BOT_PREVIEW_RESPONSE_BYTES,normalizeBuildStudioCode,buildStudioCodesEqual}=require('@tmrxjd/platform/tools/build-studio')
 assert.equal(typeof createStudioDraft,'function')
 assert.equal(typeof createStudioDraftFromSnapshot,'function')
 assert.equal(typeof studioSetAppearance,'function')
 assert.equal(typeof buildStudioBotPreviewResponseSchema.parse,'function')
 assert.equal(BUILD_STUDIO_MAX_BOT_PREVIEW_RESPONSE_BYTES,268288)
 assert.equal(normalizeBuildStudioCode('aBc123'),'ABC123')
 assert.equal(buildStudioCodesEqual('abc123','ABC123'),true)
}
console.log('Exact approved Platform 0.2.15 registry/artifact contract verified; no bot login or deployment.')
