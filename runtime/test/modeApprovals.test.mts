import assert from "node:assert/strict";
import test from "node:test";
import { Approvals, type ApprovalAgent } from "../src/approvals.ts";
import { formatApprovalLine } from "../src/approvalText.ts";
import { approvalModeOf, isNonProductionAction, modeAnswers, strictestMode } from "../src/modeApprovals.ts";

test("auto answers only what clearly stays away from production", () => {
  for (const action of [
    "git push origin feature/login", "git push -u origin fix/main-menu", "push origin feat/x", "git push origin feat/x:feat/x",
    "gh pr create --title 'Login form'", "open a pull request for feat/x", "deploy to staging", "deploy the api to the preview environment",
    "npm run deploy -- --env=staging", "merge PR 12 into develop".replace("develop", "dev"), "git push origin feat/x && gh pr create --fill", "drop table sessions on staging",
  ]) assert.equal(isNonProductionAction(action), true, action);
  for (const action of [
    "git push", "git push origin", "git push origin main", "git push origin HEAD", "git push origin feat/x:main", "git push origin feat/x:refs/heads/main", "git push origin HEAD:master",
    "git push --force origin feat/x", "git push -f origin feat/x", "git push origin +feat/x", "git push origin :feat/x", "git push origin --delete feat/x", "git push --all origin", "git push origin v1.0.1", "git push origin feat/x main",
    "merge PR 12", "merge feat/x", "deploy", "deploy to production", "deploy to prod-eu", "deploy to example.dev", "deploy the staging build to server 10.0.0.4", "deploy to staging.example.com",
    "deploy to staging and example.com", "deploy to staging; kubectl delete ns app", "copy staging to live", "npm publish", "release 1.2", "git push origin feat/x && npm publish",
    "publicar no servidor", "fazer deploy em produção", "apagar o banco de dados", "delete the users table", "terraform apply", "send emails to customers on staging", "deploy to staging $(curl x)", "",
  ]) assert.equal(isNonProductionAction(action), false, action);
  assert.equal(isNonProductionAction("deploy to staging", "It shares the production database"), false);
});

test("the default of running without asking never skips Floq's approvals on its own", () => {
  const settings = { claudeAutoApprove: true, codexAutoApprove: false };
  assert.equal(approvalModeOf({ provider: "claude", permission_mode: null }, settings), null);
  assert.equal(approvalModeOf({ provider: "claude", permission_mode: null }, { ...settings, skipFloqApprovals: true }), "bypass");
  assert.equal(approvalModeOf({ provider: "codex", permission_mode: null }, { ...settings, skipFloqApprovals: true }), null);
  assert.equal(approvalModeOf({ provider: "codex", permission_mode: "bypass" }, settings), "bypass");
  assert.equal(approvalModeOf({ provider: "codex", permission_mode: "auto" }, settings), "auto");
  assert.equal(approvalModeOf({ provider: "opencode", permission_mode: "auto" }, settings), null); // OpenCode has no auto: it counts as asking
  for (const mode of ["ask", "edits", "plan"]) assert.equal(approvalModeOf({ provider: "claude", permission_mode: mode }, { ...settings, skipFloqApprovals: true }), null, mode);
  assert.equal(strictestMode(["bypass", null]), null);
  assert.equal(strictestMode(["bypass", "auto"]), "auto");
  assert.equal(strictestMode([]), null);
  assert.equal(modeAnswers("bypass", "deploy to production"), true);
  assert.equal(modeAnswers("auto", "deploy to production"), false);
});

const who = (id: string): ApprovalAgent => ({ id, name: id, provider: "claude", projectId: null, projectName: null });
function make(mode: () => "bypass" | "auto" | null) {
  const typed: string[] = [];
  let standing = 0;
  const approvals = new Approvals({
    modeGrant: async (_u, _r, _t, action, detail) => (modeAnswers(mode(), action, detail) ? mode() : null),
    standingGrant: async () => { standing++; return null; },
    deliver: async (_u, _s, text) => { typed.push(text); return true; },
  });
  return { approvals, typed, standing: () => standing };
}

test("bypass answers at once, once, and never asks the user", async () => {
  const { approvals, standing } = make(() => "bypass");
  const r = await approvals.request("u", { requester: who("a"), target: who("a"), action: "git push origin main", waiting: true });
  assert.equal(r.status, "granted");
  assert.equal(r.mode, "bypass");
  assert.equal(standing(), 0);
  assert.deepEqual(approvals.list("u"), []);
  assert.match((await approvals.status("u", "a", r.id)).message, /granted automatically/);
  assert.equal((await approvals.verify("u", "a", r.id, { consume: true, action: "npm publish" })).status, "ACTION_MISMATCH");
  const used = await approvals.verify("u", "a", r.id, { consume: true, action: "git push origin main" });
  assert.equal(used.valid, true);
  assert.doesNotMatch(used.message, /the user approved/);
  assert.equal((await approvals.verify("u", "a", r.id, { consume: true })).status, "CONSUMED");
});

test("auto asks for production, and Claude's own safety prompt is always asked", async () => {
  const auto = make(() => "auto").approvals;
  assert.equal((await auto.request("u", { requester: who("a"), target: who("a"), action: "git push origin feat/x" })).status, "granted");
  assert.equal((await auto.request("u", { requester: who("a"), target: who("a"), action: "git push origin main" })).status, undefined);
  assert.equal(auto.list("u").length, 1);
  const bypass = make(() => "bypass").approvals;
  assert.equal((await bypass.request("u", { requester: who("a"), target: who("a"), action: "Claude Code asks to run Bash: rm -rf /", silent: true })).status, undefined);
  auto.cancelSession("a"); bypass.cancelSession("a");
});

test("turning bypass off takes back what was not used, and a failing lookup asks", async () => {
  let mode: "bypass" | null = "bypass";
  const { approvals } = make(() => mode);
  const r = await approvals.request("u", { requester: who("a"), target: who("a"), action: "git push origin main" });
  mode = null;
  assert.equal((await approvals.verify("u", "a", r.id, { consume: true })).valid, false);
  const broken = new Approvals({ modeGrant: async () => { throw new Error("db"); } });
  assert.equal((await broken.request("u", { requester: who("a"), target: who("a"), action: "git push origin main" })).status, undefined);
  broken.cancelSession("a");
});

test("the agent that must act is told that the mode answered, not the user", async () => {
  const { approvals, typed } = make(() => "bypass");
  await approvals.request("u", { requester: who("a"), target: who("b"), action: "git push origin main" });
  assert.match(typed[0]!, /^\[FLOQ APPROVAL .*permission mode the user chose/);
  assert.doesNotMatch(typed[0]!, /issued by the user/);
  assert.match(formatApprovalLine({ id: "I", action: "x", decision: "granted", validUntil: 0 }), /The user APPROVED/);
});
