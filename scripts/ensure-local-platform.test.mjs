import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,copyFile,writeFile,readFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
async function fixture(version){
 const base=await mkdtemp(resolve('temp','platform-pin-')),root=join(base,'ToolsBot','bot'),local=join(base,'TrackerWebsite','the-tower-run-tracker','packages','platform')
 await mkdir(join(root,'scripts'),{recursive:true});await mkdir(join(root,'node_modules','@tmrxjd','platform'),{recursive:true});await mkdir(local,{recursive:true})
 await copyFile('scripts/ensure-local-platform.mjs',join(root,'scripts','ensure-local-platform.mjs'))
 await writeFile(join(root,'package.json'),JSON.stringify({dependencies:{'@tmrxjd/platform':'file:artifacts/tmrxjd-platform-0.2.9-buildstudio.20261229.1.tgz'}}))
 await writeFile(join(root,'node_modules','@tmrxjd','platform','package.json'),JSON.stringify({version}))
 return{root,run:()=>spawnSync(process.execPath,[join(root,'scripts','ensure-local-platform.mjs'),'ensure'],{cwd:root,encoding:'utf8',windowsHide:true,env:{...process.env,DEPLOYMENT_MODE:'dev'}})}
}
test('archive pin survives the normal Dev prebuild even when an unrelated local checkout exists',async()=>{
 await mkdir('temp',{recursive:true});const f=await fixture('0.2.9-buildstudio.20261229.1'),result=f.run()
 assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/pinned local archive active/)
 assert.equal(JSON.parse(await readFile(join(f.root,'node_modules','@tmrxjd','platform','package.json'),'utf8')).version,'0.2.9-buildstudio.20261229.1')
})
test('wrong installed archive fails without replacing or deleting it',async()=>{
 const f=await fixture('0.2.7'),result=f.run();assert.notEqual(result.status,0);assert.match(result.stderr,/exact pinned Platform archive/)
 assert.equal(JSON.parse(await readFile(join(f.root,'node_modules','@tmrxjd','platform','package.json'),'utf8')).version,'0.2.7')
})
