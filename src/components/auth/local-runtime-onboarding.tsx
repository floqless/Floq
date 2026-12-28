import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { IconArrowLeft, IconArrowRight, IconRefresh } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { RuntimeClient, normalizeBaseUrl } from "@/lib/runtime/client";
import { useRuntime } from "@/lib/runtime/store";
import {
  LOCAL_RUNTIME_URL,
  MAX_OWNER_NAME,
  appendProgressLines,
  backendReady,
  deriveLocalRuntimePhase,
  getLocalRuntimeSetupToken,
  getLocalRuntimeStatus,
  listenLocalRuntimeProgress,
  loadPendingSetupEmail,
  memoryKindFor,
  openDocker,
  openLocalRuntimeSession,
  progressPercent,
  pullLocalRuntime,
  resolveLocalRuntimeAuthStep,
  savePendingSetupEmail,
  setOpensLocalRuntime,
  startLocalRuntime,
  validateMemoryUrl,
  suggestedBackend,
  type LocalRuntimeAuthResolution,
  type LocalRuntimeStatus,
} from "@/lib/local-runtime";
import { AuthActions } from "./auth-actions";
import BackendChoice from "./backend-choice";
import MemoryStoreFields, { type LocalSetupValues } from "./memory-store-fields";

const setupSchema = z
  .object({
    name: z.string().trim().max(MAX_OWNER_NAME, `Use ${MAX_OWNER_NAME} characters or fewer`),
    backend: z.enum(["native", "wsl", "docker"]),
    memoryKind: z.enum(["dragonfly", "external", "off"]),
    memoryUrl: z.string(),
  })
  .superRefine((values, ctx) => {
    const message = values.memoryKind === "external" ? validateMemoryUrl(values.memoryUrl) : null;
    if (message) ctx.addIssue({ code: "custom", path: ["memoryUrl"], message });
  });

/** "memory" is the second step of the setup form, after the engine was chosen. */
export type LocalOnboardingStage = "checking" | "docker_closed" | "needs_install" | "memory" | "pulling" | "starting" | "error";

