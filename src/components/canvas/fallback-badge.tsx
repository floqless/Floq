import { IconArrowBackUp, IconPlayerPause } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { SessionFallback } from "@/lib/runtime/types";
import { originName, resetText, useFallbackAction } from "./use-fallback-action";

export function fallbackBadgeText(fallback: SessionFallback): string {
    const reset = resetText(fallback.resetsAt);
    return fallback.kind === "paused" ? `Waiting for limit${reset ? ` until ${reset}` : ""}` : `Fallback: ${fallback.label}`;
}

/** Card badge of an agent that waits for a usage limit. An agent that was moved works again, so its card says nothing; its chat does. */
export function FallbackBadge({ sessionId, fallback }: { sessionId: string; fallback: SessionFallback }) {
    const { busy, act } = useFallbackAction(sessionId, fallback);
    const reset = resetText(fallback.resetsAt);
    if (fallback.kind !== "paused") return null;
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button type="button" className="nodrag nopan inline-flex shrink-0 items-center rounded-md leading-none outline-none focus-visible:ring-2 focus-visible:ring-ring/70" aria-label={fallbackBadgeText(fallback)}>
                    <Badge variant="outline" data-testid="fallback-badge" data-kind={fallback.kind} className="h-4 gap-0.5 px-1.5 text-[10px] font-normal text-muted-foreground">
                        <IconPlayerPause size={10} aria-hidden="true" />{fallbackBadgeText(fallback)}
                    </Badge>
                </button>
            </PopoverTrigger>
            <PopoverContent className="w-72 text-xs" align="start">
                <p className="font-medium">Waiting for the usage limit</p>
                <p className="mt-1 leading-relaxed text-muted-foreground">
                    {originName(fallback)} has no usage left{fallback.account ? ` on ${fallback.account}` : ""}{reset ? ` (resets ${reset})` : ""}. Floq continues the task then.
                </p>
                <Button type="button" size="sm" variant="secondary" className="mt-3" disabled={busy} onClick={() => void act("return")}><IconArrowBackUp aria-hidden="true" />Resume now</Button>
            </PopoverContent>
        </Popover>
    );
}
