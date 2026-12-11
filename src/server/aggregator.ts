import type {
  ConversationRecord,
  ConversationStepsPayload,
  ConversationSummary,
  DailyStats,
  DashboardFilters,
  DashboardPayload,
  EnrichedStepUsage,
  LinkedThreadDetail,
  ModelStats,
  PricingConfig,
  StepUsage,
  TurnGroup,
  TurnPrompt,
} from "../shared/types.js";
import { calculateStepCost, matchPricingRule } from "./pricing.js";

function toLocalDateKey(isoStr: string): string {
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr.slice(0, 10);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getCutoffMs(days: number, now: Date): number | null {
  if (!days || days <= 0) return null;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - (days - 1));
  return start.getTime();
}

function getActivityCutoffMs(now: Date): number {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - (52 * 7 + start.getDay()));
  return start.getTime();
}

export function enrichSteps(
  steps: StepUsage[],
  pricingConfig: PricingConfig,
): EnrichedStepUsage[] {
  const sorted = [...steps].sort((a, b) => a.stepIndex - b.stepIndex);
  const enriched: EnrichedStepUsage[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const step = sorted[i];
    const prev = i > 0 ? sorted[i - 1] : null;

    let gapSeconds: number | null = null;
    if (prev) {
      const tCurr = Date.parse(step.createdAt);
      const tPrev = Date.parse(prev.createdAt);
      if (Number.isFinite(tCurr) && Number.isFinite(tPrev)) {
        gapSeconds = Math.max(0, Math.round((tCurr - tPrev) / 1000));
      }
    }

    let isCacheMiss = false;
    let missReason: string | undefined;

    if (prev) {
      if (prev.totalInputTokens > 0 && step.cacheReadTokens === 0) {
        isCacheMiss = true;
        if (gapSeconds !== null && gapSeconds >= 300) {
          missReason = `Cache expired (Idle ${Math.round(gapSeconds / 60)}m)`;
        } else {
          missReason = "Cache miss (context changed)";
        }
      } else if (
        prev.cacheHitRate >= 0.5 &&
        step.cacheHitRate < 0.2 &&
        step.totalInputTokens >= 2000
      ) {
        isCacheMiss = true;
        if (gapSeconds !== null && gapSeconds >= 300) {
          missReason = `Cache hit dropped to ${(step.cacheHitRate * 100).toFixed(1)}% (Idle ${Math.round(gapSeconds / 60)}m)`;
        } else {
          missReason = `Cache hit dropped to ${(step.cacheHitRate * 100).toFixed(1)}% (context changed)`;
        }
      }
    }

    const { rule } = matchPricingRule(step.model, pricingConfig);
    const { costUsd, savedUsd } = calculateStepCost(
      step.inputTokens,
      step.cacheReadTokens,
      step.outputTokens,
      rule,
    );

    enriched.push({
      ...step,
      gapSeconds,
      isCacheMiss,
      missReason,
      costUsd,
      savedUsd,
    });
  }

  return enriched;
}

function resolveRootConversationId(
  conversationId: string,
  parentById: Map<string, string>,
): string {
  let curr = conversationId;
  const visited = new Set<string>([curr]);
  while (true) {
    const parent = parentById.get(curr);
    if (!parent || visited.has(parent)) break;
    visited.add(parent);
    curr = parent;
  }
  return curr;
}

