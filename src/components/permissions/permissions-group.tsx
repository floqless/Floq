import type { ReactNode } from "react";
import { cn } from "cn";
import { Switch } from "@/components/ui/switch";

/** One part of the Permissions page: heading (focus target of the page index), one line of help, an optional action, and a panel of rows. */
export function PermissionsGroup({ id, title, description, action, tone, children }: { id: string; title: string; description?: string; action?: ReactNode; /** "attention": something in here waits for the user. */ tone?: "attention"; children: ReactNode }) {
    return (
        <section aria-labelledby={id} className="flex flex-col gap-3">
            <div className="flex min-h-8 flex-wrap items-center justify-between gap-3 px-1">
                <div className="min-w-0 flex-1 space-y-1">
                    <h2 id={id} data-setting-id={id} tabIndex={-1} className="scroll-mt-6 rounded-sm text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">{title}</h2>
                    {description && <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">{description}</p>}
                </div>
                {action}
            </div>
            <div data-tone={tone} className="settings-group material-content divide-y divide-(--panel-line)">{children}</div>
        </section>
    );
}

/** A switch with its state in words, so on and off never depend on colour. The words are decorative for screen readers: the switch says it. */
export function StateSwitch({ id, checked, on, off, onChange }: { id: string; checked: boolean; on: string; off: string; onChange: (next: boolean) => void }) {
    return (
        <>
            <span aria-hidden="true" className={cn("text-xs", checked ? "text-foreground" : "text-muted-foreground")}>{checked ? on : off}</span>
            <Switch id={id} checked={checked} onCheckedChange={onChange} />
        </>
    );
}

export function QuietRow({ children }: { children: ReactNode }) {
    return <p className="px-[18px] py-3.5 text-sm text-muted-foreground">{children}</p>;
}
