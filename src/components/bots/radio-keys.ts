import type { KeyboardEvent } from "react";

/** Arrow keys, Home and End inside a radiogroup: moves focus and picks that option, as native radios do. Options use a roving tabIndex. */
export function onRadioKeys(event: KeyboardEvent<HTMLElement>) {
    const options = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not(:disabled)')];
    const at = options.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : step ? (at + step + options.length) % options.length : -1;
    if (next < 0) return;
    event.preventDefault();
    options[next].focus();
    options[next].click();
}
