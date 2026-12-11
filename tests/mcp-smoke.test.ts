import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

class JsonRpcClient {
  private buffer = "";
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();

  constructor(private proc: ReturnType<typeof spawn>) {
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf("\n")) !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as Record<string, unknown>;
        if (typeof msg.id === "number" && this.pending.has(msg.id)) {
          const handler = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          handler.resolve(msg);
        }
      }
    });
  }

  request(method: string, params?: unknown): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for ${method}`));
      }, 5000);
      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.proc.stdin?.write(`${payload}\n`);
    });
  }

  notify(method: string, params?: unknown): void {
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params });
    this.proc.stdin?.write(`${payload}\n`);
  }
}

test("bundled dist/server.mjs serves MCP App resources, tools, and pricing persistence", async () => {
  const root = makeTempDir("ts-smoke-brain-");
  const dataDir = makeTempDir("ts-smoke-data-");
  const convId = "smoke-conv-001";
  const logsDir = path.join(root, convId, ".system_generated", "logs");
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(
    path.join(logsDir, "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date().toISOString(),
        content: "<USER_REQUEST>\nSmoke test conversation\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date().toISOString(),
        model: "gemini-4-neon-high",
        input_tokens: 5000,
        cache_read_tokens: 15000,
        output_tokens: 400,
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  const serverPath = path.resolve(process.cwd(), "dist/server.mjs");
  const proc = spawn("node", [serverPath, "--data-dir", dataDir, "--roots", `app=${root}`], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  try {
    const rpc = new JsonRpcClient(proc);
    const initRes = await rpc.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "smoke-test", version: "1.0.0" },
    });
    assert.ok(initRes.result);
    rpc.notify("notifications/initialized");

    const toolsRes = await rpc.request("tools/list", {});
    const tools = (toolsRes.result as { tools: Array<Record<string, unknown>> }).tools;
    const openTool = tools.find((t) => t.name === "open_dashboard");
    assert.ok(openTool);
    assert.equal(typeof openTool.description, "string");
    assert.ok((openTool.description as string).length > 0);
    const meta = openTool._meta as Record<string, unknown>;
    assert.equal((meta.ui as Record<string, unknown>).resourceUri, "ui://agy-tokens/app.html");
    const agyUi = meta["com.google.antigravity/ui"] as { entrypoints: Array<{ type: string }> };
    assert.deepEqual(
      agyUi.entrypoints.map((e) => e.type),
      ["global", "aux_pane"],
    );

    const appOnlyTool = tools.find((t) => t.name === "app_get_dashboard");
    assert.ok(appOnlyTool);
    assert.deepEqual(
      ((appOnlyTool._meta as Record<string, unknown>).ui as Record<string, unknown>).visibility,
      ["app"],
    );

    const resList = await rpc.request("resources/list", {});
    const resources = (resList.result as { resources: Array<Record<string, unknown>> }).resources;
    assert.ok(resources.some((r) => r.uri === "ui://agy-tokens/app.html"));

    const resRead = await rpc.request("resources/read", { uri: "ui://agy-tokens/app.html" });
    const contents = (resRead.result as { contents: Array<Record<string, unknown>> }).contents;
    assert.equal(contents[0].mimeType, "text/html;profile=mcp-app");
    assert.ok(String(contents[0].text).includes("<!doctype html>"));
    assert.ok(String(contents[0].text).includes("boot-loader"));

    const callOpen = await rpc.request("tools/call", {
      name: "open_dashboard",
      arguments: {},
    });
    const openResult = callOpen.result as {
      structuredContent: { summary: { cacheReadTokens: number; stepCount: number } };
    };
    assert.equal(openResult.structuredContent.summary.stepCount, 1);
    assert.equal(openResult.structuredContent.summary.cacheReadTokens, 15000);

    const callSteps = await rpc.request("tools/call", {
      name: "app_get_conversation_steps",
      arguments: { conversationId: convId },
    });
    const stepsResult = callSteps.result as {
      structuredContent: { steps: Array<{ stepIndex: number }> };
    };
    assert.equal(stepsResult.structuredContent.steps.length, 1);

    const callSavePricing = await rpc.request("tools/call", {
      name: "app_save_pricing",
      arguments: {
        rules: [
          {
            id: "custom-neon",
            pattern: "neon",
            label: "Custom Neon",
            inputPerM: 2.0,
            cacheReadPerM: 0.5,
            outputPerM: 12.0,
          },
        ],
      },
    });
    assert.ok(!(callSavePricing.result as { isError?: boolean }).isError);
    assert.ok(fs.existsSync(path.join(dataDir, "pricing.json")));
  } finally {
    proc.kill("SIGTERM");
  }
});