const HEALTH_POLL_MS = 1000;
const HEALTH_TIMEOUT_MS = 120_000;
/** While setup shows what this computer has: slow, then quick once Docker was asked to open. */
const OPTIONS_POLL_MS = 10_000;
const DOCKER_POLL_MS = 3000;
const DOCKER_OPEN_TIMEOUT_MS = 180_000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function LocalRuntimeOnboarding({
  onBack,
  onConnectRemote,
  onReady,
  onStageChange,
}: {
  onBack: () => void;
  onConnectRemote: () => void;
  onReady: (resolution: LocalRuntimeAuthResolution) => void;
  onStageChange?: (stage: LocalOnboardingStage) => void;
}) {
  const { openWithSession } = useRuntime();
  const [stage, setStage] = useState<LocalOnboardingStage>("checking");
  const [status, setStatus] = useState<LocalRuntimeStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progressLines, setProgressLines] = useState<string[]>([]);
  const [openingDocker, setOpeningDocker] = useState(false);
  const mountedRef = useRef(true);
  const formId = useId();
  const runIdRef = useRef(0);

  const form = useForm<LocalSetupValues>({
    resolver: zodResolver(setupSchema),
    defaultValues: { name: "", backend: "wsl", memoryKind: "dragonfly", memoryUrl: "" },
  });

  const backend = form.watch("backend");
  // Until the person picks one: what holds their projects, else what works right now.
  const picked = useRef(false);
  const showStatus = useCallback((next: LocalRuntimeStatus) => {
    setStatus(next);
    if (!next.options || picked.current) return;
    form.setValue("backend", suggestedBackend(next.options));
  }, [form]);

  const updateStage = useCallback(
    (next: LocalOnboardingStage) => {
      setStage(next);
      onStageChange?.(next);
    },
    [onStageChange],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      runIdRef.current++;
    };
  }, []);

  const finishHealthy = useCallback(
    async (healthyStatus: LocalRuntimeStatus, runId: number) => {
      const session = await openLocalRuntimeSession();
      if (!mountedRef.current || runIdRef.current !== runId) return;
      if (session) {
        openWithSession({ baseUrl: normalizeBaseUrl(healthyStatus.url || LOCAL_RUNTIME_URL), ...session });
        return;
      }
      // Set up with an email by an older version: that account keeps its password.
      setOpensLocalRuntime(false);
      const email = loadPendingSetupEmail();
      const resolution = await resolveLocalRuntimeAuthStep({
        status: healthyStatus,
        email,
        getSetupToken: () => getLocalRuntimeSetupToken(),
        setupLookup: async (url, lookupEmail, token) => {
          const result = await new RuntimeClient(url).setupLookup(lookupEmail, token);
          return result.step;
        },
      });
      if (!mountedRef.current || runIdRef.current !== runId) return;
      if (resolution.kind === "signin" && email) {
        // Stale/used token or already-claimed existing install: clear pending bootstrap email.
        savePendingSetupEmail(null);
      }
      onReady(resolution);
    },
    [onReady, openWithSession],
  );

  const waitForHealthy = useCallback(
    async (runId: number) => {
      const deadline = Date.now() + HEALTH_TIMEOUT_MS;
      while (mountedRef.current && runIdRef.current === runId) {
        const nextStatus = await getLocalRuntimeStatus();
        if (!mountedRef.current || runIdRef.current !== runId) return;
        setStatus(nextStatus);
        if (nextStatus.installed && nextStatus.running && nextStatus.healthy) {
          // A busy computer can still miss an answer right after the start: only the deadline ends the wait.
          const failure = await finishHealthy(nextStatus, runId).then(() => null, (reason: unknown) => ({ reason }));
          if (!failure) return;
          if (Date.now() >= deadline) throw failure.reason;
        } else if (Date.now() >= deadline) {
          throw new Error("Local runtime did not answer in time. Try again.");
        }
        await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_MS));
      }
    },
    [finishHealthy],
  );

  const inspectAndProceed = useCallback(async () => {
    const runId = ++runIdRef.current;
    setError(null);
    updateStage("checking");
    let unlisten: (() => void) | null = null;
    try {
      const current = await getLocalRuntimeStatus();
      if (!mountedRef.current || runIdRef.current !== runId) return;
      showStatus(current);
      const phase = deriveLocalRuntimePhase(current);
      if (phase === "docker_closed") {
        updateStage("docker_closed");
        return;
      }
      if (phase === "needs_install") {
        updateStage("needs_install");
        return;
      }
      updateStage("starting");
      unlisten = await listenLocalRuntimeProgress((line) => {
        if (mountedRef.current && runIdRef.current === runId) {
          setProgressLines((prev) => appendProgressLines(prev, line));
        }
      });
      if (phase === "stopped") {
        await startLocalRuntime();
        if (!mountedRef.current || runIdRef.current !== runId) return;
      }
      await waitForHealthy(runId);
    } catch (e) {
      if (!mountedRef.current || runIdRef.current !== runId) return;
      setError(messageOf(e));
      updateStage("error");
    } finally {
      unlisten?.();
    }
  }, [showStatus, updateStage, waitForHealthy]);

  useEffect(() => {
    void inspectAndProceed();
  }, [inspectAndProceed]);

  // Keep what this computer offers up to date, so installing or opening something needs no button here.
  const choosing = stage === "needs_install" || stage === "docker_closed";
  useEffect(() => {
    if (!choosing) return;
    let active = true;
    let timer = 0;
    const giveUp = Date.now() + DOCKER_OPEN_TIMEOUT_MS;
    const look = async () => {
      const next = document.visibilityState === "hidden" ? null : await getLocalRuntimeStatus().catch(() => null);
      if (!active) return;
      if (next) showStatus(next);
      if (openingDocker && (next?.running || next?.options?.docker.state === "ready")) {
        setOpeningDocker(false);
        if (stage === "docker_closed") void inspectAndProceed();
        return;
      }
      if (openingDocker && Date.now() > giveUp) {
        setOpeningDocker(false);
        setError("Docker did not start. Open Docker Desktop and look for a message there.");
        return;
      }
      timer = window.setTimeout(() => void look(), openingDocker ? DOCKER_POLL_MS : OPTIONS_POLL_MS);
    };
    timer = window.setTimeout(() => void look(), openingDocker ? DOCKER_POLL_MS : OPTIONS_POLL_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [choosing, stage, openingDocker, showStatus, inspectAndProceed]);

  async function startDocker() {
    setError(null);
    setOpeningDocker(true);
    try {
      await openDocker();
    } catch (e) {
      setOpeningDocker(false);
      setError(messageOf(e));
    }
  }

  function chooseMemory() {
    // What was picked stays picked, also when a better engine turns up meanwhile.
    picked.current = true;
    form.setValue("memoryKind", memoryKindFor(backend, form.getValues("memoryKind")));
    setError(null);
    updateStage("memory");
  }

  async function onPullSubmit(values: LocalSetupValues) {
    const runId = ++runIdRef.current;
    // An interrupted setup continues here the next time Floq starts.
    setOpensLocalRuntime(true);
    setError(null);
    setProgressLines([]);
    updateStage("pulling");

    let unlisten: (() => void) | null = null;
    try {
      unlisten = await listenLocalRuntimeProgress((line) => {
        if (mountedRef.current && runIdRef.current === runId) {
          setProgressLines((prev) => appendProgressLines(prev, line));
        }
      });
      await pullLocalRuntime(
        values.name,
        values.memoryKind === "external" ? { kind: "external", url: values.memoryUrl.trim() } : { kind: values.memoryKind },
        values.backend,
      );
      if (!mountedRef.current || runIdRef.current !== runId) return;

      const afterPull = await getLocalRuntimeStatus();
      if (!mountedRef.current || runIdRef.current !== runId) return;
      setStatus(afterPull);

      updateStage("starting");
      if (!afterPull.running) {
        await startLocalRuntime();
        if (!mountedRef.current || runIdRef.current !== runId) return;
      }
      await waitForHealthy(runId);
    } catch (e) {
      if (!mountedRef.current || runIdRef.current !== runId) return;
      // Refused before anything was set up (for example the database address): stay on the form, next to what to fix.
      const after = await getLocalRuntimeStatus().catch(() => null);
      const installed = after ? after.installed : true;
      if (!mountedRef.current || runIdRef.current !== runId) return;
      if (after) setStatus(after);
      if (!installed) setOpensLocalRuntime(false);
      setError(messageOf(e));
      updateStage(installed ? "error" : "memory");
    } finally {
      unlisten?.();
    }
  }

  const options = status?.options;
  const ready = options !== undefined && backendReady(options, backend);
  const percent = progressPercent(progressLines);

  if (stage === "checking") {
    return (
      <div className="flex flex-col gap-4" role="status" aria-live="polite">
        <div className="flex items-center gap-2.5 rounded-xl bg-panel px-4 py-3 text-sm text-muted-foreground">
          <Spinner />
          <span>Checking this computer…</span>
        </div>
        <AuthActions>
          <Button type="button" size="lg" variant="secondary" onClick={onBack}>
            <IconArrowLeft aria-hidden="true" className="size-4" />
            Back
          </Button>
        </AuthActions>
      </div>
    );
  }

  if (stage === "docker_closed") {
    return (
      <div className="flex flex-col gap-4">
        <div className="space-y-1.5 rounded-xl bg-panel p-4 text-sm" role="status">
          <p className="flex items-center gap-2 font-medium text-foreground">
            {openingDocker && <Spinner />}
            {openingDocker ? "Opening Docker" : "Docker is installed, but closed"}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {openingDocker
              ? "This can take a minute. Floq continues by itself."
              : options?.docker.canOpen ? "Open it and Floq continues by itself." : "Start its service. Floq continues by itself."}
          </p>
        </div>
        <AuthActions>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="button" size="lg" variant="secondary" disabled={openingDocker} onClick={onBack}>
            <IconArrowLeft aria-hidden="true" className="size-4" />
            Back
          </Button>
          {options?.docker.canOpen && (
            <Button type="button" size="lg" className="auth-submit" disabled={openingDocker} onClick={() => void startDocker()}>
              {openingDocker && <Spinner />}
              Open Docker
            </Button>
          )}
        </AuthActions>
      </div>
    );
  }

  if (stage === "needs_install") {
    return (
      <Form {...form}>
        <form
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) chooseMemory();
          }}
          noValidate
          className="flex flex-col gap-4"
        >
          {options && (
            <BackendChoice
              options={options}
              value={backend}
              onChange={(next) => {
                picked.current = true;
                setError(null);
                // Back to Docker's own database when that is what the new engine suggests.
                if (next !== backend && form.getValues("memoryKind") !== "external") form.setValue("memoryKind", memoryKindFor(next, "dragonfly"));
                form.setValue("backend", next);
              }}
              openingDocker={openingDocker}
              onOpenDocker={() => void startDocker()}
            />
          )}
          <AuthActions>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button type="button" size="lg" variant="secondary" onClick={onBack}>
              <IconArrowLeft aria-hidden="true" className="size-4" />
              Back
            </Button>
            <Button type="submit" form={formId} size="lg" className="auth-submit" disabled={!ready}>
              Continue
              <IconArrowRight aria-hidden="true" className="size-4" />
            </Button>
          </AuthActions>
        </form>
      </Form>
    );
  }

  if (stage === "memory") {
    return (
      <Form {...form}>
        <form id={formId} onSubmit={form.handleSubmit(onPullSubmit)} noValidate className="flex flex-col gap-4">
          {backend === "docker" && (
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Your name (optional)</FormLabel>
                    <FormControl>
                      <Input autoComplete="given-name" {...field} />
                    </FormControl>
                    <FormDescription>
                      No email or password needed. You can change your name later in Settings.
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
          )}
          <MemoryStoreFields form={form} />
          <AuthActions>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Button
              type="button"
              size="lg"
              variant="secondary"
              onClick={() => {
                setError(null);
                updateStage("needs_install");
              }}
            >
              <IconArrowLeft aria-hidden="true" className="size-4" />
              Back
            </Button>
            <Button type="submit" form={formId} size="lg" className="auth-submit" disabled={form.formState.isSubmitting}>
              Download and start
              <IconArrowRight aria-hidden="true" className="size-4" />
            </Button>
          </AuthActions>
        </form>
      </Form>
    );
  }

  if (stage === "pulling" || stage === "starting") {
    const label = stage === "starting" ? "Starting Floq…" : progressLines[progressLines.length - 1] ?? "Preparing…";

    return (
      <div className="flex flex-col gap-4">
        <div role="status" aria-live="polite" className="flex items-center gap-2.5 rounded-xl bg-panel px-4 py-3 text-sm text-foreground">
          <Spinner />
          <span className="tabular-nums">{label}</span>
        </div>
        {stage === "pulling" && percent !== null && <Progress value={percent} aria-label="Download" />}
        {progressLines.length > 1 && (
          <pre
            aria-label="Local runtime progress"
            className="max-h-40 overflow-y-auto rounded-xl bg-panel p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-muted-foreground"
          >
            {progressLines.join("\n")}
          </pre>
        )}
        <AuthActions>
          <Button
            type="button"
            size="lg"
            variant="secondary"
            onClick={() => {
              runIdRef.current++;
              onBack();
            }}
          >
            <IconArrowLeft aria-hidden="true" className="size-4" />
            Back
          </Button>
        </AuthActions>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div role="alert" className="space-y-1 rounded-xl border border-destructive/40 bg-destructive/5 p-4">
        <p className="text-sm font-medium text-foreground">Floq could not start</p>
        <p className="text-xs leading-relaxed text-muted-foreground">{error ?? "Unknown error"}</p>
      </div>
      {progressLines.length > 0 && (
        <pre
          aria-label="Local runtime progress"
          className="max-h-36 overflow-y-auto rounded-xl bg-panel p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-muted-foreground"
        >
          {progressLines.join("\n")}
        </pre>
      )}
      <AuthActions>
        <Button type="button" onClick={() => void inspectAndProceed()}>
          <IconRefresh aria-hidden="true" className="size-4" />
          Retry
        </Button>
        <Button type="button" variant="secondary" onClick={onConnectRemote}>
          Connect to a server instead
        </Button>
        <Button type="button" size="lg" variant="secondary" onClick={onBack}>
          <IconArrowLeft aria-hidden="true" className="size-4" />
          Back
        </Button>
      </AuthActions>
    </div>
  );
}
