export interface CanvasMemoryMeta {
  memoryId?: string | null;
  memoryType?: string | null;
  memoryPinned?: boolean;
  memoryAuthor?: string | null;
  memoryUpdatedAt?: string | null;
}

export function canvasMemoryMetaLabel(note: CanvasMemoryMeta): string | null {
  if (!note.memoryId) return null;
  const parts = [note.memoryType ?? "fact"];
  if (note.memoryPinned) parts.push("pinned");
  parts.push(`by ${note.memoryAuthor || "you"}`);
  if (note.memoryUpdatedAt) {
    const date = new Date(note.memoryUpdatedAt);
    if (Number.isFinite(date.getTime())) parts.push(`updated ${date.toLocaleDateString()}`);
  }
  return parts.join(" · ");
}

export const MEMORY_DISABLED_HINT = "Project memory is disabled on this server; canvas notes are stored locally.";
