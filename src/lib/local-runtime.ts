import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { normalizeBaseUrl } from "./runtime/client.ts";

export const LOCAL_RUNTIME_URL = "http://127.0.0.1:8787";
export const DOCKER_INSTALL_URL = "https://docs.docker.com/get-docker/";
export const WSL_INSTALL_URL = "https://learn.microsoft.com/windows/wsl/install";
export const GIT_INSTALL_URL = "https://git-scm.com/download/win";
export const LOCAL_RUNTIME_PROGRESS_EVENT = "local-runtime-progress";
const SETUP_EMAIL_STORAGE_KEY = "floq.localRuntimeSetupEmail";
const LAST_URL_STORAGE_KEY = "floq.lastUrl";
const OWNER_STORAGE_KEY = "floq.localRuntimeOwner";
/** The account Floq creates for a runtime on this computer (owner.rs). Internal: never shown to the user. */
const OWNER_EMAIL = "owner@floq.invalid";
export const MAX_OWNER_NAME = 80;

/** Where the runtime on this computer lives. */
export type LocalBackend = "native" | "wsl" | "docker";

/** What setup can offer on this computer (docker.rs). Sent while nothing runs. */
export interface SetupOptions {
  /** Directly on Windows. "ready", "gitMissing", "lowDisk" or "unsupported" (not on this system, or not in this build). */
  native: { state: string; freeBytes: number | null };
  /** "ready", or why WSL cannot be used. "unsupported": not on this system, or not in this build. */
  wsl: { state: string; version: string | null; freeBytes: number | null };
  /** "stopped": installed, but its engine does not answer. */
  docker: { state: "ready" | "stopped" | "missing"; name: string | null; canOpen: boolean };
  /** Floq was set up in Docker before, so its projects are there. */
  dockerData: boolean;
  /** The user left the engine they had to choose another one. */
  choosing: boolean;
}

export interface LocalRuntimeStatus {
  engine: string | null;
  version: string | null;
  installed: boolean;
  running: boolean;
  healthy: boolean;
  url: string;
  updateAvailable: boolean;
  /** The version an update of this engine brings: older than the app when its release did not build this engine. */
  latest?: string;
  options?: SetupOptions;
}

export type LocalRuntimePhase = "docker_closed" | "needs_install" | "stopped" | "starting" | "healthy";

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

/** True for the person using a runtime Floq set up on this computer: they have no email, password or sign-out. */
export function isLocalOwner(user: { email: string } | null | undefined): boolean {
  return user?.email?.toLowerCase() === OWNER_EMAIL;
}

