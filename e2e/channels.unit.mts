// Run: node --experimental-strip-types --test e2e/channels.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import {
  CHANNELS_UNAVAILABLE_MESSAGE,
  formatChannelActivity,
  groupChannelMessages,
  isChannelsUnavailableError,
  lastChannelSeq,
  mergeChannelMessages,
  normalizeChannelName,
  parseChannelMentions,
  resolveChannelRoute,
  selectableChannelAgents,
  sortChannels,
  validateChannelForm,
} from "../src/lib/channels.ts";
import type { Channel, ChannelMessage, SessionSummary } from "../src/lib/runtime/types.ts";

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

function makeMsg(overrides: Partial<ChannelMessage>): ChannelMessage {
  return {
    id: "m1",
    seq: 1,
    authorKind: "agent",
    authorId: "a1",
    body: "hello",
    mentions: [],
    createdAt: "2026-12-16T10:00:00Z",
    ...overrides,
  };
}

test("parseChannelMentions resolves @Title case-insensitively and @<uuid>, prefers longer titles, ignores emails", () => {
  const members = [
    { id: "11111111-1111-4111-8111-111111111111", title: "Alice" },
    { id: "22222222-2222-4222-8222-222222222222", title: "Alice Dev" },
    { id: "33333333-3333-4333-8333-333333333333", title: "Bob" },
  ];

  assert.deepEqual(
    parseChannelMentions("Hey @alice dev, please check with @BOB and @11111111-1111-4111-8111-111111111111!", members),
    [
      "22222222-2222-4222-8222-222222222222",
      "33333333-3333-4333-8333-333333333333",
      "11111111-1111-4111-8111-111111111111",
    ],
  );

  // Deduplicates repeated mentions and preserves first appearance order.
  assert.deepEqual(
    parseChannelMentions("@Bob and @Alice and @bob again", members),
    ["33333333-3333-4333-8333-333333333333", "11111111-1111-4111-8111-111111111111"],
  );

  // Email addresses and partial word collisions are not matched.
  assert.deepEqual(
    parseChannelMentions("Mail user@bob.com or ping @Alices or @Bobby", members),
    [],
  );

  // Leading punctuation works.
  assert.deepEqual(
    parseChannelMentions("(@alice): review PR", members),
    ["11111111-1111-4111-8111-111111111111"],
  );
});

test("resolveChannelRoute routes to @mentions when present and falls back to owner", () => {
  const members = [
    { id: "owner-1", title: "Lead" },
    { id: "worker-1", title: "Worker" },
  ];
  assert.deepEqual(resolveChannelRoute("Run tests please", "owner-1", members), {
    mode: "owner",
    targetIds: ["owner-1"],
  });
  assert.deepEqual(resolveChannelRoute("@worker run tests please", "owner-1", members), {
    mode: "mentions",
    targetIds: ["worker-1"],
  });
});

test("groupChannelMessages groups consecutive same-author messages within window and keeps system messages separate", () => {
  const msgs: ChannelMessage[] = [
    makeMsg({ id: "m3", seq: 3, authorKind: "agent", authorId: "a1", body: "third", createdAt: "2026-12-16T10:02:00Z" }),
    makeMsg({ id: "m1", seq: 1, authorKind: "user", authorId: null, body: "hi", createdAt: "2026-12-16T10:00:00Z" }),
    makeMsg({ id: "m2", seq: 2, authorKind: "agent", authorId: "a1", body: "second", createdAt: "2026-12-16T10:01:00Z" }),
    makeMsg({ id: "m4", seq: 4, authorKind: "agent", authorId: "a1", body: "later", createdAt: "2026-12-16T10:15:00Z" }),
    makeMsg({ id: "m5", seq: 5, authorKind: "system", authorId: null, body: "Stopped", createdAt: "2026-12-16T10:15:10Z" }),
    makeMsg({ id: "m6", seq: 6, authorKind: "system", authorId: null, body: "Stopped", createdAt: "2026-12-16T10:15:20Z" }),
    makeMsg({ id: "m7", seq: 7, authorKind: "agent", authorId: "a2", body: "other", createdAt: "2026-12-16T10:16:00Z" }),
  ];

  const groups = groupChannelMessages(msgs);
  assert.equal(groups.length, 6);
  assert.equal(groups[0].authorKind, "user");
  assert.deepEqual(groups[0].messages.map((m) => m.id), ["m1"]);

  assert.equal(groups[1].authorKind, "agent");
  assert.equal(groups[1].authorId, "a1");
  assert.deepEqual(groups[1].messages.map((m) => m.id), ["m2", "m3"]);

  // Outside 5-minute window -> new group
  assert.deepEqual(groups[2].messages.map((m) => m.id), ["m4"]);

  // System messages never group together
  assert.equal(groups[3].authorKind, "system");
  assert.deepEqual(groups[3].messages.map((m) => m.id), ["m5"]);
  assert.equal(groups[4].authorKind, "system");
  assert.deepEqual(groups[4].messages.map((m) => m.id), ["m6"]);

  assert.equal(groups[5].authorId, "a2");
});

