// Run: node --experimental-strip-types --test e2e/island-card.unit.mts
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseCard, chooseGroup, emptyHoldMs, ENDED_CARD_MS } from '../src/lib/island-card.ts';
import { deferEmptySnapshot, EMPTY_DEFER_MS, orderAttention, type IslandSnapshot } from '../src/lib/island-contract.ts';

type Item = { id: string; kind: string; createdAt: string };
const item = (kind: string) => (id: string, second = 1): Item => ({ id, kind, createdAt: `2026-01-01T00:00:0${second}Z` });
const approval = item('approval'), question = item('decision'), note = item('notification');

/** The island as island-root wires it: remembers the card it drew and, while open, makes it the choice. */
function island(...first: Item[]) {
  let queue = orderAttention(first), picked: string | undefined, held: Item | null = null, open = false, gone = false, endedSeen: string | null = null;
  const answered = new Set<string>();
  const draw = () => {
    const card = chooseCard({ items: queue.filter(i => !answered.has(i.id)), picked, held, open, gone, answered, endedSeen });
    held = card?.item ?? null;
    if (open && card && !card.ended) picked = card.item.id;
    return card && (card.ended ? `${card.item.id} ended` : card.item.id);
  };
  draw();
  return {
    open: () => { open = true; return draw(); }, close: () => { open = false; return draw(); },
    queue: (...items: Item[]) => { queue = orderAttention(items); return draw(); },
    replay: () => { gone = true; return draw(); },
    pick: (id: string) => { picked = id; return draw(); },
    seen: () => { endedSeen = held?.id ?? null; return draw(); },
    answer: (id: string) => { answered.add(id); return draw(); },
  };
}

test('an approval that arrives while a question is read does not replace it, though it ranks first', () => {
  const ui = island(question('q'));
  assert.equal(ui.open(), 'q');
  assert.equal(ui.queue(question('q'), approval('a')), 'q');
  assert.equal(ui.pick('a'), 'a', 'the user can move to it');
});

test('one answered elsewhere is shown as ended, then the next one comes', () => {
  const ui = island(approval('a', 1), approval('b', 2));
  assert.equal(ui.open(), 'a');
  assert.equal(ui.queue(approval('b', 2)), 'a ended');
  assert.equal(ui.queue(approval('b', 2), approval('c', 3)), 'a ended', 'also while others arrive');
  assert.equal(ui.seen(), 'b');
  assert.equal(ui.queue(approval('a', 1), approval('b', 2)), 'b', 'and it does not come back over the next one');
});

test('moving on from an ended one is possible at once', () => {
  const ui = island(approval('a', 1), approval('b', 2));
  ui.open(); ui.queue(approval('b', 2));
  assert.equal(ui.pick('b'), 'b');
});

test('a card answered here is not reported as ended', () => {
  const ui = island(approval('a', 1), approval('b', 2));
  ui.open();
  assert.equal(ui.answer('a'), 'b');
});

test('closed, the queue order decides, and nothing has to be explained', () => {
  const ui = island(question('q'));
  assert.equal(ui.queue(question('q'), approval('a')), 'a');
  assert.equal(ui.queue(question('q')), 'q');
  assert.equal(ui.open(), 'q');
});

test('a notification that leaves needs no explanation', () => {
  const ui = island(note('n', 2), note('m', 1));
  assert.equal(ui.open(), 'n');
  assert.equal(ui.queue(note('m', 1)), 'm');
});

test('the last request: the content kept on screen after the queue emptied is ended', () => {
  const ui = island(approval('a'));
  ui.open(); assert.equal(ui.replay(), 'a ended');
  const closed = island(approval('a')); closed.replay();
  assert.equal(closed.open(), 'a ended', 'also when it is opened only then');
  const snapshot = (items: Item[], connected = true) => ({ epoch: 'e', revision: 1, connected, busy: [], items }) as unknown as IslandSnapshot;
  const kept = deferEmptySnapshot(snapshot([approval('a')]), snapshot([]), null, 0).snapshot;
  assert.equal(kept.items.length, 1); assert.equal(kept.gone, true);
  assert.equal(deferEmptySnapshot(snapshot([approval('a')]), snapshot([], false), null, 0).snapshot.gone, undefined, 'a lost connection does not mean it ended');
  assert.equal(deferEmptySnapshot(kept, snapshot([]), 0, EMPTY_DEFER_MS).snapshot.gone, undefined);
});

test('the last request has its full time to say that it ended', () => {
  assert.ok(emptyHoldMs([note('n'), approval('a')]) > ENDED_CARD_MS);
  assert.equal(emptyHoldMs([note('n')]), EMPTY_DEFER_MS);
});

test('the main window sends nothing for a request that is only kept on screen, and the island does not report it as answered', () => {
  const read = (name: string) => readFileSync(new URL(`../src/components/island/${name}`, import.meta.url), 'utf8');
  const bridge = read('main-bridge.tsx');
  const refused = bridge.indexOf('latest.current.gone) { setError('), sent = bridge.indexOf('client.resolveApproval(');
  assert.ok(refused > 0 && refused < sent);
  assert.match(read('island-root.tsx'), /if \(!sawBusy\.current && \(snapshot\.gone \|\| [^\n]+\n[^\n]+\n\s+submitting\.current = null; pendingOutcome\.current = null; setSubmission\(null\);\n\s+return;/);
});

test('the open group stays, whatever arrives in the other', () => {
  const message = note('m'), request = approval('a');
  assert.equal(chooseGroup({ messages: [message], agent: [request] }, 'agent', true, 'm'), 'messages');
  assert.equal(chooseGroup({ messages: [message], agent: [request] }, 'agent', false, 'm'), 'agent');
  assert.equal(chooseGroup({ messages: [message], agent: [] }, 'agent', true, 'gone'), 'messages');
  assert.equal(chooseGroup({ messages: [], agent: [request] }, 'messages', false, undefined), 'agent');
});

test('the island asks the guard before any answer, and an ended card has no buttons', () => {
  const source = readFileSync(new URL('../src/components/island/island-root.tsx', import.meta.url), 'utf8');
  assert.match(source, /disabled \|\| ended \|\| !guard\.take\(intent\.id\)\) return;/);
  const card = source.slice(source.indexOf(': ended ? <div key='), source.indexOf('It was answered somewhere else, or it expired.'));
  assert.ok(card.length > 100); assert.doesNotMatch(card, /<button|onClick/);
});
