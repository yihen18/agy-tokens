import { useMemo, useRef, useState } from "react";
import type { DailyStats } from "../../shared/types.js";
import { useContainerWidth } from "../hooks/useContainerWidth.js";
import { formatPercent, formatTokens, formatUsd } from "../utils/format.js";

interface ActivityCell {
  dateKey: string;
  date: Date;
  dayOfWeek: number;
  isFuture: boolean;
  isToday: boolean;
  stats: DailyStats | null;
}

interface HoveredCellState {
  weekIdx: number;
  dayIdx: number;
  cell: ActivityCell;
}

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const WEEKDAY_LABELS: Array<{ dayIdx: number; label: string }> = [
  { dayIdx: 1, label: "Mon" },
  { dayIdx: 3, label: "Wed" },
  { dayIdx: 5, label: "Fri" },
];

const HEAT_PALETTE = [
  "var(--ts-heat-0)",
  "var(--ts-heat-teal-1)",
  "var(--ts-heat-teal-2)",
  "var(--ts-heat-teal-3)",
  "var(--ts-heat-teal-4)",
] as const;

function formatLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatShortDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

function getDailyTokens(stats: DailyStats | null): number {
  if (!stats || stats.stepCount <= 0) return 0;
  return stats.inputTokens + stats.cacheReadTokens + stats.outputTokens;
}

function computeLevel(
  value: number,
  thresholds: [number, number, number] | null,
): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0 || !thresholds) return 0;
  const [t1, t2, t3] = thresholds;
  if (value <= t1) return 1;
  if (value <= t2) return 2;
  if (value <= t3) return 3;
  return 4;
}

