import { useCallback, useEffect, useState } from "react";
import { useRuntime } from "@/lib/runtime/store";
import type { AcpAgentInfo } from "@/lib/runtime/types";

export const ACP_AGENTS_CHANGED_EVENT = "floq:acp-agents-changed";

export function notifyAcpAgentsChanged(): void {
    if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(ACP_AGENTS_CHANGED_EVENT));
    }
}

export function useAcpAgents(enabled = true) {
    const { client, info } = useRuntime();
    const [agents, setAgents] = useState<AcpAgentInfo[]>([]);
    const [loading, setLoading] = useState(false);
    const [revision, setRevision] = useState(0);

    const reload = useCallback(() => {
        setRevision((value) => value + 1);
    }, []);

    useEffect(() => {
        const onChanged = () => reload();
        window.addEventListener(ACP_AGENTS_CHANGED_EVENT, onChanged);
        return () => window.removeEventListener(ACP_AGENTS_CHANGED_EVENT, onChanged);
    }, [reload]);

    useEffect(() => {
        if (!enabled || !client) {
            setAgents([]);
            setLoading(false);
            return;
        }
        let cancelled = false;
        setLoading(true);
        void client.acpAgents()
            .then((list) => {
                if (!cancelled) setAgents(list);
            })
            .catch(() => {
                if (!cancelled) setAgents([]);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [client, enabled, info, revision]);

    return { agents, loading, reload };
}
