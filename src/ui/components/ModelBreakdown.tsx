import type { ModelStats } from "../../shared/types.js";
import { formatPercent, formatTokens, formatUsd, hitColor } from "../utils/format.js";

export function ModelBreakdown({ models }: { models: ModelStats[] }) {
  return (
    <div className="panel">
      <div className="panel-header">
        <h2 className="panel-title">Model breakdown</h2>
      </div>
      {models.length === 0 ? (
        <div className="empty-state">No model calls recorded for these filters.</div>
      ) : (
        <div className="table-wrap">
          <table className="model-table">
            <colgroup>
              <col style={{ width: "24%" }} />
              <col style={{ width: "9%" }} />
              <col style={{ width: "11%" }} />
              <col style={{ width: "11%" }} />
              <col style={{ width: "10%" }} />
              <col style={{ width: "15%" }} />
              <col style={{ width: "10%" }} />
              <col style={{ width: "10%" }} />
            </colgroup>
            <thead>
              <tr>
                <th>Model</th>
                <th className="num">Calls</th>
                <th className="num">Uncached</th>
                <th className="num">Cached</th>
                <th className="num">Output</th>
                <th className="num">Cache hit rate</th>
                <th className="num">Est. cost</th>
                <th className="num">Saved</th>
              </tr>
            </thead>
            <tbody>
              {models.map((m) => (
                <tr key={m.model}>
                  <td className="model-name truncate-cell" title={m.model}>
                    {m.model}
                  </td>
                  <td className="num">{m.stepCount}</td>
                  <td className="num">{formatTokens(m.inputTokens)}</td>
                  <td className="num">{formatTokens(m.cacheReadTokens)}</td>
                  <td className="num">{formatTokens(m.outputTokens)}</td>
                  <td className="num">
                    <div className="meter-cell">
                      <div className="meter-track">
                        <div
                          className="meter-fill"
                          style={{
                            width: `${Math.round(m.cacheHitRate * 100)}%`,
                            background: hitColor(m.cacheHitRate),
                          }}
                        />
                      </div>
                      <span>{formatPercent(m.cacheHitRate)}</span>
                    </div>
                  </td>
                  <td className="num">{formatUsd(m.estimatedCostUsd)}</td>
                  <td className="num" style={{ color: "var(--ts-cache)" }}>
                    {formatUsd(m.cacheSavingsUsd)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
