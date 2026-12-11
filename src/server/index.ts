import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { DashboardFilters, PricingConfig, Surface } from "../shared/types.js";
import {
  buildConversationSteps,
  buildDashboardPayload,
  formatTextSummary,
} from "./aggregator.js";
import {
  cloneDefaultPricingConfig,
  loadPricingConfig,
  resetPricingConfig,
  savePricingConfig,
} from "./pricing.js";
import { type BrainRoot, flushPendingIndexes, scanTranscripts } from "./scanner.js";
import { applyTitlesCache, loadTitlesCache } from "./titles.js";

const APP_URI = "ui://agy-tokens/app.html";
const APP_MIME_TYPE = "text/html;profile=mcp-app";

interface ServerOptions {
  dataDir: string;
  appHtmlPath: string;
  roots?: BrainRoot[];
}

function parseArgs(argv: string[]): ServerOptions {
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);

  let dataDir = path.join(os.homedir(), ".gemini", "config", "plugins", "agy-tokens", ".data");
  let appHtmlPath =
    process.env.AGY_TOKENS_APP_HTML?.trim() || path.join(__dirname, "app.html");
  let roots: BrainRoot[] | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith("--data-dir=")) {
      dataDir = arg.slice("--data-dir=".length);
    } else if (arg === "--app-html" && argv[i + 1]) {
      appHtmlPath = argv[++i];
    } else if (arg.startsWith("--app-html=")) {
      appHtmlPath = arg.slice("--app-html=".length);
    } else if (arg === "--roots" && argv[i + 1]) {
      roots = parseRootsSpec(argv[++i]);
    } else if (arg.startsWith("--roots=")) {
      roots = parseRootsSpec(arg.slice("--roots=".length));
    }
  }

  return { dataDir, appHtmlPath, roots };
}

function parseRootsSpec(spec: string): BrainRoot[] {
  const result: BrainRoot[] = [];
  for (const part of spec.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx > 0) {
      const surfaceRaw = trimmed.slice(0, eqIdx).trim();
      const rootPath = trimmed.slice(eqIdx + 1).trim();
      const surface: Surface =
        surfaceRaw === "app" || surfaceRaw === "cli" || surfaceRaw === "ide"
          ? surfaceRaw
          : "custom";
      if (rootPath) result.push({ surface, path: rootPath });
    } else {
      result.push({ surface: "custom", path: trimmed });
    }
  }
  return result;
}

const SurfaceSchema = z.enum(["all", "app", "cli", "ide", "custom"]);

const DashboardFilterSchema = {
  days: z
    .number()
    .int()
    .min(0)
    .max(3650)
    .optional()
    .describe("Time window in days (1, 7, 30, 90, or 0 for all time). Defaults to 7."),
  surface: SurfaceSchema.optional().describe("Client surface filter. Defaults to 'all'."),
  model: z.string().optional().describe("Model filter or 'all'."),
  search: z.string().optional().describe("Search conversation title or ID."),
  conversationId: z.string().optional().describe("Optional conversation ID to pre-select."),
};

const PricingRuleSchema = z.object({
  id: z.string().min(1),
  pattern: z.string().min(1),
  label: z.string().min(1),
  inputPerM: z.number().min(0),
  cacheReadPerM: z.number().min(0),
  outputPerM: z.number().min(0),
});

