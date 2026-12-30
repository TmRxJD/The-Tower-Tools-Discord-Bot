import assert from 'node:assert/strict'
import{readFileSync,realpathSync}from'node:fs'
import{createHash}from'node:crypto'
import{resolve,relative,isAbsolute}from'node:path'
import{createRequire}from'node:module'
const expected='sha512-es4WXx6yDaeb4Z1PQiuAQrBkqso/XZnZhA9gESu06WkF9wBJUuChpKhVh9JZ56rOWuHtpnWtbYRFYELZsrzQBw=='
const manifest=JSON.parse(readFileSync('package.json','utf8'))
assert.equal(manifest.dependencies['@tmrxjd/platform'],'0.2.12')
assert.equal(manifest.dependencies.thetowersdk,'0.14.4')
const response=await fetch('https://registry.npmjs.org/@tmrxjd%2fplatform/0.2.12',{signal:AbortSignal.timeout(15000)})
assert.equal(response.status,200)
const metadata=await response.json()
assert.equal(metadata.dist.integrity,expected)
if(process.argv.includes('--installed')){
 const require=createRequire(new URL('../package.json',import.meta.url))
 const root=realpathSync(resolve('node_modules/@tmrxjd/platform'))
 const nodeModules=realpathSync(resolve('node_modules'))
 const within=(parent,child)=>{const path=relative(parent,child);return Boolean(path)&&!path.startsWith('..')&&!isAbsolute(path)}
 assert(within(nodeModules,root),'Platform must resolve within this runner node_modules')
 assert.equal(JSON.parse(readFileSync(resolve(root,'package.json'),'utf8')).version,'0.2.12')
 const pins={
  '@tmrxjd/platform/tools/build-studio':'02a5fff8098959b15f0afaa67e86bd32afdac0925e20a3d0fdda040e65c9fb81',
  '@tmrxjd/platform/build-studio/browser':'ddaba5b1c1cc0fa754b2841bcca62c5ab297b3a2b21b4bb1dbcb3f0996e69bb0',
  '@tmrxjd/platform/build-studio/browser/style.css':'e70692f3de692e6b72f92369721dad3e573d002babd859a0801999469d07b0e4',
  '@tmrxjd/platform/build-studio/renderer':'eda658d731059104eb517fa677ea5026c04895faf6a6faa222128f6c0ccd9e93',
 }
 for(const[name,hash]of Object.entries(pins)){
  const resolved=realpathSync(require.resolve(name))
  assert(within(root,resolved),'Platform export must resolve within the pinned package')
  assert.equal(createHash('sha256').update(readFileSync(resolved)).digest('hex'),hash)
 }
 assert.equal(createHash('sha256').update(readFileSync(resolve(root,'scripts/build-studio-installed-renderer.mjs'))).digest('hex'),'4d3152ff0f9bc744e93c7293528310afaae8fe28aff6e5299ec784263a1fcb52')
 const{createStudioDraft}=require('@tmrxjd/platform/tools/build-studio')
 assert.equal(typeof createStudioDraft,'function')
}
console.log('Exact approved Platform 0.2.12 registry/artifact contract verified; no bot login or deployment.')
