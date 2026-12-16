export interface WorkspaceFileTargetEntry {
  path: string;
  type: "file" | "dir";
}

/** Resolve an explicit action target, or the toolbar's cursor/selection target. */
export function workspaceFileCreateTarget<T extends WorkspaceFileTargetEntry>(
  anchor: T | null | undefined,
  cursorPath: string | null,
  selectedPath: string | null,
  entries: readonly T[],
): T | null {
  if (anchor) return anchor;
  const path = cursorPath ?? selectedPath;
  return path ? entries.find((entry) => entry.path === path) ?? null : null;
}

/** Resolve the directory that should receive a new item. */
export function workspaceFileCreateParent(item: WorkspaceFileTargetEntry | null | undefined, fallbackPath: string): string {
  if (!item) return fallbackPath;
  if (item.type === "dir") return item.path;
  const separator = item.path.indexOf("\n");
  const prefix = separator < 0 ? "" : item.path.slice(0, separator + 1);
  const rel = separator < 0 ? item.path : item.path.slice(separator + 1);
  const lastSlash = rel.lastIndexOf("/");
  return `${prefix}${lastSlash < 0 ? "" : rel.slice(0, lastSlash)}`;
}
