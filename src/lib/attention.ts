import { useSyncExternalStore } from 'react';
import type { DecisionFrame, DecisionView } from './runtime/types';

let decisions: DecisionView[] = [];
let connected = false;
/** Whether the last look at the runtime's list worked; null before the first one. An empty list means nothing until this is true. */
let known: boolean | null = null;
const listeners = new Set<() => void>();
let state: { decisions: DecisionView[]; connected: boolean; known: boolean | null } = { decisions, connected, known };
function emit() { state = { decisions, connected, known }; listeners.forEach(f => f()); }
export function useAttentionState() { return useSyncExternalStore(subscribeAttention, () => state, () => state); }
export function subscribeAttention(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; }
export function setAttentionConnected(value: boolean) { connected = value; emit(); }
export function clearAttention() { decisions = []; connected = false; known = null; emit(); }
export function replaceDecisions(items: DecisionView[], skipped?: ReadonlySet<string>) {
  if (!skipped || skipped.size === 0) {
    decisions = items.filter(d => d.status === 'pending');
  } else {
    const kept = decisions.filter(d => skipped.has(d.id));
    const fromServer = items.filter(d => d.status === 'pending' && !skipped.has(d.id));
    decisions = [...fromServer, ...kept];
  }
  known = true;
  emit();
}
export function decisionsUnavailable() { known = false; emit(); }
/** Called when a question was asked, changed or answered, also from this window: a list asked for before it is out of date. */
let changed: (id?: string) => void = () => undefined;
export function onDecisionChange(f: (id?: string) => void) { changed = f; }
export function applyDecisionFrame(frame: DecisionFrame) {
  changed(frame.type === 'decision-resolved' ? frame.id : frame.decision.id);
  if (frame.type === 'decision-resolved') decisions = decisions.filter(d => d.id !== frame.id);
  else { decisions = decisions.filter(d => d.id !== frame.decision.id); if (frame.decision.status === 'pending') decisions.push(frame.decision); }
  emit();
}
