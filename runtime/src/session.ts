import type { PtyProcess } from "./pty.js";
import { log } from "./logger.js";
import { DebugLinkTracker, type DebugLink } from "./debugLinks.js";
import type { ProviderId, ServerFrame, SessionState, SessionSummary } from "./types.js";
import type { ModelDecision } from "./modelRouting/router.js";
import type { ReasoningEffort } from "./modelRouting/types.js";

const PTY_TERM_GRACE_MS = 5_000;

/**
 * What a terminal sends by itself, with nobody typing: focus in/out, mouse reports, and answers to the program's queries (cursor
 * position, device attributes, modes, colours, keyboard protocol). They reach the program as input but are not the user's input.
 */
const TERMINAL_REPORT = /^(?:\x1b\[[IO]|\x1b\[<[\d;]+[Mm]|\x1b\[M[\s\S]{3}|\x1b\[\??\d+(?:;\d+)*R|\x1b\[[?>=][\d;]*c|\x1b\[\??[\d;]+\$y|\x1b\[\?\d+u|\x1b\[\d*n|\x1b\[[\d;]+t|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)+$/;
export const isTerminalReport = (data: string): boolean => data.startsWith("\x1b") && TERMINAL_REPORT.test(data);

export interface OutputChunk {
  seq: number;
  data: string;
  ts: number;
}

export type SessionListener = (frame: ServerFrame) => void;

export interface SessionOptions {
  id: string;
  userId: string;
  provider: ProviderId;
  codexAccountId?: string;
  title: string;
  cwd: string;
  projectCwd?: string | null;
  projectId?: string | null;
  organizationId?: string | null;
  worktreeId?: string | null;
  branch?: string | null;
  gitUrl?: string | null;
  cols: number;
  rows: number;
  outputBufferBytes: number;
  pty: PtyProcess;
  createdAt?: number;
  resumeCount?: number;
  model?: string | null;
  role?: string | null;
  parentSessionId?: string | null;
  invokedBySessionId?: string | null;
  botId?: string | null;
  permissionMode?: string | null;
}

export class Session {
  readonly id: string;
  readonly userId: string;
  readonly provider: ProviderId;
  readonly codexAccountId?: string;
  private _title: string;
  readonly cwd: string;
  readonly projectCwd: string | null;
  readonly projectId: string | null;
  /** Organization of the session's project (personal org for scratch sessions); lets WebSocket clients filter by organization. */
  organizationId: string | null;
  effort: ReasoningEffort | null = null;
  modelDecision: ModelDecision | null = null;
  readonly worktreeId: string | null;
  readonly branch: string | null;
  readonly gitUrl: string | null;
  readonly createdAt: number;
  readonly resumeCount: number;
  readonly model: string | null;
  role: string | null;
  readonly parentSessionId: string | null;
  readonly invokedBySessionId: string | null;
  /** Null for a plain agent, and again once the bot is deleted. */
  botId: string | null;
  permissionMode: string | null;

  private _state: SessionState = "starting";
  private _cols: number;
  private _rows: number;
  private processGone = false;
  private _startedAt: number | null = null;
  private _endedAt: number | null = null;
  private _exitCode: number | null = null;
  private _signal: number | null = null;
  private _seq = 0;
  private _lastActivity = Date.now();
  private _lastInputAt = Date.now();

  private readonly pty: PtyProcess;
  private readonly outputBufferBytes: number;
  private readonly chunks: OutputChunk[] = [];
  private _bufferedBytes = 0;
  private _droppedBytes = 0;
  /** Latest DEC private mode state across output so truncated replays re-enter alt-screen/mouse/paste cleanly. */
  private readonly decModes = new Set<number>();
  private modeTail = "";
  /** Preview / DevTools URLs seen in this run's output (app-debug spec 1). */
  private readonly debugLinkTracker = new DebugLinkTracker();

  private readonly listeners = new Set<SessionListener>();
  private disposed = false;
  private disposalTimer: NodeJS.Timeout | undefined;
  private exitedPromise: Promise<void>;
  private resolveExited!: () => void;
  private ptyExited = false;
  private redrawTimer: NodeJS.Timeout | undefined;
  /** Login terminals keep one wide size so tokens are never hard-wrapped. */
  fixedSize = false;

  constructor(options: SessionOptions) {
    this.createdAt = options.createdAt ?? Date.now();
    this.resumeCount = options.resumeCount ?? 0;
    this.model = options.model ?? null;
    this.id = options.id;
    this.userId = options.userId;
    this.provider = options.provider;
    this.codexAccountId = options.codexAccountId;
    this._title = options.title;
    this.cwd = options.cwd;
    this.projectCwd = options.projectCwd ?? null;
    this.projectId = options.projectId ?? null;
    this.organizationId = options.organizationId ?? null;
    this.worktreeId = options.worktreeId ?? null;
    this.branch = options.branch ?? null;
    this.gitUrl = options.gitUrl ?? null;
    this.role = options.role ?? null;
    this.parentSessionId = options.parentSessionId ?? null;
    this.invokedBySessionId = options.invokedBySessionId ?? null;
    this.botId = options.botId ?? null;
    this.permissionMode = options.permissionMode ?? null;
    this._cols = options.cols;
    this._rows = options.rows;
    this.outputBufferBytes = options.outputBufferBytes;
    this.pty = options.pty;
    this.exitedPromise = new Promise((resolve) => { this.resolveExited = resolve; });

    this.pty.onData((data) => this.handleData(data));
    this.pty.onExit(({ exitCode, signal }) => {
      this.ptyExited = true;
      clearTimeout(this.disposalTimer);
      this.disposalTimer = undefined;
      this.handleExit(exitCode, signal ?? null);
      this.resolveExited();
    });

    this._state = "running";
    this._startedAt = Date.now();
    this._lastActivity = this._startedAt;
  }

  get state(): SessionState {
    return this._state;
  }

  get title(): string {
    return this._title;
  }

  /** Update the display title from native CLI metadata without changing session identity. */
  setTitle(title: string): void {
    if (!title || title === this._title) return;
    this._title = title;
    this.emit({ type: "state", session: this.toSummary() });
  }

  get cols(): number {
    return this._cols;
  }

  get rows(): number {
    return this._rows;
  }

  get pid(): number | null {
    // On Windows the program starts just after the terminal opens: until then there is no id.
    return this.processGone ? null : this.pty.pid || null;
  }

  get lastActivity(): number {
    return this._lastActivity;
  }

  /** Last time something was typed into the terminal (not output): the idle clock of an agent that waits for a usage limit. */
  get lastInputAt(): number {
    return this._lastInputAt;
  }

  /** Start of the current awake period (ms). */
  get startedAtMs(): number {
    return this._startedAt ?? this.createdAt;
  }

  get startedAt(): number | null {
    return this._startedAt;
  }

  get isAlive(): boolean {
    return this._state === "starting" || this._state === "running";
  }

  get hasExited(): boolean {
    return this.ptyExited;
  }

  /** Detected app links; the server filters them by the ports the session listens on. */
  get debugLinks(): DebugLink[] {
    return this.debugLinkTracker.links();
  }

  whenExited(): Promise<void> {
    return this.exitedPromise;
  }

  private trackModes(data: string): void {
    const combined = this.modeTail + data;
    if (combined.includes("\x1b[?")) {
      for (const match of combined.matchAll(/\x1b\[\?(\d+(?:;\d+)*)([hl])/g)) {
        const enable = match[2] === "h";
        for (const part of match[1].split(";")) {
          const code = Number(part);
          if (code === 1049 || code === 1047 || code === 47) {
            this.decModes.delete(1049);
            this.decModes.delete(1047);
            this.decModes.delete(47);
            if (enable) this.decModes.add(code);
          } else if (code === 9 || code === 1000 || code === 1002 || code === 1003) {
            this.decModes.delete(9);
            this.decModes.delete(1000);
            this.decModes.delete(1002);
            this.decModes.delete(1003);
            if (enable) this.decModes.add(code);
          } else if (code === 1006 || code === 1016) {
            this.decModes.delete(1006);
            this.decModes.delete(1016);
            if (enable) this.decModes.add(code);
          } else if (code === 1 || code === 2004 || code === 25) {
            if (enable) this.decModes.add(code);
            else this.decModes.delete(code);
          }
        }
      }
    }
    this.modeTail = combined.length > 24 ? combined.slice(-24) : combined;
  }

  private modePrefix(): string {
    const seqs: string[] = [];
    for (const code of [1049, 1047, 47, 1, 9, 1000, 1002, 1003, 1006, 1016, 2004]) {
      if (this.decModes.has(code)) seqs.push(`\x1b[?${code}h`);
    }
    return seqs.join("");
  }

  private handleData(data: string): void {
    if (this.disposed) return;
    this._lastActivity = Date.now();
    const seq = ++this._seq;
    const bytes = Buffer.byteLength(data, "utf8");

    this.trackModes(data);
    this.chunks.push({ seq, data, ts: this._lastActivity });
    this._bufferedBytes += bytes;

    while (this._bufferedBytes > this.outputBufferBytes && this.chunks.length > 1) {
      const removed = this.chunks.shift();
      if (!removed) break;
      const removedBytes = Buffer.byteLength(removed.data, "utf8");
      this._bufferedBytes -= removedBytes;
      this._droppedBytes += removedBytes;
    }

    try { this.debugLinkTracker.feed(data, this._lastActivity); } catch { /* detection must never break output */ }
    this.emit({ type: "output", seq, data, ts: this._lastActivity });
  }

  private handleExit(exitCode: number, signal: number | null): void {
    if (this.disposed) return;
    this._endedAt = Date.now();
    this._exitCode = exitCode;
    this._signal = signal;
    this._state = exitCode === 0 ? "exited" : "failed";
    this.processGone = true;
    this.debugLinkTracker.clear();
    log.info("session.exit", { sessionId: this.id, exitCode, signal });
    this.emit({ type: "exit", session: this.toSummary() });
  }

  private emit(frame: ServerFrame): void {
    for (const listener of this.listeners) {
      try {
        listener(frame);
      } catch (error) {
        log.warn("session.listener_failed", {
          sessionId: this.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** Push a frame to current subscribers (used by the manager for sleep notices). */
  broadcast(frame: ServerFrame): void {
    this.emit(frame);
  }

  subscribe(listener: SessionListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Output retained in memory, oldest first. */
  replaySince(sinceSeq: number): { chunks: OutputChunk[]; truncatedBytes: number; modePrefix?: string } {
    const chunks = this.chunks.filter((chunk) => chunk.seq > sinceSeq);
    const truncated = this._droppedBytes > 0 && chunks.length > 0 && sinceSeq < chunks[0].seq - 1;
    const prefix = truncated ? this.modePrefix() : "";
    return {
      chunks,
      truncatedBytes: this._droppedBytes,
      ...(prefix ? { modePrefix: prefix } : {}),
    };
  }

  private _inputs = 0;
  private sink: ((data: string) => void) | undefined;

  /** How many times something was typed: unchanged means nothing arrived in between. */
  get inputCount(): number {
    return this._inputs;
  }

  /**
   * Send what is typed here to someone else instead of the process: the manager keeps it while the session is stopping or
   * starting. Sockets still attached to a stopped process go the same way. Terminal reports are not typing and are dropped.
   */
  redirect(sink: ((data: string) => void) | undefined): void {
    this.sink = sink;
  }

  write(data: string): void {
    if (this.sink) {
      if (!isTerminalReport(data)) this.sink(data);
      return;
    }
    if (!isTerminalReport(data)) this._inputs++;
    if (!this.isAlive || this.disposed) return;
    this._lastActivity = Date.now();
    if (!isTerminalReport(data)) this._lastInputAt = this._lastActivity;
    this.pty.write(data);
  }

  resize(cols: number, rows: number): void {
    if (this.fixedSize) return;
    if (!this.isAlive || this.disposed) return;
    clearTimeout(this.redrawTimer);
    this.redrawTimer = undefined;
    const changed = cols !== this._cols || rows !== this._rows;
    this._cols = cols;
    this._rows = rows;
    try {
      this.pty.resize(cols, rows);
    } catch (error) {
      log.debug("session.resize_failed", {
        sessionId: this.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (changed) this.emit({ type: "state", session: this.toSummary() });
  }

  /** Forces full-screen TUIs like OpenCode to emit a fresh repaint when SIGWINCH was skipped (same cols/rows after truncated replay). */
  nudgeRedraw(): void {
    if (this.fixedSize || !this.isAlive || this.disposed) return;
    const cols = this._cols;
    const rows = this._rows;
    const nudgeCols = cols > 20 ? cols - 1 : cols + 1;
    clearTimeout(this.redrawTimer);
    try {
      this.pty.resize(nudgeCols, rows);
    } catch {
      return;
    }
    this.redrawTimer = setTimeout(() => {
      this.redrawTimer = undefined;
      if (!this.isAlive || this.disposed || this._cols !== cols || this._rows !== rows) return;
      try {
        this.pty.resize(cols, rows);
      } catch { /* ignore */ }
    }, 200);
    this.redrawTimer.unref?.();
  }

  interrupt(): void {
    this.write("\u0003");
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): void {
    if (!this.isAlive || this.disposed) return;
    try {
      this.pty.kill(signal);
    } catch (error) {
      log.warn("session.kill_failed", {
        sessionId: this.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Stop now without blocking the caller; force-kill PTYs that ignore SIGTERM after a short grace period. */
  dispose(graceMs = PTY_TERM_GRACE_MS): void {
    if (this.disposed) return;
    clearTimeout(this.redrawTimer);
    this.redrawTimer = undefined;
    this.kill("SIGTERM");
    this.disposed = true;
    this.listeners.clear();
    if (!this.ptyExited) {
      this.disposalTimer = setTimeout(() => {
        this.disposalTimer = undefined;
        if (this.ptyExited) return;
        try { this.pty.kill("SIGKILL"); }
        catch (error) {
          log.warn("session.kill_failed", {
            sessionId: this.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }, Math.max(0, graceMs));
      this.disposalTimer.unref?.();
    }
  }

  /** Stop the PTY and wait for its process to exit before a same-ID session is resumed. */
  async disposeAndWait(graceMs = PTY_TERM_GRACE_MS, killWaitMs = 2_000): Promise<boolean> {
    clearTimeout(this.redrawTimer);
    this.redrawTimer = undefined;
    clearTimeout(this.disposalTimer);
    this.disposalTimer = undefined;
    if (!this.disposed) this.kill("SIGTERM");
    let exited = await this.waitForExit(graceMs);
    if (!exited) {
      try { this.pty.kill("SIGKILL"); } catch { /* The process may have exited while escalating. */ }
      exited = await this.waitForExit(killWaitMs);
    }
    this.disposed = true;
    this.listeners.clear();
    return exited;
  }

  private async waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.ptyExited || this._state === "exited" || this._state === "failed") return true;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.exitedPromise.then(() => true),
        new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  toSummary(): SessionSummary {
    return {
      id: this.id,
      provider: this.provider,
      ...(this.codexAccountId ? { codexAccountId: this.codexAccountId } : {}),
      title: this.title,
      state: this._state,
      cwd: this.cwd,
      projectCwd: this.projectCwd,
      projectId: this.projectId,
      ...(this.organizationId ? { organizationId: this.organizationId } : {}),
      worktreeId: this.worktreeId,
      branch: this.branch,
      gitUrl: this.gitUrl,
      cols: this._cols,
      rows: this._rows,
      createdAt: new Date(this.createdAt).toISOString(),
      startedAt: this._startedAt ? new Date(this._startedAt).toISOString() : null,
      endedAt: this._endedAt ? new Date(this._endedAt).toISOString() : null,
      exitCode: this._exitCode,
      signal: this._signal,
      pid: this.pid,
      seq: this._seq,
      bufferedBytes: this._bufferedBytes,
      droppedBytes: this._droppedBytes,
      resumeCount: this.resumeCount,
      sleepReason: null,
      model: this.model,
      effort: this.effort,
      modelDecision: this.modelDecision,
      role: this.role,
      botId: this.botId,
      permissionMode: this.permissionMode,
      parentSessionId: this.parentSessionId,
      ...(this.invokedBySessionId ? { invokedBySessionId: this.invokedBySessionId } : {}),
    };
  }
}
