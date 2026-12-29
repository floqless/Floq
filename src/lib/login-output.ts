/**
 * What a provider's sign-in prints, read from its terminal. The terminal may move the cursor instead of printing spaces and
 * new lines (Windows does), so moves become the space they leave on the screen before anything is searched.
 */
/* eslint-disable no-control-regex */
export function screenText(raw: string): string {
    return raw
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
        .replace(/\x1b\[([0-9;?]*)[ -/]*([@-~])/g, (_all, args: string, kind: string) =>
            kind === "C" ? " ".repeat(Math.min(Number(args) || 1, 200)) : "HfEBd".includes(kind) ? "\n" : "")
        // A sequence cut at the end of what arrived so far.
        .replace(/\x1b(?:\[[0-9;?]*|\][^\x07]*)?$/, "")
        .replace(/\x1b./g, "")
        .replace(/\r+\n|\r/g, "\n");
}
/* eslint-enable no-control-regex */

export interface LoginOutput {
    url: string | null;
    /** The one-time code the user types on the sign-in page (Codex). */
    deviceCode: string | null;
    expiresMin: number | null;
    invalidCode: boolean;
    loggedIn: boolean;
    failed: string | null;
    lastLines: string;
}

export function readLoginOutput(provider: "claude" | "codex" | "antigravity", raw: string): LoginOutput {
    const text = screenText(raw);
    const urls: string[] = text.match(/https?:\/\/[^\s"'<>]+/g) ?? [];
    let deviceCode: string | null = null;
    let expiresMin: number | null = null;
    if (provider === "codex") {
        // The code comes after "Enter this one-time code".
        const at = text.search(/one-time\s+code/i);
        deviceCode = /\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b/.exec(at >= 0 ? text.slice(at) : text)?.[0] ?? null;
        const expiry = /expires\s+in\s+(\d+)\s+minutes?/i.exec(text);
        expiresMin = expiry ? Number(expiry[1]) : null;
    }
    return {
        url: (provider === "antigravity" ? urls.find((u) => u.includes("accounts.google.com")) : undefined) ?? urls[urls.length - 1] ?? null,
        deviceCode,
        expiresMin,
        invalidCode: /invalid code/i.test(text),
        loggedIn: /login successful|successfully logged in|logged in as/i.test(text),
        failed: /(?:login failed|couldn.t log in:).*/i.exec(text)?.[0].trim() ?? null,
        lastLines: text.split("\n").map((l) => l.trim()).filter(Boolean).slice(-5).join("\n"),
    };
}

/** Google signs in silently with the account the browser already uses; for another one it has to ask which. */
export function askWhichAccount(url: string): string {
    try {
        const u = new URL(url);
        if (u.hostname !== "accounts.google.com") return url;
        u.searchParams.set("prompt", "select_account consent");
        return u.toString();
    } catch { return url; }
}
