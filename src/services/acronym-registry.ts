import { trackerAiAcronyms, type AcronymExpansionResult } from '@tmrxjd/platform/ai';
import {
  getToolsBotDb,
  type AcronymOverrideRecord,
  type AcronymProposalAction,
  type AcronymProposalRecord,
  type AcronymProposalStatus,
  type AcronymRemovalRecord,
} from './idb';

export interface ManagedAcronymEntry {
  acronym: string;
  expansion: string;
  source: 'base' | 'custom';
}

export interface AcronymMutationPreview {
  duplicate: boolean;
  action: AcronymProposalAction;
  acronym: string;
  existingExpansion: string | null;
  nextExpansion: string | null;
  source: 'base' | 'custom' | null;
}

const CASE_SENSITIVE_KEYS = new Set(['is', 'as', 'it']);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeAcronymKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function normalizeExpansionValue(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

// The pinned Platform catalog exposes one string per alias (TB is Thunder Bot).
const additionalMeanings: Record<string, string[]> = { tb: ['Tactical Barrage'] };

// One legacy TB override stored both catalog meanings as prose. Interpret just
// that record at read time, keeping the stored wording and audit fields intact.
function individualMeanings(key: string, value: string): string[] {
  if (key === 'tb' && normalizeExpansionValue(value).toLowerCase() === 'thunder bot or tactical barrage') {
    return ['Thunder Bot', 'Tactical Barrage'];
  }
  return [value];
}

function appendMeaning(values: string[], raw: string): void {
  const value = normalizeExpansionValue(raw);
  if (value && !values.some(item => item.toLowerCase() === value.toLowerCase())) values.push(value);
}

function collectMeanings(
  baseMap: Record<string, string>,
  overrides: AcronymOverrideRecord[],
  removals: AcronymRemovalRecord[],
): Map<string, string[]> {
  const meanings = new Map<string, string[]>();
  function add(key: string, values: string[]) {
    const alias = normalizeAcronymKey(key);
    const current = meanings.get(alias) ?? [];
    for (const value of values) {
      for (const meaning of individualMeanings(alias, value)) appendMeaning(current, meaning);
    }
    if (current.length) meanings.set(alias, current);
  }
  for (const [key, value] of Object.entries(baseMap)) add(key, [value]);
  for (const [key, values] of Object.entries(additionalMeanings)) {
    if (meanings.has(key)) add(key, values);
  }
  for (const row of overrides) add(row.key, [row.expansion, ...row.additionalExpansions ?? []]);
  for (const row of removals) meanings.delete(normalizeAcronymKey(row.key));
  return meanings;
}

function formatMeanings(meanings: Map<string, string[]>): Record<string, string> {
  return Object.fromEntries([...meanings].map(([key, values]) => [key, values.join(' / ')]));
}

export function mergeAcronymMaps(
  baseMap: Record<string, string>,
  overrides: AcronymOverrideRecord[],
  removals: AcronymRemovalRecord[],
): Record<string, string> {
  return formatMeanings(collectMeanings(baseMap, overrides, removals));
}

export function expandAcronymsWithMap(text: string, acronymMap: Record<string, string>): AcronymExpansionResult {
  let changed = false;
  let output = text;
  const keys = Object.keys(acronymMap).sort((left, right) => right.length - left.length);
  const placeholders: string[] = [];

  for (const keyRaw of keys) {
    const replacement = String(acronymMap[keyRaw] ?? '').trim();
    if (!replacement) {
      continue;
    }

    const isCaseSensitive = CASE_SENSITIVE_KEYS.has(keyRaw.toLowerCase());
    const matchKey = isCaseSensitive ? keyRaw.toUpperCase() : keyRaw;
    const escaped = escapeRegex(matchKey);
    const flags = isCaseSensitive ? 'g' : 'gi';
    const regex = new RegExp(`(^|[^A-Za-z0-9])(${escaped})(?=$|[^A-Za-z0-9])`, flags);
    const placeholder = `\u0001${placeholders.length}\u0001`;
    placeholders.push(`**${replacement}**`);

    output = output.replace(regex, (_full, prefix: string) => {
      changed = true;
      return `${prefix ?? ''}${placeholder}`;
    });
  }

  for (let index = 0; index < placeholders.length; index += 1) {
    output = output.split(`\u0001${index}\u0001`).join(placeholders[index]);
  }

  return { text: output, changed };
}

async function getAcronymState() {
  const db = getToolsBotDb();
  const [overrides, removals] = await Promise.all([
    db.acronymOverrides.toArray(),
    db.acronymRemovals.toArray(),
  ]);

  const overrideKeys = new Set(overrides.map(record => normalizeAcronymKey(record.key)));
  const meanings = collectMeanings(trackerAiAcronyms, overrides, removals);

  return {
    meanings,
    effectiveMap: formatMeanings(meanings),
    overrideKeys,
  };
}

export async function expandManagedAcronymsInText(text: string): Promise<AcronymExpansionResult> {
  const { effectiveMap } = await getAcronymState();
  return expandAcronymsWithMap(text, effectiveMap);
}

export async function listManagedAcronyms(): Promise<ManagedAcronymEntry[]> {
  const { effectiveMap, overrideKeys } = await getAcronymState();
  return Object.entries(effectiveMap)
    .map(([acronym, expansion]) => ({
      acronym,
      expansion,
      source: overrideKeys.has(acronym) ? 'custom' as const : 'base' as const,
    }))
    .sort((left, right) => left.acronym.localeCompare(right.acronym));
}

export async function getManagedAcronymPreview(
  action: AcronymProposalAction,
  rawAcronym: string,
  rawExpansion?: string,
): Promise<AcronymMutationPreview> {
  const acronym = normalizeAcronymKey(rawAcronym);
  const nextExpansion = action === 'add' && rawExpansion ? normalizeExpansionValue(rawExpansion) : null;
  const { meanings, overrideKeys } = await getAcronymState();
  const current = meanings.get(acronym);

  return {
    action,
    acronym,
    existingExpansion: current?.join(' / ') ?? null,
    duplicate: !!nextExpansion && individualMeanings(acronym, nextExpansion).every(meaning =>
      current?.some(value => value.toLowerCase() === meaning.toLowerCase())),
    nextExpansion,
    source: current ? (overrideKeys.has(acronym) ? 'custom' : 'base') : null,
  };
}

type AcronymMutation = {
  action: AcronymProposalAction;
  acronym: string;
  expansion?: string | null;
  actorUserId: string;
};

// Both direct moderator edits and approvals share the same SQLite read/modify/write path.
let mutationQueue = Promise.resolve();
export function applyAcronymMutation(input: AcronymMutation): Promise<void> {
  const pending = mutationQueue.then(() => persistMutation(input));
  mutationQueue = pending.catch(() => undefined);
  return pending;
}

async function persistMutation(input: AcronymMutation): Promise<void> {
  const db = getToolsBotDb();
  const normalizedKey = normalizeAcronymKey(input.acronym);
  const updatedAt = Date.now();

  if (input.action === 'add') {
    const normalizedExpansion = normalizeExpansionValue(input.expansion ?? '');
    if (!normalizedExpansion) {
      throw new Error('Acronym expansion is required for add actions.');
    }

    const previous = await db.acronymOverrides.get(normalizedKey);
    const values = previous ? [previous.expansion, ...(previous.additionalExpansions ?? [])] : [];
    appendMeaning(values, normalizedExpansion);
    await db.acronymOverrides.put({
      key: normalizedKey,
      expansion: values[0],
      additionalExpansions: values.slice(1),
      updatedAt,
      updatedByUserId: input.actorUserId,
    });
    await db.acronymRemovals.delete(normalizedKey);
    return;
  }

  await db.acronymOverrides.delete(normalizedKey);
  await db.acronymRemovals.put({
    key: normalizedKey,
    updatedAt,
    updatedByUserId: input.actorUserId,
  });
}

export async function getAcronymProposal(proposalId: string): Promise<AcronymProposalRecord | undefined> {
  return getToolsBotDb().acronymProposals.get(proposalId);
}

export async function saveAcronymProposal(proposal: AcronymProposalRecord): Promise<void> {
  await getToolsBotDb().acronymProposals.put(proposal);
}

export async function updateAcronymProposalStatus(input: {
  proposalId: string;
  status: AcronymProposalStatus;
  reviewedByUserId: string;
}): Promise<AcronymProposalRecord | null> {
  const existing = await getAcronymProposal(input.proposalId);
  if (!existing) {
    return null;
  }

  const updated: AcronymProposalRecord = {
    ...existing,
    status: input.status,
    reviewedAt: Date.now(),
    reviewedByUserId: input.reviewedByUserId,
  };
  await saveAcronymProposal(updated);
  return updated;
}