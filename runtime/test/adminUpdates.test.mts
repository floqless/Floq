import assert from "node:assert/strict";
import test from "node:test";
import { assertRoleChangeAllowed, getRole, requireAdmin, requireRoleValue, setUserRole } from "../dist/admin.js";
import { compareVersions, isNewer, isSemver, isUpdateTarget, parseCommand, parseVersion, UpdateService } from "../dist/updates.js";
import { collectDockerUpdateResults } from "../dist/selfUpdate.js";

/** Minimal in-memory stand-in for the role queries. */
function fakeDb(roles: Record<string, string>, users: string[]) {
  const query = async (sql: string, values: unknown[] = []) => {
    if (sql.includes("WHERE role = 'admin' LIMIT 1")) return { rowCount: Object.values(roles).includes("admin") ? 1 : 0, rows: [] };
    if (sql.includes("SELECT role FROM collaboration.user_roles WHERE user_id")) {
      const role = roles[values[0] as string];
      return { rowCount: role ? 1 : 0, rows: role ? [{ role }] : [] };
    }
    if (sql.includes('FROM public."user" WHERE id')) return { rowCount: users.includes(values[0] as string) ? 1 : 0, rows: [] };
    if (sql.includes("count(*)")) return { rowCount: 1, rows: [{ n: Object.values(roles).filter((r) => r === "admin").length }] };
    if (sql.startsWith("INSERT INTO collaboration.user_roles (user_id, role, updated_by)")) { roles[values[0] as string] = values[1] as string; return { rowCount: 1, rows: [] }; }
    return { rowCount: 0, rows: [] };
  };
  const client = { query, release: () => undefined };
  return { query, connect: async () => client } as never;
}

test("only administrators pass the admin gate", async () => {
  const db = fakeDb({ a: "admin", m: "member" }, ["a", "m", "x"]);
  await requireAdmin(db, null, "a");
  await assert.rejects(requireAdmin(db, null, "m"), { status: 403 });
  await assert.rejects(requireAdmin(db, null, "x"), { status: 403 });
});

test("the Native engine never installs Claude Code or Codex by itself", async () => {
  const ran: string[] = [];
  const service = new UpdateService({ version: "1.0.0", providers: { claude: "claude", codex: "codex" }, repo: "a/b", runtimeDir: ".", runtimeCommand: null, dockerSelfUpdate: false, bundledClis: true,
    run: async (file: string) => { ran.push(file); return { stdout: "2.0.0", stderr: "", ok: true }; } } as never, () => 0);
  const status = await service.check(true);
  const claude = status.items.find((item) => item.target === "claude")!;
  assert.deepEqual([claude.current, claude.updateAvailable, claude.error, "cliAutoUpdate" in status], ["2.0.0", false, undefined, false]);
  await assert.rejects(service.apply("admin", { target: "claude" }), { code: "update_unsupported" });
  assert.ok(!ran.includes("npm"));
});

test("role values are validated against the allowlist", () => {
  assert.equal(requireRoleValue("admin"), "admin");
  assert.throws(() => requireRoleValue("owner"), { code: "invalid_role" });
  assert.throws(() => requireRoleValue(undefined), { code: "invalid_role" });
});

test("the last administrator cannot be demoted", async () => {
  assert.throws(() => assertRoleChangeAllowed("admin", "member", 1), { code: "last_admin" });
  assertRoleChangeAllowed("admin", "member", 2);
  assertRoleChangeAllowed("member", "admin", 1);
  const roles = { a: "admin", b: "admin" } as Record<string, string>;
  const db = fakeDb(roles, ["a", "b", "c"]);
  await setUserRole(db, "a", "b", "member");
  await assert.rejects(setUserRole(db, "b", "a", "member"), { code: "last_admin" });
  assert.equal(roles.a, "admin");
  await setUserRole(db, "a", "c", "admin");
  assert.equal(roles.c, "admin");
  await assert.rejects(setUserRole(db, "a", "ghost", "admin"), { status: 404 });
});

test("version parsing and comparison", () => {
  assert.equal(parseVersion("2.1.5 (Claude Code)"), "2.1.5");
  assert.equal(parseVersion("codex-cli 0.46.0-alpha.1"), "0.46.0-alpha.1");
  assert.equal(parseVersion("nothing"), null);
  assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
  assert.equal(compareVersions("v1.2.3", "1.2.3"), 0);
  assert.ok(compareVersions("1.2.3-beta", "1.2.3") < 0);
  assert.ok(Number.isNaN(compareVersions("x", "1.0.0")));
  assert.equal(isNewer("0.2.0", "0.3.0"), true);
  assert.equal(isNewer("0.3.0", "0.2.0"), false);
  assert.equal(isNewer(null, "1.0.0"), false);
  assert.equal(isSemver("1.2.3-beta.1"), true);
  assert.equal(isSemver("1.2.3; touch /tmp/pwned"), false);
});

