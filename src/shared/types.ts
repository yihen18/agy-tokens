export type Surface = "app" | "cli" | "ide" | "custom";
export type ChildKind = "subagent" | "btw";

export interface StepUsage {
  stepIndex: number;
  createdAt: string;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalInputTokens: number;
  cacheHitRate: number;
  toolNames: string[];
}

export interface TurnPrompt {
  stepIndex: number;
  createdAt: string;
  prompt: string;
}

export interface EnrichedStepUsage extends StepUsage {
  turnIndex?: number;
  gapSeconds: number | null;
  isCacheMiss: boolean;
  missReason?: string;
  costUsd: number;
  savedUsd: number;
}

export interface TurnGroup {
  turnIndex: number;
  prompt: string;
  startedAt: string;
  endedAt: string;
  stepCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalInputTokens: number;
  cacheHitRate: number;
  cacheMissCount: number;
  costUsd: number;
  savedUsd: number;
  steps: EnrichedStepUsage[];
}

export interface ConversationRecord {
  conversationId: string;
  surface: Surface;
  filePath: string;
  title: string;
  firstAt: string;
  lastAt: string;
  models: string[];
  steps: StepUsage[];
  userInputs: TurnPrompt[];
  parentConversationId?: string;
  isSubagent: boolean;
  firstStepIndex: number;
  lastStepIndex: number;
  childKind?: ChildKind;
}

export interface PricingRule {
  id: string;
  pattern: string;
  label: string;
  inputPerM: number;
  cacheReadPerM: number;
  outputPerM: number;
}

export interface PricingConfig {
  version: number;
  currency: "USD";
  rules: PricingRule[];
}

export interface DashboardFilters {
  days: number; // 1 | 7 | 30 | 90 | 0 (0 = all time)
  surface: "all" | Surface;
  model?: string;
  search?: string;
}

export interface DashboardSummary {
  totalTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalInputTokens: number;
  cacheHitRate: number;
  stepCount: number;
  cacheMissCount: number;
  estimatedCostUsd: number;
  cacheSavingsUsd: number;
  savingsRate: number;
}

export interface DailyStats {
  date: string; // YYYY-MM-DD
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalInputTokens: number;
  cacheHitRate: number;
  estimatedCostUsd: number;
  cacheSavingsUsd: number;
  stepCount: number;
}

export interface ModelStats {
  model: string;
  stepCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalInputTokens: number;
  cacheHitRate: number;
  estimatedCostUsd: number;
  cacheSavingsUsd: number;
}

export interface ConversationSummary {
  conversationId: string;
  surface: Surface;
  title: string;
  firstAt: string;
  lastAt: string;
  primaryModel: string;
  stepCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalInputTokens: number;
  cacheHitRate: number;
  cacheMissCount: number;
  estimatedCostUsd: number;
  cacheSavingsUsd: number;
  parentConversationId?: string;
  isSubagent: boolean;
  childKind?: ChildKind;
  subagentCount: number;
  subagents?: ConversationSummary[];
}

export interface DashboardPayload {
  generatedAt: string;
  filters: DashboardFilters;
  availableModels: string[];
  scannedRoots: string[];
  conversationCount: number;
  summary: DashboardSummary;
  daily: DailyStats[];
  activityDaily: DailyStats[];
  byModel: ModelStats[];
  conversations: ConversationSummary[];
  selectedConversationId?: string;
}

export interface LinkedThreadDetail extends ConversationSummary {
  steps: EnrichedStepUsage[];
}

export interface ConversationStepsPayload {
  conversation: ConversationSummary;
  steps: EnrichedStepUsage[];
  turns: TurnGroup[];
  parentConversation?: { conversationId: string; title: string };
  subagents?: LinkedThreadDetail[];
}
