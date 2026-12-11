import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildConversationSteps,
  buildDashboardPayload,
  inferBtwParents,
} from "../src/server/aggregator.js";
import {
  calculateStepCost,
  cloneDefaultPricingConfig,
  loadPricingConfig,
  matchPricingRule,
  mergeNewBuiltins,
  resetPricingConfig,
  savePricingConfig,
} from "../src/server/pricing.js";
import {
  extractSubagentInfoFromSystemMessage,
  extractTitleFromUserInput,
  flushPendingIndexes,
  scanTranscripts,
} from "../src/server/scanner.js";
import {
  buildGapBridgePath,
  buildSegmentedSmoothLinePath,
} from "../src/ui/utils/chartPath.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("extractTitleFromUserInput strips wrapper tags and truncates cleanly", () => {
  const raw = `<USER_REQUEST>\n分析   token 消耗\n</USER_REQUEST>\n<ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>`;
  assert.equal(extractTitleFromUserInput(raw), "分析 token 消耗");
});

test("scanTranscripts handles incremental appends, corrupt trailing lines, and step_index dedup", () => {
  const root = makeTempDir("ts-brain-");
  const dataDir = makeTempDir("ts-data-");
  const convId = "conv-12345678";
  const logsDir = path.join(root, convId, ".system_generated", "logs");
  fs.mkdirSync(logsDir, { recursive: true });
  const transcriptPath = path.join(logsDir, "transcript.jsonl");

  const line0 = JSON.stringify({
    step_index: 0,
    type: "USER_INPUT",
    created_at: "2026-12-10T03:00:00Z",
    content: "<USER_REQUEST>\nFirst test prompt\n</USER_REQUEST>",
  });
  const line1 = JSON.stringify({
    step_index: 1,
    type: "PLANNER_RESPONSE",
    created_at: "2026-12-10T03:00:05Z",
    model: "gemini-4-neon-high",
    input_tokens: 10000,
    cache_read_tokens: 0,
    output_tokens: 200,
    tool_calls: [{ name: "read_file" }],
  });
  const line2 = JSON.stringify({
    step_index: 2,
    type: "PLANNER_RESPONSE",
    created_at: "2026-12-10T03:00:10Z",
    model: "gemini-4-neon-high",
    input_tokens: 2000,
    cache_read_tokens: 10000,
    output_tokens: 300,
  });

  // Write initial 3 lines + partial/corrupt trailing line without newline
  fs.writeFileSync(
    transcriptPath,
    `${line0}\n${line1}\n${line2}\n{"step_index":3,"broken":`,
    "utf8",
  );

  const res1 = scanTranscripts(dataDir, { roots: [{ surface: "app", path: root }] });
  assert.equal(res1.conversations.length, 1);
  assert.equal(res1.conversations[0].title, "First test prompt");
  assert.equal(res1.conversations[0].steps.length, 2);
  assert.equal(res1.conversations[0].steps[1].cacheHitRate, 10000 / 12000);

  // Append updated step_index=2 + step_index=3 (after 10 min gap -> miss) after fixing the partial line
  const line2Updated = JSON.stringify({
    step_index: 2,
    type: "PLANNER_RESPONSE",
    created_at: "2026-12-10T03:00:10Z",
    model: "gemini-4-neon-high",
    input_tokens: 2500,
    cache_read_tokens: 10000,
    output_tokens: 350,
  });
  const line3 = JSON.stringify({
    step_index: 3,
    type: "PLANNER_RESPONSE",
    created_at: "2026-12-10T03:10:10Z",
    model: "gemini-4-neon-high",
    input_tokens: 12000,
    cache_read_tokens: 0,
    output_tokens: 100,
  });

  fs.writeFileSync(
    transcriptPath,
    `${line0}\n${line1}\n${line2}\n${line2Updated}\n${line3}\n`,
    "utf8",
  );

  const res2 = scanTranscripts(dataDir, { roots: [{ surface: "app", path: root }] });
  assert.equal(res2.conversations[0].steps.length, 3);
  assert.equal(res2.conversations[0].steps[1].inputTokens, 2500);

  const pricing = cloneDefaultPricingConfig();
  const detail = buildConversationSteps(res2.conversations[0], pricing);
  assert.equal(detail.steps[2].isCacheMiss, true);
  assert.equal(detail.steps[2].gapSeconds, 600);
  assert.ok(detail.steps[2].missReason?.includes("Idle 10m"));

  const payload = buildDashboardPayload(
    res2.conversations,
    pricing,
    { days: 0, surface: "all" },
    [root],
    undefined,
    new Date("2026-12-10T04:00:00Z"),
  );
  assert.equal(payload.summary.stepCount, 3);
  assert.equal(payload.summary.cacheMissCount, 1);
  assert.equal(payload.summary.cacheReadTokens, 10000);
  assert.equal(payload.summary.inputTokens, 10000 + 2500 + 12000);

  const { rule, isFallback } = matchPricingRule("gemini-4-neon-high", pricing);
  assert.equal(isFallback, false);
  const { savedUsd } = calculateStepCost(2500, 10000, 350, rule);
  assert.ok(savedUsd > 0);
});

