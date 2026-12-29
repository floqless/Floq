/** Search index behind the Settings group of the Ctrl+K palette.
 *  One entry per Settings section plus one per SettingRow worth finding. A row entry's `id` is the
 *  `settingId` its SettingRow declares (src/components/settings/ui.tsx); e2e/settings-index.unit.mts
 *  fails when a literal SettingRow label or settingId drifts away from this list. Keep it free of
 *  React so it stays unit-testable. */
import { isHiddenInLocalMode, LOCAL_OWNER_HIDDEN_ROWS } from "./local-mode.ts";
import { ACP_RELEASED } from "./runtime/types.ts";

export type SettingsVisibility = { admin: boolean; desktopWindows: boolean; localMode?: boolean; localOwner?: boolean; /** False on a runtime without model routing. */ modelRouting?: boolean; /** False on a runtime without compaction settings. */ compaction?: boolean };

export type SettingsEntry = {
    /** Section id. Rows of "permissions" are on the Permissions page, not in the dialog: open an entry by its row id. */
    section: string;
    /** SettingRow `settingId`; absent for a section entry. */
    id?: string;
    sectionLabel: string;
    /** Row label, or the section label. */
    label: string;
    description?: string;
    keywords?: string;
    admin?: boolean;
    windowsDesktop?: boolean;
};

const SECTIONS: { section: string; label: string; keywords: string; admin?: boolean }[] = [
    { section: "account", label: "Account", keywords: "profile name email password sign out logout" },
    { section: "organization", label: "Organization", keywords: "team workspace members role invite owner" },
    { section: "users", label: "Users", keywords: "administration admin members accounts", admin: true },
    { section: "agents", label: "Agents", keywords: "subagents default agent limits advanced resume" },
    { section: "permissions", label: "Permissions", keywords: "approvals approve allow deny requests standing auto-approve access security revoke" },
    { section: "accounts", label: "Providers", keywords: "llm claude codex openai anthropic opencode antigravity agy gemini google login accounts api key vault connections usage limit fallback" },
    { section: "browser", label: "Browser", keywords: "chromium cookies proxy egress ip" },
    { section: "git", label: "Git & GitHub", keywords: "github repositories clone push token commits coauthor" },
    { section: "compaction", label: "Compaction", keywords: "compact context memory full summary jev typesafe fast-jev-compaction claude long chat" },
    { section: "model-routing", label: "Model routing", keywords: "jev typesafe openrouter auto model router pick choose privacy" },
    { section: "plugins", label: "Plugins", keywords: "extensions install catalog" },
    { section: "agui", label: "External access", keywords: "ag-ui agui openbot copilotkit bot token bearer endpoint api access outside apps" },
    { section: "appearance", label: "Appearance", keywords: "theme dark light avatars cursor motion animation" },
    { section: "terminal", label: "Terminal", keywords: "performance font cursor memory scrollback history speed" },
    { section: "voice", label: "Voice", keywords: "microphone wake phrase hey olá floq speech whisper push-to-talk shortcut speak tts" },
    { section: "desktop", label: "Background", keywords: "desktop windows tray startup performance hidden refresh" },
    { section: "runtime", label: "Runtime", keywords: "server status sessions providers connection" },
    { section: "about", label: "Updates and about", keywords: "version updates upgrade website release" },
];

