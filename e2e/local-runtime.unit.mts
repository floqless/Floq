// Run: node --experimental-strip-types --test e2e/local-runtime.unit.mts
import test from "node:test";
import assert from "node:assert/strict";
import type { LocalRuntimeStatus } from "../src/lib/local-runtime.ts";

const store = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => void store.clear(),
};

const {
  LOCAL_RUNTIME_PROGRESS_EVENT,
  LOCAL_RUNTIME_URL,
  appendProgressLines,
  clearLastUrlIfLocal,
  deriveLocalRuntimePhase,
  formatLocalRuntimeStatus,
  getLocalRuntimeLogs,
  getLocalRuntimeSetupToken,
  getLocalRuntimeStatus,
  isLocalRuntimeUrl,
  isVerifiedHealthyLocalUrl,
  listenLocalRuntimeProgress,
  loadPendingSetupEmail,
  normalizeAdminEmail,
  isLocalOwner,
  openLocalRuntimeSession,
  opensLocalRuntime,
  pullLocalRuntime,
  wakeLocalRuntime,
  openDocker,
  progressPercent,
  wslProblem,
  isLoopbackUrl,
  setOpensLocalRuntime,
  removeLocalRuntime,
  resolveLocalRuntimeAuthStep,
  savePendingSetupEmail,
  startLocalRuntime,
  stopLocalRuntime,
  updateLocalRuntime,
  validateMemoryUrl,
} = await import("../src/lib/local-runtime.ts");

const { RuntimeClient } = await import("../src/lib/runtime/client.ts");

function makeStatus(overrides: Partial<LocalRuntimeStatus> = {}): LocalRuntimeStatus {
  return {
    engine: "Docker",
    version: "27.5.1",
    installed: true,
    running: true,
    healthy: true,
    url: LOCAL_RUNTIME_URL,
    updateAvailable: false,
    ...overrides,
  };
}

test("admin email validation and pending setup email persistence", () => {
  store.clear();
  assert.equal(normalizeAdminEmail("  Alice@Example.COM "), "alice@example.com");

  assert.equal(loadPendingSetupEmail(), "");
  savePendingSetupEmail("  Alice@Example.COM ");
  assert.equal(loadPendingSetupEmail(), "alice@example.com");
  savePendingSetupEmail(null);
  assert.equal(loadPendingSetupEmail(), "");
});

test("memory database addresses are checked in the form", () => {
  for (const good of ["redis://localhost:6379", " rediss://user:p%40ss@db.example.com:6380/0 "]) assert.equal(validateMemoryUrl(good), null, good);
  for (const bad of ["", "localhost:6379", "http://localhost:6379", "redis://", "redis://h:6379/2"]) assert.ok(validateMemoryUrl(bad), bad);
});

test("clearLastUrlIfLocal clears only matching local runtime URLs", () => {
  store.clear();
  store.set("floq.lastUrl", "https://runtime.example.com");
  clearLastUrlIfLocal();
  assert.equal(store.get("floq.lastUrl"), "https://runtime.example.com");

  store.set("floq.lastUrl", "http://127.0.0.1:8787/");
  clearLastUrlIfLocal();
  assert.equal(store.get("floq.lastUrl"), undefined);
});

test("URL verification accepts only verified healthy loopback local runtime URLs", () => {
  const healthy = makeStatus();
  assert.equal(isLocalRuntimeUrl("http://127.0.0.1:8787"), true);
  assert.equal(isLocalRuntimeUrl("http://127.0.0.1:8787/"), true);
  assert.equal(isLocalRuntimeUrl("http://127.0.0.1:9999"), false);
  assert.equal(isLocalRuntimeUrl("https://runtime.example.com"), false);
  assert.equal(isLocalRuntimeUrl("http://user:pass@127.0.0.1:8787"), false);
  assert.equal(isLocalRuntimeUrl("http://localhost:8787", "http://127.0.0.1:8787"), false);

  assert.equal(isVerifiedHealthyLocalUrl("http://127.0.0.1:8787", healthy), true);
  assert.equal(isVerifiedHealthyLocalUrl("https://runtime.example.com", healthy), false);
  assert.equal(isVerifiedHealthyLocalUrl("http://127.0.0.1:8787", makeStatus({ healthy: false })), false);
  assert.equal(isVerifiedHealthyLocalUrl("http://127.0.0.1:8787", makeStatus({ running: false })), false);
  assert.equal(isVerifiedHealthyLocalUrl("http://127.0.0.1:8787", makeStatus({ installed: false })), false);
  assert.equal(
    isVerifiedHealthyLocalUrl("https://evil.example.com", makeStatus({ url: "https://evil.example.com" })),
    false,
  );
});

