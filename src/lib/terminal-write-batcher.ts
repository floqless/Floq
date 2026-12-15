/**
 * Coalesces terminal output into one write per animation frame, keeping DEC 2026 synchronized-output
 * blocks (`\x1b[?2026h` .. `\x1b[?2026l`) atomic across websocket frames.
 *
 * A TUI repaint (OpenCode, Claude Code, Codex) arrives as many small websocket frames. Writing each one
 * separately (or flushing in the middle of a `2026h..2026l` block) can expose partial frames between
 * ticks or hit xterm's sync timeout. Holding an open `2026h` block until `2026l` arrives (bounded by a
 * size cap and timeout) ensures each repaint parses and renders as one complete frame.
 */
export interface WriteTarget {
    write(data: string, callback?: () => void): void;
}

export interface WriteBatcher {
    push(data: string): void;
    /** Write everything queued now, in order. */
    flush(): void;
    /** Drop everything queued (the terminal is being reset). */
    clear(): void;
    dispose(): void;
}

export interface BatcherOptions {
    raf?: (cb: () => void) => number;
    caf?: (id: number) => void;
    /** Flush at once beyond this many characters (outside an open DEC 2026 block). */
    maxChars?: number;
    /** Hard cap while inside an open DEC 2026 block so an unclosed BSU never stalls output. */
    maxSyncChars?: number;
    /** Flush anyway after this long, for hidden tabs (no rAF) or an unclosed DEC 2026 block. */
    maxDelayMs?: number;
}

const BSU = "\x1b[?2026h";
const ESU = "\x1b[?2026l";
const SYNC_MARKER_TAIL = 7; // BSU.length - 1 === ESU.length - 1

export function createWriteBatcher(target: () => WriteTarget | null | undefined, options: BatcherOptions = {}): WriteBatcher {
    const raf = options.raf ?? ((cb) => requestAnimationFrame(cb));
    const caf = options.caf ?? ((id) => cancelAnimationFrame(id));
    const maxChars = options.maxChars ?? 512 * 1024;
    const maxSyncChars = options.maxSyncChars ?? Math.max(maxChars, 2 * 1024 * 1024);
    const maxDelayMs = options.maxDelayMs ?? 250;
    let chunks: string[] = [];
    let size = 0;
    let frame: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inSync = false;
    let tail = "";
    let lastEsuChunkIdx = -1;
    let lastEsuOffset = 0;

    const cancel = () => {
        if (frame !== null) { caf(frame); frame = null; }
        clearTimeout(timer);
        timer = undefined;
    };
    const scheduleTimer = () => {
        if (timer === undefined) timer = setTimeout(flush, maxDelayMs);
    };
    const scheduleFrame = () => {
        if (frame === null) frame = raf(() => { frame = null; onFrame(); });
    };
    const flush = () => {
        cancel();
        if (!chunks.length) return;
        const data = chunks.length === 1 ? chunks[0] : chunks.join("");
        chunks = [];
        size = 0;
        inSync = false;
        tail = "";
        lastEsuChunkIdx = -1;
        lastEsuOffset = 0;
        target()?.write(data);
    };
    const flushCompletedSyncPrefix = () => {
        if (lastEsuChunkIdx < 0) return false;
        const head = chunks.slice(0, lastEsuChunkIdx);
        const pivot = chunks[lastEsuChunkIdx];
        if (lastEsuOffset > 0) head.push(pivot.slice(0, lastEsuOffset));
        const rest: string[] = [];
        if (lastEsuOffset < pivot.length) rest.push(pivot.slice(lastEsuOffset));
        for (let i = lastEsuChunkIdx + 1; i < chunks.length; i++) rest.push(chunks[i]);
        chunks = rest;
        size = 0;
        for (const c of chunks) size += c.length;
        lastEsuChunkIdx = -1;
        lastEsuOffset = 0;
        if (head.length) {
            const data = head.length === 1 ? head[0] : head.join("");
            target()?.write(data);
        }
        if (chunks.length) scheduleTimer();
        else {
            clearTimeout(timer);
            timer = undefined;
        }
        return true;
    };
    const onFrame = () => {
        if (!chunks.length) return;
        if (inSync) {
            // Flush any completed frames up to the last ESU, while keeping the open BSU.. tail buffered until ESU arrives.
            flushCompletedSyncPrefix();
            return;
        }
        flush();
    };
    const scanSync = (chunkIdx: number, data: string) => {
        const combined = tail + data;
        const tailLen = tail.length;
        let pos = 0;
        while (pos < combined.length) {
            const b = combined.indexOf(BSU, pos);
            const e = combined.indexOf(ESU, pos);
            if (b === -1 && e === -1) break;
            if (b !== -1 && (e === -1 || b < e)) {
                inSync = true;
                pos = b + BSU.length;
            } else {
                inSync = false;
                const end = e + ESU.length;
                if (end > tailLen) {
                    lastEsuChunkIdx = chunkIdx;
                    lastEsuOffset = end - tailLen;
                }
                pos = end;
            }
        }
        tail = combined.length > SYNC_MARKER_TAIL ? combined.slice(-SYNC_MARKER_TAIL) : combined;
    };

    return {
        push(data) {
            if (!data) return;
            const chunkIdx = chunks.length;
            chunks.push(data);
            size += data.length;
            scanSync(chunkIdx, data);
            if (size >= (inSync ? maxSyncChars : maxChars)) {
                if (inSync && flushCompletedSyncPrefix() && size < maxSyncChars) {
                    scheduleTimer();
                    return;
                }
                flush();
                return;
            }
            if (!inSync || lastEsuChunkIdx >= 0) scheduleFrame();
            scheduleTimer();
        },
        flush,
        clear() {
            cancel();
            chunks = [];
            size = 0;
            inSync = false;
            tail = "";
            lastEsuChunkIdx = -1;
            lastEsuOffset = 0;
        },
        dispose: flush,
    };
}
