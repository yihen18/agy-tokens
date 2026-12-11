import { Fragment, useMemo, useState } from "react";
import type { ConversationSummary } from "../../shared/types.js";
import {
  formatCompactTime,
  formatPercent,
  formatSurfaceLabel,
  formatTokens,
  formatUsd,
  hitColor,
} from "../utils/format.js";
import { AlertIcon, ChevronRightIcon, CloseIcon, SearchIcon } from "./Icons.js";

type SortKey = "lastAt" | "totalTokens" | "estimatedCostUsd" | "cacheHitRate";

function formatChildSummaryLabel(
  subagents: ConversationSummary[] | undefined,
  fallbackCount: number,
): string {
  if (!subagents || subagents.length === 0) {
    return `+${fallbackCount} ${fallbackCount === 1 ? "subagent" : "subagents"}`;
  }
  const btwCount = subagents.filter((s) => s.childKind === "btw").length;
  const subCount = subagents.length - btwCount;
  const parts: string[] = [];
  if (subCount > 0) parts.push(`${subCount} ${subCount === 1 ? "subagent" : "subagents"}`);
  if (btwCount > 0) parts.push(`${btwCount} /btw`);
  return `+${parts.join(", ")}`;
}

function formatChildType(kind?: "subagent" | "btw"): string {
  return kind === "btw" ? "/btw" : "Subagent";
}