test("remembered CLI versions reapply only when the installed version is older", async () => {
  const calls: string[][]=[];
  const pool={query:async(sql:string)=>sql.includes("runtime_update_results")?{rows:[{target:"claude",result:{at:new Date().toISOString(),ok:true,from:"1.0.0",to:"2.0.0",message:"",automatic:false}}]}:sql.includes("runtime_cli_versions")?{rows:[]}:{rows:[]}} as never;
  const newer=new UpdateService({...cfg,pool,run:async(_f,args)=>{calls.push(args);return {stdout:"2.1.0",stderr:"",ok:true};}} as never,()=>0);
  newer.startBackground(); await new Promise(r=>setTimeout(r,30)); assert.equal(calls.filter(x=>x[0]==="install").length,0);
  const older=new UpdateService({...cfg,pool,run:async(_f,args)=>{calls.push(args);return {stdout:args[0]==="--version"?"1.0.0":"",stderr:"",ok:true};}} as never,()=>0);
  older.startBackground(); await new Promise(r=>setTimeout(r,30)); assert.ok(calls.some(x=>x.at(-1)?.includes("@2.0.0")),JSON.stringify(calls));
});

test("auto updates respect enabled setting, report last result, and serialize installs", async () => {
  const installs:string[]=[];
  const service=new UpdateService({...cfg,fetchImpl:async()=>Response.json({version:"2.0.0"}),run:async(file,args)=>{
    if(file==="claude"||file==="codex")return {stdout:"1.0.0",stderr:"",ok:true};
    installs.push(args.at(-1)!); await new Promise(r=>setTimeout(r,5)); return {stdout:"",stderr:"",ok:true};
  }} as never,()=>0);
  await service.setSettings({cliAutoUpdate:{enabled:false}});
  await (service as any).autoUpdate(); assert.equal(installs.length,0);
  await service.setSettings({cliAutoUpdate:{enabled:true}});
  await (service as any).autoUpdate();
  assert.equal(installs.length,2); assert.deepEqual(installs,["@anthropic-ai/claude-code@2.0.0","@openai/codex@2.0.0"]);
  const status=await service.check(); assert.equal(status.items.find(x=>x.target==="claude")!.last!.to,"2.0.0");
});

test("runtime helper results are collected from fake Docker and helper is removed", async()=>{
  const calls:string[]=[];
  const result=await collectDockerUpdateResults({request:async(method,path)=>{calls.push(`${method} ${path}`);
    if(path.startsWith("/containers/json"))return {status:200,body:JSON.stringify([{Id:"abc",State:"exited"}])};
    if(path.endsWith("/json"))return {status:200,body:JSON.stringify({State:{ExitCode:1},Config:{Cmd:["old","ghcr.io/a/b:1.2.3"]}})};
    if(path.includes("/logs"))return {status:200,body:"pull failed\nno space left"};
    return {status:204,body:""};
  }});
  assert.equal(result.last!.ok,false); assert.match(result.last!.message,/no space left/); assert.ok(calls.some(c=>c.startsWith("DELETE")));
});

test("update target allowlist and operator command parsing", () => {
  for (const t of ["runtime", "claude", "codex"]) assert.ok(isUpdateTarget(t));
  for (const t of ["bash", "claude; rm -rf /", "", undefined, 1]) assert.ok(!isUpdateTarget(t));
  assert.deepEqual(parseCommand('["/bin/up","--x"]'), ["/bin/up", "--x"]);
  assert.equal(parseCommand("rm -rf /"), null);
  assert.equal(parseCommand("[1]"), null);
});

const cfg = { version: "0.2.0", providers: { claude: "claude", codex: "codex" }, repo: "o/r", runtimeDir: "/nonexistent/app", runtimeCommand: null };

test("apply rejects bad targets, requires force with live sessions, and uses fixed argv", async () => {
  const svc = new UpdateService(cfg, () => 2, () => undefined);
  await assert.rejects(svc.apply("u", { target: "evil" }), { code: "invalid_target" });
  await assert.rejects(svc.apply("u", { target: "runtime" }), { code: "sessions_active" });
  assert.deepEqual(svc.plan("claude"), [{ file: "npm", args: ["install", "-g", "@anthropic-ai/claude-code@latest"] }]);
  assert.deepEqual(svc.plan("codex")[0].args, ["install", "-g", "@openai/codex@latest"]);
  assert.throws(() => svc.plan("runtime"), { code: "update_unsupported" });
});

test("a configured bootstrap email never lets the earliest other user become admin (RA-04)", async () => {
  const inserted: unknown[][] = [];
  const queries: string[] = [];
  const db = {
    async query(sql: string, values: unknown[] = []) {
      queries.push(sql);
      if (sql.includes("WHERE role = 'admin' LIMIT 1")) return { rowCount: 0, rows: [] };
      if (sql.includes('FROM public."user" WHERE lower(email)')) return { rowCount: 0, rows: [] }; // bootstrap account not registered yet
      if (sql.includes('FROM public."user"')) return { rowCount: 1, rows: [{ id: "attacker" }] };
      if (sql.startsWith("INSERT INTO collaboration.user_roles")) { inserted.push(values); return { rowCount: 1, rows: [] }; }
      return { rowCount: 0, rows: [] };
    },
  } as never;
  assert.equal(await getRole(db, "owner@example.com", "attacker"), "member");
  assert.equal(inserted.length, 0);
  await getRole(db, null, "attacker"); // no bootstrap email configured: legacy earliest-user behaviour
  assert.equal(inserted.length, 1);
});

test("runtime in Docker without the socket: Update runtime explains the one-time redeploy", async () => {
  const service = new UpdateService({ version: "0.2.0", providers: { claude: "claude", codex: "codex" }, repo: "o/r", runtimeDir: "/nonexistent-floq", runtimeCommand: null, dockerSelfUpdate: false }, () => 0, () => undefined);
  assert.throws(() => service.plan("runtime"), /Docker socket/);
});