const ROWS: { section: string; id: string; label: string; description: string; keywords?: string; admin?: boolean; windowsDesktop?: boolean }[] = [
    { section: "account", id: "account-name", label: "Name", description: "Shown in the app and greetings.", keywords: "display name profile" },
    { section: "account", id: "account-password", label: "Change password", description: "Use at least 12 characters.", keywords: "security credentials" },
    { section: "account", id: "account-signout", label: "Sign out", description: "Sign out of this device.", keywords: "log out logout" },
    { section: "appearance", id: "appearance-theme", label: "Theme", description: "Follow the system or force light or dark.", keywords: "dark light mode color system" },
    { section: "appearance", id: "appearance-cursors", label: "Custom cursors", description: "Floq's own pointer set inside this window.", keywords: "mouse pointer system cursors" },
    { section: "appearance", id: "appearance-robot-avatars", label: "Robot avatars", description: "Give each agent its own generated Floq avatar.", keywords: "avatar agent picture icon provider logo badge" },
    { section: "appearance", id: "appearance-canvas-scroll", label: "Canvas scroll", description: "Touchpad scroll pans, pinch zooms; choose Auto, Trackpad or Mouse.", keywords: "touchpad trackpad mouse wheel pinch zoom pan gesture notebook laptop canvas memory graph" },
    { section: "terminal", id: "appearance-font-size", label: "Font size", description: "Terminal font size.", keywords: "text zoom terminal" },
    { section: "terminal", id: "appearance-cursor-style", label: "Cursor style", description: "Terminal cursor shape.", keywords: "block bar underline caret terminal" },
    { section: "terminal", id: "appearance-cursor-blink", label: "Cursor blink", description: "Terminal cursor blinking.", keywords: "caret terminal" },
    { section: "terminal", id: "performance-history", label: "History profile", description: "Lines kept per terminal.", keywords: "memory ram scrollback automatic" },
    { section: "terminal", id: "performance-scrollback", label: "Scrollback lines", description: "Older output is removed as new lines arrive.", keywords: "history buffer terminal" },
    { section: "terminal", id: "performance-background-terminals", label: "Background terminals", description: "Hidden tabs kept loaded.", keywords: "tabs memory reload" },
    { section: "appearance", id: "performance-reduce-motion", label: "Reduce interface motion", description: "Reduces interface transitions and animations.", keywords: "animation accessibility transitions" },
    { section: "terminal", id: "performance-smooth-scroll", label: "Smooth terminal scrolling", description: "Adds a brief animation as new output scrolls.", keywords: "animation scroll" },
    { section: "desktop", id: "performance-reduce-refresh", label: "Reduce background refresh", description: "Checks status every 30 seconds while the app is hidden.", keywords: "battery polling hidden" },
    { section: "agents", id: "agents-default", label: "Default agent", description: "Preselected when you create an agent.", keywords: "provider claude codex" },
    { section: "agents", id: "agents-always-recruit", label: "Always recruit subagents", description: "Agents split independent work across Floq subagents.", keywords: "delegate orchestrate" },
    { section: "permissions", id: "agents-cross-project", label: "Your other projects", description: "Agents can find and message agents in other projects.", keywords: "allow talk across cross-project messaging messages floq ask" },
    { section: "agents", id: "agents-active", label: "Active agents at once", description: "How many direct subagents one agent may have at the same time.", keywords: "limit concurrent parallel children subagents" },
    { section: "agents", id: "agents-total", label: "Total agents", description: "Most subagents across all your agents, awake or sleeping.", keywords: "limit maximum subagents" },
    { section: "permissions", id: "agents-approval", label: "Pushing, merging and deploying", description: "Agents are told to ask you first.", keywords: "approval approvals irreversible permission confirm allow deny push merge deploy delete" },
    { section: "permissions", id: "agents-standing-approvals", label: "Standing approvals", description: "Pre-approve specific actions for one agent until a chosen time.", keywords: "standing approval overnight pre-approve grant revoke pattern" },
    { section: "permissions", id: "agents-claude-auto-approve", label: "Claude runs without asking", description: "Let Claude agents run without permission prompts.", keywords: "auto approve permissions yolo bypass" },
    { section: "permissions", id: "agents-codex-auto-approve", label: "Codex runs without asking", description: "Let Codex agents run without approval prompts.", keywords: "auto approve permissions yolo bypass" },
    { section: "permissions", id: "agents-opencode-auto-approve", label: "OpenCode runs without asking", description: "Let OpenCode agents run without approval prompts.", keywords: "auto approve permissions yolo bypass opencode" },
    { section: "permissions", id: "agents-antigravity-auto-approve", label: "Antigravity runs without asking", description: "Let Antigravity agents run without approval prompts.", keywords: "auto approve permissions yolo bypass antigravity agy gemini" },
    { section: "permissions", id: "agents-skip-approvals", label: "Skip Floq's approvals too", description: "Agents that run without asking also push, merge and deploy without asking.", keywords: "bypass approvals yolo push merge deploy production" },
    { section: "permissions", id: "agents-acp-auto-approve", label: "ACP agents run without asking", description: "Automatically allow ACP agent permission prompts.", keywords: "auto approve permissions yolo bypass acp" },
    { section: "permissions", id: "browser-agent", label: "Agent browser", description: "One shared headless browser for your agents.", keywords: "chromium playwright mcp headless" },
    { section: "permissions", id: "browser-egress", label: "Browser uses your internet connection", description: "Websites see your own internet connection instead of Floq's server.", keywords: "route traffic through this computer ip proxy egress vpn location network" },
    { section: "browser", id: "browser-restart", label: "Restart browser", description: "Closes and reopens the browser.", keywords: "reload chromium" },
    { section: "browser", id: "browser-import", label: "Import cookies & data", description: "Import a cookies.txt, JSON cookie export or bookmarks file.", keywords: "cookies bookmarks login session cookie import" },
    { section: "browser", id: "browser-clear", label: "Clear browser data", description: "Deletes the browser profile: cookies, logins and site data.", keywords: "cookies reset delete logout" },
    { section: "accounts", id: "accounts-fallback", label: "Keep agents working", description: "When an agent hits its usage limit, try the steps below in order.", keywords: "usage limit fallback chain rate limit plan claude codex opencode antigravity accounts model ladder" },
    { section: "accounts", id: "accounts-swapback", label: "Switch back after the reset", description: "Once the agent is idle.", keywords: "usage fallback limit reset model" },
    { section: "permissions", id: "accounts-connectors", label: "Use my claude.ai connectors", description: "Claude agents can use the connectors you added at claude.ai.", keywords: "claude.ai mcp mail drive calendar" },
    { section: "accounts", id: "accounts-claude", label: "Connect Claude", description: "Connect a Claude Pro or Max subscription.", keywords: "anthropic claude subscription account sign in login disconnect" },
    { section: "accounts", id: "accounts-codex", label: "Connect Codex", description: "Connect your ChatGPT subscription.", keywords: "openai chatgpt codex subscription account sign in login disconnect" },
    { section: "accounts", id: "accounts-opencode", label: "Configure OpenCode", description: "Set model credentials in OpenCode or supply API keys through your vault.", keywords: "opencode model credentials api key vault" },
    { section: "accounts", id: "accounts-add-codex", label: "Link another ChatGPT login", description: "Add a Codex account or renew a linked account.", keywords: "openai codex account add link multiple subscription" },
    { section: "accounts", id: "accounts-antigravity-google", label: "Sign in to Antigravity with Google", description: "Use your Google account (Gemini subscription) instead of an API key.", keywords: "antigravity agy gemini google oauth sign in login account disconnect api key" },
    { section: "accounts", id: "accounts-add-antigravity", label: "Add another Google account", description: "Switch between Google accounts for Antigravity.", keywords: "gemini google antigravity second account switch" },
    { section: "accounts", id: "accounts-add-claude", label: "Add another Claude account", description: "A second login stays in reserve for usage limits.", keywords: "second account login switch" },
    { section: "accounts", id: "accounts-acp", label: "ACP agents", description: "Built-in and custom ACP-compatible agent commands.", keywords: "acp agents cursor cline kimi copilot devin vibe hermes" },
    { section: "accounts", id: "accounts-acp-custom", label: "Custom ACP agents", description: "Add, edit or remove custom ACP-compatible agent commands.", keywords: "acp agents custom command args" },
    { section: "git", id: "git-github", label: "GitHub", description: "Connect GitHub so agents can clone private repositories and push.", keywords: "git login oauth device token" },
    { section: "agents", id: "advanced-auto-resume", label: "Resume sleeping agents when opened", description: "Clicking a sleeping agent resumes it right away.", keywords: "wake sleep click" },
    { section: "about", id: "about-app-update", label: "Check for updates", description: "Current app version, check for updates and restart into a new version.", keywords: "update upgrade version release restart app desktop" },
    { section: "about", id: "about-auto-update", label: "Update automatically", description: "Download new versions in the background.", keywords: "auto update upgrade" },
    { section: "git", id: "advanced-coauthor", label: "Floq co-author on commits", description: "Add a Floq co-author trailer to agent commits.", keywords: "git trailer attribution" },
    { section: "about", id: "about-updates", label: "Check for updates", description: "Compares installed versions with the latest releases.", keywords: "update upgrade version release runtime server cli", admin: true },
    { section: "runtime", id: "runtime-mode-local", label: "Run Floq on this computer", description: "Run a local Floq Runtime in Docker on this computer (http://127.0.0.1:8787).", keywords: "local runtime docker desktop computer" },
    { section: "runtime", id: "runtime-mode-remote", label: "Connect to a server", description: "Connect to a self-hosted Floq Runtime server by URL.", keywords: "remote server url host" },
    { section: "runtime", id: "runtime-time-zone", label: "Time zone", description: "See the runtime server's time zone.", keywords: "timezone server clock schedule" },
    { section: "runtime", id: "runtime-local-status", label: "Local runtime", description: "Status and start/stop controls for Floq on this computer.", keywords: "docker wsl start stop status local" },
    { section: "runtime", id: "runtime-local-engine", label: "Engine", description: "Where Floq runs on this computer: WSL, Docker or directly on Windows.", keywords: "native wsl docker windows engine change switch sandbox local" },
    { section: "runtime", id: "runtime-local-logs", label: "Local runtime logs", description: "View recent redacted output from the local runtime.", keywords: "logs tail debug docker wsl local" },
    { section: "runtime", id: "runtime-local-update", label: "Local runtime version", description: "Check for and apply updates to the local runtime.", keywords: "update upgrade docker wsl image local" },
    { section: "runtime", id: "runtime-local-remove", label: "Remove local runtime", description: "Remove the local runtime and optionally delete its data.", keywords: "remove uninstall delete data docker wsl local" },
    { section: "compaction", id: "compaction-enabled", label: "Compact with Jev", description: "Keeps the conversation and drops tool results that are no longer needed.", keywords: "jev typesafe summary claude plugin privacy" },
    { section: "compaction", id: "compaction-key", label: "TypeSafe API key", description: "The key compaction and model routing use.", keywords: "jev secret token" },
    { section: "compaction", id: "compaction-at", label: "Compact at", description: "How full the memory is when it starts.", keywords: "percent context auto" },
    { section: "compaction", id: "compaction-keep", label: "Keep when Jev is", description: "How sure Jev must be to keep a tool result.", keywords: "threshold" },
    { section: "compaction", id: "compaction-recent", label: "Never touch", description: "Newest messages that always stay.", keywords: "recent messages preserve" },
    { section: "compaction", id: "compaction-minimum", label: "Write a summary instead", description: "When too little would be freed.", keywords: "minimum reduction fallback" },
    { section: "model-routing", id: "model-routing-enabled", label: "Pick models with Jev", description: "Sends the role and up to 4 KB of the task to TypeSafe or OpenRouter.", keywords: "jev auto model router privacy" },
    { section: "model-routing", id: "model-routing-send-role", label: "Also send the role", description: "Helps Jev choose.", keywords: "jev privacy" },
    { section: "model-routing", id: "model-routing-provider", label: "Send to", description: "The service Floq asks.", keywords: "jev typesafe openrouter provider" },
    { section: "model-routing", id: "model-routing-key-typesafe", label: "TypeSafe API key", description: "Stored encrypted on your runtime.", keywords: "jev secret credential" },
    { section: "model-routing", id: "model-routing-key-openrouter", label: "OpenRouter API key", description: "Stored encrypted on your runtime.", keywords: "jev secret credential" },
    { section: "model-routing", id: "model-routing-model", label: "Jev version", description: "The version that reads the task.", keywords: "typesafe latest" },
    { section: "model-routing", id: "model-routing-apply-effort", label: "Set the effort too", description: "Jev also picks how long the model thinks.", keywords: "jev reasoning" },
    { section: "model-routing", id: "model-routing-confidence", label: "How sure Jev must be", description: "Below this, the agent gets the model of its role.", keywords: "confidence floor threshold" },
    { section: "model-routing", id: "model-routing-timeout", label: "Longest wait", description: "After this, the agent starts with the model of its role.", keywords: "jev timeout" },
    { section: "about", id: "runtime-cli-auto-update", label: "Update Claude Code and Codex automatically", description: "Installs new versions in the background; running agents keep theirs.", keywords: "claude codex cli update upgrade auto", admin: true },
    { section: "voice", id: "voice-enabled", label: "Voice control", description: "Talk to your agents. Speech is recognised on this computer.", keywords: "microphone speech talk" },
    { section: "voice", id: "voice-wake", label: "Wake phrase", description: "Always listening for your phrase.", keywords: "hey olá floq always listening" },
    { section: "voice", id: "voice-prefixes", label: "Prefixes", description: "Words said before the assistant's name.", keywords: "wake phrase hey olá" },
    { section: "voice", id: "voice-phrases", label: "You can say", description: "The wake phrases that work now.", keywords: "wake phrase examples" },
    { section: "voice", id: "voice-language", label: "Language", description: "Language of your spoken requests.", keywords: "portuguese english speech" },
    { section: "voice", id: "voice-speech-model", label: "Speech model", description: "Whisper model that turns your request into text.", keywords: "whisper stt download gpu" },
    { section: "voice", id: "voice-speak-replies", label: "Speak replies", description: "Reads a short summary of the answer aloud.", keywords: "tts read aloud" },
    { section: "voice", id: "voice-engine", label: "Voice engine", description: "Supertonic or the voices installed in Windows.", keywords: "tts supertonic windows" },
    { section: "voice", id: "voice-push-to-talk", label: "Push-to-talk shortcut", description: "Works anywhere, even when Floq is in the background.", keywords: "ptt hotkey keyboard microphone" },
    { section: "voice", id: "voice-target", label: "Send requests to", description: "The voice assistant or one of your bots.", keywords: "bot assistant floq agent" },
    { section: "voice", id: "voice-assistant-model", label: "Floq runs on", description: "Provider and model of the voice assistant.", keywords: "model provider claude codex" },
    { section: "voice", id: "voice-confirm-delay", label: "Confirm delay", description: "Seconds the text waits before it is sent.", keywords: "countdown edit send" },
    { section: "voice", id: "voice-try", label: "Try it", description: "Start listening now.", keywords: "test microphone" },
    { section: "desktop", id: "desktop-keep-running", label: "Keep Floq running when closed", description: "Floq stays in the tray.", keywords: "tray background close windows", windowsDesktop: true },
    { section: "desktop", id: "desktop-launch-at-login", label: "Start with Windows", description: "Opens Floq when you sign in to Windows.", keywords: "startup login autostart boot", windowsDesktop: true },
    { section: "agui", id: "agui-tokens", label: "Access tokens", description: "Bearer tokens for external AG-UI clients such as CopilotKit OpenBot.", keywords: "ag-ui agui token bearer revoke new secret" },
    { section: "agui", id: "agui-openbot", label: "OpenBot", description: "Connect Floq agents to OpenBot as custom ACP agents using floq-acp.mjs.", keywords: "ag-ui agui openbot acp bridge floq-acp.mjs command download token" },
    { section: "agui", id: "agui-setup", label: "OpenBot setup", description: "Connect any Floq agent to CopilotKit OpenBot using its AG-UI endpoint.", keywords: "ag-ui agui openbot copilotkit endpoint url authorization header" },
];

