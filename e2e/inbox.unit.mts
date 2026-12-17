// Run: node --experimental-strip-types --test e2e/inbox.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import {
  countFloqUnread,
  countTotalInboxUnread,
  countUnreadBySource,
  countWhatsAppUnread,
  groupAgentInboxItems,
  filterFloqItems,
  groupInboxSearchResults,
  isFloqItemId,
  markItemsRead,
  mergeInboxRows,
  sourceOfKind,
  upsertInboxItem,
  type ChatRowLike,
  type InboxItem,
} from "../src/plugins/whatsapp/inbox-model.ts";

const chat = (over: Partial<ChatRowLike> & { chatId: string }): ChatRowLike => ({
  kind: "user",
  name: "Marina",
  phone: "5511999990000",
  lastBody: "Oi",
  lastAt: "2026-12-16T10:00:00.000Z",
  unread: 0,
  ...over,
});

const item = (over: Partial<InboxItem> & { id: string; kind: InboxItem["kind"] }): InboxItem => ({
  title: "Item",
  body: null,
  createdAt: "2026-12-16T10:00:00.000Z",
  read: false,
  pending: false,
  sessionId: "s1",
  sessionTitle: "Build agent",
  projectId: "p1",
  level: null,
  category: null,
  refId: over.id.slice(2),
  ...over,
});

test("sourceOfKind maps all four InboxItem kinds to segmented source filters", () => {
  assert.equal(sourceOfKind("agent-message"), "agents");
  assert.equal(sourceOfKind("decision"), "decisions");
  assert.equal(sourceOfKind("approval"), "decisions");
  assert.equal(sourceOfKind("notification"), "notifications");
});

test("groupAgentInboxItems makes one newest row per agent, counts unread, and keeps pending requests inline", () => {
  const grouped = groupAgentInboxItems([
    item({ id: "m:2", kind: "agent-message", title: "Agent done", body: "Finished report", createdAt: "2026-12-16T12:00:00.000Z", read: false, sessionId: "s1", sessionTitle: "Builder", provider: "codex" }),
    item({ id: "d:1", kind: "decision", title: "Choose target", createdAt: "2026-12-16T13:00:00.000Z", pending: true, read: false, sessionId: "s1" }),
    item({ id: "m:1", kind: "agent-message", title: "Agent blocked", body: "Need help", createdAt: "2026-12-16T11:00:00.000Z", read: true, sessionId: "s1" }),
    item({ id: "a:closed", kind: "approval", title: "Closed action", createdAt: "2026-12-16T14:00:00.000Z", pending: false, sessionId: "s1" }),
    item({ id: "a:2", kind: "approval", title: "Restart service", createdAt: "2026-12-16T10:00:00.000Z", pending: true, sessionId: "s2", sessionTitle: "Ops" }),
    item({ id: "m:3", kind: "agent-message", title: "Agent done", body: "Newest report", createdAt: "2026-12-16T14:00:00.000Z", pending: false, sessionId: "s3", sessionTitle: "Newest agent" }),
    item({ id: "n:1", kind: "notification", title: "Outside", createdAt: "2026-12-16T15:00:00.000Z", sessionId: null, sessionTitle: null }),
  ]);

  assert.deepEqual(grouped.map((chat) => chat.rowId), ["agent:s1", "agent:s2", "agent:s3"]);
  assert.equal(grouped[0].unread, 2);
  assert.equal(grouped[0].lastAt, "2026-12-16T13:00:00.000Z");
  assert.equal(grouped[0].provider, "codex");
  assert.deepEqual(grouped[0].items.map((entry) => entry.id), ["m:1", "m:2", "d:1"]);
  assert.deepEqual(grouped[1].items.map((entry) => entry.id), ["a:2"]);
  assert.equal(grouped[2].needsYou, false);
});

test("sessionless pending requests stay separate and resolved requests never become rows", () => {
  const rows = mergeInboxRows([], [
    item({ id: "d:standalone", kind: "decision", title: "Pick an option", sessionId: null, sessionTitle: null, pending: true }),
    item({ id: "a:closed", kind: "approval", title: "Finished approval", sessionId: null, sessionTitle: null, pending: false }),
    item({ id: "n:note", kind: "notification", title: "Build complete", sessionId: null, sessionTitle: null }),
  ], { source: "all" });
  assert.deepEqual(rows.map((row) => row.rowId), ["n:note", "d:standalone"]);
});

test("isFloqItemId identifies prefixed Floq ids and never matches WhatsApp JIDs", () => {
  for (const id of ["n:123", "d:abc", "a:01J", "m:42"]) assert.equal(isFloqItemId(id), true, id);
  for (const jid of ["5511987654321@c.us", "12036304@g.us", "19384@lid"]) assert.equal(isFloqItemId(jid), false, jid);
});

