import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const bridge = fileURLToPath(new URL("../image/floq-acp-bridge.mts", import.meta.url));
const fake = fileURLToPath(new URL("./fixtures/fake-acp-agent.mjs", import.meta.url));

function start(env: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", bridge, "--", process.execPath, fake], {
    cwd: process.cwd(), env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"],
  }) as ChildProcessWithoutNullStreams;
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  return { child, get output() { return output; } };
}

async function waitFor(run: ReturnType<typeof start>, pattern: RegExp): Promise<string> {
  for (let i = 0; i < 100; i++) {
    if (pattern.test(run.output)) return run.output;
    if (run.child.exitCode !== null) break;
    await delay(20);
  }
  assert.match(run.output, pattern);
  return run.output;
}

async function close(run: ReturnType<typeof start>) {
  run.child.kill("SIGTERM");
  await Promise.race([new Promise<void>((resolve) => run.child.once("exit", () => resolve())), delay(1_000)]);
}

test("streams ACP response chunks and sends a pasted multiline prompt as one request", async () => {
  const run = start();
  try {
    await waitFor(run, /ACP agent ready/);
    run.child.stdin.write("\x1b[200~first line\nsecond line\x1b[201~\r");
    await waitFor(run, /streamed reply/);
    assert.match(run.output, /received:first line\nsecond line/);
    assert.match(run.output, /FLOQ_ACP_STATUS=idle/);
  } finally { await close(run); }
});

test("displays numbered permission options and returns the selected option", async () => {
  const run = start({ FAKE_PERMISSION: "1" });
  try {
    await waitFor(run, /ACP agent ready/);
    run.child.stdin.write("do work\r");
    await waitFor(run, /2\. Allow once/);
    run.child.stdin.write("2\r");
    await waitFor(run, /permission:selected:allow-once/);
  } finally { await close(run); }
});

test("automatically chooses the allow option when configured", async () => {
  const run = start({ FAKE_PERMISSION: "1", FLOQ_ACP_AUTO_APPROVE: "1" });
  try {
    await waitFor(run, /ACP agent ready/);
    run.child.stdin.write("do work\r");
    await waitFor(run, /permission:auto-approved/);
    assert.doesNotMatch(run.output, /Permission requested/);
  } finally { await close(run); }
});

test("loads an existing ACP session on resume", async () => {
  const run = start({ FLOQ_ACP_SESSION_ID: "existing-session" });
  try {
    await waitFor(run, /ACP agent ready/);
    await waitFor(run, /loaded:existing-session/);
  } finally { await close(run); }
});

test("sends session/cancel on Ctrl-C during a turn", async () => {
  const run = start({ FAKE_HOLD: "1" });
  try {
    await waitFor(run, /ACP agent ready/);
    run.child.stdin.write("do work\r");
    await waitFor(run, /streamed reply/);
    run.child.stdin.write("\u0003");
    await waitFor(run, /FLOQ_ACP_STATUS=working[\s\S]*FLOQ_ACP_STATUS=idle/);
  } finally { await close(run); }
});
