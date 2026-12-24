import { useEffect, useState } from "react";
import { SETTING_FOCUS_EVENT, peekSettingFocus, takeSettingFocus } from "@/lib/settings-index";

export const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.classList.contains("floq-reduced-motion");

/** Scrolls to the row a link or search result asked for and flashes it, once `ready` (its content has rendered). `scope` is the CSS selector
 *  of the surface that owns the rows; `place` changes when that surface shows something else. */
export function useSettingFocus(scope: string, ready: boolean, place = "") {
    const [tick, setTick] = useState(0);
    useEffect(() => {
        const bump = () => setTick((n) => n + 1);
        window.addEventListener(SETTING_FOCUS_EVENT, bump);
        return () => window.removeEventListener(SETTING_FOCUS_EVENT, bump);
    }, []);
    useEffect(() => {
        if (!ready || !peekSettingFocus()) return;
        let frame = 0;
        const started = performance.now();
        const find = () => {
            const id = peekSettingFocus();
            if (!id) return;
            const el = document.querySelector<HTMLElement>(`${scope} [data-setting-id="${id}"]`);
            if (!el) {
                if (performance.now() - started < 2500) frame = requestAnimationFrame(find);
                else takeSettingFocus();
                return;
            }
            takeSettingFocus();
            el.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
            if (el.tagName === "H2") el.focus({ preventScroll: true }); // a part of a page: go on reading from there
            el.classList.remove("setting-flash");
            void el.offsetWidth;
            el.classList.add("setting-flash");
            setTimeout(() => el.classList.remove("setting-flash"), 2200);
        };
        frame = requestAnimationFrame(find);
        return () => { cancelAnimationFrame(frame); };
    }, [scope, ready, place, tick]);
}
