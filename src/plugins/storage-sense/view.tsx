import { useId, useMemo, useState, type ReactNode } from "react";
import { IconAlertTriangle, IconChevronRight, IconCircleCheck, IconMoon, IconRefresh } from "@tabler/icons-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  Button, Checkbox, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Skeleton, Switch, Tabs, TabsContent, TabsList, TabsTrigger, cn,
  type PluginSettingValues,
} from "@/plugins/kit";
import {
  GROUPS, categoriesOf, defaultPicks, diskView, formatAgo, formatBytes, groupRows, historyText, keptForUser, limitChoice, limitLabel, limitOptions, limitSettings,
  prettyPath, recommendedLabel, statusLine, triggerText,
  type CategoryId, type Entry, type Group, type GroupId, type GroupRow, type ProgressEvent, type StorageSenseState,
} from "./helpers";

const ITEMS_SHOWN = 100;

export interface StorageViewProps {
  state: StorageSenseState | null;
  failed?: string | null;
  running: "clean" | "check" | null;
  progress?: ProgressEvent | null;
  stopping?: boolean;
  /** Saved settings; null while loading (the engine's effective limits are shown meanwhile). */
  values?: PluginSettingValues | null;
  onRetry: () => void;
  onCheck: () => void;
  onClean: (categories: CategoryId[]) => void;
  onStop: () => void;
  onSave: (patch: PluginSettingValues) => void;
}

