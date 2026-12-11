import fs from "node:fs";
import path from "node:path";
import type { PricingConfig, PricingRule } from "../shared/types.js";

export const DEFAULT_PRICING_CONFIG: PricingConfig = {
  version: 1,
  currency: "USD",
  rules: [
    {
      id: "gemini-4-carbon",
      pattern: "gemini-4-carbon",
      label: "Gemini 4 Carbon",
      inputPerM: 4.0,
      cacheReadPerM: 0.2,
      outputPerM: 20.0,
    },
    {
      id: "gemini-4-hydrogen",
      pattern: "gemini-4-hydrogen",
      label: "Gemini 4 Hydrogen",
      inputPerM: 1.5,
      cacheReadPerM: 0.075,
      outputPerM: 7.5,
    },
    {
      id: "gemini-4-neon",
      pattern: "gemini-4-neon",
      label: "Gemini 4 Neon",
      inputPerM: 3.0,
      cacheReadPerM: 0.15,
      outputPerM: 15.0,
    },
    {
      id: "opus-5-5",
      pattern: "opus",
      label: "Claude Opus 5.5",
      inputPerM: 4.0,
      cacheReadPerM: 0.2,
      outputPerM: 20.0,
    },
    {
      id: "sonnet-5-5",
      pattern: "sonnet",
      label: "Claude Sonnet 5.5",
      inputPerM: 2.0,
      cacheReadPerM: 0.1,
      outputPerM: 10.0,
    },
    {
      id: "fallback",
      pattern: "*",
      label: "Fallback",
      inputPerM: 3.0,
      cacheReadPerM: 0.15,
      outputPerM: 15.0,
    },
  ],
};

function pricingFilePath(dataDir: string): string {
  return path.join(dataDir, "pricing.json");
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, filePath);
}

export function cloneDefaultPricingConfig(): PricingConfig {
  return {
    version: DEFAULT_PRICING_CONFIG.version,
    currency: "USD",
    rules: DEFAULT_PRICING_CONFIG.rules.map((r) => ({ ...r })),
  };
}

export function normalizePricingConfig(raw: unknown): PricingConfig {
  if (!raw || typeof raw !== "object") {
    return cloneDefaultPricingConfig();
  }
  const obj = raw as Record<string, unknown>;
  const rawRules = Array.isArray(obj.rules) ? obj.rules : [];
  const rules: PricingRule[] = [];

  for (let i = 0; i < rawRules.length; i++) {
    const r = rawRules[i];
    if (!r || typeof r !== "object") continue;
    const item = r as Record<string, unknown>;
    const pattern = typeof item.pattern === "string" ? item.pattern.trim() : "";
    if (!pattern) continue;
    const inputPerM = Number(item.inputPerM);
    const cacheReadPerM = Number(item.cacheReadPerM);
    const outputPerM = Number(item.outputPerM);
    if (!Number.isFinite(inputPerM) || inputPerM < 0) continue;
    if (!Number.isFinite(cacheReadPerM) || cacheReadPerM < 0) continue;
    if (!Number.isFinite(outputPerM) || outputPerM < 0) continue;

    rules.push({
      id:
        typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : `rule-${i + 1}`,
      pattern,
      label:
        typeof item.label === "string" && item.label.trim()
          ? item.label.trim()
          : pattern,
      inputPerM,
      cacheReadPerM,
      outputPerM,
    });
  }

  if (rules.length === 0) {
    return cloneDefaultPricingConfig();
  }

  if (!rules.some((r) => r.pattern === "*")) {
    rules.push({
      id: "fallback",
      pattern: "*",
      label: "Fallback",
      inputPerM: 3.0,
      cacheReadPerM: 0.15,
      outputPerM: 15.0,
    });
  }

  return {
    version: DEFAULT_PRICING_CONFIG.version,
    currency: "USD",
    rules,
  };
}

interface PersistedPricingFile extends PricingConfig {
  knownBuiltinIds?: string[];
}

