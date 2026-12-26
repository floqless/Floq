import { useCallback, useEffect, useRef, useState } from "react";
import { toast, usePluginApi, usePluginEvent, usePluginSettings, type PluginSettingValues } from "@/plugins/kit";
import { fetchStateDeduped, readCachedState, writeCachedState } from "./cache";
import { ACTIVITY_MAX_MS, explainError, formatBytes, needsCheck, type CategoryId, type ProgressEvent, type Report, type StorageSenseState } from "./helpers";

const message = (error: unknown): string => explainError(error instanceof Error ? error.message : "");
const REFRESH_MS = 10 * 60_000;

/**
 * One source of truth for the footer button and the panel: the state of the engine, live progress, and the actions.
 * `open` is whether the panel is on screen; only then may it start a check by itself.
 */
export function useStorageSense(pluginId: string, open: boolean) {
  const api = usePluginApi(pluginId);
  const settings = usePluginSettings(pluginId);
  const [state, setState] = useState<StorageSenseState | null>(() => readCachedState(pluginId));
  const [failed, setFailed] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [values, setValues] = useState<PluginSettingValues | null>(null);
  const lastEvent = useRef(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(async () => {
    try {
      const next = await fetchStateDeduped(pluginId, () => api<StorageSenseState>("/state"));
      writeCachedState(pluginId, next);
      if (!mounted.current) return;
      setState(next);
      setFailed(null);
      if (!next.activity) setProgress(null);
    } catch (error) {
      if (mounted.current) setFailed(message(error));
    }
  }, [api, pluginId]);

  // The button shows free space, so it follows the disk also while the panel is closed.
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  usePluginEvent<ProgressEvent>(pluginId, "report", (event) => {
    lastEvent.current = Date.now();
    if (event?.running) { setProgress(event); return; }
    void load();
  });

  const active = state?.activity && Date.now() - state.activity.startedAt < ACTIVITY_MAX_MS ? state.activity.kind : null;
  const running: "clean" | "check" | null = cleaning || progress?.phase === "clean" || active === "clean" ? "clean" : progress?.running || active ? "check" : null;

  // Progress arrives as events; if they stop coming, ask.
  useEffect(() => {
    if (!running) { setStopping(false); return; }
    const timer = setInterval(() => { if (Date.now() - lastEvent.current > 7_000) void load(); }, 8_000);
    return () => clearInterval(timer);
  }, [running, load]);

  const check = useCallback(async () => {
    setProgress({ running: true, phase: "analyze" });
    lastEvent.current = Date.now();
    try {
      await api("/scan", { method: "POST" });
      await load();
    } catch (error) {
      if (mounted.current) setProgress(null);
      toast.error(message(error));
    }
  }, [api, load]);

  // Opening the panel shows the last check at once and renews it when it is missing or old.
  const autoChecked = useRef(false);
  useEffect(() => {
    if (!open) { autoChecked.current = false; return; }
    if (!state || autoChecked.current) return;
    autoChecked.current = true;
    if (needsCheck(state)) void check();
  }, [open, state, check]);

  const clean = useCallback(async (categories: CategoryId[]) => {
    setCleaning(true);
    setProgress({ running: true, phase: "clean" });
    lastEvent.current = Date.now();
    try {
      const report = await api<Report>("/run", { method: "POST", body: { dryRun: false, categories } });
      const freed = report.freedBytes > 0 ? `Freed ${formatBytes(report.freedBytes)}` : report.counts.removed > 0 ? `Removed ${report.counts.removed} items` : "Nothing needed removing";
      if (report.counts.failed > 0) toast.warning(`${freed}. ${report.counts.failed} could not be removed.`);
      else if (report.cancelled) toast.info(`Stopped. ${freed}.`);
      else if (report.partial) toast.info(`${freed}. There was more than fits in one go: clean up again to continue.`);
      else toast.success(freed);
    } catch (error) {
      toast.error(message(error));
    } finally {
      if (mounted.current) { setCleaning(false); setProgress(null); }
      await load();
    }
  }, [api, load]);

  const stop = useCallback(async () => {
    setStopping(true);
    try { await api("/cancel", { method: "POST" }); }
    catch { if (mounted.current) setStopping(false); await load(); }
  }, [api, load]);

  // Settings save at once. Changes are merged into the latest values and sent one after the other, so quick clicks do not undo each other.
  const latest = useRef<PluginSettingValues | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (!open || latest.current) return;
    settings.get().then((v) => { latest.current ??= v; if (mounted.current) setValues(latest.current); }).catch(() => undefined);
  }, [open, settings]);
  const save = useCallback((patch: PluginSettingValues) => {
    setValues((v) => ({ ...v, ...patch }));
    queue.current = queue.current.then(async () => {
      try {
        latest.current = { ...(latest.current ?? await settings.get()), ...patch };
        latest.current = await settings.save(latest.current);
      } catch (error) {
        latest.current = await settings.get().catch(() => null);
        toast.error(`Not saved. ${message(error)}`);
      }
      if (mounted.current) setValues(latest.current);
      await load();
    });
  }, [settings, load]);

  return { state, failed, running, progress, stopping, values, load, check, clean, stop, save };
}
