import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ConversationRecord,
  StepUsage,
  Surface,
  TurnPrompt,
} from "../shared/types.js";

export interface BrainRoot {
  surface: Surface;
  path: string;
}

interface CachedFileEntry {
  conversationId: string;
  surface: Surface;
  filePath: string;
  mtimeMs: number;
  size: number;
  byteOffset: number;
  title: string;
  firstAt: string;
  lastAt: string;
  parentConversationId?: string;
  isSubagent: boolean;
  firstStepIndex?: number;
  lastStepIndex?: number;
  userInputsByIndex: Record<string, TurnPrompt>;
  stepsByIndex: Record<string, StepUsage>;
}

interface IndexStore {
  version: number;
  files: Record<string, CachedFileEntry>;
}

const INDEX_VERSION = 1;
const INDEX_FLUSH_INTERVAL_MS = 10_000;

interface MemoryIndexEntry {
  index: IndexStore;
  dirty: boolean;
  lastSavedAt: number;
  flushTimer?: ReturnType<typeof setTimeout>;
}

const indexCacheByPath = new Map<string, MemoryIndexEntry>();

export function getDefaultRoots(): BrainRoot[] {
  const home = os.homedir();
  const candidates: BrainRoot[] = [
    { surface: "app", path: path.join(home, ".gemini", "antigravity", "brain") },
    { surface: "cli", path: path.join(home, ".gemini", "antigravity-cli", "brain") },
    { surface: "ide", path: path.join(home, ".gemini", "antigravity-ide", "brain") },
  ];

  const envAppData = process.env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (envAppData) {
    const envBrain = path.join(envAppData, "brain");
    if (!candidates.some((c) => path.resolve(c.path) === path.resolve(envBrain))) {
      candidates.push({ surface: "app", path: envBrain });
    }
  }

  return candidates;
}

export function extractTitleFromUserInput(rawContent: string): string {
  if (!rawContent) return "";
  let text = rawContent;

  const userReqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  if (userReqMatch) {
    text = userReqMatch[1];
  } else {
    text = text
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "")
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, "");
  }

  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  return normalized.length > 80 ? `${normalized.slice(0, 79)}…` : normalized;
}

export function extractSubagentInfoFromSystemMessage(rawContent: string): {
  parentConversationId?: string;
  title: string;
} {
  if (!rawContent) return { title: "" };

  const senderMatch = rawContent.match(
    /\[Message\][^\n]*?\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=\s|$)/i,
  );
  const parentConversationId = senderMatch ? senderMatch[1] : undefined;

  const contentMatch = rawContent.match(/\bcontent=([\s\S]*?)(?:<\/SYSTEM_MESSAGE>|$)/);
  let title = "";
  if (contentMatch) {
    const normalized = contentMatch[1].replace(/\s+/g, " ").trim();
    if (normalized) {
      title = normalized.length > 80 ? `${normalized.slice(0, 79)}…` : normalized;
    }
  }

  return { parentConversationId, title };
}

function resolveTranscriptPath(convDir: string): string | null {
  const compact = path.join(convDir, ".system_generated", "logs", "transcript.jsonl");
  if (fs.existsSync(compact)) return compact;
  const full = path.join(convDir, ".system_generated", "logs", "transcript_full.jsonl");
  if (fs.existsSync(full)) return full;
  return null;
}

