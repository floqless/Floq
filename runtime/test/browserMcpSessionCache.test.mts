import assert from "node:assert/strict";
import test from "node:test";
import { getOrCreateSession } from "../dist/image/browser-mcp-session-cache.mjs";

test("parallel first calls share one MCP session creation promise", async () => {
  const sessions = new Map<string, { id: string }>();
  const creating = new Map<string, Promise<{ id: string }>>();
  let calls = 0;
  let finish!: (session: { id: string }) => void;
  const create = () => {
    calls++;
    return new Promise<{ id: string }>((resolve) => { finish = resolve; });
  };
  const first = getOrCreateSession("agent-session", sessions, creating, create);
  const second = getOrCreateSession("agent-session", sessions, creating, create);
  assert.equal(calls, 1);
  finish({ id: "one" });
  assert.deepEqual(await Promise.all([first, second]), [{ id: "one" }, { id: "one" }]);
  assert.equal(sessions.get("agent-session")?.id, "one");
  assert.equal(creating.size, 0);
});
