import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { inboxMemory, type AgentTranscript } from "@/lib/inbox-store";
import { keepEarlier } from "./transcript-model";
import { RuntimeError } from "@/lib/runtime/client";
import { RuntimeContext } from "@/lib/runtime/store";

const NOTHING: AgentTranscript = { entries: [], status: null, stamp: null, cut: false, depth: 1 };
export const MAX_DEPTH = 8;

/**
 * The conversation as the agent's own CLI recorded it. Only what changed is sent again. When there is no record (an older
 * runtime, a sleeping agent, another provider) the last known one stays, and the chat shows Floq's own messages.
 */
export function useTranscript(sessionId: string) {
  const client = useContext(RuntimeContext)?.client ?? null;
  const [transcript, setTranscript] = useState<AgentTranscript>(() => inboxMemory.transcripts.get(sessionId) ?? NOTHING);
  const current = useRef(transcript);
  const unsupported = useRef(false);
  const latest = useRef(0);
  const busy = useRef(false);

  /** Without a depth, a request that still runs is enough. */
  const load = useCallback(async (deeper?: number) => {
    if (!client || typeof client.agentTranscript !== "function" || unsupported.current || (busy.current && deeper === undefined)) return;
    const depth = deeper ?? current.current.depth;
    const turn = ++latest.current;
    busy.current = true;
    try {
      const known = current.current;
      const answer = await client.agentTranscript(sessionId, { depth, since: depth === known.depth ? known.stamp : null });
      if (turn !== latest.current) return;
      const next: AgentTranscript = answer.state === "ok" ? { entries: answer.cut ? keepEarlier(known.entries, answer.entries) : answer.entries, status: answer.status, stamp: answer.stamp, cut: answer.cut, depth } : { ...known, status: answer.status };
      if (answer.state !== "ok" && next.status === known.status) return;
      current.current = next;
      inboxMemory.transcripts.set(sessionId, next);
      setTranscript(next);
    } catch (error) {
      // An older runtime does not know this address. Anything else is tried again by the timer.
      if (error instanceof RuntimeError && error.status === 404) unsupported.current = true;
    } finally { if (turn === latest.current) busy.current = false; }
  }, [client, sessionId]);

  useEffect(() => { void load(); return () => { latest.current++; busy.current = false; }; }, [load]);
  return { transcript, load };
}
