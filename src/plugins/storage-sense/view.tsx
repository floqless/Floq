import { memo, useCallback, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconLock,
  IconRefresh,
  IconSettings,
  IconTrash,
  IconX,
} from "@tabler/icons-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Checkbox,
  Skeleton,
  Switch,
  cn,
  type PluginSettingValues,
} from "@/plugins/kit";
import {
  ACTIVITY_MAX_MS,
  CATEGORY,
  CATEGORY_BY_KEY,
  ago,
  buildCategoryRows,
  compactStatusLine,
  computeDiskSummary,
  topReclaimable,
  computeVirtualRange,
  explainEntryReason,
  explainError,
  formatAbsoluteDate,
  formatBytes,
  formatDuration,
  formatRelativeTime,
  formatWhen,
  rule,
  size,
  triggerLabel,
  type CategoryId,
  type CategoryProgress,
  type CategoryRowModel,
  type Entry,
  type FolderEntry,
  type HistoryItem,
  type Report,
  type ReportEventPayload,
  type StorageSenseState,
  type Thresholds,
  type TopFolders,
  type UsageItem,
} from "./helpers";
import { StorageSettingsDialog } from "./settings-dialog";

export {
  ACTIVITY_MAX_MS,
  CATEGORY,
  ago,
  formatBytes,
  rule,
  size,
  type CategoryProgress,
  type Entry,
  type FolderEntry,
  type HistoryItem,
  type Report,
  type ReportEventPayload,
  type StorageSenseState,
  type Thresholds,
  type TopFolders,
  type UsageItem,
};

const VIRTUAL_THRESHOLD = 20;
const ITEM_ROW_HEIGHT = 54;
const ITEM_VIEWPORT_HEIGHT = 270;
const DEFAULT_FOLDERS_VISIBLE = 8;

export interface ViewProps {
  state: StorageSenseState;
  busy: "preview" | "clean" | null;
  expanded?: boolean;
  /** Compact summary for the footer popover; the full manager is rendered otherwise. */
  compact?: boolean;
  onOpenFull?: () => void;
  onScan: () => void;
  onClean: (categories: string[]) => void;
  onCancel?: () => void;
  cancelling?: boolean;
  liveEvent?: ReportEventPayload | null;
  savedSettings?: PluginSettingValues | null;
  onToggleCategory?: (category: CategoryId, enabled: boolean) => Promise<void> | void;
  onSaveSettings?: (next: PluginSettingValues) => Promise<void>;
  onOpenPluginSettings?: () => void;
  now?: number;
}

export function StorageSenseSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading Storage Sense">
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <Skeleton className="h-5 w-24" rows={1} />
          <Skeleton className="h-7 w-20" rows={1} />
        </div>
        <Skeleton className="h-7 w-48" rows={1} />
        <Skeleton className="h-2 w-full rounded-full" rows={1} />
        <Skeleton className="h-4 w-56" rows={1} />
      </div>
      <div className="rounded-xl border border-border bg-card divide-y divide-border">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="flex items-center justify-between gap-3 px-3.5 py-3">
            <div className="space-y-1.5 flex-1">
              <Skeleton className="h-4 w-36" rows={1} />
              <Skeleton className="h-3 w-56" rows={1} />
            </div>
            <Skeleton className="h-5 w-16" rows={1} />
          </div>
        ))}
      </div>
    </div>
  );
}

const RunningStrip = memo(function RunningStrip({
  phase,
  category,
  categoriesDone,
  categoriesTotal,
  items,
  bytes,
  freedBytes,
  cancelling,
  onCancel,
}: {
  phase: "usage" | "analyze" | "clean" | "idle";
  category?: string;
  categoriesDone?: number;
  categoriesTotal?: number;
  items?: number;
  bytes?: number;
  freedBytes?: number;
  cancelling?: boolean;
  onCancel?: () => void;
}) {
  const phaseTitle =
    phase === "clean"
      ? "Cleaning selected items…"
      : phase === "usage"
        ? "Measuring disk usage…"
        : "Analyzing disk…";

  const catLabel = category ? CATEGORY_BY_KEY[category]?.label ?? category : null;
  const hasCount =
    typeof categoriesDone === "number" &&
    typeof categoriesTotal === "number" &&
    categoriesTotal > 0;
  const pct = hasCount ? Math.min(100, Math.round((categoriesDone! / categoriesTotal!) * 100)) : null;

  const details: string[] = [];
  if (catLabel) details.push(catLabel);
  if (hasCount) details.push(`${categoriesDone} of ${categoriesTotal} categories`);
  if (typeof freedBytes === "number" && freedBytes > 0) {
    details.push(`${formatBytes(freedBytes)} freed`);
  } else if (typeof bytes === "number" && bytes > 0) {
    details.push(`${formatBytes(bytes)} found`);
  } else if (typeof items === "number" && items > 0) {
    details.push(`${items} items checked`);
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="ss-running"
      className="rounded-lg border border-border bg-muted/40 px-3 py-2.5 space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium text-foreground">{phaseTitle}</p>
          {details.length > 0 && (
            <p className="truncate text-xs text-muted-foreground tabular-nums">
              {details.join(" · ")}
            </p>
          )}
        </div>
        {onCancel && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={cancelling}
            onClick={onCancel}
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            <IconX size={13} aria-hidden="true" />
            {cancelling ? "Cancelling…" : "Cancel"}
          </Button>
        )}
      </div>
      {pct !== null && (
        <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-200 motion-reduce:transition-none"
            style={{ width: `${Math.max(4, pct)}%` }}
          />
        </div>
      )}
    </div>
  );
});

