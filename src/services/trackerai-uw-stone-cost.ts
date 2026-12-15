import {
  formatGroupedToolNumber,
  getStaticUltimateWeaponsCatalog,
  sumUwStatCostsBetween,
} from '@tmrxjd/platform/tools';
import type { UniversalCommandResponse } from './universal-command-schema';

const weaponAliases: Readonly<Record<string, string>> = {
  bh: 'Black Hole', cf: 'Chrono Field', chronofield: 'Chrono Field', cl: 'Chain Lightning',
  dw: 'Death Wave', gt: 'Golden Tower', ilm: 'Inner Land Mines', 'inner landmines': 'Inner Land Mines',
  ps: 'Poison Swamp', sl: 'Spotlight', sm: 'Smart Missiles',
};

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const has = (prompt: string, term: string) => ` ${prompt} `.includes(` ${normalize(term)} `);

export function resolveNamedUltimateWeapon(message: string) {
  const prompt = normalize(message);
  const matches = getStaticUltimateWeaponsCatalog().filter(weapon => has(prompt, weapon.name)
    || Object.entries(weaponAliases).some(([alias, name]) => name === weapon.name && has(prompt, alias)));
  return matches.length === 1 ? matches[0] : null;
}

function respond(description: string): UniversalCommandResponse {
  return { command: 'ask', tier: 'bot-direct-calculator', answer: description,
    ui: { type: 'embed', title: 'TowerAI', description } };
}

/** Static stone costs only; no save reads, lab discounts, model math, or inferred progress. */
export function answerUltimateWeaponStoneCost(message: string): UniversalCommandResponse | null {
  const prompt = normalize(message);
  if (!/\b(cost|costs|stones?|max|maxed|maxing|how much)\b/.test(prompt) || /-\s*\d|\d[.,]\d/.test(message)) return null;
  if (/\b(labs?|coins?|medals?|sync|uptime|unlock|buy|purchase|worth|priority|chart|graph|plot)\b/.test(prompt)) return null;

  const weapon = resolveNamedUltimateWeapon(message);
  if (!weapon) return null;
  const baseNames = new Set(['damage', 'duration', 'cooldown', 'quantity', 'angle', 'chance', 'multiplier', 'size', 'speed']);
  const normalizedStatPrompt = prompt.replace(/\b(speed reduction|slowdown|slow)\b/g, 'speed')
    .replace(/\b(cd|cool down)\b/g, 'cooldown').replace(/\bdmg\b/g, 'damage');
  const explicitStats = weapon.stats.filter(stat => has(normalizedStatPrompt, stat.name));
  const includePlus = /\+/.test(message) || /\b(plus|uw plus)\b/.test(prompt)
    || explicitStats.some(stat => !baseNames.has(normalize(stat.name)));
  const combined = /\b(all|including|include|with|combined|both)\b/.test(prompt);
  const eligible = weapon.stats.filter(stat => combined && includePlus
    || baseNames.has(normalize(stat.name)) !== includePlus);
  const stats = explicitStats.length ? explicitStats : eligible;
  if (!stats.length) return null;

  const startMatch = /\bfrom\s+(?:level\s+)?(\d+)\b/.exec(prompt);
  const targetMatch = /\bto\s+(?:level\s+)?(\d+)\b/.exec(prompt);
  if (/\b(from|currently|current|remaining|my)\b/.test(prompt) && !startMatch) {
    return respond(`To calculate your remaining ${weapon.name} stones, give me the current upgrade level and target for each stat. For example: “${weapon.name} ${eligible[0]?.name ?? 'duration'} from level 5 to max”.`);
  }
  // Numeric values that are not explicit levels may be stat values such as 30 seconds.
  if (/\d/.test(prompt) && !/\blevels?\b/.test(prompt)) return null;
  if (/\b(levels?|target)\b/.test(prompt) && !startMatch && !targetMatch) return null;
  if (!startMatch && !targetMatch && !/\b(max|maxed|maxing)\b/.test(prompt)) {
    return respond(`Which ${weapon.name} stat and upgrade levels should I price? You can also ask “how much to max ${weapon.name}” for the full base cost.`);
  }
  const start = startMatch ? Number(startMatch[1]) : 0;
  const target = targetMatch ? Number(targetMatch[1]) : null;
  if (stats.length > 1 && (target !== null || start > 0)) {
    return respond(`For ${weapon.name}, each stat has its own level range. Name the stat to calculate a partial upgrade, or ask for the total from unupgraded to max.`);
  }

  const rows = stats.map(stat => {
    const max = Math.max(...stat.levels.map(entry => Number(entry.levels)));
    const end = target ?? max;
    return { name: stat.name, max, end, stones: sumUwStatCostsBetween({ ...stat, levels: stat.levels.map(entry => ({ ...entry, level: entry.levels })) }, start, end) };
  });
  if (rows.some(row => !Number.isSafeInteger(start) || !Number.isSafeInteger(row.end)
    || !Number.isFinite(row.max) || start > row.max || row.end > row.max || row.end < start)) {
    return respond(`Those upgrade levels are outside the supported range for ${weapon.name}. ${rows.map(row => `${row.name}: 0–${row.max}`).join('; ')}.`);
  }
  const total = formatGroupedToolNumber(rows.reduce((sum, row) => sum + row.stones, 0));
  const range = target === null ? `from upgrade level ${start} to max` : `from level ${start} to ${target}`;
  const details = rows.map(row => `• ${row.name}: ${formatGroupedToolNumber(row.stones)} stones`).join('\n');
  return respond(`**${weapon.name}: ${total} stones** ${range}${stats.length > 1 && !includePlus ? ' (base stats)' : ''}.\n${details}\nAlready unlocked; excludes unlock costs and labs${includePlus ? '' : ' and UW+'}.`);
}