export function inferBtwParents(
  conversations: ConversationRecord[],
): ConversationRecord[] {
  return conversations.map((c) => {
    if (c.parentConversationId || c.firstStepIndex <= 0) {
      return c;
    }

    const btwFirstMs = Date.parse(c.firstAt);
    const btwCtx = c.steps[0]?.totalInputTokens ?? 0;

    let bestParentId: string | undefined;
    let bestScore: number | null = null;

    for (const p of conversations) {
      if (p.conversationId === c.conversationId) continue;
      if (p.surface !== c.surface) continue;
      if (p.isSubagent || p.firstStepIndex !== 0) continue;
      if (p.lastStepIndex < c.firstStepIndex - 2) continue;

      const pFirstMs = Date.parse(p.firstAt);
      if (Number.isFinite(btwFirstMs) && Number.isFinite(pFirstMs) && pFirstMs > btwFirstMs + 5_000) {
        continue;
      }

      // Find latest PLANNER_RESPONSE in candidate parent strictly before the fork step
      let ps: StepUsage | undefined;
      for (let i = p.steps.length - 1; i >= 0; i--) {
        const candidateStep = p.steps[i];
        if (candidateStep.stepIndex >= c.firstStepIndex) continue;
        const psMs = Date.parse(candidateStep.createdAt);
        if (Number.isFinite(btwFirstMs) && Number.isFinite(psMs) && psMs > btwFirstMs + 60_000) {
          continue;
        }
        ps = candidateStep;
        break;
      }
      if (!ps) continue;

      const stepDiff = c.firstStepIndex - ps.stepIndex;
      if (stepDiff < 1 || stepDiff > 40) continue;

      let ctxErr = 0;
      if (btwCtx > 0) {
        const parentCtx = ps.totalInputTokens + ps.outputTokens;
        if (parentCtx <= 0) continue;
        const ratio = btwCtx / parentCtx;
        const absDiff = Math.abs(btwCtx - parentCtx);
        if ((ratio < 0.65 || ratio > 1.5) && absDiff > 15_000) {
          continue;
        }
        ctxErr = Math.abs(1 - ratio);
      }

      const psMs = Date.parse(ps.createdAt);
      const timeDeltaSec =
        Number.isFinite(btwFirstMs) && Number.isFinite(psMs)
          ? Math.max(0, (btwFirstMs - psMs) / 1000)
          : 1e9;

      // Prefer the conversation active right before the /btw fork, then closest step & context size
      const score = timeDeltaSec + stepDiff * 10 + ctxErr * 300;
      if (bestScore === null || score < bestScore) {
        bestScore = score;
        bestParentId = p.conversationId;
      }
    }

    if (bestParentId) {
      return {
        ...c,
        parentConversationId: bestParentId,
        isSubagent: true,
        childKind: "btw",
      };
    }

    return {
      ...c,
      childKind: "btw",
    };
  });
}

export function groupStepsByTurn(
  steps: EnrichedStepUsage[],
  userInputs: TurnPrompt[],
): TurnGroup[] {
  if (steps.length === 0) return [];

  const sortedInputs = [...userInputs].sort((a, b) => a.stepIndex - b.stepIndex);
  const buckets = new Map<number, { prompt: string; steps: EnrichedStepUsage[] }>();

  for (const step of steps) {
    let matchedKey = -1;
    let matchedPrompt = sortedInputs.length === 0 ? "Conversation" : "Initial context";

    for (const ui of sortedInputs) {
      if (ui.stepIndex <= step.stepIndex) {
        matchedKey = ui.stepIndex;
        matchedPrompt = ui.prompt;
      } else {
        break;
      }
    }

    let bucket = buckets.get(matchedKey);
    if (!bucket) {
      bucket = { prompt: matchedPrompt, steps: [] };
      buckets.set(matchedKey, bucket);
    }
    bucket.steps.push(step);
  }

  const orderedKeys = Array.from(buckets.keys()).sort((a, b) => a - b);
  const turns: TurnGroup[] = [];

  for (let i = 0; i < orderedKeys.length; i++) {
    const turnIndex = i + 1;
    const bucket = buckets.get(orderedKeys[i])!;
    let inputTokens = 0;
    let cacheReadTokens = 0;
    let outputTokens = 0;
    let cacheMissCount = 0;
    let costUsd = 0;
    let savedUsd = 0;

    for (const s of bucket.steps) {
      s.turnIndex = turnIndex;
      inputTokens += s.inputTokens;
      cacheReadTokens += s.cacheReadTokens;
      outputTokens += s.outputTokens;
      if (s.isCacheMiss) cacheMissCount++;
      costUsd += s.costUsd;
      savedUsd += s.savedUsd;
    }

    const totalInputTokens = inputTokens + cacheReadTokens;
    const cacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : 0;

    turns.push({
      turnIndex,
      prompt: bucket.prompt,
      startedAt: bucket.steps[0].createdAt,
      endedAt: bucket.steps[bucket.steps.length - 1].createdAt,
      stepCount: bucket.steps.length,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      totalInputTokens,
      cacheHitRate,
      cacheMissCount,
      costUsd,
      savedUsd,
      steps: bucket.steps,
    });
  }

  return turns;
}

