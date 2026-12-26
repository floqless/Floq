import { createHash, randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";

export type AgUiToken = { id: string; name: string; agentIds: string[] | null; createdAt: string; lastUsedAt: string | null };
const digest = (secret: string) => createHash("sha256").update(secret).digest("hex");
const show = (row: { id: string; name: string; agent_ids: string[] | null; created_at: Date | string; last_used_at: Date | string | null }): AgUiToken => ({ id: row.id, name: row.name, agentIds: row.agent_ids, createdAt: new Date(row.created_at).toISOString(), lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null });

export class AgUiTokens {
  constructor(private readonly pool: Pick<pg.Pool, "query">) {}
  async list(userId: string): Promise<AgUiToken[]> {
    const r = await this.pool.query("SELECT id, name, agent_ids, created_at, last_used_at FROM agui_tokens WHERE user_id=$1 AND revoked_at IS NULL ORDER BY created_at", [userId]);
    return r.rows.map((row) => show(row as Parameters<typeof show>[0]));
  }
  async create(userId: string, name: unknown, agentIds: unknown): Promise<{ token: AgUiToken; secret: string }> {
    if (typeof name !== "string" || !name.trim() || name.length > 80) throw Object.assign(new Error("name must be 1-80 characters"), { code: "bad_request", status: 400 });
    if (agentIds !== null && (!Array.isArray(agentIds) || agentIds.some((id) => typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)))) throw Object.assign(new Error("agentIds must be null or an array of agent UUIDs"), { code: "bad_request", status: 400 });
    if (agentIds && agentIds.length) {
      const found = await this.pool.query("SELECT id FROM agent_sessions WHERE user_id=$1 AND archived_at IS NULL AND provider <> 'shell' AND id = ANY($2::uuid[]) UNION SELECT id FROM floq_bots WHERE user_id=$1 AND id = ANY($2::uuid[])", [userId, agentIds]);
      if (found.rows.length !== new Set(agentIds).size) throw Object.assign(new Error("agentIds must belong to your agents"), { code: "bad_request", status: 400 });
    }
    const secret = "flq_agui_" + randomBytes(32).toString("base64url");
    const result = await this.pool.query("INSERT INTO agui_tokens (id,user_id,name,agent_ids,token_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id,name,agent_ids,created_at,last_used_at", [randomUUID(), userId, name.trim(), agentIds, digest(secret)]);
    return { token: show(result.rows[0] as Parameters<typeof show>[0]), secret };
  }
  async revoke(userId: string, id: string): Promise<boolean> {
    const r = await this.pool.query("UPDATE agui_tokens SET revoked_at=now() WHERE user_id=$1 AND id=$2 AND revoked_at IS NULL", [userId, id]);
    return (r.rowCount ?? 0) > 0;
  }
  async authenticate(authorization: string | undefined): Promise<{ userId: string; tokenId: string; agentIds: string[] | null } | null> {
    const match = /^Bearer (flq_agui_[A-Za-z0-9_-]{40,})$/.exec(authorization ?? "");
    if (!match) return null;
    const r = await this.pool.query("SELECT id,user_id,agent_ids FROM agui_tokens WHERE token_hash=$1 AND revoked_at IS NULL", [digest(match[1]!)]);
    const row = r.rows[0] as { id: string; user_id: string; agent_ids: string[] | null } | undefined;
    if (!row) return null;
    await this.pool.query("UPDATE agui_tokens SET last_used_at=now() WHERE id=$1", [row.id]);
    return { userId: row.user_id, tokenId: row.id, agentIds: row.agent_ids };
  }
}

export interface AgUiGrant { userId: string; agentIds: string[] | null }
type Db = Pick<pg.Pool, "query">;
const OWN = "user_id=$1 AND provider <> 'shell' AND archived_at IS NULL";

/** What a token may talk to: bots, then agents without a bot. A chat of a bot is listed by itself only when the token names it. */
export async function agUiAgents(db: Db, grant: AgUiGrant): Promise<{ id: string; name: string; provider: string; state: string }[]> {
  const all = grant.agentIds === null;
  const params = all ? [grant.userId] : [grant.userId, grant.agentIds];
  const bots = await db.query(`SELECT b.id, b.name, b.provider, COALESCE((SELECT s.state FROM agent_sessions s WHERE s.bot_id=b.id AND s.user_id=$1 AND s.archived_at IS NULL ORDER BY s.last_active_at DESC LIMIT 1), 'sleeping') AS state FROM floq_bots b WHERE b.user_id=$1${all ? "" : " AND b.id = ANY($2::uuid[])"} ORDER BY b.created_at`, params);
  const agents = await db.query(`SELECT id, title AS name, provider, state FROM agent_sessions WHERE ${OWN}${all ? " AND bot_id IS NULL" : " AND id = ANY($2::uuid[])"} ORDER BY last_active_at DESC`, params);
  return [...bots.rows, ...agents.rows].map((r) => ({ id: r.id, name: r.name, provider: r.provider, state: r.state }));
}

/** The agent session behind an address. A bot's address is its latest chat, so it stays valid when a chat is removed. */
export async function agUiTarget(db: Db, grant: AgUiGrant, id: string): Promise<{ status: "ok"; sessionId: string } | { status: "forbidden" | "missing" } | { status: "no-chat"; name: string }> {
  const session = (await db.query(`SELECT id, bot_id FROM agent_sessions WHERE ${OWN} AND id=$2`, [grant.userId, id])).rows[0] as { id: string; bot_id: string | null } | undefined;
  const may = (...ids: (string | null)[]) => grant.agentIds === null || ids.some((x) => x !== null && grant.agentIds!.includes(x));
  if (session) return may(session.id, session.bot_id) ? { status: "ok", sessionId: session.id } : { status: "forbidden" };
  const bot = (await db.query("SELECT id, name FROM floq_bots WHERE user_id=$1 AND id=$2", [grant.userId, id])).rows[0] as { id: string; name: string } | undefined;
  if (!bot) return { status: "missing" };
  if (!may(bot.id)) return { status: "forbidden" };
  const latest = (await db.query(`SELECT id FROM agent_sessions WHERE ${OWN} AND bot_id=$2 ORDER BY last_active_at DESC LIMIT 1`, [grant.userId, bot.id])).rows[0] as { id: string } | undefined;
  return latest ? { status: "ok", sessionId: latest.id } : { status: "no-chat", name: bot.name };
}

/** The events after RUN_STARTED (the server sends that one first): one assistant message, then RUN_FINISHED. AG-UI rejects an empty
 *  TEXT_MESSAGE_CONTENT delta, so an empty reply finishes the run without a message. */
export function agUiText(text: string, threadId: string, runId: string): Record<string, unknown>[] {
  const messageId = randomUUID();
  const message = text ? [
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
    { type: "TEXT_MESSAGE_END", messageId },
  ] : [];
  return [...message, { type: "RUN_FINISHED", threadId, runId }];
}
