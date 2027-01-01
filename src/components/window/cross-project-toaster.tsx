import { IconMessage } from "@/components/icons";
import { isTauri } from "@tauri-apps/api/core";
import { requestPanel, cancelPanelRequest } from "@/components/inbox/chat-browser";
import { setChatAgent } from "@/lib/project-chat";
import { selectInboxRow } from "@/lib/inbox-store";
import { agentRowId } from "@/components/inbox/inbox-model";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useRuntime } from "@/lib/runtime/store";
import type { AgentMessageEvent } from "@/lib/runtime/types";

/**
 * Headless: listens on the runtime events socket and announces a message that crossed projects
 * ("Agent A messaged Agent B in project X"). The main desktop also receives panel launches on this socket.
 */
export function CrossProjectToaster() {
  const { client, sessions, navigate } = useRuntime();
  const current = useRef({ sessions, navigate });
  current.current = { sessions, navigate };
  useEffect(() => {
    if (!client) return;
    let stopped = false;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    const seen = new Set<string>();
    const connect = () => {
      if (stopped) return;
      try { ws = new WebSocket(client.eventsUrl()); } catch { return; }
      const socket = ws;
      const native = isTauri() && /Windows/i.test(navigator.userAgent);
      ws.onopen = () => {
        attempt = 0;
        if (native) socket.send(JSON.stringify({ type: "panel-host" }));
      };
      ws.onmessage = (message) => {
        try {
          const frame = JSON.parse(String(message.data));
          if (frame?.type === "panel-launch" && native && !stopped && socket === ws) {
            const reply = (error?: string) => {
              if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "panel-result", id: frame.id, ok: !error, error }));
            };
            if (!current.current.sessions.some(s => s.id === frame.session && !s.archived)) return reply("Agent not in the active workspace.");
            if (frame.kind !== "browser" && frame.kind !== "tiny") return reply("Invalid panel.");
            requestPanel(frame, projectId => {
              if (projectId) {
                setChatAgent(projectId, null);
                current.current.navigate("chat", projectId);
                return;
              }
              selectInboxRow(agentRowId(frame.session));
              current.current.navigate("inbox");
            }, reply);
            return;
          }
          const event = frame as AgentMessageEvent;
          if (event?.type !== "agent-message" || event.kind !== "ask" || !event.cross) return;
          const key = `${event.linkId}|${event.at}`;
          if (seen.has(key)) return;
          seen.add(key);
          toast.info(`${event.cross.fromTitle} messaged ${event.cross.toTitle} in project ${event.cross.toProject}`, {
            icon: <IconMessage className="size-4" aria-hidden="true" />,
            description: `From project ${event.cross.fromProject}.`,
          });
        } catch { /* ignore malformed frames */ }
      };
      ws.onclose = () => {
        if (!stopped) cancelPanelRequest();
        ws = null;
        if (!stopped) timer = setTimeout(connect, Math.min(15_000, 500 * 2 ** attempt++));
      };
    };
    connect();
    return () => { stopped = true; cancelPanelRequest(); clearTimeout(timer); ws?.close(); };
  }, [client]);
  return null;
}
