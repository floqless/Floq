import { useCallback, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { IconArrowLeft, IconArrowRight, IconExternalLink, IconRefresh } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { openExternal } from "@/lib/open-external";
import { RuntimeClient } from "@/lib/runtime/client";
import {
  DOCKER_INSTALL_URL,
  LOCAL_RUNTIME_URL,
  appendProgressLines,
  deriveLocalRuntimePhase,
  getLocalRuntimeSetupToken,
  getLocalRuntimeStatus,
  listenLocalRuntimeProgress,
  loadPendingSetupEmail,
  normalizeAdminEmail,
  pullLocalRuntime,
  resolveLocalRuntimeAuthStep,
  savePendingSetupEmail,
  startLocalRuntime,
  type LocalRuntimeAuthResolution,
  type LocalRuntimeStatus,
} from "@/lib/local-runtime";

const adminEmailSchema = z.object({
  adminEmail: z.string().trim().min(1, "Enter the administrator email").email("Enter a valid email"),
});
type AdminEmailValues = z.infer<typeof adminEmailSchema>;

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
  const [stage, setStage] = useState<LocalOnboardingStage>("checking");
  const [status, setStatus] = useState<LocalRuntimeStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progressLines, setProgressLines] = useState<string[]>([]);
  const mountedRef = useRef(true);
  const runIdRef = useRef(0);

  const form = useForm<AdminEmailValues>({
    resolver: zodResolver(adminEmailSchema),
    defaultValues: { adminEmail: loadPendingSetupEmail() },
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
    async (healthyStatus: LocalRuntimeStatus, candidateEmail: string | undefined, runId: number) => {
      const email = candidateEmail ? normalizeAdminEmail(candidateEmail) : loadPendingSetupEmail();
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
    [onReady],
  );

  const waitForHealthy = useCallback(
    async (candidateEmail: string | undefined, runId: number) => {
      const deadline = Date.now() + HEALTH_TIMEOUT_MS;
      while (mountedRef.current && runIdRef.current === runId) {
        const nextStatus = await getLocalRuntimeStatus();
        if (!mountedRef.current || runIdRef.current !== runId) return;
        setStatus(nextStatus);
        if (nextStatus.installed && nextStatus.running && nextStatus.healthy) {
          await finishHealthy(nextStatus, candidateEmail, runId);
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
        await finishHealthy(current, undefined, runId);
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
      await waitForHealthy(undefined, runId);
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

  async function onPullSubmit(values: AdminEmailValues) {
    const runId = ++runIdRef.current;
    const email = normalizeAdminEmail(values.adminEmail);
    savePendingSetupEmail(email);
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
      await pullLocalRuntime(email);
      if (!mountedRef.current || runIdRef.current !== runId) return;

      const afterPull = await getLocalRuntimeStatus();
      if (!mountedRef.current || runIdRef.current !== runId) return;
      setStatus(afterPull);

      if (afterPull.installed && afterPull.running && afterPull.healthy) {
        await finishHealthy(afterPull, email, runId);
        return;
      }

      updateStage("starting");
      if (!afterPull.running) {
        await startLocalRuntime();
        if (!mountedRef.current || runIdRef.current !== runId) return;
      }
      await waitForHealthy(email, runId);
    } catch (e) {
      if (!mountedRef.current || runIdRef.current !== runId) return;
      setError(messageOf(e));
      updateStage("error");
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
        <div className="flex items-center gap-2.5 rounded-xl border border-border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          <Spinner />
          <span>Checking Docker and local runtime…</span>
        </div>
        <Button type="button" variant="ghost" onClick={onBack}>
          <IconArrowLeft aria-hidden="true" className="size-4" />
          Back
        </Button>
      </div>
    );
  }

  if (stage === "missing_docker") {
    return (
      <div className="flex flex-col gap-4">
        <div className="space-y-1.5 rounded-xl border border-border bg-muted/30 p-4 text-sm">
          <p className="font-medium text-foreground">Docker is not available</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Running Floq on this computer requires Docker Desktop or Docker Engine running locally. Install Docker, start it, and check again.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <Button type="button" size="lg" className="w-full" onClick={() => void openExternal(DOCKER_INSTALL_URL)}>
            Install Docker
            <IconExternalLink aria-hidden="true" className="ml-auto size-4" />
          </Button>
          <Button type="button" variant="outline" onClick={() => void inspectAndProceed()}>
            <IconRefresh aria-hidden="true" className="size-4" />
            Check again
          </Button>
          <Button type="button" variant="ghost" onClick={onConnectRemote}>
            Connect to a server instead
          </Button>
          <Button type="button" variant="ghost" onClick={onBack}>
            <IconArrowLeft aria-hidden="true" className="size-4" />
            Back
          </Button>
        </div>
      </div>
    );
  }

  if (stage === "needs_install") {
    return (
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onPullSubmit)} noValidate className="flex flex-col gap-4">
          <p className="text-xs text-muted-foreground">{engineInfo}</p>
          <FormField
            control={form.control}
            name="adminEmail"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Administrator email</FormLabel>
                <FormControl>
                  <Input type="email" autoComplete="email" placeholder="you@example.com" autoFocus {...field} />
                </FormControl>
                <FormDescription>
                  Sets the initial administrator account for your local runtime (FLOQ_BOOTSTRAP_ADMIN_EMAIL).
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button type="submit" size="lg" className="auth-submit w-full" shimmer disabled={form.formState.isSubmitting}>
            Download and start
            <IconArrowRight aria-hidden="true" className="ml-auto size-4" />
          </Button>
          <Button type="button" variant="ghost" onClick={onBack}>
            <IconArrowLeft aria-hidden="true" className="size-4" />
            Back
          </Button>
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
        <div role="status" aria-live="polite" className="flex items-center gap-2.5 rounded-xl border border-border bg-muted/30 px-4 py-3 text-sm text-foreground">
          <Spinner />
          <span>{label}</span>
        </div>
        {progressLines.length > 0 && (
          <pre
            aria-label="Local runtime progress"
            className="max-h-40 overflow-y-auto rounded-xl border border-border bg-muted/20 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-muted-foreground"
          >
            {progressLines.join("\n")}
          </pre>
        )}
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            runIdRef.current++;
            onBack();
          }}
        >
          <IconArrowLeft aria-hidden="true" className="size-4" />
          Back
        </Button>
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
          className="max-h-36 overflow-y-auto rounded-xl border border-border bg-muted/20 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-muted-foreground"
        >
          {progressLines.join("\n")}
        </pre>
      )}
      <div className="flex flex-col gap-2">
        <Button type="button" onClick={() => void inspectAndProceed()}>
          <IconRefresh aria-hidden="true" className="size-4" />
          Retry
        </Button>
        <Button type="button" variant="outline" onClick={onConnectRemote}>
          Connect to a server instead
        </Button>
        <Button type="button" variant="ghost" onClick={onBack}>
          <IconArrowLeft aria-hidden="true" className="size-4" />
          Back
        </Button>
      </div>
    </div>
  );
}