test("phase derivation and status formatting cover all lifecycle states", () => {
  assert.equal(deriveLocalRuntimePhase(makeStatus({ engine: null, installed: false, running: false, healthy: false })), "needs_install");
  assert.equal(formatLocalRuntimeStatus(makeStatus({ engine: null, version: null, installed: false, running: false, healthy: false })), "Not set up");

  assert.equal(deriveLocalRuntimePhase(makeStatus({ installed: false, running: false, healthy: false })), "needs_install");
  assert.equal(formatLocalRuntimeStatus(makeStatus({ installed: false, running: false, healthy: false })), "Docker 27.5.1 · Not installed");

  assert.equal(deriveLocalRuntimePhase(makeStatus({ running: false, healthy: false })), "stopped");
  assert.equal(formatLocalRuntimeStatus(makeStatus({ running: false, healthy: false })), "Docker 27.5.1 · Stopped");

  assert.equal(deriveLocalRuntimePhase(makeStatus({ healthy: false })), "starting");
  assert.equal(formatLocalRuntimeStatus(makeStatus({ healthy: false })), "Docker 27.5.1 · Starting");

  assert.equal(deriveLocalRuntimePhase(makeStatus()), "healthy");
  assert.equal(formatLocalRuntimeStatus(makeStatus()), "Docker 27.5.1 · Running · Healthy");
});

test("appendProgressLines splits lines cleanly and caps line count", () => {
  let lines: string[] = [];
  lines = appendProgressLines(lines, "pulling layer 1\r\npulling layer 2\n\n", 3);
  lines = appendProgressLines(lines, "pulling layer 3\npulling layer 4", 3);
  assert.deepEqual(lines, ["pulling layer 2", "pulling layer 3", "pulling layer 4"]);
});

test("IPC wrappers pass exact command names and argument contracts", async () => {
  const calls: Array<{ command: string; args: Record<string, unknown> | undefined }> = [];
  const invoker = async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push({ command, args });
    if (command === "local_runtime_status") return makeStatus() as T;
    if (command === "local_runtime_logs") return "redacted log line\n" as T;
    if (command === "local_runtime_setup_token") return "  tok-123  " as T;
    return undefined as T;
  };

  const status = await getLocalRuntimeStatus(invoker);
  assert.equal(status.url, LOCAL_RUNTIME_URL);

  await pullLocalRuntime("  Ana ", { kind: "dragonfly" }, "docker", invoker);
  await pullLocalRuntime(" ", { kind: "external", url: "redis://:pw@localhost:6379" }, "docker", invoker);
  await pullLocalRuntime("", { kind: "off" }, "wsl", invoker);
  await wakeLocalRuntime(invoker);
  await openDocker(invoker);
  await startLocalRuntime(invoker);
  await stopLocalRuntime(invoker);
  await updateLocalRuntime(invoker);

  await assert.rejects(() => removeLocalRuntime({ confirmed: false, deleteData: true }, invoker), /confirmed/);
  await removeLocalRuntime({ confirmed: true, deleteData: false }, invoker);
  await removeLocalRuntime({ confirmed: true, deleteData: true }, invoker);

  const logs = await getLocalRuntimeLogs(invoker);
  assert.equal(logs, "redacted log line\n");

  const token = await getLocalRuntimeSetupToken(invoker);
  assert.equal(token, "tok-123");

  const emptyToken = await getLocalRuntimeSetupToken(async () => "   " as never);
  assert.equal(emptyToken, null);

  assert.deepEqual(calls, [
    { command: "local_runtime_status", args: undefined },
    { command: "local_runtime_pull", args: { name: "Ana", memory: { kind: "dragonfly" }, backend: "docker" } },
    { command: "local_runtime_pull", args: { name: null, memory: { kind: "external", url: "redis://:pw@localhost:6379" }, backend: "docker" } },
    { command: "local_runtime_pull", args: { name: null, memory: { kind: "off" }, backend: "wsl" } },
    { command: "local_runtime_wake", args: undefined },
    { command: "local_docker_open", args: undefined },
    { command: "local_runtime_start", args: undefined },
    { command: "local_runtime_stop", args: undefined },
    { command: "local_runtime_update", args: undefined },
    { command: "local_runtime_remove", args: { confirmed: true, deleteData: false } },
    { command: "local_runtime_remove", args: { confirmed: true, deleteData: true } },
    { command: "local_runtime_logs", args: undefined },
    { command: "local_runtime_setup_token", args: undefined },
  ]);
});

