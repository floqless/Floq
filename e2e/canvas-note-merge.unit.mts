import test from "node:test";
import assert from "node:assert/strict";
import { mergeNoteNodes } from "../src/lib/canvas-note-merge.ts";

type Note = { id: string; revision: number; linkedSessionIds: string[] };
type Node = { id: string; data: { note: Note } };
const nodeFor = (note: Note): Node => ({ id: `note:${note.id}`, data: { note } });
const same = (a: Note, b: Note) => a.revision === b.revision && a.linkedSessionIds.join("|") === b.linkedSessionIds.join("|");

test("large note snapshots retain stable nodes and linked-wire endpoints", () => {
  const notes: Note[] = Array.from({ length: 60 }, (_, i) => ({
    id: `n${i}`,
    revision: 1,
    linkedSessionIds: Array.from({ length: i < 40 ? 2 : 1 }, (_, j) => `agent${i + j}`),
  }));
  const first = mergeNoteNodes([], notes, nodeFor, same);
  const wires = first.flatMap(({ data: { note } }) => note.linkedSessionIds.map((sessionId) => ({
    id: `notelink:${note.id}:${sessionId}`,
    source: `note:${note.id}`,
    target: sessionId,
  })));
  assert.equal(wires.length, 100);

  const next = mergeNoteNodes(first, notes.map((note) => ({ ...note, linkedSessionIds: [...note.linkedSessionIds] })), nodeFor, same);
  assert.equal(next.length, 60);
  assert.equal(next.filter((node, i) => node === first[i]).length, 60);
  assert.deepEqual(next.flatMap(({ data: { note } }) => note.linkedSessionIds.map((sessionId) => `notelink:${note.id}:${sessionId}`)), wires.map(({ id }) => id));
});

test("changed note content updates its existing node without changing its key", () => {
  const before = nodeFor({ id: "n1", revision: 1, linkedSessionIds: ["agent1"] });
  const [after] = mergeNoteNodes([before], [{ id: "n1", revision: 2, linkedSessionIds: ["agent1", "agent2"] }], nodeFor, same);
  assert.equal(after.id, before.id);
  assert.notEqual(after, before);
  assert.equal(after.data.note.revision, 2);
});
