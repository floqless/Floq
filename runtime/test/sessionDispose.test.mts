import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { spawn } from "node-pty";
import { Session } from "../dist/session.js";

function sessionFor(pty: ReturnType<typeof spawn>): Session {
  return new Session({
    id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    userId: "dispose-test-user",
    provider: "shell",
    title: "Dispose regression",
    cwd: process.cwd(),
    cols: 80,
    rows: 24,
    outputBufferBytes: 4096,
    pty,
  });
}

const ptyOptions = {
    name: "xterm-256color",
    cols: 80,
    rows: 24,
    cwd: process.cwd(),
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", TERM: "xterm-256color" },
  } as const;

test("dispose returns promptly and escalates an interactive bash that ignores SIGTERM", async () => {
  const pty = spawn("bash", ["--noprofile", "--norc", "-i"], ptyOptions);
  const session = sessionFor(pty);

  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => { markReady = resolve; });
  let output = "";
  const unsubscribe = session.subscribe((frame) => {
    if (frame.type !== "output") return;
    output += frame.data;
    if (output.includes("FLOQ_DISPOSE_READY")) markReady();
  });

  try {
    session.write("trap '' TERM; printf 'FLOQ_DISPOSE_READY\\n'\n");
    await Promise.race([
      ready,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("interactive bash did not become ready")), 2_000)),
    ]);

    const started = Date.now();
    session.dispose(50);
    assert.ok(Date.now() - started < 250, "dispose must not wait for its escalation timer");
    await Promise.race([
      session.whenExited(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("interactive bash survived SIGKILL")), 2_000)),
    ]);
    assert.equal(session.hasExited, true);
  } finally {
    unsubscribe();
    session.dispose(0);
    await Promise.race([session.whenExited(), new Promise<void>((resolve) => setTimeout(resolve, 2_000))]);
  }
});

test("dispose gives a SIGTERM handler time to finish writing conversation state", async () => {
  const dir = await mkdtemp(join(tmpdir(), "floq-session-dispose-"));
  const file = join(dir, "conversation-state");
  const script = "process.on('SIGTERM', () => setTimeout(() => { require('node:fs').writeFileSync(process.argv[1], 'complete'); process.exit(0); }, 2000)); setInterval(() => {}, 1000)";
  const pty = spawn(process.execPath, ["-e", script, file], ptyOptions);
  const session = sessionFor(pty);

  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = Date.now();
    session.dispose();
    assert.ok(Date.now() - started < 250, "dispose must not wait for the SIGTERM handler");
    await Promise.race([
      session.whenExited(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("child did not finish its write")), 4_000)),
    ]);
    assert.equal(await readFile(file, "utf8"), "complete");
  } finally {
    if (!session.hasExited) pty.kill("SIGKILL");
    await Promise.race([session.whenExited(), new Promise<void>((resolve) => setTimeout(resolve, 2_000))]);
    await rm(dir, { recursive: true, force: true });
  }
});