const DiskSummaryCard = memo(function DiskSummaryCard({
  state,
  running,
  runningPhase,
  liveEvent,
  cancelling,
  selectedBytes,
  selectedCount,
  previewOnlyBytes,
  hasAnalysis,
  onScan,
  onRequestClean,
  onCancel,
  onOpenSettings,
  now,
}: {
  state: StorageSenseState;
  running: boolean;
  runningPhase: "usage" | "analyze" | "clean" | "idle";
  liveEvent?: ReportEventPayload | null;
  cancelling?: boolean;
  selectedBytes: number;
  selectedCount: number;
  previewOnlyBytes: number;
  hasAnalysis: boolean;
  onScan: () => void;
  onRequestClean: () => void;
  onCancel?: () => void;
  onOpenSettings: () => void;
  now: number;
}) {
  const disk = computeDiskSummary(state);
  const lastReport = state.report;
  const lastHistory = state.history.find((h) => !h.dryRun) ?? state.history[0] ?? null;

  let lastRunLine: string;
  if (lastReport) {
    const freed = lastReport.freedBytes > 0 ? `freed ${formatBytes(lastReport.freedBytes)}` : "nothing needed removing";
    const statusNote = lastReport.cancelled
      ? "cancelled"
      : lastReport.partial
        ? "partial"
        : lastReport.counts.failed > 0
          ? `${lastReport.counts.failed} failed`
          : freed;
    lastRunLine = `Last run ${formatRelativeTime(Date.parse(lastReport.at), now)} (${statusNote})`;
  } else if (lastHistory) {
    if (lastHistory.status === "error") {
      lastRunLine = `Last run failed ${formatRelativeTime(Date.parse(lastHistory.at), now)}`;
    } else if (lastHistory.cancelled) {
      lastRunLine = `Last run cancelled ${formatRelativeTime(Date.parse(lastHistory.at), now)}`;
    } else {
      const freed = lastHistory.freedBytes > 0 ? `freed ${formatBytes(lastHistory.freedBytes)}` : "nothing removed";
      lastRunLine = `Last run ${formatRelativeTime(Date.parse(lastHistory.at), now)} (${freed})`;
    }
  } else {
    lastRunLine = "No cleanup has run yet";
  }

  const modeLabel =
    state.mode === "clean"
      ? "Auto-clean daily"
      : state.mode === "report"
        ? "Report only"
        : "Auto-clean off";

  const nextSchedule =
    state.mode !== "off" && state.nextRunAt !== null
      ? state.awake
        ? `next ${formatWhen(state.nextRunAt, now)}`
        : "runs when awake"
      : null;

  const canClean = !running && state.awake && selectedCount > 0 && selectedBytes > 0;
  const barTone =
    disk?.level === "critical"
      ? "bg-destructive"
      : disk?.level === "warning"
        ? "bg-amber-500"
        : "bg-primary";

  return (
    <section className="rounded-xl border border-border bg-card p-4 space-y-3.5" aria-label="Disk summary">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-medium text-foreground">Storage</h2>
          <p className="break-words text-xs text-muted-foreground">
            Safely removes leftover agent data. Active sessions, unsaved git work, and Artifacts are never touched.
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onOpenSettings}
          aria-label="Storage Sense settings"
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <IconSettings size={14} aria-hidden="true" />
          Settings
        </Button>
      </div>

      {disk ? (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <span className="text-2xl font-semibold tracking-tight tabular-nums text-foreground" data-testid="ss-free">
                {formatBytes(disk.freeBytes > 0 ? disk.freeBytes : undefined)}
                {disk.totalBytes > 0 ? " free" : `${disk.freePercent}% free`}
              </span>
              {disk.totalBytes > 0 && (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatBytes(disk.usedBytes)} used of {formatBytes(disk.totalBytes)}
                </span>
              )}
            </div>
            <span
              className={cn(
                "text-xs font-medium tabular-nums",
                disk.level === "critical" ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {disk.usedPercent}% used
            </span>
          </div>

          <div
            role="progressbar"
            aria-label="Disk used"
            aria-valuenow={disk.usedPercent}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              data-level={disk.level === "critical" ? "error" : disk.level === "warning" ? "warning" : "ok"}
              className={cn("h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none", barTone)}
              style={{ width: `${Math.min(100, Math.max(0, disk.usedPercent))}%` }}
            />
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {state.awake ? "Disk capacity is not available yet." : "Disk usage is unavailable while your workspace is asleep."}
        </p>
      )}

      {state.lowSpace && (
        <div
          role="status"
          data-testid={state.lowSpaceUnfixable ? "ss-unfixable" : "ss-low-space"}
          className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <IconAlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <p className="min-w-0 leading-relaxed">
            {state.lowSpaceUnfixable
              ? "Disk space is low, and nothing of yours is safe to remove. Space is held by protected folders (Projects, Artifacts) or other users sharing this disk."
              : "Disk space is running low. Analyze and clean up unused agent data below."}
          </p>
        </div>
      )}

      {!state.awake && (
        <div
          data-testid="ss-asleep"
          className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          <IconLock size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
          <p className="min-w-0 leading-relaxed">
            Your workspace is asleep or locked. Showing cached results until it wakes up.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground" data-testid="ss-schedule">
        <span className="min-w-0 break-words" data-testid="ss-last">{lastRunLine}</span>
        <span className="tabular-nums">
          {modeLabel}
          {nextSchedule ? ` · ${nextSchedule}` : ""}
        </span>
      </div>

      {running && (
        <RunningStrip
          phase={runningPhase}
          category={liveEvent?.category}
          categoriesDone={liveEvent?.categoriesDone}
          categoriesTotal={liveEvent?.categoriesTotal}
          items={liveEvent?.items}
          bytes={liveEvent?.bytes}
          freedBytes={liveEvent?.freedBytes}
          cancelling={cancelling}
          onCancel={onCancel}
        />
      )}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {selectedCount > 0 && selectedBytes > 0 ? (
          <>
            <Button
              type="button"
              size="sm"
              className="flex-1 sm:flex-none"
              disabled={!canClean}
              onClick={onRequestClean}
            >
              <IconTrash size={14} aria-hidden="true" />
              Clean up {formatBytes(selectedBytes)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={running || !state.awake}
              onClick={onScan}
            >
              <IconRefresh size={14} aria-hidden="true" />
              Analyze
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="sm"
            className="flex-1 sm:flex-none"
            disabled={running || !state.awake}
            onClick={onScan}
          >
            <IconRefresh size={14} aria-hidden="true" />
            {running ? "Analyzing…" : hasAnalysis ? "Analyze again" : "Analyze"}
          </Button>
        )}

        {!running && hasAnalysis && selectedBytes === 0 && (
          <span className="min-w-0 break-words text-xs text-muted-foreground" data-testid="ss-nothing">
            {previewOnlyBytes > 0
              ? `${formatBytes(previewOnlyBytes)} found in preview-only categories`
              : "Nothing to clean right now"}
          </span>
        )}
      </div>
    </section>
  );
});

const ErrorBanner = memo(function ErrorBanner({
  error,
  awake,
  running,
  onRetry,
  now,
}: {
  error: { at: string; trigger: string; message: string };
  awake: boolean;
  running: boolean;
  onRetry: () => void;
  now: number;
}) {
  const explained = explainError(error.message);
  return (
    <div
      role="alert"
      data-testid="ss-error"
      className="flex items-start justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive"
    >
      <div className="flex min-w-0 items-start gap-2">
        <IconAlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <p className="font-medium">
            {triggerLabel(error.trigger)} failed ({formatRelativeTime(Date.parse(error.at), now)})
          </p>
          <p className="break-words opacity-90">{explained.summary}</p>
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={running || !awake}
        onClick={onRetry}
        className="shrink-0 border-destructive/40 text-destructive hover:bg-destructive/15"
      >
        Retry
      </Button>
    </div>
  );
});

const CategoryItemRow = memo(function CategoryItemRow({ entry }: { entry: Entry }) {
  const reasonText = explainEntryReason(entry);
  const sizeLabel = entry.bytes
    ? `${entry.bytesApprox ? "≥ " : ""}${formatBytes(entry.bytes)}`
    : entry.bytesApprox
      ? "Size unknown"
      : "—";

  return (
    <div
      className="flex items-start justify-between gap-3 px-3 py-2 text-xs"
      style={{ minHeight: ITEM_ROW_HEIGHT }}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="truncate font-mono text-[11px] text-foreground" title={entry.label}>
          {entry.label}
        </div>
        <div
          className={cn(
            "truncate text-[11px]",
            entry.attention ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground",
          )}
          title={reasonText}
        >
          {reasonText}
        </div>
      </div>
      <span className="shrink-0 pt-0.5 font-medium tabular-nums text-muted-foreground">
        {sizeLabel}
      </span>
    </div>
  );
});

const CategoryItemsList = memo(function CategoryItemsList({
  entries,
  truncated,
  hasAnalysis,
}: {
  entries: Entry[];
  truncated: boolean;
  hasAnalysis: boolean;
}) {
  const [scrollTop, setScrollTop] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);

  if (entries.length === 0) {
    return (
      <div className="border-t border-border bg-muted/20 px-3.5 py-2.5 text-xs text-muted-foreground">
        {hasAnalysis
          ? "No items found in this category during the last analysis."
          : "Run Analyze to scan items in this category."}
      </div>
    );
  }

  const virtualize = entries.length > VIRTUAL_THRESHOLD;
  const range = virtualize
    ? computeVirtualRange({
        totalCount: entries.length,
        scrollTop,
        viewportHeight: ITEM_VIEWPORT_HEIGHT,
        rowHeight: ITEM_ROW_HEIGHT,
        overscan: 4,
      })
    : { start: 0, end: entries.length, offsetTop: 0, totalHeight: entries.length * ITEM_ROW_HEIGHT };

  const visibleEntries = entries.slice(range.start, range.end);

  return (
    <div className="border-t border-border bg-muted/20">
      <div
        ref={containerRef}
        onScroll={virtualize ? (e) => setScrollTop(e.currentTarget.scrollTop) : undefined}
        className={cn("divide-y divide-border/70", virtualize && "overflow-y-auto overscroll-contain")}
        style={virtualize ? { maxHeight: ITEM_VIEWPORT_HEIGHT } : undefined}
      >
        {virtualize ? (
          <div style={{ height: range.totalHeight, position: "relative" }}>
            <div
              className="divide-y divide-border/70"
              style={{ transform: `translateY(${range.offsetTop}px)` }}
            >
              {visibleEntries.map((entry) => (
                <CategoryItemRow key={`${entry.category}:${entry.label}`} entry={entry} />
              ))}
            </div>
          </div>
        ) : (
          visibleEntries.map((entry) => (
            <CategoryItemRow key={`${entry.category}:${entry.label}`} entry={entry} />
          ))
        )}
      </div>
      {truncated && (
        <p className="border-t border-border/70 px-3 py-1.5 text-[11px] text-muted-foreground">
          Showing the top {entries.length} largest items in this category.
        </p>
      )}
    </div>
  );
});

const CategoryRow = memo(function CategoryRow({
  row,
  checked,
  expanded,
  hasAnalysis,
  toggling,
  onTogglePick,
  onToggleExpand,
  onToggleAutoClean,
}: {
  row: CategoryRowModel;
  checked: boolean;
  expanded: boolean;
  hasAnalysis: boolean;
  toggling: boolean;
  onTogglePick: (key: string) => void;
  onToggleExpand: (key: string) => void;
  onToggleAutoClean?: (key: CategoryId, enabled: boolean) => void;
}) {
  const detailsId = `ss-cat-items-${row.key}`;
  const totalCount = row.reclaimableCount + row.keptCount;

  let metricPrimary = "—";
  let metricSecondary = row.ruleText ?? "";
  if (hasAnalysis) {
    if (row.reclaimableCount > 0) {
      metricPrimary = formatBytes(row.reclaimableBytes);
      metricSecondary = `${row.reclaimableCount} ${row.reclaimableCount === 1 ? "item" : "items"}${
        row.previewOnly ? " · preview only" : ""
      }`;
    } else if (row.keptCount > 0) {
      metricPrimary = "0 B";
      metricSecondary = `${row.keptCount} kept`;
    } else {
      metricPrimary = "0 B";
      metricSecondary = row.autoCleanEnabled ? "Clean" : "Off";
    }
  } else if (!row.autoCleanEnabled) {
    metricPrimary = "Off";
    metricSecondary = row.key === "idleCheckout" ? "Preview only" : "Disabled";
  } else if (row.ruleText) {
    metricPrimary = row.ruleText;
    metricSecondary = "";
  }

  return (
    <div data-category={row.key}>
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        {row.canCleanNow ? (
          <Checkbox
            checked={checked}
            onCheckedChange={() => onTogglePick(row.key)}
            aria-label={`Include ${row.label} in cleanup`}
          />
        ) : (
          <span className="w-4 shrink-0" aria-hidden="true" />
        )}

        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => onToggleExpand(row.key)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="shrink-0 text-muted-foreground">
            {expanded ? (
              <IconChevronDown size={14} aria-hidden="true" />
            ) : (
              <IconChevronRight size={14} aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[13px] font-medium text-foreground">{row.label}</span>
              {row.attentionCount > 0 && (
                <IconAlertTriangle
                  size={12}
                  className="shrink-0 text-amber-600 dark:text-amber-400"
                  aria-label={`${row.attentionCount} kept item(s) need attention`}
                />
              )}
            </div>
            <p className="truncate text-xs text-muted-foreground">{row.description}</p>
          </div>
          <div className="shrink-0 text-right tabular-nums">
            <div
              className={cn(
                "text-[13px] font-medium",
                row.canCleanNow
                  ? "text-foreground"
                  : row.previewOnly
                    ? "text-muted-foreground"
                    : "text-muted-foreground",
              )}
            >
              {metricPrimary}
            </div>
            {metricSecondary && (
              <div className="text-[11px] text-muted-foreground">{metricSecondary}</div>
            )}
          </div>
        </button>

        {onToggleAutoClean && (
          <div className="shrink-0 pl-1" title={row.ruleText ?? "Auto-clean"}>
            <Switch
              size="sm"
              checked={row.autoCleanEnabled}
              disabled={toggling}
              aria-label={`Auto-clean ${row.label}`}
              onCheckedChange={(next) => onToggleAutoClean(row.key, next)}
            />
          </div>
        )}
      </div>

      {expanded && (
        <div id={detailsId}>
          <CategoryItemsList
            entries={row.entries}
            truncated={row.truncated}
            hasAnalysis={hasAnalysis || totalCount > 0}
          />
        </div>
      )}
    </div>
  );
});

const DiskUsageSection = memo(function DiskUsageSection({
  state,
  running,
  expanded,
  now,
}: {
  state: StorageSenseState;
  running: boolean;
  expanded: boolean;
  now: number;
}) {
  const [tab, setTab] = useState<"areas" | "folders">("areas");
  const [showAllFolders, setShowAllFolders] = useState(false);

  const usageItems = state.usage?.items ?? [];
  const maxUsage = useMemo(
    () => Math.max(1, ...usageItems.map((u) => u.bytes)),
    [usageItems],
  );
  const pendingSet = useMemo(
    () => new Set(running ? state.usage?.pending ?? [] : []),
    [running, state.usage?.pending],
  );

  const folderEntries = state.folders?.entries ?? [];
  const maxFolders = expanded || showAllFolders ? 15 : DEFAULT_FOLDERS_VISIBLE;
  const visibleFolders = useMemo(
    () => folderEntries.slice(0, maxFolders),
    [folderEntries, maxFolders],
  );
  const maxFolderBytes = Math.max(1, folderEntries[0]?.bytes ?? 1);

  const asOf =
    tab === "areas"
      ? state.usage
        ? `as of ${formatRelativeTime(state.usage.at, now)}`
        : null
      : state.folders
        ? `as of ${formatRelativeTime(state.folders.at, now)}${state.folders.partial ? " · partial" : ""}`
        : null;

  return (
    <section className="space-y-2" aria-label="What uses your disk">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h3 className="text-xs font-medium text-muted-foreground">What uses your disk</h3>
          {asOf && <span className="text-[11px] text-muted-foreground">{asOf}</span>}
        </div>
        <div
          role="tablist"
          aria-label="Disk breakdown view"
          className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-[11px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "areas"}
            onClick={() => setTab("areas")}
            className={cn(
              "rounded-md px-2 py-0.5 font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tab === "areas"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Areas
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "folders"}
            onClick={() => setTab("folders")}
            className={cn(
              "rounded-md px-2 py-0.5 font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              tab === "folders"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Top folders
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-border bg-card p-3">
        {tab === "areas" ? (
          usageItems.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {running ? "Measuring disk areas…" : "Run Analyze to see what is using space."}
            </p>
          ) : (
            <ul className="space-y-2.5" data-testid="ss-usage">
              {usageItems.map((u) => {
                const isPending = pendingSet.has(u.key);
                const pct = Math.max(2, Math.round((u.bytes / maxUsage) * 100));
                return (
                  <li key={u.key} className="space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-foreground">{u.label}</span>
                        {u.protected && (
                          <span
                            title="Protected — Storage Sense never deletes this"
                            aria-label="Protected — never removed"
                            className="shrink-0 text-muted-foreground"
                          >
                            <IconLock size={11} aria-hidden="true" />
                          </span>
                        )}
                      </span>
                      <span
                        className="shrink-0 tabular-nums text-muted-foreground"
                        data-testid={isPending ? "ss-usage-pending" : undefined}
                      >
                        {isPending
                          ? u.bytes > 0
                            ? `≥ ${formatBytes(u.bytes)} · measuring…`
                            : "measuring…"
                          : `${u.partial ? "≥ " : ""}${formatBytes(u.bytes)}`}
                      </span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn(
                          "h-full rounded-full",
                          u.protected ? "bg-muted-foreground/45" : "bg-primary/75",
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )
        ) : folderEntries.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {running ? "Scanning top folders…" : "Run Analyze to locate the largest folders."}
          </p>
        ) : (
          <div className="space-y-2.5" data-testid="ss-folders-list">
            <ul className="space-y-2.5">
              {visibleFolders.map((f) => {
                const pct = Math.max(2, Math.round((f.bytes / maxFolderBytes) * 100));
                return (
                  <li key={f.root + f.path} className="space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate font-mono text-[11px] text-foreground" title={f.label}>
                        {f.label}
                      </span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">
                        {formatBytes(f.bytes)}
                      </span>
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full bg-primary/65" style={{ width: `${pct}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
            {!expanded && folderEntries.length > DEFAULT_FOLDERS_VISIBLE && (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => setShowAllFolders((v) => !v)}
                className="w-full text-muted-foreground"
              >
                {showAllFolders ? "Show fewer" : `Show all ${Math.min(15, folderEntries.length)} folders`}
              </Button>
            )}
            {state.folders && (state.folders.partial || state.folders.unreadable > 0) && (
              <p className="text-[11px] text-muted-foreground" data-testid="ss-folders-note">
                {state.folders.partial ? "Scan reached its time limit, so sizes are lower bounds. " : ""}
                {state.folders.unreadable > 0
                  ? `${state.folders.unreadable} folder${state.folders.unreadable === 1 ? "" : "s"} could not be read.`
                  : ""}
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
});

const HistorySection = memo(function HistorySection({
  history,
  now,
}: {
  history: HistoryItem[];
  now: number;
}) {
  const [open, setOpen] = useState(false);
  if (history.length === 0) return null;

  const latest = history[0];
  const latestSummary =
    latest.status === "error"
      ? "Failed"
      : latest.cancelled
        ? "Cancelled"
        : latest.freedBytes > 0
          ? `Freed ${formatBytes(latest.freedBytes)}`
          : latest.dryRun
            ? "Preview"
            : "No changes";

  return (
    <section className="rounded-xl border border-border bg-card" aria-label="Cleanup history">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="ss-history-list"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xl"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
          {open ? (
            <IconChevronDown size={14} className="text-muted-foreground" aria-hidden="true" />
          ) : (
            <IconChevronRight size={14} className="text-muted-foreground" aria-hidden="true" />
          )}
          Run history
          <span className="font-normal text-muted-foreground tabular-nums">({history.length})</span>
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {latestSummary} · {formatRelativeTime(Date.parse(latest.at), now)}
        </span>
      </button>

      {open && (
        <ul id="ss-history-list" data-testid="ss-history" className="divide-y divide-border border-t border-border">
          {history.map((h) => {
            const absDate = formatAbsoluteDate(h.at);
            const relDate = formatRelativeTime(Date.parse(h.at), now);
            const errInfo = h.error ? explainError(h.error) : null;
            const statusText =
              h.status === "error" || h.status === "failed"
                ? errInfo?.summary ?? "Failed"
                : h.cancelled || h.status === "cancelled"
                  ? "Cancelled"
                  : h.dryRun
                    ? `Previewed ${h.removed} item${h.removed === 1 ? "" : "s"}`
                    : h.removed > 0
                      ? `Freed ${formatBytes(h.freedBytes)} (${h.removed} item${h.removed === 1 ? "" : "s"})`
                      : "Nothing needed removing";

            return (
              <li key={h.at + h.trigger} className="flex items-start justify-between gap-3 px-3.5 py-2 text-xs">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-foreground">{triggerLabel(h.trigger)}</span>
                    <span className="text-muted-foreground tabular-nums">{formatDuration(h.durationMs)}</span>
                  </div>
                  <p
                    className={cn(
                      "truncate",
                      h.status === "error" || h.status === "failed" ? "text-destructive" : "text-muted-foreground",
                    )}
                    title={h.error ?? statusText}
                  >
                    {statusText}
                  </p>
                </div>
                <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums" title={absDate}>
                  {relDate}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
});

/** Glanceable summary for the footer popover: free space, one status line, one action, top 3 categories. */
const CompactSummary = memo(function CompactSummary({
  state,
  rows,
  running,
  runningPhase,
  liveEvent,
  cancelling,
  selectedBytes,
  previewOnlyBytes,
  hasAnalysis,
  onScan,
  onRequestClean,
  onCancel,
  onOpenFull,
}: {
  state: StorageSenseState;
  rows: CategoryRowModel[];
  running: boolean;
  runningPhase: "usage" | "analyze" | "clean" | "idle";
  liveEvent?: ReportEventPayload | null;
  cancelling?: boolean;
  selectedBytes: number;
  previewOnlyBytes: number;
  hasAnalysis: boolean;
  onScan: () => void;
  onRequestClean: () => void;
  onCancel?: () => void;
  onOpenFull?: () => void;
}) {
  const disk = computeDiskSummary(state);
  const { top, more } = topReclaimable(rows, 3);
  const status = compactStatusLine({
    awake: state.awake,
    lowSpace: state.lowSpace,
    lowSpaceUnfixable: state.lowSpaceUnfixable === true,
    hasAnalysis,
    selectedBytes,
    previewOnlyBytes,
  });
  const canClean = !running && state.awake && selectedBytes > 0;
  const barTone = disk?.level === "critical" ? "bg-destructive" : disk?.level === "warning" ? "bg-amber-500" : "bg-primary";

  return (
    <div className="min-w-0 space-y-3" data-testid="storage-sense-compact">
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 truncate text-base font-semibold tabular-nums text-foreground" data-testid="ss-free">
            {disk
              ? disk.totalBytes > 0
                ? `${formatBytes(disk.freeBytes)} free`
                : `${disk.freePercent}% free`
              : "Disk usage unavailable"}
          </p>
          {disk && (
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {disk.totalBytes > 0 ? `of ${formatBytes(disk.totalBytes)}` : `${disk.usedPercent}% used`}
            </span>
          )}
        </div>
        {disk && (
          <div
            role="progressbar"
            aria-label="Disk used"
            aria-valuenow={disk.usedPercent}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-1 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              data-level={disk.level === "critical" ? "error" : disk.level === "warning" ? "warning" : "ok"}
              className={cn("h-full rounded-full", barTone)}
              style={{ width: `${Math.min(100, Math.max(0, disk.usedPercent))}%` }}
            />
          </div>
        )}
        <p
          role="status"
          className="break-words text-xs text-muted-foreground"
          data-testid={state.lowSpace ? (state.lowSpaceUnfixable ? "ss-unfixable" : "ss-low-space") : undefined}
        >
          {status}
        </p>
      </div>

      {running && (
        <RunningStrip
          phase={runningPhase}
          category={liveEvent?.category}
          categoriesDone={liveEvent?.categoriesDone}
          categoriesTotal={liveEvent?.categoriesTotal}
          items={liveEvent?.items}
          bytes={liveEvent?.bytes}
          freedBytes={liveEvent?.freedBytes}
          cancelling={cancelling}
          onCancel={onCancel}
        />
      )}

      {selectedBytes > 0 ? (
        <Button type="button" size="sm" className="w-full" disabled={!canClean} onClick={onRequestClean}>
          <IconTrash size={14} aria-hidden="true" />
          Clean up {formatBytes(selectedBytes)}
        </Button>
      ) : (
        <Button type="button" size="sm" className="w-full" disabled={running || !state.awake} onClick={onScan}>
          <IconRefresh size={14} aria-hidden="true" />
          {running ? "Analyzing…" : hasAnalysis ? "Analyze again" : "Analyze"}
        </Button>
      )}

      {top.length > 0 && (
        <ul className="divide-y divide-border border-y border-border text-xs" aria-label="Largest reclaimable categories">
          {top.map((r) => (
            <li key={r.key} className="flex items-baseline justify-between gap-3 py-1.5" data-category={r.key}>
              <span className="min-w-0 truncate text-foreground">{r.label}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{formatBytes(r.reclaimableBytes)}</span>
            </li>
          ))}
          {more > 0 && (
            <li className="py-1.5 text-muted-foreground">
              {more} more {more === 1 ? "category" : "categories"} in the full view
            </li>
          )}
        </ul>
      )}

      {onOpenFull && (
        <div className="flex justify-end">
          <Button type="button" variant="ghost" size="xs" onClick={onOpenFull} className="-mr-1.5 text-muted-foreground hover:text-foreground">
            Open full view
            <IconChevronRight size={12} aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  );
});

/**
 * Storage Sense manager: disk summary + primary Analyze/Clean actions, expandable per-category list with auto-clean switches,
 * disk usage breakdown, collapsed run history, and secondary Settings dialog.
 */
export function StorageSenseView({
  state,
  busy,
  expanded = false,
  compact = false,
  onOpenFull,
  onScan,
  onClean,
  onCancel,
  cancelling = false,
  liveEvent = null,
  savedSettings = null,
  onToggleCategory,
  onSaveSettings,
  onOpenPluginSettings,
  now = Date.now(),
}: ViewProps) {
  const [unticked, setUnticked] = useState<Set<string>>(() => new Set());
  const [expandedCats, setExpandedCats] = useState<Set<string>>(() => new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);

  const activity =
    state.activity && now - state.activity.startedAt < ACTIVITY_MAX_MS ? state.activity : null;
  const runningFromEvent = liveEvent?.running === true;
  const running = busy !== null || activity !== null || runningFromEvent;
  const runningPhase: "usage" | "analyze" | "clean" | "idle" =
    busy === "clean" || activity?.kind === "clean" || liveEvent?.phase === "clean"
      ? "clean"
      : liveEvent?.phase === "usage"
        ? "usage"
        : running
          ? "analyze"
          : "idle";

  const progressMap = (running ? activity?.progress : undefined) ?? state.report?.progress ?? state.analysis?.report.progress;

  const categoryRows = useMemo(
    () => buildCategoryRows(state, progressMap),
    [state, progressMap],
  );

  const pickedRows = useMemo(
    () => categoryRows.filter((r) => r.canCleanNow && !unticked.has(r.key)),
    [categoryRows, unticked],
  );

  const selectedBytes = useMemo(
    () => pickedRows.reduce((sum, r) => sum + r.reclaimableBytes, 0),
    [pickedRows],
  );

  const selectedCount = useMemo(
    () => pickedRows.reduce((sum, r) => sum + r.reclaimableCount, 0),
    [pickedRows],
  );

  const previewOnlyBytes = useMemo(
    () => categoryRows.filter((r) => r.previewOnly).reduce((sum, r) => sum + r.reclaimableBytes, 0),
    [categoryRows],
  );

  const hasAnalysis = state.analysis?.report != null;

  const togglePick = useCallback((key: string) => {
    setUnticked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleExpand = useCallback((key: string) => {
    setExpandedCats((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const handleToggleAutoClean = useCallback(
    async (key: CategoryId, enabled: boolean) => {
      if (!onToggleCategory) return;
      setTogglingKey(key);
      try {
        await onToggleCategory(key, enabled);
      } finally {
        setTogglingKey(null);
      }
    },
    [onToggleCategory],
  );

  return (
    <div className={cn("min-w-0", !compact && "space-y-4")} data-testid="storage-sense-panel">
      {compact ? (
        <CompactSummary
          state={state}
          rows={categoryRows}
          running={running}
          runningPhase={runningPhase}
          liveEvent={liveEvent}
          cancelling={cancelling}
          selectedBytes={selectedBytes}
          previewOnlyBytes={previewOnlyBytes}
          hasAnalysis={hasAnalysis}
          onScan={onScan}
          onRequestClean={() => setConfirmOpen(true)}
          onCancel={onCancel}
          onOpenFull={onOpenFull}
        />
      ) : (<>
      <DiskSummaryCard
        state={state}
        running={running}
        runningPhase={runningPhase}
        liveEvent={liveEvent}
        cancelling={cancelling}
        selectedBytes={selectedBytes}
        selectedCount={selectedCount}
        previewOnlyBytes={previewOnlyBytes}
        hasAnalysis={hasAnalysis}
        onScan={onScan}
        onRequestClean={() => setConfirmOpen(true)}
        onCancel={onCancel}
        onOpenSettings={() => setSettingsOpen(true)}
        now={now}
      />

      {state.lastError && (
        <ErrorBanner
          error={state.lastError}
          awake={state.awake}
          running={running}
          onRetry={onScan}
          now={now}
        />
      )}

      <section className="space-y-2" aria-label="Cleanup categories">
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">Categories</h3>
          {state.analysis && (
            <span className="text-[11px] text-muted-foreground">
              Analyzed {formatRelativeTime(Date.parse(state.analysis.at), now)}
            </span>
          )}
        </div>

        <div className="divide-y divide-border rounded-xl border border-border bg-card" data-testid="ss-reclaim-list">
          {categoryRows.map((row) => (
            <CategoryRow
              key={row.key}
              row={row}
              checked={!unticked.has(row.key)}
              expanded={expandedCats.has(row.key)}
              hasAnalysis={hasAnalysis}
              toggling={togglingKey === row.key}
              onTogglePick={togglePick}
              onToggleExpand={toggleExpand}
              onToggleAutoClean={onToggleCategory ? handleToggleAutoClean : undefined}
            />
          ))}
        </div>
      </section>

      <DiskUsageSection state={state} running={running} expanded={expanded} now={now} />

      <HistorySection history={state.history} now={now} />
      </>)}

      <StorageSettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        state={state}
        savedSettings={savedSettings}
        onSave={onSaveSettings}
        onOpenPluginSettings={onOpenPluginSettings}
      />

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clean up {formatBytes(selectedBytes)}?</AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes {selectedCount} item{selectedCount === 1 ? "" : "s"} across{" "}
              {pickedRows.map((r) => r.label.toLowerCase()).join(", ")}. Running agents, unsaved work or
              unpushed commits, and Artifacts are always kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => onClean(pickedRows.map((r) => r.key))}>
              Clean up {formatBytes(selectedBytes)}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
