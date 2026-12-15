import {
  preloadTrackerAiNodeSemanticRuntime,
  searchTrackerAiKnowledgeBase,
  type TrackerAiNodeKbSearchResult,
} from '@tmrxjd/platform/node';
import {
  buildTrackerAiSupportingSharedChartCandidates,
  getAllChartPaths,
  summarizeCanonicalToolDataset,
  type SharedChartPath,
} from '@tmrxjd/platform/tools';
import type { UniversalCommandResponse } from './universal-command-schema';
import { logger } from '../core/logger';
import { loadTrackerAiKbArtifactBundle } from './trackerai-kb-artifact';
import { runTrackerAiCloudAnswer } from './trackerai-cloud-ai';
import { runDirectTrackerAiCalculatorCommand } from './trackerai-direct-calculator';
import { answerCatalogCost } from './trackerai-catalog-cost';
import { answerUltimateWeaponStoneCost, resolveNamedUltimateWeapon } from './trackerai-uw-stone-cost';
import { buildTrackerAiSupportingChartAttachment } from './trackerai-shared-chart';

type RunTrackerAiAskCommandOptions = {
  message: string;
  deepReasoning?: boolean;
  userId?: string;
  username?: string;
};

function createEmbedResponse(options: {
  description: string;
  artifactVersion?: string | null;
  embeddingModelId?: string | null;
  route?: string;
  matches?: number;
  tier?: string;
  relevantChartTitle?: string | null;
  relevantChartPathId?: string | null;
  attachments?: UniversalCommandResponse['attachments'];
}): UniversalCommandResponse {
  const description = options.description.length > 4096 ? options.description.slice(0, 4095) + '…' : options.description;
  return {
    command: 'ask',
    tier: options.tier || 'bot-local-kb',
    answer: description,
    ui: {
      type: 'embed',
      title: 'TowerAI',
      description,
    },
    attachments: options.attachments,
  };
}

function buildDeterministicFallback(searchResult: TrackerAiNodeKbSearchResult): string {
  const topChunks = searchResult.chunks.slice(0, 2);
  if (topChunks.length === 0) {
    return 'I could not find enough grounded context to answer that confidently.';
  }

  return topChunks
    .map(chunk => `**${chunk.title}**\n${chunk.text}`)
    .join('\n\n');
}


type SharedChartCandidate = ReturnType<typeof buildTrackerAiSupportingSharedChartCandidates>[number];

function getGroundedChartCandidates(prompt: string, context: string, knowledgeOnly: boolean): SharedChartCandidate[] {
  const requestedCategories: ReadonlyArray<[RegExp, readonly string[]]> = [
    [/\b(?:ultimate weapons?|stones?|chronofield|chrono field|cf|black hole|bh|golden tower|gt|death wave|dw)\b/i, ['Ultimate Weapons']],
    [/\b(?:labs?|research|cells)\b/i, ['Labs', 'Milestones']],
    [/\b(?:cards?|mastery|masteries)\b/i, ['Cards', 'Masteries']],
    [/\b(?:modules?|shards?|substats?)\b/i, ['Modules']],
    [/\b(?:guilds?|guardians?)\b/i, ['Guilds']],
    [/\b(?:vault|harmony tree|power tree)\b/i, ['Vault']],
    [/\b(?:enemies|enemy|elites?)\b/i, ['Enemies']],
    [/\b(?:bots?|medals?|gb)\b/i, ['Bots']],
    [/\bmilestones?\b/i, ['Milestones']],
  ];
  const allowed = new Set(requestedCategories.flatMap(([pattern, categories]) => pattern.test(prompt) ? categories : []));
  if (!knowledgeOnly && allowed.size === 0) return [];
  const candidates = buildTrackerAiSupportingSharedChartCandidates(prompt, '', allowed.size ? getAllChartPaths().length : 3, context)
    .filter(candidate => candidate.score > 0 && (!allowed.size || allowed.has(candidate.category)));
  const weaponCost = /\b(?:stone costs?|costs? (?:in|of) stones?)\b/i.test(prompt) && /\b(?:chart|graph|plot)\b/i.test(prompt);
  if (weaponCost) {
    const weapon = resolveNamedUltimateWeapon(prompt);
    const itemKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
    const exact = candidates.find(candidate => candidate.subcategory === 'Stone Costs'
      && (!weapon || itemKey(candidate.item) === itemKey(weapon.name)));
    if (exact) return [exact, ...candidates.filter(candidate => candidate !== exact)].slice(0, 3);
  }
  return candidates.slice(0, 3);
}

function buildAugmentedKnowledgeContext(baseContext: string, candidates: readonly SharedChartCandidate[]): string {
  if (candidates.length === 0) {
    return baseContext;
  }

  const candidatesBlock = candidates.map(candidate => {
    const datasetSummary = summarizeCanonicalToolDataset(candidate.rendererKey, candidate.args);
    const previewColumns = candidate.previewColumns.length > 0
      ? candidate.previewColumns.join(' | ')
      : 'none';
    const previewRows = candidate.previewSampleRows.length > 0
      ? candidate.previewSampleRows.map((row, index) => `row ${index + 1}: ${row.join(' | ')}`).join('\n')
      : 'none';
    const datasetOverview = datasetSummary?.overview ?? 'none';
    const datasetAxis = datasetSummary?.axisSummary ?? 'none';
    const datasetColumns = datasetSummary?.columnSummaries.length
      ? datasetSummary.columnSummaries.map(summary => summary.summary).join('\n')
      : 'none';

    return [
      `<candidate id="${candidate.pathId}">`,
      `<title>${candidate.title}</title>`,
      `<category>${candidate.category}</category>`,
      `<subcategory>${candidate.subcategory}</subcategory>`,
      `<item>${candidate.item}</item>`,
      `<description>${candidate.description || 'none'}</description>`,
      `<renderer_key>${candidate.rendererKey || 'none'}</renderer_key>`,
      `<preview_title>${candidate.previewTitle || 'none'}</preview_title>`,
      `<preview_columns>${previewColumns}</preview_columns>`,
      `<preview_row_count>${candidate.previewRowCount}</preview_row_count>`,
      `<preview_rows>\n${previewRows}\n</preview_rows>`,
      `<dataset_overview>${datasetOverview}</dataset_overview>`,
      `<dataset_axis>${datasetAxis}</dataset_axis>`,
      `<dataset_columns>\n${datasetColumns}\n</dataset_columns>`,
      `</candidate>`,
    ].join('\n');
  }).join('\n\n');

  return [
    baseContext,
    '<supporting_shared_chart_candidates>',
    candidatesBlock,
    '</supporting_shared_chart_candidates>',
  ].filter(Boolean).join('\n\n');
}

