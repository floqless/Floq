// Run: node --experimental-strip-types --test e2e/channels-threads.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildTimeline,
  defaultChannelFor,
  groupThreadsByStatus,
  isThreadOverdue,
  isThreadScheduled,
  mainTimelineMessages,
  mergeChannelMessages,
  newThreadTarget,
  reactionChips,
  resolveThreadRoute,
  routineLastStatusLabel,
  routineSummary,
  routineThreadTitle,
  sortThreads,
  threadMovePatch,
  threadMovePatches,
  toggleReaction,
} from "../src/lib/channels.ts";
import type { Channel, ChannelMessage, ChannelThreadInfo } from "../src/lib/runtime/types.ts";

function thread(over: Partial<ChannelThreadInfo> & { id: string }): ChannelThreadInfo {
  return {
    channelId: "c1", title: over.id, status: "open", priority: "normal", assigneeId: null, dueAt: null, runAt: null, routineId: null,
    createdBy: "user", createdAt: "2026-12-16T10:00:00.000Z", updatedAt: "2026-12-16T10:00:00.000Z", completedAt: null, lastMessageAt: null, messageCount: 1, ...over,
  };
}
function message(seq: number, over: Partial<ChannelMessage> = {}): ChannelMessage {
  return { id: `m${seq}`, seq, authorKind: "user", authorId: null, body: `body ${seq}`, mentions: [], createdAt: `2026-12-16T10:0${seq}:00.000Z`, ...over };
}
const channel = (over: Partial<Channel> & { id: string }): Channel => ({
  name: over.id, projectId: "p1", ownerId: null, memberIds: [], archived: false, lastMessageAt: null, unread: 0, ...over,
});

test("thread grouping: columns by status, cancelled stays off the board", () => {
  const groups = groupThreadsByStatus([
    thread({ id: "a", status: "open" }), thread({ id: "b", status: "in_progress" }), thread({ id: "c", status: "done" }),
    thread({ id: "d", status: "blocked" }), thread({ id: "e", status: "cancelled" }),
  ]);
  assert.deepEqual(Object.keys(groups), ["open", "in_progress", "blocked", "done"]);
  assert.deepEqual(groups.open.map((t) => t.id), ["a"]);
  assert.deepEqual(groups.blocked.map((t) => t.id), ["d"]);
  assert.equal(Object.values(groups).flat().some((t) => t.id === "e"), false);
});

test("board ordering: position first, then priority, then age; unpositioned threads go last", () => {
  const sorted = sortThreads([
    thread({ id: "late", createdAt: "2026-12-16T12:00:00.000Z" }),
    thread({ id: "urgent", priority: "urgent", createdAt: "2026-12-16T13:00:00.000Z" }),
    thread({ id: "second", position: 2 }),
    thread({ id: "first", position: 1 }),
    thread({ id: "early", createdAt: "2026-12-16T09:00:00.000Z" }),
  ]);
  assert.deepEqual(sorted.map((t) => t.id), ["first", "second", "urgent", "early", "late"]);
});

test("drop position: between neighbours, at the ends and into an empty column", () => {
  const all = [
    thread({ id: "a", position: 1 }), thread({ id: "b", position: 2 }), thread({ id: "c", position: 4 }),
    thread({ id: "x", status: "in_progress", position: 9 }),
  ];
  assert.deepEqual(threadMovePatch(all, { id: "x" }, "open", 1), { status: "open", position: 1.5 });
  assert.deepEqual(threadMovePatch(all, { id: "x" }, "open", 0), { status: "open", position: 0 });
  assert.deepEqual(threadMovePatch(all, { id: "x" }, "open"), { status: "open", position: 5 });
  assert.deepEqual(threadMovePatch(all, { id: "x" }, "blocked", 0), { status: "blocked", position: 1 });
  // Moving inside a column ignores the moved card itself.
  assert.deepEqual(threadMovePatch(all, { id: "a" }, "open", 2), { status: "open", position: 5 });
  assert.deepEqual(threadMovePatch(all, { id: "c" }, "open", 99), { status: "open", position: 3 });
});

