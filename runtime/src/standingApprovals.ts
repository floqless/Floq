import type pg from "pg";
import { randomUUID } from "node:crypto";
import { badRequest, notFound } from "./errors.js";
import { cleanActionText, actionHash, normalizedAction, dangerTokens } from "./approvalText.js";

export interface StandingApprovalView {
  id: string; session: { id: string; name: string; projectId: string | null; projectName: string | null };
  includeSubagents: boolean; patterns: string[]; dangerousPatterns: string[]; note: string; maxUses: number | null; uses: number;
  createdAt: string; expiresAt: string; revokedAt: string | null; status: "active" | "expired" | "revoked" | "used_up"; lastUsedAt: string | null;
}
type Row = Record<string, any>;
const id = () => randomUUID();

/** Durable user-owned grants. Agent methods are intentionally read/match only. */
export class StandingApprovals {
  private readonly recentUses = new Map<string, number[]>();
  private readonly listeners = new Set<{ userId: string; fn: (frame: unknown) => void }>();
  constructor(private readonly pool: Pick<pg.Pool, "query">, private readonly now = Date.now) {}
  subscribe(userId: string, fn: (frame: unknown) => void): () => void { const x = { userId, fn }; this.listeners.add(x); return () => this.listeners.delete(x); }
  private emit(userId: string, frame: unknown): void { for (const x of this.listeners) if (x.userId === userId) { try { x.fn(frame); } catch { /* closed peer */ } } }

