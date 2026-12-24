/** Which card the island shows. Pure and React free: runs under plain node tests. */
import type { AttentionGroup } from './island-contract';

/** A request that ended elsewhere stays this long, without its buttons, before the next one takes its place. */
export const ENDED_CARD_MS = 2500;

interface Card { id: string; kind: string }
/** Something an agent waits for. A notification that goes away needs no explanation. */
const isRequest = (card: Card) => card.kind !== 'notification';

/** The group on screen. While the island is open it is the group of the card being read, whatever arrives in the other one. */
export function chooseGroup(groups: Record<AttentionGroup, readonly Card[]>, selected: AttentionGroup, open: boolean, heldId: string | undefined): AttentionGroup {
  if (open && heldId) for (const group of ['agent', 'messages'] as const) if (groups[group].some(i => i.id === heldId)) return group;
  if (groups[selected].length) return selected;
  return groups.agent.length ? 'agent' : 'messages';
}

/**
 * The card on screen. While the island is open only the user moves on from it: an arrival, whatever its rank, changes nothing. A request
 * that ended without an answer from here is still returned, as `ended`, until `endedSeen` names it. A card nobody has opened gives way to the first in the queue.
 */
export function chooseCard<T extends Card>({ items, picked, held, open, gone, answered, endedSeen }: {
  items: readonly T[];
  /** The card the user moved to. */
  picked: string | undefined;
  /** The card shown last. */
  held: T | null;
  open: boolean;
  /** The queue is already empty; `items` is only its last content, kept on screen for a moment. */
  gone: boolean;
  /** Answered in the island itself. */
  answered: ReadonlySet<string>;
  endedSeen: string | null;
}): { item: T; ended: boolean } | null {
  const live = (id: string | undefined) => items.find(i => i.id === id);
  const shown = (item: T) => ({ item, ended: gone && isRequest(item) });
  const chosen = live(picked) ?? (open ? live(held?.id) : undefined);
  if (chosen) return shown(chosen);
  if (open && held && isRequest(held) && !answered.has(held.id) && (endedSeen !== held.id || !items.length)) return { item: held, ended: true };
  return items.length ? shown(items[0]) : null;
}
