// Run: node --experimental-strip-types --test e2e/acp-agents.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
    MAX_ACP_AGENTS,
    MAX_ACP_ARGS,
    acpAgentsToModelChoices,
    formatAcpArgs,
    formatAcpCommandLine,
    parseAcpArgs,
    removeAcpAgent,
    upsertAcpAgent,
    validateAcpAgentDraft,
} from "../src/lib/acp-agents.ts";
import { ACP_RELEASED, PROVIDER_IDS, RECRUIT_PROVIDERS, type AcpAgentConfig, type AcpAgentInfo } from "../src/lib/runtime/types.ts";

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
};
const { RuntimeClient, RuntimeError } = await import("../src/lib/runtime/client.ts");

test("acp stays a known provider, and is offered only once it is released", () => {
    assert.ok(PROVIDER_IDS.includes("acp"));
    assert.equal(RECRUIT_PROVIDERS.includes("acp"), ACP_RELEASED);
});

test("acpAgentsToModelChoices returns empty list when runtime has no agents (or 404)", () => {
    assert.deepEqual(acpAgentsToModelChoices([]), []);
});

test("acpAgentsToModelChoices maps installed and uninstalled agents with command hints", () => {
    const agents: AcpAgentInfo[] = [
        { id: "cursor", label: "Cursor", command: "cursor-agent", args: ["acp"], installed: false, builtin: true, supportsResume: false },
        { id: "cline", label: "Cline", command: "cline", args: ["--acp"], installed: true, builtin: true, supportsResume: true },
        { id: "custom-a", label: "Custom A", command: "/opt/bin/custom-a", args: [], installed: true, builtin: false, supportsResume: false },
    ];
    const choices = acpAgentsToModelChoices(agents);
    assert.deepEqual(choices, [
        { value: "", label: "Default", description: "First installed: Cline" },
        { value: "cursor", label: "Cursor", description: "Not installed · cursor-agent", disabled: true },
        { value: "cline", label: "Cline", description: "cline", disabled: false },
        { value: "custom-a", label: "Custom A", description: "/opt/bin/custom-a", disabled: false },
    ]);
});

test("acpAgentsToModelChoices handles all uninstalled agents cleanly", () => {
    const agents: AcpAgentInfo[] = [
        { id: "kimi", label: "Kimi", command: "kimi", args: ["acp"], installed: false, builtin: true, supportsResume: false },
    ];
    assert.deepEqual(acpAgentsToModelChoices(agents), [
        { value: "", label: "Default", description: "No installed agent" },
        { value: "kimi", label: "Kimi", description: "Not installed · kimi", disabled: true },
    ]);
});

test("parseAcpArgs and formatAcpArgs handle flags, quotes, escapes and bounds", () => {
    assert.deepEqual(parseAcpArgs("   "), { args: [] });
    assert.deepEqual(parseAcpArgs('--acp --model "foo bar" --tag \'x y\''), {
        args: ["--acp", "--model", "foo bar", "--tag", "x y"],
    });
    assert.ok(parseAcpArgs('--acp "unterminated').error);
    assert.ok(parseAcpArgs("--acp \\").error);
    assert.ok(parseAcpArgs(Array.from({ length: MAX_ACP_ARGS + 1 }, (_, i) => `a${i}`).join(" ")).error);

    const roundTrip = ["--acp", "two words", 'has"quote'];
    const formatted = formatAcpArgs(roundTrip);
    assert.deepEqual(parseAcpArgs(formatted), { args: roundTrip });
    assert.equal(formatAcpCommandLine("my-bin", ["--acp", "two words"]), 'my-bin --acp "two words"');
    assert.equal(formatAcpCommandLine("my-bin", []), "my-bin");
});

