import fs from "node:fs";
import path from "node:path";
import type { ConversationRecord } from "../shared/types.js";

export interface ConversationMeta {
  title?: string;
  parentConversationId?: string;
}

interface RawTitlesFile {
  version?: number;
  conversations?: Record<string, ConversationMeta>;
}

const cacheByPath = new Map<
  string,
  { mtimeMs: number; size: number; map: Map<string, ConversationMeta> }
>();

export function loadTitlesCache(dataDir: string): Map<string, ConversationMeta> {
  const filePath = path.join(dataDir, "titles.json");
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    cacheByPath.delete(filePath);
    return new Map();
  }

  const cached = cacheByPath.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.map;
  }

  const map = new Map<string, ConversationMeta>();
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as RawTitlesFile;
    if (parsed && parsed.conversations && typeof parsed.conversations === "object") {
      for (const [id, meta] of Object.entries(parsed.conversations)) {
        if (!meta || typeof meta !== "object") continue;
        const title = typeof meta.title === "string" && meta.title.trim() ? meta.title.trim() : undefined;
        const parentConversationId =
          typeof meta.parentConversationId === "string" && meta.parentConversationId.trim()
            ? meta.parentConversationId.trim()
            : undefined;
        if (title || parentConversationId) {
          map.set(id, { title, parentConversationId });
        }
      }
    }
    cacheByPath.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, map });
  } catch (err) {
    console.error("[agy-tokens] Failed to parse titles.json:", err);
    cacheByPath.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, map });
  }

  return map;
}

export function applyTitlesCache(
  conversations: ConversationRecord[],
  titlesMap: Map<string, ConversationMeta>,
): ConversationRecord[] {
  if (titlesMap.size === 0) return conversations;

  return conversations.map((conv) => {
    const meta = titlesMap.get(conv.conversationId);
    if (!meta) return conv;

    const nextTitle = meta.title || conv.title;
    const hasValidParent =
      !conv.parentConversationId &&
      Boolean(meta.parentConversationId) &&
      meta.parentConversationId !== conv.conversationId;

    return {
      ...conv,
      title: nextTitle,
      parentConversationId: hasValidParent
        ? meta.parentConversationId
        : conv.parentConversationId,
      isSubagent: hasValidParent ? true : conv.isSubagent,
    };
  });
}
