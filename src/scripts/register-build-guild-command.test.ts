import { describe, expect, it, vi } from 'vitest'
import { registerBuildGuildCommands, registerBuildGlobalCommand } from './register-build-guild-command'
import type { REST } from 'discord.js'
const app='100000000000000001', a='100000000000000002', b='100000000000000003'
const existing={id:'other',name:'other',type:1,description:'Keep',options:[]}
const desired={name:'build',type:1,description:'Create a collage',options:[]}
function harness() {
  const commands=new Map([[a,[existing]],[b,[existing]]])
  const globals=[existing]
  const get=vi.fn(async (route:string)=>{
    if(route==='/users/@me')return {id:app,bot:true}
    if(route.endsWith('/'+app+'/commands'))return [...globals]
    const guild=route.split('/').at(-2)!
    return [...(commands.get(guild)??[])]
  })
  const post=vi.fn(async (route:string)=>{
    const guild=route.split('/').at(-2)!
    const item={...desired,id:'build-'+guild}
    commands.get(guild)!.push(item)
    return item
  })
  const patch=vi.fn(async (route:string)=>{
    const guild=route.split('/').at(-3)!
    const id=route.split('/').at(-1)!
    const item={...desired,id}
    commands.set(guild,commands.get(guild)!.map(value=>value.id===id?item:value))
    return item
  })
  return {commands,globals,get,post,patch,rest:{ get,post,patch } as unknown as Pick<REST,'get'|'post'|'patch'>}
}
describe('scoped Build Studio registration',()=>{
  it('creates only /build in allowed guilds, preserves others and becomes a no-op',async()=>{
    const h=harness()
    await registerBuildGuildCommands(h.rest,app,[a,b],desired)
    expect(h.post).toHaveBeenCalledTimes(2)
    expect(h.patch).not.toHaveBeenCalled()
    expect(h.commands.get(a)).toContainEqual(existing)
    expect(h.globals).toEqual([existing])
    await registerBuildGuildCommands(h.rest,app,[a,b],desired)
    expect(h.post).toHaveBeenCalledTimes(2)
    expect(h.patch).not.toHaveBeenCalled()
  })
  it('updates existing target only, refuses global conflicts and invalid/empty allowlists',async()=>{
    const h=harness()
    h.commands.get(a)!.push({...desired,id:'old',description:'Old'})
    await registerBuildGuildCommands(h.rest,app,[a],desired)
    expect(h.patch).toHaveBeenCalledTimes(1)
    expect(h.post).not.toHaveBeenCalled()
    expect(h.commands.get(a)).toContainEqual(existing)
    h.globals.push({...desired,id:'global-build'})
    await expect(registerBuildGuildCommands(h.rest,app,[a],desired)).rejects.toThrow(/global/)
    await expect(registerBuildGuildCommands(h.rest,app,[],desired)).rejects.toThrow(/scoped/)
    expect(h.patch).toHaveBeenCalledTimes(1)
  })
})


describe('production global Build Studio promotion',()=>{
  it('registers global before removing only the two legacy guild overrides and is idempotent',async()=>{
    const h=harness()
    const old={...desired,id:'old-build'}
    h.commands.get(a)!.push(old); h.commands.get(b)!.push(old)
    const create=vi.fn(async (route:string,{body}:{body:object})=>{
      expect(route).toBe('/applications/'+app+'/commands')
      const value={...desired,...body,id:'global-build'}
      h.globals.push(value)
      return value
    })
    const remove=vi.fn(async (route:string)=>{
      expect(h.globals).toContainEqual({...desired,id:'global-build',contexts:[0],integration_types:[0]})
      const guild=route.split('/').at(-3)!
      expect(route.endsWith('/old-build')).toBe(true)
      h.commands.set(guild,h.commands.get(guild)!.filter(value=>value.id!==old.id))
    })
    const rest={...h.rest,post:create,delete:remove} as unknown as Parameters<typeof registerBuildGlobalCommand>[0]
    await registerBuildGlobalCommand(rest,app,[a,b],desired)
    expect(h.globals).toContainEqual(existing)
    expect(h.commands.get(a)).toEqual([existing])
    expect(h.commands.get(b)).toEqual([existing])
    expect(create).toHaveBeenCalledOnce()
    expect(remove).toHaveBeenCalledTimes(2)
    await registerBuildGlobalCommand(rest,app,[a,b],desired)
    expect(create).toHaveBeenCalledOnce()
    expect(remove).toHaveBeenCalledTimes(2)
  })
  it('does not delete legacy commands when global readback fails',async()=>{
    const h=harness()
    h.commands.get(a)!.push({...desired,id:'old-build'})
    const remove=vi.fn(),create=vi.fn(async()=>({id:'global-build'}))
    const rest={...h.rest,post:create,delete:remove} as unknown as Parameters<typeof registerBuildGlobalCommand>[0]
    await expect(registerBuildGlobalCommand(rest,app,[a],desired)).rejects.toThrow(/readback/)
    expect(remove).not.toHaveBeenCalled()
  })
})