test("mergeInboxRows sorts unified All rows strictly newest-first across WhatsApp and Floq", () => {
  const chats = [
    chat({ chatId: "1@c.us", name: "Older Pinned", lastAt: "2026-12-16T08:00:00.000Z", pinned: true, unread: 1 }),
    chat({ chatId: "2@c.us", name: "Recent Chat", lastAt: "2026-12-16T12:00:00.000Z", unread: 2 }),
  ];
  const floq = [
    item({ id: "d:1", kind: "decision", title: "Pick DB", createdAt: "2026-12-16T13:00:00.000Z", pending: true }),
    item({ id: "m:2", kind: "agent-message", title: "Done", createdAt: "2026-12-16T11:00:00.000Z" }),
    item({ id: "n:3", kind: "notification", title: "Build failed", createdAt: "2026-12-16T09:00:00.000Z", level: "error" }),
  ];
  const merged = mergeInboxRows(chats, floq, { source: "all" });
  assert.deepEqual(
    merged.map((r) => r.rowId),
    ["agent:s1", "2@c.us", "n:3", "1@c.us"],
  );
});

test("mergeInboxRows keeps WhatsApp pinned-first sort when source is whatsapp or Floq is empty", () => {
  const chats = [
    chat({ chatId: "1@c.us", name: "Older Pinned", lastAt: "2026-12-16T08:00:00.000Z", pinned: true }),
    chat({ chatId: "2@c.us", name: "Recent Chat", lastAt: "2026-12-16T12:00:00.000Z" }),
  ];
  const floq = [item({ id: "n:1", kind: "notification", createdAt: "2026-12-16T13:00:00.000Z" })];

  assert.deepEqual(
    mergeInboxRows(chats, floq, { source: "whatsapp" }).map((r) => r.rowId),
    ["1@c.us", "2@c.us"],
  );
  assert.deepEqual(
    mergeInboxRows(chats, [], { source: "all" }).map((r) => r.rowId),
    ["1@c.us", "2@c.us"],
  );
});

test("mergeInboxRows filters by source, WhatsApp sub-filters, archived, and accent-insensitive query", () => {
  const chats = [
    chat({ chatId: "u@c.us", kind: "user", name: "José", lastBody: "Olá", unread: 1 }),
    chat({ chatId: "g@g.us", kind: "group", name: "Produção", lastBody: "Pronto", unread: 0 }),
  ];
  const floq = [
    item({ id: "m:1", kind: "agent-message", title: "Agent done", body: "Migração concluída", sessionTitle: "Deploy", createdAt: "2026-12-16T10:04:00.000Z" }),
    item({ id: "d:2", kind: "decision", title: "Choose deploy target", pending: true, createdAt: "2026-12-16T10:03:00.000Z" }),
    item({ id: "a:3", kind: "approval", title: "git push origin main", pending: true, createdAt: "2026-12-16T10:02:00.000Z" }),
    item({ id: "n:4", kind: "notification", title: "Release ready", level: "success", createdAt: "2026-12-16T10:01:00.000Z" }),
  ];

  assert.deepEqual(mergeInboxRows(chats, floq, { source: "agents" }).map((r) => r.rowId), ["agent:s1"]);
  assert.deepEqual(mergeInboxRows(chats, floq, { source: "decisions" }).map((r) => r.rowId), ["agent:s1"]);
  assert.deepEqual(mergeInboxRows(chats, floq, { source: "notifications" }).map((r) => r.rowId), ["n:4"]);
  assert.deepEqual(mergeInboxRows(chats, floq, { source: "whatsapp", waFilter: "unread" }).map((r) => r.rowId), ["u@c.us"]);
  assert.deepEqual(mergeInboxRows(chats, floq, { source: "whatsapp", waFilter: "groups" }).map((r) => r.rowId), ["g@g.us"]);
  assert.deepEqual(mergeInboxRows(chats, floq, { source: "all", query: "migracao" }).map((r) => r.rowId), ["agent:s1"]);
  assert.deepEqual(mergeInboxRows(chats, floq, { source: "all", query: "jose" }).map((r) => r.rowId), ["u@c.us"]);
  assert.deepEqual(mergeInboxRows(chats, floq, { source: "all", showArchived: true }).map((r) => r.rowId), ["u@c.us", "g@g.us"]);
});

test("filterFloqItems matches across title, body, sessionTitle, and category", () => {
  const floq = [
    item({ id: "n:1", kind: "notification", title: "Limit warning", body: "90% quota", category: "cost", sessionTitle: null }),
    item({ id: "m:2", kind: "agent-message", title: "Agent question", body: "Continue?", sessionTitle: "Auth refactor" }),
  ];
  assert.deepEqual(filterFloqItems(floq, "all", "cost quota").map((x) => x.id), ["n:1"]);
  assert.deepEqual(filterFloqItems(floq, "agents", "auth").map((x) => x.id), ["m:2"]);
  assert.deepEqual(filterFloqItems(floq, "whatsapp", "").map((x) => x.id), []);
});