export function buildConversationSteps(
  conversation: ConversationRecord,
  pricingConfig: PricingConfig,
  allConversations?: ConversationRecord[],
): ConversationStepsPayload {
  const resolvedAll = allConversations ? inferBtwParents(allConversations) : undefined;
  const targetConversation =
    resolvedAll?.find((c) => c.conversationId === conversation.conversationId) ?? conversation;
  const enriched = enrichSteps(targetConversation.steps, pricingConfig);
  const turns = groupStepsByTurn(enriched, targetConversation.userInputs ?? []);

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let cacheMissCount = 0;
  let estimatedCostUsd = 0;
  let cacheSavingsUsd = 0;
  const modelCounts = new Map<string, number>();

  for (const s of enriched) {
    inputTokens += s.inputTokens;
    cacheReadTokens += s.cacheReadTokens;
    outputTokens += s.outputTokens;
    if (s.isCacheMiss) cacheMissCount++;
    estimatedCostUsd += s.costUsd;
    cacheSavingsUsd += s.savedUsd;
    modelCounts.set(s.model, (modelCounts.get(s.model) ?? 0) + 1);
  }

  let primaryModel = targetConversation.models[0] ?? "unknown";
  let maxCount = -1;
  for (const [m, count] of modelCounts.entries()) {
    if (count > maxCount) {
      maxCount = count;
      primaryModel = m;
    }
  }

  const totalInputTokens = inputTokens + cacheReadTokens;
  const cacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : 0;

  let parentConversation: { conversationId: string; title: string } | undefined;
  let subagents: LinkedThreadDetail[] | undefined;

  if (resolvedAll) {
    const convById = new Map<string, ConversationRecord>();
    const parentById = new Map<string, string>();
    for (const c of resolvedAll) {
      convById.set(c.conversationId, c);
      if (c.parentConversationId) {
        parentById.set(c.conversationId, c.parentConversationId);
      }
    }

    if (targetConversation.parentConversationId) {
      const parent = convById.get(targetConversation.parentConversationId);
      parentConversation = {
        conversationId: targetConversation.parentConversationId,
        title: parent?.title || targetConversation.parentConversationId.slice(0, 8),
      };
    }

    const childSummaries: LinkedThreadDetail[] = [];
    for (const c of resolvedAll) {
      if (c.conversationId === targetConversation.conversationId) continue;
      if (!c.parentConversationId) continue;
      const rootId = resolveRootConversationId(c.conversationId, parentById);
      if (
        rootId === targetConversation.conversationId ||
        c.parentConversationId === targetConversation.conversationId
      ) {
        const childDetail = buildConversationSteps(c, pricingConfig);
        childSummaries.push({
          ...childDetail.conversation,
          steps: childDetail.steps,
        });
      }
    }
    if (childSummaries.length > 0) {
      childSummaries.sort((a, b) => a.firstAt.localeCompare(b.firstAt));
      subagents = childSummaries;
    }
  }

  return {
    conversation: {
      conversationId: targetConversation.conversationId,
      surface: targetConversation.surface,
      title: targetConversation.title,
      firstAt: targetConversation.firstAt,
      lastAt: targetConversation.lastAt,
      primaryModel,
      stepCount: enriched.length,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      totalInputTokens,
      cacheHitRate,
      cacheMissCount,
      estimatedCostUsd,
      cacheSavingsUsd,
      parentConversationId: targetConversation.parentConversationId,
      isSubagent: targetConversation.isSubagent,
      childKind: targetConversation.childKind,
      subagentCount: subagents?.length ?? 0,
      subagents,
    },
    steps: enriched,
    turns,
    parentConversation,
    subagents,
  };
}

