import { useCallback, useEffect, useRef, useState } from "react";
import { toast, useSonner } from "sonner";
import { linkMessage, localReason, type LocalReason } from "@/lib/local-link";
import { getLocalRuntimeStatus, listenLocalRuntimeProgress, openDocker, opensLocalRuntime, startLocalRuntime, wakeLocalRuntime } from "@/lib/local-runtime";
import { EngineScreen, appendLog, type Entry } from "./notifications/engine-screen";
import { useEngineView, useEngineUpdating } from "./notifications/engine-update-host";
import { errorMessage, useRuntime } from "@/lib/runtime/store";

const ID = "floq-connection";
/** Less than this never shows a toast (no flash on a fast start, or right after an update). */
const CONNECTING_GRACE_MS = 1_200;
/** How often a runtime on this computer is looked at while it does not answer. */
const LOCAL_CHECK_MS = 2_000;
const DOCKER_LIMIT_MS = 3 * 60_000;

/** Local lifecycle uses the engine screen. Only remote connection problems use Sonner. */
export function ConnectionToast() {
  const { connectionState, retryConnection } = useRuntime();
  const { toasts } = useSonner();
  const retry = useRef(retryConnection);
  retry.current = retryConnection;
  const present = toasts.some((t) => t.id === ID);
  const local = opensLocalRuntime();
  const down = connectionState !== "online" && connectionState !== "idle";
  const [reason, setReason] = useState<LocalReason>(null);
  const [waking, setWaking] = useState(false);
  const [line, setLine] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [openingDocker, setOpeningDocker] = useState(false);
  const busy = useRef(false);
  const updating = useEngineUpdating();
  const view = useEngineView();
  const [log, setLog] = useState<Entry[]>([]);
  const [minimized, setMinimized] = useState(false);
  const [visible, setVisible] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [dockerError, setDockerError] = useState("");
  const record = useCallback((text: string) => setLog(prev => appendLog(prev, text)), []);
  useEffect(() => {
    if (!local || !down || updating) return;
    record("Checking local runtime");
    const timer = setTimeout(() => setVisible(true), CONNECTING_GRACE_MS);
    return () => { clearTimeout(timer); setMinimized(false); setVisible(false); setLog([]); setConnecting(false); setDockerError(""); };
  }, [local, down, updating, record]);

  const start = useCallback(async (run: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setConnecting(false);
    setWaking(true);
    record(run === wakeLocalRuntime ? "Waking local engine" : "Starting local engine");
    setStartError(null);
    try {
      await run();
      setReason(await getLocalRuntimeStatus().then(localReason, () => null));
      setConnecting(true);
      record("Connecting to workspace");
      await retry.current();
    } catch (error) {
      record(errorMessage(error));
      setStartError(errorMessage(error));
    } finally {
      busy.current = false;
      setWaking(false);
    }
  }, [record]);

  // A runtime in WSL stops when nobody uses it, and with WSL itself; a native one ends with the app: start it again when it does not answer.
  useEffect(() => {
    if (local && !updating && (connectionState === "connecting" || connectionState === "failed")) void start(wakeLocalRuntime);
  }, [local, updating, connectionState, start]);

  useEffect(() => {
    if (!local || !down || updating) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unlisten: (() => void) | undefined;
    void listenLocalRuntimeProgress((text) => { if (!stopped) { setLine(text); record(text); } }).then((off) => { if (stopped) off(); else unlisten = off; }, () => undefined);
    const look = async () => {
      const status = await getLocalRuntimeStatus().catch(() => null);
      if (stopped) return;
      if (status) setReason(localReason(status));
      // It is up again: do not wait for the next poll.
      if (status?.healthy) { setConnecting(true); record("Connecting to workspace"); void retry.current(); }
      timer = setTimeout(() => void look(), LOCAL_CHECK_MS);
    };
    void look();
    return () => {
      stopped = true;
      clearTimeout(timer);
      unlisten?.();
      setReason(null);
      setLine(null);
      setStartError(null);
      setOpeningDocker(false);
    };
  }, [local, down, updating, record]);

  // Docker that never comes up must not leave a spinner without a way out.
  useEffect(() => {
    if (!openingDocker) return;
    const timer = setTimeout(() => setOpeningDocker(false), DOCKER_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [openingDocker]);

  const message = openingDocker
    ? { kind: "loading" as const, title: "Opening Docker. This can take a minute.", description: undefined, action: undefined }
    : linkMessage({ connection: down ? connectionState : "connecting", local, reason, waking, line, startError });
  useEffect(() => {
    if (local && down && !updating && (message.kind === "error" || openingDocker)) record(dockerError || message.title);
  }, [local, down, updating, message.kind, message.title, openingDocker, dockerError, record]);
  useEffect(() => {
    if (local || !down || updating) { toast.dismiss(ID); return; }
    const message = linkMessage({ connection: connectionState, local, reason, waking, line, startError });
    const show = () => toast[message.kind](message.title, { id: ID, duration: Infinity, dismissible: false, closeButton: false, description: message.description, action: message.action ? { label: "Retry", onClick: (event) => { event.preventDefault(); void retry.current(); } } : undefined });
    const timer = setTimeout(show, present ? 0 : CONNECTING_GRACE_MS);
    return () => clearTimeout(timer);
  // `present`: if anything dismissed the toast while it is still needed, show it again.
  }, [connectionState, down, local, present, reason, waking, line, startError, openingDocker, updating, start]);

  // Signed out, or the local runtime was removed: the app that this message is about is gone.
  useEffect(() => () => { toast.dismiss(ID); }, []);

  if (view) return <EngineScreen {...view} />;
  if (!local || !down || !visible || updating) return null;
  if (minimized) return <button className="fixed bottom-4 left-4 z-50 rounded-lg border bg-background px-3 py-2 text-sm shadow-sm hover:bg-accent" onClick={() => setMinimized(false)}>Engine status</button>;
  const actions = {
    retry: { label: "Retry", run: () => void retry.current() },
    start: { label: "Start", run: () => void start(startLocalRuntime) },
    openDocker: { label: "Open Docker", run: () => {
      setOpeningDocker(true);
      setDockerError("");
      void openDocker().catch(error => { setOpeningDocker(false); setDockerError(errorMessage(error)); });
    } },
  };
  const updatingOnStart = log.some(entry => /^(Updating|Downloading|Checking the download|Unpacking|Preparing)/.test(entry.text));
  return <EngineScreen dismiss={() => setMinimized(true)} mode={updatingOnStart ? "update" : "start"} log={log} connecting={connecting && !message.action}
    title={openingDocker || message.action ? message.title : undefined}
    description={dockerError || (message.action || line?.startsWith("The update did not start") ? message.description : undefined)}
    state={message.kind === "error" ? "error" : undefined}
    action={message.action ? actions[message.action] : undefined} />;
}