test("mergeChannelMessages deduplicates by id, preserves reference on no-op, and lastChannelSeq tracks max seq", () => {
  const base = [makeMsg({ id: "m1", seq: 1 }), makeMsg({ id: "m2", seq: 2 })];
  assert.equal(mergeChannelMessages(base, []), base);
  assert.equal(mergeChannelMessages(base, [makeMsg({ id: "m2", seq: 2 })]), base);

  const updated = mergeChannelMessages(base, [makeMsg({ id: "m3", seq: 3, body: "new" })]);
  assert.equal(updated.length, 3);
  assert.equal(lastChannelSeq(updated), 3);
  assert.equal(lastChannelSeq([]), 0);
});

test("selectableChannelAgents filters by project, excludes shell/archived, puts orchestrators first", () => {
  const list = [
    makeSession({ id: "s1", provider: "shell", projectId: "p1" }),
    makeSession({ id: "a1", provider: "claude", projectId: "p1", createdAt: "2026-01-02T00:00:00Z" }),
    makeSession({ id: "a2", provider: "codex", projectId: "p1", role: "orchestrator", createdAt: "2026-01-03T00:00:00Z" }),
    makeSession({ id: "a3", provider: "claude", projectId: "p1", archived: true }),
    makeSession({ id: "a4", provider: "claude", projectId: "p2", createdAt: "2026-01-04T00:00:00Z" }),
  ];
  assert.deepEqual(selectableChannelAgents(list, "p1").map((s) => s.id), ["a2", "a1"]);
  assert.deepEqual(selectableChannelAgents(list, null).map((s) => s.id), ["a2", "a1", "a4"]);
});

test("normalizeChannelName and validateChannelForm enforce contract invariants", () => {
  assert.equal(normalizeChannelName("  #backend "), "backend");
  assert.equal(validateChannelForm({ name: "  ", memberIds: ["a1"], ownerId: "a1" }), "Enter a channel name.");
  assert.equal(validateChannelForm({ name: "team", memberIds: [], ownerId: "" }), "Select at least one agent.");
  assert.equal(
    validateChannelForm({ name: "team", memberIds: ["a1"], ownerId: "a2" }),
    "Choose an owner from the selected members.",
  );
  assert.equal(validateChannelForm({ name: "#team", memberIds: ["a1", "a2"], ownerId: "a1" }), null);
});

test("sortChannels orders active channels before archived and newest activity first", () => {
  const channels: Channel[] = [
    { id: "c1", name: "old", projectId: "p1", ownerId: "a1", memberIds: ["a1"], archived: false, lastMessageAt: "2026-12-16T08:00:00Z", unread: 0 },
    { id: "c2", name: "arch", projectId: "p1", ownerId: "a1", memberIds: ["a1"], archived: true, lastMessageAt: "2026-12-16T12:00:00Z", unread: 0 },
    { id: "c3", name: "fresh", projectId: "p1", ownerId: "a1", memberIds: ["a1"], archived: false, lastMessageAt: "2026-12-16T11:00:00Z", unread: 0 },
  ];
  assert.deepEqual(sortChannels(channels).map((c) => c.id), ["c3", "c1", "c2"]);
});

