import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import { badRequest } from './errors.js';
import { LEGACY_WHATSAPP_PLUGIN_ID } from './plugins/retired.js';

export type InboxItem = {
  id: string; kind: 'agent-message' | 'decision' | 'approval' | 'notification'; title: string; body: string | null;
  createdAt: string; read: boolean; pending: boolean; sessionId: string | null; sessionTitle: string | null; /** Provider of the agent (also for agents no longer on the canvas), for its avatar badge. */ provider?: string | null;
  projectId: string | null; level: 'info' | 'success' | 'warning' | 'error' | null; category: string | null; refId: string;
  /** How a decision or approval ended (or 'pending'). */ status?: string;
};
type Row = Record<string, any>;
/** The user said yes, and the agent let it lapse: to the user it was approved, not expired. */
const allowed = (r: Row) => r.status === 'expired' && r.valid_until != null;
const iso = (v: unknown) => new Date(v as string | number | Date).toISOString();

/** Merges existing user-owned stores. Only progress/questions explicitly addressed to the user are surfaced as agent messages. */
export async function listInbox(pool: Pick<pg.Pool, 'query'>, userId: string, limit: number, before?: string): Promise<InboxItem[]> {
  const params: unknown[] = [userId];
  const timeFilter = (alias: string) => { if (!before) return ''; params.push(before); return ` AND ${alias}.created_at < $${params.length}`; };
  const [notifications, decisions, approvals, progress] = await Promise.all([
    pool.query(`SELECT n.*, (rs.read_at IS NOT NULL) AS inbox_read FROM agent_notifications n LEFT JOIN inbox_read_state rs ON rs.user_id=n.user_id AND rs.kind='notification' AND rs.ref_id=n.id WHERE n.user_id=$1 AND COALESCE(n.extra->'plugin'->>'id','') <> '${LEGACY_WHATSAPP_PLUGIN_ID}'${timeFilter('n')}`, params.slice(0, before ? 2 : 1)),
    pool.query(`SELECT d.*, s.title AS session_title, s.provider AS session_provider, (rs.read_at IS NOT NULL) AS inbox_read FROM agent_decisions d LEFT JOIN agent_sessions s ON s.id=d.requester_session_id LEFT JOIN inbox_read_state rs ON rs.user_id=d.user_id AND rs.kind='decision' AND rs.ref_id=d.id WHERE d.user_id=$1${timeFilter('d')}`, params.slice(0, before ? 2 : 1)),
    pool.query(`SELECT a.*, s.title AS session_title, s.provider AS session_provider, (rs.read_at IS NOT NULL) AS inbox_read FROM agent_approvals a LEFT JOIN agent_sessions s ON s.id=a.requester_session_id LEFT JOIN inbox_read_state rs ON rs.user_id=a.user_id AND rs.kind='approval' AND rs.ref_id=a.id WHERE a.user_id=$1${timeFilter('a')}`, params.slice(0, before ? 2 : 1)),
    pool.query(`SELECT p.*, s.title AS session_title, s.provider AS session_provider, s.project_id, (rs.read_at IS NOT NULL) AS inbox_read FROM agent_progress p JOIN agent_sessions s ON s.id=p.session_id LEFT JOIN inbox_read_state rs ON rs.user_id=p.user_id AND rs.kind='agent-message' AND rs.ref_id=p.seq::text WHERE p.user_id=$1 AND (p.kind='question' OR p.status IN ('blocked','done'))${timeFilter('p')}`, params.slice(0, before ? 2 : 1)),
  ]);
  const items: InboxItem[] = [];
  for (const r of notifications.rows as Row[]) items.push({ id: `n:${r.id}`, refId: r.id, kind: 'notification', title: r.title, body: r.body, createdAt: iso(r.created_at), read: !!r.read_at || !!r.inbox_read, pending: false, sessionId: r.session_id, sessionTitle: r.session_name, projectId: r.project_id, level: r.level, category: r.category });
  for (const r of decisions.rows as Row[]) items.push({ id: `d:${r.id}`, refId: r.id, kind: 'decision', title: r.questions?.[0]?.question ?? 'Agent needs a decision', body: null, createdAt: iso(r.created_at), read: !!r.inbox_read, pending: r.status === 'pending', status: r.status, sessionId: r.requester_session_id, sessionTitle: r.session_title ?? r.meta?.sessionName ?? null, provider: r.session_provider ?? null, projectId: r.requester_project_id, level: null, category: null });
  for (const r of approvals.rows as Row[]) items.push({ id: `a:${r.id}`, refId: r.id, kind: 'approval', title: r.action, body: r.detail || null, createdAt: iso(r.created_at), read: !!r.inbox_read || String(r.meta?.resolvedVia ?? '').startsWith('mode:'), pending: r.status === 'pending', status: allowed(r) ? 'granted' : r.status, sessionId: r.requester_session_id, sessionTitle: r.session_title ?? r.meta?.requester?.name ?? null, provider: r.session_provider ?? null, projectId: r.requester_project_id, level: null, category: null });
  for (const r of progress.rows as Row[]) items.push({ id: `m:${r.seq}`, refId: String(r.seq), kind: 'agent-message', title: r.kind === 'question' ? 'Agent question' : `Agent ${r.status}`, body: r.message, createdAt: iso(r.created_at), read: !!r.inbox_read, pending: false, sessionId: r.session_id, sessionTitle: r.session_title, provider: r.session_provider ?? null, projectId: r.project_id, level: r.status === 'blocked' ? 'warning' : r.status === 'done' ? 'success' : null, category: 'agent' });
  return items.sort((a,b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).slice(0, Math.min(200, Math.max(1, limit)));
}

export async function markInboxRead(pool: Pick<pg.Pool, 'query'>, userId: string, ids: unknown): Promise<{ok:true}> {
  if (!Array.isArray(ids) || ids.length > 500 || ids.some((id) => typeof id !== 'string' || !/^[ndam]:[A-Za-z0-9_-]{1,128}$/.test(id))) throw new Error('ids must contain inbox item ids');
  const rows = ids.map((id) => { const i = id.indexOf(':'); return [id[0], id.slice(i + 1)]; });
  for (const [kind, ref] of rows) {
    if (kind === 'n') await pool.query('UPDATE agent_notifications SET read_at=COALESCE(read_at,now()) WHERE user_id=$1 AND id=$2', [userId, ref]);
    else await pool.query('INSERT INTO inbox_read_state(user_id,kind,ref_id) VALUES($1,$2,$3) ON CONFLICT(user_id,kind,ref_id) DO NOTHING', [userId, kind === 'd' ? 'decision' : kind === 'a' ? 'approval' : 'agent-message', ref]);
  }
  return {ok:true};
}

/** Persist a successfully delivered Inbox composer message for the authenticated user and owned session. */
export async function storeInboxComposerMessage(pool: Pick<pg.Pool, 'query'>, userId: string, sessionId: string, body: unknown) {
  if (typeof body !== 'string' || !body.trim() || body.length > 100_000) throw badRequest('text must be non-empty and at most 100000 characters');
  const id = randomUUID();
  const result = await pool.query('INSERT INTO inbox_composer_messages(id,user_id,session_id,body) VALUES($1,$2,$3,$4) RETURNING created_at', [id, userId, sessionId, body]);
  return { id, createdAt: iso(result.rows[0].created_at) };
}

/** A session-scoped chronological transcript assembled from durable runtime events. */
export async function listAgentChat(pool: Pick<pg.Pool, 'query'>, userId: string, sessionId: string, limit: number, before?: string) {
  const safeLimit = Math.min(200, Math.max(1, Number.isFinite(limit) ? Math.trunc(limit) : 100));
  const args: unknown[] = [userId, sessionId];
  let filter = '';
  if (before) { args.push(before); filter = ` AND created_at < $${args.length}`; }
  args.push(safeLimit);
  const result = await pool.query(`
    SELECT * FROM (
      SELECT 'progress' AS kind, p.seq::text AS id, p.created_at, p.message AS body, p.status AS status, p.kind AS event_kind, NULL::jsonb AS data, NULL::text AS direction
        FROM agent_progress p WHERE p.user_id=$1 AND p.session_id=$2
      UNION ALL
      SELECT 'decision', d.id, d.created_at, COALESCE(d.questions->0->>'question','Agent needs a decision'), d.status, 'decision', to_jsonb(d), 'agent'
        FROM agent_decisions d WHERE d.user_id=$1 AND d.requester_session_id=$2
      UNION ALL
      SELECT 'approval', a.id, a.created_at, a.action || CASE WHEN COALESCE(a.detail,'')='' THEN '' ELSE E'\\n' || a.detail END, CASE WHEN a.status='expired' AND a.valid_until IS NOT NULL THEN 'granted' ELSE a.status END, 'approval', to_jsonb(a), 'agent'
        FROM agent_approvals a WHERE a.user_id=$1 AND a.requester_session_id=$2
      UNION ALL
      SELECT 'message', i.id, i.created_at, i.body, NULL, 'agent-inbox', jsonb_build_object('fromId',i.from_session_id,'fromTitle',i.from_title), 'agent'
        FROM agent_inbox i WHERE i.user_id=$1 AND i.to_session_id=$2
      UNION ALL
      SELECT 'message', o.id, o.created_at, o.text, NULL, o.kind, jsonb_build_object('deliveryStatus', CASE WHEN o.delivered_at IS NOT NULL THEN 'delivered' WHEN o.expired_at IS NOT NULL THEN 'expired' ELSE 'queued' END), 'user'
        FROM agent_outbox o WHERE o.user_id=$1 AND o.to_session_id=$2 AND o.kind='message'
          AND NOT EXISTS (SELECT 1 FROM inbox_composer_messages c WHERE c.user_id=o.user_id AND c.session_id=o.to_session_id AND c.body=o.text AND c.created_at BETWEEN o.created_at AND o.created_at + interval '2 minutes')
      UNION ALL
      SELECT 'message', c.id, c.created_at, c.body, NULL, 'composer', NULL::jsonb, 'user'
        FROM inbox_composer_messages c WHERE c.user_id=$1 AND c.session_id=$2
    ) timeline WHERE true${filter} ORDER BY created_at DESC, id DESC LIMIT $${args.length}`, args);
  return result.rows.map((r: Row) => ({ id: `${r.kind}:${r.id}`, kind: r.kind, eventKind: r.event_kind, body: r.body, status: r.status, direction: r.direction, createdAt: iso(r.created_at), data: r.data })).reverse();
}
