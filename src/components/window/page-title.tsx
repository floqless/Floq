import { type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cn } from "cn";
import { useTitlebarSlot } from "@/lib/titlebar-slot";

/**
 * Title of the current page, shown in the title bar of the window: icon or avatar, name, one quiet detail, and the page's own controls on the right.
 * Pages have no title row of their own. Everything that is not a control stays draggable.
 */
export function PageTitle({ icon, title, detail, children, className }: { icon?: ReactNode; title: string; detail?: ReactNode; children?: ReactNode; className?: string }) {
    const slot = useTitlebarSlot();
    if (!slot) return null;
    return createPortal(
        <div data-tauri-drag-region className={cn("page-title", className)}>
            {icon && <span className="page-title-icon" data-tauri-drag-region>{icon}</span>}
            <h1 data-tauri-drag-region title={title}>{title}</h1>
            {detail && <span data-tauri-drag-region className="page-title-detail">{detail}</span>}
            {children && <div className="page-title-actions">{children}</div>}
        </div>,
        slot,
    );
}