/** Whether this app opens the runtime on this computer by itself. Says nothing about whether it is running. */
export function opensLocalRuntime(): boolean {
  try {
    return localStorage.getItem(OWNER_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setOpensLocalRuntime(value: boolean): void {
  try {
    if (value) localStorage.setItem(OWNER_STORAGE_KEY, "1");
    else localStorage.removeItem(OWNER_STORAGE_KEY);
  } catch {
    /* ignore storage failures */
  }
}

export type MemoryStoreKind = "dragonfly" | "external" | "off";
/** Where a local runtime keeps agent memory. The address may hold a password: pass it to the desktop only, never store or log it. */
export type MemoryStore = { kind: "dragonfly" } | { kind: "external"; url: string } | { kind: "off" };

/** The form's own check; the desktop then connects to the database before setup continues. */
export function validateMemoryUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value) return "Enter the database address";
  return /^rediss?:\/\/[^\s/]+(\/0?)?$/i.test(value) ? null : "Enter an address like redis://:password@localhost:6379";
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

/** A runtime in WSL takes the next free port when 8787 is in use, so the port says nothing. */
export function isLoopbackUrl(raw: string): boolean {
  try {
    return isLoopbackHost(new URL(normalizeBaseUrl(raw)).hostname);
  } catch {
    return false;
  }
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
    localStorage.removeItem(OWNER_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** Floq lives in Docker here and Docker is closed: opening it is all that is missing. */
export function dockerIsClosed(status: LocalRuntimeStatus): boolean {
  const { options } = status;
  return !status.running && !options?.choosing && status.engine !== "WSL" && status.engine !== "Native" && options?.dockerData === true && options.docker.state === "stopped";
}

export function nativeProblem(native: SetupOptions["native"]): string | null {
  switch (native.state) {
    case "ready": return null;
    case "gitMissing": return "Needs Git for Windows, which is not installed.";
    case "lowDisk": return `Needs 5 GB of free disk space${native.freeBytes === null ? "" : `; this PC has ${Math.floor(native.freeBytes / 1024 ** 3)} GB`}.`;
    default: return "Not available on this computer.";
  }
}

/** What setup starts with: where the projects are, else the first engine that works now. Sandboxed ones come first. */
export function suggestedBackend({ native, wsl, docker, dockerData, choosing }: SetupOptions): LocalBackend {
  if (dockerData && !choosing) return "docker";
  if (wslProblem(wsl) === null) return "wsl";
  if (docker.state === "ready") return "docker";
  if (nativeProblem(native) === null) return "native";
  if (docker.state === "stopped") return "docker";
  return wsl.state !== "unsupported" ? "wsl" : native.state !== "unsupported" ? "native" : "docker";
}

export function backendReady(options: SetupOptions, backend: LocalBackend): boolean {
  if (backend === "native") return nativeProblem(options.native) === null;
  return backend === "wsl" ? wslProblem(options.wsl) === null : options.docker.state === "ready";
}

export function wslProblem(wsl: SetupOptions["wsl"]): string | null {
  switch (wsl.state) {
    case "ready": return null;
    case "wslNotInstalled": return "WSL is not installed on this PC.";
    case "restartPending": return "Restart Windows to finish installing WSL.";
    case "wslTooOld": return "WSL is out of date. Run wsl --update in a terminal.";
    case "virtualizationUnavailable": return "Virtualization is turned off in this PC's BIOS or UEFI settings.";
    case "lowDisk": return `Needs 15 GB of free disk space${wsl.freeBytes === null ? "" : `; this PC has ${Math.floor(wsl.freeBytes / 1024 ** 3)} GB`}.`;
    case "localhostForwardingDisabled": return "Your .wslconfig file turns off localhostForwarding, which Floq needs.";
    default: return "Windows did not let Floq use WSL.";
  }
}

export function deriveLocalRuntimePhase(status: LocalRuntimeStatus): LocalRuntimePhase {
  if (dockerIsClosed(status)) return "docker_closed";
  if (!status.installed) return "needs_install";
  if (!status.running) return "stopped";
  if (!status.healthy) return "starting";
  return "healthy";
}

export function formatLocalRuntimeStatus(status: LocalRuntimeStatus | null): string {
  if (!status) return "Checking local runtime…";
  if (dockerIsClosed(status)) return "Docker is closed";
  if (!status.engine) return "Not set up";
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
  // "Downloading: 12% (…)" replaces "Downloading: 11% (…)".
  const step = (line: string) => /^(.+?): \d+%/.exec(line)?.[1];
  const combined = [...existing];
  for (const line of incoming) {
    const last = combined[combined.length - 1];
    if (last !== undefined && step(line) !== undefined && step(line) === step(last)) combined.pop();
    combined.push(line);
  }
  return combined.length > maxLines ? combined.slice(combined.length - maxLines) : combined;
}

export async function getLocalRuntimeStatus(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<LocalRuntimeStatus> {
  return invoker<LocalRuntimeStatus>("local_runtime_status");
}

/** `name` is optional: empty lets Floq pick one. */
export async function pullLocalRuntime(name: string, memory: MemoryStore, backend: LocalBackend, invoker: LocalRuntimeInvoker = defaultInvoke): Promise<void> {
  await invoker<void>("local_runtime_pull", { name: name.trim() || null, memory, backend });
}

/** Connects to the user's Redis or Dragonfly from this computer. Rejects with what to fix. */
export async function checkMemoryDatabase(url: string, invoker: LocalRuntimeInvoker = defaultInvoke): Promise<void> {
  await invoker<void>("local_memory_check", { url: url.trim() });
}

/** Docker brings a Dragonfly; the other engines have no database of their own for memories. */
export function memoryKindFor(backend: LocalBackend, kind: MemoryStoreKind): MemoryStoreKind {
  return backend !== "docker" && kind === "dragonfly" ? "off" : kind;
}

/** Stops the engine in use and lets setup offer the others. Its projects stay where they are. */
export async function leaveLocalRuntime(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<void> {
  await invoker<void>("local_runtime_leave");
}

/** Starts a runtime in WSL or on Windows that stopped by itself. Does nothing for Docker, or after the user stopped it. */
export async function wakeLocalRuntime(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<void> {
  await invoker<void>("local_runtime_wake");
}

export async function openDocker(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<void> {
  await invoker<void>("local_docker_open");
}

/** The percentage in the newest progress line, if it has one. */
export function progressPercent(lines: string[]): number | null {
  const found = /: (\d+)%/.exec(lines[lines.length - 1] ?? "");
  return found ? Number(found[1]) : null;
}

export interface LocalRuntimeSession {
  token: string;
  user: { id: string; name: string; email: string; image?: string | null };
}

/** Opens the runtime on this computer without a password. Null: it was set up with an email account, so sign in normally. */
export async function openLocalRuntimeSession(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<LocalRuntimeSession | null> {
  return (await invoker<LocalRuntimeSession | null>("local_runtime_session")) ?? null;
}

export async function startLocalRuntime(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<void> {
  await invoker<void>("local_runtime_start");
}

export async function stopLocalRuntime(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<void> {
  await invoker<void>("local_runtime_stop");
}

/** Downloads a newer engine while the one in use works. True: `updateLocalRuntime` now takes only a restart. */
export async function prepareLocalRuntimeUpdate(invoker: LocalRuntimeInvoker = defaultInvoke): Promise<boolean> {
  return invoker<boolean>("local_runtime_prepare_update");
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
