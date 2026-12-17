/** Reconcile a successful note snapshot while preserving unchanged node identities. */
export function mergeNoteNodes<TNote extends { id: string }, TNode extends { data: { note: TNote } }>(
  current: readonly TNode[],
  incoming: readonly TNote[],
  makeNode: (note: TNote) => TNode,
  isSame: (before: TNote, after: TNote) => boolean,
): TNode[] {
  const byId = new Map(current.map((node) => [node.data.note.id, node]));
  return incoming.map((note) => {
    const existing = byId.get(note.id);
    return existing && isSame(existing.data.note, note) ? existing : existing ? { ...existing, data: { ...existing.data, note } } : makeNode(note);
  });
}
