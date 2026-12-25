import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { agentToken } from "../dist/image/floq-browserd-core.mjs";
import { BrowserMcpService } from "../dist/browserMcp.js";

const daemonPath = fileURLToPath(new URL("../dist/image/floq-browserd.mjs", import.meta.url));
const workerPath = fileURLToPath(new URL("../dist/image/floq-browser-mcp-worker.mjs", import.meta.url));
const chromium = process.env.FLOQ_TEST_CHROMIUM;
const A = "aaaaaaaa-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-0000-0000-000000000002";
const additionalAgents = Array.from({ length: 8 }, (_, index) => `cccccccc-0000-0000-0000-${String(index + 3).padStart(12, "0")}`);

test("one owner shares login state across two agents, refuses a second user, and isolates agent tab state", { skip: !chromium ? "set FLOQ_TEST_CHROMIUM to a runnable headless shell" : false, timeout: 120_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "floq-browser-mcp-isolation-"));
  const privateTmp = join(home, "tmp");
  mkdirSync(privateTmp);
  const rootA = join(home, "project-a");
  const rootB = join(home, "project-b");
  mkdirSync(rootA); mkdirSync(rootB);
  writeFileSync(join(rootA, "own.txt"), "A");
  writeFileSync(join(rootB, "secret.txt"), "B");
  symlinkSync(join(rootB, "secret.txt"), join(rootA, "linked-secret.txt"));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const pages = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<input id='upload' type='file'><script>document.cookie='shared=1; SameSite=Lax'; console.log('page-console-marker')</script>");
  });
  await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
  t.after(async () => new Promise<void>((resolve) => pages.close(() => resolve())));
  const pageAddress = pages.address();
  assert.ok(pageAddress && typeof pageAddress === "object");
  const pageUrl = `http://127.0.0.1:${pageAddress.port}/`;

  const daemon = spawn(process.execPath, [daemonPath], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: privateTmp, FLOQ_BROWSER_EXECUTABLE: chromium!, FLOQ_BROWSER_HEADLESS: "1", FLOQ_BROWSER_NO_SANDBOX: "1" }, stdio: ["pipe", "pipe", "pipe"] });
  let daemonToken = "";
  let daemonPort = 0;
  let stdout = "";
  const daemonReady = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("browser daemon startup timed out")), 20_000);
    daemon.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      for (;;) {
        const nl = stdout.indexOf("\n");
        if (nl < 0) break;
        const line = stdout.slice(0, nl); stdout = stdout.slice(nl + 1);
        try {
          const message = JSON.parse(line) as { type?: string; token?: string; port?: number };
          if (message.type === "ready" && message.token && message.port) { clearTimeout(timer); daemonToken = message.token; daemonPort = message.port; resolve(); }
        } catch { /* ignore non-JSON output */ }
      }
    });
    daemon.once("error", (error) => { clearTimeout(timer); reject(error); });
    daemon.once("exit", (code) => { if (!daemonPort) { clearTimeout(timer); reject(new Error(`browser daemon exited before ready (${code})`)); } });
  });
  const stopDaemon = async () => {
    if (daemon.exitCode !== null || daemon.signalCode !== null) return;
    daemon.stdin!.write(JSON.stringify({ type: "shutdown" }) + "\n");
    await Promise.race([new Promise<void>((resolve) => daemon.once("exit", () => resolve())), new Promise<void>((resolve) => setTimeout(() => { daemon.kill("SIGKILL"); resolve(); }, 4_000))]);
  };
  t.after(stopDaemon);
  await daemonReady;
  daemon.stdin!.write(JSON.stringify({ type: "agent.project", agent: A, project: "project-a" }) + "\n");
  daemon.stdin!.write(JSON.stringify({ type: "agent.project", agent: B, project: "project-b" }) + "\n");
  for (const agent of additionalAgents) daemon.stdin!.write(JSON.stringify({ type: "agent.project", agent, project: "project-a" }) + "\n");

  const rootFor = new Map([[A, rootA], [B, rootB], ...additionalAgents.map((agent) => [agent, rootA] as const)]);
  const tokens = new Map<string, { user: string; agent: string }>([["token-a", { user: "owner", agent: A }], ["token-b", { user: "owner", agent: B }], ["token-other", { user: "other", agent: "dddddddd-0000-0000-0000-000000000003" }]]);
  for (let index = 0; index < additionalAgents.length; index++) tokens.set(`token-${index + 3}`, { user: "owner", agent: additionalAgents[index] });
  const fakeHandle = { userId: "owner", uid: process.getuid?.() ?? 1000, mountPath: home };
  const shards = {
    awakeHandle: () => fakeHandle,
    driver: {
      spawnPipe: (_handle: unknown, spec: { file: string; env?: Record<string, string> }) => spawn(process.execPath, [spec.file], { cwd: home, env: { ...process.env, HOME: home, TMPDIR: privateTmp, ...spec.env }, stdio: ["pipe", "pipe", "pipe"] }) as ChildProcess & { stdin: NodeJS.WritableStream; stdout: NodeJS.ReadableStream; stderr: NodeJS.ReadableStream; exitCode: number | null; signalCode: NodeJS.Signals | null; kill(signal?: NodeJS.Signals): boolean },
    },
  };
  const browser = {
    ensure: async (_userId: string, options: { agentId?: string }) => ({ wsEndpoint: `ws://127.0.0.1:${daemonPort}/devtools/browser?agent=${options.agentId}`, token: agentToken(daemonToken, options.agentId!) }),
  };
  const service = new BrowserMcpService(shards as never, browser as never, 100, async (_user, agent) => rootFor.get(agent) ?? null, workerPath);
  const tokensServer = createServer(async (req, res) => {
    const token = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
    const identity = tokens.get(token ?? "");
    if (!identity) { res.writeHead(401).end(); return; }
    let body: unknown;
    if (req.method === "POST") {
      let raw = ""; for await (const chunk of req) raw += chunk.toString();
      try { body = JSON.parse(raw); } catch { res.writeHead(400).end(); return; }
    }
    await service.handleRequest(req, res, body, identity.user, identity.agent);
  });
  await new Promise<void>((resolve) => tokensServer.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await service.shutdown(); await new Promise<void>((resolve) => tokensServer.close(() => resolve())); });
  const endpoint = tokensServer.address();
  assert.ok(endpoint && typeof endpoint === "object");

  const init = async (token: string) => {
    const response = await fetch(`http://127.0.0.1:${endpoint.port}/internal/browser/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "isolation-test", version: "1" } } }) });
    assert.equal(response.status, 200);
    const sessionId = response.headers.get("mcp-session-id");
    assert.ok(sessionId);
    const client = { token, sessionId };
    await rpc(client, { jsonrpc: "2.0", method: "notifications/initialized" });
    return client;
  };
  type Client = { token: string; sessionId: string };
  const rpc = async (client: Client, message: Record<string, unknown>) => {
    const response = await fetch(`http://127.0.0.1:${endpoint.port}/internal/browser/mcp`, { method: "POST", headers: { authorization: `Bearer ${client.token}`, accept: "application/json, text/event-stream", "content-type": "application/json", "mcp-session-id": client.sessionId }, body: JSON.stringify(message) });
    if (!response.ok) return { status: response.status };
    if (response.status === 202) return { status: 202 };
    const text = await response.text();
    const data = text.split(/\r?\n/).find((line) => line.startsWith("data: "));
    return { status: response.status, message: data ? JSON.parse(data.slice(6)) as Record<string, unknown> : null };
  };
  const call = async (client: Client, id: number, name: string, args: Record<string, unknown> = {}) => (await rpc(client, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })).message as { result?: { content?: Array<{ text?: string }> }; error?: unknown };
  const a = await init("token-a");
  const samplePss = async (agents: number) => {
    if (process.env.FLOQ_TEST_PSS_REPORT !== "1") return;
    const child = (service as unknown as { workers: Map<string, { child: { pid?: number } }> }).workers.get("owner")?.child;
    assert.ok(child?.pid);
    const samplesMiB: number[] = [];
    for (let index = 0; index < 3; index++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      const rollup = await import("node:fs/promises").then(({ readFile }) => readFile(`/proc/${child.pid}/smaps_rollup`, "utf8"));
      const pssKiB = Number(/^Pss:\s+(\d+)/m.exec(rollup)?.[1]);
      samplesMiB.push(Number((pssKiB / 1024).toFixed(1)));
    }
    t.diagnostic("FLOQ_MCP_PSS " + JSON.stringify({ agents, samplesMiB }));
  };
  await call(a, 15, "browser_tabs", { action: "new", url: "about:blank" });
  await samplePss(1);
  const b = await init("token-b");
  await call(b, 16, "browser_tabs", { action: "new", url: "about:blank" });
  for (let index = 0; index < 3; index++) {
    const next = await init(`token-${index + 3}`);
    await call(next, 17 + index, "browser_tabs", { action: "new", url: "about:blank" });
  }
  await samplePss(5);
  for (let index = 3; index < additionalAgents.length; index++) {
    const next = await init(`token-${index + 3}`);
    await call(next, 20 + index, "browser_tabs", { action: "new", url: "about:blank" });
  }
  await samplePss(10);

  const newA = await call(a, 2, "browser_tabs", { action: "new", url: pageUrl + "?owner=A" });
  const newB = await call(b, 2, "browser_tabs", { action: "new", url: pageUrl + "?owner=B" });
  assert.ok(newA.result?.content?.length && newB.result?.content?.length, "both agents can create tabs concurrently");
  const tabsA = await call(a, 3, "browser_tabs", { action: "list" });
  const tabsB = await call(b, 3, "browser_tabs", { action: "list" });
  assert.match(tabsA.result?.content?.[0]?.text ?? "", /owner=A/);
  assert.match(tabsB.result?.content?.[0]?.text ?? "", /owner=B/);
  assert.doesNotMatch(tabsA.result?.content?.[0]?.text ?? "", /owner=B/);
  assert.doesNotMatch(tabsB.result?.content?.[0]?.text ?? "", /owner=A/);
  const longCall = call(a, 64, "browser_wait_for", { time: 0.5 });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const idleSessionTabs = await call(b, 65, "browser_tabs", { action: "list" });
  assert.match(idleSessionTabs.result?.content?.[0]?.text ?? "", /owner=B/, "worker remains alive during a long call and preserves another session's tabs after idle timeout");
  await longCall;
  const bBeforeClose = await call(b, 66, "browser_tabs", { action: "list" });
  const bTabsText = bBeforeClose.result?.content?.[0]?.text ?? "";
  assert.match(bTabsText, /owner=B/);
  const bOwnedIndex = Number(/- (\d+):.*owner=B/.exec(bTabsText)?.[1]);
  assert.ok(Number.isInteger(bOwnedIndex) && bOwnedIndex >= 0);
  await call(b, 67, "browser_tabs", { action: "select", index: bOwnedIndex });
  const aAfterBReorder = await call(a, 68, "browser_tabs", { action: "list" });
  assert.match(aAfterBReorder.result?.content?.[0]?.text ?? "", /owner=A/);
  await call(a, 31, "browser_navigate", { url: pageUrl + "?owner=A2" });
  const bAfterANavigation = await call(b, 32, "browser_tabs", { action: "list" });
  assert.match(bAfterANavigation.result?.content?.[0]?.text ?? "", /owner=B/);
  assert.doesNotMatch(bAfterANavigation.result?.content?.[0]?.text ?? "", /owner=A2/);
  const cookieA = await call(a, 4, "browser_evaluate", { function: "() => { document.cookie = 'shared=1; SameSite=Lax'; console.log('session-a-console-marker'); return document.cookie; }" });
  assert.match(cookieA.result?.content?.map((x) => x.text).join("\n") ?? "", /shared=1/);
  const cookieB = await call(b, 4, "browser_evaluate", { function: "() => document.cookie" });
  assert.match(cookieB.result?.content?.map((x) => x.text).join("\n") ?? "", /shared=1/, "the user login cookie jar is shared on purpose");
  const consoleB = await call(b, 5, "browser_console_messages", { level: "info", all: true });
  assert.doesNotMatch(consoleB.result?.content?.map((x) => x.text).join("\n") ?? "", /session-a-console-marker/);
  await call(a, 51, "browser_evaluate", { function: `() => fetch(${JSON.stringify(pageUrl + "?request=A")})` });
  await call(b, 52, "browser_evaluate", { function: `() => fetch(${JSON.stringify(pageUrl + "?request=B")})` });
  const requestsA = await call(a, 53, "browser_network_requests", { static: false, all: true });
  const requestsB = await call(b, 54, "browser_network_requests", { static: false, all: true });
  assert.match(requestsA.result?.content?.map((x) => x.text).join("\n") ?? "", /request=A/);
  assert.doesNotMatch(requestsA.result?.content?.map((x) => x.text).join("\n") ?? "", /request=B/);
  assert.match(requestsB.result?.content?.map((x) => x.text).join("\n") ?? "", /request=B/);
  assert.doesNotMatch(requestsB.result?.content?.map((x) => x.text).join("\n") ?? "", /request=A/);
  await call(a, 55, "browser_evaluate", { function: `() => window.open(${JSON.stringify(pageUrl + "?owner=popup-A")}, '_blank')` });
  const popupA = await call(a, 56, "browser_tabs", { action: "list" });
  const popupB = await call(b, 57, "browser_tabs", { action: "list" });
  assert.match(popupA.result?.content?.[0]?.text ?? "", /popup-A/);
  assert.doesNotMatch(popupB.result?.content?.[0]?.text ?? "", /popup-A/);
  await call(a, 58, "browser_take_screenshot", { scale: "css" });
  await call(b, 59, "browser_take_screenshot", { scale: "css" });
  assert.ok(readdirSync(join(home, ".floq/browser/output", a.sessionId)).length, "A screenshot is saved under A's private output directory");
  assert.ok(readdirSync(join(home, ".floq/browser/output", b.sessionId)).length, "B screenshot is saved under B's private output directory");

  const deniedAbsolute = await call(a, 6, "browser_file_upload", { paths: [join(rootB, "secret.txt")] });
  assert.ok(deniedAbsolute.error || (deniedAbsolute.result as { isError?: boolean } | undefined)?.isError, "absolute path in B's project must be refused");
  const deniedSymlink = await call(a, 7, "browser_file_upload", { paths: [join(rootA, "linked-secret.txt")] });
  assert.ok(deniedSymlink.error || (deniedSymlink.result as { isError?: boolean } | undefined)?.isError, "symlink into B's project must be refused");
  const deniedSave = await call(a, 8, "browser_snapshot", { filename: "../project-b/outside.md" });
  assert.ok(deniedSave.error || (deniedSave.result as { isError?: boolean } | undefined)?.isError, "relative output cannot escape A's project");
  const deniedSelect = await call(a, 33, "browser_tabs", { action: "select", index: 99 });
  assert.ok((deniedSelect.result as { isError?: boolean } | undefined)?.isError, "A cannot select B's session-local tab index");
  const deniedClose = await call(a, 35, "browser_tabs", { action: "close", index: 99 });
  assert.ok((deniedClose.result as { isError?: boolean } | undefined)?.isError, "A cannot close B's session-local tab index");
  const bAfterAClose = await call(b, 34, "browser_tabs", { action: "list" });
  assert.match(bAfterAClose.result?.content?.[0]?.text ?? "", /owner=B/);

  for (const scheme of ["file:///etc/passwd", "chrome://settings", "devtools://devtools/bundled/inspector.html"]) {
    const direct = await call(a, 60, "browser_navigate", { url: scheme });
    assert.ok(direct.error || (direct.result as { isError?: boolean } | undefined)?.isError, `browser_navigate refused ${scheme}`);
    const tab = await call(a, 61, "browser_tabs", { action: "new", url: scheme });
    assert.ok(tab.error || (tab.result as { isError?: boolean } | undefined)?.isError, `browser_tabs new refused ${scheme}`);
    await call(a, 62, "browser_evaluate", { function: `() => { window.open(${JSON.stringify(scheme)}, '_blank'); return 'attempted'; }` });
    const afterScript = await call(a, 63, "browser_tabs", { action: "list" });
    assert.doesNotMatch(afterScript.result?.content?.[0]?.text ?? "", /(?:file|chrome|devtools):\/\//, `page script did not open ${scheme}`);
  }

  assert.equal((await rpc(a, { jsonrpc: "2.0", id: 9, method: "tools/list", params: {} })).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${endpoint.port}/internal/browser/mcp`, { method: "POST", headers: { authorization: "Bearer token-a", accept: "application/json, text/event-stream", "content-type": "application/json", "mcp-session-id": b.sessionId }, body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/list", params: {} }) })).status, 403, "A's authenticated session cannot reuse B's MCP session id");
  assert.equal((await fetch(`http://127.0.0.1:${endpoint.port}/internal/browser/mcp`, { method: "POST", headers: { authorization: "Bearer token-other", accept: "application/json, text/event-stream", "content-type": "application/json", "mcp-session-id": a.sessionId }, body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/list", params: {} }) })).status, 403, "another user cannot use A's MCP session");
  const deleted = await fetch(`http://127.0.0.1:${endpoint.port}/internal/browser/mcp`, { method: "DELETE", headers: { authorization: "Bearer token-a", "mcp-session-id": a.sessionId } });
  assert.equal(deleted.status, 200);
  assert.equal((await rpc(a, { jsonrpc: "2.0", id: 12, method: "tools/list", params: {} })).status, 404, "deleted session id is refused");
  const a2 = await init("token-a");
  const aAfterDelete = await call(a2, 14, "browser_tabs", { action: "list" });
  assert.doesNotMatch(aAfterDelete.result?.content?.[0]?.text ?? "", /owner=A/);
  assert.ok((await call(b, 13, "browser_tabs", { action: "list" })).result?.content?.length, "B remains usable after A closes");
  const workerBeforeCrash = (service as unknown as { workers: Map<string, { child: ChildProcess }> }).workers.get("owner");
  assert.ok(workerBeforeCrash?.child.pid);
  const interrupted = call(a2, 71, "browser_wait_for", { time: 5 });
  await new Promise((resolve) => setTimeout(resolve, 150));
  workerBeforeCrash.child.kill("SIGKILL");
  const interruptedResult = await interrupted;
  assert.match(JSON.stringify(interruptedResult), /worker stopped|failed/i, "the interrupted call gets one clear failure");
  const recoveredB = await call(b, 72, "browser_tabs", { action: "list" });
  assert.ok(recoveredB.result?.content?.length, "B's next call starts a fresh worker and succeeds");
  await stopDaemon();
  const restartedDaemon = spawn(process.execPath, [daemonPath], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, TMPDIR: privateTmp, FLOQ_BROWSER_EXECUTABLE: chromium!, FLOQ_BROWSER_HEADLESS: "1", FLOQ_BROWSER_NO_SANDBOX: "1" }, stdio: ["pipe", "pipe", "pipe"] });
  let restartedToken = "", restartedPort = 0, restartedStdout = "";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("restarted browser daemon startup timed out")), 20_000);
    restartedDaemon.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
      restartedStdout += chunk;
      for (;;) {
        const nl = restartedStdout.indexOf("\n"); if (nl < 0) break;
        const line = restartedStdout.slice(0, nl); restartedStdout = restartedStdout.slice(nl + 1);
        try {
          const message = JSON.parse(line) as { type?: string; token?: string; port?: number };
          if (message.type === "ready" && message.token && message.port) { clearTimeout(timer); restartedToken = message.token; restartedPort = message.port; resolve(); }
        } catch { /* ignore non-JSON output */ }
      }
    });
    restartedDaemon.once("error", (error) => { clearTimeout(timer); reject(error); });
  });
  restartedDaemon.stdin!.write(JSON.stringify({ type: "agent.project", agent: A, project: "project-a" }) + "\n");
  restartedDaemon.stdin!.write(JSON.stringify({ type: "agent.project", agent: B, project: "project-b" }) + "\n");
  daemonToken = restartedToken;
  daemonPort = restartedPort;
  t.after(async () => {
    if (restartedDaemon.exitCode !== null || restartedDaemon.signalCode !== null) return;
    restartedDaemon.stdin!.write(JSON.stringify({ type: "shutdown" }) + "\n");
    await Promise.race([new Promise<void>((resolve) => restartedDaemon.once("exit", () => resolve())), new Promise<void>((resolve) => setTimeout(() => { restartedDaemon.kill("SIGKILL"); resolve(); }, 4_000))]);
  });
  const afterRestart = await call(b, 75, "browser_tabs", { action: "list" });
  assert.ok(afterRestart.result?.content?.length, "existing MCP session reconnects to the restarted daemon endpoint/token");
});