test("formatChannelActivity and 404 unavailable helper", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  assert.equal(formatChannelActivity(null, now), "");
  assert.equal(formatChannelActivity("2026-12-16T11:59:30Z", now), "now");
  assert.equal(formatChannelActivity("2026-12-16T11:45:00Z", now), "15m");
  assert.equal(formatChannelActivity("2026-12-16T09:00:00Z", now), "3h");

  assert.equal(CHANNELS_UNAVAILABLE_MESSAGE, "Channels need runtime v1.0.72 or newer");
  assert.equal(isChannelsUnavailableError(new RuntimeError(404, "not_found", "Not found")), true);
  assert.equal(isChannelsUnavailableError(new RuntimeError(500, "err", "Boom")), false);
});

test("RuntimeClient channel methods call shared contract REST routes", async () => {
  const realFetch = globalThis.fetch;
  try {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    const sampleChannel: Channel = {
      id: "ch-1",
      name: "general",
      projectId: "proj-1",
      ownerId: "a1",
      memberIds: ["a1", "a2"],
      archived: false,
      lastMessageAt: "2026-12-16T10:00:00Z",
      unread: 0,
    };
    const sampleMessage = makeMsg({ id: "m1", seq: 1, authorKind: "user", authorId: null, body: "hello" });

    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const reqUrl = String(url);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      calls.push({ url: reqUrl, method, body });

      if (method === "GET" && reqUrl.includes("/v1/channels?projectId=proj-1")) {
        return new Response(JSON.stringify({ channels: [sampleChannel] }), { status: 200 });
      }
      if (method === "POST" && reqUrl.endsWith("/v1/channels")) {
        return new Response(JSON.stringify({ channel: sampleChannel }), { status: 200 });
      }
      if (method === "PATCH" && reqUrl.endsWith("/v1/channels/ch-1")) {
        return new Response(JSON.stringify({ channel: { ...sampleChannel, ownerId: "a2" } }), { status: 200 });
      }
      if (method === "GET" && reqUrl.includes("/v1/channels/ch-1/messages")) {
        return new Response(JSON.stringify({ messages: [sampleMessage], working: ["a1"] }), { status: 200 });
      }
      if (method === "POST" && reqUrl.endsWith("/v1/channels/ch-1/messages")) {
        return new Response(JSON.stringify({ message: sampleMessage }), { status: 200 });
      }
      if (method === "POST" && reqUrl.endsWith("/v1/channels/ch-1/stop")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), { status: 404 });
    }) as typeof fetch;

    const client = new RuntimeClient("https://runtime.test", "jwt-1");
    assert.deepEqual(await client.channels("proj-1"), [sampleChannel]);
    assert.deepEqual(
      await client.createChannel({ name: "general", projectId: "proj-1", memberIds: ["a1", "a2"], ownerId: "a1" }),
      sampleChannel,
    );
    assert.equal((await client.updateChannel("ch-1", { ownerId: "a2" })).ownerId, "a2");
    assert.deepEqual(await client.channelMessages("ch-1", { after: 5, limit: 100 }), {
      messages: [sampleMessage],
      working: ["a1"],
    });
    assert.deepEqual(await client.sendChannelMessage("ch-1", "hello"), sampleMessage);
    await client.stopChannel("ch-1");

    assert.deepEqual(calls, [
      { url: "https://runtime.test/v1/channels?projectId=proj-1", method: "GET", body: undefined },
      {
        url: "https://runtime.test/v1/channels",
        method: "POST",
        body: '{"name":"general","projectId":"proj-1","memberIds":["a1","a2"],"ownerId":"a1"}',
      },
      { url: "https://runtime.test/v1/channels/ch-1", method: "PATCH", body: '{"ownerId":"a2"}' },
      { url: "https://runtime.test/v1/channels/ch-1/messages?after=5&limit=100", method: "GET", body: undefined },
      { url: "https://runtime.test/v1/channels/ch-1/messages", method: "POST", body: '{"body":"hello"}' },
      { url: "https://runtime.test/v1/channels/ch-1/stop", method: "POST", body: "{}" },
    ]);
  } finally {
    globalThis.fetch = realFetch;
  }
});
