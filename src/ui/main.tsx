import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  ConversationStepsPayload,
  DashboardFilters,
  DashboardPayload,
  PricingConfig,
  PricingRule,
  Surface,
} from "../shared/types.js";
import { ActivityHeatmap } from "./components/ActivityHeatmap.js";
import { ConversationList } from "./components/ConversationList.js";
import { Dropdown } from "./components/Dropdown.js";
import { AlertIcon, ChartIcon, RefreshIcon, SlidersIcon } from "./components/Icons.js";
import { KpiCards } from "./components/KpiCards.js";
import { ModelBreakdown } from "./components/ModelBreakdown.js";
import { PricingModal } from "./components/PricingModal.js";
import { StepTimeline } from "./components/StepTimeline.js";
import { TrendChart } from "./components/TrendChart.js";
import "./styles.css";

type TabKey = "overview" | "conversations" | "steps";

const AUTO_REFRESH_COOLDOWN_MS = 30_000;

const TIME_RANGES: Array<{ days: number; label: string }> = [
  { days: 1, label: "Today" },
  { days: 7, label: "7D" },
  { days: 30, label: "30D" },
  { days: 90, label: "90D" },
  { days: 0, label: "All" },
];

function applyThemeContext(
  theme?: string,
  variables?: Parameters<typeof applyHostStyleVariables>[0],
) {
  if (theme) {
    applyDocumentTheme(theme as "light" | "dark");
    document.documentElement.dataset.theme = theme;
  }
  if (variables) {
    applyHostStyleVariables(variables);
  }
}

