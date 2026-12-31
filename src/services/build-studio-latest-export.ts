import { createHash } from 'node:crypto'
import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { Client, Databases, Query, Users } from 'node-appwrite'
import { readOwnedStudioLatestExport } from '@tmrxjd/platform/tools/build-studio'
import { isTrackerAppwriteUserId, resolveAppwriteUserIdByDiscordProviderUid } from '@tmrxjd/platform/tools'

const gunzipExport = promisify(gunzip)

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
      const result=await readOwnedStudioLatestExport(owner,await input.getDocument(owner),{
        maxAgeMs:input.maxAgeMs,now,
        inflate:async(bytes,maximum)=>new Uint8Array(await gunzipExport(bytes,{maxOutputLength:maximum})),
        sha256:async bytes=>createHash('sha256').update(bytes).digest('hex'),
      })
      if(!result||await input.resolveOwner(discordUserId)!==owner||now()-Date.parse(result.exportedAt)>input.maxAgeMs)return undefined
      return result.bytes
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
