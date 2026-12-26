import type { Bot, CreateAgUiTokenInput, ProviderId, SessionSummary } from "./runtime/types.ts";

export const MAX_AG_UI_TOKEN_NAME_LEN = 100;

/** Builds `<runtime base URL>/v1/ag-ui/agents/<agent UUID>` without duplicate slashes. */
export function agUiAgentEndpointUrl(baseUrl: string, agentId: string): string {
    const trimmed = baseUrl.trim().replace(/\/+$/, "");
    const normalized = trimmed && !/^https?:\/\//i.test(trimmed) ? "https://" + trimmed : trimmed;
    return `${normalized}/v1/ag-ui/agents/${encodeURIComponent(agentId)}`;
}

/** Builds the OpenBot custom ACP agent command for `floq-acp.mjs`. */
export function openBotAcpCommand(baseUrl: string, agentId: string, scriptPath = "/path/floq-acp.mjs"): string {
    const trimmed = baseUrl.trim().replace(/\/+$/, "");
    const normalized = trimmed && !/^https?:\/\//i.test(trimmed) ? "https://" + trimmed : trimmed;
    return `node ${scriptPath} --url ${normalized || "<runtime-url>"} --agent ${agentId}`;
}

/** Human-readable token scope summary for the token list. */
export function formatTokenScope(agentIds: readonly string[] | null): string {
    if (agentIds === null) return "All agents";
    return agentIds.length === 1 ? "1 agent" : `${agentIds.length} agents`;
}

/** Formats an ISO timestamp for display, returning `fallback` when missing or invalid. */
export function formatTokenTimestamp(iso: string | null | undefined, fallback = "Never"): string {
    if (!iso) return fallback;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return fallback;
    return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** Validates and normalizes the "New token" form before calling POST /v1/ag-ui/tokens. */
export function buildAgUiTokenPayload(
    name: string,
    scope: "all" | "selected",
    selectedAgentIds: readonly string[],
): { input?: CreateAgUiTokenInput; error?: string } {
    const trimmed = name.trim();
    if (!trimmed) return { error: "Enter a token name." };
    if (/[\r\n\0]/.test(trimmed)) return { error: "Token name cannot contain line breaks." };
    if (trimmed.length > MAX_AG_UI_TOKEN_NAME_LEN) {
        return { error: `Token name must be ${MAX_AG_UI_TOKEN_NAME_LEN} characters or fewer.` };
    }
    if (scope === "all") {
        return { input: { name: trimmed, agentIds: null } };
    }
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const id of selectedAgentIds) {
        const clean = id.trim();
        if (clean && !seen.has(clean)) {
            seen.add(clean);
            unique.push(clean);
        }
    }
    if (unique.length === 0) {
        return { error: "Select at least one agent, or choose All agents." };
    }
    return { input: { name: trimmed, agentIds: unique } };
}

/** The runtime takes a bot's id as an address and answers with its latest chat. */
export const AG_UI_BOTS_CAPABILITY = "ag-ui-bots";
export interface AgUiTarget { id: string; name: string; provider: ProviderId; projectId: string | null; /** Seed of the face; a session shows its own avatar. */ avatarSeed: string | null; session: SessionSummary | null }

/**
 * Who an outside app can talk to: every bot once, then the agents that belong to no bot. Never the single chats of a bot.
 * A runtime without bot addresses gets the bot's latest chat instead, and a bot without a chat is left out there.
 */
export function agUiTargets(bots: readonly Bot[], sessions: readonly SessionSummary[], botAddresses: boolean): AgUiTarget[] {
    const agents = sessions.filter((session) => session.provider !== "shell" && !session.archived);
    const active = (s: SessionSummary) => Math.max(...[s.createdAt, s.startedAt, s.endedAt].map((at) => (at ? Date.parse(at) || 0 : 0)));
    const fromBots = bots.flatMap((bot): AgUiTarget[] => {
        const latest = agents.filter((s) => s.botId === bot.id).sort((a, b) => active(b) - active(a))[0] ?? null;
        if (!botAddresses && !latest) return [];
        return [{ id: botAddresses ? bot.id : latest!.id, name: bot.name, provider: bot.provider, projectId: latest?.projectId ?? bot.projectId ?? null, avatarSeed: bot.avatarSeed, session: latest }];
    });
    const known = new Set(bots.map((bot) => bot.id));
    return [...fromBots, ...agents.filter((s) => !s.botId || !known.has(s.botId)).map((s): AgUiTarget => ({ id: s.id, name: s.title, provider: s.provider, projectId: s.projectId ?? null, avatarSeed: null, session: s }))];
}

/** Older runtimes without AG-UI routes respond with HTTP 404. */
export function isAgUiUnavailableError(error: unknown): boolean {
    return typeof error === "object" && error !== null && "status" in error && (error as { status: unknown }).status === 404;
}
