import test from "node:test";
import assert from "node:assert/strict";
import { panelWorkspaceTarget, workspaceRequestTarget } from "../src/components/agents/right-sidebar/panel-target.ts";

test("selected agent keeps session route targeting", () => {
  const target = panelWorkspaceTarget({ id: "ws-1", label: "Main", branch: "main", projectId: "p-1", workspaceId: "ws-1", sessionId: "s-1" });
  assert.deepEqual(workspaceRequestTarget(target), "s-1");
});

test("project workspace resolves without an agent", () => {
  const target = panelWorkspaceTarget({ id: "ws-1", label: "Main", branch: "main", projectId: "p-1", workspaceId: "ws-1" });
  assert.deepEqual(workspaceRequestTarget(target), { projectId: "p-1", workspaceId: "ws-1" });
});

test("project root resolves without a workspace or agent", () => {
  const target = panelWorkspaceTarget({ id: "p-1", label: "Project", branch: null, projectId: "p-1" });
  assert.deepEqual(workspaceRequestTarget(target), { projectId: "p-1", workspaceId: undefined });
});
