// Run: node --experimental-strip-types --test e2e/ag-ui.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import {
    MAX_AG_UI_TOKEN_NAME_LEN,
    agUiAgentEndpointUrl,
    buildAgUiTokenPayload,
    formatTokenScope,
    formatTokenTimestamp,
    isAgUiUnavailableError,
    openBotAcpCommand,
    agUiTargets,
} from "../src/lib/ag-ui.ts";
import type { AgUiToken, Bot, SessionSummary } from "../src/lib/runtime/types.ts";

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
};
const { RuntimeClient, RuntimeError } = await import("../src/lib/runtime/client.ts");

function makeSession(overrides: Partial<SessionSummary>): SessionSummary {
    return {
        id: "11111111-1111-4111-8111-111111111111",
        provider: "claude",
        title: "Agent",
        state: "running",
        cwd: "/tmp/project",
        cols: 80,
        rows: 24,
        createdAt: "2026-01-01T00:00:00Z",
        startedAt: "2026-01-01T00:00:00Z",
        endedAt: null,
        exitCode: null,
        signal: null,
        pid: 123,
        seq: 1,
        bufferedBytes: 0,
        droppedBytes: 0,
        resumeCount: 0,
        sleepReason: null,
        ...overrides,
    };
}

test("agUiAgentEndpointUrl builds <baseUrl>/v1/ag-ui/agents/<uuid> cleanly", () => {
    assert.equal(
        agUiAgentEndpointUrl("https://runtime.example.com", "abc-123"),
        "https://runtime.example.com/v1/ag-ui/agents/abc-123",
    );
    assert.equal(
        agUiAgentEndpointUrl("https://runtime.example.com///", "abc-123"),
        "https://runtime.example.com/v1/ag-ui/agents/abc-123",
    );
    assert.equal(
        agUiAgentEndpointUrl("http://127.0.0.1:4100/", "id with space"),
        "http://127.0.0.1:4100/v1/ag-ui/agents/id%20with%20space",
    );
    assert.equal(
        agUiAgentEndpointUrl("runtime.example.com", "uuid-1"),
        "https://runtime.example.com/v1/ag-ui/agents/uuid-1",
    );
});

test("openBotAcpCommand fills runtime URL and agent UUID", () => {
    assert.equal(
        openBotAcpCommand("https://runtime.example.com/", "agent-uuid-1"),
        "node /path/floq-acp.mjs --url https://runtime.example.com --agent agent-uuid-1",
    );
    assert.equal(
        openBotAcpCommand("", "<uuid>"),
        "node /path/floq-acp.mjs --url <runtime-url> --agent <uuid>",
    );
});

test("formatTokenScope renders All agents or singular/plural agent counts", () => {
    assert.equal(formatTokenScope(null), "All agents");
    assert.equal(formatTokenScope([]), "0 agents");
    assert.equal(formatTokenScope(["a"]), "1 agent");
    assert.equal(formatTokenScope(["a", "b"]), "2 agents");
});

test("formatTokenTimestamp handles null, invalid, and ISO timestamps", () => {
    assert.equal(formatTokenTimestamp(null, "Never"), "Never");
    assert.equal(formatTokenTimestamp("not-a-date", "Unknown"), "Unknown");
    const formatted = formatTokenTimestamp("2026-06-15T12:30:00Z", "Never");
    assert.notEqual(formatted, "Never");
    assert.ok(formatted.includes("2026"));
});

test("buildAgUiTokenPayload validates name, scope, and selected agent IDs", () => {
    assert.deepEqual(buildAgUiTokenPayload("   ", "all", []), {
        error: "Enter a token name.",
    });
    assert.deepEqual(buildAgUiTokenPayload("bad\nname", "all", []), {
        error: "Token name cannot contain line breaks.",
    });
    assert.ok(buildAgUiTokenPayload("x".repeat(MAX_AG_UI_TOKEN_NAME_LEN + 1), "all", []).error);
    assert.deepEqual(buildAgUiTokenPayload(" OpenBot ", "all", ["ignored"]), {
        input: { name: "OpenBot", agentIds: null },
    });
    assert.deepEqual(buildAgUiTokenPayload("OpenBot", "selected", []), {
        error: "Select at least one agent, or choose All agents.",
    });
    assert.deepEqual(buildAgUiTokenPayload("OpenBot", "selected", ["a1", " a1 ", "a2", ""]), {
        input: { name: "OpenBot", agentIds: ["a1", "a2"] },
    });
});

test("agUiTargets lists each bot once, never its chats, and agents without a bot", () => {
    const bots = [{ id: "nova", name: "Nova", provider: "claude", projectId: null, avatarSeed: "face:1" }, { id: "new", name: "New", provider: "codex", projectId: "p", avatarSeed: "face:2" }] as unknown as Bot[];
    const list = [
        makeSession({ id: "c1", title: "oi", botId: "nova" }),
        makeSession({ id: "c2", title: "later", botId: "nova", startedAt: "2026-02-01T00:00:00Z" }),
        makeSession({ id: "a1", title: "Agent" }),
        makeSession({ id: "s1", provider: "shell" }),
        makeSession({ id: "a2", provider: "codex", archived: true }),
        makeSession({ id: "a3", provider: "opencode", state: "sleeping", botId: "removed-bot" }),
    ];
    const show = (addresses: boolean) => agUiTargets(bots, list, addresses).map((t) => [t.id, t.name]);
    assert.deepEqual(show(true), [["nova", "Nova"], ["new", "New"], ["a1", "Agent"], ["a3", "Agent"]]);
    // An older runtime does not know bot addresses: the latest chat stands in.
    assert.deepEqual(show(false), [["c2", "Nova"], ["a1", "Agent"], ["a3", "Agent"]]);
});

