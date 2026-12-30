import { useCallback, useDeferredValue, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { IconAlertTriangle, IconBrain, IconChevronDown, IconDatabaseOff, IconFolder, IconGraph, IconList, IconPlus, IconRefresh, IconSearch, IconWorld } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { LoadingState } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { usePerformancePrefs } from "@/lib/prefs";
import { buildGraph } from "@/lib/memory-graph";
import { graphMemories, listMemories } from "@/lib/memory-source";
import { RuntimeError, type RuntimeClient } from "@/lib/runtime/client";
import { errorMessage } from "@/lib/runtime/store";
import type { Memory, MemoryGraph, MemoryStatus, MemoryType } from "@/lib/runtime/types";
import { MemoryDetail, MemoryForm, type Related } from "./memory-detail";
import { MemoryFolders } from "./memory-folders";
import { LayerSwitch, MemoryGraphView } from "./memory-graph-view";
import { MemoryList } from "./memory-list";
import { MEMORY_TYPES, type MemoryView, readView, sortMemories, titleOf, TYPE_META, typeColor, typeInk, writeView } from "./memory-meta";
import "./memory.css";

export interface MemoryProject { id: string; name: string }
export interface MemoryHeader {
  /** What stores and searches them, with a dot; `ready` when there is nothing to say about it. */
  status: ReactNode;
  ready: boolean;
  summary: string;
  /** New. */
  actions: ReactNode;
}
export interface MemoryWorkspaceHandle { /** Closes the open memory; false when none is open. */ closePanel: () => boolean }

interface Props {
  /** The projects whose memories are shown together. */
  projects: readonly MemoryProject[];
  client: RuntimeClient | null;
  /** A page has the whole window: the map goes to its edges and starts as named areas. */
  page?: boolean;
  header: (header: MemoryHeader) => ReactNode;
  onPlaceMemory?: (id: string) => void;
  ref?: Ref<MemoryWorkspaceHandle>;
}

const REFRESH_MS = 30_000;
/** Results listed under the search field of the map. */
const FOUND = 8;

type Panel = { kind: "view"; id: string } | { kind: "edit"; id: string } | { kind: "new" } | null;

function statusLabel(status: MemoryStatus | null, mode: string): string {
  if (!status) return "Status unknown";
  if (!status.redis) return "Offline";
  const backend = status.backend ?? "redis";
  if (status.embeddings === "off") return `${backend} · full-text`;
  return `${backend} · ${mode === "fulltext" ? "full-text" : "hybrid"} · ${status.embeddings}${status.ready ? "" : " (loading)"}`;
}

/** ok = connected and ready, busy = loading the embedding model, off = unreachable, unknown = no status endpoint. */
function statusTone(status: MemoryStatus | null): "ok" | "busy" | "off" | "unknown" {
  if (!status) return "unknown";
  if (!status.redis) return "off";
  return status.embeddings !== "off" && !status.ready ? "busy" : "ok";
}
const TONE_COLOR = { ok: "var(--mem-procedure)", busy: "var(--mem-decision)", off: "var(--destructive)", unknown: "var(--muted-foreground)" } as const;

function statusTitle(status: MemoryStatus | null): string {
  if (!status) return "Memory status is not available from this runtime.";
  return `backend: ${status.backend ?? "unknown"} (${status.redis ? "connected" : "unavailable"})\nembeddings: ${status.embeddings}${status.model ? ` (${status.model})` : ""}\nready: ${status.ready ? "yes" : "no"}`;
}

/** What agents remember: a searchable list and a map of it, with one shared detail pane. */
export function MemoryWorkspace({ projects, client, page = false, header, onPlaceMemory, ref }: Props) {
  const [view, setView] = useState<MemoryView>(() => readView(page));
  const onMap = view === "graph" || view === "globe";
  const [listing, setListing] = useState(false);
  const key = projects.map((p) => p.id).join();
  const ids = useMemo(() => key.split(",").filter(Boolean), [key]);
  const nameOf = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const [reveal, setReveal] = useState<{ id: string; turn: number } | null>(null);
  const [query, setQuery] = useState("");
  const [type, setType] = useState<MemoryType | "">("");
  const [showInvalid, setShowInvalid] = useState(false);
  const [all, setAll] = useState<Memory[]>([]);
  const [hits, setHits] = useState<Memory[] | null>(null);
  const [mode, setMode] = useState("fulltext");
  const [status, setStatus] = useState<MemoryStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [graph, setGraph] = useState<{ data: MemoryGraph | null; source: "runtime" | "local"; loading: boolean }>({ data: null, source: "runtime", loading: false });
  const [{ reduceMotion }] = usePerformancePrefs();
  const searchRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const searchSeq = useRef(0);
  const graphSeq = useRef(0);
  const q = query.trim();

  const loadAll = useCallback(async () => {
    if (!client) return;
    const s = ++seq.current;
    try {
      const res = await listMemories(client, ids, { includeInvalid: showInvalid });
      if (s !== seq.current) return;
      setAll(res.memories); setMode(res.mode); setDisabled(false);
      setError(res.failed ? `The memories of ${res.failed} ${res.failed === 1 ? "project" : "projects"} could not be read.` : null);
    } catch (err) {
      if (s !== seq.current) return;
      if (err instanceof RuntimeError && err.status === 503) { setDisabled(true); setAll([]); setError(null); }
      else setError(errorMessage(err));
    } finally { if (s === seq.current) setLoading(false); }
  }, [client, ids, showInvalid]);

  const loadSearch = useCallback(async () => {
    if (!client || !q) { setHits(null); return; }
    const s = ++searchSeq.current;
    try {
      const res = await listMemories(client, ids, { q, includeInvalid: showInvalid });
      if (s !== searchSeq.current) return;
      setHits(res.memories); setMode(res.mode);
    } catch (err) { if (s === searchSeq.current) { setHits([]); setError(errorMessage(err)); } }
  }, [client, ids, q, showInvalid]);

  const loadGraph = useCallback(async (memories: Memory[]) => {
    if (!client) return;
    const s = ++graphSeq.current;
    setGraph((g) => ({ ...g, loading: true }));
    try {
      // Low floor: the slider filters client-side, top-k is already applied per node.
      const data = await graphMemories(client, ids, { includeInvalid: showInvalid, k: 3, min: 0.2 });
      if (s !== graphSeq.current) return;
      if (!data) throw new Error("mixed");
      setGraph({ data, source: "runtime", loading: false });
    } catch {
      if (s !== graphSeq.current) return;
      const local = buildGraph(memories.map((m) => ({ id: m.id, title: m.title, text: m.text, supersededBy: m.supersededBy })), { k: 3, min: 0.2 });
      setGraph({ data: local, source: "local", loading: false });
    }
  }, [client, ids, showInvalid]);

  useEffect(() => { void loadAll(); }, [loadAll]);
  useEffect(() => { const t = setTimeout(() => void loadSearch(), q ? 250 : 0); return () => clearTimeout(t); }, [loadSearch, q]);
  // The graph needs the memories (for the local fallback); refetch it when the set of ids changes, not on every text edit.
  const idsKey = useMemo(() => all.map((m) => m.id + ":" + m.supersededBy + ":" + m.updatedAt).join("|"), [all]);
  useEffect(() => { if (view !== "list" && !loading && !disabled && (!error || all.length)) void loadGraph(all); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [view, idsKey, loadGraph, loading, disabled, error]);

  useEffect(() => {
    let alive = true;
    client?.memoryStatus().then((s) => { if (alive) setStatus(s); }).catch(() => { if (alive) setStatus(null); });
    return () => { alive = false; };
  }, [client]);

  const changeView = (v: MemoryView) => { setView(v); writeView(v, page); };
  const refresh = useCallback(() => { void loadAll(); void loadSearch(); }, [loadAll, loadSearch]);

  // Agents write memories at any time.
  useEffect(() => {
    if (!page) return;
    const again = () => { if (document.visibilityState === "visible") void loadAll(); };
    const timer = window.setInterval(again, REFRESH_MS);
    window.addEventListener("focus", again);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", again); };
  }, [page, loadAll]);
  // Another choice of projects starts over: what was open or found belongs to the one before.
  const shownKey = useRef(key);
  useEffect(() => { if (shownKey.current === key) return; shownKey.current = key; setAll([]); setHits(null); setGraph({ data: null, source: "runtime", loading: false }); setPanel(null); setLoading(true); }, [key]);

  const byId = useMemo(() => new Map(all.map((m) => [m.id, m])), [all]);
  const source = q && hits ? hits : all;
  const counts = useMemo(() => { const c: Record<string, number> = {}; for (const m of source) c[m.type] = (c[m.type] ?? 0) + 1; return c; }, [source]);
  const deferredSource = useDeferredValue(source);
  const shown = useMemo(() => sortMemories(type ? deferredSource.filter((m) => m.type === type) : deferredSource, q !== ""), [deferredSource, type, q]);
  const matches = useMemo(() => (q || type ? new Set(shown.map((m) => m.id)) : null), [shown, q, type]);

  const openId = panel && panel.kind !== "new" ? panel.id : null;
  const openMemory = openId ? byId.get(openId) ?? hits?.find((m) => m.id === openId) ?? null : null;
  const open = (id: string) => { setActiveId(id); setPanel({ kind: "view", id }); };
  /** Opened from outside the map: the map goes there. */
  const show = (id: string) => { open(id); setReveal((r) => ({ id, turn: (r?.turn ?? 0) + 1 })); };
  useImperativeHandle(ref, () => ({ closePanel: () => { if (!panel) return false; setPanel(null); return true; } }), [panel]);
  /** Enter in the search field goes through what was found. */
  const step = (by: number) => {
    setListing(false);
    if (!q || !shown.length) return;
    const at = shown.findIndex((m) => m.id === openId);
    show(shown[at < 0 ? (by > 0 ? 0 : shown.length - 1) : (at + by + shown.length) % shown.length]!.id);
  };

  const related = useMemo<Related[]>(() => {
    if (!openId || !graph.data) return [];
    const out: Related[] = [];
    for (const e of graph.data.edges) {
      if (e.kind === "supersedes") { if (e.target === openId) { const m = byId.get(e.source); if (m) out.push({ memory: m, weight: 1, kind: "supersedes" }); } continue; }
      const other = e.source === openId ? e.target : e.target === openId ? e.source : null;
      const m = other ? byId.get(other) : undefined;
      if (m) out.push({ memory: m, weight: e.weight, kind: e.kind });
    }
    return out.sort((a, b) => b.weight - a.weight).slice(0, 6);
  }, [openId, graph.data, byId]);

  // "/" focuses search anywhere in the dialog (not while typing in a field).
  const onKeyDownCapture = (e: React.KeyboardEvent) => {
    const el = e.target as HTMLElement;
    if (e.key === "/" && !e.metaKey && !e.ctrlKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) { e.preventDefault(); searchRef.current?.focus(); searchRef.current?.select(); }
  };

  const hasPanel = panel !== null;

  const tone = statusTone(status);
  const pinnedCount = useMemo(() => all.reduce((n, m) => n + (m.pinned && !m.invalidatedAt ? 1 : 0), 0), [all]);
  const filtering = q !== "" || type !== "";

  const pad = page ? "px-4" : "px-5";
  const summary = `${projects.length === 1 ? `${projects[0]!.name} · ` : ""}${all.length} ${all.length === 1 ? "memory" : "memories"}${projects.length > 1 ? ` in ${projects.length} projects` : ""}${pinnedCount ? ` · ${pinnedCount} pinned` : ""}`;

  return (
    <div className={page ? "mem-dialog mem-page @container flex h-full min-h-0 flex-col" : "contents"} onKeyDownCapture={onKeyDownCapture}
      onKeyDown={(e) => { if (page && e.key === "Escape" && !e.defaultPrevented && panel) { e.preventDefault(); setPanel(null); } }}>
        {header({
          summary,
          ready: tone === "ok" || tone === "unknown",
          status: (
            <span className="inline-flex h-5 items-center gap-1.5 rounded-full border border-[var(--mem-pane-border)] px-2 text-[11px] text-muted-foreground" title={statusTitle(status)} data-testid="memory-status" data-tone={tone}>
              <span aria-hidden className="size-1.5 rounded-full" style={{ background: TONE_COLOR[tone] }} />{statusLabel(status, mode)}
            </span>
          ),
          actions: <Button type="button" size="sm" disabled={disabled || !client || !ids.length} onClick={() => setPanel({ kind: "new" })}><IconPlus aria-hidden />New</Button>,
        })}

        <div className={`mem-toolbar ${pad}`}>
          <ToggleGroup type="single" size="sm" spacing={0} value={view} aria-label="View" className="mem-views" data-view={view} onValueChange={(v) => { if (v) changeView(v as MemoryView); }}>
            {([["graph", page ? "Map" : "Graph", IconGraph], ["globe", "Globe", IconWorld], ["list", "List", IconList], ["folder", "Folders", IconFolder]] as const).map(([v, label, Icon]) => (
              <ToggleGroupItem key={v} value={v} data-testid={`view-${v}`} className="mem-tab"><Icon aria-hidden />{label}</ToggleGroupItem>
            ))}
          </ToggleGroup>
          <div className="mem-search" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setListing(false); }}>
            <IconSearch aria-hidden />
            <input ref={searchRef} type="text" autoComplete="off" spellCheck={false} aria-label="Search memories" placeholder="Search" value={query} onFocus={() => setListing(true)} onChange={(e) => { setQuery(e.target.value); setListing(true); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); } else if (e.key === "Escape" && query) { e.preventDefault(); e.stopPropagation(); setQuery(""); } }} />
            {q && hits
              ? <span role="status" className="shrink-0 text-xs text-muted-foreground tabular-nums" title="Enter goes to the next one">{openId && shown.some((m) => m.id === openId) ? `${shown.findIndex((m) => m.id === openId) + 1} of ${shown.length}` : `${shown.length} found`}</span>
              : <kbd aria-hidden className="mem-kbd">/</kbd>}
            {onMap && listing && q && hits && shown.length > 0 && (
              <ul aria-label="Found memories" className="mem-found" data-testid="memory-found">
                {shown.slice(0, FOUND).map((m) => {
                  const TypeIcon = TYPE_META[m.type].icon;
                  return (
                    <li key={m.id}>
                      <button type="button" aria-current={m.id === openId || undefined} onClick={() => { setListing(false); show(m.id); }}>
                        <TypeIcon aria-hidden style={{ color: typeInk(m.type) }} /><span className="truncate">{titleOf(m)}</span>
                        <span className="mem-found-where">{m.scope === "user" ? "All projects" : projects.length > 1 ? nameOf.get(m.projectId ?? "") : TYPE_META[m.type].label}</span>
                      </button>
                    </li>
                  );
                })}
                {shown.length > FOUND && <li className="mem-found-more">{shown.length - FOUND} more in the list</li>}
              </ul>
            )}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="ghost" className="mem-tool" aria-label={`Type: ${type ? TYPE_META[type].plural : "all"}`} data-testid="type-filter" data-on={type || undefined}>
                {type && <span aria-hidden className="mem-dot" style={{ background: typeColor(type) }} />}{type ? TYPE_META[type].plural : "All types"}<IconChevronDown aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              <DropdownMenuRadioGroup value={type} onValueChange={(v) => setType(v as MemoryType | "")}>
                <DropdownMenuRadioItem value="">All types</DropdownMenuRadioItem>
                {MEMORY_TYPES.map((k) => (
                  <DropdownMenuRadioItem key={k} value={k} data-testid={`chip-${k}`} title={TYPE_META[k].hint}>
                    <span aria-hidden className="mem-dot" style={{ background: typeColor(k) }} />{TYPE_META[k].plural}<span className="ml-auto pr-5 text-xs text-muted-foreground tabular-nums" data-testid={`count-${k}`}>{counts[k] ?? 0}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="mem-tools">
            <LayerSwitch id="memory-show-forgotten" label="Forgotten" name="Show forgotten" checked={showInvalid} onChange={setShowInvalid} />
          </div>
        </div>

        <div className={`flex min-h-0 flex-1 flex-col ${page ? "relative" : "px-5 pb-5"}`}>
          {loading && (
            <LoadingState label="Loading memories…" className="mem-pane min-h-0 flex-1 rounded-xl p-1.5" />
          )}
          {!loading && disabled && (
            <Empty role="status" className="mem-pane flex-1 rounded-xl border-solid">
              <EmptyHeader>
                <EmptyMedia variant="icon"><IconDatabaseOff aria-hidden /></EmptyMedia>
                <EmptyTitle>Memory is disabled</EmptyTitle>
                <EmptyDescription>The memory database does not answer. Floq connects again by itself as soon as it does.</EmptyDescription>
              </EmptyHeader>
              <Button type="button" size="sm" variant="secondary" onClick={refresh}><IconRefresh aria-hidden />Retry</Button>
            </Empty>
          )}
          {!loading && !disabled && error && (
            <div role="alert" className={`mb-3 flex items-center gap-3 rounded-xl border border-destructive/30 ${page ? "mx-4" : ""} bg-destructive/8 px-3 py-2`}>
              <IconAlertTriangle aria-hidden className="size-4 shrink-0 text-destructive" />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium">Memory request failed</p>
                <p className="truncate text-xs text-destructive" title={error}>{error}</p>
              </div>
              <Button type="button" size="sm" variant="secondary" onClick={refresh}><IconRefresh aria-hidden />Retry</Button>
            </div>
          )}

          {!loading && !disabled && (
            <div className={`flex min-h-0 flex-1 flex-col md:flex-row ${page ? "" : "gap-3"}`}>
              <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${hasPanel ? "max-md:h-1/2" : ""}`}>
                {!onMap ? (
                  shown.length === 0 && !error ? (
                    <Empty data-testid="memory-empty" className={`flex-1 ${page ? "border-0" : "mem-pane rounded-xl border-solid"}`}>
                      <EmptyHeader>
                        <EmptyMedia variant="icon">{filtering ? <IconSearch aria-hidden /> : <IconBrain aria-hidden />}</EmptyMedia>
                        <EmptyTitle>{filtering ? "No memories match." : "No memories yet."}</EmptyTitle>
                        <EmptyDescription>{filtering ? "Try other words, or clear the type filter." : "Agents save what they learn as they work. You can also add one yourself."}</EmptyDescription>
                      </EmptyHeader>
                      {!filtering && client && <Button type="button" size="sm" variant="secondary" onClick={() => setPanel({ kind: "new" })}><IconPlus aria-hidden />New memory</Button>}
                    </Empty>
                  ) : view === "folder" ? (
                    <MemoryFolders items={shown} edges={graph.data?.edges ?? []} openId={openId} filtering={filtering} onOpen={open} projectNames={projects.length > 1 ? nameOf : undefined} />
                  ) : (
                    <MemoryList items={shown} activeId={activeId} openId={openId} searching={q !== ""} onOpen={open} onActive={setActiveId} reduceMotion={reduceMotion} onPlace={onPlaceMemory} projectNames={projects.length > 1 ? nameOf : undefined} />
                  )
                ) : (
                  <MemoryGraphView memories={all} graph={graph.data} loading={graph.loading && !graph.data} source={graph.source} matches={matches} selectedId={openId} onSelect={open} page={page} projectNames={projects.length > 1 ? nameOf : undefined} reveal={reveal} globe={view === "globe"} onClear={() => setPanel((p) => (p?.kind === "view" ? null : p))} />
                )}
              </div>

              {hasPanel && client && (
                <aside className={`mem-pane-strong flex min-h-0 flex-1 flex-col overflow-hidden ${page ? "mem-side" : "rounded-xl md:w-[clamp(320px,34%,420px)] md:flex-none"} ${reduceMotion ? "" : "mem-anim animate-in fade-in-0 slide-in-from-right-2 duration-200"}`} data-testid="memory-side">
                  {panel.kind === "new" && <MemoryForm client={client} projects={projects} onDone={(id) => { if (id) { refresh(); setPanel({ kind: "view", id }); setActiveId(id); } else setPanel(null); }} />}
                  {panel.kind === "edit" && openMemory && <MemoryForm initial={openMemory} client={client} projects={projects} onDone={() => { refresh(); setPanel({ kind: "view", id: panel.id }); }} />}
                  {panel.kind === "view" && openMemory && (
                    <MemoryDetail memory={openMemory} client={client} related={related} supersededBy={openMemory.supersededBy ? byId.get(openMemory.supersededBy) ?? null : null}
                      onClose={() => setPanel(null)} onEdit={() => setPanel({ kind: "edit", id: openMemory.id })} onChanged={refresh} onDeleted={() => { setPanel(null); refresh(); }} onOpen={show}
                      projectName={projects.length > 1 && openMemory.projectId ? nameOf.get(openMemory.projectId) : undefined} />
                  )}
                  {panel.kind !== "new" && !openMemory && <Empty className="m-3 border-0"><EmptyHeader><EmptyTitle>This memory is no longer available.</EmptyTitle></EmptyHeader></Empty>}
                </aside>
              )}
            </div>
          )}
        </div>
        <span className="sr-only" aria-live="polite">{!loading && !disabled ? `${shown.length} memories shown${openMemory ? `, ${titleOf(openMemory)} open` : ""}` : ""}</span>
    </div>
  );
}
