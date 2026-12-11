import { useEffect, useState } from "react";
import type { PricingRule } from "../../shared/types.js";
import { AlertIcon, CloseIcon, PlusIcon, RotateCcwIcon, TrashIcon } from "./Icons.js";

interface DraftPricingRule {
  id: string;
  pattern: string;
  label: string;
  inputPerM: string;
  cacheReadPerM: string;
  outputPerM: string;
  isFallback: boolean;
}

function toDraftRules(rules: PricingRule[]): DraftPricingRule[] {
  return rules.map((r) => ({
    id: r.id,
    pattern: r.pattern,
    label: r.label,
    inputPerM: String(r.inputPerM),
    cacheReadPerM: String(r.cacheReadPerM),
    outputPerM: String(r.outputPerM),
    isFallback: r.pattern === "*",
  }));
}

function parseNonNegativePrice(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

export function PricingModal({
  initialRules,
  saving,
  error,
  onSave,
  onReset,
  onClose,
}: {
  initialRules: PricingRule[];
  saving: boolean;
  error?: string | null;
  onSave: (rules: PricingRule[]) => Promise<void>;
  onReset: () => Promise<void>;
  onClose: () => void;
}) {
  const [rules, setRules] = useState<DraftPricingRule[]>(() => toDraftRules(initialRules));
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    setRules(toDraftRules(initialRules));
    setValidationError(null);
  }, [initialRules]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  function updateRule(idx: number, patch: Partial<DraftPricingRule>) {
    setValidationError(null);
    setRules((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  }

  function addRule() {
    setValidationError(null);
    setRules((prev) => [
      {
        id: `custom-${Date.now()}`,
        pattern: "custom-model",
        label: "Custom Model",
        inputPerM: "1",
        cacheReadPerM: "0.25",
        outputPerM: "5",
        isFallback: false,
      },
      ...prev,
    ]);
  }

  function removeRule(idx: number) {
    setValidationError(null);
    setRules((prev) => prev.filter((_, i) => i !== idx));
  }

  function handleSubmit() {
    let fallbackCount = 0;
    const parsed: PricingRule[] = [];

    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      const label = r.label.trim();
      const pattern = r.pattern.trim();
      if (!label) {
        setValidationError(`Rule #${i + 1}: Label cannot be empty.`);
        return;
      }
      if (!pattern) {
        setValidationError(`Rule "${label}": Pattern cannot be empty.`);
        return;
      }
      if (pattern === "*") {
        fallbackCount++;
        if (fallbackCount > 1) {
          setValidationError("Only one fallback (*) rule is allowed.");
          return;
        }
      }

      const inputPerM = parseNonNegativePrice(r.inputPerM);
      const cacheReadPerM = parseNonNegativePrice(r.cacheReadPerM);
      const outputPerM = parseNonNegativePrice(r.outputPerM);
      if (inputPerM === null || cacheReadPerM === null || outputPerM === null) {
        setValidationError(
          `Rule "${label}": Prices must be valid non-negative numbers.`,
        );
        return;
      }

      parsed.push({
        id: r.id,
        pattern,
        label,
        inputPerM,
        cacheReadPerM,
        outputPerM,
      });
    }

    setValidationError(null);
    void onSave(parsed);
  }

  const displayedError = validationError || error;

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
                      disabled={rule.isFallback}
                      onChange={(e) => updateRule(idx, { pattern: e.target.value })}
                    />
                  </td>
                  <td className="num">
                    <span className="price-input-wrap">
                      $
                      <input
                        className="input price-input"
                        type="text"
                        inputMode="decimal"
                        value={rule.inputPerM}
                        onChange={(e) =>
                          updateRule(idx, {
                            inputPerM: e.target.value,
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
                        type="text"
                        inputMode="decimal"
                        value={rule.cacheReadPerM}
                        onChange={(e) =>
                          updateRule(idx, {
                            cacheReadPerM: e.target.value,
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
                        type="text"
                        inputMode="decimal"
                        value={rule.outputPerM}
                        onChange={(e) =>
                          updateRule(idx, {
                            outputPerM: e.target.value,
                          })
                        }
                      />
                    </span>
                  </td>
                  <td>
                    {!rule.isFallback && (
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

        {displayedError && (
          <div className="error-banner" role="alert">
            <AlertIcon size={15} />
            <span>{displayedError}</span>
          </div>
        )}

        <div className="modal-footer">
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn" onClick={addRule} disabled={saving}>
              <PlusIcon />
              Add rule
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setValidationError(null);
                void onReset();
              }}
              disabled={saving}
            >
              <RotateCcwIcon />
              Reset defaults
            </button>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving}
            onClick={handleSubmit}
          >
            {saving ? "Saving..." : "Save changes"}
          </button>
        </div>
      </div>
    </div>
  );
}