export function buildDashboardPayload(
  conversations: ConversationRecord[],
  pricingConfig: PricingConfig,
  filters: DashboardFilters,
  scannedRoots: string[],
  selectedConversationId?: string,
  now: Date = new Date(),
): DashboardPayload {
  const resolvedConversations = inferBtwParents(conversations);
  const cutoffMs = getCutoffMs(filters.days, now);
  const activityCutoffMs = getActivityCutoffMs(now);
  const searchLower = filters.search?.trim().toLowerCase() || "";
  const availableModelsSet = new Set<string>();

  const convById = new Map<string, ConversationRecord>();
  const parentById = new Map<string, string>();
  for (const conv of resolvedConversations) {
    convById.set(conv.conversationId, conv);
    if (conv.parentConversationId) {
      parentById.set(conv.conversationId, conv.parentConversationId);
    }
  }

  let totalInputUncached = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let totalSteps = 0;
  let totalCacheMisses = 0;
  let totalCostUsd = 0;
  let totalSavedUsd = 0;

  const dailyMap = new Map<string, DailyStats>();
  const activityMap = new Map<string, DailyStats>();
  const modelMap = new Map<string, ModelStats>();
  const convSummaries: ConversationSummary[] = [];

  for (const conv of resolvedConversations) {
    for (const m of conv.models) availableModelsSet.add(m);

    if (filters.surface !== "all" && conv.surface !== filters.surface) {
      continue;
    }
    if (searchLower) {
      const selfMatches =
        conv.title.toLowerCase().includes(searchLower) ||
        conv.conversationId.toLowerCase().includes(searchLower);
      let rootMatches = false;
      if (conv.parentConversationId) {
        const rootId = resolveRootConversationId(conv.conversationId, parentById);
        const rootConv = convById.get(rootId);
        if (rootConv) {
          rootMatches =
            rootConv.title.toLowerCase().includes(searchLower) ||
            rootConv.conversationId.toLowerCase().includes(searchLower);
        }
      }
      if (!selfMatches && !rootMatches) {
        continue;
      }
    }

    const enriched = enrichSteps(conv.steps, pricingConfig);

    for (const s of enriched) {
      if (filters.model && filters.model !== "all" && s.model !== filters.model) {
        continue;
      }
      const ts = Date.parse(s.createdAt);
      if (Number.isFinite(ts) && ts < activityCutoffMs) {
        continue;
      }
      const dateKey = toLocalDateKey(s.createdAt);
      const actEntry = activityMap.get(dateKey) ?? {
        date: dateKey,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalInputTokens: 0,
        cacheHitRate: 0,
        estimatedCostUsd: 0,
        cacheSavingsUsd: 0,
        stepCount: 0,
      };
      actEntry.inputTokens += s.inputTokens;
      actEntry.cacheReadTokens += s.cacheReadTokens;
      actEntry.outputTokens += s.outputTokens;
      actEntry.totalInputTokens += s.totalInputTokens;
      actEntry.estimatedCostUsd += s.costUsd;
      actEntry.cacheSavingsUsd += s.savedUsd;
      actEntry.stepCount += 1;
      activityMap.set(dateKey, actEntry);
    }

    const matchingSteps = enriched.filter((step) => {
      if (filters.model && filters.model !== "all" && step.model !== filters.model) {
        return false;
      }
      if (cutoffMs !== null) {
        const ts = Date.parse(step.createdAt);
        if (Number.isFinite(ts) && ts < cutoffMs) return false;
      }
      return true;
    });

    if (matchingSteps.length === 0) continue;

    let convInput = 0;
    let convCache = 0;
    let convOutput = 0;
    let convMiss = 0;
    let convCost = 0;
    let convSaved = 0;
    let convFirstAt = matchingSteps[0].createdAt;
    let convLastAt = matchingSteps[matchingSteps.length - 1].createdAt;
    const convModelCounts = new Map<string, number>();

    for (const s of matchingSteps) {
      convInput += s.inputTokens;
      convCache += s.cacheReadTokens;
      convOutput += s.outputTokens;
      if (s.isCacheMiss) convMiss++;
      convCost += s.costUsd;
      convSaved += s.savedUsd;
      if (s.createdAt < convFirstAt) convFirstAt = s.createdAt;
      if (s.createdAt > convLastAt) convLastAt = s.createdAt;
      convModelCounts.set(s.model, (convModelCounts.get(s.model) ?? 0) + 1);

      // Daily bucket
      const dateKey = toLocalDateKey(s.createdAt);
      const dayEntry = dailyMap.get(dateKey) ?? {
        date: dateKey,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalInputTokens: 0,
        cacheHitRate: 0,
        estimatedCostUsd: 0,
        cacheSavingsUsd: 0,
        stepCount: 0,
      };
      dayEntry.inputTokens += s.inputTokens;
      dayEntry.cacheReadTokens += s.cacheReadTokens;
      dayEntry.outputTokens += s.outputTokens;
      dayEntry.totalInputTokens += s.totalInputTokens;
      dayEntry.estimatedCostUsd += s.costUsd;
      dayEntry.cacheSavingsUsd += s.savedUsd;
      dayEntry.stepCount += 1;
      dailyMap.set(dateKey, dayEntry);

      // Model bucket
      const modelEntry = modelMap.get(s.model) ?? {
        model: s.model,
        stepCount: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalInputTokens: 0,
        cacheHitRate: 0,
        estimatedCostUsd: 0,
        cacheSavingsUsd: 0,
      };
      modelEntry.stepCount += 1;
      modelEntry.inputTokens += s.inputTokens;
      modelEntry.cacheReadTokens += s.cacheReadTokens;
      modelEntry.outputTokens += s.outputTokens;
      modelEntry.totalInputTokens += s.totalInputTokens;
      modelEntry.estimatedCostUsd += s.costUsd;
      modelEntry.cacheSavingsUsd += s.savedUsd;
      modelMap.set(s.model, modelEntry);
    }

    totalInputUncached += convInput;
    totalCacheRead += convCache;
    totalOutput += convOutput;
    totalSteps += matchingSteps.length;
    totalCacheMisses += convMiss;
    totalCostUsd += convCost;
    totalSavedUsd += convSaved;

    let primaryModel = matchingSteps[0].model;
    let maxCount = -1;
    for (const [m, count] of convModelCounts.entries()) {
      if (count > maxCount) {
        maxCount = count;
        primaryModel = m;
      }
    }

    const convTotalInput = convInput + convCache;
    convSummaries.push({
      conversationId: conv.conversationId,
      surface: conv.surface,
      title: conv.title,
      firstAt: convFirstAt,
      lastAt: convLastAt,
      primaryModel,
      stepCount: matchingSteps.length,
      inputTokens: convInput,
      cacheReadTokens: convCache,
      outputTokens: convOutput,
      totalInputTokens: convTotalInput,
      cacheHitRate: convTotalInput > 0 ? convCache / convTotalInput : 0,
      cacheMissCount: convMiss,
      estimatedCostUsd: convCost,
      cacheSavingsUsd: convSaved,
      parentConversationId: conv.parentConversationId,
      isSubagent: conv.isSubagent,
      childKind: conv.childKind,
      subagentCount: 0,
    });
  }

  const groupedMap = new Map<string, ConversationSummary>();

  for (const s of convSummaries) {
    const rootId = resolveRootConversationId(s.conversationId, parentById);
    if (rootId === s.conversationId) {
      const existing = groupedMap.get(s.conversationId);
      if (!existing) {
        groupedMap.set(s.conversationId, { ...s });
      } else {
        // Merge into wrapper that may have been created by an earlier child
        const mergedTotalInput = existing.totalInputTokens + s.totalInputTokens;
        const mergedCacheRead = existing.cacheReadTokens + s.cacheReadTokens;
        groupedMap.set(s.conversationId, {
          ...s,
          stepCount: existing.stepCount + s.stepCount,
          inputTokens: existing.inputTokens + s.inputTokens,
          cacheReadTokens: mergedCacheRead,
          outputTokens: existing.outputTokens + s.outputTokens,
          totalInputTokens: mergedTotalInput,
          cacheHitRate: mergedTotalInput > 0 ? mergedCacheRead / mergedTotalInput : 0,
          cacheMissCount: existing.cacheMissCount + s.cacheMissCount,
          estimatedCostUsd: existing.estimatedCostUsd + s.estimatedCostUsd,
          cacheSavingsUsd: existing.cacheSavingsUsd + s.cacheSavingsUsd,
          firstAt: existing.firstAt < s.firstAt ? existing.firstAt : s.firstAt,
          lastAt: existing.lastAt > s.lastAt ? existing.lastAt : s.lastAt,
          subagentCount: existing.subagentCount,
          subagents: existing.subagents,
        });
      }
      continue;
    }

    const parentRecord = convById.get(rootId);
    if (!parentRecord) {
      // Orphaned subagent whose parent directory no longer exists
      groupedMap.set(s.conversationId, { ...s });
      continue;
    }

    let target = groupedMap.get(rootId);
    if (!target) {
      target = {
        conversationId: parentRecord.conversationId,
        surface: parentRecord.surface,
        title: parentRecord.title,
        firstAt: s.firstAt,
        lastAt: s.lastAt,
        primaryModel: s.primaryModel,
        stepCount: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalInputTokens: 0,
        cacheHitRate: 0,
        cacheMissCount: 0,
        estimatedCostUsd: 0,
        cacheSavingsUsd: 0,
        parentConversationId: parentRecord.parentConversationId,
        isSubagent: parentRecord.isSubagent,
        subagentCount: 0,
        subagents: [],
      };
      groupedMap.set(rootId, target);
    }

    target.stepCount += s.stepCount;
    target.inputTokens += s.inputTokens;
    target.cacheReadTokens += s.cacheReadTokens;
    target.outputTokens += s.outputTokens;
    target.totalInputTokens += s.totalInputTokens;
    target.cacheHitRate =
      target.totalInputTokens > 0 ? target.cacheReadTokens / target.totalInputTokens : 0;
    target.cacheMissCount += s.cacheMissCount;
    target.estimatedCostUsd += s.estimatedCostUsd;
    target.cacheSavingsUsd += s.cacheSavingsUsd;
    if (s.firstAt < target.firstAt) target.firstAt = s.firstAt;
    if (s.lastAt > target.lastAt) target.lastAt = s.lastAt;
    target.subagentCount += 1;
    if (!target.subagents) target.subagents = [];
    target.subagents.push(s);
  }

  for (const c of groupedMap.values()) {
    if (c.subagents && c.subagents.length > 1) {
      c.subagents.sort((a, b) => a.firstAt.localeCompare(b.firstAt));
    }
  }

  const finalConversations = Array.from(groupedMap.values());

  // Zero-fill daily range for <= 30 days so charts look continuous
  if (filters.days > 0 && filters.days <= 30) {
    for (let i = filters.days - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      d.setDate(d.getDate() - i);
      const dateKey = toLocalDateKey(d.toISOString());
      if (!dailyMap.has(dateKey)) {
        dailyMap.set(dateKey, {
          date: dateKey,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalInputTokens: 0,
          cacheHitRate: 0,
          estimatedCostUsd: 0,
          cacheSavingsUsd: 0,
          stepCount: 0,
        });
      }
    }
  }

  const daily = Array.from(dailyMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      ...d,
      cacheHitRate:
        d.totalInputTokens > 0 ? d.cacheReadTokens / d.totalInputTokens : 0,
    }));

  const activityDaily = Array.from(activityMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      ...d,
      cacheHitRate:
        d.totalInputTokens > 0 ? d.cacheReadTokens / d.totalInputTokens : 0,
    }));

  const byModel = Array.from(modelMap.values())
    .map((m) => ({
      ...m,
      cacheHitRate:
        m.totalInputTokens > 0 ? m.cacheReadTokens / m.totalInputTokens : 0,
    }))
    .sort((a, b) => b.totalInputTokens + b.outputTokens - (a.totalInputTokens + a.outputTokens));

  finalConversations.sort((a, b) => b.lastAt.localeCompare(a.lastAt));

  const totalInputTokens = totalInputUncached + totalCacheRead;
  const totalTokens = totalInputTokens + totalOutput;
  const cacheHitRate = totalInputTokens > 0 ? totalCacheRead / totalInputTokens : 0;
  const baselineCost = totalCostUsd + totalSavedUsd;
  const savingsRate = baselineCost > 0 ? totalSavedUsd / baselineCost : 0;

  return {
    generatedAt: now.toISOString(),
    filters,
    availableModels: Array.from(availableModelsSet).sort(),
    scannedRoots,
    conversationCount: finalConversations.length,
    summary: {
      totalTokens,
      inputTokens: totalInputUncached,
      cacheReadTokens: totalCacheRead,
      outputTokens: totalOutput,
      totalInputTokens,
      cacheHitRate,
      stepCount: totalSteps,
      cacheMissCount: totalCacheMisses,
      estimatedCostUsd: totalCostUsd,
      cacheSavingsUsd: totalSavedUsd,
      savingsRate,
    },
    daily,
    activityDaily,
    byModel,
    conversations: finalConversations.slice(0, 100),
    selectedConversationId,
  };
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function formatTextSummary(payload: DashboardPayload): string {
  const s = payload.summary;
  const periodLabel = payload.filters.days > 0 ? `Last ${payload.filters.days} days` : "All time";
  const hitPct = (s.cacheHitRate * 100).toFixed(1);
  const savePct = (s.savingsRate * 100).toFixed(1);

  const lines: string[] = [
    `### Token Usage & Cache Hit Summary (${periodLabel} / ${payload.filters.surface})`,
    `- **Total tokens**: ${fmtTokens(s.totalTokens)} (uncached ${fmtTokens(s.inputTokens)} + cached ${fmtTokens(s.cacheReadTokens)} + output ${fmtTokens(s.outputTokens)})`,
    `- **Cache hit rate**: ${hitPct}% (${s.stepCount} calls, ${s.cacheMissCount} cache misses across ${payload.conversationCount} conversations)`,
    `- **Estimated cost**: $${s.estimatedCostUsd.toFixed(4)} (saved $${s.cacheSavingsUsd.toFixed(4)}, ${savePct}% lower than uncached)`,
  ];

  if (payload.byModel.length > 0) {
    lines.push("", "**Model breakdown**:");
    for (const m of payload.byModel.slice(0, 8)) {
      lines.push(
        `- \`${m.model}\`: ${fmtTokens(m.totalInputTokens + m.outputTokens)} total, ${(m.cacheHitRate * 100).toFixed(1)}% hit rate, $${m.estimatedCostUsd.toFixed(4)}`,
      );
    }
  }

  return lines.join("\n");
}
