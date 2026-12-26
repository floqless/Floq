// Test harness: the sign-in screen and the app footer on a fake desktop (local-setup-tauri.ts). ?dark=1 forces dark.
import "./local-setup-tauri";
import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import "./font-shim";
import { RuntimeContext } from "@/lib/runtime/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import LoginScreen from "@/components/auth/login-screen";
import Footer from "@/components/window/footer";

if (new URLSearchParams(location.search).get("dark")) document.documentElement.classList.add("dark");

function App() {
  const [opened, setOpened] = useState<{ baseUrl: string } | null>(null);
  const value = { user: null, changeServer: false, serverChangeTarget: null, lookup: async () => ({ step: "password" }), openWithSession: setOpened };
  return (
    <RuntimeContext.Provider value={value as never}>
      <TooltipProvider>
        {opened ? <p>Opened {opened.baseUrl}</p> : <LoginScreen />}
        <Footer />
      </TooltipProvider>
    </RuntimeContext.Provider>
  );
}
ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
