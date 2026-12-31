import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { createLatestBuildExportLoader } from './build-studio-latest-export'

const discordId = '100000000000000001'
const owner = 'fixture-owner'
const exportedAt = '2026-12-29T10:00:00.000Z'
const bytes = Buffer.from(JSON.stringify({ ExportVersion: 1, ExportedAt: exportedAt, VersionNumber: 1330, BattleHistory: [] }))
const backup = {
  $id: owner, $permissions: [`read("user:${owner}")`], sha256: createHash('sha256').update(bytes).digest('hex'),
  bytes: bytes.length, payload: gzipSync(bytes).toString('base64'), exportedAt, uploadedAt: '2026-12-29T10:02:00.000Z', gameVersion: 1330,
}

function harness(value: unknown = backup) {
  const resolveOwner = vi.fn(async (_id: string): Promise<string | null> => owner)
  const getDocument = vi.fn(async (_id: string) => value)
  const load = createLatestBuildExportLoader({
    resolveOwner, getDocument, maxAgeMs: 12 * 60 * 60_000, now: () => Date.parse('2026-12-29T11:00:00.000Z'),
  })
  return { load, resolveOwner, getDocument }
}

describe('retained official build export', () => {
  it('checks fresh Discord identity, owner-only envelope, integrity, and exact bytes', async () => {
    const { load, resolveOwner, getDocument } = harness()
    expect(Buffer.from((await load(discordId))!)).toEqual(bytes)
    expect(resolveOwner.mock.calls).toEqual([[discordId], [discordId]])
    expect(getDocument.mock.calls).toEqual([[owner]])
  })

  it('does not access backups for unlinked callers or return data after a relink', async () => {
    const { load, resolveOwner, getDocument } = harness()
    resolveOwner.mockResolvedValueOnce(null)
    expect(await load(discordId)).toBeUndefined()
    expect(getDocument).not.toHaveBeenCalled()
    resolveOwner.mockResolvedValueOnce(owner).mockResolvedValueOnce('different-owner')
    expect(await load(discordId)).toBeUndefined()
  })

  it.each([
    { $permissions: ['read("any")'] }, { $id: 'another-owner' }, { bytes: bytes.length - 1 },
    { gameVersion: 1320 }, { sha256: '0'.repeat(64) }, { exportedAt: '2026-12-20T10:00:00.000Z' },
    { uploadedAt: '2026-12-30T10:00:00.000Z' }, { exportedAt: '2026-12-29T10:10:00.000Z' },
  ])('rejects an invalid owner envelope or official export: %j', async changes => {
    expect(await harness({ ...backup, ...changes }).load(discordId)).toBeUndefined()
  })
})
