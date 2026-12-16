import assert from 'node:assert/strict';
import test from 'node:test';
import { listAgentChat, storeInboxComposerMessage } from '../src/inbox.ts';

test('agent chat query merges timeline events, pages before a timestamp, and returns oldest first', async () => {
  let sql = '';
  let params: unknown[] = [];
  const pool = { async query(q: string, p: unknown[]) {
    sql = q; params = p;
    return { rows: [
      { kind: 'message', id: 'out1', created_at: '2026-01-03T00:00:00Z', body: 'sent', status: null, event_kind: 'message', data: { deliveryStatus: 'delivered' }, direction: 'user' },
      { kind: 'progress', id: '4', created_at: '2026-01-01T00:00:00Z', body: 'started', status: 'working', event_kind: 'progress', data: null, direction: null },
    ] };
  }};
  const messages = await listAgentChat(pool as never, 'u1', 's1', 300, '2026-01-04T00:00:00Z');
  assert.deepEqual(messages.map((m: {id:string}) => m.id), ['progress:4', 'message:out1']);
  assert.match(sql, /agent_decisions/);
  assert.match(sql, /agent_approvals/);
  assert.match(sql, /agent_inbox/);
  assert.match(sql, /agent_outbox/);
  assert.match(sql, /created_at < \$3/);
  assert.deepEqual(params, ['u1', 's1', '2026-01-04T00:00:00Z', 200]);
  assert.equal((messages[1] as {direction:string}).direction, 'user');
});

test('agent chat clamps invalid and oversized limits', async () => {
  let params: unknown[] = [];
  const pool = { async query(_q: string, p: unknown[]) { params = p; return { rows: [] }; } };
  await listAgentChat(pool as never, 'u1', 's1', -5);
  assert.equal(params.at(-1), 1);
  await listAgentChat(pool as never, 'u1', 's1', 900);
  assert.equal(params.at(-1), 200);
});

test('Inbox composer persistence stores exact text scoped to its user and session', async () => {
  let insert: { sql: string; params: unknown[] } | undefined;
  const pool = { async query(sql: string, params: unknown[]) {
    if (sql.includes('INSERT INTO inbox_composer_messages')) {
      insert = { sql, params };
      return { rows: [{ created_at: '2026-01-05T00:00:00Z' }] };
    }
    assert.match(sql, /inbox_composer_messages c/);
    assert.deepEqual(params, ['u1', 's1', 100]);
    return { rows: [{kind:'message',id:'composer-id',created_at:'2026-01-05T00:00:00Z',body:'hello\nagent',status:null,event_kind:'composer',data:null,direction:'user'}] };
  }};
  const stored = await storeInboxComposerMessage(pool as never, 'u1', 's1', 'hello\nagent');
  assert.match(stored.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(insert?.params.slice(1), ['u1', 's1', 'hello\nagent']);
  const timeline = await listAgentChat(pool as never, 'u1', 's1', 100);
  assert.deepEqual(timeline[0], {id:'message:composer-id',kind:'message',eventKind:'composer',body:'hello\nagent',status:null,direction:'user',createdAt:'2026-01-05T00:00:00.000Z',data:null});
});

test('Inbox composer persistence rejects empty or oversized text', async () => {
  const pool = { async query() { throw new Error('must not write'); } };
  await assert.rejects(() => storeInboxComposerMessage(pool as never, 'u1', 's1', '  '), /text must be non-empty/);
  await assert.rejects(() => storeInboxComposerMessage(pool as never, 'u1', 's1', 'x'.repeat(100_001)), /at most 100000/);
});
