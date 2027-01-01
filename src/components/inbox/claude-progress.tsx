import { LiveLine } from "./live-line";
import { currentActivity, terminalActivity, transcriptActivity } from "./live-activity";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { alreadyShown, claudeProgress } from "@/lib/claude-progress";
import { useRuntime } from "@/lib/runtime/store";
import type { ServerFrame, SessionSummary } from "@/lib/runtime/types";
import type { AgentTranscript } from "@/lib/inbox-store";
import { registerUnicode11 } from "@/lib/terminal-unicode";

// Read the same screen as Canvas, without opening a renderer or sending input or resize frames.
// This is a temporary status only. Never put terminal output in the conversation history.
export function AgentProgress({ session, transcript, follow, since, className, queued }: {
  session?: SessionSummary | null;
  transcript?: AgentTranscript;
  follow: () => void;
  since?: string | null;
  className?: string;
  queued?: string;
}) {
  const { client } = useRuntime();
  const id = session?.provider === "claude" && session.state === "running" ? session.id : null;
  const [line, setLine] = useState("");
  const [task, setTask] = useState("");
  const latest = useRef(follow);
  latest.current = follow;
  useEffect(() => {
    setTask("");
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
      setTask("");
      setLine("");
      if (document.hidden) return;
      const ws = socket = new WebSocket(client.streamUrl(id, 0));
      ws.onclose = () => { setTask(""); setLine(""); retry = window.setTimeout(connect, 5000); };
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
            const screen = lines.join("\n");
            setTask(terminalActivity(screen));
            setLine(claudeProgress(screen));
          }, 300);
        });
      };
    };
    connect();
    document.addEventListener("visibilitychange", connect);
    return () => { document.removeEventListener("visibilitychange", connect); stop(); };
  }, [client, id]);
  const visible = line && !transcript?.entries.some((e) => e.type === "text" && alreadyShown(e.text, line));
  useLayoutEffect(() => { if (visible) latest.current(); }, [visible, line]);
  const known = transcriptActivity(transcript?.entries ?? []);
  const active = currentActivity(task, known);
  // Spinner frames can briefly hide the command. Allow one transcript poll
  // before falling back, without delaying a different command or a new turn.
  const scope = JSON.stringify([session?.id, since]);
  const [held, setHeld] = useState({ scope, label: active });
  useLayoutEffect(() => {
    if (active) {
      setHeld({ scope, label: active });
      return;
    }
    const timer = window.setTimeout(() => setHeld({ scope, label: "" }), 2500);
    return () => window.clearTimeout(timer);
  }, [scope, active]);
  const status = active || (held.scope === scope && held.label) || known || "Waiting for the next activity update";
  return <div className={className}>
    {visible && !queued && <p role="status" className="chat-text mb-3 break-words">{line}</p>}
    <LiveLine since={since} detail="total">{status}</LiveLine>
    {queued && <p className="text-xs text-muted-foreground">{queued}</p>}
  </div>;
}
