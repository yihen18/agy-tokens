import { useEffect, useState } from "react";
import type { PricingRule } from "../../shared/types.js";
import { CloseIcon, PlusIcon, RotateCcwIcon, TrashIcon } from "./Icons.js";

export function PricingModal({
  initialRules,
  saving,
  onSave,
  onReset,
  onClose,
}: {
  initialRules: PricingRule[];
  saving: boolean;
  onSave: (rules: PricingRule[]) => Promise<void>;
  onReset: () => Promise<void>;
  onClose: () => void;
}) {
  const [rules, setRules] = useState<PricingRule[]>(() =>
    initialRules.map((r) => ({ ...r })),
  );

  useEffect(() => {
    setRules(initialRules.map((r) => ({ ...r })));
  }, [initialRules]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  function updateRule(idx: number, patch: Partial<PricingRule>) {
    setRules((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  }

  function addRule() {
    setRules((prev) => [
      {
        id: `custom-${Date.now()}`,
        pattern: "custom-model",
        label: "Custom Model",
        inputPerM: 1.0,
        cacheReadPerM: 0.25,
        outputPerM: 5.0,
      },
      ...prev,
    ]);
  }

  function removeRule(idx: number) {
    setRules((prev) => prev.filter((_, i) => i !== idx));
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Model pricing settings"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-panel">
        <div className="panel-header" style={{ marginBottom: 0 }}>
          <div>
            <h2 className="panel-title">Model pricing</h2>
            <div className="brand-meta">
              USD per 1M tokens. Rules match top-to-bottom by substring; * is the fallback.
            </div>
          </div>
          <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </button>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Label</th>
                <th>Pattern</th>
                <th className="num">Input / 1M</th>
                <th className="num">Cached / 1M</th>
                <th className="num">Output / 1M</th>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {rules.map((rule, idx) => (
                <tr key={rule.id}>
                  <td>
                    <input
                      className="input"
                      style={{ width: 150 }}
                      value={rule.label}
                      onChange={(e) => updateRule(idx, { label: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      className="input"
                      style={{ width: 155 }}
                      value={rule.pattern}
                      disabled={rule.pattern === "*"}
                      onChange={(e) => updateRule(idx, { pattern: e.target.value })}
                    />
                  </td>
                  <td className="num">
                    <span className="price-input-wrap">
                      $
                      <input
                        className="input price-input"
                        type="number"
                        step="0.01"
                        min="0"
                        value={rule.inputPerM}
                        onChange={(e) =>
                          updateRule(idx, {
                            inputPerM: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                      />
                    </span>
                  </td>
                  <td className="num">
                    <span className="price-input-wrap">
                      $
                      <input
                        className="input price-input"
                        type="number"
                        step="0.01"
                        min="0"
                        value={rule.cacheReadPerM}
                        onChange={(e) =>
                          updateRule(idx, {
                            cacheReadPerM: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                      />
                    </span>
                  </td>
                  <td className="num">
                    <span className="price-input-wrap">
                      $
                      <input
                        className="input price-input"
                        type="number"
                        step="0.01"
                        min="0"
                        value={rule.outputPerM}
                        onChange={(e) =>
                          updateRule(idx, {
                            outputPerM: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                      />
                    </span>
                  </td>
                  <td>
                    {rule.pattern !== "*" && (
                      <button
                        type="button"
                        className="btn btn-icon btn-ghost"
                        onClick={() => removeRule(idx)}
                        aria-label="Delete rule"
                      >
                        <TrashIcon />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="modal-footer">
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn" onClick={addRule} disabled={saving}>
              <PlusIcon />
              Add rule
            </button>
            <button type="button" className="btn" onClick={onReset} disabled={saving}>
              <RotateCcwIcon />
              Reset defaults
            </button>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving}
            onClick={() => onSave(rules)}
          >
            {saving ? "Saving..." : "Save changes"}
          </button>
        </div>
      </div>
    </div>
  );
}
