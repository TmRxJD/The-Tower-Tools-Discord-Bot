import { describe, expect, it, vi } from 'vitest'
import type { Attachment } from 'discord.js'
import { readBuildExportAttachment } from './build-studio-adapter-source'
const cdn = 'https://cdn.discordapp.com/'
const path = '123456789012345678/987654321098765432/tool_export.json?ex=abc&is=def&hm=ghi'
const attachment = (url:string,size=2) => ({url,size}) as Attachment
describe('Discord build export attachment', () => {
  it.each(['attachments','ephemeral-attachments'])('downloads validated Discord %s with no redirect',async family=>{
    const request=vi.fn(async()=>new Response('{}'))
    const url=cdn+family+'/'+path
    expect((await readBuildExportAttachment(attachment(url),request as typeof fetch)).toString()).toBe('{}')
    expect(request).toHaveBeenCalledWith(new URL(url),expect.objectContaining({redirect:'error'}))
  })
  it.each(['https://media.discordapp.net/ephemeral-attachments/'+path,'https://cdn.discordapp.com.evil.test/attachments/'+path,'http://cdn.discordapp.com/attachments/'+path,cdn+'elsewhere/'+path,cdn+'ephemeral-attachments/not-a-snowflake/987654321098765432/tool_export.json',cdn+'attachments/'+path+'#x',cdn+'attachments/123456789012345678/987654321098765432/a/b',cdn+'attachments/123456789012345678/987654321098765432/a%2fb'])('rejects unrelated URL without making a request',async url=>{
    const request=vi.fn()
    await expect(readBuildExportAttachment(attachment(url),request as typeof fetch)).rejects.toHaveProperty('category','attachment-address')
    expect(request).not.toHaveBeenCalled()
  })
  it('separates oversized attachment and download failure without exposing signed URL',async()=>{
    const request=vi.fn(async()=>{throw new Error(cdn+'ephemeral-attachments/'+path)})
    await expect(readBuildExportAttachment(attachment(cdn+'ephemeral-attachments/'+path,10*1024*1024+1),request as typeof fetch)).rejects.toHaveProperty('category','attachment-size')
    expect(request).not.toHaveBeenCalled()
    const error=await readBuildExportAttachment(attachment(cdn+'ephemeral-attachments/'+path),request as typeof fetch).catch(e=>e)
    expect(error.category).toBe('attachment-download')
    expect(error.message).not.toContain('hm=')
  })
})