export function ConversationList({
  conversations,
  totalCount,
  search,
  onSearchChange,
  onSearchSubmit,
  onSelectConversation,
}: {
  conversations: ConversationSummary[];
  totalCount?: number;
  search: string;
  onSearchChange: (val: string) => void;
  onSearchSubmit: (val: string) => void;
  onSelectConversation: (conversationId: string) => void;
}) {
  const [sortBy, setSortBy] = useState<SortKey>("lastAt");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const sorted = useMemo(() => {
    const copy = [...conversations];
    copy.sort((a, b) => {
      if (sortBy === "lastAt") return b.lastAt.localeCompare(a.lastAt);
      if (sortBy === "totalTokens") {
        return b.totalInputTokens + b.outputTokens - (a.totalInputTokens + a.outputTokens);
      }
      if (sortBy === "cacheHitRate") return b.cacheHitRate - a.cacheHitRate;
      return b.estimatedCostUsd - a.estimatedCostUsd;
    });
    return copy;
  }, [conversations, sortBy]);

  function toggleExpand(conversationId: string) {
    setExpanded((prev) => ({ ...prev, [conversationId]: !prev[conversationId] }));
  }

  return (
    <div className="panel">
      <div className="panel-header">
        <div>
          <h2 className="panel-title">Conversations</h2>
          <div className="brand-meta">
            {totalCount && totalCount > conversations.length
              ? `Showing latest ${conversations.length} of ${totalCount} conversations · Select one to inspect per-step cache hits`
              : "Select a conversation to inspect per-step cache hits"}
          </div>
        </div>

        <div className="toolbar">
          <div className="search-box">
            <span className="search-icon">
              <SearchIcon />
            </span>
            <input
              className="input search-input"
              placeholder="Filter by title or ID..."
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onSearchSubmit(search);
              }}
              aria-label="Filter conversations"
            />
            {search && (
              <button
                type="button"
                className="search-clear"
                aria-label="Clear search"
                onClick={() => {
                  onSearchChange("");
                  onSearchSubmit("");
                }}
              >
                <CloseIcon size={13} />
              </button>
            )}
          </div>

          <div className="segmented" role="group" aria-label="Sort conversations">
            {(
              [
                ["lastAt", "Recent"],
                ["totalTokens", "Tokens"],
                ["estimatedCostUsd", "Cost"],
                ["cacheHitRate", "Hit rate"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`segmented-item ${sortBy === key ? "active" : ""}`}
                onClick={() => setSortBy(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {sorted.length === 0 ? (
        <div className="empty-state">No conversations match the current filters.</div>
      ) : (
        <div className="table-wrap">
          <table className="conversations-table">
            <colgroup>
              <col />
              <col style={{ width: 76 }} />
              <col style={{ width: 168 }} />
              <col style={{ width: 58 }} />
              <col style={{ width: 78 }} />
              <col style={{ width: 124 }} />
              <col style={{ width: 68 }} />
              <col style={{ width: 78 }} />
              <col style={{ width: 128 }} />
              <col style={{ width: 28 }} />
            </colgroup>
            <thead>
              <tr>
                <th>Title</th>
                <th>Surface</th>
                <th>Primary model</th>
                <th className="num">Steps</th>
                <th className="num">Tokens</th>
                <th className="num">Cache hit rate</th>
                <th className="num">Misses</th>
                <th className="num">Cost</th>
                <th>Last active</th>
                <th aria-label="Inspect" />
              </tr>
            </thead>
            <tbody>
              {sorted.map((c) => {
                const total = c.totalInputTokens + c.outputTokens;
                const isExpanded = Boolean(expanded[c.conversationId]);
                const hasSubagents = c.subagentCount > 0 && c.subagents?.length;

                return (
                  <Fragment key={c.conversationId}>
                    <tr
                      className="clickable"
                      onClick={() => onSelectConversation(c.conversationId)}
                    >
                      <td className="title-cell" title={c.title}>
                        <div className="title-cell-inner">
                          <span className="title-text">{c.title}</span>
                          {hasSubagents && (
                            <button
                              type="button"
                              className="subagent-toggle"
                              aria-expanded={isExpanded}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleExpand(c.conversationId);
                              }}
                            >
                              {formatChildSummaryLabel(c.subagents, c.subagentCount)}
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="muted">{formatSurfaceLabel(c.surface)}</td>
                      <td className="muted truncate-cell" title={c.primaryModel}>
                        {c.primaryModel}
                      </td>
                      <td className="num">{c.stepCount}</td>
                      <td className="num">{formatTokens(total)}</td>
                      <td className="num">
                        <div className="meter-cell">
                          <div className="meter-track">
                            <div
                              className="meter-fill"
                              style={{
                                width: `${Math.round(c.cacheHitRate * 100)}%`,
                                background: hitColor(c.cacheHitRate),
                              }}
                            />
                          </div>
                          <span>{formatPercent(c.cacheHitRate)}</span>
                        </div>
                      </td>
                      <td className="num">
                        {c.cacheMissCount > 0 ? (
                          <span className="miss-pill">
                            <AlertIcon size={13} />
                            {c.cacheMissCount}
                          </span>
                        ) : (
                          <span className="muted">0</span>
                        )}
                      </td>
                      <td className="num">{formatUsd(c.estimatedCostUsd)}</td>
                      <td className="muted">{formatCompactTime(c.lastAt)}</td>
                      <td className="muted" style={{ width: 24 }}>
                        <ChevronRightIcon size={14} />
                      </td>
                    </tr>

                    {hasSubagents &&
                      isExpanded &&
                      c.subagents!.map((sub) => {
                        const subTotal = sub.totalInputTokens + sub.outputTokens;
                        return (
                          <tr
                            key={sub.conversationId}
                            className="clickable subagent-row"
                            onClick={() => onSelectConversation(sub.conversationId)}
                          >
                            <td className="title-cell subagent-indent" title={sub.title}>
                              ↳ {sub.title}
                            </td>
                            <td className="muted">{formatChildType(sub.childKind)}</td>
                            <td className="muted truncate-cell" title={sub.primaryModel}>
                              {sub.primaryModel}
                            </td>
                            <td className="num">{sub.stepCount}</td>
                            <td className="num">{formatTokens(subTotal)}</td>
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
                            <td className="num">
                              {sub.cacheMissCount > 0 ? (
                                <span className="miss-pill">
                                  <AlertIcon size={13} />
                                  {sub.cacheMissCount}
                                </span>
                              ) : (
                                <span className="muted">0</span>
                              )}
                            </td>
                            <td className="num">{formatUsd(sub.estimatedCostUsd)}</td>
                            <td className="muted">{formatCompactTime(sub.lastAt)}</td>
                            <td className="muted" style={{ width: 24 }}>
                              <ChevronRightIcon size={14} />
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
      )}
    </div>
  );
}