export const SETTINGS_INDEX: SettingsEntry[] = (() => {
    const labelOf = new Map(SECTIONS.map((s) => [s.section, s.label]));
    const sections: SettingsEntry[] = SECTIONS.map((s) => ({
        section: s.section, sectionLabel: s.label, label: s.label, keywords: s.keywords, admin: s.admin,
    }));
    const rows: SettingsEntry[] = ROWS.map((r) => ({ ...r, sectionLabel: labelOf.get(r.section) ?? r.section }));
    return [...sections, ...rows];
})();

const NOISE = new Set(["settings", "setting", "preferences", "options", "config"]);
const tokens = (text: string) => text.toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean);

function tokenScore(token: string, words: string[], text: string): number {
    if (words.some((w) => w === token)) return 4;
    if (words.some((w) => w.startsWith(token))) return 3;
    if (token.length > 2 && text.includes(token)) return 1;
    return 0;
}

/** Score one entry for a query: 0 = no match. Every token must hit label, section, keywords or description. */
export function scoreEntry(entry: SettingsEntry, query: string): number {
    const all = tokens(query);
    const isSection = !entry.id;
    const useful = all.filter((t) => !NOISE.has(t));
    // "settings" alone lists the sections; row entries need a real term.
    if (!isSection && useful.length === 0) return 0;
    const toks = isSection ? all : useful;
    if (toks.length === 0) return 0;
    const labelWords = tokens(entry.label);
    const sectionWords = tokens(entry.sectionLabel);
    const keyWords = tokens(entry.keywords ?? "");
    const descText = (entry.description ?? "").toLowerCase();
    let total = 0;
    for (const t of toks) {
        const isNoise = NOISE.has(t);
        let best = Math.max(
            tokenScore(t, labelWords, entry.label.toLowerCase()) * 3,
            tokenScore(t, keyWords, (entry.keywords ?? "").toLowerCase()) * (isSection ? 1 : 2),
            tokenScore(t, sectionWords, entry.sectionLabel.toLowerCase()) * (isSection ? 3 : 1),
            descText.includes(t) ? 1 : 0,
        );
        if (isNoise) best = Math.max(best, 4); // sections are always "settings"
        if (best === 0) return 0;
        total += best;
    }
    const byName = toks.every((t) => NOISE.has(t) || tokenScore(t, labelWords, entry.label.toLowerCase()) > 0);
    return total + (isSection && byName ? 6 : 0);
}

