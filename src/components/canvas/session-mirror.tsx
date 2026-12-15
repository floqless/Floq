import { memo, useEffect, useRef } from "react";
import { createWriteBatcher } from "@/lib/terminal-write-batcher";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { MONO_FONT_FAMILY, loadMonoFont, watchMonoFontLoad } from "@/lib/fonts";
import { registerUnicode11 } from "@/lib/terminal-unicode";
import { useRuntime } from "@/lib/runtime/store";
import { minimumContrastRatio, terminalTheme, useTerminalDark } from "@/lib/terminal-theme";
import type { ServerFrame, SessionSummary } from "@/lib/runtime/types";
import {
  altWheelSequence,
  applyMouseEncodingMode,
  cellFromPoint,
  consumeWheelSteps,
  createWheelAccumulator,
  mouseWheelReport,
  pixelsFromPoint,
  routeTerminalWheel,
  sgrMouseReport,
  type MouseEncoding,
} from "@/lib/terminal-wheel";
import { keyToSequence } from "./terminal-keys";
import { cn } from "cn";

/** Read-only mirror: same palettes as the interactive terminal, with the cursor hidden (painted as background). */
const mirrorTheme = (dark: boolean, provider: string) => {
  const t = terminalTheme(dark, false, provider);
  return { ...t, cursor: t.background, cursorAccent: t.background };
};

// Registry so menus can copy the latest output and inactive nodes can show the last lines.
const snapshots = new Map<string, () => string>();
const lastLines = new Map<string, string>();
export const getMirrorText = (id: string): string | null => snapshots.get(id)?.() ?? lastLines.get(id) ?? null;
export const getMirrorTail = (id: string): string | null => lastLines.get(id) ?? null;

