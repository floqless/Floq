import type { CSSProperties } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "cn";
import { PROVIDER_THEMES, providerClass, providerThemeProps } from "@/lib/provider-theme";
import type { ProviderId, SessionState } from "@/lib/runtime/types";

export const PROVIDER_LABEL: Record<ProviderId, string> = {
    claude: "Claude Code",
    codex: "Codex",
    opencode: "OpenCode",
    antigravity: "Antigravity",
    acp: "ACP agents",
    shell: "Terminal",
};

export function ProviderIcon({ provider, className, style }: { provider: ProviderId; className?: string; style?: CSSProperties }) {
    const Icon = (PROVIDER_THEMES[provider] ?? PROVIDER_THEMES.codex).icon;
    return <Icon {...providerThemeProps(provider)} style={style} className={cn("size-4 shrink-0", providerClass.text, className)} aria-label={PROVIDER_LABEL[provider]} />;
}

export function isLive(state: SessionState): boolean {
    return state === "running" || state === "starting";
}

export function StateBadge({ state, className }: { state: SessionState; className?: string }) {
    const variant = state === "failed" ? "destructive" : state === "running" ? "default" : "secondary";
    return (
        <Badge variant={variant} className={cn("h-4 px-1.5 text-[10px]", className)}>
            {state}
        </Badge>
    );
}
