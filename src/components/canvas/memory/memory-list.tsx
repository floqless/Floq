import { memo, useEffect, useRef } from "react";
import { IconNote, IconPin, IconWorld } from "@/components/icons";
import { dateParts } from "@/lib/memory-dates";
import type { Memory } from "@/lib/runtime/types";
import { bodyOf, titleOf, TYPE_META, typeColor, typeInk } from "./memory-meta";

interface RowProps { m: Memory; active: boolean; open: boolean; score: boolean; reduceMotion: boolean; onOpen: (id: string) => void; onPlace?: (id: string) => void; project?: string }

const Row = memo(function Row({ m, active, open, score, reduceMotion, onOpen, onPlace, project }: RowProps) {
  const invalid = m.invalidatedAt !== null;
  const meta = TYPE_META[m.type] ?? TYPE_META.fact;
  const TypeIcon = meta.icon;
  const when = dateParts(m.updatedAt);
  return (
    <li role="option" aria-selected={open} data-id={m.id} data-active={active || undefined} data-open={open || undefined}
      className={`memory-row mem-row ${reduceMotion ? "" : "transition-colors duration-150"} ${invalid ? "opacity-60" : ""}`}
      style={{ contentVisibility: "auto", containIntrinsicSize: "auto 40px", ["--mem-tint" as string]: typeColor(m.type), ["--mem-tint-ink" as string]: typeInk(m.type) }}
      onClick={() => onOpen(m.id)}>
      <span className="mem-row-icon" title={meta.label}><TypeIcon aria-hidden size={16} stroke={1.75} /><span className="sr-only">{meta.label}</span></span>
      <span className="flex min-w-0 items-center gap-2">
        <span className={`max-w-full shrink-0 truncate text-[13px] font-medium ${invalid ? "line-through decoration-muted-foreground/60" : ""}`}>{titleOf(m)}</span>
        {m.pinned && <IconPin aria-label="Pinned" className="size-3.5 shrink-0 text-muted-foreground" />}
        {invalid && <span className="shrink-0 text-xs font-medium text-destructive">forgotten</span>}
        <span className="mem-row-body min-w-0 flex-1 truncate text-xs text-muted-foreground">{bodyOf(m)}</span>
      </span>
      <span className="mem-row-where truncate">{m.scope === "user" ? <><IconWorld aria-hidden size={12} />All projects</> : project ?? m.author ?? "you"}</span>
      <span className="flex items-center justify-end gap-1.5">
        {onPlace && !invalid && <button type="button" aria-label={`Place ${titleOf(m)} on canvas`} title="Place on canvas" className="mem-row-place" onClick={(e) => { e.stopPropagation(); onPlace(m.id); }}><IconNote aria-hidden size={14} /></button>}
        {score && typeof m.score === "number" && <span className="mem-count" title="Relevance">{m.score.toFixed(2)}</span>}
        <time className="text-xs whitespace-nowrap text-muted-foreground tabular-nums" dateTime={when.iso} title={when.valid ? `Updated ${when.absolute}` : "Update time unknown"} data-testid="row-time">{when.relative}</time>
      </span>
    </li>
  );
});

interface Props { items: Memory[]; activeId: string | null; openId: string | null; searching: boolean; reduceMotion?: boolean; onOpen: (id: string) => void; onActive: (id: string) => void; onPlace?: (id: string) => void; /** only when several projects are shown together */ projectNames?: ReadonlyMap<string, string> }

/** Listbox with a roving cursor: arrows move, Enter opens. Rows use content-visibility so hundreds stay cheap. */
export function MemoryList({ items, activeId, openId, searching, reduceMotion = false, onOpen, onActive, onPlace, projectNames }: Props) {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!activeId) return;
    ref.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(activeId)}"]`)?.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "instant" : "smooth" });
  }, [activeId, reduceMotion]);
  const move = (delta: number) => {
    if (!items.length) return;
    const i = Math.max(0, items.findIndex((m) => m.id === activeId));
    const next = activeId ? Math.min(Math.max(i + delta, 0), items.length - 1) : 0;
    onActive(items[next].id);
  };
  return (
    <div className="mem-list mem-pane @container flex min-h-0 flex-1 flex-col rounded-xl">
    <div aria-hidden className="mem-row mem-row-head"><span /><span>Name</span><span className="mem-row-where">{projectNames ? "Project" : "Author"}</span><span className="text-right">Updated</span></div>
    <ul ref={ref} role="listbox" aria-label="Memories" tabIndex={0} data-testid="memory-list"
      className="min-h-0 flex-1 overflow-y-auto px-2 pb-6 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      onKeyDown={(e) => {
        if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
        else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
        else if (e.key === "Home") { e.preventDefault(); if (items[0]) onActive(items[0].id); }
        else if (e.key === "End") { e.preventDefault(); if (items.length) onActive(items[items.length - 1].id); }
        else if (e.key === "Enter" && activeId) { e.preventDefault(); onOpen(activeId); }
      }}>
      {items.map((m) => <Row key={m.id} m={m} active={m.id === activeId} open={m.id === openId} score={searching} reduceMotion={reduceMotion} onOpen={onOpen} onPlace={onPlace} project={m.projectId ? projectNames?.get(m.projectId) : undefined} />)}
    </ul>
    </div>
  );
}
