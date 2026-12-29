import {
  BUILD_STUDIO_MAX_PNG_BYTES, BUILD_STUDIO_MAX_RESPONSE_BYTES, buildStudioShareAssetUrl,
  buildStudioBotOwnerResponseSchema, buildStudioReservationResponseSchema, buildStudioShareResponseSchema,
  type StudioPublicationBackend,
} from '@tmrxjd/platform/tools/build-studio'

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]

async function boundedBody(response: Response, limit: number): Promise<Buffer> {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => {})
    throw new Error('Build Studio request failed.')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, size)
      size += value.byteLength
      if (size > limit) throw new Error('Build Studio response exceeds its limit.')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function createBuildStudioFunction(input: { functionUrl: string; token: string }, request = fetch) {
  async function command(body: { action: string }, limit = BUILD_STUDIO_MAX_RESPONSE_BYTES): Promise<unknown> {
    const response = await request(input.functionUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: 'Bearer ' + input.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (response.status === 204) return undefined
    const bytes = await boundedBody(response, limit)
    return bytes.length ? JSON.parse(bytes.toString('utf8')) : undefined
  }

  return {
    command,
    async owner(discordUserId: string) {
      const body = { action: 'bot-owner', discordUserId }
      return buildStudioBotOwnerResponseSchema.parse(await command(body)).ownerId
    },
    async read(discordUserId: string, code: string) {
      const body = { action: 'bot-read', discordUserId, code }
      const { share } = buildStudioShareResponseSchema.parse(await command(body))
      if (share.code !== code || Date.parse(share.expiresAt) <= Date.now()) throw new Error('Build unavailable.')
      return share
    },
    async cover(code: string) {
      const response = await request(buildStudioShareAssetUrl(input.functionUrl, code), {
        redirect: 'error', signal: AbortSignal.timeout(10_000), cache: 'no-store',
      })
      if (response.headers.get('content-type')?.split(';')[0] !== 'image/png') {
        await response.body?.cancel().catch(() => {})
        throw new Error('Build cover is unavailable.')
      }
      const png = await boundedBody(response, BUILD_STUDIO_MAX_PNG_BYTES)
      if (!pngSignature.every((value, index) => png[index] === value)) throw new Error('Invalid build cover.')
      return png
    },
    backendForOwner(discordUserId: string): StudioPublicationBackend {
      return {
        async reserve(snapshot) {
          const body = { action: 'bot-reserve', discordUserId, snapshot }
          return buildStudioReservationResponseSchema.parse(await command(body))
        },
        async finalize(code, png) {
          const body = { action: 'bot-finalize', discordUserId, code, png: png && Buffer.from(png).toString('base64') }
          return buildStudioShareResponseSchema.parse(await command(body)).share
        },
        async discard(code) {
          const body = { action: 'bot-discard', discordUserId, code }
          await command(body)
        },
      }
    },
  }
}

export type BuildStudioFunction = ReturnType<typeof createBuildStudioFunction>