  private status(r: Row): StandingApprovalView["status"] {
    if (r.revoked_at) return "revoked";
    if (Date.parse(r.expires_at) <= this.now()) return "expired";
    if (r.max_uses != null && Number(r.uses) >= Number(r.max_uses)) return "used_up";
    return "active";
  }
  private async view(r: Row): Promise<StandingApprovalView> {
    const s = (await this.pool.query("SELECT id,title,project_id FROM agent_sessions WHERE id=$1", [r.session_id])).rows[0] as Row | undefined;
    return { id: r.id, session: { id: r.session_id, name: s?.title ?? "Unknown agent", projectId: s?.project_id ?? null, projectName: null }, includeSubagents: r.include_subagents,
      patterns: r.patterns, dangerousPatterns: r.patterns.filter((p: string) => dangerTokens(p).length > 0), note: r.note, maxUses: r.max_uses == null ? null : Number(r.max_uses), uses: Number(r.uses),
      createdAt: new Date(r.created_at).toISOString(), expiresAt: new Date(r.expires_at).toISOString(), revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
      status: this.status(r), lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null };
  }
  async list(userId: string): Promise<{ standingApprovals: StandingApprovalView[] }> {
    const rows = (await this.pool.query(`WITH chosen AS (
      SELECT a.* FROM agent_standing_approvals a WHERE user_id=$1 AND a.revoked_at IS NULL AND a.expires_at>now() AND (a.max_uses IS NULL OR a.uses<a.max_uses)
      UNION ALL SELECT e.* FROM agent_standing_approvals e WHERE user_id=$1 AND (e.revoked_at IS NOT NULL OR e.expires_at<=now() OR (e.max_uses IS NOT NULL AND e.uses>=e.max_uses))
        AND e.id IN (SELECT z.id FROM agent_standing_approvals z WHERE z.user_id=$1 AND (z.revoked_at IS NOT NULL OR z.expires_at<=now() OR (z.max_uses IS NOT NULL AND z.uses>=z.max_uses)) ORDER BY z.created_at DESC LIMIT 20)
    ) SELECT a.*, (SELECT max(u.created_at) FROM agent_standing_approval_uses u WHERE u.standing_id=a.id) last_used_at FROM chosen a
      ORDER BY (a.revoked_at IS NULL AND a.expires_at>now() AND (a.max_uses IS NULL OR a.uses<a.max_uses)) DESC, a.created_at DESC`, [userId])).rows as Row[];
    return { standingApprovals: await Promise.all(rows.map((r) => this.view(r))) };
  }
  async create(userId: string, input: { sessionId?: unknown; includeSubagents?: unknown; patterns?: unknown; expiresAt?: unknown; maxUses?: unknown; note?: unknown }): Promise<{ standingApproval: StandingApprovalView }> {
    const sessionId = input.sessionId;
    if (typeof sessionId !== "string") throw badRequest("sessionId must be a session UUID");
    const session = (await this.pool.query("SELECT id FROM agent_sessions WHERE id=$1 AND user_id=$2", [sessionId, userId])).rows[0];
    if (!session) throw notFound("That agent session was not found");
    if (input.includeSubagents !== undefined && typeof input.includeSubagents !== "boolean") throw badRequest("includeSubagents must be boolean");
    if (!Array.isArray(input.patterns) || input.patterns.length < 1 || input.patterns.length > 20) throw badRequest("patterns must contain 1 to 20 patterns");
    const patterns = input.patterns.map((p) => typeof p === "string" ? cleanActionText(p, 201) : "");
    if (patterns.some((p) => !p || p.length > 200)) throw badRequest("Each pattern must be 1 to 200 characters after cleaning");
    if (typeof input.expiresAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(input.expiresAt) || !Number.isFinite(Date.parse(input.expiresAt))) throw badRequest("expiresAt must be a valid ISO date");
    const expires = Date.parse(input.expiresAt); const n = this.now();
    if (expires <= n || expires > n + 24 * 60 * 60_000) throw badRequest("expiresAt must be in the future and no more than 24 hours away");
    const max = input.maxUses == null ? null : input.maxUses;
    if (max !== null && (!Number.isInteger(max) || Number(max) < 1 || Number(max) > 1000)) throw badRequest("maxUses must be between 1 and 1000");
    if (input.note !== undefined && typeof input.note !== "string") throw badRequest("note must be text");
    const note = typeof input.note === "string" ? cleanActionText(input.note, 500) : "";
    const sid = id();
    const r = (await this.pool.query(`INSERT INTO agent_standing_approvals(id,user_id,session_id,include_subagents,patterns,note,max_uses,expires_at)
      VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,to_timestamp($8/1000.0)) RETURNING *`, [sid, userId, sessionId, input.includeSubagents === true, JSON.stringify(patterns), note, max, expires])).rows[0] as Row;
    const standingApproval = await this.view(r); this.emit(userId, { type: "standing-approval-changed", standingApproval });
    return { standingApproval };
  }
  async revoke(userId: string, standingId: string): Promise<{ standingApproval: StandingApprovalView }> {
    const r = (await this.pool.query(`UPDATE agent_standing_approvals SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND user_id=$2 RETURNING *`, [standingId, userId])).rows[0] as Row | undefined;
    if (!r) throw notFound("Standing approval not found");
    const standingApproval = await this.view(r); this.emit(userId, { type: "standing-approval-changed", standingApproval });
    return { standingApproval };
  }
  async uses(userId: string, standingId: string): Promise<{ uses: { approvalId: string; sessionId: string; sessionName: string; action: string; pattern: string; at: string }[] }> {
    const ok = (await this.pool.query("SELECT id FROM agent_standing_approvals WHERE id=$1 AND user_id=$2", [standingId, userId])).rows[0];
    if (!ok) throw notFound("Standing approval not found");
    const rows = (await this.pool.query(`SELECT u.approval_id,u.session_id,s.title session_name,u.action,u.pattern,u.created_at FROM agent_standing_approval_uses u LEFT JOIN agent_sessions s ON s.id=u.session_id WHERE u.standing_id=$1 ORDER BY u.created_at DESC LIMIT 1000`, [standingId])).rows as Row[];
    return { uses: rows.map((r) => ({ approvalId: r.approval_id, sessionId: r.session_id, sessionName: r.session_name ?? "Unknown agent", action: r.action, pattern: r.pattern, at: new Date(r.created_at).toISOString() })) };
  }
  async forAgent(userId: string, sessionId: string): Promise<{ standingApprovals: { id: string; patterns: string[]; expiresAt: string; uses: number; maxUses: number | null }[] }> {
    const rows = (await this.pool.query("SELECT * FROM agent_standing_approvals WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now() AND (max_uses IS NULL OR uses<max_uses)", [userId])).rows as Row[];
    const standingApprovals = [];
    for (const row of rows) if (await this.covered(userId, row.session_id, row.include_subagents, sessionId)) standingApprovals.push({ id: row.id, patterns: row.patterns, expiresAt: new Date(row.expires_at).toISOString(), uses: Number(row.uses), maxUses: row.max_uses == null ? null : Number(row.max_uses) });
    return { standingApprovals };
  }
  private async covered(userId: string, root: string, include: boolean, target: string): Promise<boolean> {
    if (root === target) return true;
    if (!include) return false;
    const r = await this.pool.query(`WITH RECURSIVE descendants(id,parent_session_id) AS (
      SELECT id,parent_session_id FROM agent_sessions WHERE id=$1 AND user_id=$2
      UNION ALL SELECT s.id,s.parent_session_id FROM agent_sessions s JOIN descendants d ON s.parent_session_id=d.id WHERE s.user_id=$2
    ) SELECT 1 FROM descendants WHERE id=$3 LIMIT 1`, [root, userId, target]);
    return r.rows.length > 0;
  }
  async grant(userId: string, requesterId: string, targetId: string, action: string, approvalId: string): Promise<{ id: string; expiresAt: string; uses: number; maxUses: number | null; pattern: string } | null> {
    const rows = (await this.pool.query("SELECT * FROM agent_standing_approvals WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now() AND (max_uses IS NULL OR uses<max_uses) ORDER BY created_at", [userId])).rows as Row[];
    const normalized = normalizedAction(action); const dangers = dangerTokens(action);
    for (const row of rows) {
      if (!(await this.covered(userId, row.session_id, row.include_subagents, requesterId)) || !(await this.covered(userId, row.session_id, row.include_subagents, targetId))) continue;
      for (const pattern of row.patterns as string[]) {
        if (!standingPatternMatches(pattern, action)) continue;
        const now = this.now(); const recent = (this.recentUses.get(row.id) ?? []).filter((at) => now - at < 600_000);
        if (recent.length >= 30) continue;
        const bumped = (await this.pool.query(`UPDATE agent_standing_approvals SET uses=uses+1 WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>now() AND (max_uses IS NULL OR uses<max_uses) RETURNING uses,max_uses,expires_at`, [row.id,userId])).rows[0] as Row | undefined;
        if (!bumped) continue;
        recent.push(now); this.recentUses.set(row.id, recent);
        await this.pool.query("INSERT INTO agent_standing_approval_uses(standing_id,user_id,approval_id,session_id,action,pattern) VALUES($1,$2,$3,$4,$5,$6)", [row.id,userId,approvalId,targetId,action,pattern]);
        const updated = (await this.pool.query("SELECT a.*, (SELECT max(created_at) FROM agent_standing_approval_uses WHERE standing_id=a.id) last_used_at FROM agent_standing_approvals a WHERE id=$1", [row.id])).rows[0] as Row;
        this.emit(userId, { type: "standing-approval-changed", standingApproval: await this.view(updated) });
        return { id: row.id, expiresAt: new Date(bumped.expires_at).toISOString(), uses: Number(bumped.uses), maxUses: bumped.max_uses == null ? null : Number(bumped.max_uses), pattern };
      }
    }
    return null;
  }
}
/**
 * True when the action is covered by the pattern: anchored, case/space-normalized, `*` = one argument made of
 * characters that cannot chain or substitute shell commands, and every danger token in the action written literally
 * in the pattern (a wildcard never satisfies one).
 */
export function standingPatternMatches(pattern: string, action: string): boolean {
  const p = normalizedAction(pattern); const normalized = normalizedAction(action);
  const re = new RegExp("^" + p.split("*").map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\s;&|`$<>()'\\\\]+") + "$");
  if (!re.test(normalized)) return false;
  return dangerTokens(action).every((d) => patternHasLiteralDanger(p, d));
}

function patternHasLiteralDanger(pattern: string, token: string): boolean {
  const pieces = pattern.split("*");
  return pieces.some((piece) => dangerTokens(piece).includes(token) || (token === "+" && piece.includes("+")) || (token === ":" && piece.includes(":")));
}