const ACP_ROWS = new Set(["agents-acp-auto-approve", "accounts-acp", "accounts-acp-custom"]);

export function visibleEntries(vis: SettingsVisibility): SettingsEntry[] {
    return SETTINGS_INDEX.filter((e) => (ACP_RELEASED || !e.id || !ACP_ROWS.has(e.id)) && (vis.admin || !e.admin) && (vis.desktopWindows || !e.windowsDesktop) && (vis.modelRouting !== false || e.section !== "model-routing") && (vis.compaction !== false || e.section !== "compaction") && (!vis.localMode || !isHiddenInLocalMode(e.section, e.id)) && !(vis.localOwner && e.id && LOCAL_OWNER_HIDDEN_ROWS.has(e.id)));
}

export function searchSettings(query: string, vis: SettingsVisibility, limit = 8): SettingsEntry[] {
    if (!query.trim()) return [];
    return visibleEntries(vis)
        .map((entry, order) => ({ entry, order, score: scoreEntry(entry, query) }))
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score || a.order - b.order)
        .slice(0, limit)
        .map((r) => r.entry);
}

/** Row waiting to be scrolled to once the Settings dialog has rendered its section. */
let pending: string | null = null;
export const SETTING_FOCUS_EVENT = "floq:setting-focus";
export function requestSettingFocus(id: string | undefined): void {
    pending = id ?? null;
    if (typeof window !== "undefined") window.dispatchEvent(new Event(SETTING_FOCUS_EVENT));
}
export function takeSettingFocus(): string | null {
    const id = pending;
    pending = null;
    return id;
}
export function peekSettingFocus(): string | null {
    return pending;
}