function bufferText(term: Terminal, maxLines = 400): string {
  const buffer = term.buffer.active;
  const lines: string[] = [];
  for (let i = Math.max(0, buffer.length - maxLines); i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
  return lines.join("\n").replace(/\s+$/, "");
}

/**
 * Live mirror of a session's PTY output for the canvas.
 *
 * Unlike SessionTerminal (whose `embedded` mode still fits itself and sends `resize` frames to the PTY),
 * this never resizes the PTY. The local xterm is pinned to the PTY's own cols/rows (taken from the
 * hello/state frames) so TUIs render correctly, then CSS-scaled to the node's width.
 *
 * Read-only by default. With `interactive` (the node is selected) the wheel and mouse clicks reach the
 * agent, so a question with options (Claude's "ask") can be answered from the canvas. Because the xterm
 * is CSS-scaled, xterm's own mouse mapping would be off: cells are computed from the scaled screen rect
 * and sent as SGR mouse reports while the TUI has mouse tracking on; otherwise the wheel scrolls the
 * mirror's own scrollback. Typing still goes through the node's message bar.
 */
export default memo(function SessionMirror({ session, interactive = false }: { session: SessionSummary; interactive?: boolean }) {
  const { client } = useRuntime();
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const id = session.id;
  const dark = useTerminalDark();
  const darkRef = useRef(dark);
  darkRef.current = dark;
  const providerRef = useRef(session.provider);
  providerRef.current = session.provider;
  const termRef = useRef<Terminal | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const wheelAcc = useRef(createWheelAccumulator());
  const mouseEncodingRef = useRef<MouseEncoding>("default");
  const initial = useRef({ cols: session.cols, rows: session.rows });

  useEffect(() => {
    const host = hostRef.current;
    const stage = stageRef.current;
    if (!client || !host || !stage) return;
    let disposed = false;
    let term: Terminal | null = null;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let observer: ResizeObserver | undefined;
    let stopFontWatch: (() => void) | undefined;
    let decset: { dispose(): void } | undefined;
    let decrst: { dispose(): void } | undefined;
    let lastSeq = 0;
    let run: string | null = null;
    let attempt = 0;
    const batch = createWriteBatcher(() => term);

    const rescale = () => {
      const screen = stage.querySelector<HTMLElement>(".xterm-screen");
      if (!screen || !screen.offsetWidth || !host.clientWidth) return;
      const scale = host.clientWidth / screen.offsetWidth;
      // Anchor the bottom of the screen so the newest lines stay visible when the node is shorter.
      const shift = Math.min(0, host.clientHeight - screen.offsetHeight * scale);
      stage.style.transform = `translateY(${shift}px) scale(${scale})`;
    };

    const connect = () => {
      if (disposed || !term) return;
      const t = term;
      ws = new WebSocket(client.streamUrl(id, lastSeq));
      wsRef.current = ws;
      ws.onopen = () => { attempt = 0; };
      ws.onmessage = (event) => {
        let frame: ServerFrame;
        try { frame = JSON.parse(String(event.data)) as ServerFrame; } catch { return; }
        if (frame.type === "hello" || frame.type === "state") {
          const s = frame.session;
          if (frame.type === "hello") {
            const startedAt = String(s.startedAt);
            if ((run !== null && run !== startedAt) || lastSeq > s.seq) { batch.clear(); mouseEncodingRef.current = "default"; t.reset(); lastSeq = 0; ws?.close(); }
            run = startedAt;
          }
          if (s.cols > 0 && s.rows > 0 && (s.cols !== t.cols || s.rows !== t.rows)) {
            t.resize(Math.min(s.cols, 400), Math.min(s.rows, 200)); // local only
            requestAnimationFrame(rescale);
          }
        } else if (frame.type === "output" && frame.seq > lastSeq) {
          lastSeq = frame.seq;
          batch.push(frame.data);
        }
      };
      ws.onclose = () => {
        ws = null;
        wsRef.current = null;
        if (!disposed) timer = setTimeout(connect, Math.min(10_000, 500 * 2 ** attempt++));
      };
    };

    void loadMonoFont(13).catch(() => undefined).then(() => {
      if (disposed) return;
      const created = new Terminal({
        cols: Math.min(initial.current.cols || 120, 400),
        rows: Math.min(initial.current.rows || 30, 200),
        fontSize: 13,
        fontFamily: MONO_FONT_FAMILY,
        minimumContrastRatio: minimumContrastRatio(darkRef.current),
        theme: mirrorTheme(darkRef.current, providerRef.current),
        scrollback: 200,
        disableStdin: true,
        cursorBlink: false,
        cursorInactiveStyle: "none",
        allowProposedApi: true,
      });
      registerUnicode11(created);
      decset = created.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
        for (const p of params) {
          if (typeof p === "number") mouseEncodingRef.current = applyMouseEncodingMode(mouseEncodingRef.current, p, true);
        }
        return false;
      });
      decrst = created.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
        for (const p of params) {
          if (typeof p === "number") mouseEncodingRef.current = applyMouseEncodingMode(mouseEncodingRef.current, p, false);
        }
        return false;
      });
      created.open(stage);
      term = created;
      termRef.current = created;
      snapshots.set(id, () => (term ? bufferText(term) : ""));
      observer = new ResizeObserver(rescale);
      observer.observe(host);
      observer.observe(stage);
      stopFontWatch = watchMonoFontLoad(() => {
        created.options.fontFamily = `${MONO_FONT_FAMILY}, monospace`;
        created.options.fontFamily = MONO_FONT_FAMILY;
        requestAnimationFrame(rescale);
      });
      requestAnimationFrame(rescale);
      connect();
    });

    return () => {
      disposed = true;
      batch.dispose();
      clearTimeout(timer);
      observer?.disconnect();
      stopFontWatch?.();
      ws?.close();
      if (term) lastLines.set(id, bufferText(term, 14));
      snapshots.delete(id);
      decset?.dispose();
      decrst?.dispose();
      term?.dispose();
      mouseEncodingRef.current = "default";
      termRef.current = null;
    };
  }, [client, id]);

  // Live theme switch: no remount, buffer and stream untouched.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.minimumContrastRatio = minimumContrastRatio(dark);
    term.options.theme = mirrorTheme(dark, session.provider);
    term.refresh(0, term.rows - 1);
  }, [dark, session.provider]);

  const sendInput = (data: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "input", data }));
  };
  const tracking = () => {
    const term = termRef.current;
    return !!term && term.modes.mouseTrackingMode !== "none";
  };
  /** Scaled screen rect + 1-based cell under the pointer (xterm's own mapping ignores the CSS scale). */
  const screenRect = () => stageRef.current?.querySelector<HTMLElement>(".xterm-screen")?.getBoundingClientRect() ?? null;
  const cellAt = (clientX: number, clientY: number): [number, number] | null => {
    const term = termRef.current;
    const rect = screenRect();
    if (!term || !rect) return null;
    return cellFromPoint(clientX, clientY, rect, term.cols, term.rows);
  };

  return (
    <div
      ref={hostRef}
      tabIndex={interactive ? 0 : undefined}
      data-wheel-owner={interactive ? "" : undefined}
      className={cn("terminal-surface size-full overflow-hidden", interactive && "nodrag nopan nowheel nokey cursor-default outline-none")}
      aria-label={interactive ? `Live output of ${session.title}: scroll and click go to the agent` : `Live output of ${session.title} (view only)`}
      onWheel={interactive ? (event) => {
        event.stopPropagation();
        const term = termRef.current;
        if (!term) return;
        const route = routeTerminalWheel({
          bufferType: term.buffer.active.type,
          mouseTrackingMode: term.modes.mouseTrackingMode,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
        });
        const steps = consumeWheelSteps(wheelAcc.current, event, term.rows);
        if (!steps || route === "ignore") return;
        if (route === "native" || route === "scrollback") {
          if (!event.ctrlKey && !event.metaKey) term.scrollLines(steps * 3);
          return;
        }
        if (route === "mouse") {
          const rect = screenRect();
          if (!rect) return;
          const cell = cellFromPoint(event.clientX, event.clientY, rect, term.cols, term.rows);
          if (!cell) return;
          const px = pixelsFromPoint(event.clientX, event.clientY, rect);
          const report = mouseWheelReport({
            encoding: mouseEncodingRef.current,
            up: steps < 0,
            col: cell[0],
            row: cell[1],
            x: px?.[0],
            y: px?.[1],
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            ctrlKey: event.ctrlKey,
          });
          if (report) sendInput(report.repeat(Math.abs(steps)));
          return;
        }
        const seq = altWheelSequence(steps < 0, term.modes.applicationCursorKeysMode);
        sendInput(seq.repeat(Math.abs(steps)));
      } : undefined}
      onKeyDown={interactive ? (event) => {
        // Keys go to the agent like in a real terminal; the canvas must not also act on them (Delete, Backspace, Esc...).
        if (event.nativeEvent.isComposing) return;
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "v") return; // paste event follows
        if (event.metaKey && event.key.toLowerCase() === "c") return;
        const data = keyToSequence(event);
        if (data === null) return;
        event.preventDefault();
        event.stopPropagation();
        sendInput(data);
      } : undefined}
      onPaste={interactive ? (event) => {
        const text = event.clipboardData.getData("text/plain");
        if (!text) return;
        event.preventDefault();
        event.stopPropagation();
        sendInput("\x1b[200~" + text.replace(/\x1b\[20[01]~/g, "") + "\x1b[201~");
      } : undefined}
      onPointerDown={interactive ? (event) => {
        event.currentTarget.focus({ preventScroll: true });
        if (event.button > 2 || !tracking()) return;
        const cell = cellAt(event.clientX, event.clientY);
        if (!cell) return;
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        sendInput(sgrMouseReport(event.button, cell[0], cell[1], false, event));
      } : undefined}
      onPointerUp={interactive ? (event) => {
        if (event.button > 2 || !tracking()) return;
        const cell = cellAt(event.clientX, event.clientY);
        if (!cell) return;
        event.stopPropagation();
        sendInput(sgrMouseReport(event.button, cell[0], cell[1], true, event));
      } : undefined}
      onContextMenu={interactive ? (event) => { if (tracking()) event.preventDefault(); } : undefined}
    >
      <div ref={stageRef} className="pointer-events-none w-max origin-top-left" />
    </div>
  );
});
