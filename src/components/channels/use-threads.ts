import { useCallback, useEffect, useRef, useState } from "react";
import { isChannelsUnavailableError } from "@/lib/channels";
import type { RuntimeClient } from "@/lib/runtime/client";
import { errorMessage } from "@/lib/runtime/store";
import type { ChannelThreadInfo } from "@/lib/runtime/types";

const THREADS_POLL_MS = 3000;

export type ThreadScope = { kind: "channel"; channelId: string } | { kind: "project"; projectId: string | null };

const scopeKey = (scope: ThreadScope | null) =>
  !scope ? "" : scope.kind === "channel" ? `c:${scope.channelId}` : `p:${scope.projectId ?? ""}`;

/** Polls the threads of one channel, or of every channel in a project (the "All threads" board). */
export function useThreads(client: RuntimeClient | null, scope: ThreadScope | null, onUnavailable: () => void) {
  const [threads, setThreads] = useState<ChannelThreadInfo[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = scopeKey(scope);
  const keyRef = useRef(key);
  keyRef.current = key;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const unavailableRef = useRef(onUnavailable);
  unavailableRef.current = onUnavailable;

  const load = useCallback(async (silent: boolean) => {
    const current = scopeRef.current;
    const requestKey = keyRef.current;
    if (!client || !current) return;
    try {
      const list = current.kind === "channel" ? await client.channelThreads(current.channelId) : await client.projectThreads({ projectId: current.projectId });
      if (keyRef.current !== requestKey) return;
      setThreads(list);
      setError(null);
      setLoaded(true);
    } catch (err) {
      if (keyRef.current !== requestKey) return;
      if (isChannelsUnavailableError(err)) unavailableRef.current();
      else if (!silent) setError(errorMessage(err));
      setLoaded(true);
    }
  }, [client]);

  useEffect(() => {
    setThreads([]);
    setLoaded(false);
    setError(null);
    if (!client || !key) return;
    void load(false);
    const timer = window.setInterval(() => void load(true), THREADS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [client, key, load]);

  return { threads, setThreads, loaded, error, reload: () => load(false), refresh: () => load(true) };
}
