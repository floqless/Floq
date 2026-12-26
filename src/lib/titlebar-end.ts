import { useLayoutEffect, type RefObject } from "react";

/** Lines the title bar's search box up with a panel docked at the right edge, also while it is resized. */
export function useTitlebarEnd(panel: RefObject<HTMLElement | null>, shown = true) {
    useLayoutEffect(() => {
        const element = panel.current;
        if (!shown || !element) return;
        const root = document.documentElement;
        const update = () => { if (element.offsetWidth) root.style.setProperty("--titlebar-end", `${element.offsetWidth}px`); };
        update();
        root.setAttribute("data-side-panel", "");
        const observer = new ResizeObserver(update);
        observer.observe(element);
        return () => { observer.disconnect(); root.style.removeProperty("--titlebar-end"); root.removeAttribute("data-side-panel"); };
    }, [panel, shown]);
}
