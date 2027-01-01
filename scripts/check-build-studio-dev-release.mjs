import assert from 'node:assert/strict'
import{readFileSync,realpathSync}from'node:fs'
import{createHash}from'node:crypto'
import{resolve,relative,isAbsolute}from'node:path'
import{createRequire}from'node:module'
const expected='sha512-QskENZoQ2jSejFN1VR8FP0myBQ6xEwSeLLNQsLFLgnjde69/2Zul5dEnsuZF5m58oUCdX2Dzt+CNfjeqCltpTA=='
const manifest=JSON.parse(readFileSync('package.json','utf8'))
assert.equal(manifest.dependencies['@tmrxjd/platform'],'0.2.21')
assert.equal(manifest.dependencies.thetowersdk,'0.14.5')
const response=await fetch('https://registry.npmjs.org/@tmrxjd%2fplatform/0.2.21',{signal:AbortSignal.timeout(15000)})
assert.equal(response.status,200)
const metadata=await response.json()
assert.equal(metadata.dist.integrity,expected)
if(process.argv.includes('--installed')){
 const require=createRequire(new URL('../package.json',import.meta.url))
 const root=realpathSync(resolve('node_modules/@tmrxjd/platform'))
 const nodeModules=realpathSync(resolve('node_modules'))
 const within=(parent,child)=>{const path=relative(parent,child);return Boolean(path)&&!path.startsWith('..')&&!isAbsolute(path)}
 assert(within(nodeModules,root),'Platform must resolve within this runner node_modules')
 assert.equal(JSON.parse(readFileSync(resolve(root,'package.json'),'utf8')).version,'0.2.21')
 const pins={
  '@tmrxjd/platform/tools/build-studio':'95688dd121b30e318d48e5baf2751bb06f693cf238f62046d12d61cf6fddcb01',
  '@tmrxjd/platform/build-studio/browser':'c620cb0329d01096a139b3947138d264a6221c15174f696f424b7ad93f14921a',
  '@tmrxjd/platform/build-studio/browser/style.css':'4b81d1ace0a7623f141b69e9f2c1e578e4c100e28c2eb0a361b35cc5272420a1',
  '@tmrxjd/platform/build-studio/renderer':'47f724b4037077c5a835046ee8be2ed91c836347047af572f924c3c0f6431188',
 }
 for(const[name,hash]of Object.entries(pins)){
  const resolved=realpathSync(require.resolve(name))
  assert(within(root,resolved),'Platform export must resolve within the pinned package')
  assert.equal(createHash('sha256').update(readFileSync(resolved)).digest('hex'),hash)
 }
 assert.equal(createHash('sha256').update(readFileSync(resolve(root,'scripts/build-studio-installed-renderer.mjs'))).digest('hex'),'4d3152ff0f9bc744e93c7293528310afaae8fe28aff6e5299ec784263a1fcb52')
 assert.equal(createHash('sha256').update(readFileSync(resolve(root,'scripts/build-studio-renderer-launcher.mjs'))).digest('hex'),'07395a22b10e50f03297660b9b8379a818017693f983a84bc1de4b62ce3d4b4a')
 for(const [name,hash] of Object.entries({
  'dist/tools/build-studio/build-studio-surfaces.js':'c714ac04ed17bf184e68bb29e0048580068bc4c49e028243273d089939d91376',
  'dist/tools/build-studio/build-studio-snapshot.js':'344baa2958c3ab2f5a522b287b76203331f17f2a462ee0932ab8fb90ab646252',
  'dist/tools/build-studio/build-studio-draft.js':'869093f904fe9094a645e7e2af876cf6ea8d1a414350802cb55791a4002e51d4',
  'dist/tools/build-studio/build-studio-reference.js':'4c3685d2a464e81e148aea9b32a324a86591dd37c6a70633b5992869f414739c',
  'dist/tools/build-studio/build-studio-service.js':'f33e3a5eb05c1d23ead3596f84b493a58f8479da10f14e16a53883001b13a633',
  'dist/tools/build-studio/build-studio-comparison.js':'5f4bb602a2a37793f01cbf9e70aaec21995176b415a2f56bf5f8d57d447bb88d',
  'dist/tools/tools-catalog.js':'2cf2b19615a3e8852ebe77064969bf16484b0cba013eadbcd148d7e61bb7843a',
 }))assert.equal(createHash('sha256').update(readFileSync(resolve(root,name))).digest('hex'),hash)
 const{buildStudioComparisonPoster,createStudioDraft,createStudioDraftFromSnapshot,studioSetAppearance,buildStudioBotPreviewResponseSchema,BUILD_STUDIO_MAX_BOT_PREVIEW_RESPONSE_BYTES,normalizeBuildStudioCode,buildStudioCodesEqual,selectStudioAttachmentImages,copyStudioRenderedBoards}=require('@tmrxjd/platform/tools/build-studio')
 assert.equal(typeof selectStudioAttachmentImages,'function')
 assert.equal(typeof copyStudioRenderedBoards,'function')
 assert.equal(typeof buildStudioComparisonPoster,'function')
 assert.equal(typeof createStudioDraft,'function')
 assert.equal(typeof createStudioDraftFromSnapshot,'function')
 assert.equal(typeof studioSetAppearance,'function')
 assert.equal(typeof buildStudioBotPreviewResponseSchema.parse,'function')
 assert.equal(BUILD_STUDIO_MAX_BOT_PREVIEW_RESPONSE_BYTES,268288)
 assert.equal(normalizeBuildStudioCode('aBc123'),'ABC123')
 assert.equal(buildStudioCodesEqual('abc123','ABC123'),true)
}
console.log('Exact approved Platform 0.2.21 registry/artifact contract verified; no bot login or deployment.')