test("extractSubagentInfoFromSystemMessage extracts parent UUID and task title, ignoring task-suffix senders", () => {
  const valid = `The following is a <SYSTEM_MESSAGE>...\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-08T01:37:29Z sender=050fe45f-b7e7-4206-be59-32d511a37c78 priority=MESSAGE_PRIORITY_HIGH content=Open the WeCom document URL\n</SYSTEM_MESSAGE>`;
  const info = extractSubagentInfoFromSystemMessage(valid);
  assert.equal(info.parentConversationId, "050fe45f-b7e7-4206-be59-32d511a37c78");
  assert.equal(info.title, "Open the WeCom document URL");

  const taskNotification = `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-10T05:23:28Z sender=050fe45f-b7e7-4206-be59-32d511a37c78/task-52 priority=MESSAGE_PRIORITY_HIGH content=Task finished\n</SYSTEM_MESSAGE>`;
  const taskInfo = extractSubagentInfoFromSystemMessage(taskNotification);
  assert.equal(taskInfo.parentConversationId, undefined);
});

test("scanTranscripts & buildDashboardPayload roll up subagents and nested grandchildren into root parent", () => {
  const root = makeTempDir("ts-sub-brain-");
  const dataDir = makeTempDir("ts-sub-data-");

  const parentId = "11111111-1111-1111-1111-111111111111";
  const childId = "22222222-2222-2222-2222-222222222222";
  const grandId = "33333333-3333-3333-3333-333333333333";

  for (const id of [parentId, childId, grandId]) {
    fs.mkdirSync(path.join(root, id, ".system_generated", "logs"), { recursive: true });
  }

  // Parent has USER_INPUT at step 0 and receives a subagent SYSTEM_MESSAGE reply at step 2
  fs.writeFileSync(
    path.join(root, parentId, ".system_generated", "logs", "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-10T03:00:00Z",
        content: "<USER_REQUEST>\nMain user task\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-10T03:00:05Z",
        model: "gemini-4-neon-high",
        input_tokens: 1000,
        cache_read_tokens: 0,
        output_tokens: 100,
      }),
      JSON.stringify({
        step_index: 2,
        type: "SYSTEM_MESSAGE",
        created_at: "2026-12-10T03:01:00Z",
        content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-10T03:01:00Z sender=${childId} priority=MESSAGE_PRIORITY_HIGH content=Child finished\n</SYSTEM_MESSAGE>`,
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  // Child subagent has SYSTEM_MESSAGE at step 0 with sender=parentId
  fs.writeFileSync(
    path.join(root, childId, ".system_generated", "logs", "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        type: "SYSTEM_MESSAGE",
        created_at: "2026-12-10T03:00:10Z",
        content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-10T03:00:10Z sender=${parentId} priority=MESSAGE_PRIORITY_HIGH content=Investigate sub-module A\n</SYSTEM_MESSAGE>`,
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-10T03:00:15Z",
        model: "gemini-4-neon-high",
        input_tokens: 2000,
        cache_read_tokens: 1000,
        output_tokens: 200,
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  // Grandchild subagent has SYSTEM_MESSAGE at step 0 with sender=childId
  fs.writeFileSync(
    path.join(root, grandId, ".system_generated", "logs", "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        type: "SYSTEM_MESSAGE",
        created_at: "2026-12-10T03:00:20Z",
        content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-10T03:00:20Z sender=${childId} priority=MESSAGE_PRIORITY_HIGH content=Check leaf helper\n</SYSTEM_MESSAGE>`,
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-10T03:00:25Z",
        model: "gemini-4-neon-high",
        input_tokens: 500,
        cache_read_tokens: 500,
        output_tokens: 50,
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  const { conversations } = scanTranscripts(dataDir, { roots: [{ surface: "app", path: root }] });
  assert.equal(conversations.length, 3);

  const parentRec = conversations.find((c) => c.conversationId === parentId)!;
  const childRec = conversations.find((c) => c.conversationId === childId)!;
  const grandRec = conversations.find((c) => c.conversationId === grandId)!;

  assert.equal(parentRec.isSubagent, false);
  assert.equal(parentRec.parentConversationId, undefined);
  assert.equal(childRec.isSubagent, true);
  assert.equal(childRec.parentConversationId, parentId);
  assert.equal(childRec.title, "Investigate sub-module A");
  assert.equal(grandRec.isSubagent, true);
  assert.equal(grandRec.parentConversationId, childId);

  const pricing = cloneDefaultPricingConfig();

  const grouped = buildDashboardPayload(
    conversations,
    pricing,
    { days: 0, surface: "all" },
    [root],
    undefined,
    new Date("2026-12-10T04:00:00Z"),
  );
  assert.equal(grouped.conversations.length, 1);
  assert.equal(grouped.conversations[0].conversationId, parentId);
  assert.equal(grouped.conversations[0].subagentCount, 2);
  assert.equal(grouped.conversations[0].stepCount, 3);
  assert.equal(grouped.conversations[0].inputTokens, 3500);
  assert.equal(grouped.conversations[0].cacheReadTokens, 1500);
  assert.equal(grouped.conversations[0].outputTokens, 350);
  assert.equal(grouped.summary.totalTokens, 5350);

  const parentSteps = buildConversationSteps(parentRec, pricing, conversations);
  assert.equal(parentSteps.subagents?.length, 2);
  assert.equal(parentSteps.subagents?.[0].steps.length, 1);
  const childSteps = buildConversationSteps(childRec, pricing, conversations);
  assert.equal(childSteps.parentConversation?.conversationId, parentId);
  assert.equal(childSteps.parentConversation?.title, "Main user task");
});

test("inferBtwParents links /btw forked conversations to their parent and rolls up usage", () => {
  const root = makeTempDir("ts-btw-brain-");
  const dataDir = makeTempDir("ts-btw-data-");

  const parentId = "aaaa1111-1111-1111-1111-111111111111";
  const btwId = "bbbb2222-2222-2222-2222-222222222222";
  const otherId = "cccc3333-3333-3333-3333-333333333333";

  for (const id of [parentId, btwId, otherId]) {
    fs.mkdirSync(path.join(root, id, ".system_generated", "logs"), { recursive: true });
  }

  fs.writeFileSync(
    path.join(root, parentId, ".system_generated", "logs", "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-10T05:00:00Z",
        content: "<USER_REQUEST>\nParent conversation\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 129,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-10T05:34:14Z",
        model: "gemini-4-neon-high",
        input_tokens: 10082,
        cache_read_tokens: 162379,
        output_tokens: 500,
      }),
      JSON.stringify({
        step_index: 135,
        type: "GENERIC",
        created_at: "2026-12-10T05:35:36Z",
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  fs.writeFileSync(
    path.join(root, btwId, ".system_generated", "logs", "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 131,
        type: "USER_INPUT",
        created_at: "2026-12-10T05:34:47Z",
        content: "<USER_REQUEST>\nSide question via btw\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 132,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-10T05:34:47Z",
        model: "gemini-4-neon-high",
        input_tokens: 173309,
        cache_read_tokens: 0,
        output_tokens: 2394,
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  fs.writeFileSync(
    path.join(root, otherId, ".system_generated", "logs", "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-10T05:10:00Z",
        content: "<USER_REQUEST>\nUnrelated small conversation\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-10T05:10:05Z",
        model: "gemini-4-neon-high",
        input_tokens: 5000,
        cache_read_tokens: 0,
        output_tokens: 100,
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  const { conversations } = scanTranscripts(dataDir, { roots: [{ surface: "app", path: root }] });
  const inferred = inferBtwParents(conversations);
  const btwRec = inferred.find((c) => c.conversationId === btwId)!;

  assert.equal(btwRec.firstStepIndex, 131);
  assert.equal(btwRec.childKind, "btw");
  assert.equal(btwRec.parentConversationId, parentId);

  const pricing = cloneDefaultPricingConfig();
  const grouped = buildDashboardPayload(
    conversations,
    pricing,
    { days: 0, surface: "all" },
    [root],
    undefined,
    new Date("2026-12-10T06:00:00Z"),
  );

  assert.equal(grouped.conversations.length, 2);
  const parentSummary = grouped.conversations.find((c) => c.conversationId === parentId)!;
  assert.equal(parentSummary.subagentCount, 1);
  assert.equal(parentSummary.subagents?.[0].childKind, "btw");
  assert.equal(parentSummary.stepCount, 2);
  assert.equal(grouped.summary.totalTokens, 10082 + 162379 + 500 + 173309 + 2394 + 5000 + 100);

  const btwSteps = buildConversationSteps(
    conversations.find((c) => c.conversationId === btwId)!,
    pricing,
    conversations,
  );
  assert.equal(btwSteps.parentConversation?.conversationId, parentId);
  assert.equal(btwSteps.parentConversation?.title, "Parent conversation");
});

test("buildConversationSteps groups steps into turns by USER_INPUT boundaries", () => {
  const root = makeTempDir("ts-turns-brain-");
  const dataDir = makeTempDir("ts-turns-data-");
  const convId = "dddd4444-4444-4444-4444-444444444444";
  const logsDir = path.join(root, convId, ".system_generated", "logs");
  fs.mkdirSync(logsDir, { recursive: true });

  fs.writeFileSync(
    path.join(logsDir, "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-10T03:00:00Z",
        content: "<USER_REQUEST>\nFirst turn prompt\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-10T03:00:05Z",
        model: "gemini-4-neon-high",
        input_tokens: 1000,
        cache_read_tokens: 0,
        output_tokens: 100,
      }),
      JSON.stringify({
        step_index: 3,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-10T03:00:12Z",
        model: "gemini-4-neon-high",
        input_tokens: 500,
        cache_read_tokens: 1100,
        output_tokens: 200,
      }),
      JSON.stringify({
        step_index: 4,
        type: "USER_INPUT",
        created_at: "2026-12-10T03:10:00Z",
        content: "<USER_REQUEST>\nSecond turn prompt\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 5,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-10T03:10:05Z",
        model: "gemini-4-neon-high",
        input_tokens: 2000,
        cache_read_tokens: 0,
        output_tokens: 150,
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  const { conversations } = scanTranscripts(dataDir, { roots: [{ surface: "app", path: root }] });
  assert.equal(conversations.length, 1);
  assert.equal(conversations[0].userInputs.length, 2);

  const detail = buildConversationSteps(conversations[0], cloneDefaultPricingConfig());
  assert.equal(detail.turns.length, 2);

  assert.equal(detail.turns[0].turnIndex, 1);
  assert.equal(detail.turns[0].prompt, "First turn prompt");
  assert.equal(detail.turns[0].stepCount, 2);
  assert.equal(detail.turns[0].inputTokens, 1500);
  assert.equal(detail.turns[0].cacheReadTokens, 1100);
  assert.equal(detail.turns[0].outputTokens, 300);
  assert.equal(detail.turns[0].steps[0].turnIndex, 1);
  assert.equal(detail.turns[0].steps[1].turnIndex, 1);

  assert.equal(detail.turns[1].turnIndex, 2);
  assert.equal(detail.turns[1].prompt, "Second turn prompt");
  assert.equal(detail.turns[1].stepCount, 1);
  assert.equal(detail.turns[1].cacheMissCount, 1);
  assert.equal(detail.turns[1].steps[0].turnIndex, 2);
});

test("buildDashboardPayload populates rolling 12-month activityDaily independently of days filter", () => {
  const root = makeTempDir("ts-activity-brain-");
  const dataDir = makeTempDir("ts-activity-data-");
  const now = new Date("2026-12-10T12:00:00Z");

  // Conv 1: 45 days ago (app, gemini-4-neon-high) -> excluded from 7d summary, included in activityDaily
  const dir1 = path.join(root, "conv-45d", ".system_generated", "logs");
  fs.mkdirSync(dir1, { recursive: true });
  fs.writeFileSync(
    path.join(dir1, "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-10-26T08:00:00Z",
        content: "<USER_REQUEST>\nOlder work\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-10-26T08:01:00Z",
        model: "gemini-4-neon-high",
        input_tokens: 1000,
        cache_read_tokens: 3000,
        output_tokens: 200,
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  // Conv 2: 400 days ago -> excluded from both summary and activityDaily
  const dir2 = path.join(root, "conv-400d", ".system_generated", "logs");
  fs.mkdirSync(dir2, { recursive: true });
  fs.writeFileSync(
    path.join(dir2, "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: "2025-11-05T08:00:00Z",
        model: "gemini-4-neon-high",
        input_tokens: 5000,
        cache_read_tokens: 0,
        output_tokens: 100,
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  // Conv 3: today (cli, other-model)
  const cliRoot = makeTempDir("ts-activity-cli-");
  const dir3 = path.join(cliRoot, "conv-today", ".system_generated", "logs");
  fs.mkdirSync(dir3, { recursive: true });
  fs.writeFileSync(
    path.join(dir3, "transcript.jsonl"),
    [
      JSON.stringify({
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-10T09:00:00Z",
        model: "claude-4-sonnet",
        input_tokens: 2000,
        cache_read_tokens: 6000,
        output_tokens: 400,
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  const { conversations } = scanTranscripts(dataDir, {
    roots: [
      { surface: "app", path: root },
      { surface: "cli", path: cliRoot },
    ],
  });
  const pricing = cloneDefaultPricingConfig();

  const payload7d = buildDashboardPayload(
    conversations,
    pricing,
    { days: 7, surface: "all" },
    [root, cliRoot],
    undefined,
    now,
  );
  assert.equal(payload7d.summary.stepCount, 1);
  assert.equal(payload7d.activityDaily.length, 2);
  assert.equal(payload7d.activityDaily[0].date, "2026-10-26");
  assert.equal(payload7d.activityDaily[0].stepCount, 1);
  assert.equal(payload7d.activityDaily[1].date, "2026-12-10");

  // Surface and model filters still apply to activityDaily
  const payloadApp = buildDashboardPayload(
    conversations,
    pricing,
    { days: 7, surface: "app" },
    [root, cliRoot],
    undefined,
    now,
  );
  assert.equal(payloadApp.summary.stepCount, 0);
  assert.equal(payloadApp.activityDaily.length, 1);
  assert.equal(payloadApp.activityDaily[0].date, "2026-10-26");

  const payloadModel = buildDashboardPayload(
    conversations,
    pricing,
    { days: 7, surface: "all", model: "claude-4-sonnet" },
    [root, cliRoot],
    undefined,
    now,
  );
  assert.equal(payloadModel.activityDaily.length, 1);
  assert.equal(payloadModel.activityDaily[0].date, "2026-12-10");
});

test("default pricing uses 6 Antigravity v1 rules and handles corrupt/custom pricing.json", () => {
  const defaults = cloneDefaultPricingConfig();
  assert.equal(defaults.version, 1);
  assert.deepEqual(
    defaults.rules.map((r) => r.pattern),
    ["gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-neon", "opus", "sonnet", "*"],
  );

  assert.equal(matchPricingRule("gemini-4-carbon-high", defaults).rule.label, "Gemini 4 Carbon");
  assert.equal(matchPricingRule("gemini-4-hydrogen-medium", defaults).rule.label, "Gemini 4 Hydrogen");
  assert.equal(matchPricingRule("gemini-4-hydrogen-tiered-high", defaults).rule.label, "Gemini 4 Hydrogen");
  assert.equal(matchPricingRule("gemini-4-neon-high", defaults).rule.label, "Gemini 4 Neon");
  assert.equal(matchPricingRule("claude-opus-5-5", defaults).rule.label, "Claude Opus 5.5");
  assert.equal(matchPricingRule("claude-sonnet-5-5", defaults).rule.label, "Claude Sonnet 5.5");
  assert.equal(matchPricingRule("unknown-model", defaults).isFallback, true);

  // Initial load returns defaults without writing pricing.json on disk
  const dataDir1 = makeTempDir("ts-pricing-init-");
  const initialized = loadPricingConfig(dataDir1);
  assert.equal(initialized.version, 1);
  assert.equal(initialized.rules.length, 6);
  assert.equal(fs.existsSync(path.join(dataDir1, "pricing.json")), false);

  // Corrupt pricing.json falls back cleanly to v1 defaults
  const dataDir2 = makeTempDir("ts-pricing-corrupt-");
  fs.writeFileSync(path.join(dataDir2, "pricing.json"), "{broken", "utf8");
  const fallbackLoaded = loadPricingConfig(dataDir2);
  assert.equal(fallbackLoaded.version, 1);
  assert.equal(fallbackLoaded.rules.length, 6);

  // Customized pricing.json is preserved and fallback rule is appended if missing
  const dataDir3 = makeTempDir("ts-pricing-custom-");
  fs.writeFileSync(
    path.join(dataDir3, "pricing.json"),
    JSON.stringify({
      version: 1,
      currency: "USD",
      rules: [
        { id: "custom-rule", pattern: "my-model", label: "My Model", inputPerM: 2.0, cacheReadPerM: 0.5, outputPerM: 8.0 },
      ],
    }),
    "utf8",
  );
  const custom = loadPricingConfig(dataDir3);
  assert.equal(custom.rules.length, 2);
  assert.equal(custom.rules[0].pattern, "my-model");
  assert.equal(custom.rules[1].pattern, "*");
});

test("savePricingConfig, resetPricingConfig, and mergeNewBuiltins handle upgrades cleanly", () => {
  const dataDir = makeTempDir("ts-pricing-upgrade-");
  const defaults = cloneDefaultPricingConfig();

  // Saving custom prices writes pricing.json with knownBuiltinIds; reset deletes it
  const edited = {
    ...defaults,
    rules: defaults.rules.map((r) =>
      r.id === "opus-5-5" ? { ...r, inputPerM: 9.5 } : r,
    ),
  };
  savePricingConfig(dataDir, edited);
  const pricingPath = path.join(dataDir, "pricing.json");
  assert.ok(fs.existsSync(pricingPath));
  const rawSaved = JSON.parse(fs.readFileSync(pricingPath, "utf8")) as {
    knownBuiltinIds?: string[];
  };
  assert.ok(Array.isArray(rawSaved.knownBuiltinIds));
  assert.equal(rawSaved.knownBuiltinIds.length, defaults.rules.length);

  const resetResult = resetPricingConfig(dataDir);
  assert.equal(fs.existsSync(pricingPath), false);
  assert.equal(resetResult.rules.find((r) => r.id === "opus-5-5")?.inputPerM, 4.0);

  // Saved file with older knownBuiltinIds merges newly added built-ins before * without overwriting edits or restoring deleted rules
  fs.writeFileSync(
    pricingPath,
    JSON.stringify({
      version: 1,
      currency: "USD",
      knownBuiltinIds: ["gemini-4-carbon", "gemini-4-hydrogen", "opus-5-5", "sonnet-5-5", "fallback"],
      rules: [
        {
          id: "opus-5-5",
          pattern: "opus",
          label: "My Custom Opus",
          inputPerM: 9.5,
          cacheReadPerM: 0.2,
          outputPerM: 20.0,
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
    }),
    "utf8",
  );

  const loaded = loadPricingConfig(dataDir);
  assert.equal(loaded.rules.find((r) => r.id === "opus-5-5")?.inputPerM, 9.5);
  assert.equal(loaded.rules.find((r) => r.id === "gemini-4-carbon"), undefined);
  const neonIdx = loaded.rules.findIndex((r) => r.id === "gemini-4-neon");
  const fallbackIdx = loaded.rules.findIndex((r) => r.pattern === "*");
  assert.ok(neonIdx >= 0 && neonIdx < fallbackIdx);

  // mergeNewBuiltins inserts future built-in models before * and skips duplicates by id or pattern
  const futureMerged = mergeNewBuiltins(
    loaded,
    defaults.rules.map((r) => r.id),
    [
      ...defaults.rules,
      {
        id: "gemini-5-pro",
        pattern: "gemini-5-pro",
        label: "Gemini 5 Pro",
        inputPerM: 5.0,
        cacheReadPerM: 0.25,
        outputPerM: 25.0,
      },
      {
        id: "opus-dup",
        pattern: "opus",
        label: "Duplicate Pattern",
        inputPerM: 1.0,
        cacheReadPerM: 0.1,
        outputPerM: 2.0,
      },
    ],
  );
  assert.equal(futureMerged.rules.some((r) => r.id === "gemini-5-pro"), true);
  assert.equal(futureMerged.rules.some((r) => r.id === "opus-dup"), false);
  const futureIdx = futureMerged.rules.findIndex((r) => r.id === "gemini-5-pro");
  const futureFallbackIdx = futureMerged.rules.findIndex((r) => r.pattern === "*");
  assert.ok(futureIdx >= 0 && futureIdx < futureFallbackIdx);
});

test("scanTranscripts throttles index-v1.json writes in memory and flushes on demand", () => {
  const root = makeTempDir("ts-cache-brain-");
  const dataDir = makeTempDir("ts-cache-data-");
  const convId = "cache-conv-001";
  const logsDir = path.join(root, convId, ".system_generated", "logs");
  fs.mkdirSync(logsDir, { recursive: true });
  const transcriptPath = path.join(logsDir, "transcript.jsonl");
  const indexPath = path.join(dataDir, "index-v1.json");

  fs.writeFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-10T03:00:00Z",
      model: "gemini-4-neon-high",
      input_tokens: 1000,
      cache_read_tokens: 0,
      output_tokens: 100,
    }) + "\n",
    "utf8",
  );

  // Initial scan persists immediately because no index-v1.json existed yet.
  const res1 = scanTranscripts(dataDir, { roots: [{ surface: "app", path: root }] });
  assert.equal(res1.conversations.length, 1);
  assert.ok(fs.existsSync(indexPath));
  const mtime1 = fs.statSync(indexPath).mtimeMs;

  // Rapid subsequent append updates in-memory cache immediately without rewriting disk right away.
  fs.appendFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 2,
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-10T03:00:10Z",
      model: "gemini-4-neon-high",
      input_tokens: 500,
      cache_read_tokens: 1000,
      output_tokens: 120,
    }) + "\n",
    "utf8",
  );

  const res2 = scanTranscripts(dataDir, { roots: [{ surface: "app", path: root }] });
  assert.equal(res2.conversations[0].steps.length, 2);
  const diskBeforeFlush = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
    files: Record<string, { stepsByIndex: Record<string, unknown> }>;
  };
  assert.equal(Object.keys(diskBeforeFlush.files[transcriptPath].stepsByIndex).length, 1);
  assert.equal(fs.statSync(indexPath).mtimeMs, mtime1);

  // Explicit flush persists pending in-memory changes to disk.
  flushPendingIndexes();
  const diskAfterFlush = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
    files: Record<string, { stepsByIndex: Record<string, unknown> }>;
  };
  assert.equal(Object.keys(diskAfterFlush.files[transcriptPath].stepsByIndex).length, 2);

  // forceRescan rebuilds from disk and flushes immediately.
  const res3 = scanTranscripts(dataDir, {
    roots: [{ surface: "app", path: root }],
    forceRescan: true,
  });
  assert.equal(res3.conversations[0].steps.length, 2);
});

test("buildSegmentedSmoothLinePath breaks curves across idle gaps and skips single-point segments", () => {
  const segments = [
    [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ],
    [{ x: 50, y: 30 }],
    [
      { x: 70, y: 50 },
      { x: 90, y: 10 },
    ],
  ];
  const pathStr = buildSegmentedSmoothLinePath(segments, 0, 100);
  const moveCount = (pathStr.match(/\bM /g) ?? []).length;
  assert.equal(moveCount, 2);
  assert.ok(pathStr.includes("M 10.0 20.0"));
  assert.ok(pathStr.includes("M 70.0 50.0"));
  assert.ok(!pathStr.includes("50.0 30.0"));

  assert.equal(
    buildGapBridgePath(segments),
    "M 30.0 40.0 L 50.0 30.0 M 50.0 30.0 L 70.0 50.0",
  );
  assert.equal(buildGapBridgePath([segments[0]]), "");
});
