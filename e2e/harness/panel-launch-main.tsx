import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import { RuntimeContext } from "@/lib/runtime/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ChatBrowser, TinyDroidHost } from "@/components/inbox/chat-browser";
import { CrossProjectToaster } from "@/components/window/cross-project-toaster";
import CommandPalette from "@/components/sidebar/command-palette";
import SecretsPage from "@/components/secrets/secrets-page";

const w = window as any;
w.isTauri = true;
w.calls = [];
w.__TAURI_INTERNALS__ = { invoke: async (cmd: string, params: unknown) => {
  w.calls.push({cmd, params});
  return cmd === "tiny_start" ? "http://127.0.0.1:1/" : "";
} };
const client = {
  eventsUrl: () => "ws://127.0.0.1:1420/fake-events",
  chatBrowserPoll: async () => ({request: null}),
  tinyDroidPoll: async () => ({request: null}),
  secrets: async () => [{name:"TEST_WIDGET_KEY", description:"example description", expose:"none"}],
  getPluginSecretMigrations: async () => [],
  myRole: async () => "member",
};
function App() {
  const [view, setView] = useState("home");
  const [secretViewName, select] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const value = { client, view, user: {id:"owner"}, sessions: [{id:"s",title:"Agent"}], projects: [],
    searchOpen, setSearchOpen, secretViewName, navigate: (next: string, name: string) => {select(name);setView(next);} };
  return <RuntimeContext.Provider value={value as never}><TooltipProvider>
    <CrossProjectToaster /><TinyDroidHost /><CommandPalette />
    {view === "secrets" && <SecretsPage />}
    {view === "inbox" && <div style={{height:600}}><ChatBrowser agents={[{sessionId:"s",name:"Agent"}]}><div>Conversation</div></ChatBrowser></div>}
  </TooltipProvider></RuntimeContext.Provider>;
}
ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
