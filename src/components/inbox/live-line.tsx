import { useEffect, useState, type ReactNode } from "react";
import { cn } from "cn";

/** "48s", "2m 05s". */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** What an agent does right now, and for how long: the last line of a conversation until its answer is there. */
export function LiveLine({ children, since, detail, className }: { children: ReactNode; /** ISO time the work began; without it the time counts from when the line shows. */ since?: string | null; detail?: string; className?: string }) {
  // When this start was first seen. A new start, such as a new message, counts from its own time.
  const [seen, setSeen] = useState(() => ({ since, at: Date.now() }));
  if (seen.since !== since) setSeen({ since, at: Date.now() });
  const [now, setNow] = useState(seen.at);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const began = since ? Date.parse(since) : NaN;
  // A runtime whose clock is ahead, or a start long ago, says nothing useful.
  const from = Number.isFinite(began) && began <= seen.at && seen.at - began < 12 * 3_600_000 ? began : seen.at;
  return (
    <div className={cn("live-line", className)}>
      <span className="live-mark" aria-hidden="true"><i /><i /><i /></span>
      <p role="status" className="live-text min-w-0 break-words">{children}</p>
      <span className="shrink-0 text-xs tabular-nums" aria-hidden="true">{[elapsed(now - from), detail].filter(Boolean).join(" · ")}</span>
    </div>
  );
}
