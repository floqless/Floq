// The start of a chat with a bot; API responses are supplied by Playwright.
import React from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import { NewConversation } from "@/components/bots/new-conversation";
import type { Bot } from "@/lib/runtime/types";
import { RuntimeProvider } from "@/lib/runtime/store";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";

const bot = { id: "bot-1", name: "Nova", job: "Helps with anything", avatarSeed: "face:1", provider: "opencode", projectId: null } as unknown as Bot;

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <TooltipProvider>
      <RuntimeProvider>
        <main className="workspace-frame flex h-screen min-h-0 bg-background"><NewConversation bot={bot} /></main>
        <Toaster />
      </RuntimeProvider>
    </TooltipProvider>
  </React.StrictMode>,
);
