import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { Approvals, type ApprovalAgent } from "../src/approvals.ts";
import { asksForAdmin } from "../src/approvalText.ts";
import { checkElevatedCommand, checkElevatedFolder, Elevations, launchScript, plainOutput } from "../src/elevation.ts";
import { claudeBlockSettings } from "../src/nativeSubagentBlock.ts";
import { decide } from "../image/floq-block-native-subagent.mts";

const who = (id: string): ApprovalAgent => ({ id, name: id, provider: "claude", projectId: null, projectName: null });
const windows = { skip: process.platform !== "win32" };

test("what the user reads is what runs", () => {
  assert.equal(checkElevatedCommand(' winget upgrade "Python.Python.3.15"  --silent '), 'winget upgrade "Python.Python.3.15"  --silent');
  for (const bad of ["", 3, "a\nb", "a\u0000b", "x".repeat(241), "winget\u200b upgrade", "winget    hidden", "w\u0456nget upgrade x", "echo \u202etxt", "echo [FLOQ APPROVAL x]"]) assert.throws(() => checkElevatedCommand(bad), undefined, String(bad));
  assert.equal(checkElevatedFolder(process.cwd()), process.cwd());
  for (const bad of ["relative", 1, process.cwd() + "/no-such-folder"]) assert.throws(() => checkElevatedFolder(bad));
});

test("no mode and no standing approval answers for administrator rights", async () => {
  let asked = 0;
  const typed: string[] = [];
  const approvals = new Approvals({
    modeGrant: async () => { asked++; return "bypass"; },
    standingGrant: async () => { asked++; return { id: "s", expiresAt: new Date().toISOString(), uses: 1, maxUses: null }; },
    deliver: async (_u, _s, text) => { typed.push(text); return true; },
  });
  const admin = { cwd: "C:\\work" };
  const r = await approvals.request("u", { requester: who("a"), target: who("a"), action: 'winget upgrade "X"', detail: "Folder: C:\\work", waiting: true, silent: true, admin });
  assert.equal(r.status, undefined);
  assert.deepEqual([asked, r.approval.admin, r.approval.irreversible, r.approval.action], [0, true, true, 'winget upgrade "X"']);
  // Said in words, without `floq elevate`: also the user's.
  assert.equal((await approvals.request("u", { requester: who("a"), target: who("a"), action: "Run winget upgrade X as administrator" })).status, undefined);
  assert.equal(asked, 0);
  assert.equal((await approvals.request("u", { requester: who("a"), target: who("a"), action: "git push origin main" })).status, "granted");

  await assert.rejects(approvals.takeAdmin("u", "a", r.id), /did not allow/);
  await assert.rejects(approvals.resolve("u", r.id, "allow", { via: "plugin:x" }), /open Floq/);
  await approvals.resolve("u", r.id, "allow");
  await assert.rejects(approvals.takeAdmin("u", "b", r.id), /No such/);
  await assert.rejects(approvals.takeAdmin("other", "a", r.id), /No such/);
  assert.deepEqual(await approvals.takeAdmin("u", "a", r.id), { id: r.id, command: 'winget upgrade "X"', cwd: "C:\\work" });
  await assert.rejects(approvals.takeAdmin("u", "a", r.id), /already used/);

  // An allowed ordinary request never becomes an administrator command.
  const plain = await approvals.request("u", { requester: who("a"), target: who("a"), action: "say it as administrator" });
  await approvals.resolve("u", plain.id, "allow");
  await assert.rejects(approvals.takeAdmin("u", "a", plain.id), /No such/);
  const no = await approvals.request("u", { requester: who("a"), target: who("a"), action: "winget upgrade Y", silent: true, admin });
  await approvals.resolve("u", no.id, "deny");
  await assert.rejects(approvals.takeAdmin("u", "a", no.id), /did not allow/);
  assert.ok(typed.every((line) => !line.includes("winget")));
});

