import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, spawn } from "node:child_process";
import test from "node:test";
import {
  ORCHESTRATOR_SPAWN_MAX_HOP,
  ORCHESTRATOR_SPAWN_MAX_LIVE,
  Orchestrator,
  OrchestratorSpawnGuard,
  assertCanSpawnOrchestrator,
  buildSpawnedOrchestratorBrief,
  orchestratorHopOf,
} from "../dist/orchestrator.js";
import { AGENT_ROLES, ORCHESTRATOR_ROLE_ID } from "../dist/roles.js";
import { buildSubagentInstruction } from "../dist/subagents.js";
import { scrubTask } from "../dist/taskScrub.js";
import { outcomeTaskHash } from "../dist/modelOutcomes.js";
import { formatOrchestratorLine, formatOrchestratorSpawn, parseArgs } from "../dist/image/floq-args.mjs";

const U = "user-1";
const OA = "aaaaaaaa-0000-4000-8000-000000000001";
const OB = "bbbbbbbb-0000-4000-8000-000000000002";
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const P3_OTHER_ORG = "33333333-3333-4333-8333-333333333333";
const P4_OTHER_USER = "44444444-4444-4444-8444-444444444444";

const S_ORCH = "00000000-0000-4000-8000-000000000001";
const S_LEAD = "00000000-0000-4000-8000-000000000002";
const S_IMPL = "00000000-0000-4000-8000-000000000003";
const S_OTHER_USER = "00000000-0000-4000-8000-000000000099";

type SessionRow = {
  id: string;
  user_id: string;
  title: string;
  provider: "claude" | "codex";
  model: string | null;
  state: string;
  lead: boolean;
  role: string | null;
  cwd: string;
  git_url: string | null;
  project_cwd: string | null;
  project_id: string | null;
  workspace_id: string | null;
  project_name: string | null;
  parent_session_id: string | null;
  invoked_by_session_id: string | null;
  org_id: string | null;
  archived_at?: Date | null;
};

type ProjectRow = {
  id: string;
  user_id: string;
  name: string;
  display_name: string | null;
  cwd: string;
  organization_id: string | null;
};

const makeSession = (
  id: string,
  title: string,
  opts: Partial<SessionRow> = {},
): SessionRow => ({
  id,
  user_id: U,
  title,
  provider: "claude",
  model: null,
  state: "running",
  lead: false,
  role: null,
  cwd: "workspace/alpha",
  git_url: null,
  project_cwd: "workspace/alpha",
  project_id: P1,
  workspace_id: null,
  project_name: "Alpha",
  parent_session_id: null,
  invoked_by_session_id: null,
  org_id: OA,
  archived_at: null,
  ...opts,
});

