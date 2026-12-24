import { expect, it, vi } from 'vitest';
import { renderAcronymMarkdown } from '../features/acronyms/acronym-markdown';
import type { AcronymOverrideRecord, AcronymRemovalRecord } from './idb';

function table<T extends { key: string }>() {
  const rows = new Map<string, string>();
  return {
    get: async (key: string): Promise<T | undefined> => rows.has(key) ? JSON.parse(rows.get(key)!) : undefined,
    put: async (row: T) => rows.set(row.key, JSON.stringify(row)),
    delete: async (key: string) => rows.delete(key),
    toArray: async (): Promise<T[]> => [...rows.values()].map(row => JSON.parse(row)),
  };
}

const db = { acronymOverrides: table<AcronymOverrideRecord>(), acronymRemovals: table<AcronymRemovalRecord>() };
vi.mock('./idb', () => ({ getToolsBotDb: () => db }));

it('merges the catalog with old and concurrent custom additions across reload, list and removal', async () => {
  const { applyAcronymMutation, getManagedAcronymPreview } = await import('./acronym-registry');
  await db.acronymOverrides.put({ key: 'tb', expansion: 'Tactical Barrage', updatedAt: 1 });
  await db.acronymOverrides.put({ key: 'qzx', expansion: 'Old Meaning', updatedAt: 1 });
  const add = (expansion: string) => applyAcronymMutation({ action: 'add', acronym: ' QzX ', expansion, actorUserId: 'fixture' });
  await Promise.all([add('Second   Meaning'), add('third / literal'), add('SECOND meaning')]);
  vi.resetModules();
  const { expandManagedAcronymsInText, listManagedAcronyms } = await import('./acronym-registry');
  const text = 'Old Meaning / Second Meaning / third / literal';
  expect((await expandManagedAcronymsInText('TB qzx')).text).toBe('**Thunder Bot / Tactical Barrage** **' + text + '**');
  expect(renderAcronymMarkdown(await listManagedAcronyms())).toContain('| qzx | ' + text + ' |');
  expect(await getManagedAcronymPreview('add', 'tb', '  THUNDER bot ')).toMatchObject({ duplicate: true });
  expect(await getManagedAcronymPreview('add', 'QZX', 'Second meaning')).toMatchObject({ duplicate: true });
  expect(await getManagedAcronymPreview('add', 'QZX', 'third')).toMatchObject({ duplicate: false });
  await applyAcronymMutation({ action: 'remove', acronym: 'Tb', actorUserId: 'fixture' });
  expect(await expandManagedAcronymsInText('TB')).toEqual({ text: 'TB', changed: false });
  expect(await listManagedAcronyms()).not.toContainEqual(expect.objectContaining({ acronym: 'tb' }));
});

it('reads only the known combined TB wording as two meanings without rewriting the record', async () => {
  const { getManagedAcronymPreview, expandManagedAcronymsInText } = await import('./acronym-registry');
  const legacy = { key: 'tb', expansion: 'Thunder Bot or Tactical Barrage', updatedAt: 2, updatedByUserId: 'fixture' };
  await db.acronymRemovals.delete('tb');
  await db.acronymOverrides.put(legacy);
  await db.acronymOverrides.put({ ...legacy, key: 'qzy' });
  expect((await expandManagedAcronymsInText('tb qzy')).text).toBe(
    '**Thunder Bot / Tactical Barrage** **Thunder Bot or Tactical Barrage**',
  );
  for (const value of ['Thunder Bot', 'Tactical Barrage', legacy.expansion]) {
    expect(await getManagedAcronymPreview('add', 'TB', value)).toMatchObject({ duplicate: true });
  }
  expect(await db.acronymOverrides.get('tb')).toEqual(legacy);
});
