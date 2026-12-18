import { memo, useEffect, useMemo, useRef, useState } from "react";
import { IconArrowLeft, IconCheck, IconExternalLink, IconX } from "@tabler/icons-react";
import { AgentAvatar, Button, cn, levelMeta, markdownToHtml, toast, useInboxHost, type SessionSummary } from "@/plugins/kit";
import { relativeTime as rowTime } from "@whatsapp-shared/chat";
import type { InboxItem } from "./inbox-model";
import { findNoticeThread, noticeLevel, splitByDay, type NoticeLevel, type NoticeThread } from "./notice-groups";

const clock = (v: string) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); };
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
function dayName(v: string, now: Date) {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (sameDay(d, now)) return "Today";
  if (sameDay(d, y)) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
/** "just now", "7 min ago", "3 h ago", "2 d ago". */
export function updatedAgo(iso: string, now: Date): string {
  const s = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  if (!Number.isFinite(s) || s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return m + " min ago";
  const h = Math.round(m / 60);
  return h < 24 ? h + " h ago" : Math.round(h / 24) + " d ago";
}

/** A filled circle tinted by level with the level icon; the agent's avatar when the notice comes from an agent. */
export function NoticeAvatar({ level, session, sessionId, size = 48 }: { level: NoticeLevel; session: SessionSummary | null; sessionId: string | null; size?: number }) {
  if (sessionId || session) {
    return <span className="wa-floq-av wa-floq-av-agent" style={{ width: size, height: size }} aria-hidden="true">
      {session ? <AgentAvatar session={session} size={size} /> : <AgentAvatar session={{ id: sessionId!, provider: "claude" }} size={size} />}
    </span>;
  }
  const Icon = levelMeta[level].Icon;
  return <span className="wa-notice-av" data-level={level} style={{ width: size, height: size }} aria-hidden="true"><Icon size={Math.round(size * 0.48)} stroke={1.8} /></span>;
}

const oneLine = (s: string | null | undefined) => (s ?? "").replace(/[*_#>`]/g, "").replace(/\s+/g, " ").trim();

export const NoticeRow = memo(function NoticeRow({ thread, selected, now, session, onSelect, searchIndex }: {
  thread: NoticeThread<InboxItem>; selected: boolean; now: Date; session: SessionSummary | null; onSelect: (id: string) => void; searchIndex?: number;
}) {
  const { latest, count, unread, level } = thread;
  const preview = oneLine(latest.body) || (latest.category ? latest.category[0]!.toUpperCase() + latest.category.slice(1) : "Notice");
  const label = [latest.title, preview, count > 1 ? count + " notices" : "", unread ? unread + " unread" : "", levelMeta[level].label].filter(Boolean).join(", ");
  return (
    <li className="wa-rowwrap" data-inbox-id={thread.rowId} data-inbox-kind="notice" data-level={level}>
      <button type="button" data-inbox-search-index={searchIndex} className={cn("wa-row", unread > 0 && "wa-unread")} aria-current={selected ? "true" : undefined} aria-label={label} onClick={() => onSelect(thread.rowId)}>
        <NoticeAvatar level={level} session={session} sessionId={latest.sessionId} />
        <span className="wa-body">
          <span className="wa-line"><span className="wa-name">{latest.title}</span><span className="wa-time">{rowTime(thread.lastAt, now)}</span></span>
          <span className="wa-line">
            <span className="wa-preview"><span>{preview}</span></span>
            {count > 1 && <span className="wa-notice-count" aria-hidden="true">{count}</span>}
            {unread > 0 && <span className="wa-pill" role="img" aria-label={unread + " unread"}>{unread > 99 ? "99+" : unread}</span>}
          </span>
        </span>
      </button>
    </li>
  );
});

function NoticeBubble({ item, last }: { item: InboxItem; last: boolean }) {
  const level = noticeLevel(item.level);
  const { Icon, label } = levelMeta[level];
  const html = useMemo(() => (item.body ? markdownToHtml(item.body) : ""), [item.body]);
  return (
    <div className="wa-agent-msg wa-notice-msg" data-direction="agent" data-first="true" data-last={last ? "true" : undefined}>
      <article className="wa-agent-bubble wa-notice-bubble" data-level={level} aria-label={item.title + ", " + label}>
        <span className="wa-notice-title"><Icon size={16} stroke={1.9} aria-hidden="true" /><b>{item.title}</b></span>
        {html && <div className="wa-md wa-notice-body" dangerouslySetInnerHTML={{ __html: html }} />}
        <time className="wa-agent-time" dateTime={item.createdAt}>{clock(item.createdAt)}</time>
      </article>
    </div>
  );
}

/** Right pane for a group of system notices: a WhatsApp-like thread, newest at the bottom, with the action under the newest. */
export function NoticeThreadDetail({ rowId, now, onBack }: { rowId: string; now: Date; onBack: () => void }) {
  const { floqItems, getNotification, runNotificationAction, runPluginNotificationAction, dismissNotices, markFloqRead, getSession, getProjectName } = useInboxHost();
  const thread = useMemo(() => findNoticeThread(floqItems, rowId), [floqItems, rowId]);
  const lastKey = useRef("");
  const logRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState("");
  // Keep the last thread on screen while it is dismissed.
  const shown = useRef<NoticeThread<InboxItem> | null>(null);
  if (thread) shown.current = thread;
  const t = thread ?? shown.current;
  const newestId = t?.latest.id ?? "";
  useEffect(() => {
    const el = logRef.current;
    if (el && lastKey.current !== rowId + ":" + newestId) { el.scrollTop = el.scrollHeight; lastKey.current = rowId + ":" + newestId; }
  });
  if (!t) return null;
  const latest = t.latest;
  const notification = getNotification(latest.refId);
  const action = notification?.action ?? null;
  const openLabel = action?.label ?? (notification?.plugin?.target ? "Open" : null);
  const session = getSession(latest.sessionId);
  const origin = session?.title || latest.sessionTitle || (latest.category ? latest.category[0]!.toUpperCase() + latest.category.slice(1) : "System");
  const project = getProjectName(latest.projectId);
  const subtitle = [origin, t.count + (t.count === 1 ? " notice" : " notices"), project, "updated " + updatedAgo(t.lastAt, now)].filter(Boolean).join(" · ");
  const days = splitByDay(t.items);
  const unreadIds = t.items.filter((x) => !x.read).map((x) => x.id);

  async function pluginAction(id: string) {
    if (!notification || busy) return;
    setBusy(id);
    try { await runPluginNotificationAction(notification.id, id); toast.success("Done"); }
    catch (e) { toast.error("Action failed", { description: e instanceof Error ? e.message : "Something went wrong." }); }
    finally { setBusy(""); }
  }
  const dismiss = () => { dismissNotices(t.items.map((x) => x.id)); onBack(); };

  return (
    <section className="wa-pane wa-chat-pane wa-floq-pane wa-notice-pane" aria-label={"Notices: " + latest.title}>
      <div className="wa-head wa-chat-head floq-sticky-head">
        <Button type="button" variant="ghost" size="icon" className="wa-iconbtn wa-back" aria-label="Back to inbox" onClick={onBack}><IconArrowLeft size={20} aria-hidden="true" /></Button>
        <NoticeAvatar level={t.level} session={session} sessionId={latest.sessionId} size={36} />
        <div className="wa-who" title={latest.title}><b>{latest.title}</b><span>{subtitle}</span></div>
        <div className="wa-head-actions">
          {unreadIds.length > 0 && <Button type="button" variant="ghost" size="sm" onClick={() => markFloqRead(unreadIds)}><IconCheck size={14} aria-hidden="true" />Mark read</Button>}
          <Button type="button" variant="ghost" size="sm" onClick={dismiss}><IconX size={14} aria-hidden="true" />Dismiss</Button>
        </div>
      </div>
      <div className="wa-agent-log wa-notice-log" ref={logRef} role="log" aria-label="Notices, oldest first">
        <div className="wa-notice-col">
          {days.map((g) => (
            <div key={g.day} role="group" aria-label={dayName(g.items[0]!.createdAt, now)}>
              <div className="wa-agent-day"><span>{dayName(g.items[0]!.createdAt, now)}</span></div>
              {g.items.map((item) => <NoticeBubble key={item.id} item={item} last={item.id === latest.id} />)}
            </div>
          ))}
          {(openLabel || notification?.plugin?.actions.length) ? (
            <div className="wa-notice-cta" role="group" aria-label="Actions for the newest notice">
              {notification && openLabel && <Button type="button" size="sm" onClick={() => runNotificationAction(notification)}><IconExternalLink size={15} aria-hidden="true" />{openLabel}</Button>}
              {notification?.plugin?.actions.map((a) => <Button key={a.id} type="button" variant="outline" size="sm" disabled={busy !== ""} onClick={() => void pluginAction(a.id)}>{busy === a.id ? "Working…" : a.label}</Button>)}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
