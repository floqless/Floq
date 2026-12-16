import { randomBytes } from "node:crypto";
import { conflict, badRequest, notFound } from "./errors.js";
import { HANDOFF_MAX_CHARS, buildHandoffPayload, finalizeHandoff, reviewedHandoffPrompt } from "./handoff.js";
import { IdempotencyCache } from "./idempotency.js";
import type { ProviderId } from "./types.js";

export type TransferMode = "fresh" | "merge";
export interface TransferSource {
  sessionId: string;
  conversationId: string;
  provider: string;
  providerConversationId: string;
  startedAt: string;
  title: string;
  projectId: string | null;
  summary: string | null;
}
export interface TransferTarget {
  id: string;
  title: string;
  projectId: string | null;
  currentConversationId: string | null;
  busy: boolean;
  pendingPrompt: boolean;
}
export interface NewTransferAgent { provider: ProviderId; model?: string; role?: string; title?: string }
export interface TransferDependencies {
  source(userId: string, sessionId: string, conversationId: string): Promise<TransferSource>;
  target(userId: string, sessionId: string): Promise<TransferTarget | null>;
  create(userId: string, input: NewTransferAgent & { projectId: string; prompt: string }): Promise<{ id: string; title: string }>;
  writeHandoff(userId: string, name: string, text: string): Promise<string>;
  startFresh(userId: string, sessionId: string, prompt: string): Promise<unknown>;
  deliver(userId: string, sessionId: string, from: { id: string; title: string }, text: string): Promise<unknown>;
  hasPending(userId: string, sessionId: string): Promise<boolean>;
}
interface PreviewRecord {
  userId: string; sourceSessionId: string; sourceConversationId: string; targetSessionId: string | null;
  targetConversationId: string | null; mode: TransferMode; newAgent?: NewTransferAgent; projectId: string;
  sourceTitle: string; sourceProvider: string; sourceStartedAt: string; draft: string; expiresAt: number;
}

export function buildTransferDraft(source: Pick<TransferSource, "title" | "provider" | "startedAt" | "summary">): string {
  const date = new Date(source.startedAt).toISOString().slice(0, 10);
  return buildHandoffPayload([`Handed over from ${source.title} (${source.provider}), conversation started ${date}`, source.summary?.trim() || "No transcript summary was available. Continue from the reviewed handoff and inspect the project state."]);
}

/** A preview token is single-use, short-lived, and tied to both selected history rows. */
export class ConversationTransferService {
  private readonly previews = new Map<string, PreviewRecord>();
  private readonly idempotency = new IdempotencyCache<{ targetSessionId: string; receipt: { sourceSessionId: string; sourceConversationId: string; mode: TransferMode; deliveredAt: string } }>();
  private readonly locks = new Map<string, Promise<unknown>>();
  constructor(private readonly deps: TransferDependencies, private readonly now: () => number = Date.now) {}

  async preview(userId: string, sourceSessionId: string, sourceConversationId: string, input: { targetSessionId: string | null; mode: TransferMode; newAgent?: NewTransferAgent }) {
    if (input.mode !== "fresh" && input.mode !== "merge") throw badRequest("mode must be fresh or merge", "invalid_transfer");
    const source = await this.deps.source(userId, sourceSessionId, sourceConversationId);
    if (!source.projectId) throw conflict("Conversation transfer requires a registered project.", "transfer_project_required");
    let target: TransferTarget | null = null;
    if (input.targetSessionId === null) {
      if (input.mode !== "fresh") throw badRequest("A new agent only supports fresh transfer.", "invalid_transfer");
      if (!input.newAgent || !["claude", "codex", "opencode", "antigravity", "acp"].includes(input.newAgent.provider)) throw badRequest("newAgent.provider must be a supported agent provider.", "invalid_transfer");
    } else {
      if (input.newAgent) throw badRequest("newAgent is only valid when targetSessionId is null.", "invalid_transfer");
      target = await this.deps.target(userId, input.targetSessionId);
      if (!target) throw notFound("Target agent not found");
      if (target.projectId !== source.projectId) throw notFound("Target agent not found in this project");
      if (input.mode === "merge" && !target.currentConversationId) throw conflict("The target has no current conversation to merge into.", "invalid_transfer_mode");
      await this.assertIdle(userId, target);
    }
    const token = randomBytes(32).toString("base64url");
    const draft = buildTransferDraft(source);
    this.previews.set(token, {
      userId, sourceSessionId, sourceConversationId, targetSessionId: target?.id ?? null,
      targetConversationId: target?.currentConversationId ?? null, mode: input.mode,
      ...(input.newAgent ? { newAgent: { ...input.newAgent } } : {}), projectId: source.projectId,
      sourceTitle: source.title, sourceProvider: source.provider, sourceStartedAt: source.startedAt, draft, expiresAt: this.now() + 10 * 60_000,
    });
    return {
      modes: input.targetSessionId === null ? ["fresh"] as TransferMode[] : ["fresh", ...(target?.currentConversationId ? ["merge" as const] : [])],
      warnings: source.summary ? [] : ["No readable transcript or checkpoint was found; the draft contains only provenance and a request to inspect the project state."],
      draft, token,
    };
  }

