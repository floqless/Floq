import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { normalizeBaseUrl } from "./runtime/client.ts";

export const LOCAL_RUNTIME_URL = "http://127.0.0.1:8787";
export const DOCKER_INSTALL_URL = "https://docs.docker.com/get-docker/";
export const LOCAL_RUNTIME_PROGRESS_EVENT = "local-runtime-progress";
const SETUP_EMAIL_STORAGE_KEY = "floq.localRuntimeSetupEmail";
const LAST_URL_STORAGE_KEY = "floq.lastUrl";

export interface LocalRuntimeStatus {
  engine: string | null;
  version: string | null;
  installed: boolean;
  running: boolean;
  healthy: boolean;
  url: string;
  updateAvailable: boolean;
}

export type LocalRuntimePhase = "missing_docker" | "needs_install" | "stopped" | "starting" | "healthy";

export type LocalRuntimeInvoker = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
export type LocalRuntimeProgressListener = (event: string, handler: (event: { payload: string }) => void) => Promise<UnlistenFn>;

function defaultInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    return Promise.reject(new Error("Local runtime is only available in the Floq desktop app."));
  }
  return invoke<T>(command, args);
}

function defaultListen(event: string, handler: (event: { payload: string }) => void): Promise<UnlistenFn> {
  if (!isTauri()) {
    return Promise.resolve(() => {});
  }
  return listen<string>(event, handler);
}

export function normalizeAdminEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateAdminEmail(raw: string): { email?: string; error?: string } {
  const email = normalizeAdminEmail(raw);
  if (!email) return { error: "Enter the administrator email" };
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: "Enter a valid email" };
  }
  return { email };
}

