import assert from "node:assert/strict";
import test from "node:test";
import { pickCodexAccountIdForNewSession } from "../src/manager.ts";

const USER = "user-1";
const PARENT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const INHERITED = "11111111-2222-4333-8444-555555555555";
const ALTERNATE = "99999999-8888-4777-8666-444444444444";

/** The parent lookup of a create/recruit: rows only when the options name a parent. */
function parentQuery(parent: { provider: string; codex_account_id: string | null } | undefined, seen: string[] = []) {
  return async (sql: string, params?: unknown[]) => {
    seen.push(sql);
    assert.deepEqual(params, [PARENT, USER]);
    return { rows: parent ? [parent] : [] };
  };
}

test("a recruit with no explicit account inherits the parent's current Codex account", async () => {
  const seen: string[] = [];
  const id = await pickCodexAccountIdForNewSession(USER, "codex", { parentSessionId: PARENT }, {
    query: parentQuery({ provider: "codex", codex_account_id: INHERITED }, seen),
    room: { hasRoom: async () => true, chain: async () => [ALTERNATE] },
  });
  assert.equal(id, INHERITED);
  assert.equal(seen.length, 1, "the parent row is read exactly once");
});

test("a parent stored on the default account (null) inherits the default", async () => {
  const id = await pickCodexAccountIdForNewSession(USER, "codex", { parentSessionId: PARENT }, {
    query: parentQuery({ provider: "codex", codex_account_id: null }),
    room: { hasRoom: async () => true, chain: async () => [ALTERNATE] },
  });
  assert.equal(id, null);
});

test("a non-Codex parent leaves the new session on the default", async () => {
  const id = await pickCodexAccountIdForNewSession(USER, "codex", { parentSessionId: PARENT }, {
    query: parentQuery({ provider: "claude", codex_account_id: null }),
    room: { hasRoom: async (_userId, accountId) => accountId === "primary", chain: async () => [ALTERNATE] },
  });
  assert.equal(id, null, "default keeps room, so nothing is swapped in");
});

test("a limited default is skipped for the first chain login with room", async () => {
  const asked: string[] = [];
  const id = await pickCodexAccountIdForNewSession(USER, "codex", {}, {
    query: async () => { throw new Error("no parent was named"); },
    room: {
      hasRoom: async (_userId, accountId) => { asked.push(accountId); return accountId === ALTERNATE; },
      chain: async () => ["primary", ALTERNATE],
    },
  });
  assert.equal(id, ALTERNATE);
  assert.deepEqual(asked, ["primary", ALTERNATE], "the default is tried first, then the chain in order");
});

test("a recruit whose inherited account is limited starts on the first chain login with room", async () => {
  const asked: string[] = [];
  const id = await pickCodexAccountIdForNewSession(USER, "codex", { parentSessionId: PARENT }, {
    query: parentQuery({ provider: "codex", codex_account_id: INHERITED }),
    room: {
      hasRoom: async (_userId, accountId) => { asked.push(accountId); return accountId === ALTERNATE; },
      chain: async () => [INHERITED, ALTERNATE],
    },
  });
  assert.equal(id, ALTERNATE);
  assert.deepEqual(asked, [INHERITED, ALTERNATE], "the inherited account is tried first");
});

test("a chain login that is the default is stored as the default (null)", async () => {
  const id = await pickCodexAccountIdForNewSession(USER, "codex", { parentSessionId: PARENT }, {
    query: parentQuery({ provider: "codex", codex_account_id: INHERITED }),
    room: { hasRoom: async (_userId, accountId) => accountId === "primary", chain: async () => ["primary"] },
  });
  assert.equal(id, null);
});

test("a failed usage read keeps the default and never blocks creation", async () => {
  const id = await pickCodexAccountIdForNewSession(USER, "codex", {}, {
    query: async () => { throw new Error("no parent was named"); },
    room: { hasRoom: async () => { throw new Error("usage API down"); }, chain: async () => [ALTERNATE] },
  });
  assert.equal(id, null);
});

test("a failed chain read keeps the inherited account", async () => {
  const id = await pickCodexAccountIdForNewSession(USER, "codex", { parentSessionId: PARENT }, {
    query: parentQuery({ provider: "codex", codex_account_id: INHERITED }),
    room: { hasRoom: async () => false, chain: async () => { throw new Error("settings unavailable"); } },
  });
  assert.equal(id, INHERITED);
});

test("when no login has room the choice is kept for the fallback to handle", async () => {
  const withParent = await pickCodexAccountIdForNewSession(USER, "codex", { parentSessionId: PARENT }, {
    query: parentQuery({ provider: "codex", codex_account_id: INHERITED }),
    room: { hasRoom: async () => false, chain: async () => [ALTERNATE] },
  });
  assert.equal(withParent, INHERITED);
  const withoutParent = await pickCodexAccountIdForNewSession(USER, "codex", {}, {
    query: async () => { throw new Error("no parent was named"); },
    room: { hasRoom: async () => false, chain: async () => [ALTERNATE] },
  });
  assert.equal(withoutParent, null, "the default is kept when nothing has room");
});

test("without a room host the pick is inheritance only, and non-Codex providers are untouched", async () => {
  const inherited = await pickCodexAccountIdForNewSession(USER, "codex", { parentSessionId: PARENT }, {
    query: parentQuery({ provider: "codex", codex_account_id: INHERITED }),
  });
  assert.equal(inherited, INHERITED);
  let touched = false;
  const claude = await pickCodexAccountIdForNewSession(USER, "claude", { parentSessionId: PARENT }, {
    query: async () => { touched = true; return { rows: [] }; },
    room: { hasRoom: async () => { touched = true; return false; }, chain: async () => { touched = true; return []; } },
  });
  assert.equal(claude, null);
  assert.equal(touched, false, "a non-Codex create never reads the parent or the usage");
});
