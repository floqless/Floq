import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PluginState,
  toast,
  usePluginApi,
  usePluginEvent,
  usePluginSettings,
  usePlugins,
} from "@/plugins/kit";
import type { PluginSettingValues } from "@/plugins/kit";
import { defineUiPlugin } from "@/plugins/sdk";
import {
  fetchStateDeduped,
  readCachedSettings,
  readCachedState,
  writeCachedSettings,
  writeCachedState,
} from "./cache";
import {
  ACTIVITY_MAX_MS,
  CATEGORY_BY_KEY,
  createThrottle,
  analysisNeedsRefresh,
  explainError,
  formatBytes,
  type CategoryId,
  type Report,
  type ReportEventPayload,
  type StorageSenseState,
} from "./helpers";
import { StorageSenseSkeleton, StorageSenseView, size } from "./view";

export { size };
export type { StorageSenseState };

/** Storage Sense panel (footer popover and its expanded dialog). */
export function StorageSensePanel({
  pluginId,
  onState,
  expanded,
  compact,
  inDialog,
  autoAnalyze,
  onOpenFull,
}: {
  pluginId: string;
  onState?: (state: StorageSenseState) => void;
  expanded?: boolean;
  compact?: boolean;
  inDialog?: boolean;
  autoAnalyze?: boolean;
  onOpenFull?: () => void;
}) {
  const api = usePluginApi(pluginId);
  const pluginSettings = usePluginSettings(pluginId);
  const { openSettings } = usePlugins();

  const [state, setState] = useState<StorageSenseState | null>(() => readCachedState(pluginId));
  const [savedSettings, setSavedSettings] = useState<PluginSettingValues | null>(() =>
    readCachedSettings(pluginId),
  );
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<"preview" | "clean" | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelSupported, setCancelSupported] = useState(true);
  const [liveEvent, setLiveEvent] = useState<ReportEventPayload | null>(null);
  const autoAnalyzeChecked = useRef(false);

  const onStateRef = useRef(onState);
  onStateRef.current = onState;
  const lastEventAtRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyState = useCallback(
    (next: StorageSenseState) => {
      writeCachedState(pluginId, next);
      if (!mountedRef.current) return;
      setState(next);
      onStateRef.current?.(next);
    },
    [pluginId],
  );

  // If mounted with a cached snapshot, notify the footer button once immediately.
  useEffect(() => {
    if (state) onStateRef.current?.(state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = useCallback(async () => {
    try {
      setFailed(null);
      const next = await fetchStateDeduped(pluginId, () => api<StorageSenseState>("/state"));
      applyState(next);
    } catch (error) {
      if (!mountedRef.current) return;
      const msg = error instanceof Error ? error.message : "Could not load storage data";
      setFailed(msg);
    }
  }, [api, pluginId, applyState]);

  const loadSettings = useCallback(async () => {
    try {
      const current = await pluginSettings.get();
      writeCachedSettings(pluginId, current);
      if (mountedRef.current) setSavedSettings(current);
    } catch {
      // Non-fatal: state.config still drives read-only display if settings endpoint is unavailable.
    }
  }, [pluginId, pluginSettings]);

  useEffect(() => {
    void load();
    void loadSettings();
  }, [load, loadSettings]);

  const throttledLiveUpdate = useMemo(
    () =>
      createThrottle((payload: ReportEventPayload) => {
        if (!mountedRef.current) return;
        setLiveEvent(payload);
      }, 250),
    [],
  );

  useEffect(() => () => throttledLiveUpdate.cancel(), [throttledLiveUpdate]);

  usePluginEvent<ReportEventPayload>(pluginId, "report", (payload) => {
    lastEventAtRef.current = Date.now();
    if (payload && payload.running === true) {
      throttledLiveUpdate(payload);
      return;
    }
    // Job finished (or legacy completion event): cancel any queued progress frame and fetch final state once.
    throttledLiveUpdate.cancel();
    setLiveEvent(null);
    setCancelling(false);
    void load();
  });

  // Safety-net poll while a job is running ONLY if no socket event arrived recently (never storms /state).
  const isRunning =
    busy !== null ||
    liveEvent?.running === true ||
    (state?.activity != null && Date.now() - state.activity.startedAt < ACTIVITY_MAX_MS);

  useEffect(() => {
    if (!isRunning) return;
    const t = setInterval(() => {
      if (Date.now() - lastEventAtRef.current >= 7_000) {
        void load();
      }
    }, 8_000);
    return () => clearInterval(t);
  }, [isRunning, load]);

  const scan = useCallback(async () => {
    const startedAt = Date.now();
    setBusy("preview");
    setCancelling(false);
    setLiveEvent({
      running: true,
      phase: "analyze",
      categoriesDone: 0,
      categoriesTotal: 0,
      items: 0,
      bytes: 0,
      startedAt,
      at: startedAt,
    });
    try {
      try {
        await api("/scan", { method: "POST" });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (/404|not found/i.test(msg)) {
          await api("/run", { method: "POST", body: { dryRun: true } });
        } else {
          throw err;
        }
      }
      const next = await fetchStateDeduped(pluginId, () => api<StorageSenseState>("/state"));
      applyState(next);
      // If the scan already finished before /state returned and no live socket frame kept it active, clear the placeholder.
      if (!next.activity && lastEventAtRef.current < startedAt && mountedRef.current) {
        setLiveEvent(null);
      }
    } catch (error) {
      if (mountedRef.current) setLiveEvent(null);
      const msg = error instanceof Error ? error.message : "Could not analyze disk";
      toast.error(explainError(msg).summary);
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  }, [api, pluginId, applyState]);

  // Visible panels refresh an old report on open. The footer's hidden state reader omits this
  // prop, so mounting it to populate the button can never start a disk scan.
  useEffect(() => {
    if (!autoAnalyze || !state || autoAnalyzeChecked.current) return;
    autoAnalyzeChecked.current = true;
    if (analysisNeedsRefresh(state.analysis)) void scan();
  }, [autoAnalyze, state, scan]);

  const clean = useCallback(
    async (categories: string[]) => {
      setBusy("clean");
      setCancelling(false);
      setLiveEvent({
        running: true,
        phase: "clean",
        categoriesDone: 0,
        categoriesTotal: categories.length,
        items: 0,
        bytes: 0,
        freedBytes: 0,
        startedAt: Date.now(),
        at: Date.now(),
      });
      try {
        const report = await api<Report>("/run", {
          method: "POST",
          body: { dryRun: false, categories },
        });
        if (report.cancelled) {
          toast.info(
            report.freedBytes
              ? `Cleanup cancelled — freed ${formatBytes(report.freedBytes)} before stopping`
              : "Cleanup cancelled",
          );
        } else if (report.counts.removed > 0) {
          toast.success(
            `Removed ${report.counts.removed} item${report.counts.removed === 1 ? "" : "s"}${
              report.freedBytes ? `, freed ${formatBytes(report.freedBytes)}` : ""
            }`,
          );
        } else {
          toast.success("Nothing needed removing");
        }
        await load();
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Could not clean";
        toast.error(explainError(msg).summary);
        await load();
      } finally {
        if (mountedRef.current) {
          setBusy(null);
          setLiveEvent(null);
          setCancelling(false);
        }
      }
    },
    [api, load],
  );

  const cancel = useCallback(async () => {
    if (cancelling) return;
    setCancelling(true);
    try {
      await api("/cancel", { method: "POST" });
      toast.info("Stopping after the current item…");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "";
      if (/404|not found/i.test(msg)) {
        setCancelSupported(false);
        setCancelling(false);
        toast.info("Cancel is not supported by this runtime version");
        return;
      }
      if (/409|nothing/i.test(msg)) {
        setCancelling(false);
        setLiveEvent(null);
        await load();
        return;
      }
      setCancelling(false);
      toast.error(explainError(msg).summary);
    }
  }, [api, cancelling, load]);

  const saveSettings = useCallback(
    async (next: PluginSettingValues) => {
      const saved = await pluginSettings.save(next);
      writeCachedSettings(pluginId, saved);
      if (mountedRef.current) setSavedSettings(saved);
      if (state) {
        const mode =
          saved.mode === "clean" || saved.mode === "report" || saved.mode === "off"
            ? saved.mode
            : state.mode;
        const nextConfig = state.config ? { ...state.config } : undefined;
        if (nextConfig) {
          for (const [k, v] of Object.entries(saved)) {
            if (typeof v === "number" && k in nextConfig) {
              (nextConfig as Record<string, number>)[k] = v;
            }
          }
        }
        applyState({ ...state, mode, config: nextConfig });
      }
      toast.success("Storage Sense settings saved");
      void load();
    },
    [pluginId, pluginSettings, state, applyState, load],
  );

  const toggleCategory = useCallback(
    async (category: CategoryId, enabled: boolean) => {
      if (!state) return;
      const meta = CATEGORY_BY_KEY[category];
      if (!meta) return;

      const prevState = state;
      const prevSaved = savedSettings;
      const nextValue = enabled ? meta.defaultValue : 0;

      // Optimistic update for responsive toggle
      const optimisticConfig = state.config
        ? { ...state.config, [meta.settingKey]: nextValue }
        : undefined;
      applyState({ ...state, config: optimisticConfig });

      try {
        const baseSettings = savedSettings ?? (await pluginSettings.get().catch(() => ({})));
        const merged: PluginSettingValues = {
          ...baseSettings,
          [meta.settingKey]: nextValue,
        };
        const saved = await pluginSettings.save(merged);
        writeCachedSettings(pluginId, saved);
        if (mountedRef.current) setSavedSettings(saved);
        toast.success(
          enabled ? `${meta.label} auto-clean enabled` : `${meta.label} auto-clean turned off`,
        );
      } catch (error) {
        // Rollback on failure
        applyState(prevState);
        if (mountedRef.current) setSavedSettings(prevSaved);
        const msg = error instanceof Error ? error.message : "Could not update category setting";
        toast.error(msg);
      }
    },
    [state, savedSettings, pluginSettings, pluginId, applyState],
  );

  if (failed && !state) {
    return (
      <PluginState
        state="error"
        title="Could not load Storage Sense"
        description={explainError(failed).summary}
        onRetry={() => void load()}
      />
    );
  }

  if (!state) {
    return <StorageSenseSkeleton />;
  }

  return (
    <StorageSenseView
      state={state}
      busy={busy}
      expanded={expanded}
      compact={compact}
      inDialog={inDialog}
      onOpenFull={onOpenFull}
      liveEvent={liveEvent}
      cancelling={cancelling}
      savedSettings={savedSettings}
      onScan={() => void scan()}
      onClean={(c) => void clean(c)}
      onCancel={cancelSupported ? () => void cancel() : undefined}
      onToggleCategory={(cat, on) => toggleCategory(cat, on)}
      onSaveSettings={saveSettings}
      onOpenPluginSettings={openSettings}
    />
  );
}

// No views: Storage Sense lives in the footer (src/components/window/storage-sense-footer.tsx).
export default defineUiPlugin({});
