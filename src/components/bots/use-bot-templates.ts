import { useCallback, useEffect, useState } from "react";
import type { RuntimeClient } from "@/lib/runtime/client";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import type { BotTemplate } from "@/lib/runtime/types";

/** They only change with the runtime's version: asked once per connection. */
const known = new WeakMap<RuntimeClient, BotTemplate[]>();

export function useBotTemplates(wanted = true): { templates: BotTemplate[] | null; error: string | null; retry: () => void } {
    const { client } = useRuntime();
    const [templates, setTemplates] = useState<BotTemplate[] | null>(() => (client && known.get(client)) ?? null);
    const [error, setError] = useState<string | null>(null);
    const [turn, setTurn] = useState(0);
    useEffect(() => {
        if (!client || !wanted || templates) return;
        let stopped = false;
        setError(null);
        client.botTemplates()
            .then((list) => { known.set(client, list); if (!stopped) setTemplates(list); })
            .catch((reason) => { if (!stopped) setError(errorMessage(reason)); });
        return () => { stopped = true; };
    }, [client, wanted, templates, turn]);
    return { templates, error, retry: useCallback(() => setTurn((n) => n + 1), []) };
}
