import type { CodexStep, FallbackStep, UsageFallback } from "@/lib/runtime/types";

const DEFAULT_STEPS: FallbackStep[] = [
    { kind: "model", enabled: true, ladder: ["fable", "opus", "sonnet", "haiku"] },
    { kind: "account", enabled: true, slots: [] },
    { kind: "codex", enabled: false, model: "auto" },
    { kind: "opencode", enabled: false, model: "auto" },
    { kind: "antigravity", enabled: false, model: "auto" },
];

const DEFAULT_CODEX_STEPS: CodexStep[] = [
    { kind: "account", enabled: true, slots: [] },
    { kind: "model", enabled: false, ladder: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"] },
    { kind: "claude", enabled: false, model: "auto" },
    { kind: "opencode", enabled: false, model: "auto" },
    { kind: "antigravity", enabled: false, model: "auto" },
];

const DEFAULT_USAGE_FALLBACK: UsageFallback = { enabled: true, steps: DEFAULT_STEPS, swapBack: true };

/** Keeps the stored order and appends the kinds it does not list yet. */
function withMissing<T extends { kind: string }>(steps: T[], defaults: T[]): T[] {
    return [...steps, ...defaults.filter((d) => !steps.some((s) => s.kind === d.kind))];
}

export interface FallbackChains {
    value: UsageFallback;
    claude: FallbackStep[];
    codex: CodexStep[];
    /** A runtime from before the cross-provider chains rejects the new kinds: show and send only what it knows. */
    legacy: boolean;
}

export function fallbackChains(stored: UsageFallback | undefined): FallbackChains {
    const value = stored ?? DEFAULT_USAGE_FALLBACK;
    const legacy = stored !== undefined && !stored.codexChain && !stored.steps.some((s) => s.kind === "opencode");
    const account: CodexStep = { kind: "account", enabled: value.codexAccounts?.enabled ?? true, slots: value.codexAccounts?.slots ?? [] };
    const codex = value.codexChain ? withMissing(value.codexChain.steps, DEFAULT_CODEX_STEPS)
        : [account, ...DEFAULT_CODEX_STEPS.slice(1)];
    return {
        value,
        claude: legacy ? value.steps : withMissing(value.steps, DEFAULT_STEPS),
        codex: legacy ? [account] : codex,
        legacy,
    };
}

/** The value to save: `codexAccounts` always mirrors the Codex account step. */
export function fallbackValue({ value, claude, codex, legacy }: FallbackChains): UsageFallback {
    const account = codex.find((s) => s.kind === "account");
    return {
        ...value,
        steps: claude,
        ...(account?.kind === "account" ? { codexAccounts: { enabled: account.enabled, slots: account.slots } } : {}),
        ...(legacy ? {} : { codexChain: { steps: codex } }),
    };
}
