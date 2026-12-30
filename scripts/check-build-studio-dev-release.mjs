import assert from 'node:assert/strict'
import{readFileSync,existsSync}from'node:fs'
import{createRequire}from'node:module'
const expected='sha512-yd8HWe/Kbw46Lr/dVus5AdzV0/BYHbc28WWq0UyolluCN2QMO4Tg4xS0mziFN6wl7GyD6EoQTQ0e472jbXrEWA=='
const manifest=JSON.parse(readFileSync('package.json','utf8'))
assert.equal(manifest.dependencies['@tmrxjd/platform'],'0.2.10')
assert.equal(manifest.dependencies.thetowersdk,'0.14.4')
const response=await fetch('https://registry.npmjs.org/@tmrxjd%2fplatform/0.2.10',{signal:AbortSignal.timeout(15000)})
assert.equal(response.status,200)
const metadata=await response.json()
assert.equal(metadata.dist.integrity,expected)
if(process.argv.includes('--installed')){
 const require=createRequire(new URL('../package.json',import.meta.url))
 for(const name of ['@tmrxjd/platform/tools/build-studio','@tmrxjd/platform/build-studio/browser','@tmrxjd/platform/build-studio/browser/style.css','@tmrxjd/platform/build-studio/renderer'])assert(existsSync(require.resolve(name)))
 const{createStudioDraft}=require('@tmrxjd/platform/tools/build-studio')
 assert.equal(typeof createStudioDraft,'function')
}
console.log('Exact approved Platform 0.2.10 registry/artifact contract verified; no bot login or deployment.')
