import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { claudeProgress } from "@/lib/claude-progress";
import { useRuntime } from "@/lib/runtime/store";
import type { ServerFrame, SessionSummary } from "@/lib/runtime/types";
import type { AgentTranscript } from "@/lib/inbox-store";
import { registerUnicode11 } from "@/lib/terminal-unicode";

// Read the same screen as Canvas, without opening a renderer or sending input or resize frames.
// This is a temporary status only. Never put terminal output in the conversation history.
export function ClaudeProgress({ session, transcript, follow }: {
  session?: SessionSummary;
  transcript?: AgentTranscript;
  follow: () => void;
}) {
  const { client } = useRuntime();
  const id = session?.provider === "claude" && session.state === "running" ? session.id : null;
  const [line, setLine] = useState("");
  const latest = useRef(follow);
  latest.current = follow;
  useEffect(() => {
    setLine("");
    if (!id || !client || !client.streamUrl) return;
    let socket: WebSocket | undefined;
    let terminal: Terminal | undefined;
    let retry: number | undefined;
    let paint: number | undefined;
    const stop = () => {
      window.clearTimeout(retry);
      window.clearTimeout(paint);
      paint = undefined;
      if (socket) { socket.onclose = null; socket.onmessage = null; socket.close(); }
      terminal?.dispose();
      terminal = undefined;
    };
    const connect = () => {
      stop();
      setLine("");
      if (document.hidden) return;
      const ws = socket = new WebSocket(client.streamUrl(id, 0));
      ws.onclose = () => { retry = window.setTimeout(connect, 5000); };
      ws.onmessage = (event) => {
        let frame: ServerFrame;
        try { frame = JSON.parse(String(event.data)); } catch { return; }
        if (frame.type === "hello" || frame.type === "state") {
          const cols = Math.min(frame.session.cols || 120, 400);
          const rows = Math.min(frame.session.rows || 30, 200);
          if (!terminal) {
            terminal = new Terminal({ cols, rows, disableStdin: true, scrollback: 0, allowProposedApi: true });
            registerUnicode11(terminal);
          } else terminal.resize(cols, rows);
        }
        if (frame.type !== "output" || !terminal) return;
        const term = terminal;
        term.write(frame.data, () => {
          if (terminal !== term || paint !== undefined) return;
          paint = window.setTimeout(() => {
            paint = undefined;
            const buf = term.buffer.active;
            const lines = [];
            for (let i = buf.baseY; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? "");
            setLine(claudeProgress(lines.join("\n")));
          }, 300);
        });
      };
    };
    connect();
    document.addEventListener("visibilitychange", connect);
    return () => { document.removeEventListener("visibilitychange", connect); stop(); };
  }, [client, id]);
  const visible = line && !transcript?.entries.some((e) => e.type === "text" && e.text.replace(/\s+/g, " ").includes(line));
  useLayoutEffect(() => { if (visible) latest.current(); }, [visible, line]);
  return visible ? <p role="status" className="chat-text break-words">{line}</p> : null;
}
