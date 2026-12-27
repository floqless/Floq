import { useEffect, useState, type ReactNode } from "react";
import { cn } from "cn";

/** "48s", "2m 05s". */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** What an agent does right now, and for how long: the last line of a conversation until its answer is there. */
export function LiveLine({ children, since, detail, className }: { children: ReactNode; /** ISO time the work began; without it the time counts from when the line shows. */ since?: string | null; detail?: string; className?: string }) {
  const [shown] = useState(() => Date.now());
  const [now, setNow] = useState(shown);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const began = since ? Date.parse(since) : NaN;
  // A runtime whose clock is ahead, or a start long ago, says nothing useful.
  const from = Number.isFinite(began) && began <= shown && shown - began < 12 * 3_600_000 ? began : shown;
  return (
    <div className={cn("live-line", className)}>
      <span className="live-mark" aria-hidden="true"><i /><i /><i /></span>
      <p role="status" className="live-text min-w-0 truncate">{children}</p>
      <span className="shrink-0 text-xs tabular-nums" aria-hidden="true">{[elapsed(now - from), detail].filter(Boolean).join(" · ")}</span>
    </div>
  );
}
