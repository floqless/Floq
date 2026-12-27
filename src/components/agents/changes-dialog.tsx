import { useTitlebarEnd } from "@/lib/titlebar-end";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { setChangesCount, setChangesDialogOpen, takeChangesOpener, useChangesDialog } from "@/lib/changes-dialog";
import { useRuntime } from "@/lib/runtime/store";
import { ChangesView } from "./changes-panel";
import { workspaceRequestTarget } from "./right-sidebar/panel-target";
import { publishGitChanges, useGitChanges } from "./right-sidebar/git-status";
import { usePanelContext } from "./right-sidebar/use-panel-context";

const REFRESH_MS = 45_000;

/**
 * Root-level host of the changes panel on the right, opened from the canvas toolbar or an agent terminal. It takes the place of the project panel.
 * While closed (canvas only, where the toolbar badge lives) it only fetches the active workspace's change list (no diffs):
 * on workspace change, every 45s while the page is visible and an agent runs, and when one of its agents stops running.
 */
export default function ChangesDialogHost() {
  const { client, sessions } = useRuntime();
  const { open } = useChangesDialog();
  const { session, targets, view, canvasWorkspace } = usePanelContext();
  const gitChanges = useGitChanges();
  // Workspace ids only: selecting another node of the same workspace must not refetch.
  const signature = targets.map((target) => target.id).join("|");
  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  // Changes whenever a target's agent starts, sleeps or ends, which is when the working tree has most likely changed.
  const stateKey = targets.map((target) => `${target.id}:${sessions.find((item) => item.id === target.sessionId)?.state ?? ""}`).join("|");
  // Reading changes wakes the storage of the user. While nothing runs, nothing changes them, so it is left asleep.
  const running = sessions.some((item) => item.state === "running");
  const runningRef = useRef(running);
  runningRef.current = running;
  const seen = useRef("");
  const watching = !!client && !open && view === "canvas" && targets.length > 0;

  useEffect(() => {
    if (!client || view !== "canvas") return;
    if (targets.length === 0 && !open) setChangesCount(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, view, signature, open]);

  useEffect(() => {
    if (!watching || !client) return;
    let cancelled = false;
    const refresh = () => {
      if (document.hidden || (!runningRef.current && seen.current === signature)) return;
      seen.current = signature;
      for (const target of targetsRef.current) {
        client.gitChanges(workspaceRequestTarget(target)).then((result) => { if (!cancelled) publishGitChanges(target.id, result); }, () => undefined);
      }
    };
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    const onVisible = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { cancelled = true; window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [client, watching, signature, stateKey]);

  const total = useMemo(() => {
    let sum = 0;
    let any = false;
    for (const target of targets) {
      const entry = gitChanges.get(target.id);
      if (entry) { any = true; sum += entry.changes.length; }
    }
    return any ? sum : null;
  }, [targets, gitChanges]);
  useEffect(() => { if (!open && total !== null) setChangesCount(total); }, [total, open]);

  // Keep the last known count while the tab reloads (it reports null until its lists are ready).
  const onCount = useCallback((next: number | null) => { if (next !== null) setChangesCount(next); }, []);
  const panel = useRef<HTMLElement>(null);
  const reviewable = view === "canvas" || view === "terminal" || view === "session";
  const shown = open && reviewable && !!client;
  const close = useCallback(() => {
    const node = takeChangesOpener();
    setChangesDialogOpen(false);
    node?.focus({ preventScroll: true });
  }, []);
  useEffect(() => { if (shown) panel.current?.focus({ preventScroll: true }); }, [shown]);
  useTitlebarEnd(panel, shown);
  if (!shown) return null;
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Changes"
      className="floq-right-sidebar changes-panel"
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); close(); } }}
    >
      <ChangesView targets={session ? targets : []} onCount={onCount} onClose={close}
        emptyTitle={view === "canvas" && !canvasWorkspace ? "No active workspace" : view === "canvas" ? "No agent in this workspace" : "No agent in this project"} />
    </aside>
  );
}