  async transfer(userId: string, sourceSessionId: string, sourceConversationId: string, input: { token: string; text: string; mode: TransferMode; idempotencyKey: string }) {
    if (typeof input.token !== "string" || !input.token || typeof input.text !== "string" || !input.text.trim() || input.text.length > HANDOFF_MAX_CHARS) throw badRequest("token and reviewed text (up to 20000 characters) are required.", "invalid_transfer");
    if (input.mode !== "fresh" && input.mode !== "merge") throw badRequest("mode must be fresh or merge", "invalid_transfer");
    if (typeof input.idempotencyKey !== "string" || !/^[\w-]{16,128}$/.test(input.idempotencyKey)) throw badRequest("invalid idempotency key", "invalid_idempotency_key");
    const fingerprint = JSON.stringify({ sourceSessionId, sourceConversationId, token: input.token, text: input.text, mode: input.mode });
    try {
      return await this.idempotency.run(userId, input.idempotencyKey, fingerprint, async () => {
        const preview = this.previews.get(input.token);
        if (!preview || preview.userId !== userId || preview.expiresAt <= this.now() || preview.sourceSessionId !== sourceSessionId || preview.sourceConversationId !== sourceConversationId || preview.mode !== input.mode) {
          throw conflict("The transfer preview expired or changed. Preview it again.", "stale_transfer");
        }
        const source = await this.deps.source(userId, sourceSessionId, sourceConversationId);
        if (source.projectId !== preview.projectId) throw conflict("The source project changed. Preview the transfer again.", "stale_transfer");
        const provenance = `Handed over from ${preview.sourceTitle} (${preview.sourceProvider}), conversation started ${new Date(preview.sourceStartedAt).toISOString().slice(0, 10)}`;
        const reviewedText = input.text.trim();
        const deliveredText = finalizeHandoff(reviewedText.startsWith(provenance) ? reviewedText : `${provenance}\n\n${reviewedText}`);
        let targetSessionId: string;
        if (preview.targetSessionId === null) {
          const handoffPath = await this.deps.writeHandoff(userId, `transfer-${input.token.slice(0, 32)}.md`, deliveredText);
          const created = await this.deps.create(userId, { ...preview.newAgent!, projectId: preview.projectId, prompt: reviewedHandoffPrompt(handoffPath) });
          targetSessionId = created.id;
        } else {
          targetSessionId = preview.targetSessionId;
          await this.withTargetLock(targetSessionId, async () => {
            const target = await this.deps.target(userId, targetSessionId);
            if (!target || target.projectId !== preview.projectId || target.currentConversationId !== preview.targetConversationId) throw conflict("The transfer target changed. Preview the transfer again.", "stale_transfer");
            await this.assertIdle(userId, target);
            if (input.mode === "fresh") {
              const handoffPath = await this.deps.writeHandoff(userId, `transfer-${input.token.slice(0, 32)}.md`, deliveredText);
              await this.deps.startFresh(userId, targetSessionId, reviewedHandoffPrompt(handoffPath));
            } else {
              await this.deps.deliver(userId, targetSessionId, { id: sourceSessionId, title: preview.sourceTitle }, deliveredText);
            }
          });
        }
        this.previews.delete(input.token);
        return { targetSessionId, receipt: { sourceSessionId, sourceConversationId, mode: input.mode, deliveredAt: new Date(this.now()).toISOString() } };
      });
    } catch (error) {
      if (error instanceof Error && error.message === "idempotency key reused with different input") throw conflict(error.message, "idempotency_conflict");
      throw error;
    }
  }

  private async assertIdle(userId: string, target: TransferTarget): Promise<void> {
    if (target.busy || target.pendingPrompt || await this.deps.hasPending(userId, target.id)) throw conflict("The target agent is busy or has a pending prompt.", "session_busy");
  }

  private async withTargetLock<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const queued = previous.then(() => current);
    this.locks.set(id, queued);
    await previous;
    try { return await operation(); }
    finally { release(); if (this.locks.get(id) === queued) this.locks.delete(id); }
  }
}