function parseLinesIntoEntry(
  entry: CachedFileEntry,
  chunkText: string,
): void {
  const lines = chunkText.split("\n");
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const createdAt = typeof row.created_at === "string" ? row.created_at : "";
    if (createdAt) {
      if (!entry.firstAt || createdAt < entry.firstAt) entry.firstAt = createdAt;
      if (!entry.lastAt || createdAt > entry.lastAt) entry.lastAt = createdAt;
    }

    if (typeof row.step_index === "number" && Number.isFinite(row.step_index)) {
      entry.firstStepIndex =
        entry.firstStepIndex === undefined
          ? row.step_index
          : Math.min(entry.firstStepIndex, row.step_index);
      entry.lastStepIndex =
        entry.lastStepIndex === undefined
          ? row.step_index
          : Math.max(entry.lastStepIndex, row.step_index);
    }

    if (row.type === "USER_INPUT" && typeof row.content === "string") {
      entry.isSubagent = false;
      entry.parentConversationId = undefined;
      const extracted = extractTitleFromUserInput(row.content);
      if (!entry.title && extracted) entry.title = extracted;
      const stepIdx =
        typeof row.step_index === "number" && Number.isFinite(row.step_index)
          ? row.step_index
          : 0;
      if (!entry.userInputsByIndex) entry.userInputsByIndex = {};
      entry.userInputsByIndex[String(stepIdx)] = {
        stepIndex: stepIdx,
        createdAt: createdAt || entry.lastAt || "",
        prompt: extracted || "User message",
      };
    } else if (
      row.step_index === 0 &&
      row.type === "SYSTEM_MESSAGE" &&
      typeof row.content === "string"
    ) {
      const { parentConversationId, title } = extractSubagentInfoFromSystemMessage(
        row.content,
      );
      if (parentConversationId && parentConversationId !== entry.conversationId) {
        entry.parentConversationId = parentConversationId;
        entry.isSubagent = true;
      }
      if (!entry.title && title) {
        entry.title = title;
      }
      if (!entry.userInputsByIndex) entry.userInputsByIndex = {};
      if (!entry.userInputsByIndex["0"]) {
        entry.userInputsByIndex["0"] = {
          stepIndex: 0,
          createdAt: createdAt || entry.lastAt || "",
          prompt: title || "Subagent task",
        };
      }
    }

    const hasTokenFields =
      row.type === "PLANNER_RESPONSE" ||
      typeof row.input_tokens === "number" ||
      typeof row.cache_read_tokens === "number" ||
      typeof row.output_tokens === "number";

    if (!hasTokenFields) continue;

    const inputTokens = Math.max(0, Number(row.input_tokens ?? 0) || 0);
    const cacheReadTokens = Math.max(0, Number(row.cache_read_tokens ?? 0) || 0);
    const outputTokens = Math.max(0, Number(row.output_tokens ?? 0) || 0);

    if (inputTokens === 0 && cacheReadTokens === 0 && outputTokens === 0) {
      continue;
    }

    const stepIndex = Number.isFinite(Number(row.step_index))
      ? Number(row.step_index)
      : Object.keys(entry.stepsByIndex).length;
    const model =
      typeof row.model === "string" && row.model.trim()
        ? row.model.trim()
        : "unknown";
    const totalInputTokens = inputTokens + cacheReadTokens;
    const cacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : 0;

    const toolNames: string[] = [];
    if (Array.isArray(row.tool_calls)) {
      for (const tc of row.tool_calls) {
        if (tc && typeof tc === "object" && typeof (tc as Record<string, unknown>).name === "string") {
          toolNames.push((tc as Record<string, unknown>).name as string);
        }
      }
    }

    entry.stepsByIndex[String(stepIndex)] = {
      stepIndex,
      createdAt: createdAt || entry.lastAt || new Date().toISOString(),
      model,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      totalInputTokens,
      cacheHitRate,
      toolNames,
    };
  }
}

function readCompleteLinesSlice(
  filePath: string,
  fromOffset: number,
  fileSize: number,
): { text: string; newOffset: number } {
  if (fromOffset >= fileSize) {
    return { text: "", newOffset: fromOffset };
  }
  const length = fileSize - fromOffset;
  const buf = Buffer.allocUnsafe(length);
  const fd = fs.openSync(filePath, "r");
  let bytesRead = 0;
  try {
    bytesRead = fs.readSync(fd, buf, 0, length, fromOffset);
  } finally {
    fs.closeSync(fd);
  }
  const slice = buf.subarray(0, bytesRead);
  const lastNewline = slice.lastIndexOf(0x0a);
  if (lastNewline === -1) {
    return { text: "", newOffset: fromOffset };
  }
  const completeSlice = slice.subarray(0, lastNewline + 1);
  return {
    text: completeSlice.toString("utf8"),
    newOffset: fromOffset + lastNewline + 1,
  };
}

