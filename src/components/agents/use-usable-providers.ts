import { ACP_RELEASED, type ProviderId, type RuntimeInfo } from "@/lib/runtime/types";
import { useProviderStatus } from "@/components/settings/use-provider-status";
import { useRuntime } from "@/lib/runtime/store";

export type AgentProviderId = Exclude<ProviderId, "shell">;
export const AGENT_PROVIDERS: AgentProviderId[] = ["claude", "codex", "opencode", "antigravity", ...(ACP_RELEASED ? ["acp" as const] : [])];

export function providerIsAvailable(info: RuntimeInfo, id: AgentProviderId) {
    return info.server.providers.includes(id) && info.providers.some((provider) => provider.id === id && provider.available);
}

export function keyedProviderReadiness(info: RuntimeInfo | null, id: "opencode" | "antigravity", googleConnected: boolean | undefined) {
    if (!info) return { usable: false, label: "Checking runtime…" };
    if (!providerIsAvailable(info, id)) return { usable: false, label: "Unavailable on this runtime" };

    const provider = info.providers.find((entry) => entry.id === id);
    if (id === "antigravity" && (googleConnected ?? provider?.oauthConnected)) {
        return { usable: true, label: "Connected with Google" };
    }
    if (provider?.apiKeyConfigured === true) return { usable: true, label: "Ready with API key" };
    if (id === "opencode" && provider?.apiKeyConfigured !== false) {
        return { usable: true, label: "Model credentials managed by OpenCode" };
    }
    return { usable: false, label: id === "antigravity" ? "Google sign-in or API key required" : "API key required" };
}

/** Providers that creation can offer for the current runtime and credentials. */
export function useUsableProviders() {
    const { info } = useRuntime();
    const { status, unsupported, failed, reload } = useProviderStatus();
    const loading = status === null && !unsupported && !failed;
    const usable: AgentProviderId[] = AGENT_PROVIDERS.filter((id) => {
        if (id === "opencode" || id === "antigravity") return keyedProviderReadiness(info, id, status?.antigravity?.connected).usable;
        if (id === "acp") return Boolean(info && providerIsAvailable(info, "acp"));
        return (!info || providerIsAvailable(info, id)) && (unsupported || status?.[id]?.connected === true);
    });

    return { loading: loading && usable.length === 0, usable, reload, status, unsupported, failed };
}
