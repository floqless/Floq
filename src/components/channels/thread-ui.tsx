import { IconAlarm, IconCalendarEvent, IconChevronDown, IconChevronUp, IconChevronsUp } from "@tabler/icons-react";
import type { ReactNode } from "react";
import { cn } from "cn";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { THREAD_PRIORITY_LABEL, THREAD_STATUS_LABEL, isThreadOverdue, isThreadScheduled } from "@/lib/channels";
import { formatDay, formatWhen } from "@/lib/project-tasks";
import type { ChannelThreadInfo, ThreadPriority, ThreadStatus } from "@/lib/runtime/types";

/** One dot per status, the same in the board, the list, the panel and the timeline. */
export const THREAD_STATUS_DOT: Record<ThreadStatus, string> = {
  open: "bg-muted-foreground/45",
  in_progress: "bg-sky-500",
  blocked: "bg-amber-500",
  done: "bg-emerald-500",
  cancelled: "bg-muted-foreground/25",
};

export function ThreadStatusDot({ status, className }: { status: ThreadStatus; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", THREAD_STATUS_DOT[status], className)} />;
}

/** Status as dot plus word, so colour is never the only signal. */
export function ThreadStatusLabel({ status, className }: { status: ThreadStatus; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs text-muted-foreground", className)}>
      <ThreadStatusDot status={status} />
      {THREAD_STATUS_LABEL[status]}
    </span>
  );
}

const PRIORITY_ICON = { urgent: IconChevronsUp, high: IconChevronUp, low: IconChevronDown } as const;
const PRIORITY_TONE: Record<ThreadPriority, string> = {
  urgent: "text-red-600 dark:text-red-400",
  high: "text-amber-700 dark:text-amber-400",
  normal: "text-muted-foreground",
  low: "text-muted-foreground",
};

/** Priority as an arrow and a word. Normal shows nothing unless `always`. */
export function ThreadPriorityMark({ priority, always = false, className }: { priority: ThreadPriority; always?: boolean; className?: string }) {
  if (priority === "normal" && !always) return null;
  const Icon = priority === "normal" ? null : PRIORITY_ICON[priority];
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-xs font-medium", PRIORITY_TONE[priority], className)}>
      {Icon && <Icon aria-hidden className="size-3.5" />}
      {THREAD_PRIORITY_LABEL[priority]}
      <span className="sr-only"> priority</span>
    </span>
  );
}

/** "Runs Dec 18, 09:00" while it waits for its start time, "Due Dec 20" (red when overdue). */
export function ThreadDates({ thread, className }: { thread: ChannelThreadInfo; className?: string }) {
  const scheduled = isThreadScheduled(thread);
  const overdue = isThreadOverdue(thread);
  if (!scheduled && !thread.dueAt) return null;
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-xs", className)}>
      {scheduled && (
        <span className="inline-flex items-center gap-1 text-muted-foreground" title="Delivered to the agent at this time">
          <IconAlarm aria-hidden className="size-3.5" />Starts {formatWhen(thread.runAt!)}
        </span>
      )}
      {thread.dueAt && (
        <span className={cn("inline-flex items-center gap-1", overdue ? "font-medium text-destructive" : "text-muted-foreground")}>
          <IconCalendarEvent aria-hidden className="size-3.5" />{overdue ? "Overdue" : "Due"} {formatDay(thread.dueAt)}
        </span>
      )}
    </span>
  );
}

/** True when a keystroke belongs to a field, a menu or a dialog rather than to a page shortcut. */
export function typingTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return true;
  if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return true;
  return !!document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]');
}

const EMPTY_VALUE = "__floq_empty__";
/** shadcn Select over a flat option list. Radix forbids "" as an item value, so "" maps to a sentinel and back. */
export function Pick({ id, value, onChange, options, className, size, label, disabled }: {
  id?: string; value: string; onChange: (value: string) => void; options: { value: string; label: ReactNode }[];
  className?: string; size?: "sm" | "default"; label?: string; disabled?: boolean;
}) {
  const wrap = (v: string) => (v === "" ? EMPTY_VALUE : v);
  return (
    <Select value={wrap(value)} onValueChange={(v) => onChange(v === EMPTY_VALUE ? "" : v)} disabled={disabled}>
      <SelectTrigger id={id} size={size} aria-label={label} className={className}><SelectValue /></SelectTrigger>
      <SelectContent position="popper" className="max-h-72">
        {options.map((o) => <SelectItem key={o.value} value={wrap(o.value)}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
