/**
 * Call before an action that removes its own button (Stop, Revoke), and the result after it. If the button is gone, focus goes to the one
 * that took its place, or to the heading of the section, instead of falling back to the top of the page.
 */
export function keepFocus(button: HTMLElement | null): () => void {
    const section = button?.closest("section[aria-labelledby]");
    if (!button || !section) return () => undefined;
    const stops = () => [...section.querySelectorAll<HTMLElement>("[data-stop]")];
    const at = stops().indexOf(button);
    return () => void requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now && now !== document.body && now !== button) return; // the user has moved on
        const left = stops();
        (button.isConnected ? button : left[at] ?? left[left.length - 1] ?? section.querySelector<HTMLElement>("h2"))?.focus();
    });
}
