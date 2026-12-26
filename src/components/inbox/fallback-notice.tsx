import { IconPlayerPause, IconSwitchHorizontal } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { originName, resetText, useFallbackAction } from "@/components/canvas/use-fallback-action";
import type { SessionFallback } from "@/lib/runtime/types";

/** Above the message field: the agent waits for a usage limit, or works somewhere else because of one. */
export function FallbackNotice({ sessionId, fallback }: { sessionId: string; fallback: SessionFallback }) {
    const { busy, act } = useFallbackAction(sessionId, fallback);
    const reset = resetText(fallback.resetsAt);
    const origin = originName(fallback);
    const paused = fallback.kind === "paused";
    const where = fallback.kind === "account" ? `your ${fallback.label} account` : fallback.label;
    const back = fallback.kind === "account" ? "the main one" : fallback.kind === "model" ? fallback.originLabel : origin;
    const Icon = paused ? IconPlayerPause : IconSwitchHorizontal;
    return (
        <div role="status" data-testid="fallback-notice" data-kind={fallback.kind} className="my-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-border bg-card py-2 pr-2 pl-3.5 text-[13px]">
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <p className="min-w-40 flex-1">
                {paused ? <>Waiting for the {origin} usage limit{reset ? <> until <span className="font-medium">{reset}</span></> : ""}</> : <>Working on <span className="font-medium">{where}</span></>}
                <span className="text-muted-foreground">{paused ? ". The task continues by itself." : fallback.keep ? ". It stays there." : `. Back to ${back} ${reset ? `${/^\d/.test(reset) ? "at" : "on"} ${reset}` : "when the limit resets"}.`}</span>
            </p>
            <div className="flex gap-1">
                {!paused && !fallback.keep && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void act("keep")}>Stay</Button>}
                <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void act("return")}>{paused ? "Resume now" : "Go back now"}</Button>
            </div>
        </div>
    );
}