function harness(opts: {
  sessions?: SessionRow[];
  projects?: ProjectRow[];
  allowCross?: boolean;
  guard?: OrchestratorSpawnGuard;
  createDelayMs?: number;
} = {}) {
  const sessions: SessionRow[] = opts.sessions ? [...opts.sessions] : [
    makeSession(S_ORCH, "Main Orch", { role: ORCHESTRATOR_ROLE_ID, lead: true }),
    makeSession(S_LEAD, "Lead Agent", { role: null, lead: true }),
    makeSession(S_IMPL, "Impl Agent", { role: "implementer", lead: false }),
    makeSession(S_OTHER_USER, "Stranger", { user_id: "user-2", project_id: P4_OTHER_USER, project_name: "Secret", org_id: OA }),
  ];
  const projects: ProjectRow[] = opts.projects ? [...opts.projects] : [
    { id: P1, user_id: U, name: "Alpha", display_name: null, cwd: "workspace/alpha", organization_id: OA },
    { id: P2, user_id: U, name: "Beta", display_name: "Beta Console", cwd: "workspace/beta", organization_id: OA },
    { id: P3_OTHER_ORG, user_id: U, name: "Gamma", display_name: null, cwd: "workspace/gamma", organization_id: OB },
    { id: P4_OTHER_USER, user_id: "user-2", name: "Secret", display_name: null, cwd: "workspace/secret", organization_id: OA },
  ];
  const createdCalls: Array<{ input: Record<string, unknown>; options: Record<string, unknown> }> = [];
  const linksRecorded: unknown[][] = [];
  const removed: string[] = [];

  const pool = {
    query: async (sql: string, params: unknown[] = []) => {
      if (sql.includes("FROM floq_projects")) {
        return { rows: projects.filter((p) => p.user_id === params[0]) };
      }
      if (sql.includes("collaboration.organizations")) {
        return { rows: [{ personal_org_id: OA }] };
      }
      if (sql.includes("archived_at IS NULL")) {
        return { rows: sessions.filter((s) => s.user_id === params[0] && !s.archived_at) };
      }
      return { rows: sessions.filter((s) => s.user_id === params[0]) };
    },
  };

  let seq = 1;
  const manager = {
    create: async (userId: string, _profile: unknown, input: Record<string, unknown>, options: Record<string, unknown>) => {
      if (opts.createDelayMs) await new Promise((r) => setTimeout(r, opts.createDelayMs));
      createdCalls.push({ input, options });
      const id = `99999999-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
      const proj = projects.find((p) => p.id === input.projectId);
      sessions.push(
        makeSession(id, String(input.title), {
          user_id: userId,
          provider: input.provider as "claude" | "codex",
          model: typeof input.model === "string" ? input.model : "opus",
          state: "running",
          lead: input.lead === true,
          role: typeof input.role === "string" ? input.role : null,
          project_id: proj?.id ?? null,
          project_name: proj?.name ?? null,
          cwd: proj?.cwd ?? String(input.cwd ?? "workspace/x"),
          project_cwd: proj?.cwd ?? null,
          org_id: proj?.organization_id ?? OA,
          parent_session_id: (options.parentSessionId as string | null) ?? null,
          invoked_by_session_id: (options.invokedBySessionId as string | null) ?? null,
        }),
      );
      return {
        id,
        provider: input.provider,
        model: typeof input.model === "string" ? input.model : "opus",
        state: "running",
        modelDecision: input.model ? undefined : { advisor: "jev-router", source: "jev", tier: "top", effort: "high", confidence: 0.9, defaultTier: "top", finalTier: "top", model: "opus", reason: "advice", latencyMs: 12, costUsd: null, taskHash: null, taskChars: 10 },
      };
    },
    remove: async (id: string) => {
      removed.push(id);
      const s = sessions.find((x) => x.id === id);
      if (s) {
        s.archived_at = new Date();
        s.state = "sleeping";
      }
    },
    findLive: () => undefined,
    actualModelOf: () => undefined,
  };

  const settings = {
    get: async () => ({ allowCrossProjectAgents: opts.allowCross !== false }),
    profile: async () => ({}),
  };
  const links = {
    record: async (...args: unknown[]) => { linksRecorded.push(args); },
    upsert: async () => ({ id: "link-1" }),
  };

  const orchestrator = new Orchestrator(
    pool as never,
    manager as never,
    settings as never,
    links as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    opts.guard ?? new OrchestratorSpawnGuard(),
  );
  return { orchestrator, sessions, projects, createdCalls, linksRecorded, removed };
}

const code = (expected: string) => (error: { code?: string; status?: number }) => error.code === expected;

test("permission: non-orchestrator/non-lead rejected with clear message; orchestrator or lead allowed", async () => {
  const h = harness();
  await assert.rejects(
    h.orchestrator.spawnOrchestrator(U, S_IMPL, { name: "SubOrch", task: "do work" }),
    (e: { code?: string; status?: number; message?: string }) =>
      e.status === 403 && e.code === "not_orchestrator" && /Ask Main Orch/.test(e.message ?? "") && new RegExp(S_ORCH).test(e.message ?? ""),
  );
  assert.equal(h.createdCalls.length, 0);

  // Pure helper with no orchestrator in project suggests asking user to mark one
  assert.throws(
    () => assertCanSpawnOrchestrator({ id: "a", title: "A", role: "implementer", lead: false, cwd: "w" }, [], () => true),
    (e: { code?: string; message?: string }) => e.code === "not_orchestrator" && /Set as orchestrator/.test(e.message ?? ""),
  );

  // Orchestrator with lead: false is allowed; lead with role: null is allowed
  const nonLeadOrch = "00000000-0000-4000-8000-000000000008";
  h.sessions.push(makeSession(nonLeadOrch, "NonLeadOrch", { role: ORCHESTRATOR_ROLE_ID, lead: false }));
  const r1 = await h.orchestrator.spawnOrchestrator(U, nonLeadOrch, { name: "O1", task: "task 1" });
  assert.equal(r1.role, "orchestrator");
  assert.equal(r1.lead, true);
  assert.equal(r1.parentId, null);

  const r2 = await h.orchestrator.spawnOrchestrator(U, S_LEAD, { name: "O2", task: "task 2" });
  assert.equal(r2.invokedBy, S_LEAD);
});

test("hop limit 2: hop 0 -> hop 1 -> hop 2 allowed; hop 2 cannot spawn further (even if ancestor archived)", async () => {
  assert.equal(ORCHESTRATOR_SPAWN_MAX_HOP, 2);
  const h = harness();
  const o1 = await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "Hop1", task: "first hop" });
  assert.equal(o1.hop, 1);

  const o2 = await h.orchestrator.spawnOrchestrator(U, o1.id, { name: "Hop2", task: "second hop" });
  assert.equal(o2.hop, 2);

  await assert.rejects(
    h.orchestrator.spawnOrchestrator(U, o2.id, { name: "Hop3", task: "third hop" }),
    code("orchestrator_hop_limit"),
  );

  // Archiving S_ORCH does not reset o2's hop count
  h.sessions.find((s) => s.id === S_ORCH)!.archived_at = new Date();
  await assert.rejects(
    h.orchestrator.spawnOrchestrator(U, o2.id, { name: "Hop3Again", task: "third hop again" }),
    code("orchestrator_hop_limit"),
  );

  // Cycle-safe pure helper
  assert.ok(orchestratorHopOf([{ id: "a", invoked_by_session_id: "b" }, { id: "b", invoked_by_session_id: "a" }], "a") <= 16);
});

test("max 3 live spawned orchestrators per invoking orchestrator; sleeping/dismissed frees a slot; concurrent calls cannot race", async () => {
  assert.equal(ORCHESTRATOR_SPAWN_MAX_LIVE, 3);
  const h = harness();
  const s1 = await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "W1", task: "t1" });
  await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "W2", task: "t2" });
  await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "W3", task: "t3" });

  await assert.rejects(
    h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "W4", task: "t4" }),
    code("orchestrator_spawn_limit"),
  );

  // Sleeping frees a slot
  h.sessions.find((s) => s.id === s1.id)!.state = "sleeping";
  const s4 = await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "W4", task: "t4" });
  assert.equal(s4.name, "W4");

  // Concurrency test: 5 simultaneous spawns -> at most 3 succeed
  const hc = harness({ createDelayMs: 10 });
  const settled = await Promise.allSettled(
    Array.from({ length: 5 }, (_, i) => hc.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "C" + i, task: "task " + i })),
  );
  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 3);
  assert.equal(settled.filter((r) => r.status === "rejected").length, 2);
});

test("cross-project setting off rejects spawning into another project, allows same project; unknown/other-org projects rejected", async () => {
  const off = harness({ allowCross: false });
  await assert.rejects(
    off.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "Cross", task: "work", project: "Beta" }),
    code("cross_project_disabled"),
  );
  await assert.rejects(
    off.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "CrossById", task: "work", project: P2 }),
    code("cross_project_disabled"),
  );
  assert.equal(off.createdCalls.length, 0);

  // Own project (by omission or explicit --project) still succeeds when cross-project is off
  const same = await off.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "Same", task: "own work", project: "Alpha" });
  assert.equal(same.project.id, P1);
  assert.equal(same.project.same, true);

  // Cross-project allowed when setting is on (by name or UUID)
  const on = harness({ allowCross: true });
  const cross = await on.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "BetaOrch", task: "cross work", project: "Beta Console" });
  assert.equal(cross.project.id, P2);
  assert.equal(cross.project.same, false);
  assert.equal(on.createdCalls[0].input.projectId, P2);

  // Project not owned by user or nonexistent -> 404
  await assert.rejects(
    on.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "Nope", task: "x", project: "NoSuchProject" }),
    (e: { status?: number }) => e.status === 404,
  );
  await assert.rejects(
    on.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "OtherUser", task: "x", project: P4_OTHER_USER }),
    (e: { status?: number }) => e.status === 404,
  );

  // Other organization -> 403 cross_org_disabled
  await assert.rejects(
    on.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "OtherOrg", task: "x", project: "Gamma" }),
    code("cross_org_disabled"),
  );
});

test("rate limit and duplicate/repeat protection", async () => {
  let t = 1_000_000;
  const guard = new OrchestratorSpawnGuard(() => t, { perMinute: 3, dedupeMs: 60_000 });
  const h = harness({ guard });

  // Duplicate same project + task rejected
  await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "A1", task: "same task" });
  await assert.rejects(
    h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "A2", task: "same task" }),
    code("orchestrator_spawn_duplicate"),
  );

  // Same task in a different project is allowed
  await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "B1", task: "same task", project: P2 });
  await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "A3", task: "other task" });

  // Dismiss one so max-3 live is not the bottleneck, then hit rate limit (perMinute = 3)
  await h.orchestrator.dismiss(U, S_ORCH, "A3");
  await assert.rejects(
    h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "A4", task: "fourth task" }),
    code("orchestrator_spawn_rate"),
  );

  // After window expires, spawning works again
  t += 61_000;
  const ok = await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "A5", task: "fifth task" });
  assert.equal(ok.name, "A5");
});

test("wiring, first message header, top-level lead/parent NULL, and model routing", async () => {
  const h = harness();
  const r = await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "Build Lead", task: "Ship the API" });

  assert.equal(r.wired, true);
  assert.equal(r.lead, true);
  assert.equal(r.parentId, null);
  assert.equal(r.role, "orchestrator");
  assert.match(r.decision ?? "", /Auto → opus/);

  const call = h.createdCalls[0];
  assert.equal(call.input.role, "orchestrator");
  assert.equal(call.input.lead, true);
  assert.equal(call.input.model, undefined, "omitted model lets manager.create run requestedModelFor / Jev advisor");
  assert.equal(call.options.parentSessionId, null);
  assert.equal(call.options.invokedBySessionId, S_ORCH);

  const prompt = String(call.input.prompt);
  assert.match(prompt, /^\[Floq orchestrator\] You were invoked by orchestrator "Main Orch" in project "Alpha" \(session 00000000-0000-4000-8000-000000000001, hop 1\)/);
  assert.ok(prompt.includes(`floq ask ${S_ORCH} "<summary>" --no-wait`));
  assert.match(prompt, /\n\nTask:\nShip the API$/);

  // Scrubbing & task hashing strip the [Floq orchestrator] preamble
  assert.equal(scrubTask(prompt), "Task:\nShip the API");
  assert.equal(
    outcomeTaskHash(buildSpawnedOrchestratorBrief({ id: S_ORCH, title: "One" }, 1, "fix bug")),
    outcomeTaskHash(buildSpawnedOrchestratorBrief({ id: S_LEAD, title: "Two" }, 2, "fix   bug")),
  );

  // Link recorded
  assert.equal(h.linksRecorded.length, 1);
  assert.equal(h.linksRecorded[0][1], S_ORCH);
  assert.equal(h.linksRecorded[0][2], r.id);
  assert.equal(h.linksRecorded[0][3], "recruit");

  // --no-wire skips link recording; explicit model passed through
  const noWire = await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "Quiet Orch", task: "Other job", model: "sonnet", wire: false });
  assert.equal(noWire.wired, false);
  assert.equal(h.createdCalls[1].input.model, "sonnet");
  assert.equal(h.linksRecorded.length, 1);
});

test("listSpawnedOrchestrators and dismiss (including cross-project spawned orchestrators and their subagents)", async () => {
  const h = harness();
  const crossOrch = await h.orchestrator.spawnOrchestrator(U, S_ORCH, { name: "Beta Lead", task: "Work on beta", project: "Beta" });
  // Add a subagent recruited by crossOrch and an unrelated agent in Beta
  const betaSub = "88888888-0000-4000-8000-000000000001";
  const betaOther = "88888888-0000-4000-8000-000000000002";
  h.sessions.push(
    makeSession(betaSub, "Beta Sub", { project_id: P2, project_name: "Beta", cwd: "workspace/beta", project_cwd: "workspace/beta", parent_session_id: crossOrch.id }),
    makeSession(betaOther, "Beta Stranger", { project_id: P2, project_name: "Beta", cwd: "workspace/beta", project_cwd: "workspace/beta" }),
  );

  const list = await h.orchestrator.listSpawnedOrchestrators(U, S_ORCH);
  assert.equal(list.orchestrators.length, 1);
  assert.equal(list.orchestrators[0].id, crossOrch.id);
  assert.equal(list.orchestrators[0].project.name, "Beta");
  assert.equal(list.orchestrators[0].state, "running");
  assert.equal(list.hop, 0);
  assert.equal(list.liveCount, 1);

  // Unrelated agent in Beta still cannot be dismissed cross-project
  await assert.rejects(h.orchestrator.dismiss(U, S_ORCH, betaOther), code("other_project"));
  // Non-invoker in Alpha cannot dismiss crossOrch
  await assert.rejects(h.orchestrator.dismiss(U, S_LEAD, crossOrch.id), code("other_project"));

  // Invoker CAN dismiss crossOrch (and its subagents are removed deepest-first too)
  assert.deepEqual(await h.orchestrator.dismiss(U, S_ORCH, crossOrch.id), { ok: true });
  assert.deepEqual(h.removed, [betaSub, crossOrch.id]);
});

test("CLI parsing, formatting, help text, roles, subagent policy, and SKILL.md copies", () => {
  // parseArgs preserves toolkit --project optional UUID by default, and accepts NAME|UUID when projectTakesValue=true
  assert.deepEqual(parseArgs(["files", "--project", "files2"]).positional, ["files", "files2"]);
  assert.deepEqual(parseArgs(["spawn", "Orch", "--project", "Beta Console", "--task", "hi", "--no-wire"], { projectTakesValue: true }), {
    positional: ["spawn", "Orch"],
    named: { project: "Beta Console", task: "hi", "no-wire": true },
  });
  assert.deepEqual(parseArgs(["spawn", "Orch", "--project", P2, "--task", "hi"], { projectTakesValue: true }), {
    positional: ["spawn", "Orch"],
    named: { project: P2, task: "hi" },
  });

  const spawnText = formatOrchestratorSpawn({ id: "id-1", name: "Beta Lead", provider: "claude", model: "opus", hop: 1, project: { id: P2, name: "Beta", same: false }, wired: true });
  assert.match(spawnText, /spawned orchestrator Beta Lead id-1/);
  assert.match(spawnText, /project "Beta"/);
  assert.match(spawnText, /hop 1/);
  assert.match(spawnText, /wired to you/);

  const lineText = formatOrchestratorLine({ id: "id-1", name: "Beta Lead", provider: "claude", model: "opus", state: "running", hop: 1, project: { id: P2, name: "Beta", same: false } });
  assert.match(lineText, /Beta Lead\s+id-1\s+project "Beta"\s+\[claude, model opus, running, hop 1\]/);

  const orchRole = AGENT_ROLES.find((r) => r.id === ORCHESTRATOR_ROLE_ID)!;
  assert.match(orchRole.prompt, /floq orchestrator spawn/);
  assert.match(buildSubagentInstruction({ enabled: true, depth: 0 }), /floq orchestrator spawn/);
  assert.match(buildSubagentInstruction({ enabled: false, depth: 0 }), /floq orchestrator spawn/);

  const rootSkill = readFileSync(new URL("../../skills/floq-orchestrate/SKILL.md", import.meta.url), "utf8");
  const imgSkill = readFileSync(new URL("../image/skills/floq-orchestrate/SKILL.md", import.meta.url), "utf8");
  assert.match(rootSkill, /floq orchestrator spawn/);
  assert.match(imgSkill, /floq orchestrator spawn/);
  assert.match(rootSkill, /floq orchestrator list/);
  assert.match(imgSkill, /floq orchestrator list/);
});

test("floq CLI end-to-end: help, orchestrator spawn (--task, --task-file, --project, --no-wire), and orchestrator list", async () => {
  const dir = mkdtempSync(join(tmpdir(), "floq-orch-cli-"));
  const requests: Array<{ path: string; body: Record<string, unknown> }> = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const path = (req.url ?? "").replace(/^\/internal\//, "");
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      requests.push({ path, body });
      res.writeHead(200, { "Content-Type": "application/json" });
      if (path === "agents/orchestrator/spawn") {
        res.end(JSON.stringify({ id: "orch-uuid-1", name: body.name, provider: body.provider ?? "claude", model: body.model ?? "opus", hop: 1, project: { id: P2, name: String(body.project ?? "Alpha"), same: !body.project }, wired: body.wire !== false }));
        return;
      }
      if (path === "agents/orchestrator/list") {
        res.end(JSON.stringify({ orchestrators: [{ id: "orch-uuid-1", name: "Beta Lead", provider: "claude", model: "opus", state: "running", hop: 1, project: { id: P2, name: "Beta", same: false } }], hop: 0, maxHop: 2, liveCount: 1, maxLive: 3, canSpawn: true }));
        return;
      }
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const cli = new URL("../dist/image/floq.mjs", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
  const run = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], {
      env: { ...process.env, FLOQ_API_URL: `http://127.0.0.1:${addr.port}`, FLOQ_AGENT_TOKEN: "tok" },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
  try {
    const help = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /floq orchestrator spawn/);
    assert.match(help.stdout, /floq orchestrator list/);

    const brief = join(dir, "brief.md");
    writeFileSync(brief, "Coordinate backend migration");
    const sp = await run(["orchestrator", "spawn", "Beta Lead", "--task-file", brief, "--project", "Beta Console", "--no-wire"]);
    assert.equal(sp.code, 0, sp.stderr);
    assert.match(sp.stdout, /spawned orchestrator Beta Lead orch-uuid-1/);
    assert.deepEqual(requests[0], {
      path: "agents/orchestrator/spawn",
      body: { name: "Beta Lead", task: "Coordinate backend migration", project: "Beta Console", wire: false },
    });

    const ls = await run(["orchestrator", "list"]);
    assert.equal(ls.code, 0, ls.stderr);
    assert.match(ls.stdout, /Beta Lead\s+orch-uuid-1\s+project "Beta"/);
    assert.match(ls.stdout, /1\/3 live spawned orchestrators/);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