export function mergeNewBuiltins(
  config: PricingConfig,
  knownBuiltinIds: readonly string[],
  builtinRules: readonly PricingRule[] = DEFAULT_PRICING_CONFIG.rules,
): PricingConfig {
  const knownSet = new Set(knownBuiltinIds);
  const existingIds = new Set(config.rules.map((r) => r.id));
  const existingPatterns = new Set(config.rules.map((r) => r.pattern.toLowerCase()));

  const additions: PricingRule[] = [];
  for (const b of builtinRules) {
    if (b.pattern === "*") continue;
    if (knownSet.has(b.id)) continue;
    if (existingIds.has(b.id)) continue;
    if (existingPatterns.has(b.pattern.toLowerCase())) continue;
    additions.push({ ...b });
  }

  if (additions.length === 0) {
    return config;
  }

  const rules = [...config.rules];
  const fallbackIdx = rules.findIndex((r) => r.pattern === "*");
  if (fallbackIdx >= 0) {
    rules.splice(fallbackIdx, 0, ...additions);
  } else {
    rules.push(...additions);
  }

  return {
    ...config,
    rules,
  };
}

export function loadPricingConfig(dataDir: string): PricingConfig {
  const filePath = pricingFilePath(dataDir);
  if (!fs.existsSync(filePath)) {
    return cloneDefaultPricingConfig();
  }

  try {
    const text = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(text) as unknown;
    const normalized = normalizePricingConfig(parsed);
    if (
      parsed &&
      typeof parsed === "object" &&
      Array.isArray((parsed as PersistedPricingFile).knownBuiltinIds)
    ) {
      const knownIds = (parsed as PersistedPricingFile).knownBuiltinIds!.filter(
        (id): id is string => typeof id === "string" && id.trim().length > 0,
      );
      return mergeNewBuiltins(normalized, knownIds);
    }
    return normalized;
  } catch (err) {
    console.error("[agy-tokens] Failed to parse pricing.json, using defaults:", err);
    return cloneDefaultPricingConfig();
  }
}

export function savePricingConfig(dataDir: string, config: PricingConfig): PricingConfig {
  const normalized = normalizePricingConfig(config);
  const persisted: PersistedPricingFile = {
    ...normalized,
    knownBuiltinIds: DEFAULT_PRICING_CONFIG.rules.map((r) => r.id),
  };
  atomicWriteJson(pricingFilePath(dataDir), persisted);
  return normalized;
}

export function resetPricingConfig(dataDir: string): PricingConfig {
  fs.rmSync(pricingFilePath(dataDir), { force: true });
  return cloneDefaultPricingConfig();
}

export function matchPricingRule(
  model: string,
  config: PricingConfig,
): { rule: PricingRule; isFallback: boolean } {
  const lower = model.toLowerCase();
  for (const rule of config.rules) {
    if (rule.pattern === "*") continue;
    if (lower.includes(rule.pattern.toLowerCase())) {
      return { rule, isFallback: false };
    }
  }
  const fallback = config.rules.find((r) => r.pattern === "*");
  if (fallback) {
    return { rule: fallback, isFallback: true };
  }
  return {
    rule: {
      id: "fallback",
      pattern: "*",
      label: "Fallback",
      inputPerM: 3.0,
      cacheReadPerM: 0.15,
      outputPerM: 15.0,
    },
    isFallback: true,
  };
}

export function calculateStepCost(
  inputTokens: number,
  cacheReadTokens: number,
  outputTokens: number,
  rule: PricingRule,
): { costUsd: number; savedUsd: number } {
  const uncachedCost = (inputTokens / 1_000_000) * rule.inputPerM;
  const cacheReadCost = (cacheReadTokens / 1_000_000) * rule.cacheReadPerM;
  const outputCost = (outputTokens / 1_000_000) * rule.outputPerM;
  const costUsd = uncachedCost + cacheReadCost + outputCost;
  const savedUsd =
    (cacheReadTokens / 1_000_000) * Math.max(0, rule.inputPerM - rule.cacheReadPerM);
  return { costUsd, savedUsd };
}