test("the runtime on this computer opens with the desktop's session, and an email install does not", async () => {
  const session = { token: "t", user: { id: "u", name: "Ana", email: "owner@floq.invalid" } };
  assert.deepEqual(await openLocalRuntimeSession(async () => session as never), session);
  assert.equal(await openLocalRuntimeSession(async () => null as never), null);
  assert.equal(isLocalOwner(session.user), true);
  assert.equal(isLocalOwner({ email: "person@example.test" }), false);
  assert.equal(isLocalOwner(null), false);
  store.clear();
  setOpensLocalRuntime(true);
  assert.equal(opensLocalRuntime(), true);
  clearLastUrlIfLocal();
  assert.equal(opensLocalRuntime(), false);
});

test("listenLocalRuntimeProgress subscribes to local-runtime-progress event", async () => {
  const events: string[] = [];
  let subscribedEvent = "";
  const unlisten = await listenLocalRuntimeProgress(
    (msg) => events.push(msg),
    async (event, handler) => {
      subscribedEvent = event;
      handler({ payload: "Pulling ghcr.io/floqless/floq-runtime" });
      return () => {};
    },
  );
  assert.equal(subscribedEvent, LOCAL_RUNTIME_PROGRESS_EVENT);
  assert.deepEqual(events, ["Pulling ghcr.io/floqless/floq-runtime"]);
  unlisten();
});

test("resolveLocalRuntimeAuthStep verifies fresh vs stale setup token and never persists token", async () => {
  store.clear();
  savePendingSetupEmail("admin@floq.dev");

  // 1. Fresh token -> SetupStep prefilled in memory, never saved in storage.
  const fresh = await resolveLocalRuntimeAuthStep({
    status: makeStatus(),
    email: loadPendingSetupEmail(),
    getSetupToken: async () => "fresh-secret-token",
    setupLookup: async (url, email, token) => {
      assert.equal(url, LOCAL_RUNTIME_URL);
      assert.equal(email, "admin@floq.dev");
      assert.equal(token, "fresh-secret-token");
      return "setup";
    },
  });
  assert.deepEqual(fresh, {
    kind: "setup",
    url: LOCAL_RUNTIME_URL,
    email: "admin@floq.dev",
    setupToken: "fresh-secret-token",
  });
  for (const value of store.values()) {
    assert.ok(!value.includes("fresh-secret-token"), "setup token must never be persisted");
  }

  // 2. Stale/used token or existing install -> normal sign-in.
  const stale = await resolveLocalRuntimeAuthStep({
    status: makeStatus(),
    email: "admin@floq.dev",
    getSetupToken: async () => "stale-token",
    setupLookup: async () => "password",
  });
  assert.deepEqual(stale, {
    kind: "signin",
    url: LOCAL_RUNTIME_URL,
    email: "admin@floq.dev",
  });

  // 3. No token -> normal sign-in without calling setupLookup.
  let lookupCalled = false;
  const noToken = await resolveLocalRuntimeAuthStep({
    status: makeStatus(),
    email: "admin@floq.dev",
    getSetupToken: async () => null,
    setupLookup: async () => {
      lookupCalled = true;
      return "setup";
    },
  });
  assert.equal(lookupCalled, false);
  assert.deepEqual(noToken, {
    kind: "signin",
    url: LOCAL_RUNTIME_URL,
    email: "admin@floq.dev",
  });

  // 4. Unhealthy or non-local URL -> throws and never fetches token.
  let tokenFetched = false;
  await assert.rejects(
    () =>
      resolveLocalRuntimeAuthStep({
        status: makeStatus({ healthy: false }),
        email: "admin@floq.dev",
        getSetupToken: async () => {
          tokenFetched = true;
          return "tok";
        },
        setupLookup: async () => "setup",
      }),
    /not healthy/,
  );
  await assert.rejects(
    () =>
      resolveLocalRuntimeAuthStep({
        status: makeStatus({ url: "https://remote.example.com" }),
        email: "admin@floq.dev",
        getSetupToken: async () => {
          tokenFetched = true;
          return "tok";
        },
        setupLookup: async () => "setup",
      }),
    /not healthy/,
  );
  assert.equal(tokenFetched, false);
});

