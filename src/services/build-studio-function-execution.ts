import { Account, Client, ExecutionMethod, Functions } from 'node-appwrite'
import { z } from 'zod'
import { BUILD_STUDIO_MAX_RESPONSE_BYTES, buildStudioCodeSchema, buildStudioCommandSchema } from '@tmrxjd/platform/tools/build-studio'

export interface StudioDevExecutionConfig {
  endpoint: string
  publicStorageEndpoint: string
  projectId: string
  functionId: 'build-studio-dev-links'
  serviceUserId: string
  session: string
}

const executionSchema = z.object({
  status: z.literal('completed'),
  responseStatusCode: z.number().int().min(200).max(599),
  responseBody: z.string().max(BUILD_STUDIO_MAX_RESPONSE_BYTES),
})

async function boundedExecution<T>(operation: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Build Studio execution timed out. Its outcome is not confirmed.')), 10_000)
    })])
  } finally { clearTimeout(timer) }
}

/** Dev-only delivery adapter. A normal service session never receives a project API key. */
export function createStudioDevExecutionTransport(config: StudioDevExecutionConfig, token: string) {
  const endpoint = new URL(config.endpoint), publicStorage = new URL(config.publicStorageEndpoint)
  if (config.functionId !== 'build-studio-dev-links' || endpoint.protocol !== 'https:'
    || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || publicStorage.protocol !== 'https:' || publicStorage.username || publicStorage.password || publicStorage.search || publicStorage.hash
    || publicStorage.pathname.replace(/\/$/, '') !== endpoint.pathname.replace(/\/$/, '')
    || !config.projectId || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(config.serviceUserId)
    || config.session.length < 32 || config.session.length > 4096 || /\s/.test(config.session)
    || token.length < 32 || token.length > 256 || /\s/.test(token)) throw new Error('Invalid isolated Dev execution configuration.')
  const client = new Client().setEndpoint(endpoint.href.replace(/\/$/, '')).setProject(config.projectId).setSession(config.session)
  const account = new Account(client), functions = new Functions(client)
  let identity: Promise<void> | undefined
  async function verifyIdentity() {
    identity ??= boundedExecution(account.get()).then(result => {
      if (z.object({ $id: z.literal(config.serviceUserId) }).safeParse(result).success !== true) {
        throw new Error('The Dev execution session belongs to a different service identity.')
      }
    }).catch(() => { throw new Error('The isolated Dev service session could not be verified.') })
    await identity
  }
  async function invoke(body: string, path: string, method: ExecutionMethod) {
    await verifyIdentity()
    let raw: unknown
    try {
      raw = await boundedExecution(functions.createExecution(config.functionId, body, false, path, method, { authorization: 'Bearer ' + token }))
    } catch {
      // Never expose session credentials, SDK request headers or provider error bodies.
      throw new Error('Build Studio Dev execution was not confirmed. Do not repeat a share until its state is checked.')
    }
    const parsed = executionSchema.safeParse(raw)
    if (!parsed.success || Buffer.byteLength(parsed.data.responseBody, 'utf8') > BUILD_STUDIO_MAX_RESPONSE_BYTES) {
      throw new Error('Invalid Build Studio Dev execution response.')
    }
    const result = parsed.data
    return new Response(result.responseStatusCode === 204 ? null : result.responseBody, { status: result.responseStatusCode, headers: { 'Content-Type': 'application/json' } })
  }
  return {
    command(body: unknown) {
      const parsed = buildStudioCommandSchema.parse(body)
      if (!parsed.action.startsWith('bot-')) throw new Error('The Dev service session is restricted to bot operations.')
      return invoke(JSON.stringify(parsed), '/', ExecutionMethod.POST)
    },
    imageUrl(code: string) {
      return invoke('', '/s/' + buildStudioCodeSchema.parse(code) + '/image-url', ExecutionMethod.GET)
    },
  }
}
