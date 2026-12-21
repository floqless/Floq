import test from 'node:test';
import assert from 'node:assert/strict';

const data = new Map();
globalThis.localStorage = {
  get length() { return data.size; },
  key: (i) => [...data.keys()][i] ?? null,
  getItem: (k) => (data.has(k) ? data.get(k) : null),
  setItem: (k, v) => { data.set(k, String(v)); },
  removeItem: (k) => { data.delete(k); },
};
const { readStartup, writeStartup, clearStartup } = await import('../src/lib/runtime/startup-cache.ts');
const a = { baseUrl: 'https://rt.example', userId: 'u1' }, b = { baseUrl: 'https://rt.example', userId: 'u2' };

test('values round-trip per runtime and user', () => {
  writeStartup(a, 'projects:org1', [{ id: 'p1' }]);
  assert.deepEqual(readStartup(a, 'projects:org1'), [{ id: 'p1' }]);
  assert.equal(readStartup(b, 'projects:org1'), null);
  assert.equal(readStartup(null, 'x'), null);
});

test('an unchanged value is not written again, a changed one is', () => {
  let writes = 0; const set = localStorage.setItem; localStorage.setItem = (k, v) => { writes++; set(k, v); };
  writeStartup(a, 'sessions:org1', [1]); writeStartup(a, 'sessions:org1', [1]); writeStartup(a, 'sessions:org1', [1, 2]);
  localStorage.setItem = set;
  assert.equal(writes, 2);
});

test('a corrupt entry reads as nothing, a huge one is not kept', () => {
  localStorage.setItem('floq.startup.v1:https://rt.example|u1|bad', '{nope');
  assert.equal(readStartup(a, 'bad'), null);
  writeStartup(a, 'huge', 'x'.repeat(2_000_000));
  assert.equal(readStartup(a, 'huge'), null);
});

test('sign-out forgets one user only', () => {
  writeStartup(b, 'orgs', [1]);
  clearStartup(a);
  assert.equal(readStartup(a, 'projects:org1'), null);
  assert.deepEqual(readStartup(b, 'orgs'), [1]);
});
