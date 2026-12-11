import type { DashboardSummary } from "../../shared/types.js";
import { formatPercent, formatTokens, formatUsd } from "../utils/format.js";

function HitRateRing({ ratio }: { ratio: number }) {
  const size = 40;
  const stroke = 4;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(1, ratio));
  const dashOffset = circumference * (1 - clamped);
  const color =
    clamped >= 0.7 ? "var(--ts-cache)" : clamped >= 0.4 ? "var(--ts-rate)" : "var(--ts-miss)";

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--ts-border)"
        strokeWidth={stroke}
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

export function KpiCards({
  summary,
  conversationCount,
}: {
  summary: DashboardSummary;
  conversationCount: number;
}) {
  const total = Math.max(1, summary.totalTokens);
  const cachePct = (summary.cacheReadTokens / total) * 100;
  const inputPct = (summary.inputTokens / total) * 100;
  const outputPct = (summary.outputTokens / total) * 100;

  return (
    <div className="kpi-grid">
      <div className="kpi-card">
        <div>
          <div className="kpi-label">Total tokens</div>
          <div className="kpi-value">{formatTokens(summary.totalTokens)}</div>
        </div>
        <div>
          <div className="proportion-bar" title="Cached / Uncached / Output proportion">
            <div style={{ width: `${cachePct}%`, background: "var(--ts-cache)" }} />
            <div style={{ width: `${inputPct}%`, background: "var(--ts-input)" }} />
            <div style={{ width: `${outputPct}%`, background: "var(--ts-output)" }} />
          </div>
          <div className="kpi-sub" style={{ marginTop: 6 }}>
            {formatTokens(summary.cacheReadTokens)} cached · {formatTokens(summary.inputTokens)}{" "}
            uncached · {formatTokens(summary.outputTokens)} out
          </div>
        </div>
      </div>

      <div className="kpi-card">
        <div className="kpi-top">
          <div>
            <div className="kpi-label">Cache hit rate</div>
            <div className="kpi-value">{formatPercent(summary.cacheHitRate)}</div>
          </div>
          <HitRateRing ratio={summary.cacheHitRate} />
        </div>
        <div
          className={`kpi-sub ${
            summary.cacheHitRate >= 0.7 ? "good" : summary.cacheHitRate < 0.4 ? "warn" : ""
          }`}
        >
          {summary.stepCount} calls · {summary.cacheMissCount}{" "}
          {summary.cacheMissCount === 1 ? "miss" : "misses"}
        </div>
      </div>

      <div className="kpi-card">
        <div>
          <div className="kpi-label">Estimated cost</div>
          <div className="kpi-value">{formatUsd(summary.estimatedCostUsd)}</div>
        </div>
        <div className="kpi-sub">
          {conversationCount} active {conversationCount === 1 ? "conversation" : "conversations"}
        </div>
      </div>

      <div className="kpi-card">
        <div>
          <div className="kpi-label">Cache savings</div>
          <div className="kpi-value savings">{formatUsd(summary.cacheSavingsUsd)}</div>
        </div>
        <div className="kpi-sub good">{formatPercent(summary.savingsRate)} lower than uncached</div>
      </div>
    </div>
  );
}
