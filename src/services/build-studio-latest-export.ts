import { createHash } from 'node:crypto'
import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { Client, Databases, Query, Users } from 'node-appwrite'
import { z } from 'zod'
import { isTrackerAppwriteUserId, resolveAppwriteUserIdByDiscordProviderUid } from '@tmrxjd/platform/tools'

const MAX_BYTES = 8 * 1024 * 1024
const FUTURE_TOLERANCE = 5 * 60_000
const gunzipExport = promisify(gunzip)
const document = z.object({
  $id: z.string(), $permissions: z.array(z.string()),
  payload: z.string().min(4).max(1_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.number().int().positive().max(MAX_BYTES),
  exportedAt: z.iso.datetime(), uploadedAt: z.iso.datetime(), gameVersion: z.number().int().positive(),
})
const officialExport = z.object({
  ExportVersion: z.literal(1), ExportedAt: z.string(), VersionNumber: z.number().int(), BattleHistory: z.array(z.unknown()),
})

export function createLatestBuildExportLoader(input: {
  resolveOwner: (discordUserId: string) => Promise<string | null>
  getDocument: (ownerId: string) => Promise<unknown>
  maxAgeMs: number
  now?: () => number
}) {
  const now = input.now ?? Date.now
  return async (discordUserId: string): Promise<Uint8Array | undefined> => {
    if (!/^\d{17,20}$/.test(discordUserId)) return undefined
    try {
      const owner = await input.resolveOwner(discordUserId)
      if (!owner || !isTrackerAppwriteUserId(owner)) return undefined
      const backup = document.parse(await input.getDocument(owner))
      const exported = Date.parse(backup.exportedAt), uploaded = Date.parse(backup.uploadedAt)
      const current = now()
      if (backup.$id !== owner || backup.$permissions.length !== 1 || backup.$permissions[0] !== `read("user:${owner}")`
        || exported < current - input.maxAgeMs || exported > uploaded + FUTURE_TOLERANCE
        || uploaded > current + FUTURE_TOLERANCE || backup.payload.length % 4 !== 0) return undefined
      const compressed = Buffer.from(backup.payload, 'base64')
      if (compressed.toString('base64') !== backup.payload) return undefined
      const bytes = await gunzipExport(compressed, { maxOutputLength: backup.bytes })
      if (bytes.length !== backup.bytes || createHash('sha256').update(bytes).digest('hex') !== backup.sha256) return undefined
      const preview = officialExport.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
      if (preview.VersionNumber !== backup.gameVersion || Date.parse(preview.ExportedAt) !== exported
        || await input.resolveOwner(discordUserId) !== owner || now() - exported > input.maxAgeMs) return undefined
      return bytes
    } catch {
      return undefined
    }
  }
}

export function createAppwriteLatestBuildExportLoader(input: { endpoint: string; projectId: string; key: string; maxAgeMs: number }) {
  const client = new Client().setEndpoint(input.endpoint).setProject(input.projectId).setKey(input.key)
  const users = new Users(client), databases = new Databases(client)
  return createLatestBuildExportLoader({
    maxAgeMs: input.maxAgeMs,
    resolveOwner: discordUserId => resolveAppwriteUserIdByDiscordProviderUid({
      discordUserId,
      identityQueries: [Query.equal('provider', 'discord'), Query.equal('providerUid', discordUserId), Query.limit(2)],
      usersApi: { async listIdentities(queries) {
        const response = await users.listIdentities(queries)
        return { identities: response.identities.length === 1 ? response.identities : [] }
      } },
    }),
    getDocument: ownerId => databases.getDocument('cloud-saves', 'tracker_latest_export', ownerId),
  })
}
