import assert from 'node:assert/strict';
import test from 'node:test';
import { listInbox, markInboxRead } from '../src/inbox.ts';
import { LEGACY_WHATSAPP_PLUGIN_ID } from '../src/plugins/retired.ts';

test('inbox merges sources newest first and keeps read and pending state user scoped', async () => {
  const seen: unknown[][] = [];
  const pool = { async query(sql: string, params: unknown[] = []) {
    seen.push(params);
    if (sql.startsWith('INSERT INTO inbox_read_state')) return { rows: [], rowCount: 1 };
    const rows = sql.includes('agent_notifications') ? [{id:'n1',title:'Build',body:null,created_at:'2026-01-03T00:00:00Z',read_at:null,inbox_read:false,session_id:null,session_name:null,project_id:null,level:'success',category:'build'}]
      : sql.includes('agent_decisions') ? [{id:'d1',questions:[{question:'Choose'}],created_at:'2026-01-02T00:00:00Z',status:'pending',requester_session_id:'s1',session_title:'Agent',requester_project_id:null,inbox_read:false}]
      : sql.includes('agent_approvals') ? [{id:'a1',action:'Deploy',detail:'prod',created_at:'2026-01-04T00:00:00Z',status:'granted',requester_session_id:'s1',session_title:'Agent',requester_project_id:null,inbox_read:false}]
      : [{seq:'7',kind:'question',status:'blocked',message:'Help?',created_at:'2026-01-01T00:00:00Z',session_id:'s1',session_title:'Agent',project_id:null,inbox_read:false}];
    return { rows, rowCount: rows.length };
  }};
  const items = await listInbox(pool as never, 'u1', 100);
  assert.deepEqual(items.map(i => i.id), ['a:a1','n:n1','d:d1','m:7']);
  assert.equal(items.find(i => i.id === 'd:d1')?.pending, true);
  assert.equal(items.find(i => i.id === 'a:a1')?.pending, false);
  assert.equal(items.find(i => i.id === 'm:7')?.kind, 'agent-message');
  await markInboxRead(pool as never, 'u1', ['d:d1']);
  assert.deepEqual(seen.at(-1), ['u1','decision','d1']);
  await assert.rejects(() => markInboxRead(pool as never, 'u2', ['d:d1!']));
});

test('notifications an install still has from the removed WhatsApp plugin stay out of the inbox', async () => {
  let notifSql = '';
  const pool = { async query(sql: string) {
    if (sql.includes('agent_notifications')) notifSql = sql;
    return { rows: [], rowCount: 0 };
  }};
  await listInbox(pool as never, 'u1', 100);
  assert.match(notifSql, new RegExp(`extra->'plugin'->>'id'.*<> '${LEGACY_WHATSAPP_PLUGIN_ID}'`));
});
