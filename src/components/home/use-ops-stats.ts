import { useCallback, useEffect, useState } from "react";
import { RuntimeError, type RuntimeClient } from "@/lib/runtime/client";
import type { OpsStats } from "@/lib/runtime/types";
import type { OpsRange } from "./ops-model";

export interface OpsStatsState { data: OpsStats | null; loading: boolean; error: unknown; outdated: boolean; retry: () => void }

export function useOpsStats(client: RuntimeClient | null, range: OpsRange, projectId: string | null, everyMs = 60_000): OpsStatsState {
  const [data, setData] = useState<OpsStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [outdated, setOutdated] = useState(false);
  const [version, setVersion] = useState(0);
  const retry = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!client) { setData(null); setError(null); setOutdated(false); return; }
    let live = true;
    let timer: number | undefined;
    let inFlight = false;
    let readAt = 0;
    const closed = new AbortController();
    const fetch = async () => {
      // Coming back to the window does not ask again while the last answer is recent enough.
      if (!live || document.visibilityState === "hidden" || inFlight || Date.now() - readAt < everyMs / 2) return;
      inFlight = true;
      setLoading(true);
      try {
        const result: OpsStats = await client.opsStats(range, projectId ?? undefined, closed.signal);
        if (!live) return;
        readAt = Date.now(); setData(result); setError(null); setOutdated(false);
      } catch (cause) {
        if (!live) return;
        setError(cause);
        setOutdated(cause instanceof RuntimeError && cause.status === 404);
      } finally {
        inFlight = false;
        if (live) setLoading(false);
      }
    };
    const schedule = () => {
      if (!live || document.visibilityState === "hidden") return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(async () => { await fetch(); schedule(); }, everyMs);
    };
    const visibility = () => {
      if (document.visibilityState === "visible") { void fetch(); schedule(); }
      else if (timer !== undefined) { window.clearTimeout(timer); timer = undefined; }
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("focus", visibility);
    visibility();
    return () => { live = false; closed.abort(); if (timer !== undefined) window.clearTimeout(timer); document.removeEventListener("visibilitychange", visibility); window.removeEventListener("focus", visibility); };
  }, [client, range, projectId, version, everyMs]);
  return { data, loading, error, outdated, retry };
}
