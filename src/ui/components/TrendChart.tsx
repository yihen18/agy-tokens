import { useState } from "react";
import type { DailyStats } from "../../shared/types.js";
import { useContainerWidth } from "../hooks/useContainerWidth.js";
import {
  buildGapBridgePath,
  buildSegmentedSmoothLinePath,
  type ChartPoint,
} from "../utils/chartPath.js";
import { formatPercent, formatTokens, formatUsd } from "../utils/format.js";

export function TrendChart({ daily }: { daily: DailyStats[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [stageRef, containerWidth] = useContainerWidth(680);

  if (daily.length === 0) {
    return (
      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Daily usage &amp; cache efficiency</h2>
        </div>
        <div className="empty-state">No daily activity for the current filters.</div>
      </div>
    );
  }

  const height = containerWidth < 460 ? 188 : 216;
  const padLeft = 46;
  const padRight = 38;
  const padTop = 14;
  const padBottom = 24;
  const plotW = Math.max(120, containerWidth - padLeft - padRight);
  const plotH = height - padTop - padBottom;

  const maxPrimary = Math.max(
    1,
    ...daily.map((d) => d.inputTokens + d.cacheReadTokens + d.outputTokens),
  );

  const slotW = plotW / daily.length;
  const barW = Math.max(4, Math.min(26, slotW * 0.56));
  const segGap = 1.5;

  const segments: Array<Array<ChartPoint & { idx: number }>> = [];
  let currentSegment: Array<ChartPoint & { idx: number }> = [];
  const isolatedActiveIndices = new Set<number>();

  daily.forEach((d, idx) => {
    if (d.stepCount > 0) {
      currentSegment.push({
        idx,
        x: padLeft + idx * slotW + slotW / 2,
        y: padTop + plotH * (1 - d.cacheHitRate),
      });
    } else if (currentSegment.length > 0) {
      if (currentSegment.length === 1) {
        isolatedActiveIndices.add(currentSegment[0].idx);
      }
      segments.push(currentSegment);
      currentSegment = [];
    }
  });
  if (currentSegment.length > 0) {
    if (currentSegment.length === 1) {
      isolatedActiveIndices.add(currentSegment[0].idx);
    }
    segments.push(currentSegment);
  }

  const linePath = buildSegmentedSmoothLinePath(segments, padTop, padTop + plotH);
  const bridgePath = buildGapBridgePath(segments);

  const safeHoveredIdx =
    hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < daily.length ? hoveredIdx : null;
  const hovered = safeHoveredIdx !== null ? daily[safeHoveredIdx] : null;
  const hoveredPct = safeHoveredIdx !== null ? ((safeHoveredIdx + 0.5) / daily.length) * 100 : 0;
  const flipLeft = hoveredPct > 60;
  const labelStep = Math.max(1, Math.ceil((daily.length * 46) / plotW));
  const target70Y = padTop + plotH * 0.3;

  return (
    <div className="panel">
      <div className="panel-header">
        <h2 className="panel-title">Daily usage &amp; cache efficiency</h2>
        <div className="legend">
          <span className="legend-item">
            <span className="swatch" style={{ background: "var(--ts-cache)" }} />
            Cached
          </span>
          <span className="legend-item">
            <span className="swatch" style={{ background: "var(--ts-input)" }} />
            Uncached
          </span>
          <span className="legend-item">
            <span className="swatch" style={{ background: "var(--ts-output)" }} />
            Output
          </span>
          <span className="legend-item">
            <span className="swatch-line" style={{ background: "var(--ts-rate)" }} />
            Hit rate
          </span>
        </div>
      </div>

      <div className="chart-stage" ref={stageRef}>
        <svg
          width={containerWidth}
          height={height}
          viewBox={`0 0 ${containerWidth} ${height}`}
          style={{ display: "block", overflow: "visible" }}
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {[0, 0.5, 1].map((ratio) => {
            const y = padTop + plotH * (1 - ratio);
            const val = maxPrimary * ratio;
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
                  {formatTokens(val)}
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

          <line
            x1={padLeft}
            y1={target70Y}
            x2={containerWidth - padRight}
            y2={target70Y}
            stroke="var(--ts-rate)"
            strokeOpacity="0.22"
            strokeDasharray="4 4"
          />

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

          {daily.map((d, idx) => {
            const x = padLeft + idx * slotW + (slotW - barW) / 2;
            const dimmed = safeHoveredIdx !== null && safeHoveredIdx !== idx;

            const hCache = (d.cacheReadTokens / maxPrimary) * plotH;
            const hInput = (d.inputTokens / maxPrimary) * plotH;
            const hOut = (d.outputTokens / maxPrimary) * plotH;
            const yCache = padTop + plotH - hCache;
            const yInput = yCache - hInput - (hCache > 0 && hInput > 0 ? segGap : 0);
            const yOut =
              yInput - hOut - ((hCache > 0 || hInput > 0) && hOut > 0 ? segGap : 0);

            return (
              <g
                key={d.date}
                onMouseEnter={() => setHoveredIdx(idx)}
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
                    {d.date.slice(5)}
                  </text>
                )}
              </g>
            );
          })}

          {bridgePath.length > 0 && (
            <path
              fill="none"
              stroke="var(--ts-rate)"
              strokeWidth="1.5"
              strokeOpacity="0.45"
              strokeDasharray="3 4"
              strokeLinecap="round"
              d={bridgePath}
              style={{ pointerEvents: "none" }}
            />
          )}

          {linePath.length > 0 && (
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

          {daily.map((d, idx) => {
            if (d.stepCount === 0) return null;
            const active = safeHoveredIdx === idx;
            const isIsolated = isolatedActiveIndices.has(idx);
            if (!active && !isIsolated && daily.length > 10) return null;
            const ptX = padLeft + idx * slotW + slotW / 2;
            const ptY = padTop + plotH * (1 - d.cacheHitRate);
            return (
              <circle
                key={`dot-${d.date}`}
                cx={ptX}
                cy={ptY}
                r={active ? 4 : isIsolated ? 2.5 : 2}
                fill={active ? "var(--ts-bg)" : "var(--ts-rate)"}
                stroke="var(--ts-rate)"
                strokeWidth={active ? 2 : 0}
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
              <span>{hovered.date}</span>
              <span className="muted num">{hovered.stepCount} calls</span>
            </div>
            <div className="popover-row">
              <span>Total tokens</span>
              <strong>
                {formatTokens(
                  hovered.cacheReadTokens + hovered.inputTokens + hovered.outputTokens,
                )}
              </strong>
            </div>
            <div className="popover-row">
              <span>Hit rate</span>
              <strong>
                {hovered.stepCount > 0 ? formatPercent(hovered.cacheHitRate) : "—"}
              </strong>
            </div>
            <div className="popover-row">
              <span>Cached</span>
              <strong>{formatTokens(hovered.cacheReadTokens)}</strong>
            </div>
            <div className="popover-row">
              <span>Uncached</span>
              <strong>{formatTokens(hovered.inputTokens)}</strong>
            </div>
            <div className="popover-row">
              <span>Output</span>
              <strong>{formatTokens(hovered.outputTokens)}</strong>
            </div>
            <div className="popover-row">
              <span>Cost / Saved</span>
              <strong>
                {formatUsd(hovered.estimatedCostUsd)} / {formatUsd(hovered.cacheSavingsUsd)}
              </strong>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
