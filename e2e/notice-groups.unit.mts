// Run: node --experimental-strip-types --test e2e/notice-groups.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import { findNoticeThread, isNoticeRow, groupNotices, noticeFamily, noticeGroupKey, noticeLevel, splitByDay, type NoticeLike } from "../src/plugins/whatsapp/notice-groups.ts";

const n = (id: string, title: string, at: string, over: Partial<NoticeLike> = {}): NoticeLike => ({ id, kind: "notification", title, createdAt: at, read: false, level: "warning", category: "system", sessionId: null, projectId: null, ...over });

test("title family ignores numbers and percentages", () => {
  assert.equal(noticeFamily("Disk filling up 89.7%"), "disk");
  assert.equal(noticeFamily("Disk almost full"), "disk");
  assert.equal(noticeFamily("  Álbum 12 pronto"), "album");
  assert.equal(noticeFamily("90%"), "");
});

test("disk repeats collapse into one thread, newest last, level of the newest", () => {
  const items = [
    n("n:3", "Disk almost full", "2026-12-18T10:20:00Z", { level: "error" }),
    n("n:2", "Disk filling up", "2026-12-18T10:10:00Z"),
    n("n:1", "Disk filling up", "2026-12-18T10:00:00Z", { read: true }),
  ];
  const { threads, rest } = groupNotices(items);
  assert.equal(rest.length, 0);
  assert.equal(threads.length, 1);
  const t = threads[0]!;
  assert.deepEqual(t.items.map((x) => x.id), ["n:1", "n:2", "n:3"]);
  assert.equal(t.latest.id, "n:3");
  assert.equal(t.count, 3);
  assert.equal(t.unread, 2);
  assert.equal(t.level, "error");
});

test("unrelated notices stay apart", () => {
  const items = [
    n("a", "Disk filling up", "2026-12-18T10:00:00Z"),
    n("b", "Build failed", "2026-12-18T10:01:00Z", { category: "build" }),
    n("c", "Disk almost full", "2026-12-18T10:02:00Z", { category: "cost" }),
    n("d", "Disk filling up", "2026-12-18T10:03:00Z", { sessionId: "s1" }),
  ];
  assert.equal(groupNotices(items).threads.length, 4);
});

test("an explicit tag groups regardless of title and wins over the family", () => {
  const a = n("a", "Backup started", "2026-12-18T10:00:00Z", { tag: "backup" });
  const b = n("b", "Done: 3 files", "2026-12-18T10:05:00Z", { tag: "backup", category: "message" });
  assert.equal(noticeGroupKey(a), noticeGroupKey(b));
  assert.equal(groupNotices([a, b]).threads[0]!.count, 2);
});

test("a lone notice keeps its item id and is found by it", () => {
  const items = [n("n:9", "Backup finished", "2026-12-18T10:00:00Z", { category: "build" })];
  const t = groupNotices(items).threads[0]!;
  assert.equal(t.rowId, "n:9");
  assert.equal(findNoticeThread(items, "n:9")?.count, 1);
  assert.equal(isNoticeRow(items, "n:9"), true);
  assert.equal(isNoticeRow(items, "d:1"), false);
  const many = [n("n:1", "Disk a", "2026-12-18T10:00:00Z"), n("n:2", "Disk b", "2026-12-18T10:05:00Z")];
  assert.equal(findNoticeThread(many, "n:1")?.count, 2);
  assert.equal(isNoticeRow(many, "notice:whatever"), true);
});

test("only notifications group; titles without a word do not", () => {
  const msg = { ...n("m", "Disk", "2026-12-18T10:00:00Z"), kind: "agent-message" };
  assert.equal(noticeGroupKey(msg), null);
  assert.equal(noticeGroupKey(n("x", "42%", "2026-12-18T10:00:00Z")), null);
  const { threads, rest } = groupNotices([msg, n("x", "42%", "2026-12-18T10:00:00Z")]);
  assert.equal(threads.length, 0);
  assert.equal(rest.length, 2);
});

test("threads sort newest first and can be found by row id", () => {
  const items = [n("a", "Disk full", "2026-12-18T10:00:00Z"), n("b", "Build failed", "2026-12-18T11:00:00Z", { category: "build" })];
  const { threads } = groupNotices(items);
  assert.equal(threads[0]!.latest.id, "b");
  assert.equal(findNoticeThread(items, threads[1]!.rowId)?.latest.id, "a");
  assert.equal(findNoticeThread(items, "notice:nope"), null);
});

test("level mapping falls back to info", () => {
  assert.equal(noticeLevel("error"), "error");
  assert.equal(noticeLevel("success"), "success");
  assert.equal(noticeLevel(null), "info");
  assert.equal(noticeLevel("fatal"), "info");
});

test("splitByDay separates days", () => {
  const out = splitByDay([{ createdAt: "2026-12-16T12:00:00" }, { createdAt: "2026-12-16T13:00:00" }, { createdAt: "2026-12-17T09:00:00" }]);
  assert.deepEqual(out.map((g) => g.items.length), [2, 1]);
});