test("isAgUiUnavailableError detects 404 RuntimeError only", () => {
    assert.equal(isAgUiUnavailableError(new RuntimeError(404, "not_found", "Not found")), true);
    assert.equal(isAgUiUnavailableError(new RuntimeError(500, "internal", "Boom")), false);
    assert.equal(isAgUiUnavailableError(new Error("boom")), false);
    assert.equal(isAgUiUnavailableError(null), false);
});

test("RuntimeClient AG-UI methods call the shared contract routes and propagate 404", async () => {
    const realFetch = globalThis.fetch;
    try {
        const calls: Array<{ url: string; method: string; auth: string; body?: string }> = [];
        const sampleToken: AgUiToken = {
            id: "tok-1",
            name: "OpenBot",
            agentIds: null,
            createdAt: "2026-12-16T00:00:00Z",
            lastUsedAt: null,
        };

        globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
            const reqUrl = String(url);
            const method = init?.method ?? "GET";
            const auth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
            const body = typeof init?.body === "string" ? init.body : undefined;
            calls.push({ url: reqUrl, method, auth, body });

            if (method === "GET" && reqUrl.endsWith("/v1/ag-ui/tokens")) {
                return new Response(JSON.stringify({ tokens: [sampleToken] }), {
                    status: 200,
                    headers: { "content-type": "application/json" },
                });
            }
            if (method === "POST" && reqUrl.endsWith("/v1/ag-ui/tokens")) {
                return new Response(JSON.stringify({ token: sampleToken, secret: "flq_agui_secret_123" }), {
                    status: 200,
                    headers: { "content-type": "application/json" },
                });
            }
            if (method === "DELETE" && reqUrl.endsWith("/v1/ag-ui/tokens/tok-1")) {
                return new Response(null, { status: 204 });
            }
            return new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), { status: 404 });
        }) as typeof fetch;

        const client = new RuntimeClient("https://runtime.test", "session-jwt");
        assert.equal(client.agUiAgentEndpointUrl("agent-1"), "https://runtime.test/v1/ag-ui/agents/agent-1");

        const tokens = await client.agUiTokens();
        assert.deepEqual(tokens, [sampleToken]);

        const created = await client.createAgUiToken({ name: "OpenBot", agentIds: null });
        assert.equal(created.secret, "flq_agui_secret_123");
        assert.deepEqual(created.token, sampleToken);

        await client.revokeAgUiToken("tok-1");

        assert.deepEqual(calls, [
            { url: "https://runtime.test/v1/ag-ui/tokens", method: "GET", auth: "Bearer session-jwt", body: undefined },
            { url: "https://runtime.test/v1/ag-ui/tokens", method: "POST", auth: "Bearer session-jwt", body: '{"name":"OpenBot","agentIds":null}' },
            { url: "https://runtime.test/v1/ag-ui/tokens/tok-1", method: "DELETE", auth: "Bearer session-jwt", body: undefined },
        ]);
    } finally {
        globalThis.fetch = realFetch;
    }
});

test("RuntimeClient.agUiTokens throws 404 RuntimeError on older runtimes", async () => {
    const realFetch = globalThis.fetch;
    try {
        globalThis.fetch = (async () =>
            new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), { status: 404 })) as typeof fetch;
        const client = new RuntimeClient("https://runtime.test", "session-jwt");
        await assert.rejects(() => client.agUiTokens(), (err: unknown) => isAgUiUnavailableError(err) && err instanceof RuntimeError);
    } finally {
        globalThis.fetch = realFetch;
    }
});

test("RuntimeClient.agUiAcpScript fetches GET /v1/ag-ui/floq-acp.mjs with auth and throws 404 on older runtimes", async () => {
    const realFetch = globalThis.fetch;
    try {
        let seenUrl = "";
        let seenAuth = "";
        globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
            seenUrl = String(url);
            seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
            if (seenUrl.endsWith("/v1/ag-ui/floq-acp.mjs")) {
                return new Response("console.log('acp');", { status: 200, headers: { "content-type": "text/javascript" } });
            }
            return new Response("Not found", { status: 404 });
        }) as typeof fetch;

        const client = new RuntimeClient("https://runtime.test", "session-jwt");
        const blob = await client.agUiAcpScript();
        assert.equal(seenUrl, "https://runtime.test/v1/ag-ui/floq-acp.mjs");
        assert.equal(seenAuth, "Bearer session-jwt");
        assert.equal(await blob.text(), "console.log('acp');");

        globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 })) as typeof fetch;
        await assert.rejects(() => client.agUiAcpScript(), (err: unknown) => isAgUiUnavailableError(err) && err instanceof RuntimeError);
    } finally {
        globalThis.fetch = realFetch;
    }
});
