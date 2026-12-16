import test from "node:test";
import assert from "node:assert/strict";

// Mirror of rememberPluginView in src/plugins/host.tsx (host.tsx pulls in React and the runtime store).
function rememberPluginView(visited: readonly string[], viewId: string | null, cap = 3): string[] {
  if (!viewId) return [...visited];
  return [viewId, ...visited.filter((id) => id !== viewId)].slice(0, cap);
}

test("a revisited view moves to the front without duplicates", () => {
  assert.deepEqual(rememberPluginView(["whatsapp/inbox", "storage/main"], "storage/main"), ["storage/main", "whatsapp/inbox"]);
});
test("the oldest view beyond the cap is dropped", () => {
  assert.deepEqual(rememberPluginView(["a", "b", "c"], "d"), ["d", "a", "b"]);
});
test("no view id keeps the list", () => {
  assert.deepEqual(rememberPluginView(["a"], null), ["a"]);
});
