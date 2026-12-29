import type { Attachment } from 'discord.js'

const LIMIT = 10 * 1024 * 1024

export async function readBuildExportAttachment(attachment: Attachment, request = fetch) {
  const url = new URL(attachment.url)
  if (url.origin !== 'https://cdn.discordapp.com' || !url.pathname.startsWith('/attachments/')
    || url.username || url.password || attachment.size > LIMIT) throw new Error('Choose an official tool export of 10 MiB or less.')
  const response = await request(url, { redirect: 'error', signal: AbortSignal.timeout(10_000) })
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > LIMIT)
    throw new Error('Could not read the tool export.')
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > LIMIT) throw new Error('Choose an official tool export of 10 MiB or less.')
      chunks.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return Buffer.concat(chunks, size)
}
