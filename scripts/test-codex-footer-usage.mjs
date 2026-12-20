import test from 'node:test';
import assert from 'node:assert/strict';

const { codexUsageForAccount, codexAccountInUse } = await import('../src/lib/provider-usage.ts');
const primary = { connected: true, plan: 'Plus', windows: [{ id: 'w', label: '5h', usedPercent: 10, resetsAt: null }], fetchedAt: 'a' };
const usage = { claude: null, codex: primary };
const rows = [
  { provider: 'codex', id: 'primary', label: 'Main', plan: 'Plus', active: true, state: 'connected', windows: [], fetchedAt: null },
  { provider: 'codex', id: 'acc2', label: 'Work', plan: 'Pro', active: false, state: 'connected', windows: [{ id: 'w', label: '5h', usedPercent: 80, resetsAt: null }], fetchedAt: 'b' },
];

test('the footer keeps the primary Codex reading unless the agent runs on another login', () => {
  assert.equal(codexUsageForAccount(usage, rows, null), primary);
  assert.equal(codexUsageForAccount(usage, rows, 'primary'), primary);
  assert.equal(codexUsageForAccount(usage, null, 'acc2'), primary);
  assert.equal(codexUsageForAccount(usage, rows, 'missing'), primary);
});

test('an agent on another Codex login shows that login usage and label', () => {
  const shown = codexUsageForAccount(usage, rows, 'acc2');
  assert.equal(shown.windows[0].usedPercent, 80);
  assert.equal(shown.accountLabel, 'Work');
  assert.equal(shown.plan, 'Pro');
  assert.equal(shown.connected, true);
});

test('the meter follows the focused Codex agent, else the login most running Codex agents use', () => {
  const sessions = [
    { id: 'a', provider: 'codex', state: 'running', projectId: 'p', codexAccountId: 'acc2' },
    { id: 'b', provider: 'codex', state: 'running', projectId: 'p', codexAccountId: 'acc2' },
    { id: 'c', provider: 'codex', state: 'running', projectId: 'p', codexAccountId: null },
    { id: 'd', provider: 'codex', state: 'running', projectId: 'q', codexAccountId: 'acc3' },
    { id: 'e', provider: 'claude', state: 'running', projectId: 'p' },
  ];
  assert.equal(codexAccountInUse(sessions, 'c', 'p'), 'primary');
  assert.equal(codexAccountInUse(sessions, 'd', 'p'), 'acc3');
  assert.equal(codexAccountInUse(sessions, null, 'p'), 'acc2', 'nothing focused (canvas): most agents of the project');
  assert.equal(codexAccountInUse(sessions, 'e', 'q'), 'acc3', 'a focused non-Codex agent does not pin the meter');
  assert.equal(codexAccountInUse([], null, 'p'), null);
});
