// Run: node --experimental-strip-types --test e2e/settings-index.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { SETTINGS_INDEX, searchSettings } from "../src/lib/settings-index.ts";

const DIR = "src/components/settings/";
const PAGE_DIR = "src/components/permissions/";
const read = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(".tsx")).map((f) => [f, readFileSync(dir + f, "utf8")] as const);
/** Settings rows live in the Settings dialog and on the Permissions page. */
const files = [...read(DIR), ...read(PAGE_DIR)];
const ROW_IDS = new Set(SETTINGS_INDEX.filter((e) => e.id).map((e) => e.id!));
const LABELS = new Set(SETTINGS_INDEX.map((e) => e.label));
/** Literal row labels that are status, per-item or admin-only detail and deliberately not searchable. */
const UNINDEXED = new Set(["Account name", "Email", "Website", "App version", "Runtime version", "Status", "Sites with cookies", "Connection", "If this computer is offline", "Your role", "Transfer ownership", "Delete organization", "Leave organization", "URL name", "Server", "Version", "Started", "Active sessions", "What agents may do", "Internet connection", "Waiting for you", "Active now", "Without asking", "Change permissions", "New token and setup"]);
const ALL = { admin: true, desktopWindows: true };
const top = (q: string, vis = ALL) => searchSettings(q, vis).map((e) => e.id ?? e.section);

test("every literal SettingRow label is indexed or explicitly exempt", () => {
    const missing: string[] = [];
    for (const [file, src] of files) {
        for (const m of src.matchAll(/<SettingRow\b([^>]|=>)*?\blabel="([^"]+)"/gs)) {
            const label = m[2]!;
            if (!LABELS.has(label) && !UNINDEXED.has(label)) missing.push(`${file}: ${label}`);
        }
    }
    assert.deepEqual(missing, []);
});

test("every indexed row id is declared by a SettingRow, and its label is the real one", () => {
    const source = files.map(([, s]) => s).join("\n");
    for (const e of SETTINGS_INDEX.filter((x) => x.id)) {
        const literal = new RegExp(`settingId="${e.id}"`).test(source);
        // A row rendered per item picks its id in an expression (settingId={p.id === "x" ? "id" : undefined}) and builds its label in JSX.
        const computed = new RegExp(`settingId=\\{[^}]*"${e.id}"`).test(source);
        assert.ok(literal || computed, `no SettingRow declares settingId="${e.id}"`);
        // "Floq runs on": the name of the voice assistant is the one the user gave it.
        if (literal && e.id !== "voice-assistant-model") assert.ok(source.includes(`label="${e.label}"`), `label "${e.label}" not found in settings sources`);
    }
    for (const [, s] of files) for (const m of s.matchAll(/settingId="([^"]+)"/g)) assert.ok(ROW_IDS.has(m[1]!), `settingId ${m[1]} missing from the index`);
});