function Panel({ children, label, className }: { children: ReactNode; label?: string; className?: string }) {
  return <ul aria-label={label} className={cn("divide-y divide-(--panel-line) overflow-hidden rounded-xl bg-(--panel)", className)}>{children}</ul>;
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="px-1">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        {hint && <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function ItemList({ items, total, reason }: { items: Entry[]; total: number; reason?: boolean }) {
  return (
    <ul className="max-h-56 overflow-y-auto overscroll-contain border-t border-(--panel-line) py-1.5 text-xs" data-testid="ss-items">
      {items.slice(0, ITEMS_SHOWN).map((e) => (
        <li key={`${e.category}:${e.label}`} className="flex items-baseline gap-4 py-1 pr-4 pl-11">
          <div className="min-w-0 flex-1">
            <p className="truncate text-foreground" title={e.label}>{prettyPath(e.label)}</p>
            {reason && <p className="text-muted-foreground">{e.detail}</p>}
          </div>
          <span className="shrink-0 text-muted-foreground tabular-nums">{e.bytes ? `${e.bytesApprox ? "over " : ""}${formatBytes(e.bytes)}` : ""}</span>
        </li>
      ))}
      {total > Math.min(items.length, ITEMS_SHOWN) && <li className="py-1 pl-11 text-muted-foreground">and {total - Math.min(items.length, ITEMS_SHOWN)} smaller ones</li>}
    </ul>
  );
}

function PickRow({ row, picked, disabled, onPick }: { row: GroupRow; picked: boolean; disabled: boolean; onPick: (on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { group } = row;
  return (
    <li data-group={group.id}>
      <div className="flex items-start gap-3 px-4 py-3">
        <Checkbox id={id} className="mt-0.5" checked={picked} disabled={disabled} onCheckedChange={(v) => onPick(v === true)} aria-describedby={`${id}-text`} />
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className="text-sm font-medium text-foreground">{group.label}</label>
          <p id={`${id}-text`} className="text-xs leading-relaxed text-muted-foreground">{group.description}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end">
          <span className="text-sm font-medium text-foreground tabular-nums">{row.bytes > 0 ? `${row.approx ? "over " : ""}${formatBytes(row.bytes)}` : "Tiny"}</span>
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
            className="flex items-center gap-0.5 rounded text-xs text-muted-foreground tabular-nums outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            {row.count} {row.count === 1 ? "item" : "items"}
            <IconChevronRight size={12} aria-hidden="true" className={cn("transition-transform motion-reduce:transition-none", open && "rotate-90")} />
          </button>
        </div>
      </div>
      {open && <ItemList items={row.items} total={row.count} />}
    </li>
  );
}

function KeptRow({ kept }: { kept: Entry[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Panel>
      <li data-testid="ss-kept">
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
          className="flex w-full items-start gap-3 px-4 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          <IconAlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-(--brand)" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">{kept.length === 1 ? "1 item is kept because it may hold your work" : `${kept.length} items are kept because they may hold your work`}</span>
            <span className="block text-xs text-muted-foreground">Changes that are not saved in git, or could not be checked. Floq never removes these.</span>
          </span>
          <IconChevronRight size={14} aria-hidden="true" className={cn("mt-1 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-90")} />
        </button>
        {open && <ItemList items={kept} total={kept.length} reason />}
      </li>
    </Panel>
  );
}

function Dot({ className }: { className: string }) { return <span aria-hidden="true" className={cn("inline-block size-2 rounded-full", className)} />; }

function DiskHeader({ state, rows, pickedBytes }: { state: StorageSenseState; rows: GroupRow[]; pickedBytes: number }) {
  const disk = diskView(state, pickedBytes);
  const status = statusLine(state, rows);
  return (
    <div className="flex flex-col gap-2.5">
      {disk && (
        <>
          <p className="text-2xl font-semibold tracking-tight text-foreground tabular-nums" data-testid="ss-free">
            {formatBytes(disk.freeBytes)} free <span className="text-sm font-normal tracking-normal text-muted-foreground">of {formatBytes(disk.totalBytes)}</span>
          </p>
          <div role="meter" aria-label="Disk used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={disk.usedPercent} aria-valuetext={`${disk.usedPercent}% used`}
            className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
            <div className={cn("h-full", state.lowSpace ? "bg-destructive" : "bg-primary")} style={{ width: `${disk.usedPercent - disk.pickedPercent}%` }} />
            <div className="h-full bg-(--brand) transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${disk.pickedPercent}%` }} data-testid="ss-bar-picked" />
          </div>
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
            <span className="flex items-center gap-1.5"><Dot className={state.lowSpace ? "bg-destructive" : "bg-primary"} />In use</span>
            {pickedBytes > 0 && <span className="flex items-center gap-1.5"><Dot className="bg-(--brand)" />Selected to remove, {formatBytes(pickedBytes)}</span>}
            <span className="flex items-center gap-1.5"><Dot className="bg-muted ring-1 ring-border" />Free</span>
          </p>
        </>
      )}
      <p role="status" data-testid="ss-status" data-tone={status.tone} className={cn("flex items-start gap-1.5 text-sm", status.tone === "normal" ? "text-muted-foreground" : "text-foreground")}>
        {!state.awake ? <IconMoon size={16} aria-hidden="true" className="mt-0.5 shrink-0" /> : status.tone !== "normal" && <IconAlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-destructive" />}
        {status.text}
      </p>
    </div>
  );
}

function CleanTab({ state, rows, picks, running, onPick }: { state: StorageSenseState; rows: GroupRow[]; picks: Set<GroupId>; running: StorageViewProps["running"]; onPick: (id: GroupId, on: boolean) => void }) {
  const kept = keptForUser(state.analysis?.report);
  const list = (kind: Group["kind"]) => rows.filter((r) => r.group.kind === kind);
  const leftovers = list("leftover");
  const choices = list("choice");
  const row = (r: GroupRow) => <PickRow key={r.group.id} row={r} picked={picks.has(r.group.id)} disabled={running === "clean" || !state.awake} onPick={(on) => onPick(r.group.id, on)} />;
  if (!state.analysis) {
    return running ? <Loading /> : <Nothing title="Not checked yet" text={state.awake ? "Check to see what can be removed." : "Floq checks once your workspace is awake."} />;
  }
  return (
    <div className="flex flex-col gap-6">
      {leftovers.length > 0 && <Section title="Safe to remove" hint="Left behind by agents. Nothing you still need."><Panel label="Safe to remove">{leftovers.map(row)}</Panel></Section>}
      {rows.length === 0 && <Nothing title="Nothing to clean up" text={state.mode === "clean" ? "Floq keeps checking once a day." : "Turn on automatic cleanup to keep it this way."} done />}
      {choices.length > 0 && <Section title="Your choice" hint="Your own files, or things that take time to get back. Tick what you want gone."><Panel label="Your choice">{choices.map(row)}</Panel></Section>}
      {kept.length > 0 && <KeptRow kept={kept} />}
    </div>
  );
}

function Nothing({ title, text, done }: { title: string; text: string; done?: boolean }) {
  return (
    <div className="flex flex-col items-center gap-1 py-12 text-center" data-testid="ss-nothing">
      {done && <IconCircleCheck size={28} stroke={1.5} aria-hidden="true" className="mb-1 text-muted-foreground" />}
      <p className="text-base font-semibold text-foreground">{title}</p>
      <p className="text-sm text-muted-foreground">{text}</p>
    </div>
  );
}

function Loading() {
  return <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 w-full rounded-xl" rows={1} />)}</div>;
}

function UsageTab({ state, running }: { state: StorageSenseState; running: boolean }) {
  const items = (state.usage?.items ?? []).filter((i) => i.bytes > 0 || state.usage?.pending?.includes(i.key));
  const folders = state.folders?.entries ?? [];
  if (items.length === 0 && folders.length === 0) return running ? <Loading /> : <Nothing title="Not measured yet" text="Check to see what uses the space." />;
  const max = Math.max(1, ...items.map((i) => i.bytes));
  return (
    <div className="flex flex-col gap-6">
      {items.length > 0 && (
        <Section title="By kind" hint={`Your workspace uses ${state.usage!.items.some((i) => i.partial) ? "at least " : ""}${formatBytes(state.usage!.totalBytes)}.`}>
          <Panel label="Space by kind">
            {items.map((i) => (
              <li key={i.key} className="grid grid-cols-[minmax(0,1fr)_minmax(4rem,9rem)_5.5rem] items-center gap-4 px-4 py-2.5 text-sm">
                <span className="min-w-0 truncate text-foreground">{i.label}{i.protected && <span className="text-xs text-muted-foreground"> · never removed</span>}</span>
                <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-primary/70" style={{ width: `${Math.max(1, (i.bytes / max) * 100)}%` }} /></span>
                <span className="text-right text-muted-foreground tabular-nums">{state.usage?.pending?.includes(i.key) && i.bytes === 0 ? "Measuring" : `${i.partial ? "over " : ""}${formatBytes(i.bytes)}`}</span>
              </li>
            ))}
          </Panel>
        </Section>
      )}
      {folders.length > 0 && (
        <Section title="Largest folders" hint={state.folders!.partial || state.folders!.unreadable > 0 ? "Some folders could not be measured completely." : undefined}>
          <Panel label="Largest folders">
            {folders.slice(0, 12).map((f) => (
              <li key={f.path} className="flex items-baseline gap-4 px-4 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate text-foreground" title={f.label}>{prettyPath(f.label)}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">{formatBytes(f.bytes)}</span>
              </li>
            ))}
          </Panel>
        </Section>
      )}
    </div>
  );
}

function SettingLine({ label, text, htmlFor, children }: { label: string; text?: string; htmlFor?: string; children: ReactNode }) {
  return (
    <li className="flex items-center justify-between gap-4 px-4 py-3">
      <div className="min-w-0">
        <label htmlFor={htmlFor} className="text-sm font-medium text-foreground">{label}</label>
        {text && <p className="text-xs leading-relaxed text-muted-foreground">{text}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </li>
  );
}

function LimitSelect({ group, config, disabled, onSave }: { group: Group; config: StorageSenseState["config"]; disabled: boolean; onSave: StorageViewProps["onSave"] }) {
  const choice = limitChoice(group, config);
  const options = limitOptions(group);
  const extra = typeof choice === "number" && !options.includes(choice) ? [choice] : [];
  return (
    <Select value={String(choice)} disabled={disabled} onValueChange={(v) => { if (v !== "custom") onSave(limitSettings(group, v === "off" || v === "recommended" ? v : Number(v))); }}>
      <SelectTrigger id={`ss-limit-${group.id}`} size="sm" className="w-48"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="off">Never</SelectItem>
        <SelectItem value="recommended">{recommendedLabel(group)}</SelectItem>
        {choice === "custom" && <SelectItem value="custom">Different limits</SelectItem>}
        {[...options, ...extra].sort((a, b) => a - b).map((v) => <SelectItem key={v} value={String(v)}>{limitLabel(group, v)}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function AutoTab({ state, values, onSave }: { state: StorageSenseState; values: PluginSettingValues | null; onSave: StorageViewProps["onSave"] }) {
  const config = { ...state.config } as Record<string, number>;
  for (const [key, value] of Object.entries(values ?? {})) if (typeof value === "number") config[key] = value;
  const mode = typeof values?.mode === "string" ? values.mode : state.mode;
  const off = mode !== "clean";
  const past = state.history.filter((h) => !h.dryRun).slice(0, 6);
  return (
    <div className="flex flex-col gap-6">
      <Panel label="Automatic cleanup">
        <SettingLine label="Clean up automatically" text="Once a day while your workspace is awake." htmlFor="ss-mode">
          <Select value={mode} onValueChange={(v) => onSave({ mode: v })}>
            <SelectTrigger id="ss-mode" size="sm" className="w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="clean">On</SelectItem>
              <SelectItem value="report">Only check, never remove</SelectItem>
              <SelectItem value="off">Off</SelectItem>
            </SelectContent>
          </Select>
        </SettingLine>
        <SettingLine label="Clean up more when space is low" text="Checks more often, and removes build output and caches sooner." htmlFor="ss-low">
          <Switch id="ss-low" checked={(config.lowSpacePercent ?? 15) > 0} disabled={off} onCheckedChange={(on) => onSave({ lowSpacePercent: on ? 15 : 0 })} />
        </SettingLine>
        <SettingLine label="Warn me when the disk is nearly full" htmlFor="ss-alerts">
          <Switch id="ss-alerts" checked={values?.diskAlerts !== false} onCheckedChange={(on) => onSave({ diskAlerts: on })} />
        </SettingLine>
        <SettingLine label="Tell me after each cleanup" htmlFor="ss-notify">
          <Switch id="ss-notify" checked={values?.notify === true} disabled={off} onCheckedChange={(on) => onSave({ notify: on })} />
        </SettingLine>
      </Panel>
      <Section title="What to remove" hint="Work that is not saved in git, running agents and Artifacts are never removed.">
        <Panel label="What to remove">
          {GROUPS.map((g) => <SettingLine key={g.id} label={g.label} text={g.description} htmlFor={`ss-limit-${g.id}`}><LimitSelect group={g} config={config} disabled={off} onSave={onSave} /></SettingLine>)}
        </Panel>
      </Section>
      {past.length > 0 && (
        <Section title="Recent cleanups">
          <Panel label="Recent cleanups">
            {past.map((h) => (
              <li key={h.at} className="flex items-baseline justify-between gap-4 px-4 py-2 text-sm">
                <span className="min-w-0 truncate text-foreground" title={h.error}>{historyText(h)}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{triggerText(h.trigger)}, {formatAgo(Date.parse(h.at))}</span>
              </li>
            ))}
          </Panel>
        </Section>
      )}
    </div>
  );
}

/** The storage panel: a fixed header with the disk, three tabs, and one action at the bottom. The dialog around it owns the title. */
export function StorageView(props: StorageViewProps) {
  const { state, failed, running, progress, stopping, values = null } = props;
  const rows = useMemo(() => groupRows(state?.analysis?.report), [state?.analysis]);
  // Only what the user changed is remembered, so a new check starts from the right defaults.
  const [changed, setChanged] = useState<Partial<Record<GroupId, boolean>>>({});
  const [tab, setTab] = useState("clean");
  const [asking, setAsking] = useState(false);

  if (!state) {
    if (!failed) return <div className="p-6"><Loading /></div>;
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-14 text-center" role="alert">
        <p className="text-base font-semibold text-foreground">Storage could not be loaded</p>
        <p className="text-sm text-muted-foreground">{failed}</p>
        <Button size="sm" variant="secondary" onClick={props.onRetry}>Try again</Button>
      </div>
    );
  }

  const defaults = new Set(defaultPicks(rows));
  const picked = rows.filter((r) => changed[r.group.id] ?? defaults.has(r.group.id));
  const picks = new Set(picked.map((r) => r.group.id));
  const bytes = picked.reduce((n, r) => n + r.bytes, 0);
  const count = picked.reduce((n, r) => n + r.count, 0);
  const action = bytes > 0 ? `Free up ${formatBytes(bytes)}` : `Remove ${count} ${count === 1 ? "item" : "items"}`;
  const personal = picked.filter((r) => r.group.id === "conversations" || r.group.id === "uploads");
  const share = progress?.categoriesTotal ? Math.min(100, Math.round(((progress.categoriesDone ?? 0) / progress.categoriesTotal) * 100)) : null;

  return (
    <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0" data-testid="storage-sense-panel">
      <div className="flex shrink-0 flex-col gap-4 px-6 pb-3">
        <DiskHeader state={state} rows={rows} pickedBytes={tab === "clean" ? bytes : 0} />
        <TabsList className="w-full">
          <TabsTrigger value="clean">Clean up</TabsTrigger>
          <TabsTrigger value="usage">What uses space</TabsTrigger>
          <TabsTrigger value="auto">Automatic</TabsTrigger>
        </TabsList>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-2 pb-6">
        <TabsContent value="clean"><CleanTab state={state} rows={rows} picks={picks} running={running} onPick={(id, on) => setChanged((c) => ({ ...c, [id]: on }))} /></TabsContent>
        <TabsContent value="usage"><UsageTab state={state} running={running !== null} /></TabsContent>
        <TabsContent value="auto"><AutoTab state={state} values={values} onSave={props.onSave} /></TabsContent>
      </div>
      {tab !== "auto" && (
        <div className="relative flex min-h-14 shrink-0 items-center justify-between gap-4 border-t border-border px-6 py-3">
          {running && (
            <div aria-hidden="true" className="absolute inset-x-0 -top-px h-0.5 bg-muted">
              <div className={cn("h-full bg-primary transition-[width] duration-300 motion-reduce:transition-none", share === null && "w-1/4 animate-pulse motion-reduce:animate-none")} style={share === null ? undefined : { width: `${Math.max(4, share)}%` }} />
            </div>
          )}
          <p className="min-w-0 truncate text-xs text-muted-foreground tabular-nums" role="status" data-testid="ss-footer">
            {running === "clean" ? `Cleaning up${progress?.freedBytes ? `, ${formatBytes(progress.freedBytes)} so far` : ""}` : running === "check" ? "Checking your disk" : state.analysis ? `Checked ${formatAgo(Date.parse(state.analysis.at))}` : ""}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            {running === "clean" ? (
              <Button size="sm" variant="secondary" disabled={stopping} onClick={props.onStop}>{stopping ? "Stopping" : "Stop"}</Button>
            ) : (
              <>
                <Button size="sm" variant={count > 0 && tab === "clean" ? "ghost" : "secondary"} disabled={!state.awake || running !== null} onClick={props.onCheck}>
                  <IconRefresh size={14} aria-hidden="true" />{state.analysis ? "Check again" : "Check now"}
                </Button>
                {tab === "clean" && count > 0 && <Button size="sm" disabled={!state.awake} onClick={() => setAsking(true)}>{action}</Button>}
              </>
            )}
          </div>
        </div>
      )}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{action}?</AlertDialogTitle>
            <AlertDialogDescription>
              {personal.length > 0
                ? `This includes ${personal.map((r) => `${r.count} of your ${r.group.id === "conversations" ? "old conversations" : "uploads"}`).join(" and ")}. They cannot be brought back.`
                : "This cannot be undone. Work that is not saved in git and running agents are not touched."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="flex flex-col gap-1 text-sm">
            {picked.map((r) => <li key={r.group.id} className="flex justify-between gap-4"><span>{r.group.label}</span><span className="text-muted-foreground tabular-nums">{r.bytes > 0 ? formatBytes(r.bytes) : `${r.count} items`}</span></li>)}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { props.onClean(categoriesOf(picks)); setChanged({}); }}>{action}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Tabs>
  );
}