test("all-threads drop keeps placement between equal-position cards from different channels", () => {
  const all = [
    thread({ id: "left", channelId: "c1", position: 1, createdAt: "2026-12-16T09:00:00.000Z" }),
    thread({ id: "right", channelId: "c2", position: 1, createdAt: "2026-12-16T11:00:00.000Z" }),
    thread({ id: "moving", channelId: "c3", status: "in_progress", position: 1 }),
  ];
  assert.deepEqual(threadMovePatches(all, { id: "moving" }, "open", 1), [
    { threadId: "left", channelId: "c1", status: "open", position: 0 },
    { threadId: "moving", channelId: "c3", status: "open", position: 1 },
    { threadId: "right", channelId: "c2", status: "open", position: 2 },
  ]);
});

test("reactions: toggling adds and removes the user without touching others or mutating the input", () => {
  const before = { "👍": ["agent-1"] };
  const added = toggleReaction(before, "👍");
  assert.deepEqual(added, { "👍": ["agent-1", "user"] });
  assert.deepEqual(before, { "👍": ["agent-1"] });
  const removed = toggleReaction(added, "👍");
  assert.deepEqual(removed, { "👍": ["agent-1"] });
  assert.deepEqual(toggleReaction({ "✅": ["user"] }, "✅"), {});
  assert.deepEqual(toggleReaction(undefined, "👀"), { "👀": ["user"] });
});

test("reaction chips count authors and flag the user's own", () => {
  assert.deepEqual(reactionChips({ "👍": ["user", "a1"], "✅": ["a2"], "👀": [] }).map(({ emoji, count, mine }) => ({ emoji, count, mine })), [
    { emoji: "👍", count: 2, mine: true },
    { emoji: "✅", count: 1, mine: false },
  ]);
  assert.deepEqual(reactionChips(undefined), []);
});

test("merging messages picks up a changed reaction on an old message", () => {
  const a = message(1);
  const merged = mergeChannelMessages([a], [{ ...a, reactions: { "👍": ["user"] } }]);
  assert.notEqual(merged, undefined);
  assert.deepEqual(merged[0].reactions, { "👍": ["user"] });
  const same = [a];
  assert.equal(mergeChannelMessages(same, [{ ...a }]), same);
});

test("main timeline holds only messages without a thread", () => {
  const messages = [message(1), message(2, { threadId: "t1" }), message(3, { threadId: null })];
  assert.deepEqual(mainTimelineMessages(messages).map((m) => m.id), ["m1", "m3"]);
});

test("timeline: a thread preview appears where the thread started and splits message groups", () => {
  const messages = [message(1), message(2), message(4), message(5, { threadId: "t1" })];
  const t = thread({ id: "t1", createdAt: "2026-12-16T10:03:00.000Z" });
  const items = buildTimeline(messages, [t]);
  assert.deepEqual(items.map((i) => (i.kind === "thread" ? `thread:${i.thread.id}` : `group:${i.group.messages.map((m) => m.seq).join(",")}`)), ["group:1,2", "thread:t1", "group:4"]);
  // Threads older than every message come first; later ones last.
  const early = thread({ id: "early", createdAt: "2026-12-16T09:00:00.000Z" });
  const late = thread({ id: "late", createdAt: "2026-12-16T11:00:00.000Z" });
  const around = buildTimeline([message(1)], [late, early]);
  assert.deepEqual(around.map((i) => i.kind), ["thread", "group", "thread"]);
  assert.deepEqual(buildTimeline([], []), []);
});

