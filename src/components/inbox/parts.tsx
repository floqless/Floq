import { copyCode } from "./copy-code";
import { ChatArtifactProject, useArtifactImages } from "./chat-artifact-images";
import { useContext, useRef, useMemo, type MouseEvent, type ReactNode } from "react";
import { IconArrowLeft } from "@/components/icons";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { PageTitle } from "@/components/window/page-title";
import { addressEnd, markdownToHtml } from "@/lib/markdown-lite";
import { openExternal } from "@/lib/open-external";
import { clockTime, fullDate } from "./format";
import "./inbox.css";

export function openLink(event: MouseEvent<HTMLDivElement>) {
  copyCode(event);
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!link) return;
  event.preventDefault();
  openExternal((link as HTMLAnchorElement).href).catch(() => toast.error("Could not open the link in your browser"));
}

/** One address, opened in the browser. */
export function WebLink({ href, className }: { href: string; className?: string }) {
  return <a href={href} rel="noopener noreferrer" target="_blank" title={href} className={cn("chat-link", className)} onClick={(e) => { e.preventDefault(); openExternal(href).catch(() => toast.error("Could not open the link in your browser")); }}>{href}</a>;
}

/** Plain text, for example what a command printed, with its addresses as links. */
export function LinkedText({ text }: { text: string }) {
  const parts = useMemo(() => {
    const out: ReactNode[] = [];
    let at = 0;
    for (const found of text.matchAll(/https?:\/\/[^\s"'<>`|\\\u0000-\u001f]+/g)) {
      const end = addressEnd(found[0]);
      if (end <= "https://".length) continue;
      out.push(text.slice(at, found.index), <WebLink key={found.index} href={found[0].slice(0, end)} />);
      at = found.index + end;
    }
    out.push(text.slice(at));
    return out;
  }, [text]);
  return <>{parts}</>;
}

/** Agent text. markdownToHtml escapes all input and only emits a fixed set of tags. */
export function MessageText({ text, className }: { text: string; className?: string }) {
  const projectId = useContext(ChatArtifactProject);
  const box = useRef<HTMLDivElement>(null);
  const content = useMemo(() => ({ __html: markdownToHtml(text, { breaks: true, copyCode: true, projectId }) }), [text, projectId]);
  const images = useArtifactImages(box, content.__html, projectId);
  return <><div ref={box} className={cn("chat-text", className)} onClick={openLink} dangerouslySetInnerHTML={content} />{images}</>;
}

/** Title of what is open, in the title bar. While only one pane fits, the way back to the list is a row in the pane. */
export function PaneTitle({ avatar, title, detail, onBack, children }: { avatar: ReactNode; title: string; detail?: string; onBack?: () => void; children?: ReactNode }) {
  return (
    <>
      <PageTitle icon={avatar} title={title} detail={detail}>{children}</PageTitle>
      {onBack && <div className="shrink-0 px-3 pt-2 @3xl/inbox:hidden"><Button type="button" variant="ghost" size="sm" onClick={onBack}><IconArrowLeft aria-hidden="true" />Inbox</Button></div>}
    </>
  );
}

export function DaySeparator({ label }: { label: string }) {
  return <p className="pb-4 text-center text-xs text-muted-foreground">{label}</p>;
}

/** Face, name and time over what one speaker says. */
export function Who({ avatar, name, at, detail, className }: { avatar: ReactNode; name: ReactNode; at?: string | null; detail?: ReactNode; className?: string }) {
  return (
    <div className={cn("chat-who", className)}>
      {avatar}
      <span className="min-w-0 truncate text-sm font-semibold">{name}</span>
      {detail && <span className="min-w-0 truncate text-xs text-muted-foreground">{detail}</span>}
      {at && <time dateTime={at} title={fullDate(at)} className="shrink-0 text-xs text-muted-foreground">{clockTime(at)}</time>}
    </div>
  );
}

/** Column of the conversation and its field. */
export const COLUMN = "mx-auto w-full max-w-[700px] px-6";
/** Outline of a card inside a conversation. */
export const CARD = "rounded-xl border border-border bg-card";

/** One notice of a thread: who, when, and what. */
export function Entry({ avatar, name, at, children }: { avatar: ReactNode; name: string; at: string; children: ReactNode }) {
  return (
    <article className="mt-5.5 flex items-start gap-3 first:mt-0">
      <div className="w-8 shrink-0" aria-hidden="true">{avatar}</div>
      <div className="min-w-0 flex-1">
        <p className="mb-0.5 flex items-baseline gap-2"><span className="min-w-0 truncate text-[13px] font-semibold">{name}</span><time dateTime={at} title={fullDate(at)} className="shrink-0 text-xs text-muted-foreground tabular-nums">{clockTime(at)}</time></p>
        {children}
      </div>
    </article>
  );
}

export function Pill({ quiet = false, children }: { quiet?: boolean; children: ReactNode }) {
  return <Badge variant={quiet ? "outline" : "secondary"} className="shrink-0">{children}</Badge>;
}
