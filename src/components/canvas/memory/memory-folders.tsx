import { useMemo, useState } from "react";
import { IconChevronRight, IconFolder, IconFolderOpen, IconPin } from "@/components/icons";
import { dateParts } from "@/lib/memory-dates";
import { groupMemories, type GEdge } from "@/lib/memory-groups";
import type { Memory } from "@/lib/runtime/types";
import { titleOf, TYPE_META, typeInk } from "./memory-meta";

interface Props {
  items: Memory[];
  /** Links between them: what makes the topics. */
  edges: GEdge[];
  openId: string | null;
  /** Searching or filtering: what is left is shown without a click. */
  filtering: boolean;
  onOpen: (id: string) => void;
  projectNames?: ReadonlyMap<string, string>;
}

/** The same areas as on the map, as folders: projects when several are shown, topics in one. */
export function MemoryFolders({ items, edges, openId, filtering, onOpen, projectNames }: Props) {
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const byId = useMemo(() => new Map(items.map((m) => [m.id, m])), [items]);
  const folders = useMemo(() => groupMemories(
    items.map((m) => ({ id: m.id, type: m.type, title: m.title, text: m.text, author: m.author, project: m.scope === "user" ? null : projectNames?.get(m.projectId ?? "") ?? null })),
    edges.filter((e) => byId.has(e.source) && byId.has(e.target)), projectNames ? "project" : "topic"), [items, edges, byId, projectNames]);
  return (
    <ul aria-label="Folders" data-testid="memory-folders" className="mem-list mem-pane min-h-0 flex-1 overflow-y-auto rounded-xl px-2 pt-2 pb-6">
      {folders.map((f, i) => {
        const first = filtering || i === 0, open = toggled.has(f.key) !== first, Icon = open ? IconFolderOpen : IconFolder;
        return (
          <li key={f.key}>
            <button type="button" className="mem-folder" aria-expanded={open} onClick={() => setToggled((prev) => { const next = new Set(prev); if (!next.delete(f.key)) next.add(f.key); return next; })}>
              <IconChevronRight aria-hidden className="mem-folder-arrow" /><Icon aria-hidden /><span className="truncate">{f.label}</span><span className="mem-folder-count">{f.members.length}</span>
            </button>
            {open && (
              <ul aria-label={f.label} className="mem-folder-items">
                {f.members.map((id) => {
                  const m = byId.get(id)!, TypeIcon = (TYPE_META[m.type] ?? TYPE_META.fact).icon, when = dateParts(m.updatedAt);
                  return (
                    <li key={id}>
                      <button type="button" className="mem-folder" data-id={id} aria-current={id === openId || undefined} onClick={() => onOpen(id)}>
                        <TypeIcon aria-hidden style={{ color: typeInk(m.type) }} /><span className={`truncate ${m.invalidatedAt !== null ? "text-muted-foreground line-through" : ""}`}>{titleOf(m)}</span>
                        {m.pinned && <IconPin aria-label="Pinned" className="size-3.5! text-muted-foreground" />}
                        <time className="mem-folder-count" dateTime={when.iso} title={when.valid ? `Updated ${when.absolute}` : "Update time unknown"}>{when.relative}</time>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