test("validateAcpAgentDraft enforces id, builtin collisions, uniqueness, lengths and max items", () => {
    const existing: AcpAgentConfig[] = [
        { id: "my-agent", label: "My Agent", command: "my-agent", args: ["--acp"] },
    ];

    const valid = validateAcpAgentDraft(
        { id: "second.agent_1", label: " Second Agent ", command: " /usr/local/bin/second ", argsText: "--acp --port 3000" },
        existing,
    );
    assert.deepEqual(valid.fieldErrors, {});
    assert.deepEqual(valid.agent, {
        id: "second.agent_1",
        label: "Second Agent",
        command: "/usr/local/bin/second",
        args: ["--acp", "--port", "3000"],
    });

    assert.ok(validateAcpAgentDraft({ id: "-bad", label: "X", command: "x", argsText: "" }, existing).fieldErrors.id);
    assert.ok(validateAcpAgentDraft({ id: "cursor", label: "X", command: "x", argsText: "" }, existing).fieldErrors.id);
    assert.ok(validateAcpAgentDraft({ id: "My-Agent", label: "X", command: "x", argsText: "" }, existing).fieldErrors.id);

    // Editing the same agent keeps its own id valid
    const selfEdit = validateAcpAgentDraft(
        { id: "my-agent", label: "My Agent v2", command: "my-agent-v2", argsText: "" },
        existing,
        { editingId: "my-agent" },
    );
    assert.deepEqual(selfEdit.fieldErrors, {});
    assert.equal(selfEdit.agent?.label, "My Agent v2");

    const full = Array.from({ length: MAX_ACP_AGENTS }, (_, i) => ({
        id: `agent-${i}`,
        label: `Agent ${i}`,
        command: `agent-${i}`,
        args: [],
    }));
    assert.ok(validateAcpAgentDraft({ id: "extra", label: "Extra", command: "extra", argsText: "" }, full).fieldErrors.id);
    assert.deepEqual(
        validateAcpAgentDraft({ id: "agent-0", label: "Updated", command: "agent-0", argsText: "" }, full, { editingId: "agent-0" }).fieldErrors,
        {},
    );
});

test("upsertAcpAgent and removeAcpAgent update lists immutably", () => {
    const initial: AcpAgentConfig[] = [
        { id: "a", label: "A", command: "cmd-a", args: [] },
        { id: "b", label: "B", command: "cmd-b", args: ["--acp"] },
    ];
    const added = upsertAcpAgent(initial, { id: "c", label: "C", command: "cmd-c", args: [] });
    assert.deepEqual(added.map((x) => x.id), ["a", "b", "c"]);

    const renamed = upsertAcpAgent(added, { id: "b2", label: "B2", command: "cmd-b2", args: [] }, "b");
    assert.deepEqual(renamed.map((x) => x.id), ["a", "b2", "c"]);

    const removed = removeAcpAgent(renamed, "a");
    assert.deepEqual(removed.map((x) => x.id), ["b2", "c"]);
});

test("RuntimeClient.acpAgents calls GET /v1/acp/agents and returns [] on 404", async () => {
    const realFetch = globalThis.fetch;
    try {
        let seenUrl = "";
        let seenAuth = "";
        const sample: AcpAgentInfo[] = [
            { id: "cursor", label: "Cursor", command: "cursor-agent", args: ["acp"], installed: true, builtin: true, supportsResume: false },
        ];
        globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
            seenUrl = String(url);
            seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
            return new Response(JSON.stringify({ agents: sample }), { status: 200, headers: { "content-type": "application/json" } });
        }) as typeof fetch;

        const client = new RuntimeClient("https://runtime.test", "secret-token");
        const list = await client.acpAgents();
        assert.equal(seenUrl, "https://runtime.test/v1/acp/agents");
        assert.equal(seenAuth, "Bearer secret-token");
        assert.deepEqual(list, sample);

        globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), { status: 404 })) as typeof fetch;
        assert.deepEqual(await client.acpAgents(), []);

        globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "server_error", message: "Boom" } }), { status: 500 })) as typeof fetch;
        await assert.rejects(() => client.acpAgents(), (err: unknown) => err instanceof RuntimeError && err.status === 500);
    } finally {
        globalThis.fetch = realFetch;
    }
});

test("src/index.css defines [data-provider=\"acp\"] in light and dark modes", () => {
    const css = readFileSync("src/index.css", "utf8");
    const theme = readFileSync("src/lib/provider-theme.ts", "utf8");
    assert.match(css, /\[data-provider="acp"\]\s*\{\s*--provider-accent:\s*#4F5663;\s*--provider-accent-foreground:\s*#FFFFFF;\s*\}/);
    assert.match(css, /:is\(\.dark,\s*\.canvas-chrome-dark\)\s*\[data-provider="acp"\]\s*\{\s*--provider-accent:\s*#A4ABB6;\s*--provider-accent-foreground:\s*#090B0E;\s*\}/);
    assert.match(css, /\.canvas-chrome-light\s*\[data-provider="acp"\]\s*\{\s*--provider-accent:\s*#4F5663;\s*--provider-accent-foreground:\s*#FFFFFF;\s*\}/);
    assert.match(theme, /acp:\s*\{\s*id:\s*"acp",\s*label:\s*"ACP agents"/);
});
