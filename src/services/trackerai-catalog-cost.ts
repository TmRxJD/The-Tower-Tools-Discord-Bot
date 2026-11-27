import {
  buildLabProgressRows,
  formatGroupedToolNumber,
  getSharedToolLabs,
  getWorkshopStatDefinitions,
  MODULE_SHARD_COSTS,
  moduleCostMaxLevel,
  sumModuleCoinCostsBetween,
  sumModuleShardCostsBetween,
} from '@tmrxjd/platform/tools';
import type { UniversalCommandResponse } from './universal-command-schema';

const norm = (value: string) => value.toLowerCase().replace(/\bcf\b/g, 'chrono field').replace(/[^a-z0-9]+/g, ' ').trim();
const has = (prompt: string, term: string) => (' ' + prompt + ' ').includes(' ' + norm(term) + ' ');
const fmt = (value: number) => formatGroupedToolNumber(Math.round(value));

function reply(description: string): UniversalCommandResponse {
  return { command: 'ask', tier: 'bot-direct-calculator', answer: description,
    ui: { type: 'embed', title: 'TowerAI', description } };
}

function levels(prompt: string, min: number, max: number): [number, number] | null {
  const from = /\bfrom\s+(?:level\s+)?(\d+)\b/.exec(prompt);
  const to = /\bto\s+(?:level\s+)?(\d+)\b/.exec(prompt);
  if (!to && !/\b(max|maxed|maxing)\b/.test(prompt)) return null;
  if (/\b(my|remaining|current|currently|from)\b/.test(prompt) && !from) return null;
  const start = from ? Number(from[1]) : min;
  const target = to ? Number(to[1]) : max;
  return Number.isSafeInteger(start) && Number.isSafeInteger(target)
    && start >= min && target >= start && target <= max ? [start, target] : null;
}

function uniqueLongest<T>(items: readonly T[], name: (item: T) => string, prompt: string): T | undefined {
  const matches = items.filter(item => has(prompt, name(item))).sort((a, b) => norm(name(b)).length - norm(name(a)).length);
  const best = matches[0];
  if (!best || matches.slice(1).some(item => !has(norm(name(best)), name(item)))) return undefined;
  return best;
}

/** Baseline calculations from the same static market/level tables used by Tower Tools. */
export function answerCatalogCost(message: string): UniversalCommandResponse | null {
  const prompt = norm(message);
  if (!/\b(cost|costs|how (?:much|many|long)|max|maxed|maxing)\b/.test(prompt)
    || /\b(discount|discounted|relic|compare|sync|uptime|unlock|chart|graph|plot|enhancement|enhancements|worth|should)\b/.test(prompt)
    || /-\s*\d|\d[.,]\d|%/.test(message)) return null;
  if (/\b(workshop)\b/.test(prompt) && !/\b(lab|labs|research|shards?|stone|stones)\b/.test(prompt)) {
    const stat = uniqueLongest(getWorkshopStatDefinitions(), s => s.label, prompt);
    if (!stat) return null;
    const range = levels(prompt, stat.minLevel, stat.maxLevel);
    if (!range) return reply('Give me the starting and target levels for ' + stat.label + ' (valid: ' + stat.minLevel + '–' + stat.maxLevel + '), or ask for the cost to max from base.');
    const [start, target] = range;
    // Workshop rows price the step from their current level to the next level.
    const rows = stat.levels.filter(row => row.level >= start && row.level < target);
    const useCash = /\bcash\b/.test(prompt);
    const prices = rows.map(row => useCash ? row.cash : row.coins);
    if (rows.length !== target - start || prices.some(price => typeof price !== 'number' || !Number.isFinite(price) || price < 0)) return null;
    const total = prices.reduce((sum, value) => sum + value, 0);
    return reply('**Workshop ' + stat.label + ': ' + fmt(total) + (useCash ? ' cash' : ' coins') + '** from level '
      + start + ' to ' + target + '. Base prices, before discounts or free upgrades.');
  }
  if (/\b(lab|labs|research)\b/.test(prompt) && !/\b(stones?|medals?|shards?)\b/.test(prompt)) {
    const lab = uniqueLongest(getSharedToolLabs(), item => item.displayName ?? item.name, prompt);
    if (!lab?.levels?.length) return null;
    const max = Math.max(...lab.levels.map(row => row.level));
    const range = levels(prompt, 0, max);
    const label = lab.displayName ?? lab.name;
    if (!range) return reply('Give me the starting and target levels for ' + label + ' (valid: 0–' + max + '), or ask for the cost to max from base.');
    const [start, target] = range;
    const rows = buildLabProgressRows(lab, start, target, { labRelic: 0, labSpeed: 0, labDiscount: 0, speedUp: 1 });
    if (rows.length !== target - start) return null;
    const end = rows.at(-1);
    return reply('**' + label + ' lab:** ' + fmt(end?.cumulativeCoins ?? 0) + ' coins and '
      + (end?.cumulativeTimeHours ?? 0).toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' research hours from level '
      + start + ' to ' + target + '. Base time and prices, before lab speed, discounts, relics or boosts.');
  }
  if (/\bmodules?\b/.test(prompt) && /\b(shards?|coins?)\b/.test(prompt)
    && !/\b(reroll|substat|substats|merge|rarity|assist|step|steps)\b/.test(prompt)) {
    const max = moduleCostMaxLevel(MODULE_SHARD_COSTS);
    // The table caps at 300; an unspecified "max" may instead mean the module's rarity cap.
    if (!/\bto\s+(?:level\s+)?\d+\b/.test(prompt)) {
      return reply('What module level are you upgrading from and to? The level cap depends on rarity. For example, “module shard cost from level 60 to 100.”');
    }
    const range = levels(prompt, 1, max);
    if (!range) return reply('Give me valid module levels (1–' + max + ') with the target at or above the start.');
    const [start, target] = range;
    return reply('**Module level ' + start + ' → ' + target + '**: ' + fmt(sumModuleShardCostsBetween(start, target, 0))
      + ' shards and ' + fmt(sumModuleCoinCostsBetween(start, target, 0)) + ' coins, before discounts.');
  }
  return null;
}
