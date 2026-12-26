import { memo, useCallback, useMemo, useRef, useState, type KeyboardEvent } from "react";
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
  computeVirtualRange,
  explainEntryReason,
  explainError,
  formatAbsoluteDate,
  formatBytes,
  formatDuration,
  formatLastRunLine,
  formatRelativeTime,
  formatWhen,
  fullViewStatusLine,
  partitionCategoryRows,
  rule,
  size,
  topReclaimable,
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
  /** True when hosted inside the Dialog shell that already provides the "Storage" header. */
  inDialog?: boolean;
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
      <div className="space-y-3 border-b border-border pb-4">
        <div className="flex items-center justify-between gap-2">
          <Skeleton className="h-7 w-40" rows={1} />
          <Skeleton className="h-4 w-36" rows={1} />
        </div>
        <Skeleton className="h-2 w-full rounded-full" rows={1} />
        <Skeleton className="h-4 w-64" rows={1} />
        <div className="flex items-center justify-between gap-2 pt-1">
          <Skeleton className="h-8 w-36" rows={1} />
          <Skeleton className="h-8 w-20" rows={1} />
        </div>
      </div>
      <div className="divide-y divide-border rounded-xl border border-border bg-card">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-4 w-36" rows={1} />
              <Skeleton className="h-3 w-64" rows={1} />
            </div>
            <Skeleton className="h-5 w-20" rows={1} />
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
  inline = false,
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
  inline?: boolean;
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
      className={cn(
        "space-y-1.5",
        !inline && "rounded-lg border border-border bg-muted/40 px-3 py-2.5",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-medium text-foreground">
            {phaseTitle}
            {details.length > 0 && (
              <span className="font-normal text-muted-foreground tabular-nums">
                {" · "}
                {details.join(" · ")}
              </span>
            )}
          </p>
        </div>
        {!inline && onCancel && (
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

const DiskSummarySection = memo(function DiskSummarySection({
  state,
  inDialog,
  running,
  runningPhase,
  liveEvent,
  cancelling,
  selectedBytes,
  selectedCount,
  selectedCategories,
  previewOnlyBytes,
  hasAnalysis,
  onScan,
  onRequestClean,
  onCancel,
  onOpenSettings,
  now,
}: {
  state: StorageSenseState;
  inDialog: boolean;
  running: boolean;
  runningPhase: "usage" | "analyze" | "clean" | "idle";
  liveEvent?: ReportEventPayload | null;
  cancelling?: boolean;
  selectedBytes: number;
  selectedCount: number;
  selectedCategories: number;
  previewOnlyBytes: number;
  hasAnalysis: boolean;
  onScan: () => void;
  onRequestClean: () => void;
  onCancel?: () => void;
  onOpenSettings: () => void;
  now: number;
}) {
  const disk = computeDiskSummary(state);
  const lastRunLine = formatLastRunLine(state, now);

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

  const scheduleSummary = `${modeLabel}${nextSchedule ? ` · ${nextSchedule}` : ""}`;
  const status = fullViewStatusLine({
    awake: state.awake,
    lowSpace: state.lowSpace,
    lowSpaceUnfixable: state.lowSpaceUnfixable === true,
    hasAnalysis,
    selectedBytes,
    selectedCategories,
    previewOnlyBytes,
    lastError: state.lastError,
    now,
  });

  const canClean = !running && state.awake && selectedCount > 0 && selectedBytes > 0;
  // Red appears at most once: on the critical disk bar, or on the error/critical text when no red bar is shown.
  const showRedBar = disk?.level === "critical" && !status.isError;
  const barTone = showRedBar
    ? "bg-destructive"
    : disk?.level === "warning"
      ? "bg-amber-500"
      : "bg-primary";

  return (
    <section className="space-y-3 border-b border-border pb-4" aria-label="Disk summary">
      {!inDialog && (
        <div className="space-y-1">
          <h2 className="text-base font-medium leading-none text-foreground">Storage</h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Safely removes leftover agent data. Active sessions, unsaved git work, and Artifacts are never touched.
          </p>
        </div>
      )}

      {disk ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <span
              className="text-2xl font-semibold tracking-tight tabular-nums text-foreground"
              data-testid="ss-free"
            >
              {disk.totalBytes > 0 ? `${formatBytes(disk.freeBytes)} free` : `${disk.freePercent}% free`}
            </span>
            <span className="text-xs tabular-nums text-muted-foreground">
              {disk.totalBytes > 0
                ? `${formatBytes(disk.usedBytes)} used of ${formatBytes(disk.totalBytes)} · ${disk.usedPercent}% used`
                : `${disk.usedPercent}% used`}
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
              className={cn(
                "h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none",
                barTone,
              )}
              style={{ width: `${Math.min(100, Math.max(0, disk.usedPercent))}%` }}
            />
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {state.awake ? "Disk capacity is not available yet." : "Disk usage is unavailable while your workspace is asleep."}
        </p>
      )}

      <div className="space-y-1">
        {running ? (
          <RunningStrip
            inline
            phase={runningPhase}
            category={liveEvent?.category}
            categoriesDone={liveEvent?.categoriesDone}
            categoriesTotal={liveEvent?.categoriesTotal}
            items={liveEvent?.items}
            bytes={liveEvent?.bytes}
            freedBytes={liveEvent?.freedBytes}
          />
        ) : status.isError ? (
          <div
            role="alert"
            data-testid="ss-error"
            className="flex items-start gap-2 text-xs text-destructive"
          >
            <IconAlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <p className="min-w-0 leading-relaxed">{status.text}</p>
          </div>
        ) : status.tone === "critical" ? (
          <div
            role="status"
            data-testid={state.lowSpaceUnfixable ? "ss-unfixable" : "ss-low-space"}
            className={cn(
              "flex items-start gap-2 text-xs font-medium",
              showRedBar ? "text-foreground" : "text-destructive",
            )}
          >
            <IconAlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <p className="min-w-0 leading-relaxed">{status.text}</p>
          </div>
        ) : !state.awake ? (
          <div
            role="status"
            data-testid="ss-asleep"
            className="flex items-start gap-2 text-xs text-muted-foreground"
          >
            <IconLock size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <p className="min-w-0 leading-relaxed">{status.text}</p>
          </div>
        ) : (
          <p
            role="status"
            data-testid={hasAnalysis && selectedBytes === 0 ? "ss-nothing" : undefined}
            className={cn(
              "min-w-0 text-xs leading-relaxed",
              status.tone === "normal" ? "font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            {status.text}
          </p>
        )}

        <p
          className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] tabular-nums text-muted-foreground"
          data-testid="ss-schedule"
        >
          {lastRunLine && (
            <>
              <span data-testid="ss-last">{lastRunLine}</span>
              <span aria-hidden="true">·</span>
            </>
          )}
          <span>{scheduleSummary}</span>
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="flex flex-wrap items-center gap-2">
          {running ? (
            onCancel && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={cancelling}
                onClick={onCancel}
              >
                <IconX size={14} aria-hidden="true" />
                {cancelling ? "Cancelling…" : "Cancel"}
              </Button>
            )
          ) : selectedCount > 0 && selectedBytes > 0 ? (
            <>
              <Button
                type="button"
                size="sm"
                disabled={!canClean}
                onClick={onRequestClean}
              >
                <IconTrash size={14} aria-hidden="true" />
                Clean up {formatBytes(selectedBytes)}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!state.awake}
                onClick={onScan}
              >
                <IconRefresh size={14} aria-hidden="true" />
                {status.isError ? "Retry" : "Analyze"}
              </Button>
            </>
          ) : status.isError ? (
            <Button
              type="button"
              size="sm"
              disabled={!state.awake}
              onClick={onScan}
            >
              <IconRefresh size={14} aria-hidden="true" />
              Retry
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={!state.awake}
              onClick={onScan}
            >
              <IconRefresh size={14} aria-hidden="true" />
              {hasAnalysis ? "Analyze again" : "Analyze"}
            </Button>
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onOpenSettings}
          aria-label="Storage Sense settings"
          className="text-muted-foreground hover:text-foreground"
        >
          <IconSettings size={14} aria-hidden="true" />
          Settings
        </Button>
      </div>
    </section>
  );
});

const CategoryItemRow = memo(function CategoryItemRow({
  entry,
  virtualize,
}: {
  entry: Entry;
  virtualize: boolean;
}) {
  const reasonText = explainEntryReason(entry);
  const sizeLabel = entry.bytes
    ? `${entry.bytesApprox ? "≥ " : ""}${formatBytes(entry.bytes)}`
    : entry.bytesApprox
      ? "Size unknown"
      : "—";

  return (
    <div
      className="flex items-start justify-between gap-3 px-4 py-2 text-xs"
      style={{ minHeight: ITEM_ROW_HEIGHT }}
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div
          className={cn(
            "font-mono text-[11px] text-foreground",
            virtualize ? "truncate" : "break-all",
          )}
          title={entry.label}
        >
          {entry.label}
        </div>
        <div
          className={cn(
            "text-[11px] leading-relaxed",
            virtualize ? "truncate" : "break-words",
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
      <div className="border-t border-border bg-muted/25 px-4 py-2.5 text-xs text-muted-foreground">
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
    <div className="border-t border-border bg-muted/25">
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
                <CategoryItemRow
                  key={`${entry.category}:${entry.label}`}
                  entry={entry}
                  virtualize
                />
              ))}
            </div>
          </div>
        ) : (
          visibleEntries.map((entry) => (
            <CategoryItemRow
              key={`${entry.category}:${entry.label}`}
              entry={entry}
              virtualize={false}
            />
          ))
        )}
      </div>
      {truncated && (
        <p className="border-t border-border/70 px-4 py-1.5 text-[11px] text-muted-foreground">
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
  showSelectionSlot,
  toggling,
  onTogglePick,
  onToggleExpand,
  onToggleAutoClean,
}: {
  row: CategoryRowModel;
  checked: boolean;
  expanded: boolean;
  hasAnalysis: boolean;
  showSelectionSlot: boolean;
  toggling: boolean;
  onTogglePick: (key: string) => void;
  onToggleExpand: (key: string) => void;
  onToggleAutoClean?: (key: CategoryId, enabled: boolean) => void;
}) {
  const detailsId = `ss-cat-items-${row.key}`;
  const switchId = `ss-auto-${row.key}`;
  const totalCount = row.reclaimableCount + row.keptCount;
  const hasItemsToInspect = row.entries.length > 0;

  let metricPrimary = "—";
  let metricSecondary = "Not analyzed";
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
      metricSecondary = "Empty";
    }
  } else if (!row.autoCleanEnabled) {
    metricSecondary = row.key === "idleCheckout" ? "Preview only" : "Auto-clean off";
  }

  const ruleSummary = row.autoCleanEnabled
    ? row.ruleText ?? "Enabled"
    : row.key === "idleCheckout"
      ? "Auto-clean off · preview only"
      : "Auto-clean off";

  return (
    <div data-category={row.key}>
      <div className="flex flex-col gap-2.5 px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          {showSelectionSlot && (
            row.canCleanNow ? (
              <Checkbox
                checked={checked}
                onCheckedChange={() => onTogglePick(row.key)}
                aria-label={`Include ${row.label} in cleanup`}
                className="mt-0.5"
              />
            ) : (
              <span className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            )
          )}

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-[13px] font-medium text-foreground">{row.label}</span>
              {row.attentionCount > 0 && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-600 dark:text-amber-400">
                  <IconAlertTriangle size={12} aria-hidden="true" />
                  {row.attentionCount} kept needs attention
                </span>
              )}
            </div>

            <p className="text-xs leading-relaxed text-muted-foreground">{row.description}</p>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px] text-muted-foreground">
              <span>{ruleSummary}</span>
              {hasItemsToInspect ? (
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={detailsId}
                  onClick={() => onToggleExpand(row.key)}
                  className="-mx-1.5 inline-flex min-h-6 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-foreground/85 outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {expanded ? (
                    <IconChevronDown size={13} aria-hidden="true" />
                  ) : (
                    <IconChevronRight size={13} aria-hidden="true" />
                  )}
                  {expanded
                    ? "Hide items"
                    : `View ${row.entries.length} ${row.entries.length === 1 ? "item" : "items"}`}
                </button>
              ) : (
                hasAnalysis && totalCount > 0 && (
                  <span className="tabular-nums">
                    {totalCount} {totalCount === 1 ? "item" : "items"}
                  </span>
                )
              )}
            </div>
          </div>
        </div>

        <div
          className={cn(
            "flex shrink-0 items-center justify-between gap-4 sm:justify-end",
            showSelectionSlot ? "pl-7 sm:pl-0" : "pl-0",
          )}
        >
          <div className="text-left tabular-nums sm:min-w-20 sm:text-right">
            <div
              className={cn(
                "text-[13px] font-semibold",
                row.reclaimableBytes > 0 ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {metricPrimary}
            </div>
            <div className="text-[11px] text-muted-foreground">{metricSecondary}</div>
          </div>

          {onToggleAutoClean && (
            <label
              htmlFor={switchId}
              className="inline-flex min-h-6 cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none"
            >
              <span>Auto-clean</span>
              <Switch
                id={switchId}
                size="sm"
                checked={row.autoCleanEnabled}
                disabled={toggling}
                onCheckedChange={(next) => onToggleAutoClean(row.key, next)}
              />
            </label>
          )}
        </div>
      </div>

      {expanded && hasItemsToInspect && (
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

  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const next = tab === "areas" ? "folders" : "areas";
      setTab(next);
      document.getElementById(`ss-tab-${next}`)?.focus();
    }
  };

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
            id="ss-tab-areas"
            type="button"
            role="tab"
            aria-selected={tab === "areas"}
            aria-controls="ss-tabpanel-areas"
            tabIndex={tab === "areas" ? 0 : -1}
            onClick={() => setTab("areas")}
            onKeyDown={onTabKeyDown}
            className={cn(
              "min-h-6 rounded-md px-2.5 py-0.5 font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              tab === "areas"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Areas
          </button>
          <button
            id="ss-tab-folders"
            type="button"
            role="tab"
            aria-selected={tab === "folders"}
            aria-controls="ss-tabpanel-folders"
            tabIndex={tab === "folders" ? 0 : -1}
            onClick={() => setTab("folders")}
            onKeyDown={onTabKeyDown}
            className={cn(
              "min-h-6 rounded-md px-2.5 py-0.5 font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              tab === "folders"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Top folders
          </button>
        </div>
      </div>

      <div
        id={tab === "areas" ? "ss-tabpanel-areas" : "ss-tabpanel-folders"}
        role="tabpanel"
        aria-labelledby={tab === "areas" ? "ss-tab-areas" : "ss-tab-folders"}
        className="rounded-xl border border-border bg-card p-3.5"
      >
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
                      <span
                        className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground"
                        title={f.label}
                      >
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
        className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
          {open ? (
            <IconChevronDown size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          ) : (
            <IconChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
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
              <li key={h.at + h.trigger} className="flex items-start justify-between gap-3 px-4 py-2.5 text-xs">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-medium text-foreground">{triggerLabel(h.trigger)}</span>
                    <span className="text-muted-foreground tabular-nums">{formatDuration(h.durationMs)}</span>
                  </div>
                  <p
                    className={cn(
                      "break-words",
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
  inDialog = false,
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
  const [showEmptyCats, setShowEmptyCats] = useState(false);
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

  const hasAnalysis = state.analysis?.report != null;
  const { active: activeRows, empty: emptyRows } = useMemo(
    () => partitionCategoryRows(categoryRows, hasAnalysis),
    [categoryRows, hasAnalysis],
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

  const activeHasSelectionSlot = useMemo(
    () => activeRows.some((r) => r.canCleanNow),
    [activeRows],
  );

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
    <div className={cn("min-w-0", !compact && "space-y-5")} data-testid="storage-sense-panel">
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
      ) : (
        <>
          <DiskSummarySection
            state={state}
            inDialog={inDialog}
            running={running}
            runningPhase={runningPhase}
            liveEvent={liveEvent}
            cancelling={cancelling}
            selectedBytes={selectedBytes}
            selectedCount={selectedCount}
            selectedCategories={pickedRows.length}
            previewOnlyBytes={previewOnlyBytes}
            hasAnalysis={hasAnalysis}
            onScan={onScan}
            onRequestClean={() => setConfirmOpen(true)}
            onCancel={onCancel}
            onOpenSettings={() => setSettingsOpen(true)}
            now={now}
          />

          <section className="space-y-2.5" aria-label="Cleanup categories">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-xs font-medium text-muted-foreground">Cleanup categories</h3>
              {state.analysis && (
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  Analyzed {formatRelativeTime(Date.parse(state.analysis.at), now)}
                </span>
              )}
            </div>

            {activeRows.length > 0 && (
              <div
                className="divide-y divide-border rounded-xl border border-border bg-card"
                data-testid="ss-reclaim-list"
              >
                {activeRows.map((row) => (
                  <CategoryRow
                    key={row.key}
                    row={row}
                    checked={!unticked.has(row.key)}
                    expanded={expandedCats.has(row.key)}
                    hasAnalysis={hasAnalysis}
                    showSelectionSlot={activeHasSelectionSlot}
                    toggling={togglingKey === row.key}
                    onTogglePick={togglePick}
                    onToggleExpand={toggleExpand}
                    onToggleAutoClean={onToggleCategory ? handleToggleAutoClean : undefined}
                  />
                ))}
              </div>
            )}

            {emptyRows.length > 0 && (
              <div
                className="rounded-xl border border-border bg-card"
                data-testid="ss-empty-categories"
              >
                <button
                  type="button"
                  aria-expanded={showEmptyCats}
                  aria-controls="ss-empty-categories-list"
                  onClick={() => setShowEmptyCats((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
                    {showEmptyCats ? (
                      <IconChevronDown size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    ) : (
                      <IconChevronRight size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    )}
                    Nothing to clean
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {emptyRows.length} {emptyRows.length === 1 ? "category" : "categories"}
                  </span>
                </button>

                {showEmptyCats && (
                  <div
                    id="ss-empty-categories-list"
                    className="divide-y divide-border border-t border-border"
                  >
                    {emptyRows.map((row) => (
                      <CategoryRow
                        key={row.key}
                        row={row}
                        checked={!unticked.has(row.key)}
                        expanded={expandedCats.has(row.key)}
                        hasAnalysis={hasAnalysis}
                        showSelectionSlot={false}
                        toggling={togglingKey === row.key}
                        onTogglePick={togglePick}
                        onToggleExpand={toggleExpand}
                        onToggleAutoClean={onToggleCategory ? handleToggleAutoClean : undefined}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          <DiskUsageSection state={state} running={running} expanded={expanded} now={now} />

          <HistorySection history={state.history} now={now} />
        </>
      )}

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
