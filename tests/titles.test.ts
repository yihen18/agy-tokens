import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { syncOnce } from "../sidecars/title-sync/sync.mjs";
import { applyTitlesCache, loadTitlesCache } from "../src/server/titles.js";
import type { ConversationRecord } from "../src/shared/types.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("syncOnce paginates ListConversations, skips redundant writes, and loadTitlesCache reads updates", async () => {
  const dataDir = makeTempDir("ts-titles-");
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? "{}")) as { pageToken?: string };
    const body = !parsed.pageToken
      ? {
          conversations: [
            {
              id: "conv-1",
              annotations: { title: "Custom Renamed Title" },
              state: { summary: "Summary should be overridden" },
            },
            {
              id: "conv-2",
              annotations: {},
              state: { summary: "Auto Generated Summary" },
            },
          ],
          nextPageToken: "page-2",
        }
      : {
          conversations: [
            {
              id: "conv-3",
              annotations: {},
              state: { summary: "Subagent Task" },
              metadata: { parentConversationId: "conv-1" },
            },
          ],
          nextPageToken: "",
        };

    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const res1 = await syncOnce({
      address: "127.0.0.1:5387",
      csrfToken: "test-csrf",
      dataDir,
    });
    assert.equal(res1.written, true);
    assert.equal(res1.count, 3);
    assert.ok(fs.existsSync(path.join(dataDir, "titles.json")));

    // Second call with identical data skips disk write
    const res2 = await syncOnce({
      address: "127.0.0.1:5387",
      csrfToken: "test-csrf",
      dataDir,
      lastSerialized: res1.serialized,
    });
    assert.equal(res2.written, false);
    assert.equal(res2.count, 3);

    const loaded = loadTitlesCache(dataDir);
    assert.equal(loaded.get("conv-1")?.title, "Custom Renamed Title");
    assert.equal(loaded.get("conv-2")?.title, "Auto Generated Summary");
    assert.equal(loaded.get("conv-3")?.parentConversationId, "conv-1");

    const records: ConversationRecord[] = [
      {
        conversationId: "conv-1",
        surface: "app",
        filePath: "/tmp/1",
        title: "Long raw prompt",
        firstAt: "2026-12-10T00:00:00Z",
        lastAt: "2026-12-10T00:01:00Z",
        models: ["gemini-4-neon-high"],
        steps: [],
        userInputs: [],
        isSubagent: false,
        firstStepIndex: 0,
        lastStepIndex: 0,
      },
      {
        conversationId: "conv-3",
        surface: "app",
        filePath: "/tmp/3",
        title: "conv-3",
        firstAt: "2026-12-10T00:00:10Z",
        lastAt: "2026-12-10T00:00:20Z",
        models: ["gemini-4-neon-high"],
        steps: [],
        userInputs: [],
        isSubagent: false,
        firstStepIndex: 0,
        lastStepIndex: 0,
      },
      {
        conversationId: "conv-cli",
        surface: "cli",
        filePath: "/tmp/cli",
        title: "CLI fallback",
        firstAt: "2026-12-10T00:00:00Z",
        lastAt: "2026-12-10T00:01:00Z",
        models: ["gemini-4-neon-high"],
        steps: [],
        userInputs: [],
        isSubagent: false,
        firstStepIndex: 0,
        lastStepIndex: 0,
      },
    ];

    const applied = applyTitlesCache(records, loaded);
    assert.equal(applied[0].title, "Custom Renamed Title");
    assert.equal(applied[1].title, "Subagent Task");
    assert.equal(applied[1].parentConversationId, "conv-1");
    assert.equal(applied[1].isSubagent, true);
    assert.equal(applied[2].title, "CLI fallback");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("loadTitlesCache handles missing and corrupt titles.json gracefully", () => {
  const dataDir = makeTempDir("ts-titles-bad-");
  assert.equal(loadTitlesCache(dataDir).size, 0);

  fs.writeFileSync(path.join(dataDir, "titles.json"), "{broken json", "utf8");
  assert.equal(loadTitlesCache(dataDir).size, 0);
});
