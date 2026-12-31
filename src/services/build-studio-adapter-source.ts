import type { Attachment } from 'discord.js'

const LIMIT = 10 * 1024 * 1024
type ExportFailure = 'attachment-address' | 'attachment-size' | 'attachment-download'
export class BuildExportAttachmentError extends Error {
  constructor(readonly category: ExportFailure) { super('Could not read the tool export.'); this.name = 'BuildExportAttachmentError' }
}

export function isDiscordBuildExportUrl(url: URL): boolean {
  return url.origin === 'https://cdn.discordapp.com'
    && /^\/(?:attachments|ephemeral-attachments)\/\d{17,20}\/\d{17,20}\/[^/]+$/.test(url.pathname)
    && !/%(?:2f|5c|00)/i.test(url.pathname) && !url.username && !url.password && !url.hash
}

export async function readBuildExportAttachment(attachment: Attachment, request = fetch) {
  let url: URL
  try { url = new URL(attachment.url) } catch { throw new BuildExportAttachmentError('attachment-address') }
  if (!isDiscordBuildExportUrl(url)) throw new BuildExportAttachmentError('attachment-address')
  if (!Number.isFinite(attachment.size) || attachment.size <= 0 || attachment.size > LIMIT) throw new BuildExportAttachmentError('attachment-size')
  let response: Response
  try { response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) }) }
  catch { throw new BuildExportAttachmentError('attachment-download') }
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > LIMIT) {
    await response.body?.cancel().catch(() => {})
    throw new BuildExportAttachmentError('attachment-download')
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > LIMIT) throw new BuildExportAttachmentError('attachment-size')
      chunks.push(Buffer.from(value))
    }
  } catch (error) {
    if (error instanceof BuildExportAttachmentError) throw error
    throw new BuildExportAttachmentError('attachment-download')
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return Buffer.concat(chunks, size)
}
