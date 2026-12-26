/** Where a settings link leads. Links come from the palette, buttons, toasts and stored notifications (`floq notify --action-settings ID`),
 *  so old ids must keep working after a section is renamed or a row moves. Pure and React free: runs under plain node tests. */
import { LOCAL_MODE_HIDDEN_SECTIONS, LOCAL_MODE_NO_ACCOUNTS_NOTE } from "./local-mode.ts";
import { SETTINGS_INDEX } from "./settings-index.ts";

export type SettingsRoute =
    /** A full page outside the Settings dialog, with the row to scroll to on Permissions. */
    | { kind: "view"; view: "skills" | "secrets" | "permissions"; row?: string }
    /** A section of the dialog, with the row to scroll to. An id nobody knows is passed on as it is: the dialog says so. */
    | { kind: "section"; section: string; row?: string };

const VIEWS = new Map<string, "skills" | "secrets">([["skills", "skills"], ["secrets", "secrets"], ["vault", "secrets"]]);

/** Former or plain names of a section or row -> the current id. */
const ALIASES = new Map([
    ["providers", "accounts"],
    // Sections removed when their rows moved to the topic they belong to.
    ["advanced", "agents"],
    ["performance", "terminal"],
    // The custom ACP editor used to be in two sections.
    ["agents-acp-agents", "accounts-acp-custom"],
    // The page of an integration that Floq no longer has, and its update switch.
    ["integrations", "plugins"],
    ["runtime-whatsapp-auto-update", "about-updates"],
    ["updates", "about-updates"],
    ["approvals", "agents-approval"],
    ["permissions", "agents-approval"],
]);

/** The summary in the dialog. It is not called "permissions", because that is an old link to the approval row. */
export const PERMISSIONS_SUMMARY = "permissions-summary";

/** The part of the Permissions page that lists open requests: a heading, not a setting. */
export const WAITING_REQUESTS = "permissions-waiting";

const SECTION_OF_ROW = new Map(SETTINGS_INDEX.filter((e) => e.id).map((e) => [e.id!, e.section]));

/** `id` is a section id, a row's settingId, or an old name of either. */
export function resolveSettings(id: string): SettingsRoute {
    const view = VIEWS.get(id);
    if (view) return { kind: "view", view };
    if (id === WAITING_REQUESTS) return { kind: "view", view: "permissions", row: id };
    const current = ALIASES.get(id) ?? id;
    const section = SECTION_OF_ROW.get(current);
    if (section === "permissions") return { kind: "view", view: "permissions", row: current };
    return section ? { kind: "section", section, row: current } : { kind: "section", section: current };
}

/** What to tell someone whose link names a section this dialog does not show; null when it does. */
export function missingSectionNote(section: string, shown: readonly string[], options?: { localMode?: boolean }): string | null {
    if (shown.includes(section)) return null;
    if (options?.localMode && LOCAL_MODE_HIDDEN_SECTIONS.has(section)) return LOCAL_MODE_NO_ACCOUNTS_NOTE;
    const known = SETTINGS_INDEX.find((e) => !e.id && e.section === section);
    return known ? `${known.label} settings are not available here.` : `There is no settings section named "${section.slice(0, 40)}". Choose one from the list.`;
}
