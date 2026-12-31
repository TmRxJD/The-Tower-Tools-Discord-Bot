import { Account, Client, ExecutionMethod, Functions } from 'node-appwrite'
import { z } from 'zod'
import { logger } from '../core/logger'
import { requireStudioGuestTestContext } from './build-studio-guest-test'
import { BUILD_STUDIO_MAX_RESPONSE_BYTES, BUILD_STUDIO_MAX_BOT_PREVIEW_RESPONSE_BYTES, buildStudioCodeSchema, buildStudioCommandSchema } from '@tmrxjd/platform/tools/build-studio'

type StudioDevExecutionBase = {
  endpoint: string
  publicStorageEndpoint: string
  projectId: string
  functionId: 'build-studio-dev-links'
}
export type StudioDevExecutionConfig = StudioDevExecutionBase & (
  | { guestExecutionTestOnly: true; applicationId: string; guildId: string; guestUntil: string; session?: never; serviceUserId?: never }
  | { guestExecutionTestOnly?: false; serviceUserId: string; session: string }
)

export type StudioProdExecutionConfig = Omit<StudioDevExecutionBase,'functionId'> & {
  functionId: 'build-studio-prod-links'
  serviceUserId?: never
  session?: never
  guestExecutionTestOnly?: never
  guestUntil?: never
}
type StudioExecutionConfig=StudioDevExecutionConfig|StudioProdExecutionConfig

const executionSchema = z.object({
  status: z.literal('completed'),
  responseStatusCode: z.number().int().min(200).max(599),
  responseBody: z.string().max(BUILD_STUDIO_MAX_BOT_PREVIEW_RESPONSE_BYTES),
})

async function boundedExecution<T>(operation: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Build Studio execution timed out. Its outcome is not confirmed.')), 10_000)
    })])
  } finally { clearTimeout(timer) }
}

/** The SDK transport never receives a project key. Production guest execution
 * authorizes bot operations only through the independent Function bearer. Dev
 * retains the exact runner-bound guest test or verified normal service session. */
export function createStudioDevExecutionTransport(config: StudioDevExecutionConfig, token: string) {
  return createStudioExecutionTransport(config,token,'dev')
}
export function createStudioProdExecutionTransport(config: StudioProdExecutionConfig,token:string){
  return createStudioExecutionTransport(config,token,'prod')
}
function createStudioExecutionTransport(config: StudioExecutionConfig, token: string, mode:'dev'|'prod') {
  const label=mode==='dev'?'Dev':'production'
  const endpoint = new URL(config.endpoint), publicStorage = new URL(config.publicStorageEndpoint)
  if (config.functionId !== (mode==='dev'?'build-studio-dev-links':'build-studio-prod-links') || mode==='prod'&&(config.guestExecutionTestOnly||('guestUntil'in config&&config.guestUntil)||config.serviceUserId!==undefined||config.session!==undefined) || endpoint.protocol !== 'https:'
    || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || publicStorage.protocol !== 'https:' || publicStorage.username || publicStorage.password || publicStorage.search || publicStorage.hash
    || publicStorage.pathname.replace(/\/$/, '') !== endpoint.pathname.replace(/\/$/, '')
    || !config.projectId
    || token.length < 32 || token.length > 256 || /\s/.test(token)) throw new Error('Invalid isolated '+label+' execution configuration.')
  const client = new Client().setEndpoint(endpoint.href.replace(/\/$/, '')).setProject(config.projectId)
  let account: Account | undefined
  if (config.functionId==='build-studio-prod-links'){ /* Guest Function execution; bot bearer remains mandatory. */ }
  else if (config.guestExecutionTestOnly) requireStudioGuestTestContext(config)
  else {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(config.serviceUserId) || config.session.length < 32 || config.session.length > 4096 || /\s/.test(config.session)) throw new Error('Invalid '+label+' service session configuration.')
    client.setSession(config.session)
    account = new Account(client)
  }
  const functions = new Functions(client)
  let identity: Promise<void> | undefined
  async function verifyIdentity() {
    if(config.functionId==='build-studio-prod-links')return
    if (config.guestExecutionTestOnly) { requireStudioGuestTestContext(config); return }
    identity ??= boundedExecution(account!.get()).then(result => {
      if (z.object({ $id: z.literal(config.serviceUserId) }).safeParse(result).success !== true) {
        throw new Error('The '+label+' execution session belongs to a different service identity.')
      }
    }).catch(() => { throw new Error('The isolated '+label+' service session could not be verified.') })
    await identity
  }
  async function invoke(body: string, path: string, method: ExecutionMethod,responseLimit=BUILD_STUDIO_MAX_RESPONSE_BYTES) {
    await verifyIdentity()
    let raw: unknown
    try {
      raw = await boundedExecution(functions.createExecution(config.functionId, body, false, path, method, { authorization: 'Bearer ' + token }))
    } catch (error) {
      // Keep only a numeric provider status, never SDK messages/headers/body or credentials.
      const status = error && typeof error === 'object' && 'code' in error && typeof error.code === 'number' && Number.isInteger(error.code) && error.code >= 400 && error.code <= 599 ? error.code : undefined
      logger.warn('Build Studio '+label+' execution failed' + (status ? ' HTTP ' + status : ' without a confirmed provider response') + '.')
      throw new Error('Build Studio '+label+' execution was not confirmed. Do not repeat a share until its state is checked.')
    }
    const parsed = executionSchema.safeParse(raw)
    if (!parsed.success || Buffer.byteLength(parsed.data.responseBody, 'utf8') > responseLimit) {
      throw new Error('Invalid Build Studio '+label+' execution response.')
    }
    const result = parsed.data
    return new Response(result.responseStatusCode === 204 ? null : result.responseBody, { status: result.responseStatusCode, headers: { 'Content-Type': 'application/json' } })
  }
  return {
    command(body: unknown) {
      const parsed = buildStudioCommandSchema.parse(body)
      if (!parsed.action.startsWith('bot-')) throw new Error('The '+label+' service session is restricted to bot operations.')
      return invoke(JSON.stringify(parsed), '/', ExecutionMethod.POST,parsed.action==='bot-preview'?BUILD_STUDIO_MAX_BOT_PREVIEW_RESPONSE_BYTES:BUILD_STUDIO_MAX_RESPONSE_BYTES)
    },
    publicShare(code: string) {
      return invoke('', '/s/' + buildStudioCodeSchema.parse(code), ExecutionMethod.GET)
    },
    imageUrl(code: string) {
      return invoke('', '/s/' + buildStudioCodeSchema.parse(code) + '/image-url', ExecutionMethod.GET)
    },
  }
}
