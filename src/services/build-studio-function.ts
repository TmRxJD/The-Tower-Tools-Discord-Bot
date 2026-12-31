import { createStudioDevExecutionTransport, createStudioProdExecutionTransport, type StudioDevExecutionConfig, type StudioProdExecutionConfig } from './build-studio-function-execution'
import {
  buildStudioCodesEqual, buildStudioCodeSchema, BUILD_STUDIO_MAX_CANVAS_DIMENSION, BUILD_STUDIO_MAX_CANVAS_PIXELS, BUILD_STUDIO_MAX_PNG_BYTES, BUILD_STUDIO_MAX_RESPONSE_BYTES, BUILD_STUDIO_MAX_BOT_PREVIEW_RESPONSE_BYTES, buildStudioShareAssetUrl,
  buildStudioBotOwnerResponseSchema, buildStudioBotPreviewResponseSchema, buildStudioReservationResponseSchema, buildStudioShareResponseSchema, buildStudioShareListResponseSchema,
  type BuildStudioCommand, type StudioPublicationBackend,
} from '@tmrxjd/platform/tools/build-studio'
import { studioSelectedArtwork, type StudioArtworkBytes } from '@tmrxjd/platform/tools/build-studio/build-studio-artwork'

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

export function createBuildStudioFunction(input: { functionUrl?: string; token: string; sdkOnlyDev?: StudioDevExecutionConfig; sdkOnlyProd?:StudioProdExecutionConfig }, request = fetch) {
  if ([input.functionUrl,input.sdkOnlyDev,input.sdkOnlyProd].filter(Boolean).length !== 1) throw new Error('Choose exactly one Build Studio transport.')
  const sdkConfig=input.sdkOnlyProd??input.sdkOnlyDev
  const execution = input.sdkOnlyProd ? createStudioProdExecutionTransport(input.sdkOnlyProd,input.token) : input.sdkOnlyDev ? createStudioDevExecutionTransport(input.sdkOnlyDev, input.token) : undefined
  async function command(body: Extract<BuildStudioCommand, { action: `bot-${string}` }>, limit = BUILD_STUDIO_MAX_RESPONSE_BYTES): Promise<unknown> {
    const response = execution ? await execution.command(body) : await request(input.functionUrl!, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: 'Bearer ' + input.token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (response.status === 204) return undefined
    const bytes = await boundedBody(response, limit)
    return bytes.length ? JSON.parse(bytes.toString('utf8')) : undefined
  }

  async function read(discordUserId: string, code: string) {
    const { share } = buildStudioShareResponseSchema.parse(await command({ action: 'bot-read', discordUserId, code }))
    if (!buildStudioCodesEqual(share.code,code) || Date.parse(share.expiresAt) <= Date.now()) throw new Error('Build unavailable.')
    return share
  }

  // The public resolver is deliberately separate from every owner/bot command.
  // Only active published snapshots from the same read-only GET route as the website
  // can be loaded; the caller's Discord identity and owner mapping are not needed.
  async function readPublic(code:string) {
    const reference=buildStudioCodeSchema.parse(code)
    const response=execution ? await execution.publicShare(reference) : await request(new URL('s/'+reference,input.functionUrl!.replace(/\/?$/,'/')).href, {
      method:'GET',redirect:'error',signal:AbortSignal.timeout(10_000),cache:'no-store',
    })
    const bytes=await boundedBody(response,BUILD_STUDIO_MAX_RESPONSE_BYTES)
    let value:unknown
    try { value=JSON.parse(bytes.toString('utf8')) } catch { throw new Error('Build unavailable.') }
    const parsed=buildStudioShareResponseSchema.safeParse(value)
    if(!parsed.success||!buildStudioCodesEqual(parsed.data.share.code,reference)||Date.parse(parsed.data.share.expiresAt)<=Date.now())throw new Error('Build unavailable.')
    return parsed.data.share
  }

  function validatedImageUrl(imageUrl:string,code:string){
    const url = new URL(imageUrl), config = sdkConfig!
    const bucket=config.functionId==='build-studio-prod-links'?'build-studio-prod-png':'build-studio-dev-png'
    const expected = new URL(config.publicStorageEndpoint.replace(/\/$/, '') + '/storage/buckets/'+bucket+'/files/' + code + '/view')
    if (url.protocol !== 'https:' || url.origin !== expected.origin || url.pathname !== expected.pathname || url.username || url.password || url.hash
      || url.searchParams.size !== 2 || url.searchParams.get('project') !== config.projectId || !/^[-\w.]{32,2048}$/.test(url.searchParams.get('token') ?? '')) throw new Error('Invalid published image address.')
    return url.href
  }
  async function resolvePublicCoverUrl(code:string){
    if(!execution)return buildStudioShareAssetUrl(input.functionUrl!,code)
    const result=await execution.imageUrl(code)
    const bytes=await boundedBody(result,4096)
    let payload:unknown
    try { payload=JSON.parse(bytes.toString('utf8')) } catch { throw new Error('Build cover is unavailable.') }
    if (!payload || typeof payload !== 'object' || Object.keys(payload).length !== 1 || !('url' in payload) || typeof payload.url !== 'string') throw new Error('Build cover is unavailable.')
    return validatedImageUrl(payload.url,code)
  }
  async function fetchCover(imageUrl:string){
      const response = await request(imageUrl, {
        redirect: 'error', signal: AbortSignal.timeout(10_000), cache: 'no-store',
      })
      if (response.headers.get('content-type')?.split(';')[0] !== 'image/png') {
        await response.body?.cancel().catch(() => {})
        throw new Error('Build cover is unavailable.')
      }
      const png = await boundedBody(response, BUILD_STUDIO_MAX_PNG_BYTES)
      if (!pngSignature.every((value, index) => png[index] === value) || png.length < 29 || png.toString('ascii', 12, 16) !== 'IHDR') throw new Error('Invalid build cover.')
      const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
      if (!width || !height || width > BUILD_STUDIO_MAX_CANVAS_DIMENSION || height > BUILD_STUDIO_MAX_CANVAS_DIMENSION || width * height > BUILD_STUDIO_MAX_CANVAS_PIXELS) throw new Error('Invalid build cover dimensions.')
      return png
  }
  async function cover(code:string,discordUserId?:string,verified?:Awaited<ReturnType<typeof read>>){
      const stored = execution && discordUserId ? verified??await read(discordUserId,code) : undefined
      if (execution && !stored?.pngAvailable) throw new Error('Build cover is unavailable.')
      if (stored) code = stored.code
      const png=await fetchCover(await resolvePublicCoverUrl(code))
      if (execution) {
        const fresh=await read(discordUserId!, code)
        if (!fresh.pngAvailable || fresh.publishedAt!==stored?.publishedAt || fresh.code!==stored?.code) throw new Error('Build cover is unavailable.')
      }
      return png
  }

  return {
    command,
    async owner(discordUserId: string) {
      return buildStudioBotOwnerResponseSchema.parse(await command({ action: 'bot-owner', discordUserId })).ownerId
    },
    read,
    readPublic,
    async list(discordUserId: string, cursor?: string) {
      return buildStudioShareListResponseSchema.parse(await command({ action: 'bot-list', discordUserId, ...(cursor ? { cursor } : {}) }))
    },
    cover:(code:string,discordUserId?:string)=>cover(code,discordUserId),
    async readWithCover(discordUserId:string,code:string){
      if(execution){
        const response=await command({action:'bot-preview',discordUserId,code},BUILD_STUDIO_MAX_BOT_PREVIEW_RESPONSE_BYTES)
        const combined=buildStudioBotPreviewResponseSchema.safeParse(response)
        if(!combined.success){
          // Older deployed Functions recognize bot-preview but return the exact
          // owner-authorized bot-read shape. Only that strict shape may use the
          // existing cover path; malformed combined or unauthorized responses
          // must never fall back to public data.
          const legacy=buildStudioShareResponseSchema.safeParse(response)
          if(!legacy.success)throw Error('Invalid saved build preview response.')
          const {share}=legacy.data
          if(!buildStudioCodesEqual(share.code,code)||Date.parse(share.expiresAt)<=Date.now())throw Error('Build unavailable.')
          const png=share.pngAvailable?await cover(share.code,discordUserId,share):undefined
          if(Date.parse(share.expiresAt)<=Date.now())throw Error('Build unavailable.')
          return{share,png}
        }
        const {share,imageUrl}=combined.data
        if(!buildStudioCodesEqual(share.code,code)||Date.parse(share.expiresAt)<=Date.now())throw Error('Build unavailable.')
        if(share.pngAvailable!==Boolean(imageUrl))throw Error('Build cover unavailable.')
        const png=imageUrl?await fetchCover(validatedImageUrl(imageUrl,share.code)):undefined
        // The combined Function response already rechecks owner, identity, active
        // publication and exact stored image before returning the token. Edit and
        // Share independently re-read the current owner/revision before action.
        if(Date.parse(share.expiresAt)<=Date.now())throw Error('Build unavailable.')
        return{share,png}
      }
      const share=await read(discordUserId,code)
      const png=share.pngAvailable?await cover(share.code,discordUserId,share):undefined
      return{share,png}
    },
    async readPublicWithCover(code:string){
      const share=await readPublic(code)
      if(!share.pngAvailable)return {share,png:undefined}
      // Resolve against the canonical stored spelling, not arbitrary caller casing.
      // Direct Function PNGs and SDK-only signed file tokens both use public routes.
      const png=await fetchCover(await resolvePublicCoverUrl(share.code))
      // An image token can outlive revocation. Re-read the public publication after
      // fetching pixels, and never expose stale or replaced metadata or images.
      const current=await readPublic(share.code)
      if(current.code!==share.code||!current.pngAvailable||JSON.stringify(current)!==JSON.stringify(share))throw new Error('Build unavailable.')
      return {share:current,png}
    },
    backendForOwner(discordUserId: string, artwork: StudioArtworkBytes[] = []): StudioPublicationBackend {
      return {
        async prepareArtwork(code,snapshot) {
          for(const image of studioSelectedArtwork(snapshot)) {
            const entry=artwork.find(candidate=>candidate.image.id===image.id)
            if(!entry)throw new Error('Selected board artwork is unavailable.')
            const result=await command({action:'bot-artwork',discordUserId,code,image,png:Buffer.from(entry.png).toString('base64')})
            if(!result||typeof result!=='object'||!('attached' in result)||result.attached!==true)throw new Error('Board artwork could not be saved.')
          }
        },
        async reserve(snapshot) {
          return buildStudioReservationResponseSchema.parse(await command({ action: 'bot-reserve', discordUserId, snapshot }))
        },
        async finalize(code, png) {
          return buildStudioShareResponseSchema.parse(await command({
            action: 'bot-finalize', discordUserId, code, png: png && Buffer.from(png).toString('base64'),
          })).share
        },
        async discard(code) {
          await command({ action: 'bot-discard', discordUserId, code })
        },
      }
    },
  }
}

export type BuildStudioFunction = ReturnType<typeof createBuildStudioFunction>
