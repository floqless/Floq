// Canvas card, canvas terminal dialog, full session view and project panel under one mocked runtime.
// ?view=cards | dialog | session, &mode=light|dark
import React, { useEffect, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import { ReactFlow, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ThemeProvider } from "next-themes";
import "@/index.css";
import "./font-shim";
import { RuntimeProvider, useRuntime } from "@/lib/runtime/store";
import { setTitlebarSlot } from "@/lib/titlebar-slot";
import { setRightSidebarOpen } from "@/lib/right-sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import TerminalPanel from "@/components/agents/terminal-panel";
import TerminalDialog from "@/components/canvas/terminal-dialog";
import RightSidebar from "@/components/agents/right-sidebar/right-sidebar";
import AgentNodeCard from "@/components/canvas/agent-node";
import { CanvasCtx, type CanvasCtxValue } from "@/components/canvas/canvas-context";
import { Terminal } from "@xterm/xterm";

const params = new URLSearchParams(location.search);
const view = params.get("view") ?? "cards";
const mode = params.get("mode") === "light" ? "light" : "dark";

// The spec reads the live xterm theme of every terminal.
const terms: Terminal[] = ((window as unknown as { __terms: Terminal[] }).__terms = []);
const origOpen = Terminal.prototype.open;
Terminal.prototype.open = function (this: Terminal, el: HTMLElement) { terms.push(this); return origOpen.call(this, el); };

const ctx = {
  waking: new Set(), liveIds: new Set(), collapsed: new Set(), recruits: new Map(), linkMode: null, terminalId: null,
  highlightId: null, flashIds: new Set(), hotIds: new Set(), sentIds: new Set(), noteCounts: {}, linkInfo: {},
  activate() {}, toggleCollapse() {}, savePlacement() {}, focus() {}, wake() {}, sendMessage: async () => true,
} as unknown as CanvasCtxValue;
const nodeTypes = { agent: AgentNodeCard };

function Cards() {
  const { sessions } = useRuntime();
  const [selected] = useState(params.get("selected") ?? "a-codex");
  const recruits = new Map(sessions.filter((s) => s.role === "orchestrator").map((s) => [s.id, sessions.filter((c) => c.parentSessionId === s.id).length]));
  const nodes: Node[] = sessions.map((session, i) => ({
    id: session.id, type: "agent", data: { session }, selected: session.id === selected,
    position: { x: 24 + (i % 3) * 384, y: 24 + Math.floor(i / 3) * 224 }, width: 360, height: 200,
  }));
  return (
    <CanvasCtx.Provider value={{ ...ctx, liveIds: new Set(sessions.map((s) => s.id)), recruits }}>
      <ReactFlow nodes={nodes} nodeTypes={nodeTypes} defaultViewport={{ x: 0, y: 0, zoom: 1 }} proOptions={{ hideAttribution: true }} />
    </CanvasCtx.Provider>
  );
}

function Dialog() {
  const { sessions } = useRuntime();
  return <TerminalDialog session={sessions[0] ?? null} waking={false} onClose={() => {}} onFullView={() => {}} onWake={() => {}} onCloseFocus={() => {}} />;
}

function Go() {
  const { loaded, sessions, openSession, upsertSession } = useRuntime();
  // The spec changes a role the way a runtime update would reach the store.
  (window as unknown as { __setRole: (id: string, role: string | null) => void }).__setRole = (id, role) => {
    const session = sessions.find((s) => s.id === id);
    if (session) upsertSession({ ...session, role });
  };
  const done = useRef(false);
  useEffect(() => {
    if (!loaded || done.current || view !== "session") return;
    done.current = true;
    setRightSidebarOpen(true);
    for (const session of [...sessions].reverse()) openSession(session);
  }, [loaded, sessions, openSession]);
  return null;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <ThemeProvider attribute="class" defaultTheme={mode} enableSystem={false}><RuntimeProvider><TooltipProvider>
    <div className="flex h-screen flex-col bg-background text-foreground [--shell-top:8px] [--shell-bottom:8px] [--shell-gap:8px]">
      <div ref={setTitlebarSlot} data-testid="titlebar" className="flex h-9 shrink-0 items-center gap-1 border-b px-2" />
      <div className="flex min-h-0 flex-1">
        <div className="relative min-h-0 min-w-0 flex-1">{view === "cards" ? <Cards /> : view === "dialog" ? <Dialog /> : <TerminalPanel />}</div>
        {view === "session" && <RightSidebar />}
      </div>
    </div>
    <Go />
  </TooltipProvider></RuntimeProvider></ThemeProvider>,
);
