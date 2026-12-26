import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { IconArrowLeft, IconArrowRight, IconExternalLink, IconRefresh } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { openExternal } from "@/lib/open-external";
import { RuntimeClient, normalizeBaseUrl } from "@/lib/runtime/client";
import { useRuntime } from "@/lib/runtime/store";
import {
  DOCKER_INSTALL_URL,
  LOCAL_RUNTIME_URL,
  MAX_OWNER_NAME,
  appendProgressLines,
  deriveLocalRuntimePhase,
  getLocalRuntimeSetupToken,
  getLocalRuntimeStatus,
  listenLocalRuntimeProgress,
  loadPendingSetupEmail,
  openLocalRuntimeSession,
  pullLocalRuntime,
  resolveLocalRuntimeAuthStep,
  savePendingSetupEmail,
  setOpensLocalRuntime,
  startLocalRuntime,
  validateMemoryUrl,
  type LocalRuntimeAuthResolution,
  type LocalRuntimeStatus,
} from "@/lib/local-runtime";
import { AuthActions } from "./auth-actions";
import MemoryStoreFields, { type LocalSetupValues } from "./memory-store-fields";

const setupSchema = z
  .object({
    name: z.string().trim().max(MAX_OWNER_NAME, `Use ${MAX_OWNER_NAME} characters or fewer`),
    memoryKind: z.enum(["dragonfly", "external", "off"]),
    memoryUrl: z.string(),
  })
  .superRefine((values, ctx) => {
    const message = values.memoryKind === "external" ? validateMemoryUrl(values.memoryUrl) : null;
    if (message) ctx.addIssue({ code: "custom", path: ["memoryUrl"], message });
  });

export type LocalOnboardingStage = "checking" | "missing_docker" | "needs_install" | "pulling" | "starting" | "error";

const HEALTH_POLL_MS = 1000;
const HEALTH_TIMEOUT_MS = 120_000;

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
  const mountedRef = useRef(true);
  const formId = useId();
  const runIdRef = useRef(0);

  const form = useForm<LocalSetupValues>({
    resolver: zodResolver(setupSchema),
    defaultValues: { name: "", memoryKind: "dragonfly", memoryUrl: "" },
  });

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
          await finishHealthy(nextStatus, runId);
          return;
        }
        if (Date.now() >= deadline) {
          throw new Error("Local runtime did not become healthy in time. Check Docker and try again.");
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
      setStatus(current);
      const phase = deriveLocalRuntimePhase(current);
      if (phase === "missing_docker") {
        updateStage("missing_docker");
        return;
      }
      if (phase === "needs_install") {
        updateStage("needs_install");
        return;
      }
      if (phase === "healthy") {
        await finishHealthy(current, runId);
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
  }, [finishHealthy, updateStage, waitForHealthy]);

  useEffect(() => {
    void inspectAndProceed();
  }, [inspectAndProceed]);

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
      );
      if (!mountedRef.current || runIdRef.current !== runId) return;

      const afterPull = await getLocalRuntimeStatus();
      if (!mountedRef.current || runIdRef.current !== runId) return;
      setStatus(afterPull);

      if (afterPull.installed && afterPull.running && afterPull.healthy) {
        await finishHealthy(afterPull, runId);
        return;
      }

      updateStage("starting");
      if (!afterPull.running) {
        await startLocalRuntime();
        if (!mountedRef.current || runIdRef.current !== runId) return;
      }
      await waitForHealthy(runId);
    } catch (e) {
      if (!mountedRef.current || runIdRef.current !== runId) return;
      // Refused before anything was set up (for example the database address): stay on the form, next to what to fix.
      const installed = await getLocalRuntimeStatus().then((s) => s.installed, () => true);
      if (!mountedRef.current || runIdRef.current !== runId) return;
      if (!installed) setOpensLocalRuntime(false);
      setError(messageOf(e));
      updateStage(installed ? "error" : "needs_install");
    } finally {
      unlisten?.();
    }
  }

  const engineInfo = status?.engine
    ? `${status.engine}${status.version ? ` ${status.version}` : ""} · ${status.url || LOCAL_RUNTIME_URL}`
    : LOCAL_RUNTIME_URL;

  if (stage === "checking") {
    return (
      <div className="flex flex-col gap-4" role="status" aria-live="polite">
        <div className="flex items-center gap-2.5 rounded-xl bg-panel px-4 py-3 text-sm text-muted-foreground">
          <Spinner />
          <span>Checking Docker and local runtime…</span>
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

  if (stage === "missing_docker") {
    return (
      <div className="flex flex-col gap-4">
        <div className="space-y-1.5 rounded-xl bg-panel p-4 text-sm">
          <p className="font-medium text-foreground">Docker is not available</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Running Floq on this computer requires Docker Desktop or Docker Engine running locally. Install Docker, start it, and check again.
          </p>
        </div>
        <AuthActions>
          <Button type="button" size="lg" className="w-full" onClick={() => void openExternal(DOCKER_INSTALL_URL)}>
            Install Docker
            <IconExternalLink aria-hidden="true" className="size-4" />
          </Button>
          <Button type="button" variant="secondary" onClick={() => void inspectAndProceed()}>
            <IconRefresh aria-hidden="true" className="size-4" />
            Check again
          </Button>
          <Button type="button" variant="ghost" onClick={onConnectRemote}>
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

  if (stage === "needs_install") {
    return (
      <Form {...form}>
        <form id={formId} onSubmit={form.handleSubmit(onPullSubmit)} noValidate className="flex flex-col gap-4">
          <p className="text-xs text-muted-foreground">{engineInfo}</p>
          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Your name (optional)</FormLabel>
                <FormControl>
                  <Input autoComplete="given-name" autoFocus {...field} />
                </FormControl>
                <FormDescription>
                  No email or password needed. You can change your name later in Settings.
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <MemoryStoreFields form={form} />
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
    const label =
      stage === "pulling"
        ? "Downloading local runtime image…"
        : status?.running
          ? `Waiting for health check at ${status?.url || LOCAL_RUNTIME_URL}…`
          : "Starting local runtime…";

    return (
      <div className="flex flex-col gap-4">
        <div role="status" aria-live="polite" className="flex items-center gap-2.5 rounded-xl bg-panel px-4 py-3 text-sm text-foreground">
          <Spinner />
          <span>{label}</span>
        </div>
        {progressLines.length > 0 && (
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
        <p className="text-sm font-medium text-foreground">Local runtime could not be started</p>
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
