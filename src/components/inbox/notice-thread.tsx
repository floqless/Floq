import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IconExternalLink, IconTrash } from "@/components/icons";
import { cn } from "cn";
import { AgentAvatar } from "@/components/agents/agent-avatar";
import { levelMeta } from "@/components/notifications/level";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { errorMessage } from "@/lib/runtime/store";
import { dayLabel, useNow } from "./format";
import type { InboxItem } from "./inbox-model";
import { findNoticeThread, noticeLevel, splitByDay, type NoticeLevel } from "./notice-groups";
import { COLUMN, DaySeparator, Entry, MessageText, PaneTitle } from "./parts";
import { useInbox } from "./use-inbox";

/** The agent a notice is about, or the level of the notice. */
export function NoticeAvatar({ item, level, size }: { item: InboxItem; level: NoticeLevel; size: number }) {
  const { getSession } = useInbox();
  const session = getSession(item.sessionId);
  if (item.sessionId) return <AgentAvatar session={session ?? { id: item.sessionId, provider: item.provider ?? "claude" }} size={size} badge={!!(session || item.provider)} />;
  const { Icon, tone } = levelMeta[level];
  return <span className="grid shrink-0 place-items-center rounded-full bg-foreground/7" style={{ width: size, height: size }} aria-hidden="true"><Icon className={cn("size-1/2", tone)} stroke={1.75} /></span>;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One notice, or every repeat of it, oldest first. The actions belong to the newest. */
export function NoticeThread({ rowId, onBack }: { rowId: string; onBack: () => void }) {
  const { items, getNotification, runNotification, runPluginAction, dismissNotices, getSession, getProjectName } = useInbox();
  const now = useNow();
  const thread = useMemo(() => {
    const found = findNoticeThread(items, rowId);
    if (found) return { items: found.items, latest: found.latest, level: found.level };
    const single = items.find((x) => x.id === rowId);
    return single ? { items: [single], latest: single, level: noticeLevel(single.level) } : null;
  }, [items, rowId]);
  const [busy, setBusy] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const newest = thread?.latest.id;
  useLayoutEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [newest]);
  useEffect(() => { if (!thread) onBack(); }, [thread, onBack]);
  if (!thread) return null;

  const { latest, level } = thread;
  const notification = getNotification(latest.refId);
  const open = notification?.action?.label ?? (notification?.plugin?.target ? "Open" : null);
  const actions = notification?.plugin?.actions ?? [];
  const origin = getSession(latest.sessionId)?.title || latest.sessionTitle || capital(latest.category || "Floq");
  const act = async (id: string) => {
    if (!notification || busy) return;
    setBusy(id);
    try { await runPluginAction(notification.id, id); toast.success("Done"); }
    catch (e) { toast.error("That did not work", { description: errorMessage(e) }); }
    finally { setBusy(""); }
  };

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-1 flex-col" aria-label={`Update: ${latest.title}`}>
      <PaneTitle onBack={onBack} avatar={<NoticeAvatar item={latest} level={level} size={18} />} title={latest.title}
        detail={[origin, getProjectName(latest.projectId), thread.items.length > 1 ? `${thread.items.length} times` : null].filter(Boolean).join(" · ")}>
        <Button type="button" variant="ghost" size="sm" onClick={() => { dismissNotices(thread.items.map((x) => x.id)); onBack(); }}><IconTrash aria-hidden="true" />Dismiss</Button>
      </PaneTitle>
      <div ref={log} role="log" tabIndex={0} aria-label="Updates, oldest first" className="min-h-0 flex-1 overflow-y-auto py-5 outline-none focus-visible:inset-ring-2 focus-visible:inset-ring-ring">
        <div className={COLUMN}>
          {splitByDay(thread.items).map((group) => (
            <div key={group.day} className="mt-6 first:mt-0">
              <DaySeparator label={dayLabel(group.items[0]!.createdAt, now)} />
              {group.items.map((item) => {
                const itemLevel = noticeLevel(item.level);
                return (
                  <Entry key={item.id} avatar={<NoticeAvatar item={item} level={itemLevel} size={32} />} name={origin} at={item.createdAt}>
                    <h3 className="text-sm font-medium wrap-anywhere"><span className="sr-only">{levelMeta[itemLevel].label}: </span>{item.title}</h3>
                    {item.body && <MessageText text={item.body} className="mt-0.5 text-muted-foreground" />}
                  </Entry>
                );
              })}
            </div>
          ))}
          {notification && (open || actions.length > 0) && (
            <div className="mt-3 ml-11 flex flex-wrap gap-2" role="group" aria-label="Actions for the newest update">
              {open && <Button type="button" size="sm" onClick={() => runNotification(notification)}><IconExternalLink aria-hidden="true" />{open}</Button>}
              {actions.map((a) => <Button key={a.id} type="button" variant="secondary" size="sm" disabled={busy !== ""} loading={busy === a.id} onClick={() => void act(a.id)}>{a.label}</Button>)}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
