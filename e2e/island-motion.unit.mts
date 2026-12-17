// Run: node --experimental-strip-types --test e2e/island-motion.unit.mts  (grouping, pill geometry and the collapse/expand timing; pure functions)
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupAttentionItems } from '../src/lib/island-contract.ts';
import { createIslandLayoutController, ISLAND_MORPH_MS } from '../src/lib/island-layout.ts';
import { ISLAND_COLLAPSE_MS, ISLAND_EXPAND_MS, ISLAND_LEAVE_GRACE_MS, ISLAND_NATIVE_SHRINK_MS, MESSAGES_PILL_WIDTH, AGENT_PILL_WIDTH, PILL_GAP, SINGLE_PILL_WIDTH, ISLAND_WIDTH, motionPhase, phaseSettlesIn, pillGeometry, shellKeepsHeight } from '../src/lib/island-motion.ts';

const note = (id: string, plugin?: object) => ({ kind: 'notification', id, createdAt: 'x', notification: { id, plugin } }) as any;
const approval = (id: string) => ({ kind: 'approval', id, createdAt: 'x', approval: {} }) as any;
const decision = (id: string) => ({ kind: 'decision', id, createdAt: 'x', decision: {} }) as any;

test('grouping: plugin messages are one group, everything else (approvals, decisions, plain notifications) the other; order is kept', () => {
  const g = groupAttentionItems([approval('a'), note('m1', { id: 'waha' }), decision('d'), note('n1'), note('m2', { id: 'waha' })]);
  assert.deepEqual(g.messages.map(i => i.id), ['m1', 'm2']);
  assert.deepEqual(g.agent.map(i => i.id), ['a', 'd', 'n1']);
  assert.deepEqual(groupAttentionItems([]), { messages: [], agent: [] });
});

test('pill geometry: one pill is centered at 220px, two pills sit side by side as a centered pair', () => {
  const one = pillGeometry({ messages: false, agent: true }, 'agent');
  assert.equal(one.windowWidth, SINGLE_PILL_WIDTH);
  assert.deepEqual(one.pills.agent, { x: -110, w: 220 });
  assert.equal(one.pills.messages, undefined);
  assert.equal(one.insetLeft, 110); assert.equal(one.insetRight, 110);
  const two = pillGeometry({ messages: true, agent: true }, 'messages');
  assert.equal(two.windowWidth, MESSAGES_PILL_WIDTH + PILL_GAP + AGENT_PILL_WIDTH);
  const m = two.pills.messages!, a = two.pills.agent!;
  assert.equal(m.x, -two.windowWidth / 2);
  assert.equal(a.x, m.x + m.w + PILL_GAP);
  assert.equal(a.x + a.w, two.windowWidth / 2, 'the pair is centered');
  assert.ok(two.windowWidth <= ISLAND_WIDTH);
});

test('the shell collapses to the selected pill: insets match its rect, and both sides add up to the shell width', () => {
  for (const selected of ['messages', 'agent'] as const) {
    const g = pillGeometry({ messages: true, agent: true }, selected);
    const rect = g.pills[selected]!;
    assert.equal(g.insetLeft, ISLAND_WIDTH / 2 + rect.x);
    assert.equal(g.insetLeft + rect.w + g.insetRight, ISLAND_WIDTH);
  }
  // A selection that is not shown falls back to the pill that is.
  const g = pillGeometry({ messages: true, agent: false }, 'agent');
  assert.equal(g.insetLeft, 110);
});

test('timing: expand and collapse are mirrors with ease-out durations; the OS window shrinks only after the collapse', () => {
  assert.ok(ISLAND_COLLAPSE_MS >= 280 && ISLAND_COLLAPSE_MS <= 340 && ISLAND_EXPAND_MS >= 280 && ISLAND_EXPAND_MS <= 360);
  assert.ok(ISLAND_LEAVE_GRACE_MS >= 150 && ISLAND_LEAVE_GRACE_MS <= 250);
  assert.ok(ISLAND_NATIVE_SHRINK_MS > ISLAND_COLLAPSE_MS, 'native shrink waits for the CSS to finish');
  assert.equal(ISLAND_MORPH_MS, ISLAND_NATIVE_SHRINK_MS);
});

test('phase machine: collapsing keeps the box until it settles; expanding settles into open; reduced motion skips the in-betweens', () => {
  assert.equal(motionPhase(false, 0), 'collapsing');
  assert.equal(motionPhase(false, ISLAND_COLLAPSE_MS - 1), 'collapsing');
  assert.equal(motionPhase(false, ISLAND_COLLAPSE_MS), 'collapsed');
  assert.equal(motionPhase(true, 0), 'expanding');
  assert.equal(motionPhase(true, ISLAND_EXPAND_MS - 1), 'expanding');
  assert.equal(motionPhase(true, ISLAND_EXPAND_MS), 'open');
  assert.equal(motionPhase(true, 0, true), 'open');
  assert.equal(motionPhase(false, 0, true), 'collapsed');
  assert.equal(shellKeepsHeight('collapsing'), true);
  assert.equal(shellKeepsHeight('expanding'), true);
  assert.equal(shellKeepsHeight('collapsed'), false);
  assert.equal(phaseSettlesIn(true), ISLAND_EXPAND_MS);
  assert.equal(phaseSettlesIn(false), ISLAND_COLLAPSE_MS);
  assert.equal(phaseSettlesIn(false, true), 0);
});

function harness() {
  let now = 0; const jobs: any[] = []; const applied: any[] = [];
  const clock = { set: (job: () => void, delay: number) => { const j = { job, at: now + delay }; jobs.push(j); return j as any; }, clear: (j: any) => { j.dead = true; } };
  const advance = (ms: number) => { now += ms; for (const j of jobs) if (!j.dead && !j.done && j.at <= now) { j.done = true; j.job(); } };
  return { c: createIslandLayoutController(l => { applied.push(l); }, clock), applied, advance };
}

test('layout controller: collapse shrinks the window only after the morph; hover again mid-collapse issues no native call', () => {
  const { c, applied, advance } = harness();
  c.request({ expanded: true, height: 300, pinned: false, collapsedWidth: 378 });
  assert.equal(applied.length, 1, 'growth is immediate (before the expansion)');
  c.request({ expanded: false, height: 40, pinned: false, collapsedWidth: 378 });
  advance(ISLAND_COLLAPSE_MS);
  assert.equal(applied.length, 1, 'the CSS finished but the window has not shrunk yet (slack)');
  c.request({ expanded: true, height: 300, pinned: false, collapsedWidth: 378 });
  advance(2000);
  assert.equal(applied.length, 1, 'reversed: the window never shrank');
  c.request({ expanded: false, height: 40, pinned: false, collapsedWidth: 378 });
  advance(ISLAND_NATIVE_SHRINK_MS);
  assert.deepEqual(applied.at(-1), { expanded: false, height: 40, pinned: false, collapsedWidth: 378 });
});

test('layout controller: a second pill widens the window at once, losing one narrows it after the pills closed up', () => {
  const { c, applied, advance } = harness();
  c.request({ expanded: false, height: 40, pinned: false, collapsedWidth: 220 });
  c.request({ expanded: false, height: 40, pinned: false, collapsedWidth: 378 });
  assert.equal(applied.at(-1).collapsedWidth, 378, 'wider first: the new pill has room to appear');
  const n = applied.length;
  c.request({ expanded: false, height: 40, pinned: false, collapsedWidth: 220 });
  assert.equal(applied.length, n, 'narrower waits');
  advance(ISLAND_NATIVE_SHRINK_MS);
  assert.equal(applied.at(-1).collapsedWidth, 220);
});
