import { useCallback, useEffect, useId, useState } from "react";
import { IconCopy, IconTerminal2 } from "@/components/icons";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { AppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { copyText } from "@/lib/clipboard";
import {
  LOCAL_RUNTIME_URL,
  appendProgressLines,
  clearLastUrlIfLocal,
  dockerIsClosed,
  formatLocalRuntimeStatus,
  getLocalRuntimeLogs,
  getLocalRuntimeStatus,
  isLocalRuntimeUrl,
  leaveLocalRuntime,
  listenLocalRuntimeProgress,
  openDocker,
  removeLocalRuntime,
  savePendingSetupEmail,
  startLocalRuntime,
  stopLocalRuntime,
  updateLocalRuntime,
  type LocalRuntimeStatus,
} from "@/lib/local-runtime";
import { clearStartup } from "@/lib/runtime/startup-cache";
import { errorMessage, useRuntime } from "@/lib/runtime/store";
import { SettingRow, SettingsGroup } from "./ui";

type BusyAction = "leave" | "start" | "stop" | "update" | "remove" | null;

const ENGINE_TEXT: Record<string, string> = {
  WSL: "Runs in Floq's own WSL system. Agents have a sandbox.",
  Native: "Runs directly on Windows. Agents have no sandbox and run as you. It stops when you quit Floq.",
  Docker: "Runs in Docker. Agents have a sandbox.",
};
const LOG_POLL_MS = 2000;
const STATUS_POLL_MS = 4000;

export default function LocalRuntimeGroup() {
  const { baseUrl, requestServerChange } = useRuntime();
  const [status, setStatus] = useState<LocalRuntimeStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyAction>(null);
  const [progressLines, setProgressLines] = useState<string[]>([]);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState("");
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [confirmUpdateOpen, setConfirmUpdateOpen] = useState(false);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const [deleteData, setDeleteData] = useState(false);
  const deleteDataId = useId();

  const refreshStatus = useCallback(async () => {
    try {
      const next = await getLocalRuntimeStatus();
      setStatus(next);
      setStatusError(null);
      return next;
    } catch (error) {
      setStatusError(errorMessage(error));
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void refreshStatus();
    }, STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [refreshStatus]);

  useEffect(() => {
    if (!logsOpen) return;
    let cancelled = false;
    let first = true;
    const loadLogs = async () => {
      if (first) setLogsLoading(true);
      try {
        const text = await getLocalRuntimeLogs();
        if (!cancelled) {
          setLogs(text);
          setLogsError(null);
        }
      } catch (error) {
        if (!cancelled) setLogsError(errorMessage(error));
      } finally {
        if (!cancelled && first) {
          setLogsLoading(false);
          first = false;
        }
      }
    };
    void loadLogs();
    const timer = setInterval(() => {
      if (!cancelled) void loadLogs();
    }, LOG_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [logsOpen]);

  async function runWithProgress(action: Exclude<BusyAction, null>, work: () => Promise<void>) {
    setBusy(action);
    setProgressLines([]);
    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listenLocalRuntimeProgress((line) => {
        setProgressLines((prev) => appendProgressLines(prev, line));
      });
      await work();
    } finally {
      unlisten?.();
      setBusy(null);
    }
  }

  async function handleStart() {
    try {
      await runWithProgress("start", () => startLocalRuntime());
      await refreshStatus();
      toast.success("Local runtime started");
    } catch (error) {
      toast.error("Could not start local runtime", { description: errorMessage(error) });
    }
  }

  async function handleStop() {
    try {
      await runWithProgress("stop", () => stopLocalRuntime());
      await refreshStatus();
      toast.success("Local runtime stopped");
    } catch (error) {
      toast.error("Could not stop local runtime", { description: errorMessage(error) });
    }
  }

  async function handleUpdate() {
    setConfirmUpdateOpen(false);
    try {
      await runWithProgress("update", () => updateLocalRuntime());
      await refreshStatus();
      toast.success("Local runtime updated");
    } catch (error) {
      toast.error("Could not update local runtime", { description: errorMessage(error) });
    }
  }

  async function handleLeave() {
    setConfirmLeaveOpen(false);
    try {
      await runWithProgress("leave", () => leaveLocalRuntime());
      // The next engine may have the same address: it must not open with this one's projects.
      clearStartup();
      clearLastUrlIfLocal(status?.url || LOCAL_RUNTIME_URL);
      await requestServerChange("local");
    } catch (error) {
      toast.error("Could not stop the engine in use", { description: errorMessage(error) });
    }
  }

  async function handleRemove() {
    const withData = deleteData;
    setConfirmRemoveOpen(false);
    setDeleteData(false);
    const activeLocal = Boolean(baseUrl && isLocalRuntimeUrl(baseUrl, status?.url || LOCAL_RUNTIME_URL));
    try {
      await runWithProgress("remove", () => removeLocalRuntime({ confirmed: true, deleteData: withData }));
      savePendingSetupEmail(null);
      clearLastUrlIfLocal(status?.url || LOCAL_RUNTIME_URL);
      await refreshStatus();
      toast.success(withData ? "Local runtime and data removed" : "Local runtime removed");
      if (activeLocal) {
        await requestServerChange("choose");
      }
    } catch (error) {
      toast.error("Could not remove local runtime", { description: errorMessage(error) });
    }
  }

  const localUrl = status?.url || LOCAL_RUNTIME_URL;
  const statusDescription = statusError ? (
    <span className="text-destructive">{statusError}</span>
  ) : !status ? (
    "Checking this computer…"
  ) : dockerIsClosed(status) ? (
    "Docker is closed. Open it to use your projects on this computer."
  ) : !status.installed ? (
    "Not set up on this computer."
  ) : (
    `${formatLocalRuntimeStatus(status)} · ${localUrl}${status.updateAvailable ? " · Update available" : ""}`
  );

  return (
    <>
      <SettingsGroup title="Local runtime">
        <SettingRow settingId="runtime-local-status" label="Local runtime" description={statusDescription}>
          {statusError ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => void refreshStatus()}>
              Retry
            </Button>
          ) : !status ? (
            <Spinner />
          ) : dockerIsClosed(status) ? (
            status.options?.docker.canOpen && (
              <Button type="button" variant="secondary" size="sm" onClick={() => void openDocker().catch((error) => toast.error("Could not open Docker", { description: errorMessage(error) }))}>
                Open Docker
              </Button>
            )
          ) : !status.installed ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => void requestServerChange("local")}>
              Set up
            </Button>
          ) : status.running ? (
            <Button type="button" variant="secondary" size="sm" disabled={busy !== null} onClick={() => void handleStop()}>
              {busy === "stop" && <Spinner />}
              Stop
            </Button>
          ) : (
            <Button type="button" variant="secondary" size="sm" disabled={busy !== null} onClick={() => void handleStart()}>
              {busy === "start" && <Spinner />}
              Start
            </Button>
          )}
        </SettingRow>

        {status?.installed && (
          <>
            <SettingRow
              settingId="runtime-local-engine"
              label="Engine"
              description={ENGINE_TEXT[status.engine ?? ""] ?? `Runs in ${status.engine}.`}
            >
              <Button type="button" variant="secondary" size="sm" disabled={busy !== null} onClick={() => setConfirmLeaveOpen(true)}>
                {busy === "leave" && <Spinner />}
                Change…
              </Button>
            </SettingRow>

            <SettingRow
              settingId="runtime-local-logs"
              label="Local runtime logs"
              description="Recent output, with secrets removed."
            >
              <Button type="button" variant="secondary" size="sm" onClick={() => setLogsOpen(true)}>
                View logs
              </Button>
            </SettingRow>

            <SettingRow
              settingId="runtime-local-update"
              label="Local runtime version"
              description={status.updateAvailable ? "A newer version is available." : "Matches this version of Floq."}
            >
              {status.updateAvailable ? (
                <Button type="button" size="sm" disabled={busy !== null} onClick={() => setConfirmUpdateOpen(true)}>
                  {busy === "update" && <Spinner />}
                  Update
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">Up to date</span>
              )}
            </SettingRow>

            <SettingRow
              settingId="runtime-local-remove"
              label="Remove local runtime"
              description="Stops the runtime and deletes it from this computer. You choose whether its data goes too."
            >
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy !== null}
                onClick={() => {
                  setDeleteData(false);
                  setConfirmRemoveOpen(true);
                }}
              >
                {busy === "remove" && <Spinner />}
                Remove…
              </Button>
            </SettingRow>
          </>
        )}

        {busy !== null && progressLines.length > 0 && (
          <div className="px-4 py-3">
            <pre
              aria-label="Local runtime progress"
              className="max-h-36 overflow-y-auto rounded-xl bg-panel p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-muted-foreground"
            >
              {progressLines.join("\n")}
            </pre>
          </div>
        )}
      </SettingsGroup>

      <AppDialog
        open={logsOpen}
        onOpenChange={setLogsOpen}
        size="lg"
        icon={<IconTerminal2 />}
        title="Local runtime logs"
        description={`Redacted log tail from ${localUrl} (updates while open).`}
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={!logs}
              onClick={() => {
                void copyText(logs)
                  .then(() => toast.success("Logs copied"))
                  .catch((error) => toast.error("Could not copy logs", { description: errorMessage(error) }));
              }}
            >
              <IconCopy aria-hidden="true" className="size-4" />
              Copy
            </Button>
            <Button type="button" onClick={() => setLogsOpen(false)}>
              Close
            </Button>
          </>
        }
      >
        {logsLoading ? (
          <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner />
            <span>Loading logs…</span>
          </div>
        ) : logsError ? (
          <p role="alert" className="text-sm text-destructive">
            {logsError}
          </p>
        ) : (
          <pre className="max-h-[55vh] overflow-auto rounded-xl bg-panel p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
            {logs.trim() || "No logs yet."}
          </pre>
        )}
      </AppDialog>

      <AlertDialog open={confirmUpdateOpen} onOpenChange={setConfirmUpdateOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Update local runtime?</AlertDialogTitle>
            <AlertDialogDescription>
              Downloads the version that matches this app and restarts the runtime. Running agents stop during the restart; projects are kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleUpdate()}>Update</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmLeaveOpen} onOpenChange={setConfirmLeaveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change the engine?</AlertDialogTitle>
            <AlertDialogDescription>
              Floq stops its {status?.engine} engine and its agents, and asks where to run instead. Your projects are not moved: they stay with this engine and are back when you choose it again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleLeave()}>Stop and choose</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={confirmRemoveOpen}
        onOpenChange={(open) => {
          setConfirmRemoveOpen(open);
          if (!open) setDeleteData(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove local runtime?</AlertDialogTitle>
            <AlertDialogDescription>
              Stops Floq on this computer and deletes its {status?.engine === "WSL" ? "WSL system" : status?.engine === "Native" ? "programs" : "container"}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label
            htmlFor={deleteDataId}
            className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-border p-3 text-sm"
          >
            <Checkbox
              id={deleteDataId}
              checked={deleteData}
              disabled={busy === "remove"}
              onCheckedChange={(value) => setDeleteData(value === true)}
            />
            <span className="flex flex-col gap-0.5">
              <span className="font-medium">Delete local runtime data</span>
              <span className="text-xs text-muted-foreground">
                Also deletes the projects, agents and secrets kept on this computer. Cannot be undone.
              </span>
            </span>
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void handleRemove()}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