function loadIndex(indexPath: string): IndexStore {
  if (!fs.existsSync(indexPath)) {
    return { version: INDEX_VERSION, files: {} };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(indexPath, "utf8")) as IndexStore;
    if (raw && raw.version === INDEX_VERSION && raw.files && typeof raw.files === "object") {
      return raw;
    }
  } catch (err) {
    console.error("[agy-tokens] Corrupt index-v1.json, rebuilding:", err);
  }
  return { version: INDEX_VERSION, files: {} };
}

function saveIndex(indexPath: string, index: IndexStore): void {
  fs.mkdirSync(path.dirname(indexPath), { recursive: true });
  const tmpPath = `${indexPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(index), "utf8");
  fs.renameSync(tmpPath, indexPath);
}

function persistEntry(indexPath: string, entry: MemoryIndexEntry): void {
  if (entry.flushTimer) {
    clearTimeout(entry.flushTimer);
    entry.flushTimer = undefined;
  }
  saveIndex(indexPath, entry.index);
  entry.dirty = false;
  entry.lastSavedAt = Date.now();
}

export function flushPendingIndexes(): void {
  for (const [indexPath, entry] of indexCacheByPath.entries()) {
    if (entry.flushTimer) {
      clearTimeout(entry.flushTimer);
      entry.flushTimer = undefined;
    }
    if (!entry.dirty) continue;
    try {
      persistEntry(indexPath, entry);
    } catch (err) {
      console.error("[agy-tokens] Failed to flush index-v1.json:", err);
    }
  }
}

export function scanTranscripts(
  dataDir: string,
  options?: { roots?: BrainRoot[]; forceRescan?: boolean; flushImmediately?: boolean },
): { conversations: ConversationRecord[]; scannedRoots: string[] } {
  const roots = options?.roots ?? getDefaultRoots();
  const forceRescan = Boolean(options?.forceRescan);
  const indexPath = path.resolve(dataDir, "index-v1.json");

  let cacheEntry = forceRescan ? undefined : indexCacheByPath.get(indexPath);
  if (forceRescan) {
    const existingEntry = indexCacheByPath.get(indexPath);
    if (existingEntry?.flushTimer) {
      clearTimeout(existingEntry.flushTimer);
    }
    cacheEntry = {
      index: { version: INDEX_VERSION, files: {} },
      dirty: true,
      lastSavedAt: 0,
    };
    indexCacheByPath.set(indexPath, cacheEntry);
  } else if (!cacheEntry) {
    const hadDiskFile = fs.existsSync(indexPath);
    cacheEntry = {
      index: loadIndex(indexPath),
      dirty: false,
      lastSavedAt: hadDiskFile ? Date.now() : 0,
    };
    indexCacheByPath.set(indexPath, cacheEntry);
  }

  const index = cacheEntry.index;

  const seenPaths = new Set<string>();
  const scannedRoots: string[] = [];
  let dirty = forceRescan;

  for (const root of roots) {
    if (!fs.existsSync(root.path)) continue;
    scannedRoots.push(root.path);

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root.path, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of entries) {
      if (!dirent.isDirectory()) continue;
      const conversationId = dirent.name;
      const convDir = path.join(root.path, conversationId);
      const transcriptPath = resolveTranscriptPath(convDir);
      if (!transcriptPath) continue;

      seenPaths.add(transcriptPath);

      let stat: fs.Stats;
      try {
        stat = fs.statSync(transcriptPath);
      } catch {
        continue;
      }

      const existing = index.files[transcriptPath];
      if (
        !forceRescan &&
        existing &&
        existing.mtimeMs === stat.mtimeMs &&
        existing.size === stat.size
      ) {
        continue;
      }

      dirty = true;

      if (existing && !forceRescan && stat.size >= existing.byteOffset) {
        const { text, newOffset } = readCompleteLinesSlice(
          transcriptPath,
          existing.byteOffset,
          stat.size,
        );
        if (text) {
          parseLinesIntoEntry(existing, text);
        }
        existing.mtimeMs = stat.mtimeMs;
        existing.size = stat.size;
        existing.byteOffset = newOffset;
      } else {
        const fresh: CachedFileEntry = {
          conversationId,
          surface: root.surface,
          filePath: transcriptPath,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          byteOffset: 0,
          title: "",
          firstAt: "",
          lastAt: "",
          isSubagent: false,
          userInputsByIndex: {},
          stepsByIndex: {},
        };
        const { text, newOffset } = readCompleteLinesSlice(
          transcriptPath,
          0,
          stat.size,
        );
        if (text) {
          parseLinesIntoEntry(fresh, text);
        }
        fresh.byteOffset = newOffset;
        index.files[transcriptPath] = fresh;
      }
    }
  }

  for (const cachedPath of Object.keys(index.files)) {
    if (!seenPaths.has(cachedPath)) {
      delete index.files[cachedPath];
      dirty = true;
    }
  }

  if (dirty) {
    cacheEntry.dirty = true;
  }

  if (cacheEntry.dirty) {
    const nowMs = Date.now();
    const shouldFlushNow =
      forceRescan ||
      Boolean(options?.flushImmediately) ||
      cacheEntry.lastSavedAt === 0 ||
      nowMs - cacheEntry.lastSavedAt >= INDEX_FLUSH_INTERVAL_MS;

    if (shouldFlushNow) {
      try {
        persistEntry(indexPath, cacheEntry);
      } catch (err) {
        console.error("[agy-tokens] Failed to persist index-v1.json:", err);
      }
    } else if (!cacheEntry.flushTimer) {
      const delayMs = Math.max(50, INDEX_FLUSH_INTERVAL_MS - (nowMs - cacheEntry.lastSavedAt));
      const targetEntry = cacheEntry;
      targetEntry.flushTimer = setTimeout(() => {
        targetEntry.flushTimer = undefined;
        if (!targetEntry.dirty) return;
        try {
          persistEntry(indexPath, targetEntry);
        } catch (err) {
          console.error("[agy-tokens] Failed to flush index-v1.json:", err);
        }
      }, delayMs);
      targetEntry.flushTimer.unref();
    }
  }

  const conversations: ConversationRecord[] = [];
  for (const entry of Object.values(index.files)) {
    const steps = Object.values(entry.stepsByIndex).sort(
      (a, b) => a.stepIndex - b.stepIndex,
    );
    if (steps.length === 0) continue;

    const models = Array.from(new Set(steps.map((s) => s.model)));
    const firstAt = entry.firstAt || steps[0].createdAt;
    const lastAt = entry.lastAt || steps[steps.length - 1].createdAt;

    conversations.push({
      conversationId: entry.conversationId,
      surface: entry.surface,
      filePath: entry.filePath,
      title: entry.title || entry.conversationId.slice(0, 8),
      firstAt,
      lastAt,
      models,
      steps,
      userInputs: Object.values(entry.userInputsByIndex ?? {}).sort(
        (a, b) => a.stepIndex - b.stepIndex,
      ),
      parentConversationId: entry.parentConversationId,
      isSubagent: Boolean(entry.isSubagent),
      firstStepIndex: entry.firstStepIndex ?? steps[0]?.stepIndex ?? 0,
      lastStepIndex: entry.lastStepIndex ?? steps[steps.length - 1]?.stepIndex ?? 0,
      childKind: entry.isSubagent
        ? "subagent"
        : (entry.firstStepIndex ?? steps[0]?.stepIndex ?? 0) > 0
          ? "btw"
          : undefined,
    });
  }

  return { conversations, scannedRoots };
}
