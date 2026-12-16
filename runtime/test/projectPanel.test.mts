import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createNetServer } from "node:net";
import { createRuntimeServer } from "../dist/server.js";
import { WorkspaceFiles } from "../dist/workspaceFiles.js";
import { Artifacts } from "../dist/artifacts.js";
import { HttpError } from "../dist/errors.js";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const WORKSPACE = "33333333-3333-4333-8333-333333333333";

async function freePort(): Promise<number> {
  return new Promise((resolve) => { const server = createNetServer(); server.listen(0, "127.0.0.1", () => { const { port } = server.address() as { port: number }; server.close(() => resolve(port)); }); });
}

test("project files work without sessions, reject path escapes and enforce project ownership", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "floq-project-panel-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "checkout"), { recursive: true });
  writeFileSync(join(home, "checkout", "hello.txt"), "hello");
  mkdirSync(join(home, "Artifacts", PROJECT), { recursive: true });
  writeFileSync(join(home, "Artifacts", PROJECT, "summary.md"), "project artifact");
  const handle = { mountPath: home, uid: process.getuid() };
  const shards = { wake: async () => handle, driver: { name: "local", hostPath: (_h: unknown, cwd: string) => join(home, cwd), homePath: () => home } };
  const manager = {
    async requireProject(userId: string, orgId: string, projectId: string) {
      if (userId !== "owner" || orgId !== ORG || projectId !== PROJECT) throw new HttpError(404, "not_found", "Project not found");
    },
    async withUserShardActivity(_userId: string, fn: () => Promise<unknown>) { return fn(); },
    async conversations() { return []; },
    async list() { return []; },
    async project(_userId: string, id: string) { return id === PROJECT ? { id, cwd: "checkout" } : null; },
  };
  const pool = { async query(sql: string) {
    if (sql.includes("organization_members")) return { rows: [{ role: "owner" }] };
    if (sql.includes("FROM agent_sessions")) return { rows: [] };
    if (sql.includes("FROM floq_project_workspaces")) return { rows: [{ cwd: "checkout" }] };
    if (sql.includes("FROM floq_projects")) return { rows: [{ cwd: "checkout" }] };
    return { rows: [] };
  } };
  const auth = { handler() {}, api: { async getSession({ headers }: { headers: Headers }) { const token = headers.get("authorization"); return token === "Bearer owner-token" || token === "Bearer other-token" ? { user: { id: token.includes("owner") ? "owner" : "other" }, session: { id: "auth-session" } } : null; } } };
  const port = await freePort();
  const config = { port, host: "127.0.0.1", allowedOrigins: [], maxBodyBytes: 1_000_000, version: "test", logLevel: "error", databaseUrl: "postgres://x/y", encryptionKey: Buffer.alloc(32, 5) };
  const server = createRuntimeServer({ config, manager, auth, settings: {}, github: {}, vault: {}, orchestrator: {}, pool, credentials: {}, claudeOauth: {}, usage: {}, skills: {}, gitReview: { changes: async () => ({ changes: [], branch: null, repository: "checkout", truncated: false }) }, workspaceFiles: new WorkspaceFiles(manager as never, shards as never), artifacts: new Artifacts(manager as never, shards as never) } as never);
  await server.listen();
  t.after(async () => { await server.close(); });
  const call = async (token: string, path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { Authorization: `Bearer ${token}`, "X-Floq-Organization": ORG, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() as any };
  };

  const listing = await call("owner-token", `/v1/projects/${PROJECT}/files`);
  assert.equal(listing.status, 200);
  assert.equal(listing.body.entries[0].name, "hello.txt");
  assert.equal((await call("owner-token", `/v1/projects/${PROJECT}/files/content?path=hello.txt`)).body.content, "hello");
  const artifact = await call("owner-token", `/v1/projects/${PROJECT}/artifacts/content?path=summary.md&workspace=${WORKSPACE}`);
  assert.equal(artifact.status, 200);
  assert.equal(artifact.body.content, "project artifact");
  const artifactEscape = await call("owner-token", `/v1/projects/${PROJECT}/artifacts/content?path=${encodeURIComponent("../outside")}`);
  assert.equal(artifactEscape.status, 400);
  const link = await call("owner-token", `/v1/projects/${PROJECT}/files/download-link`, "POST", { path: "hello.txt" });
  assert.equal(link.status, 200);
  assert.match(link.body.url, new RegExp(`^/v1/projects/${PROJECT}/files/download\\?t=`));
  const download = await fetch(`http://127.0.0.1:${port}${link.body.url}`);
  assert.equal(await download.text(), "hello");
  assert.deepEqual((await call("owner-token", `/v1/projects/${PROJECT}/conversations`)).body, { sessions: [] });
  const escape = await call("owner-token", `/v1/projects/${PROJECT}/files?path=${encodeURIComponent("../outside")}`);
  assert.equal(escape.status, 400);
  assert.equal((await call("other-token", `/v1/projects/${PROJECT}/files`)).status, 404);
});
