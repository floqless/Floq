// Run: node --experimental-strip-types --test e2e/settings-routes.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { SETTINGS_INDEX } from "../src/lib/settings-index.ts";
import { missingSectionNote, PERMISSIONS_SUMMARY, resolveSettings } from "../src/lib/settings-routes.ts";

/** Every section id released so far. Stored notifications may still carry any of them. */
const RELEASED = ["account", "organization", "accounts", "appearance", "performance", "integrations", "agui", "plugins", "agents", "browser", "git", "desktop", "voice", "runtime", "advanced", "about", "users"];
const sections = new Set(SETTINGS_INDEX.filter((e) => !e.id).map((e) => e.section));

test("every released section id still opens a section that exists", () => {
    for (const id of RELEASED) {
        const route = resolveSettings(id);
        assert.equal(route.kind, "section", id);
        assert.ok(route.kind === "section" && sections.has(route.section), `${id} leads nowhere`);
    }
});

test("skills, secrets and vault open their pages", () => {
    assert.deepEqual(resolveSettings("skills"), { kind: "view", view: "skills" });
    assert.deepEqual(resolveSettings("secrets"), { kind: "view", view: "secrets" });
    assert.deepEqual(resolveSettings("vault"), { kind: "view", view: "secrets" });
});

test("a row id opens the section that holds it, at that row", () => {
    for (const e of SETTINGS_INDEX.filter((x) => x.id)) {
        const place = e.section === "permissions" ? { kind: "view", view: "permissions" } : { kind: "section", section: e.section };
        assert.deepEqual(resolveSettings(e.id!), { ...place, row: e.id });
    }
});

test("plain names lead to the real place", () => {
    assert.deepEqual(resolveSettings("providers"), { kind: "section", section: "accounts" });
    assert.deepEqual(resolveSettings("updates"), { kind: "section", section: "about", row: "about-updates" });
    assert.deepEqual(resolveSettings("approvals"), { kind: "view", view: "permissions", row: "agents-approval" });
    assert.deepEqual(resolveSettings("permissions"), { kind: "view", view: "permissions", row: "agents-approval" }, "an old link, not the summary in the dialog");
    assert.deepEqual(resolveSettings(PERMISSIONS_SUMMARY), { kind: "section", section: PERMISSIONS_SUMMARY });
});

test("sections and rows that moved keep their old links", () => {
    assert.deepEqual(resolveSettings("advanced"), { kind: "section", section: "agents" });
    assert.deepEqual(resolveSettings("performance"), { kind: "section", section: "terminal" });
    assert.deepEqual(resolveSettings("agents-acp-agents"), { kind: "section", section: "accounts", row: "accounts-acp-custom" });
    const moved = { "advanced-coauthor": "git", "advanced-auto-resume": "agents", "performance-reduce-motion": "appearance", "performance-reduce-refresh": "desktop", "appearance-font-size": "terminal", "runtime-cli-auto-update": "about" };
    for (const [id, section] of Object.entries(moved)) assert.deepEqual(resolveSettings(id), { kind: "section", section, row: id });
});

test("links to the removed Integrations page still lead somewhere", () => {
    assert.deepEqual(resolveSettings("integrations"), { kind: "section", section: "plugins" });
    assert.deepEqual(resolveSettings("runtime-whatsapp-auto-update"), { kind: "section", section: "about", row: "about-updates" });
});

test("an unknown id is kept, also when it is a property every object has", () => {
    for (const id of ["nope", "constructor", "__proto__"]) assert.deepEqual(resolveSettings(id), { kind: "section", section: id });
});

test("the note tells an unknown section from one this person cannot see", () => {
    assert.equal(missingSectionNote("agents", ["agents"]), null);
    assert.equal(missingSectionNote("users", ["agents"]), "Users settings are not available here.");
    assert.match(missingSectionNote("nope", ["agents"])!, /no settings section named "nope"/);
});

test("links to a permission that used to be in Agents, Browser or Providers open the Permissions page at that row", () => {
    for (const id of ["agents-approval", "agents-standing-approvals", "agents-claude-auto-approve", "agents-codex-auto-approve", "agents-opencode-auto-approve", "agents-antigravity-auto-approve", "agents-acp-auto-approve", "agents-cross-project", "browser-agent", "browser-egress", "accounts-connectors"])
        assert.deepEqual(resolveSettings(id), { kind: "view", view: "permissions", row: id });
});

test("the footer's Requests opens the waiting part of Permissions", () => {
  assert.deepEqual(resolveSettings("permissions-waiting"), { kind: "view", view: "permissions", row: "permissions-waiting" });
});