test("groupInboxSearchResults keeps existing rows first, sorts agent and contact matches, and excludes duplicate chats", () => {
  const existing = [
    { source: "whatsapp", rowId: "chat-1", chat: { chatId: "chat-1" }, label: "existing" },
    { source: "agent", rowId: "agent:has-inbox", label: "existing agent" },
  ];
  const agents = [
    { id: "z", title: "Deploy José", provider: "codex" as const, projectId: "p2", state: "sleeping" },
    { id: "has-inbox", title: "Deploy Has Inbox", provider: "claude" as const, projectId: "p1", state: "running" },
    { id: "a", title: "Deploy Alpha", provider: "opencode" as const, projectId: null, state: "exited" },
  ];
  const contacts = [
    { chatId: "c2", name: "José Silva", phone: "5511990000002" },
    { chatId: "c3", name: "Josefina Rocha", phone: "5511990000003" },
    { chatId: "chat-1", name: "José Existing", phone: "5511990000001" },
    { chatId: "c1", name: "Joana", phone: "5511990000003" },
  ];
  const all = groupInboxSearchResults(existing, agents, contacts, "jose", "all");
  assert.deepEqual(all.chats.map((row) => row.label), ["existing", "existing agent"]);
  assert.deepEqual(all.agents.map((agent) => agent.id), ["z"]);
  assert.deepEqual(all.contacts.map((contact) => contact.chatId), ["c2", "c3"]);
  assert.deepEqual(groupInboxSearchResults(existing, agents, contacts, "deploy", "all").agents.map((agent) => agent.id), ["a", "z"]);

  assert.deepEqual(groupInboxSearchResults(existing, agents, contacts, "jose", "agents").agents.map((agent) => agent.id), ["z"]);
  assert.deepEqual(groupInboxSearchResults(existing, agents, contacts, "jose", "agents").contacts, []);
  assert.deepEqual(groupInboxSearchResults(existing, agents, contacts, "jose", "whatsapp").agents, []);
  assert.deepEqual(groupInboxSearchResults(existing, agents, contacts, "", "all"), { chats: [], agents: [], contacts: [] });
});

test("groupInboxSearchResults matches contact phone and agent title accent insensitively", () => {
  const result = groupInboxSearchResults([], [
    { id: "agent-1", title: "Construção", provider: "claude", projectId: null, state: "closed" },
  ], [
    { chatId: "phone", name: null, phone: "+55 (11) 99999-1234" },
  ], "+55 (11) 99999-1234", "whatsapp");
  assert.deepEqual(result.contacts.map((contact) => contact.chatId), ["phone"]);
  assert.equal(groupInboxSearchResults([], [{ id: "agent-1", title: "Construção", provider: "claude", projectId: null, state: "closed" }], [], "construcao", "agents").agents[0]?.id, "agent-1");
});

test("upsertInboxItem replaces existing item by id and keeps newest-first order", () => {
  const base = [
    item({ id: "d:1", kind: "decision", createdAt: "2026-12-16T10:00:00.000Z", pending: true, read: false }),
    item({ id: "n:1", kind: "notification", createdAt: "2026-12-16T11:00:00.000Z", read: false }),
  ];
  const updated = upsertInboxItem(base, item({ id: "d:1", kind: "decision", createdAt: "2026-12-16T10:00:00.000Z", pending: false, read: true }));
  assert.equal(updated.length, 2);
  assert.equal(updated[0].id, "n:1");
  assert.equal(updated[1].pending, false);
  assert.equal(updated[1].read, true);

  const added = upsertInboxItem(updated, item({ id: "a:1", kind: "approval", createdAt: "2026-12-16T12:00:00.000Z", pending: true }));
  assert.deepEqual(added.map((x) => x.id), ["a:1", "n:1", "d:1"]);
});

test("markItemsRead marks specific ids or all items read immutably", () => {
  const base = [
    item({ id: "m:1", kind: "agent-message", read: false }),
    item({ id: "n:1", kind: "notification", read: false }),
  ];
  const one = markItemsRead(base, ["m:1"]);
  assert.equal(one[0].read, true);
  assert.equal(one[1].read, false);
  assert.equal(base[0].read, false);

  const all = markItemsRead(one, "all");
  assert.equal(all.every((x) => x.read), true);
});

test("unread helpers count WhatsApp (excluding muted) + Floq + other accounts accurately", () => {
  const chats = [
    chat({ chatId: "1@c.us", unread: 5, muted: false }),
    chat({ chatId: "2@c.us", unread: 0, markedUnread: true, muted: false }),
    chat({ chatId: "3@c.us", unread: 4, muted: true }),
    chat({ chatId: "4@c.us", unread: 0 }),
  ];
  const floq = [
    item({ id: "m:1", kind: "agent-message", read: false }),
    item({ id: "d:1", kind: "decision", read: false, pending: true }),
    item({ id: "a:1", kind: "approval", read: true }),
    item({ id: "n:1", kind: "notification", read: false }),
    item({ id: "d:closed", kind: "decision", read: false, pending: false }),
  ];

  assert.equal(countWhatsAppUnread(chats), 2);
  assert.equal(countFloqUnread(floq), 3);
  assert.equal(countTotalInboxUnread(chats, floq, 1), 6);
  assert.deepEqual(countUnreadBySource(chats, floq), {
    all: 5,
    whatsapp: 2,
    agents: 1,
    decisions: 1,
    notifications: 1,
  });
});
