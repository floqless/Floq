import type { UpdateLast, UpdatesStatus, UpdateTarget } from "./admin-types.ts";

const SEMVER = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/;
const LONG_FAILURE_CHARS = 140;

export const RUNTIME_POLL_INTERVAL_MS = 5_000;
export const RUNTIME_POLL_TIMEOUT_MS = 15 * 60_000;

/** Negative if a < b, 0 if equal, positive if a > b. Prereleases sort before the release. Unparseable gives NaN. */
export function compareVersions(a: string, b: string): number {
  const pa = SEMVER.exec(a);
  const pb = SEMVER.exec(b);
  if (!pa || !pb) return NaN;
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d) return d;
  }
  if (pa[4] === pb[4]) return 0;
  if (!pa[4]) return 1;
  if (!pb[4]) return -1;
  return pa[4] < pb[4] ? -1 : 1;
}

/** True when `current` satisfies `target` (semver current >= target, or git hash match for checkout builds). */
export function isVersionAtLeast(current: string | null, target: string | null): boolean {
  if (!current || !target) return false;
  const cmp = compareVersions(current, target);
  if (Number.isFinite(cmp)) return cmp >= 0;
  const cur = current.trim();
  const tgt = target.trim();
  return cur === tgt || cur.includes(`(${tgt})`);
}

export interface RuntimePollContext {
  targetVersion: string | null;
  previousLastAt: string | null;
}

export type RuntimePollOutcome =
  | { state: "pending" }
  | { state: "succeeded"; version: string | null }
  | { state: "failed"; message: string };

/** Decide whether a GET /v1/admin/updates snapshot finishes an in-flight runtime update poll. */
export function evaluateRuntimePoll(status: UpdatesStatus, ctx: RuntimePollContext): RuntimePollOutcome {
  const runtime = status.items.find((item) => item.target === "runtime");
  if (!runtime) return { state: "pending" };

  if (ctx.targetVersion && isVersionAtLeast(runtime.current, ctx.targetVersion)) {
    const version =
      runtime.current && Number.isFinite(compareVersions(runtime.current, ctx.targetVersion))
        ? runtime.current
        : ctx.targetVersion;
    return { state: "succeeded", version };
  }

  const isNewLast = Boolean(runtime.last && runtime.last.at !== ctx.previousLastAt);
  if (!ctx.targetVersion && !runtime.inProgress && isNewLast && runtime.last?.ok) {
    return { state: "succeeded", version: runtime.current ?? runtime.last.to ?? null };
  }

  if (!runtime.inProgress && isNewLast && runtime.last && runtime.last.ok === false) {
    return { state: "failed", message: runtime.last.message.trim() || "Runtime update failed." };
  }

  return { state: "pending" };
}

export type RuntimePollFinal =
  | { state: "succeeded"; version: string | null; status: UpdatesStatus }
  | { state: "failed"; message: string; status: UpdatesStatus }
  | { state: "timeout" }
  | { state: "cancelled" };

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Poll GET /v1/admin/updates every `intervalMs` for up to `timeoutMs`, tolerating connection errors while the runtime restarts. */
export async function pollRuntimeUpdate(options: {
  poll: () => Promise<UpdatesStatus>;
  targetVersion: string | null;
  previousLastAt: string | null;
  intervalMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  onStatus?: (status: UpdatesStatus) => void;
}): Promise<RuntimePollFinal> {
  const intervalMs = options.intervalMs ?? RUNTIME_POLL_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? RUNTIME_POLL_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? abortableSleep;
  const deadline = now() + timeoutMs;

  while (true) {
    if (options.signal?.aborted) return { state: "cancelled" };
    const remaining = deadline - now();
    if (remaining <= 0) return { state: "timeout" };
    await sleep(Math.min(intervalMs, remaining), options.signal);
    if (options.signal?.aborted) return { state: "cancelled" };

    let status: UpdatesStatus;
    try {
      status = await options.poll();
    } catch {
      if (now() >= deadline) return { state: "timeout" };
      continue;
    }
    if (options.signal?.aborted) return { state: "cancelled" };
    options.onStatus?.(status);

    const outcome = evaluateRuntimePoll(status, {
      targetVersion: options.targetVersion,
      previousLastAt: options.previousLastAt,
    });
    if (outcome.state === "succeeded") return { ...outcome, status };
    if (outcome.state === "failed") return { ...outcome, status };
    if (now() >= deadline) return { state: "timeout" };
  }
}

export function isLongFailureMessage(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed) return false;
  if (trimmed.length > LONG_FAILURE_CHARS) return true;
  return trimmed.split(/\r?\n/).filter((line) => line.trim().length > 0).length > 1;
}

export interface FormattedUpdateLast {
  summary: string;
  /** Full raw failure message when expandable, otherwise null. */
  expandableDetail: string | null;
  automatic: boolean;
  ok: boolean;
}

function defaultFormatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function formatUpdateLast(
  last: UpdateLast,
  formatDate: (iso: string) => string = defaultFormatDate,
): FormattedUpdateLast {
  const when = formatDate(last.at);
  const move = last.from && last.to ? `${last.from} to ${last.to}` : last.to ? `to ${last.to}` : "";
  const trimmed = last.message.trim();

  if (last.ok) {
    const singleLine = trimmed.replace(/\s+/g, " ");
    const prefix = `Last update (${when})${move ? `: ${move}` : ""}`;
    const summary = singleLine ? `${prefix}${move ? "." : ":"} ${singleLine}` : prefix;
    return { summary, expandableDetail: null, automatic: last.automatic, ok: true };
  }

  const prefix = `Last update failed (${when})${move ? ` (${move})` : ""}`;
  if (!trimmed) {
    return { summary: `${prefix}.`, expandableDetail: null, automatic: last.automatic, ok: false };
  }
  if (isLongFailureMessage(trimmed)) {
    const firstLine = trimmed.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? trimmed;
    const preview =
      firstLine.length > LONG_FAILURE_CHARS
        ? `${firstLine.slice(0, LONG_FAILURE_CHARS - 1).trimEnd()}…`
        : firstLine;
    return { summary: `${prefix}: ${preview}`, expandableDetail: trimmed, automatic: last.automatic, ok: false };
  }
  return { summary: `${prefix}: ${trimmed}`, expandableDetail: null, automatic: last.automatic, ok: false };
}

export function markItemInProgress(status: UpdatesStatus | null, target: UpdateTarget): UpdatesStatus | null {
  if (!status) return status;
  return {
    ...status,
    items: status.items.map((item) => (item.target === target ? { ...item, inProgress: true } : item)),
  };
}