export function loadPendingSetupEmail(): string {
  try {
    return localStorage.getItem(SETUP_EMAIL_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Persist only the bootstrap admin email for resuming an interrupted local setup; never store a setup token. */
export function savePendingSetupEmail(email: string | null): void {
  try {
    const normalized = email ? normalizeAdminEmail(email) : "";
    if (normalized) localStorage.setItem(SETUP_EMAIL_STORAGE_KEY, normalized);
    else localStorage.removeItem(SETUP_EMAIL_STORAGE_KEY);
  } catch {
    /* ignore storage failures */
  }
}

export function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "127.0.0.1" || lower === "localhost" || lower === "[::1]" || lower === "::1";
}

export function normalizeLocalRuntimeUrl(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  return normalizeBaseUrl(trimmed || LOCAL_RUNTIME_URL);
}

/** True when `raw` parses as an HTTP(S) loopback URL with no credentials and matches `expectedUrl`'s origin. */
export function isLocalRuntimeUrl(raw: string, expectedUrl: string = LOCAL_RUNTIME_URL): boolean {
  const normalizedTarget = normalizeBaseUrl(raw);
  const normalizedExpected = normalizeLocalRuntimeUrl(expectedUrl);
  if (!normalizedTarget || !normalizedExpected) return false;
  try {
    const target = new URL(normalizedTarget);
    const expected = new URL(normalizedExpected);
    if (target.username || target.password || expected.username || expected.password) return false;
    if (target.protocol !== "http:" && target.protocol !== "https:") return false;
    if (!isLoopbackHost(target.hostname) || !isLoopbackHost(expected.hostname)) return false;
    return target.origin === expected.origin;
  } catch {
    return false;
  }
}

/** True only when the local runtime is reported installed, running, and healthy and `rawUrl` matches its verified origin. */
export function isVerifiedHealthyLocalUrl(rawUrl: string, status: LocalRuntimeStatus | null | undefined): boolean {
  if (!status || !status.installed || !status.running || !status.healthy) return false;
  const statusUrl = normalizeLocalRuntimeUrl(status.url);
  return isLocalRuntimeUrl(statusUrl, statusUrl) && isLocalRuntimeUrl(rawUrl, statusUrl);
}

export function clearLastUrlIfLocal(expectedUrl: string = LOCAL_RUNTIME_URL): void {
  try {
    const current = localStorage.getItem(LAST_URL_STORAGE_KEY);
    if (current && isLocalRuntimeUrl(current, expectedUrl)) {
      localStorage.removeItem(LAST_URL_STORAGE_KEY);
    }
  } catch {
    /* ignore */
  }
}

export function deriveLocalRuntimePhase(status: LocalRuntimeStatus): LocalRuntimePhase {
  if (!status.engine) return "missing_docker";
  if (!status.installed) return "needs_install";
  if (!status.running) return "stopped";
  if (!status.healthy) return "starting";
  return "healthy";
}

export function formatLocalRuntimeStatus(status: LocalRuntimeStatus | null): string {
  if (!status) return "Checking local runtime…";
  if (!status.engine) return "Docker not found";
  const engineLabel = status.version ? `${status.engine} ${status.version}` : status.engine;
  if (!status.installed) return `${engineLabel} · Not installed`;
  if (!status.running) return `${engineLabel} · Stopped`;
  if (!status.healthy) return `${engineLabel} · Starting`;
  return `${engineLabel} · Running · Healthy`;
}

export function appendProgressLines(existing: string[], chunk: string, maxLines = 40): string[] {
  const incoming = chunk
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  if (incoming.length === 0) return existing;
  const combined = [...existing, ...incoming];
  return combined.length > maxLines ? combined.slice(combined.length - maxLines) : combined;
}

export async function getLocalRuntimeStatus(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<LocalRuntimeStatus> {
  return invoker<LocalRuntimeStatus>("local_runtime_status");
}

export async function pullLocalRuntime(adminEmail: string, invoker: LocalRuntimeInvoker = defaultInvoke): Promise<void> {
  const parsed = validateAdminEmail(adminEmail);
  if (!parsed.email) throw new Error(parsed.error ?? "Enter a valid administrator email");
  await invoker<void>("local_runtime_pull", { adminEmail: parsed.email });
}

export async function startLocalRuntime(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<void> {
  await invoker<void>("local_runtime_start");
}

export async function stopLocalRuntime(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<void> {
  await invoker<void>("local_runtime_stop");
}

export async function updateLocalRuntime(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<void> {
  await invoker<void>("local_runtime_update");
}

export async function removeLocalRuntime(
  options: { confirmed: boolean; deleteData: boolean },
  invoker: LocalRuntimeInvoker = defaultInvoke,
): Promise<void> {
  if (!options.confirmed) {
    throw new Error("Local runtime removal must be confirmed.");
  }
  await invoker<void>("local_runtime_remove", {
    confirmed: true,
    deleteData: Boolean(options.deleteData),
  });
}

export async function getLocalRuntimeLogs(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<string> {
  return invoker<string>("local_runtime_logs");
}

export async function getLocalRuntimeSetupToken(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<string | null> {
  const token = await invoker<string | null>("local_runtime_setup_token");
  if (typeof token !== "string") return null;
  const trimmed = token.trim();
  return trimmed ? trimmed : null;
}

export async function listenLocalRuntimeProgress(
  onMessage: (message: string) => void,
  listener: LocalRuntimeProgressListener = defaultListen,
): Promise<UnlistenFn> {
  return listener(LOCAL_RUNTIME_PROGRESS_EVENT, (event) => {
    if (typeof event.payload === "string") onMessage(event.payload);
  });
}

export type LocalRuntimeAuthResolution =
  | { kind: "setup"; url: string; email: string; setupToken: string }
  | { kind: "signin"; url: string; email: string };

/**
 * Resolve whether a verified healthy local runtime should prefill SetupStep (in memory only) or proceed to normal sign-in.
 * Only ever calls `getSetupToken` when `status` is healthy and points at a verified loopback URL.
 */
export async function resolveLocalRuntimeAuthStep(options: {
  status: LocalRuntimeStatus;
  email?: string;
  getSetupToken: () => Promise<string | null>;
  setupLookup: (url: string, email: string, setupToken: string) => Promise<"setup" | "password">;
}): Promise<LocalRuntimeAuthResolution> {
  const url = normalizeLocalRuntimeUrl(options.status.url);
  if (!isVerifiedHealthyLocalUrl(url, options.status)) {
    throw new Error("Local runtime is not healthy yet.");
  }
  const email = options.email ? normalizeAdminEmail(options.email) : "";
  if (!email) {
    return { kind: "signin", url, email: "" };
  }
  const setupToken = await options.getSetupToken();
  if (!setupToken) {
    return { kind: "signin", url, email };
  }
  const step = await options.setupLookup(url, email, setupToken);
  if (step === "setup") {
    return { kind: "setup", url, email, setupToken };
  }
  return { kind: "signin", url, email };
}
