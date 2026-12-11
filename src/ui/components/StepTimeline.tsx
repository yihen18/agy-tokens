import { Fragment, useEffect, useState } from "react";
import type { ConversationStepsPayload } from "../../shared/types.js";
import { useContainerWidth } from "../hooks/useContainerWidth.js";
import { buildSmoothLinePath } from "../utils/chartPath.js";
import {
  formatGap,
  formatPercent,
  formatSurfaceLabel,
  formatTokens,
  formatUsd,
  hitColor,
} from "../utils/format.js";
import { AlertIcon, ArrowLeftIcon, ChevronRightIcon } from "./Icons.js";

export function StepTimeline({
  detail,
  loading,
  onBack,
  onSelectConversation,
}: {
  detail: ConversationStepsPayload | null;
  loading: boolean;
  onBack: () => void;
  onSelectConversation: (conversationId: string) => void;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [expandedTurns, setExpandedTurns] = useState<Record<number, boolean>>({});
  const [expandedThreads, setExpandedThreads] = useState<Record<string, boolean>>({});
  const [stageRef, containerWidth] = useContainerWidth(680);

  const convId = detail?.conversation.conversationId;
  const turns = detail?.turns ?? [];

  useEffect(() => {
    setHoveredIdx(null);
    setExpandedTurns({});
    setExpandedThreads({});
  }, [convId]);

  if (loading) {
    return (
      <div className="panel">
        <div className="loading-state" role="status" aria-live="polite">
          <div className="loading-spinner" aria-hidden="true" />
          <span>Loading conversation step diagnostics...</span>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="panel">
        <div className="empty-state">
          Select a conversation from the Conversations tab to inspect per-step cache hit rates and
          cache misses.
        </div>
      </div>
    );
  }

  const { conversation, steps } = detail;

  const height = containerWidth < 460 ? 168 : 186;
  const padLeft = 46;
  const padRight = 38;
  const padTop = 14;
  const padBottom = 22;
  const plotW = Math.max(120, containerWidth - padLeft - padRight);
  const plotH = height - padTop - padBottom;
  const maxStepTokens = Math.max(1, ...steps.map((s) => s.totalInputTokens + s.outputTokens));
  const slotW = plotW / Math.max(1, steps.length);
  const barW = Math.max(4, Math.min(24, slotW * 0.56));
  const segGap = 1.5;
  const labelStep = Math.max(1, Math.ceil((steps.length * 36) / plotW));

  const linePoints = steps.map((s, idx) => ({
    x: padLeft + idx * slotW + slotW / 2,
    y: padTop + plotH * (1 - s.cacheHitRate),
  }));
  const linePath = buildSmoothLinePath(linePoints, padTop, padTop + plotH);

  const safeHoveredIdx =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < steps.length ? hoveredIdx : null;
  const hovered = safeHoveredIdx !== null ? steps[safeHoveredIdx] : null;
  const hoveredPct =
    safeHoveredIdx !== null ? ((safeHoveredIdx + 0.5) / Math.max(1, steps.length)) * 100 : 0;
  const flipLeft = hoveredPct > 60;

  const stepIdxToChartIdx = new Map<number, number>();
  steps.forEach((s, i) => stepIdxToChartIdx.set(s.stepIndex, i));

  const allExpanded = turns.length > 0 && turns.every((t) => expandedTurns[t.turnIndex]);
  const linkedThreads = detail.subagents ?? [];
  const allThreadsExpanded =
    linkedThreads.length > 0 && linkedThreads.every((t) => expandedThreads[t.conversationId]);

  function toggleTurn(turnIndex: number) {
    setExpandedTurns((prev) => ({ ...prev, [turnIndex]: !prev[turnIndex] }));
  }

  function toggleAllTurns() {
    if (allExpanded) {
      setExpandedTurns({});
    } else {
      const next: Record<number, boolean> = {};
      for (const t of turns) next[t.turnIndex] = true;
      setExpandedTurns(next);
    }
  }

  function toggleThread(conversationId: string) {
    setExpandedThreads((prev) => ({ ...prev, [conversationId]: !prev[conversationId] }));
  }

  function toggleAllThreads() {
    if (allThreadsExpanded) {
      setExpandedThreads({});
    } else {
      const next: Record<string, boolean> = {};
      for (const t of linkedThreads) next[t.conversationId] = true;
      setExpandedThreads(next);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      <div className="panel">
        <div className="panel-header step-detail-header">
          <div className="step-detail-heading">
            <h2 className="panel-title step-detail-title" title={conversation.title}>
              {conversation.title}
            </h2>
            <div className="brand-meta num">
              {formatSurfaceLabel(conversation.surface)} · {turns.length}{" "}
              {turns.length === 1 ? "turn" : "turns"} · {conversation.stepCount} steps ·{" "}
              {formatPercent(conversation.cacheHitRate)} hit rate ·{" "}
              {formatUsd(conversation.estimatedCostUsd)} cost ·{" "}
              {formatUsd(conversation.cacheSavingsUsd)} saved
            </div>
          </div>
          <div className="step-detail-actions">
            {detail.parentConversation && (
              <button
                type="button"
                className="btn parent-btn"
                onClick={() => onSelectConversation(detail.parentConversation!.conversationId)}
                title={detail.parentConversation.title}
              >
                <span className="truncate-cell">
                  Parent: {detail.parentConversation.title}
                </span>
              </button>
            )}
            <button type="button" className="btn" onClick={onBack}>
              <ArrowLeftIcon />
              Back to conversations
            </button>
          </div>
        </div>

        <div className="chart-stage" ref={stageRef} style={{ marginBottom: 16 }}>
          <svg
            width={containerWidth}
            height={height}
            viewBox={`0 0 ${containerWidth} ${height}`}
            style={{ display: "block", overflow: "visible" }}
            onMouseLeave={() => setHoveredIdx(null)}
          >
            {[0, 0.5, 1].map((ratio) => {
              const y = padTop + plotH * (1 - ratio);
              return (
                <g key={ratio}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={containerWidth - padRight}
                    y2={y}
                    stroke="var(--ts-border)"
                    strokeOpacity="0.6"
                    strokeDasharray="3 3"
                  />
                  <text x={padLeft - 8} y={y + 3.5} textAnchor="end" className="chart-axis-text">
                    {formatTokens(maxStepTokens * ratio)}
                  </text>
                  <text
                    x={containerWidth - padRight + 8}
                    y={y + 3.5}
                    textAnchor="start"
                    className="chart-axis-rate"
                  >
                    {Math.round(ratio * 100)}%
                  </text>
                </g>
              );
            })}

            {safeHoveredIdx !== null && (
              <line
                x1={padLeft + safeHoveredIdx * slotW + slotW / 2}
                y1={padTop}
                x2={padLeft + safeHoveredIdx * slotW + slotW / 2}
                y2={padTop + plotH}
                stroke="var(--ts-border)"
                strokeWidth="1"
              />
            )}

            {steps.map((s, idx) => {
              const x = padLeft + idx * slotW + (slotW - barW) / 2;
              const hCache = (s.cacheReadTokens / maxStepTokens) * plotH;
              const hInput = (s.inputTokens / maxStepTokens) * plotH;
              const hOut = (s.outputTokens / maxStepTokens) * plotH;
              const yCache = padTop + plotH - hCache;
              const yInput = yCache - hInput - (hCache > 0 && hInput > 0 ? segGap : 0);
              const yOut =
                yInput - hOut - ((hCache > 0 || hInput > 0) && hOut > 0 ? segGap : 0);
              const dimmed = safeHoveredIdx !== null && safeHoveredIdx !== idx;

              return (
                <g
                  key={s.stepIndex}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onClick={() => {
                    if (s.turnIndex) {
                      setExpandedTurns((prev) => ({ ...prev, [s.turnIndex!]: true }));
                    }
                    setHoveredIdx(idx);
                  }}
                  style={{ cursor: "pointer", opacity: dimmed ? 0.35 : 1 }}
                >
                  <rect
                    x={padLeft + idx * slotW}
                    y={padTop}
                    width={slotW}
                    height={plotH}
                    fill="transparent"
                  />
                  {hCache > 0 && (
                    <rect
                      x={x}
                      y={yCache}
                      width={barW}
                      height={hCache}
                      fill="var(--ts-cache-bar)"
                      rx={2.5}
                    />
                  )}
                  {hInput > 0 && (
                    <rect
                      x={x}
                      y={yInput}
                      width={barW}
                      height={hInput}
                      fill="var(--ts-input-bar)"
                      rx={2.5}
                    />
                  )}
                  {hOut > 0 && (
                    <rect
                      x={x}
                      y={yOut}
                      width={barW}
                      height={hOut}
                      fill="var(--ts-output-bar)"
                      rx={2.5}
                    />
                  )}
                  {idx % labelStep === 0 && (
                    <text
                      x={padLeft + idx * slotW + slotW / 2}
                      y={height - 5}
                      textAnchor="middle"
                      className="chart-axis-text"
                    >
                      #{s.stepIndex}
                    </text>
                  )}
                </g>
              );
            })}

            {steps.length > 1 && (
              <path
                fill="none"
                stroke="var(--ts-rate)"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                d={linePath}
                style={{ pointerEvents: "none" }}
              />
            )}

            {linePoints.map((pt, idx) => {
              const s = steps[idx];
              const active = safeHoveredIdx === idx;
              if (!s.isCacheMiss && !active && steps.length > 12) return null;
              return (
                <circle
                  key={`step-dot-${s.stepIndex}`}
                  cx={pt.x}
                  cy={pt.y}
                  r={s.isCacheMiss ? 4.5 : active ? 4 : 2}
                  fill={s.isCacheMiss ? "var(--ts-miss)" : active ? "var(--ts-bg)" : "var(--ts-rate)"}
                  stroke={s.isCacheMiss ? "var(--ts-bg)" : "var(--ts-rate)"}
                  strokeWidth={s.isCacheMiss || active ? 1.75 : 0}
                  style={{ pointerEvents: "none" }}
                />
              );
            })}
          </svg>

          {hovered && (
            <div
              className="chart-popover"
              style={
                flipLeft
                  ? { right: `${Math.max(4, 100 - hoveredPct + 2)}%` }
                  : { left: `${Math.max(4, hoveredPct + 2)}%` }
              }
            >
              <div className="popover-title">
                <span>
                  {hovered.turnIndex ? `Turn #${hovered.turnIndex} · ` : ""}Step #
                  {hovered.stepIndex}
                </span>
                <span className="muted num">Gap {formatGap(hovered.gapSeconds)}</span>
              </div>
              <div className="popover-row">
                <span>Hit rate</span>
                <strong>{formatPercent(hovered.cacheHitRate)}</strong>
              </div>
              <div className="popover-row">
                <span>Cached / Uncached</span>
                <strong>
                  {formatTokens(hovered.cacheReadTokens)} / {formatTokens(hovered.inputTokens)}
                </strong>
              </div>
              <div className="popover-row">
                <span>Output / Cost</span>
                <strong>
                  {formatTokens(hovered.outputTokens)} / {formatUsd(hovered.costUsd)}
                </strong>
              </div>
              {hovered.isCacheMiss && hovered.missReason && (
                <div className="miss-pill" style={{ marginTop: 6, fontSize: 11.5 }}>
                  <AlertIcon size={12} />
                  <span>{hovered.missReason}</span>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="table-toolbar">
          <div className="brand-meta">
            Turns ({turns.length}) · Click a turn to expand its model steps
          </div>
          {turns.length > 1 && (
            <button type="button" className="btn" onClick={toggleAllTurns}>
              {allExpanded ? "Collapse all" : "Expand all"}
            </button>
          )}
        </div>

        <div className="table-wrap">
          <table className="steps-table">
            <thead>
              <tr>
                <th>Turn / Step</th>
                <th className="num">Gap</th>
                <th className="num">Uncached</th>
                <th className="num">Cached</th>
                <th className="num">Output</th>
                <th className="num">Cache hit rate</th>
                <th>Notes &amp; tools</th>
              </tr>
            </thead>
            <tbody>
              {turns.map((turn, tIdx) => {
                const isOpen = Boolean(expandedTurns[turn.turnIndex]);
                let turnGapSeconds: number | null = null;
                if (tIdx > 0) {
                  const prevEnd = Date.parse(turns[tIdx - 1].endedAt);
                  const currStart = Date.parse(turn.startedAt);
                  if (Number.isFinite(prevEnd) && Number.isFinite(currStart)) {
                    turnGapSeconds = Math.max(0, Math.round((currStart - prevEnd) / 1000));
                  }
                }

                return (
                  <Fragment key={turn.turnIndex}>
                    <tr
                      className="clickable turn-row"
                      onClick={() => toggleTurn(turn.turnIndex)}
                    >
                      <td className="turn-prompt-cell" title={turn.prompt}>
                        <div className="turn-prompt-inner">
                          <span className={`turn-chevron ${isOpen ? "open" : ""}`}>
                            <ChevronRightIcon size={13} />
                          </span>
                          <span className="turn-label">Turn #{turn.turnIndex}</span>
                          <span className="turn-prompt-text">{turn.prompt}</span>
                          <span className="turn-steps-badge">
                            {turn.stepCount} {turn.stepCount === 1 ? "step" : "steps"}
                          </span>
                        </div>
                      </td>
                      <td className="num muted">{formatGap(turnGapSeconds)}</td>
                      <td className="num">{formatTokens(turn.inputTokens)}</td>
                      <td className="num">{formatTokens(turn.cacheReadTokens)}</td>
                      <td className="num">{formatTokens(turn.outputTokens)}</td>
                      <td className="num">
                        <div className="meter-cell">
                          <div className="meter-track">
                            <div
                              className="meter-fill"
                              style={{
                                width: `${Math.round(turn.cacheHitRate * 100)}%`,
                                background: hitColor(turn.cacheHitRate),
                              }}
                            />
                          </div>
                          <span>{formatPercent(turn.cacheHitRate)}</span>
                        </div>
                      </td>
                      <td>
                        {turn.cacheMissCount > 0 && (
                          <span className="miss-pill">
                            <AlertIcon size={13} />
                            <span>
                              {turn.cacheMissCount}{" "}
                              {turn.cacheMissCount === 1 ? "cache miss" : "cache misses"}
                            </span>
                          </span>
                        )}
                      </td>
                    </tr>

                    {isOpen &&
                      turn.steps.map((s) => {
                        const chartIdx = stepIdxToChartIdx.get(s.stepIndex) ?? null;
                        return (
                          <tr
                            key={s.stepIndex}
                            className={`turn-step-row ${
                              chartIdx !== null && safeHoveredIdx === chartIdx ? "row-active" : ""
                            }`}
                            onMouseEnter={() => {
                              if (chartIdx !== null) setHoveredIdx(chartIdx);
                            }}
                            onMouseLeave={() => setHoveredIdx(null)}
                          >
                            <td className="turn-step-indent" title={s.model}>
                              <div className="turn-step-inner">
                                <span className="turn-label">↳ Step #{s.stepIndex}</span>
                                <span className="step-model">{s.model}</span>
                              </div>
                            </td>
                            <td className="num muted">{formatGap(s.gapSeconds)}</td>
                            <td className="num">{formatTokens(s.inputTokens)}</td>
                            <td className="num">{formatTokens(s.cacheReadTokens)}</td>
                            <td className="num">{formatTokens(s.outputTokens)}</td>
                            <td className="num">
                              <div className="meter-cell">
                                <div className="meter-track">
                                  <div
                                    className="meter-fill"
                                    style={{
                                      width: `${Math.round(s.cacheHitRate * 100)}%`,
                                      background: hitColor(s.cacheHitRate),
                                    }}
                                  />
                                </div>
                                <span>{formatPercent(s.cacheHitRate)}</span>
                              </div>
                            </td>
                            <td className="step-notes-cell">
                              {s.isCacheMiss && (
                                <span
                                  className="miss-pill"
                                  style={s.toolNames.length > 0 ? { marginRight: 8 } : undefined}
                                >
                                  <AlertIcon size={13} />
                                  <span>{s.missReason}</span>
                                </span>
                              )}
                              {s.toolNames.length > 0 && (
                                <span className="muted">{s.toolNames.join(", ")}</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {linkedThreads.length > 0 && (
        <div className="panel">
          <div className="panel-header">
            <div>
              <h3 className="panel-title">
                {linkedThreads.some((s) => s.childKind === "btw")
                  ? `Linked threads (${linkedThreads.length})`
                  : `Subagents (${linkedThreads.length})`}
              </h3>
              <div className="brand-meta">
                Rolled into this conversation · Click a thread to expand its model steps
              </div>
            </div>
            {linkedThreads.length > 1 && (
              <button type="button" className="btn" onClick={toggleAllThreads}>
                {allThreadsExpanded ? "Collapse all" : "Expand all"}
              </button>
            )}
          </div>
          <div className="table-wrap">
            <table className="linked-threads-table">
              <thead>
                <tr>
                  <th>Thread / Step</th>
                  <th>Type / Gap</th>
                  <th className="num">Uncached</th>
                  <th className="num">Cached</th>
                  <th className="num">Output</th>
                  <th className="num">Cache hit rate</th>
                  <th>Notes &amp; tools</th>
                </tr>
              </thead>
              <tbody>
                {linkedThreads.map((sub) => {
                  const isThreadOpen = Boolean(expandedThreads[sub.conversationId]);
                  return (
                    <Fragment key={sub.conversationId}>
                      <tr
                        className="clickable turn-row"
                        onClick={() => toggleThread(sub.conversationId)}
                      >
                        <td className="turn-prompt-cell" title={sub.title}>
                          <div className="turn-prompt-inner">
                            <span className={`turn-chevron ${isThreadOpen ? "open" : ""}`}>
                              <ChevronRightIcon size={13} />
                            </span>
                            <span className="thread-title-text">{sub.title}</span>
                            <span className="turn-steps-badge">
                              {sub.stepCount} {sub.stepCount === 1 ? "step" : "steps"}
                            </span>
                          </div>
                        </td>
                        <td className="muted">{sub.childKind === "btw" ? "/btw" : "Subagent"}</td>
                        <td className="num">{formatTokens(sub.inputTokens)}</td>
                        <td className="num">{formatTokens(sub.cacheReadTokens)}</td>
                        <td className="num">{formatTokens(sub.outputTokens)}</td>
                        <td className="num">
                          <div className="meter-cell">
                            <div className="meter-track">
                              <div
                                className="meter-fill"
                                style={{
                                  width: `${Math.round(sub.cacheHitRate * 100)}%`,
                                  background: hitColor(sub.cacheHitRate),
                                }}
                              />
                            </div>
                            <span>{formatPercent(sub.cacheHitRate)}</span>
                          </div>
                        </td>
                        <td>
                          {sub.cacheMissCount > 0 && (
                            <span className="miss-pill">
                              <AlertIcon size={13} />
                              <span>
                                {sub.cacheMissCount}{" "}
                                {sub.cacheMissCount === 1 ? "cache miss" : "cache misses"}
                              </span>
                            </span>
                          )}
                        </td>
                      </tr>

                      {isThreadOpen &&
                        sub.steps.map((s) => (
                          <tr key={s.stepIndex} className="turn-step-row">
                            <td className="turn-step-indent" title={s.model}>
                              <div className="turn-step-inner">
                                <span className="turn-label">↳ Step #{s.stepIndex}</span>
                                <span className="step-model">{s.model}</span>
                              </div>
                            </td>
                            <td className="muted">{formatGap(s.gapSeconds)}</td>
                            <td className="num">{formatTokens(s.inputTokens)}</td>
                            <td className="num">{formatTokens(s.cacheReadTokens)}</td>
                            <td className="num">{formatTokens(s.outputTokens)}</td>
                            <td className="num">
                              <div className="meter-cell">
                                <div className="meter-track">
                                  <div
                                    className="meter-fill"
                                    style={{
                                      width: `${Math.round(s.cacheHitRate * 100)}%`,
                                      background: hitColor(s.cacheHitRate),
                                    }}
                                  />
                                </div>
                                <span>{formatPercent(s.cacheHitRate)}</span>
                              </div>
                            </td>
                            <td className="step-notes-cell">
                              {s.isCacheMiss && (
                                <span
                                  className="miss-pill"
                                  style={s.toolNames.length > 0 ? { marginRight: 8 } : undefined}
                                >
                                  <AlertIcon size={13} />
                                  <span>{s.missReason}</span>
                                </span>
                              )}
                              {s.toolNames.length > 0 && (
                                <span className="muted">{s.toolNames.join(", ")}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