async function main() {
  const options = parseArgs(process.argv.slice(2));
  fs.mkdirSync(options.dataDir, { recursive: true });

  const server = new McpServer({
    name: "agy-tokens",
    version: "1.0.0",
  });

  function loadPayload(
    input: {
      days?: number;
      surface?: "all" | Surface;
      model?: string;
      search?: string;
      conversationId?: string;
    },
    forceRescan = false,
  ) {
    const filters: DashboardFilters = {
      days: input.days ?? 7,
      surface: input.surface ?? "all",
      model: input.model,
      search: input.search,
    };
    const { conversations: rawConversations, scannedRoots } = scanTranscripts(options.dataDir, {
      roots: options.roots,
      forceRescan,
    });
    const titlesMap = loadTitlesCache(options.dataDir);
    const conversations = applyTitlesCache(rawConversations, titlesMap);
    const pricing = loadPricingConfig(options.dataDir);
    return buildDashboardPayload(
      conversations,
      pricing,
      filters,
      scannedRoots,
      input.conversationId,
    );
  }

  server.registerResource(
    "agy-tokens-app",
    APP_URI,
    {
      title: "Token Usage Dashboard",
      description: "Interactive Antigravity token usage and prompt cache analytics UI.",
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => {
      if (!fs.existsSync(options.appHtmlPath)) {
        throw new Error(`UI bundle not found at ${options.appHtmlPath}`);
      }
      const html = fs.readFileSync(options.appHtmlPath, "utf8");
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME_TYPE,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
              },
            },
          },
        ],
      };
    },
  );

  server.registerTool(
    "open_dashboard",
    {
      title: "Token Usage",
      description:
        "Open the interactive Token Usage dashboard UI to inspect token consumption, prompt cache hit rate, per-step cache misses, and estimated cost savings.",
      inputSchema: DashboardFilterSchema,
      _meta: {
        ui: {
          resourceUri: APP_URI,
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "global", title: "Token Usage" },
            { type: "aux_pane", title: "Token Usage" },
          ],
        },
      },
    },
    async (args) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const payload = loadPayload(args ?? {});
      return {
        content: [{ type: "text", text: formatTextSummary(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    "get_usage_summary",
    {
      title: "Get Token Usage Summary",
      description:
        "Query Antigravity token consumption, prompt cache hit rate, and estimated cost savings without opening the UI.",
      inputSchema: {
        days: DashboardFilterSchema.days,
        surface: DashboardFilterSchema.surface,
        model: DashboardFilterSchema.model,
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe(
            "Maximum number of most recently active conversations to include in the response. Defaults to 10.",
          ),
      },
    },
    async (args) => {
      const payload = loadPayload(args ?? {});
      const limit = args?.limit ?? 10;
      const trimmedPayload = {
        ...payload,
        conversations: payload.conversations.slice(0, limit),
      };
      return {
        content: [{ type: "text", text: formatTextSummary(trimmedPayload) }],
        structuredContent: trimmedPayload as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    "app_get_dashboard",
    {
      title: "App: Refresh Dashboard",
      description: "Internal UI tool to filter or refresh dashboard statistics.",
      inputSchema: {
        ...DashboardFilterSchema,
        forceRescan: z.boolean().optional(),
      },
      _meta: {
        ui: {
          visibility: ["app"],
        },
      },
    },
    async (args) => {
      const payload = loadPayload(args ?? {}, Boolean(args?.forceRescan));
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    "app_get_conversation_steps",
    {
      title: "App: Get Conversation Steps",
      description: "Internal UI tool to load per-step token and cache hit diagnostics for a conversation.",
      inputSchema: {
        conversationId: z.string().min(1),
      },
      _meta: {
        ui: {
          visibility: ["app"],
        },
      },
    },
    async ({ conversationId }) => {
      const { conversations: rawConversations } = scanTranscripts(options.dataDir, {
        roots: options.roots,
      });
      const titlesMap = loadTitlesCache(options.dataDir);
      const conversations = applyTitlesCache(rawConversations, titlesMap);
      const conv = conversations.find((c) => c.conversationId === conversationId);
      if (!conv) {
        return {
          isError: true,
          content: [{ type: "text", text: `Conversation ${conversationId} not found.` }],
        };
      }
      const pricing = loadPricingConfig(options.dataDir);
      const detail = buildConversationSteps(conv, pricing, conversations);
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: detail as unknown as Record<string, unknown>,
      };
    },
  );

  server.registerTool(
    "app_get_pricing",
    {
      title: "App: Get Pricing Config",
      description: "Internal UI tool to read current and default model pricing rules.",
      _meta: {
        ui: {
          visibility: ["app"],
        },
      },
    },
    async () => {
      const config = loadPricingConfig(options.dataDir);
      const defaults = cloneDefaultPricingConfig();
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: { config, defaults },
      };
    },
  );

  server.registerTool(
    "app_save_pricing",
    {
      title: "App: Save Pricing Config",
      description: "Internal UI tool to save or reset model pricing rules.",
      inputSchema: {
        reset: z.boolean().optional(),
        rules: z.array(PricingRuleSchema).optional(),
      },
      _meta: {
        ui: {
          visibility: ["app"],
        },
      },
    },
    async ({ reset, rules }) => {
      let saved: PricingConfig;
      if (reset) {
        saved = resetPricingConfig(options.dataDir);
      } else if (rules) {
        saved = savePricingConfig(options.dataDir, {
          version: 1,
          currency: "USD",
          rules,
        });
      } else {
        saved = loadPricingConfig(options.dataDir);
      }
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: { config: saved },
      };
    },
  );

  const handleShutdown = () => {
    flushPendingIndexes();
    process.exit(0);
  };
  process.on("beforeExit", () => {
    flushPendingIndexes();
  });
  process.on("SIGTERM", handleShutdown);
  process.on("SIGINT", handleShutdown);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("[agy-tokens] Fatal server error:", err);
  process.exit(1);
});