function TokenStatsApp() {
  const appRef = useRef<App | null>(null);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<TabKey>("overview");
  const [filters, setFilters] = useState<DashboardFilters>({
    days: 7,
    surface: "all",
    model: "all",
    search: "",
  });
  const [searchDraft, setSearchDraft] = useState("");

  const [payload, setPayload] = useState<DashboardPayload | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<ConversationStepsPayload | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [pricingOpen, setPricingOpen] = useState(false);
  const [pricingRules, setPricingRules] = useState<PricingRule[] | null>(null);
  const [savingPricing, setSavingPricing] = useState(false);
  const [pricingError, setPricingError] = useState<string | null>(null);

  const committedFiltersRef = useRef<DashboardFilters>(filters);
  const hasPayloadRef = useRef(false);
  hasPayloadRef.current = payload !== null;
  const tabRef = useRef<TabKey>(tab);
  tabRef.current = tab;
  const selectedConvIdRef = useRef<string | null>(null);
  selectedConvIdRef.current = selectedDetail?.conversation.conversationId ?? null;
  const pricingOpenRef = useRef(pricingOpen);
  pricingOpenRef.current = pricingOpen;
  const dashboardReqIdRef = useRef(0);
  const dashboardPendingCountRef = useRef(0);
  const stepsReqIdRef = useRef(0);
  const lastFetchAtRef = useRef(0);

  const extractToolError = (content: unknown, fallback: string): string => {
    if (Array.isArray(content)) {
      const texts = content
        .filter(
          (item): item is { type?: string; text?: string } =>
            Boolean(item) && typeof item === "object" && typeof (item as { text?: unknown }).text === "string",
        )
        .map((item) => item.text!.trim())
        .filter(Boolean);
      if (texts.length > 0) return texts.join(" ");
    }
    return fallback;
  };

  const fetchDashboard = useCallback(
    async (
      nextFilters: DashboardFilters,
      options?: { forceRescan?: boolean; silent?: boolean },
    ) => {
      const app = appRef.current;
      if (!app) return;
      const forceRescan = Boolean(options?.forceRescan);
      const silent = Boolean(options?.silent);
      const reqId = ++dashboardReqIdRef.current;
      committedFiltersRef.current = nextFilters;
      dashboardPendingCountRef.current += 1;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await app.callServerTool({
          name: "app_get_dashboard",
          arguments: {
            days: nextFilters.days,
            surface: nextFilters.surface,
            model: nextFilters.model && nextFilters.model !== "all" ? nextFilters.model : undefined,
            search: nextFilters.search || undefined,
            forceRescan,
          },
        });
        if (reqId !== dashboardReqIdRef.current) return;
        if (res.isError) {
          if (!silent) {
            setError(extractToolError(res.content, "Failed to refresh token statistics."));
          }
        } else if (res.structuredContent) {
          setPayload(res.structuredContent as unknown as DashboardPayload);
          lastFetchAtRef.current = Date.now();
          setError(null);
        }
      } catch (err) {
        if (reqId !== dashboardReqIdRef.current) return;
        if (!silent) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        dashboardPendingCountRef.current = Math.max(0, dashboardPendingCountRef.current - 1);
        if (reqId === dashboardReqIdRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  const fetchConversationSteps = useCallback(
    async (conversationId: string, options?: { silent?: boolean }) => {
      const app = appRef.current;
      if (!app) return;
      const silent = Boolean(options?.silent);
      const reqId = ++stepsReqIdRef.current;
      if (!silent) {
        setTab("steps");
        setLoadingDetail(true);
        setError(null);
      }
      try {
        const res = await app.callServerTool({
          name: "app_get_conversation_steps",
          arguments: { conversationId },
        });
        if (reqId !== stepsReqIdRef.current) return;
        if (res.isError) {
          if (!silent) {
            setError(
              extractToolError(res.content, "Failed to load conversation step diagnostics."),
            );
          }
        } else if (res.structuredContent) {
          setSelectedDetail(res.structuredContent as unknown as ConversationStepsPayload);
        }
      } catch (err) {
        if (reqId !== stepsReqIdRef.current) return;
        if (!silent) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (reqId === stepsReqIdRef.current) {
          setLoadingDetail(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const app = new App({ name: "AGY Tokens", version: "1.0.0" }, {});
    appRef.current = app;

    app.ontoolinput = ({ arguments: args }) => {
      setLoading(true);
      if (args && typeof args === "object") {
        const a = args as Record<string, unknown>;
        setFilters((prev) => {
          const next: DashboardFilters = {
            days: typeof a.days === "number" ? a.days : prev.days,
            surface: typeof a.surface === "string" ? (a.surface as "all" | Surface) : prev.surface,
            model: typeof a.model === "string" ? a.model : prev.model,
            search: typeof a.search === "string" ? a.search : prev.search,
          };
          committedFiltersRef.current = next;
          return next;
        });
        if (typeof a.search === "string") {
          setSearchDraft(a.search);
        }
      }
    };

    app.ontoolresult = (result) => {
      dashboardReqIdRef.current += 1;
      setLoading(false);
      if (result.isError) {
        setError("Failed to load token statistics.");
        return;
      }
      if (result.structuredContent) {
        const data = result.structuredContent as unknown as DashboardPayload;
        setPayload(data);
        setError(null);
        lastFetchAtRef.current = Date.now();
        if (data.filters) {
          const nextFilters: DashboardFilters = {
            days: data.filters.days,
            surface: data.filters.surface,
            model: data.filters.model ?? "all",
            search: data.filters.search ?? "",
          };
          committedFiltersRef.current = nextFilters;
          setFilters(nextFilters);
          setSearchDraft(nextFilters.search ?? "");
        }
        if (data.selectedConversationId) {
          void fetchConversationSteps(data.selectedConversationId);
        }
      }
    };

    app.ontoolcancelled = () => {
      setLoading(false);
    };

    app.onhostcontextchanged = (ctx) => {
      applyThemeContext(ctx.theme, ctx.styles?.variables);
    };

    let active = true;
    app
      .connect()
      .then(() => {
        if (!active) return;
        setConnected(true);
        const ctx = app.getHostContext();
        applyThemeContext(ctx?.theme, ctx?.styles?.variables);
      })
      .catch((err) => {
        if (!active) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      active = false;
    };
  }, [fetchConversationSteps]);

  useEffect(() => {
    if (!connected) return;

    const maybeAutoRefresh = () => {
      if (
        !hasPayloadRef.current ||
        pricingOpenRef.current ||
        dashboardPendingCountRef.current > 0 ||
        Date.now() - lastFetchAtRef.current < AUTO_REFRESH_COOLDOWN_MS
      ) {
        return;
      }
      void fetchDashboard(committedFiltersRef.current, { forceRescan: false, silent: true });
      if (tabRef.current === "steps" && selectedConvIdRef.current) {
        void fetchConversationSteps(selectedConvIdRef.current, { silent: true });
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        maybeAutoRefresh();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    let wasZeroSized = false;
    let resizeObserver: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (!rect) return;
        if (rect.width === 0 || rect.height === 0) {
          wasZeroSized = true;
        } else if (wasZeroSized) {
          wasZeroSized = false;
          maybeAutoRefresh();
        }
      });
      resizeObserver.observe(document.documentElement);
    }

    let wasHidden = false;
    let intersectionObserver: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== "undefined") {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          if (!entry.isIntersecting) {
            wasHidden = true;
          } else if (wasHidden) {
            wasHidden = false;
            maybeAutoRefresh();
          }
        },
        { threshold: 0 },
      );
      intersectionObserver.observe(document.documentElement);
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
    };
  }, [connected, fetchDashboard, fetchConversationSteps]);

  function updateFilters(patch: Partial<DashboardFilters>) {
    const next = { ...filters, ...patch };
    setFilters(next);
    void fetchDashboard(next);
  }

  async function openPricingModal() {
    const app = appRef.current;
    if (!app) return;
    setError(null);
    setPricingError(null);
    try {
      const res = await app.callServerTool({
        name: "app_get_pricing",
        arguments: {},
      });
      if (res.isError) {
        setError(extractToolError(res.content, "Failed to load pricing rules."));
        return;
      }
      if (res.structuredContent) {
        const { config } = res.structuredContent as unknown as { config: PricingConfig };
        setPricingRules(config.rules);
        setPricingOpen(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSavePricing(rules: PricingRule[]) {
    const app = appRef.current;
    if (!app) return;
    setSavingPricing(true);
    setPricingError(null);
    try {
      const res = await app.callServerTool({
        name: "app_save_pricing",
        arguments: { rules },
      });
      if (res.isError) {
        setPricingError(extractToolError(res.content, "Failed to save pricing rules."));
        return;
      }
      setPricingOpen(false);
      await fetchDashboard(committedFiltersRef.current);
      if (selectedConvIdRef.current) {
        await fetchConversationSteps(selectedConvIdRef.current, { silent: true });
      }
    } catch (err) {
      setPricingError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPricing(false);
    }
  }

  async function handleResetPricing() {
    const app = appRef.current;
    if (!app) return;
    setSavingPricing(true);
    setPricingError(null);
    try {
      const res = await app.callServerTool({
        name: "app_save_pricing",
        arguments: { reset: true },
      });
      if (res.isError) {
        setPricingError(extractToolError(res.content, "Failed to reset pricing rules."));
        return;
      }
      if (res.structuredContent) {
        const { config } = res.structuredContent as unknown as { config: PricingConfig };
        setPricingRules(config.rules);
        await fetchDashboard(committedFiltersRef.current);
        if (selectedConvIdRef.current) {
          await fetchConversationSteps(selectedConvIdRef.current, { silent: true });
        }
      }
    } catch (err) {
      setPricingError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPricing(false);
    }
  }

  const hasActiveSearch = Boolean(filters.search?.trim());
  const hasAnyNarrowFilter =
    hasActiveSearch ||
    filters.surface !== "all" ||
    (Boolean(filters.model) && filters.model !== "all") ||
    filters.days !== 0;
  const isEmptyDashboard =
    !payload || (payload.summary.stepCount === 0 && (payload.activityDaily?.length ?? 0) === 0);

  return (
    <div className="app-shell">
      <header className="header-bar">
        <div className="brand-group">
          <div className="brand-icon">
            <ChartIcon size={18} />
          </div>
          <div>
            <h1 className="brand-title">Token Usage</h1>
            <div className="brand-meta num">
              {payload
                ? `Updated ${new Date(payload.generatedAt).toLocaleTimeString("en-US", {
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                    hour12: false,
                  })}`
                : connected
                  ? "Waiting for data..."
                  : "Connecting..."}
            </div>
          </div>
        </div>

        <div className="toolbar">
          <div className="segmented" role="group" aria-label="Time range">
            {TIME_RANGES.map((item) => (
              <button
                key={item.days}
                type="button"
                className={`segmented-item ${filters.days === item.days ? "active" : ""}`}
                onClick={() => updateFilters({ days: item.days })}
              >
                {item.label}
              </button>
            ))}
          </div>

          <Dropdown
            value={filters.surface}
            ariaLabel="Client surface"
            width={116}
            options={[
              { value: "all", label: "All surfaces" },
              { value: "app", label: "Desktop" },
              { value: "cli", label: "CLI" },
              { value: "ide", label: "IDE" },
            ]}
            onChange={(val) => updateFilters({ surface: val as "all" | Surface })}
          />

          <Dropdown
            value={filters.model ?? "all"}
            ariaLabel="Model filter"
            width={156}
            align="right"
            options={[
              { value: "all", label: "All models" },
              ...(payload?.availableModels ?? []).map((m) => ({
                value: m,
                label: m,
              })),
            ]}
            onChange={(val) => updateFilters({ model: val })}
          />

          <button
            type="button"
            className="btn btn-icon"
            disabled={loading || !connected}
            onClick={() => void fetchDashboard(filters, { forceRescan: true })}
            aria-label="Refresh statistics"
            title="Refresh"
          >
            <RefreshIcon className={loading ? "spin" : undefined} />
          </button>

          <button
            type="button"
            className="btn"
            disabled={!connected}
            onClick={() => void openPricingModal()}
          >
            <SlidersIcon />
            Pricing
          </button>
        </div>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          <AlertIcon size={15} />
          <span>{error}</span>
        </div>
      )}

      <nav className="tabs" aria-label="Dashboard sections">
        <button
          type="button"
          className={`tab-btn ${tab === "overview" ? "active" : ""}`}
          onClick={() => setTab("overview")}
        >
          Overview
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === "conversations" ? "active" : ""}`}
          onClick={() => setTab("conversations")}
        >
          <span>Conversations</span>
          <span className="tab-count">{payload?.conversationCount ?? 0}</span>
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === "steps" ? "active" : ""}`}
          onClick={() => setTab("steps")}
        >
          Step diagnostics
        </button>
      </nav>

      {!payload && loading ? (
        <div className="panel">
          <div className="loading-state" role="status" aria-live="polite">
            <div className="loading-spinner" aria-hidden="true" />
            <span>
              {connected
                ? "Scanning local Antigravity conversation transcripts..."
                : "Connecting to Antigravity..."}
            </span>
          </div>
        </div>
      ) : isEmptyDashboard && !(payload && tab === "conversations") ? (
        <div className="panel">
          <div className="empty-state">
            <div>No token usage records found for the current filters.</div>
            {payload && payload.scannedRoots.length > 0 && (
              <div className="brand-meta" style={{ marginTop: 6 }}>
                Scanned roots: {payload.scannedRoots.join(", ")}
              </div>
            )}
            {payload && hasAnyNarrowFilter && (
              <div style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (hasActiveSearch) {
                      setSearchDraft("");
                      updateFilters({ search: "" });
                    } else {
                      setSearchDraft("");
                      updateFilters({ days: 0, surface: "all", model: "all", search: "" });
                    }
                  }}
                >
                  {hasActiveSearch ? "Clear search" : "Reset filters"}
                </button>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {tab === "overview" && payload && (
            <>
              <KpiCards
                summary={payload.summary}
                conversationCount={payload.conversationCount}
              />
              <TrendChart daily={payload.daily} />
              <ActivityHeatmap
                activityDaily={payload.activityDaily ?? []}
                generatedAt={payload.generatedAt}
              />
              <ModelBreakdown models={payload.byModel} />
            </>
          )}

          {tab === "conversations" && payload && (
            <ConversationList
              conversations={payload.conversations}
              totalCount={payload.conversationCount}
              search={searchDraft}
              onSearchChange={setSearchDraft}
              onSearchSubmit={(search) => {
                setSearchDraft(search);
                updateFilters({ search });
              }}
              onSelectConversation={(id) => void fetchConversationSteps(id)}
            />
          )}

          {tab === "steps" && (
            <StepTimeline
              detail={selectedDetail}
              loading={loadingDetail}
              onBack={() => setTab("conversations")}
              onSelectConversation={(id) => void fetchConversationSteps(id)}
            />
          )}
        </>
      )}

      {pricingOpen && pricingRules && (
        <PricingModal
          initialRules={pricingRules}
          saving={savingPricing}
          error={pricingError}
          onSave={handleSavePricing}
          onReset={handleResetPricing}
          onClose={() => {
            setPricingError(null);
            setPricingOpen(false);
          }}
        />
      )}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <TokenStatsApp />
    </StrictMode>,
  );
}