test("RuntimeClient.setupLookup passes setupToken to /v1/setup/lookup", async () => {
  const realFetch = globalThis.fetch;
  try {
    const requests: Array<{ url: string; body: string }> = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), body: String(init?.body ?? "") });
      return new Response(JSON.stringify({ step: "setup" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const client = new RuntimeClient(LOCAL_RUNTIME_URL);
    const res = await client.setupLookup("admin@floq.dev", "fresh-token");
    assert.deepEqual(res, { step: "setup" });
    assert.deepEqual(requests, [
      {
        url: "http://127.0.0.1:8787/v1/setup/lookup",
        body: '{"email":"admin@floq.dev","setupToken":"fresh-token"}',
      },
    ]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a closed Docker, a missing one and a first setup are told apart", () => {
  const options = (state: "ready" | "stopped" | "missing", dockerData: boolean) => ({
    wsl: { state: "ready", version: "3.0.5", freeBytes: null }, docker: { state, name: null, canOpen: true }, dockerData, native: { state: "ready", freeBytes: null }, choosing: false,
  });
  const off = { running: false, healthy: false };
  assert.equal(deriveLocalRuntimePhase(makeStatus({ ...off, options: options("stopped", true) })), "docker_closed");
  assert.equal(deriveLocalRuntimePhase(makeStatus({ ...off, installed: false, engine: null, options: options("stopped", true) })), "docker_closed");
  assert.equal(deriveLocalRuntimePhase(makeStatus({ ...off, options: options("ready", true) })), "stopped");
  assert.equal(deriveLocalRuntimePhase(makeStatus({ ...off, installed: false, engine: null, options: options("missing", true) })), "needs_install");
  assert.equal(deriveLocalRuntimePhase(makeStatus({ ...off, installed: false, engine: null, options: options("stopped", false) })), "needs_install");
  assert.equal(deriveLocalRuntimePhase(makeStatus({ ...off, engine: "WSL", options: options("stopped", true) })), "stopped");
});

test("why WSL cannot be used is said in words", () => {
  const wsl = (state: string, freeBytes: number | null = null) => wslProblem({ state, version: null, freeBytes });
  assert.equal(wsl("ready"), null);
  assert.match(wsl("lowDisk", 3 * 1024 ** 3)!, /15 GB.*has 3 GB/);
  assert.match(wsl("wslTooOld")!, /wsl --update/);
  assert.ok(wsl("something new"));
});

test("a download shows one moving line", () => {
  let lines = appendProgressLines([], "Preparing: 100% (3 of 3 MB)");
  for (const n of [1, 2, 3]) lines = appendProgressLines(lines, `Downloading: ${n}% (${n} of 100 MB)`);
  assert.deepEqual(lines, ["Preparing: 100% (3 of 3 MB)", "Downloading: 3% (3 of 100 MB)"]);
  assert.equal(progressPercent(lines), 3);
  assert.equal(progressPercent(["Starting"]), null);
});

test("a runtime in WSL may be on another port", () => {
  assert.equal(isLoopbackUrl("http://127.0.0.1:8790"), true);
  assert.equal(isLoopbackUrl("https://runtime.example.com"), false);
  assert.equal(isLoopbackUrl("nonsense url"), false);
});