test("every section of the dialog has an entry", () => {
    const dialog = readFileSync(DIR + "settings-dialog.tsx", "utf8");
    const ids = [...dialog.matchAll(/\{ id: "([a-z-]+)", label: "/g)].map((m) => m[1]);
    assert.ok(ids.length >= 14);
    for (const id of ids) assert.ok(SETTINGS_INDEX.some((e) => !e.id && e.section === id), `section ${id}`);
});

test("every row is indexed under the section that renders it", () => {
    const sources = new Map(files);
    const dialog = sources.get("settings-dialog.tsx")!;
    /** A file plus everything it imports from these two folders. */
    const reach = (file: string, seen = new Set<string>()): Set<string> => {
        if (seen.has(file) || !sources.has(file)) return seen;
        seen.add(file);
        for (const m of sources.get(file)!.matchAll(/from "(?:\.|@\/components\/(?:settings|permissions))\/([a-z-]+)"/g)) reach(`${m[1]}.tsx`, seen);
        return seen;
    };
    for (const e of SETTINGS_INDEX.filter((x) => x.id)) {
        if (e.section === "permissions") {
            const on = (root: string) => [...reach(root)].filter((f) => sources.get(f)!.includes(`"${e.id}"`));
            assert.equal(on("permissions-page.tsx").length, 1, `${e.id} must be on the Permissions page, once`);
            const row = new RegExp(`<SettingRow[^>]*settingId="${e.id}"`);
            assert.deepEqual([...reach("settings-dialog.tsx")].filter((f) => row.test(sources.get(f)!)), [], `${e.id} is also in the Settings dialog`);
            continue;
        }
        const component = dialog.match(new RegExp(`section === "${e.section}"[^;]*?content = <(\\w+)`))?.[1] ?? "AboutSection";
        const file = dialog.match(new RegExp(`import ${component} from "\\./([a-z-]+)"`))?.[1];
        assert.ok(file, `section ${e.section} has no component`);
        const rendered = [...reach(`${file}.tsx`)].some((f) => sources.get(f)!.includes(`"${e.id}"`));
        assert.ok(rendered, `${e.id} is indexed under ${e.section}, which does not render it`);
    }
});

test("server updates are listed for administrators only", () => {
    assert.ok(top("claude code automatically").includes("runtime-cli-auto-update"));
    assert.ok(!top("claude code automatically", { admin: false, desktopWindows: true }).includes("runtime-cli-auto-update"));
});

test("model routing is found by its old name, and not on a runtime without it", () => {
    assert.ok(top("jev").includes("model-routing-enabled"));
    assert.ok(top("compaction").includes("compaction-enabled"));
    assert.deepEqual(searchSettings("jev", { ...ALL, modelRouting: false, compaction: false }), []);
    assert.deepEqual(top("whatsapp"), []);
});

test("ranking: synonyms find the right row first", () => {
    assert.equal(top("proxy")[0], "browser-egress");
    assert.equal(top("ip")[0], "browser-egress");
    assert.equal(top("avatar")[0], "appearance-robot-avatars");
    assert.equal(top("active agents")[0], "agents-active");
    assert.equal(top("fallback")[0], "accounts-fallback");
    assert.equal(top("import cookies")[0], "browser-import");
    assert.equal(top("auto-approve").slice(0, 2).sort().join(), "agents-claude-auto-approve,agents-codex-auto-approve");
    assert.equal(top("connectors")[0], "accounts-connectors");
});

test("ranking: 'settings' and section names list sections", () => {
    const all = searchSettings("settings", ALL, 50);
    assert.ok(all.length >= 13 && all.every((e) => !e.id));
    assert.equal(top("browser")[0], "browser");
    assert.equal(top("appearance")[0], "appearance");
    assert.equal(top("settings browser")[0], "browser");
    assert.equal(top("zzzz").length, 0);
    assert.equal(top("").length, 0);
});

test("visibility: Users is admin only, the tray rows need the Windows desktop app", () => {
    assert.ok(!top("users", { admin: false, desktopWindows: false }).includes("users"));
    assert.ok(top("users", ALL).includes("users"));
    assert.ok(!top("tray", { admin: true, desktopWindows: false }).includes("desktop-keep-running"));
    assert.ok(top("tray", ALL).includes("desktop-keep-running"));
    assert.ok(top("desktop", { admin: false, desktopWindows: false }).includes("desktop"));
    // Former section names still find their successors.
    assert.ok(top("performance").includes("terminal"));
    assert.ok(top("ag-ui").includes("agui"));
    assert.equal(top("llm providers")[0], "accounts");
});

test("no row was lost when permissions moved to their page", () => {
    const moved = ["agents-cross-project", "agents-approval", "agents-standing-approvals", "agents-claude-auto-approve", "agents-codex-auto-approve", "agents-opencode-auto-approve", "agents-skip-approvals", "agents-antigravity-auto-approve", "agents-acp-auto-approve", "browser-agent", "browser-egress", "accounts-connectors"];
    assert.deepEqual(SETTINGS_INDEX.filter((e) => e.id && e.section === "permissions").map((e) => e.id).sort(), moved.sort());
});

test("former names of permissions still find them", () => {
    assert.equal(top("permissions")[0], "permissions");
    assert.equal(top("standing approvals")[0], "agents-standing-approvals");
    assert.equal(top("claude auto-approve")[0], "agents-claude-auto-approve");
    assert.equal(top("route traffic")[0], "browser-egress");
    assert.equal(top("talk across projects")[0], "agents-cross-project");
    assert.ok(top("irreversible").includes("agents-approval"));
});
