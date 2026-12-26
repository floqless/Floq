// Test harness: the real canvas toolbar button + Changes dialog body against a fake client; the sidebar tab strip is checked via its tab list.
import React from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import "./font-shim";
import { CanvasTitlebarToolbar } from "@/components/canvas/canvas-titlebar-toolbar";
import { ChangesView } from "@/components/agents/changes-panel";
import { RuntimeContext } from "@/lib/runtime/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { openChangesDialog, setChangesCount, setChangesDialogOpen, useChangesDialog } from "@/lib/changes-dialog";
import { CORE_TABS, resolveRightSidebarTab } from "@/lib/right-sidebar";

const n = Number(new URLSearchParams(location.search).get("n") ?? 120);
const changes = Array.from({ length: n }, (_, i) => ({ path: `src/file-${i}.ts`, status: "M", staged: false, unstaged: true, untracked: false }));
const client = {
  async gitChanges() { return { repository: "r", branch: "main", changes, truncated: false }; },
  async gitDiff(_s: string, path: string) { return { path, patch: `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`, binary: false, tooLarge: false }; },
} as never;
const targets = [{ id: "w", label: "main", branch: "main", sessionId: "s" }];
if (new URLSearchParams(location.search).get("folders") === "2") targets.push({ id: "w2", label: "docs", branch: "docs", sessionId: "s2" });
setChangesCount(n);
(window as unknown as { __tabs: unknown }).__tabs = { core: CORE_TABS, resolvedChanges: resolveRightSidebarTab("changes" as never, []) };

function App() {
  const { open, count } = useChangesDialog();
  const noop = () => {};
  return (
    <RuntimeContext.Provider value={{ client } as never}><TooltipProvider>
      <div style={{ height: 40 }}>
        <CanvasTitlebarToolbar project={{} as never} projectKey="p" name="Proj" sleepingCount={0} onWakeAll={noop} tool="select" onTool={noop} linkActive={false} onToggleLink={noop} onAddNote={noop} onRelayout={noop} onShowNotes={noop} onFit={noop} onOpenChanges={openChangesDialog} changeCount={count} branch="feature/very-long-branch-name-here" activityOpen={false} onToggleActivity={noop} onKeyDown={noop} />
      </div>
      {open && <aside className="floq-right-sidebar changes-panel fixed right-0"><ChangesView targets={targets} onCount={setChangesCount} onClose={() => setChangesDialogOpen(false)} /></aside>}
    </TooltipProvider></RuntimeContext.Provider>
  );
}
ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
