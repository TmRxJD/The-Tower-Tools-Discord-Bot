import {describe,it,expect} from 'vitest'
import {buildStudioDiscordMedia,buildStudioDiscordAttachmentBudget} from './build-studio-adapter'
const png=(bytes:number)=>{const result=Buffer.alloc(bytes);result.set([137,80,78,71,13,10,26,10]);return result}
const cover=png(68),native=png(2_147_242)
const image={boardId:'main',png:cover,nativePng:native}
const attachment=(value:ReturnType<typeof buildStudioDiscordMedia>,index=0)=>value.files[index].attachment

describe('native Discord delivery',()=>{
 it('uses actual interaction limit and reuses native bytes on repeated preview/share',()=>{
  const limit=20*1024*1024
  expect(Buffer.from(attachment(buildStudioDiscordMedia([image],limit)) as Uint8Array).equals(native)).toBe(true)
  expect(Buffer.from(attachment(buildStudioDiscordMedia([image],limit)) as Uint8Array).equals(native)).toBe(true)
  expect(image.png).toEqual(cover)
 })
 it('keeps legacy saved cover, absent native, invalid native and oversized native compatible',()=>{
  for(const candidate of [{boardId:'saved',png:cover},{...image,nativePng:png(1_500_001)},{...image,nativePng:Buffer.from('bad')}]){
   expect(attachment(buildStudioDiscordMedia([candidate],1_500_000))).toEqual(cover)
  }
 })
 it('bounds the whole multipart request and fails closed when even covers cannot fit',()=>{
  const result=buildStudioDiscordMedia([image,{...image,boardId:'second'}],3_000_000)
  expect(Buffer.from(attachment(result) as Uint8Array).equals(native)).toBe(true);expect(attachment(result,1)).toEqual(cover)
  expect(()=>buildStudioDiscordMedia([image],100)).toThrow(/budget/)
  expect(()=>buildStudioDiscordMedia([image],0)).toThrow(/budget/)
  expect(buildStudioDiscordAttachmentBudget()).toEqual({fileBytes:8*1024*1024,totalBytes:8*1024*1024-65536})
 })
})