test("thread routing: mentions, then assignee, then owner, else nobody", () => {
  const members = [{ id: "a1", title: "Ada" }, { id: "b2", title: "Bo" }];
  assert.deepEqual(resolveThreadRoute("@Bo please look", "a1", "a1", members), { mode: "mentions", targetIds: ["b2"] });
  assert.deepEqual(resolveThreadRoute("please look", "b2", "a1", members), { mode: "assignee", targetIds: ["b2"] });
  assert.deepEqual(resolveThreadRoute("please look", null, "a1", members), { mode: "owner", targetIds: ["a1"] });
  assert.deepEqual(resolveThreadRoute("please look", null, null, members), { mode: "none", targetIds: [] });
});

test("thread dates: scheduled while waiting for run_at, overdue only while open work", () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  assert.equal(isThreadScheduled({ status: "open", runAt: "2026-12-17T09:00:00.000Z" }, now), true);
  assert.equal(isThreadScheduled({ status: "in_progress", runAt: "2026-12-17T09:00:00.000Z" }, now), false);
  assert.equal(isThreadScheduled({ status: "open", runAt: "2026-12-15T09:00:00.000Z" }, now), false);
  assert.equal(isThreadOverdue({ status: "open", dueAt: "2026-12-15T09:00:00.000Z" }, now), true);
  assert.equal(isThreadOverdue({ status: "done", dueAt: "2026-12-15T09:00:00.000Z" }, now), false);
});

test("default channel: the flagged one in the project, never an archived one", () => {
  const list = [
    channel({ id: "a", projectId: "p1" }),
    channel({ id: "b", projectId: "p1", isDefault: true, archived: true }),
    channel({ id: "c", projectId: "p2", isDefault: true }),
    channel({ id: "d", projectId: "p1", isDefault: true }),
  ];
  assert.equal(defaultChannelFor(list, "p1")?.id, "d");
  assert.equal(defaultChannelFor(list, "p2")?.id, "c");
  assert.equal(defaultChannelFor(list, "p3"), null);
  assert.equal(defaultChannelFor(list, null)?.id, "c");
});

test("palette quick add prefers the project default over the open channel", () => {
  const current = channel({ id: "current" });
  const defaultChannel = channel({ id: "default", isDefault: true });
  const list = [current, defaultChannel];
  assert.equal(newThreadTarget(list, "p1", current, "palette"), defaultChannel.id);
  assert.equal(newThreadTarget(list, "p1", current, "view"), current.id);
  assert.equal(newThreadTarget([current], "p1", current, "palette"), current.id);
  assert.equal(newThreadTarget([], "p1", null, "palette"), null);
});

test("schedule summary for routines reads as a sentence", () => {
  assert.equal(
    routineSummary({ schedule: { kind: "recurring", freq: "monthly", interval: 1, monthDay: 19, time: "09:00", timezone: "America/Sao_Paulo", startDate: "2026-11-18" } }),
    "Every month on day 19 at 09:00 (America/Sao_Paulo), from Nov 18, 2026",
  );
  assert.equal(
    routineSummary({ schedule: { kind: "recurring", freq: "weekly", interval: 2, weekdays: [1, 3], time: "08:30", timezone: "UTC", startDate: "2026-12-01", count: 5 } }),
    "Every 2 weeks on Mon, Wed at 08:30 (UTC), from Dec 1, 2026, 5 times in total",
  );
  assert.match(routineSummary({ schedule: { kind: "once", at: "2026-12-20T12:00:00.000Z" } }), /^Once on Dec 20, 2026 at /);
});

test("routine status copy and generated thread title", () => {
  assert.equal(routineLastStatusLabel(null), "Never ran");
  assert.equal(routineLastStatusLabel("ok"), "Last run started a thread");
  assert.equal(routineLastStatusLabel("error: agent offline"), "Error: agent offline");
  assert.equal(routineThreadTitle("Billing report", new Date(2026, 11, 16)), "Billing report - 2026-12-16");
  assert.equal(routineThreadTitle("  ", new Date(2026, 11, 3)), "Routine - 2026-12-03");
});
