import { useEffect, useRef, useState } from "react";
import { IconCheck, IconCircle, IconAlertCircle, IconLoader2, IconCpu, IconCopy, IconTerminal2 } from "@tabler/icons-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export type Entry = { time: string; text: string };
export function appendLog(log: Entry[], text: string) {
  if (!text || log[log.length - 1]?.text === text) return log;
  return [...log.slice(-199), { time: new Date().toLocaleTimeString([], { hour12: false }), text }];
}

export type EngineView = {
  mode: "start" | "update";
  log: Entry[];
  title?: string;
  description?: string;
  state?: "error" | "ready" | "done";
  action?: { label: string; run: () => void };
  dismiss?: () => void;
  connecting?: boolean;
};

export function EngineScreen({ mode, log, title, description, state, action, dismiss, connecting }: EngineView) {
  const update = mode === "update";
  const steps = update ? ["Prepare update", "Install engine", "Start engine"] : ["Check runtime", "Start engine", "Connect to workspace"];
  const active = state === "done" ? steps.length : update
    ? log.some(l => /^(Starting|The update did not start)/i.test(l.text)) ? 2
      : log.some(l => /^(Updating|Installing|Applying)/i.test(l.text)) ? 1 : 0
    : connecting ? 2 : log.some(l => /^(Starting|Opening|Waking)/i.test(l.text)) ? 1 : 0;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [copy, setCopy] = useState("Copy logs");
  useEffect(() => {
    if (list.current && follow.current) list.current.scrollTop = list.current.scrollHeight;
    setCopy("Copy logs");
  }, [log]);
  const heading = title ?? (update ? "Updating engine" : "Starting engine");
  return <Dialog open onOpenChange={open => { if (!open) dismiss?.(); }}>
    <DialogContent onOpenAutoFocus={event => { event.preventDefault(); headingRef.current?.focus(); }} showCloseButton={false} className="w-screen max-w-none sm:max-w-none h-dvh max-h-none rounded-none border-0 bg-background p-0 shadow-none">
      <div className="mx-auto my-auto flex w-full min-w-0 max-w-2xl flex-col gap-6 px-6 py-10 sm:px-10">
        <div className="flex items-center gap-2 text-sm text-muted-foreground"><IconCpu className="size-5 text-orange-500" />Floq Engine</div>
        <div aria-live="polite">
          <DialogTitle ref={headingRef} tabIndex={-1} className="outline-none text-2xl font-semibold tracking-tight">{heading}</DialogTitle>
          <DialogDescription className="mt-2 break-words">{description ?? (state === "done" ? "You can return to your workspace." : "This screen closes automatically when the engine is ready.")}</DialogDescription>
        </div>
        <ol className="space-y-3">
          {steps.map((step, i) => {
            const Icon = i < active ? IconCheck : i !== active || state === "ready" ? IconCircle : state === "error" ? IconAlertCircle : IconLoader2;
            return <li key={step} aria-current={i === active ? "step" : undefined} className={"flex items-center gap-3 text-sm " + (i > active ? "text-muted-foreground" : "")}>
              <Icon aria-hidden className={"size-4 " + (i < active ? "text-emerald-500" : Icon === IconLoader2 ? "motion-safe:animate-spin text-orange-500" : Icon === IconAlertCircle ? "text-destructive" : "text-muted-foreground")} />
              {i < active && <span className="sr-only">Completed </span>}{step}
            </li>;
          })}
        </ol>
        <section className="overflow-hidden rounded-xl border bg-muted/30">
          <div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs font-medium"><IconTerminal2 className="size-4"/>Engine log
            <Button variant="ghost" size="sm" className="ml-auto text-xs" onClick={async () => {
              try { await navigator.clipboard.writeText(log.map(l => l.time + "  " + l.text).join("\n")); setCopy("Copied"); }
              catch { setCopy("Copy failed"); }
            }}><IconCopy />{copy}</Button>
          </div>
          <div ref={list} role="log" aria-label="Engine log" tabIndex={0} onScroll={({currentTarget: el}) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12; }} className="h-[clamp(8rem,24vh,16rem)] select-text overflow-auto p-3 font-mono text-xs leading-6">
            {log.map(({time,text},i) => <div className="flex gap-3" key={i}><time className="shrink-0 text-muted-foreground">{time}</time><span className="whitespace-pre-wrap break-all">{text}</span></div>)}
          </div>
        </section>
        <div className="flex justify-end gap-2">
          {dismiss && <Button variant="ghost" onClick={dismiss}>{state === "ready" ? "Later" : "Close"}</Button>}
          {action && <Button onClick={action.run}>{action.label}</Button>}
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}
