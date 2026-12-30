// Shared delivery used by the bottom composer and every node's message bar.
import { toast } from "sonner";
import { shellQuote, uploadTauriPath, type UploadItem } from "@/components/agents/upload-toast";
import { RuntimeError, type RuntimeClient } from "@/lib/runtime/client";
import { errorMessage } from "@/lib/runtime/store";
import type { SessionSummary } from "@/lib/runtime/types";

export interface Attachment extends UploadItem {
  id: string;
  previewUrl?: string;
}

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const CHUNK = 16_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Text plus the saved (shell-quoted) attachment paths, one per line. */
export function withPaths(text: string, paths: string[]): string {
  if (!paths.length) return text;
  return `${text.trimEnd()}${text.trim() ? "\n\n" : ""}Attached files:\n${paths.map(shellQuote).join("\n")}`;
}

/** Bracketed paste so a multi-line message is one input in the Claude/Codex TUI, then Enter to submit it. */
export async function deliverMessage(client: RuntimeClient, sessionId: string, text: string): Promise<void> {
  // A one-line slash command is typed as is (not pasted) so the CLI runs it as a command.
  const slashCommand = /^\/[\w:-]+(?: [^\r\n]*)?$/.test(text);
  if (!slashCommand) await client.sendInput(sessionId, PASTE_START);
  for (let i = 0; i < text.length; i += CHUNK) await client.sendInput(sessionId, text.slice(i, i + CHUNK));
  if (!slashCommand) await client.sendInput(sessionId, PASTE_END);
  await sleep(150);
  await client.sendInput(sessionId, "\r");
}

/** Attachments are saved inside the target session's own storage, so they upload per target. */
export async function uploadAttachments(
  client: RuntimeClient,
  sessionId: string,
  items: Attachment[],
  onProgress: (attachmentId: string, fraction: number) => void,
): Promise<string[]> {
  const paths: string[] = [];
  const controller = new AbortController();
  for (const item of items) {
    const report = (loaded: number, total?: number) => onProgress(item.id, Math.min(1, loaded / Math.max(1, total ?? item.size)));
    if (item.path) paths.push(await uploadTauriPath(client, sessionId, item, `composer-${item.id}-${sessionId}`, report, controller.signal));
    else if (item.blob) paths.push((await client.uploadSessionAttachmentStream(sessionId, item.blob, item.name, report)).path);
    onProgress(item.id, 1);
  }
  return paths;
}

export interface SendOptions {
  client: RuntimeClient;
  targets: SessionSummary[];
  text: string;
  attachments?: Attachment[];
  wake: (session: SessionSummary) => Promise<void>;
  getSession: (id: string) => SessionSummary | undefined;
  /** Fraction 0..1 per attachment, averaged over all targets. */
  onProgress?: (attachmentId: string, fraction: number) => void;
  /** An agent that does not run is started first; called when that begins. */
  onWake?: (session: SessionSummary) => void;
  /** Exact delivered body, including this target's uploaded file references. */
  onDelivered?: (sessionId: string, body: string) => void;
  /** The caller says itself what went wrong. */
  quiet?: boolean;
}
export interface SendResult { delivered: string[]; failed: { id: string; error: string }[] }

/** A slow computer can take minutes to bring an agent back; the user sees it wake meanwhile. */
const WAKE_LIMIT_MS = 4 * 60_000;
const isRuntimeError = (error: unknown, test: (e: RuntimeError) => boolean) => error instanceof RuntimeError && test(error);
const notRunning = (error: unknown) => isRuntimeError(error, (e) => e.status === 404 && /is not running/.test(e.message));
/** Ends by itself: it still stops or starts, waits for its turn, or the runtime was slow to answer. */
const passes = (error: unknown) => notRunning(error) || isRuntimeError(error, (e) => ["session_stopping", "session_busy", "session_not_ready", "timeout", "network"].includes(e.code) || (e.status >= 502 && e.status <= 504 && e.code.startsWith("http_")));

/** Starts an agent that sleeps and waits until it takes input. */
export async function wakeSession(client: Pick<RuntimeClient, "waitSessionReady">, session: SessionSummary, wake: SendOptions["wake"], getSession: SendOptions["getSession"], limitMs = WAKE_LIMIT_MS): Promise<void> {
  const end = Date.now() + limitMs;
  for (let pause = 500; ; pause = Math.min(4_000, pause * 2)) {
    try {
      await wake(session);
      await client.waitSessionReady(session.id);
      return;
    } catch (error) {
      if (!passes(error) || Date.now() + pause > end) throw error;
      if (notRunning(error) && getSession(session.id)?.state === "failed") throw new Error(`${session.title} stopped right after it started. Its terminal shows why.`);
      await sleep(pause);
    }
  }
}

/** Wake sleeping targets, upload attachments per target in parallel, then deliver. Failures are per target. */
export async function sendToTargets(options: SendOptions): Promise<SendResult> {
  const { client, targets, text, attachments = [], wake, getSession, onProgress, onWake, quiet } = options;
  const dormant = targets.filter((session) => session.state !== "running" && session.state !== "starting");
  const fractions = new Map<string, Map<string, number>>();
  const report = (targetId: string) => (attachmentId: string, fraction: number) => {
    const per = fractions.get(attachmentId) ?? new Map<string, number>();
    per.set(targetId, fraction);
    fractions.set(attachmentId, per);
    onProgress?.(attachmentId, [...per.values()].reduce((sum, value) => sum + value, 0) / Math.max(1, targets.length));
  };
  const results = await Promise.all(targets.map(async (session) => {
    try {
      const start = () => { onWake?.(session); return wakeSession(client, session, wake, getSession); };
      const deliver = async () => {
        const body = withPaths(text, await uploadAttachments(client, session.id, attachments, report(session.id)));
        await deliverMessage(client, session.id, body);
        options.onDelivered?.(session.id, body);
      };
      // Only a just-woken agent needs to finish its first paint; a running one takes typed input even mid-turn.
      if (dormant.some((item) => item.id === session.id)) await start();
      try { await deliver(); } catch (error) {
        // It fell asleep since the list was read. Nothing was typed yet: the first write already fails then.
        if (!notRunning(error)) throw error;
        await start();
        await deliver();
      }
      return { id: session.id, error: null as string | null };
    } catch (error) {
      if (!quiet) toast.error(`Could not send to ${session.title}`, { description: errorMessage(error) });
      return { id: session.id, error: errorMessage(error) };
    }
  }));
  return {
    delivered: results.filter((item) => !item.error).map((item) => item.id),
    failed: results.filter((item) => item.error).map((item) => ({ id: item.id, error: item.error as string })),
  };
}