export async function runTrackerAiAskCommand(options: RunTrackerAiAskCommandOptions): Promise<UniversalCommandResponse> {
  const message = String(options.message || '').trim();
  if (!message) {
    return createEmbedResponse({
      description: 'Please enter a message.',
      route: 'clarification_needed',
      matches: 0,
    });
  }

  const catalogCost = answerCatalogCost(message) ?? answerUltimateWeaponStoneCost(message);
  if (catalogCost) return catalogCost;

  const bundle = await loadTrackerAiKbArtifactBundle(false);
  const searchResult = await searchTrackerAiKnowledgeBase({
    bundle,
    prompt: message,
    maxChunks: options.deepReasoning === true ? 8 : 6,
  });

  if (searchResult.route === 'calculator_request' || searchResult.route === 'hybrid') {
    const direct = await runDirectTrackerAiCalculatorCommand({ message, userId: options.userId });
    if (direct) return direct;
  }

  if (searchResult.route === 'clarification_needed') {
    return createEmbedResponse({ description: 'Which Tower mechanic, upgrade, or tool do you want help with?' });
  }

  // The route describes the user's intent, not what the Discord bot is allowed to execute.
  // An unmatched calculator/shortcut still gets a grounded read-only answer, never an invented calculation.
  if (!searchResult.context?.trim() || searchResult.matches === 0) {
    return createEmbedResponse({
      description: 'I don’t have enough verified Tower data to answer that yet. Name the exact stat, tool, or mechanic and include any levels or values you want me to use.',
    });
  }


  const knowledgeOnly = searchResult.route === 'knowledge_answer';
  const candidates = getGroundedChartCandidates(message, searchResult.context, knowledgeOnly);
  const selectedPath: SharedChartPath | undefined = knowledgeOnly ? undefined : candidates[0]?.path;
  const wantsChart = knowledgeOnly || (selectedPath && /\b(?:chart|graph|plot)\b/i.test(message));
  const supportingChart = wantsChart ? await buildTrackerAiSupportingChartAttachment({
    prompt: message,
    knowledgeContext: searchResult.context,
    userId: options.userId,
    selectedPath,
  }).catch(() => {
    logger.warn('TowerAI supporting chart unavailable; continuing with the text answer.');
    return null;
  }) : null;
  const augmentedKnowledgeContext = buildAugmentedKnowledgeContext(searchResult.context, candidates);

  try {
    const cloudResult = await runTrackerAiCloudAnswer({
      prompt: message,
      knowledgeContext: augmentedKnowledgeContext,
      deepReasoning: options.deepReasoning,
    });

    return createEmbedResponse({
      description: cloudResult.text,
      artifactVersion: searchResult.artifactVersion,
      embeddingModelId: searchResult.embeddingModelId,
      route: searchResult.route,
      matches: searchResult.matches,
      tier: 'bot-local-kb-cloud-reasoning',
      relevantChartTitle: supportingChart?.title ?? null,
      relevantChartPathId: supportingChart?.pathId ?? null,
      attachments: supportingChart ? [supportingChart.attachment] : undefined,
    });
  } catch (error) {
    logger.warn('TowerAI cloud reasoning failed; falling back to deterministic KB summary.', {
      userId: options.userId,
      username: options.username,
      error,
    });

    return createEmbedResponse({
      description: (searchResult.route === 'calculator_request' || searchResult.route === 'hybrid'
        ? 'I couldn’t verify an exact calculation for this request. Here’s the relevant Tower reference:' + '\n\n'
        : '') + buildDeterministicFallback(searchResult),
      artifactVersion: searchResult.artifactVersion,
      embeddingModelId: searchResult.embeddingModelId,
      route: searchResult.route,
      matches: searchResult.matches,
      tier: 'bot-local-kb-fallback',
      relevantChartTitle: supportingChart?.title ?? null,
      relevantChartPathId: supportingChart?.pathId ?? null,
      attachments: supportingChart ? [supportingChart.attachment] : undefined,
    });
  }
}

let prewarmInFlight: Promise<void> | null = null;

export async function prewarmTrackerAiAskRuntime(): Promise<void> {
  if (prewarmInFlight) {
    return prewarmInFlight;
  }

  prewarmInFlight = (async () => {
    try {
      await Promise.all([
        loadTrackerAiKbArtifactBundle(false),
        preloadTrackerAiNodeSemanticRuntime(),
      ]);
      logger.info('TowerAI bot-local KB runtime prewarmed.');
    } catch (error) {
      logger.warn('TowerAI bot-local KB runtime prewarm failed.', error);
    }
  })().finally(() => {
    prewarmInFlight = null;
  });

  return prewarmInFlight;
}
