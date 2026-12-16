import type pg from 'pg';

export type InboxItem = {
  id: string; kind: 'agent-message' | 'decision' | 'approval' | 'notification'; title: string; body: string | null;
  createdAt: string; read: boolean; pending: boolean; sessionId: string | null; sessionTitle: string | null; /** Provider of the agent (also for agents no longer on the canvas), for its avatar badge. */ provider?: string | null;
  projectId: string | null; level: 'info' | 'success' | 'warning' | 'error' | null; category: string | null; refId: string;
};
type Row = Record<string, any>;
const iso = (v: unknown) => new Date(v as string | number | Date).toISOString();

/** Merges existing user-owned stores. Only progress/questions explicitly addressed to the user are surfaced as agent messages. */
export async function listInbox(pool: Pick<pg.Pool, 'query'>, userId: string, limit: number, before?: string): Promise<InboxItem[]> {
  const params: unknown[] = [userId];
  const timeFilter = (alias: string) => { if (!before) return ''; params.push(before); return ` AND ${alias}.created_at < $${params.length}`; };
  const [notifications, decisions, approvals, progress] = await Promise.all([
    pool.query(`SELECT n.*, (rs.read_at IS NOT NULL) AS inbox_read FROM agent_notifications n LEFT JOIN inbox_read_state rs ON rs.user_id=n.user_id AND rs.kind='notification' AND rs.ref_id=n.id WHERE n.user_id=$1 AND COALESCE(n.extra->'plugin'->>'id','') <> 'waha'${timeFilter('n')}`, params.slice(0, before ? 2 : 1)),
    pool.query(`SELECT d.*, s.title AS session_title, s.provider AS session_provider, (rs.read_at IS NOT NULL) AS inbox_read FROM agent_decisions d LEFT JOIN agent_sessions s ON s.id=d.requester_session_id LEFT JOIN inbox_read_state rs ON rs.user_id=d.user_id AND rs.kind='decision' AND rs.ref_id=d.id WHERE d.user_id=$1${timeFilter('d')}`, params.slice(0, before ? 2 : 1)),
    pool.query(`SELECT a.*, s.title AS session_title, s.provider AS session_provider, (rs.read_at IS NOT NULL) AS inbox_read FROM agent_approvals a LEFT JOIN agent_sessions s ON s.id=a.requester_session_id LEFT JOIN inbox_read_state rs ON rs.user_id=a.user_id AND rs.kind='approval' AND rs.ref_id=a.id WHERE a.user_id=$1${timeFilter('a')}`, params.slice(0, before ? 2 : 1)),
    pool.query(`SELECT p.*, s.title AS session_title, s.provider AS session_provider, s.project_id, (rs.read_at IS NOT NULL) AS inbox_read FROM agent_progress p JOIN agent_sessions s ON s.id=p.session_id LEFT JOIN inbox_read_state rs ON rs.user_id=p.user_id AND rs.kind='agent-message' AND rs.ref_id=p.seq::text WHERE p.user_id=$1 AND (p.kind='question' OR p.status IN ('blocked','done'))${timeFilter('p')}`, params.slice(0, before ? 2 : 1)),
  ]);
  const items: InboxItem[] = [];
  for (const r of notifications.rows as Row[]) items.push({ id: `n:${r.id}`, refId: r.id, kind: 'notification', title: r.title, body: r.body, createdAt: iso(r.created_at), read: !!r.read_at || !!r.inbox_read, pending: false, sessionId: r.session_id, sessionTitle: r.session_name, projectId: r.project_id, level: r.level, category: r.category });
  for (const r of decisions.rows as Row[]) items.push({ id: `d:${r.id}`, refId: r.id, kind: 'decision', title: r.questions?.[0]?.question ?? 'Agent needs a decision', body: null, createdAt: iso(r.created_at), read: !!r.inbox_read, pending: r.status === 'pending', sessionId: r.requester_session_id, sessionTitle: r.session_title ?? r.meta?.sessionName ?? null, projectId: r.requester_project_id, level: null, category: null });
  for (const r of approvals.rows as Row[]) items.push({ id: `a:${r.id}`, refId: r.id, kind: 'approval', title: r.action, body: r.detail || null, createdAt: iso(r.created_at), read: !!r.inbox_read, pending: r.status === 'pending', sessionId: r.requester_session_id, sessionTitle: r.session_title ?? r.meta?.requester?.name ?? null, projectId: r.requester_project_id, level: null, category: null });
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