export function ActivityHeatmap({
  activityDaily,
  generatedAt,
}: {
  activityDaily: DailyStats[];
  generatedAt: string;
}) {
  const [hovered, setHovered] = useState<HoveredCellState | null>(null);
  const [stageRef, containerWidth] = useContainerWidth(900);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const calendar = useMemo(() => {
    const parsed = new Date(generatedAt);
    const anchor = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
    const today = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
    const todayMs = today.getTime();
    const todayKey = formatLocalDateKey(today);

    const startDate = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - (52 * 7 + today.getDay()),
    );

    const byDate = new Map<string, DailyStats>();
    for (const entry of activityDaily) {
      byDate.set(entry.date, entry);
    }

    const weeks: ActivityCell[][] = [];
    const nonZero: number[] = [];

    for (let w = 0; w < 53; w++) {
      const week: ActivityCell[] = [];
      for (let d = 0; d < 7; d++) {
        const cellDate = new Date(
          startDate.getFullYear(),
          startDate.getMonth(),
          startDate.getDate() + w * 7 + d,
        );
        const isFuture = cellDate.getTime() > todayMs;
        const dateKey = formatLocalDateKey(cellDate);
        const stats = isFuture ? null : (byDate.get(dateKey) ?? null);
        const cell: ActivityCell = {
          dateKey,
          date: cellDate,
          dayOfWeek: d,
          isFuture,
          isToday: dateKey === todayKey,
          stats,
        };
        week.push(cell);
        if (!isFuture) {
          const val = getDailyTokens(stats);
          if (val > 0) nonZero.push(val);
        }
      }
      weeks.push(week);
    }

    // Compute month header labels at the first week where a month appears
    const rawMonths: Array<{ weekIdx: number; label: string }> = [];
    let prevMonth = -1;
    for (let w = 0; w < weeks.length; w++) {
      const firstValid = weeks[w].find((c) => !c.isFuture);
      if (!firstValid) continue;

      let monthToLabel: number | null = null;
      if (prevMonth === -1) {
        monthToLabel = firstValid.date.getMonth();
      } else {
        for (const c of weeks[w]) {
          if (c.isFuture) continue;
          const m = c.date.getMonth();
          if (m !== prevMonth && c.date.getDate() <= 7) {
            monthToLabel = m;
            break;
          }
        }
      }

      if (monthToLabel !== null && monthToLabel !== prevMonth) {
        rawMonths.push({ weekIdx: w, label: MONTH_SHORT[monthToLabel] });
        prevMonth = monthToLabel;
      }
    }

    // Drop labels that would collide (< 3 columns apart); if col 0 collides with col 1/2, drop col 0
    const monthLabels: Array<{ weekIdx: number; label: string }> = [];
    for (const item of rawMonths) {
      const prev = monthLabels[monthLabels.length - 1];
      if (!prev) {
        monthLabels.push(item);
      } else if (item.weekIdx - prev.weekIdx < 3) {
        if (prev.weekIdx === 0) {
          monthLabels[monthLabels.length - 1] = item;
        }
      } else {
        monthLabels.push(item);
      }
    }

    let thresholds: [number, number, number] | null = null;
    if (nonZero.length > 0) {
      nonZero.sort((a, b) => a - b);
      if (nonZero.length >= 4) {
        const n = nonZero.length;
        thresholds = [
          nonZero[Math.floor(n * 0.25)],
          nonZero[Math.floor(n * 0.5)],
          nonZero[Math.floor(n * 0.75)],
        ];
      } else {
        const max = nonZero[nonZero.length - 1];
        thresholds = [max * 0.25, max * 0.5, max * 0.75];
      }
    }

    return {
      weeks,
      monthLabels,
      thresholds,
      startLabel: formatShortDate(startDate),
      endLabel: formatShortDate(today),
    };
  }, [activityDaily, generatedAt]);

  const weekCount = calendar.weeks.length;
  const labelW = 28;
  const padRight = 2;
  const monthH = 18;
  const gap = containerWidth < 640 ? 2.5 : 3.5;
  const cellSize = Math.max(
    8,
    Math.min(18, (containerWidth - labelW - padRight - (weekCount - 1) * gap) / weekCount),
  );
  const gridW = weekCount * cellSize + (weekCount - 1) * gap;
  const svgW = Math.ceil(labelW + gridW + padRight);
  const svgH = Math.ceil(monthH + 7 * cellSize + 6 * gap + 2);
  const cellRadius = Math.min(3.5, cellSize * 0.24);

  const scrollLeft = scrollRef.current?.scrollLeft ?? 0;
  const hoveredRelX = hovered
    ? labelW + hovered.weekIdx * (cellSize + gap) - scrollLeft
    : 0;
  const flipLeft = hoveredRelX > containerWidth * 0.56;
  const popoverTop = hovered
    ? Math.max(0, Math.min(svgH - 116, monthH + hovered.dayIdx * (cellSize + gap) - 18))
    : 0;

  return (
    <div className="panel">
      <div className="panel-header">
        <div className="panel-title-group">
          <h2 className="panel-title">Activity</h2>
          <span className="panel-subtitle">Rolling 12 months · Tokens</span>
        </div>
      </div>

      <div className="activity-stage" ref={stageRef}>
        <div className="activity-scroll" ref={scrollRef}>
          <svg
            width={svgW}
            height={svgH}
            viewBox={`0 0 ${svgW} ${svgH}`}
            style={{ display: "block" }}
            onMouseLeave={() => setHovered(null)}
          >
            {calendar.monthLabels.map((m) => (
              <text
                key={`${m.label}-${m.weekIdx}`}
                x={labelW + m.weekIdx * (cellSize + gap)}
                y={11}
                className="chart-axis-text"
              >
                {m.label}
              </text>
            ))}

            {WEEKDAY_LABELS.map((w) => (
              <text
                key={w.label}
                x={labelW - 6}
                y={monthH + w.dayIdx * (cellSize + gap) + cellSize * 0.72}
                textAnchor="end"
                className="chart-axis-text"
              >
                {w.label}
              </text>
            ))}

            {calendar.weeks.map((week, weekIdx) =>
              week.map((cell, dayIdx) => {
                if (cell.isFuture) return null;
                const val = getDailyTokens(cell.stats);
                const level = computeLevel(val, calendar.thresholds);
                const isHovered =
                  hovered?.weekIdx === weekIdx && hovered?.dayIdx === dayIdx;

                let stroke = "none";
                let strokeWidth = 0;
                if (isHovered) {
                  stroke = "var(--ts-text)";
                  strokeWidth = 1.5;
                } else if (cell.isToday) {
                  stroke = "var(--ts-text-muted)";
                  strokeWidth = 1.2;
                } else if (level === 0) {
                  stroke = "var(--ts-heat-0-border)";
                  strokeWidth = 0.75;
                }

                return (
                  <rect
                    key={cell.dateKey}
                    x={labelW + weekIdx * (cellSize + gap)}
                    y={monthH + dayIdx * (cellSize + gap)}
                    width={cellSize}
                    height={cellSize}
                    rx={cellRadius}
                    fill={HEAT_PALETTE[level]}
                    stroke={stroke}
                    strokeWidth={strokeWidth}
                    style={{ cursor: "pointer" }}
                    onMouseEnter={() => setHovered({ weekIdx, dayIdx, cell })}
                  />
                );
              }),
            )}
          </svg>
        </div>

        {hovered && (
          <div
            className="chart-popover"
            style={{
              top: popoverTop,
              ...(flipLeft
                ? { right: Math.max(4, containerWidth - hoveredRelX + 10) }
                : { left: Math.max(4, hoveredRelX + cellSize + 10) }),
            }}
          >
            <div className="popover-title">
              <span>
                {hovered.cell.date.toLocaleDateString("en-US", {
                  weekday: "short",
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </span>
              <span className="muted num">
                {hovered.cell.stats?.stepCount ?? 0}{" "}
                {(hovered.cell.stats?.stepCount ?? 0) === 1 ? "call" : "calls"}
              </span>
            </div>

            {hovered.cell.stats && hovered.cell.stats.stepCount > 0 ? (
              <>
                <div className="popover-row">
                  <span>Total tokens</span>
                  <strong>{formatTokens(getDailyTokens(hovered.cell.stats))}</strong>
                </div>
                <div className="popover-row">
                  <span>Cache hit rate</span>
                  <strong>{formatPercent(hovered.cell.stats.cacheHitRate)}</strong>
                </div>
                <div className="popover-row">
                  <span>Cost / Saved</span>
                  <strong>
                    {formatUsd(hovered.cell.stats.estimatedCostUsd)} /{" "}
                    {formatUsd(hovered.cell.stats.cacheSavingsUsd)}
                  </strong>
                </div>
              </>
            ) : (
              <div className="muted" style={{ fontSize: 12 }}>
                No recorded activity on this day.
              </div>
            )}
          </div>
        )}
      </div>

      <div className="activity-footer">
        <span className="muted">
          {calendar.startLabel} – {calendar.endLabel} · Surface &amp; model filters apply
        </span>
        <div className="activity-legend">
          <span>Less</span>
          {HEAT_PALETTE.map((color, idx) => (
            <span
              key={idx}
              className="activity-swatch"
              style={{
                background: color,
                border: idx === 0 ? "1px solid var(--ts-heat-0-border)" : "none",
              }}
            />
          ))}
          <span>More</span>
        </div>
      </div>
    </div>
  );
}
