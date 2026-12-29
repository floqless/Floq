// Run: node --experimental-strip-types --test e2e/inbox.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import {
  agentOfRow, agentRowId, countUnread, groupAgentItems, inboxRows, keepEnded, markItemsRead, searchAgents, unreadIdsOf, upsertInboxItem, waitingRequest, type InboxItem,
} from "../src/components/inbox/inbox-model.ts";

const item = (over: Partial<InboxItem> & { id: string; kind: InboxItem["kind"] }): InboxItem => ({
  title: "Item", body: null, createdAt: "2026-12-16T10:00:00.000Z", read: false, pending: false,
  sessionId: "s1", sessionTitle: "Build agent", projectId: "p1", level: null, category: null, refId: over.id.slice(2), ...over,
});
const at = (hour: number) => `2026-12-16T${String(hour).padStart(2, "0")}:00:00.000Z`;
const ids = (rows: { rowId: string }[]) => rows.map((row) => row.rowId);

test("an agent has one conversation: its messages and the requests that still wait, oldest first", () => {
  const grouped = groupAgentItems([
    item({ id: "m:2", kind: "agent-message", body: "Finished report", createdAt: at(12), sessionTitle: "Builder", provider: "codex" }),
    item({ id: "d:1", kind: "decision", title: "Choose target", createdAt: at(13), pending: true }),
    item({ id: "m:1", kind: "agent-message", createdAt: at(11), read: true }),
    item({ id: "a:closed", kind: "approval", createdAt: at(14) }),
    item({ id: "a:2", kind: "approval", createdAt: at(10), pending: true, sessionId: "s2" }),
    item({ id: "m:3", kind: "agent-message", createdAt: at(14), sessionId: "s3" }),
    item({ id: "n:1", kind: "notification", createdAt: at(15), sessionId: null }),
  ]);
  assert.deepEqual(ids(grouped), ["agent:s1", "agent:s2", "agent:s3"], "what waits for the user comes first");
  assert.deepEqual(grouped[0]!.items.map((x) => x.id), ["m:1", "m:2", "d:1"]);
  assert.deepEqual([grouped[0]!.unread, grouped[0]!.title, grouped[0]!.provider, grouped[0]!.lastAt], [2, "Builder", "codex", at(13)]);
  assert.equal(grouped[2]!.needsYou, false);
});

const mixed = [
  item({ id: "m:1", kind: "agent-message", body: "Migração concluída", sessionTitle: "Deploy", createdAt: at(9) }),
  item({ id: "d:2", kind: "decision", title: "Pick an option", pending: true, sessionId: null, sessionTitle: null, createdAt: at(8) }),
  item({ id: "a:3", kind: "approval", title: "Closed", sessionId: null, sessionTitle: null, createdAt: at(12) }),
  item({ id: "n:4", kind: "notification", title: "Release ready", sessionId: null, sessionTitle: null, createdAt: at(11) }),
];

test("a request that ended does not wait again when an older reading of it comes in", () => {
  const ended = item({ id: "a:1", kind: "approval", status: "granted", read: true });
  const late = item({ id: "a:1", kind: "approval", pending: true, status: "pending" });
  assert.deepEqual(upsertInboxItem([ended], late).map((x) => [x.pending, x.status, x.read]), [[false, "granted", true]]);
  assert.equal(keepEnded([], late).pending, true);
});

test("rows: what waits is on top, then newest first; a closed request has no row", () => {
  assert.deepEqual(ids(inboxRows(mixed, "all")), ["d:2", "n:4", "agent:s1"]);
});

test("filters", () => {
  assert.deepEqual(ids(inboxRows(mixed, "needs-you")), ["d:2"]);
  const waiting = [...mixed, item({ id: "a:9", kind: "approval", pending: true, createdAt: at(7) }), item({ id: "d:9", kind: "decision", pending: true, createdAt: at(6) })];
  assert.deepEqual(ids(inboxRows(waiting, "needs-you")), ["agent:s1", "d:2"]);
  assert.equal(waitingRequest(waiting, "s1")?.id, "d:9", "the oldest one first");
  assert.equal(waitingRequest(mixed, "s1"), null);
});

test("search needs every word and ignores accents and case", () => {
  assert.deepEqual(ids(inboxRows(mixed, "all", "migracao DEPLOY")), ["agent:s1"]);
  assert.deepEqual(inboxRows(mixed, "all", "migracao release"), []);
});

test("search also offers agents that have no row yet", () => {
  const agents = [{ id: "s1", title: "Deploy" }, { id: "z", title: "Deploy José" }, { id: "a", title: "Deploy Alpha" }];
  assert.deepEqual(searchAgents(agents, inboxRows(mixed, "all"), "deploy").map((x) => x.id), ["a", "z"]);
  assert.deepEqual(searchAgents(agents, [], ""), []);
});

test("opening a row reads its unread items only", () => {
  assert.equal(agentOfRow(agentRowId("s1")), "s1");
  assert.equal(agentOfRow("n:4"), null);
  assert.equal(agentOfRow(null), null);
  const items = [...mixed, item({ id: "m:5", kind: "agent-message", read: true })];
  assert.deepEqual(unreadIdsOf(items, "agent:s1"), ["m:1"]);
  assert.deepEqual(unreadIdsOf(items, "n:4"), ["n:4"]);
  assert.deepEqual(unreadIdsOf(items, "gone"), []);
});

test("an update replaces the item, keeps newest first and the limit", () => {
  const base = [item({ id: "d:1", kind: "decision", createdAt: at(10), pending: true }), item({ id: "n:1", kind: "notification", createdAt: at(11) })];
  const next = upsertInboxItem(base, item({ id: "d:1", kind: "decision", createdAt: at(10), read: true }));
  assert.deepEqual(next.map((x) => [x.id, x.pending]), [["n:1", false], ["d:1", false]]);
  assert.deepEqual(upsertInboxItem(next, item({ id: "a:1", kind: "approval", createdAt: at(12) }), 2).map((x) => x.id), ["a:1", "n:1"]);
});

test("read state changes a copy; a closed request is not counted as unread", () => {
  const base = [item({ id: "m:1", kind: "agent-message" }), item({ id: "n:1", kind: "notification" }), item({ id: "d:1", kind: "decision", pending: true }), item({ id: "d:2", kind: "decision" })];
  assert.equal(countUnread(base), 3);
  assert.equal(countUnread(markItemsRead(base, ["m:1"])), 2);
  assert.equal(countUnread(markItemsRead(base, "all")), 0);
  assert.equal(base[0]!.read, false);
});
