import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "../dist/manager.js";

test("the real launch creates no process for a start that was cancelled, and a switch cannot run beside it", async (t) => {
  let spawned = 0;
  const shards = { driver: { name: "local", spawn: () => { spawned++; throw new Error("must not spawn"); }, hostPath: () => "/nonexistent", seed() {} }, awakeUserIds: () => [], has: () => false, seed() {}, awakeHandle: () => null };
  const config = { memoryAdmission: true, models: { codex: [] }, providers: { shell: "bash" }, passHostEnv: false, sessionEnvAllow: [], defaultCols: 80, defaultRows: 24, outputBufferBytes: 4096 };
  const m = new SessionManager(config as never, { query: async () => ({ rows: [] }) } as never, shards as never, { reveal: async () => ({}), issueSessionToken: () => "t", issueToken: () => "t", revokeSession() {} } as never) as any;
  t.after(() => clearInterval(m.reaper));
  m.memoryHooks = { read: () => ({ available: 2 ** 34, pressured: false }), measure: () => [] };
  await m.memory.admit({ id: "a", userId: "u", byUser: true, run: async () => {} });
  m.assertProviderConnected = async () => {};
  await assert.rejects(m.switchProvider("u", {}, "a", { provider: "claude" }), /is starting/);
  await assert.rejects(m.startFresh("u", {}, "a"), /is starting/);
  // Deleting the agent while it starts, through the real remove().
  m.row = async () => ({ id: "a", user_id: "u", provider: "claude" });
  m.scheduleLock = () => {};
  shards.awakeHandle = () => null;
  await m.remove("a", "u");
  await assert.rejects(m.launch({ id: "a", user_id: "u", provider: "shell", cwd: ".", cols: 80, rows: 24, title: "a", resume_count: 0, created_at: new Date() }, {}, { uid: 1, mountPath: "/nonexistent", home: "/nonexistent" }, false), /cancelled/);
  assert.equal(spawned, 0);
  m.memory.close();
});
