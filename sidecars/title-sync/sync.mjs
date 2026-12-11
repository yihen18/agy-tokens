import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MAX_PAGES = 100;
const DEFAULT_INTERVAL_MS = 30_000;

function defaultDataDir() {
  return path.join(os.homedir(), ".gemini", "config", "plugins", "agy-tokens", ".data");
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, filePath);
}

export async function syncOnce(options = {}) {
  const address = (options.address ?? process.env.ANTIGRAVITY_LS_ADDRESS ?? "").trim();
  const csrfToken = (options.csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN ?? "").trim();
  const dataDir = (options.dataDir ?? process.env.PLUGIN_DATA ?? defaultDataDir()).trim();
  const timeoutMs = options.timeoutMs ?? 3000;

  if (!address || !csrfToken) {
    return { written: false, count: 0 };
  }

  const conversations = {};
  let pageToken = "";
  let truncated = false;

  for (let page = 0; page < MAX_PAGES; page++) {
    const body = { pageSize: 100, includeArchived: true };
    if (pageToken) body.pageToken = pageToken;

    const res = await fetch(
      `http://${address}/product.v1.ConversationService/ListConversations`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
          "x-antigravity-csrf-token": csrfToken,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      },
    );

    if (!res.ok) {
      throw new Error(`ConversationService/ListConversations HTTP ${res.status}`);
    }

    const data = await res.json();
    for (const item of data.conversations ?? []) {
      const id = typeof item.id === "string" ? item.id.trim() : "";
      if (!id) continue;

      const title =
        (typeof item.annotations?.title === "string" ? item.annotations.title.trim() : "") ||
        (typeof item.state?.summary === "string" ? item.state.summary.trim() : "") ||
        undefined;
      const parentConversationId =
        typeof item.metadata?.parentConversationId === "string" &&
        item.metadata.parentConversationId.trim()
          ? item.metadata.parentConversationId.trim()
          : undefined;

      if (!title && !parentConversationId) continue;
      conversations[id] = {
        ...(title ? { title } : {}),
        ...(parentConversationId ? { parentConversationId } : {}),
      };
    }

    const next = typeof data.nextPageToken === "string" ? data.nextPageToken.trim() : "";
    if (!next) break;
    if (page === MAX_PAGES - 1) {
      truncated = true;
    }
    pageToken = next;
  }

  if (truncated) {
    console.warn(
      "[agy-tokens/title-sync] Reached MAX_PAGES limit; some older conversation titles may be omitted.",
    );
  }

  const keys = Object.keys(conversations).sort();
  const sorted = {};
  for (const k of keys) sorted[k] = conversations[k];

  const serialized = JSON.stringify(sorted);
  if (serialized === options.lastSerialized) {
    return { written: false, count: keys.length, serialized };
  }

  const outPath = path.join(dataDir, "titles.json");
  atomicWriteJson(outPath, {
    version: 1,
    updatedAt: new Date().toISOString(),
    conversations: sorted,
  });

  return { written: true, count: keys.length, serialized };
}

function isMain() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isMain()) {
  let lastSerialized;
  let inFlight = false;

  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await syncOnce({ lastSerialized });
      if (res.serialized) lastSerialized = res.serialized;
    } catch (err) {
      console.error("[agy-tokens/title-sync] Sync failed:", err);
    } finally {
      inFlight = false;
    }
  };

  void tick();
  const timer = setInterval(() => void tick(), DEFAULT_INTERVAL_MS);

  const shutdown = () => {
    clearInterval(timer);
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