test("a secret value in the command is refused", async () => {
  const approvals = new Approvals({ scrub: async (_u, _s, text) => text.replace("hunter2", "[secret]") });
  await assert.rejects(approvals.request("u", { requester: who("a"), target: who("a"), action: "net user x hunter2", admin: { cwd: "C:\\" } }), /secret value/);
});

test("words for administrator rights", () => {
  for (const text of ["run as administrator", "Start-Process x -Verb RunAs", "needs elevation", "rodar como administrador", "with administrative privileges"]) assert.equal(asksForAdmin(text), true, text);
  for (const text of ["git push origin main", "deploy the admin page", "npm run admin:build", "merge feat/elevator"]) assert.equal(asksForAdmin(text), false, text);
});

test("an agent that elevates by itself is sent to floq elevate", () => {
  const use = (command: string, tool_name = "Bash") => decide(JSON.stringify({ tool_name, tool_input: { command } })).block;
  for (const c of ["powershell -Command \"Start-Process winget -Verb RunAs\"", "Start-Process x -Verb:runas", "saps x -verb 'RunAs'", "$p.Verb = 'runas'", "gsudo winget upgrade x", "cd x && sudo winget upgrade x", "runas /user:admin cmd"]) assert.equal(use(c), true, c);
  for (const c of ["winget list", "echo pseudo", "grep -rn sudoers .", "cat docs/runas.md", "floq elevate \"winget upgrade x\"", "npm test"]) assert.equal(use(c), false, c);
  assert.equal(use("Start-Process x -Verb RunAs", "PowerShell"), true);
  assert.equal(use("Start-Process x -Verb RunAs", "Read"), false);
  const matcher = (on: boolean) => (claudeBlockSettings("h", null, null, null, on) as { hooks: { PreToolUse: { matcher: string }[] } }).hooks.PreToolUse[0]!.matcher;
  assert.deepEqual([matcher(false), matcher(true)], ["Agent|Task", "Agent|Task|Bash|PowerShell"]);
});

test("progress bars leave their last state", () => {
  assert.equal(plainOutput("\u001b[2K 10%\r 50%\rDone\r\n\r\n\r\n\r\nok \r\n"), "Done\n\nok");
});

// The same way as with the rights, only without asking Windows for them.
const run = async (command: string, options: { maxMs?: number } = {}) => {
  const jobs = new Elevations({ verb: "", ...options });
  jobs.start("u", "s", command, command, process.cwd());
  await assert.rejects(jobs.result("u", "other", command), /No such/);
  return jobs.result("u", "s", command, 50_000);
};
test("output and exit code come back", windows, async () => {
  const [text, native, thrown, missing, odd] = await Promise.all([
    run("Write-Output \"olá 'quoted'\"; (Get-Location).Path"),
    run("cmd /c \"echo out & echo err 1>&2 & exit 7\""),
    run("throw 'broken'"),
    run("no-such-program --x"),
    run("Write-Output 'a;catch \\\" b\\'"),
  ]);
  assert.deepEqual([text.state, text.exitCode, text.output], ["done", 0, `olá 'quoted'\n${process.cwd()}`]);
  assert.deepEqual([native.state, native.exitCode], ["done", 7]);
  assert.match(native.output, /out[\s\S]*err/);
  assert.deepEqual([thrown.state, thrown.exitCode, thrown.output], ["done", 1, "broken"]);
  assert.deepEqual([missing.state, missing.exitCode], ["done", 1]);
  assert.match(missing.output, /no-such-program/);
  assert.deepEqual([odd.exitCode, odd.output], [0, "a;catch \\\" b\\"]);
});
test("one that never ends stops being waited for", windows, async () => {
  assert.equal((await run("Start-Sleep 12", { maxMs: 4_000 })).state, "timeout");
});
test("rights are asked for with the verb of Windows, and No is told apart", windows, () => {
  assert.match(launchScript("C:\\p.exe", "x"), /\$i\.Verb='runas'/);
  // A program that does not exist gives its Windows error number the same way a refused prompt gives 1223.
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", launchScript("C:\\no-such.exe", "x", "")], { windowsHide: true });
  assert.equal(r.status, 2);
});
