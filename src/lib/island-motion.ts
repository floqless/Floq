// The island's morph: one clip-path carries size and corner radius together (see island.css); these are its shared numbers and pure helpers.
export const ISLAND_WIDTH = 440;
export const PILL_HEIGHT = 40;
/** Expand and collapse are mirrors on a spring without overshoot (island.css), the collapse a little quicker. */
export const ISLAND_EXPAND_MS = 420;
export const ISLAND_COLLAPSE_MS = 340;
/** A pill swells under the pointer this long before its card opens, so a pointer that only crosses it opens nothing. A click opens at once. */
export const ISLAND_HOVER_OPEN_MS = 140;
/** The pointer may graze the edge: the island collapses only after it stayed outside this long. */
export const ISLAND_LEAVE_GRACE_MS = 200;
/** The OS window shrinks only after the collapse finished (plus a frame or two of slack); it grows before an expansion. */
export const ISLAND_NATIVE_SHRINK_MS = ISLAND_COLLAPSE_MS + 60;
/** A pill that joins or leaves the pair. */
export const ISLAND_BUBBLE_MS = 320;

export type MotionPhase = 'collapsed' | 'expanding' | 'open' | 'collapsing';
/** The phase the shell is in `elapsedMs` after its last change of target. Reduced motion has no in-between phases. */
export function motionPhase(expanded: boolean, elapsedMs: number, reduced = false): MotionPhase {
  if (reduced) return expanded ? 'open' : 'collapsed';
  if (expanded) return elapsedMs >= ISLAND_EXPAND_MS ? 'open' : 'expanding';
  return elapsedMs >= ISLAND_COLLAPSE_MS ? 'collapsed' : 'collapsing';
}
/** Milliseconds until the phase after the current one (null = settled). */
export const phaseSettlesIn = (expanded: boolean, reduced = false): number | null => (reduced ? 0 : expanded ? ISLAND_EXPAND_MS : ISLAND_COLLAPSE_MS);
/** The shell keeps its full height until the collapse has finished: the clip does the shrinking, never the box. */
export const shellKeepsHeight = (phase: MotionPhase) => phase !== 'collapsed';

export type AttentionGroupName = 'messages' | 'agent';
export interface PillRect { x: number; w: number }
export interface PillGeometry {
  /** Width of the OS window while collapsed (the pills, centered). */
  windowWidth: number;
  /** Left edge (from the center) and width of each pill that is shown. */
  pills: Partial<Record<AttentionGroupName, PillRect>>;
  /** Insets of the selected pill inside the shell: the clip the shell collapses to. */
  insetLeft: number;
  insetRight: number;
}
export const SINGLE_PILL_WIDTH = 220;
export const MESSAGES_PILL_WIDTH = 200;
export const AGENT_PILL_WIDTH = 170;
export const PILL_GAP = 8;
/** Where each pill sits: one pill alone is centered; two sit side by side (messages left), the pair centered. */
export function pillGeometry(present: Record<AttentionGroupName, boolean>, selected: AttentionGroupName, shellWidth = ISLAND_WIDTH): PillGeometry {
  const pills: PillGeometry['pills'] = {};
  let windowWidth = SINGLE_PILL_WIDTH;
  if (present.messages && present.agent) {
    windowWidth = MESSAGES_PILL_WIDTH + PILL_GAP + AGENT_PILL_WIDTH;
    pills.messages = { x: -windowWidth / 2, w: MESSAGES_PILL_WIDTH };
    pills.agent = { x: -windowWidth / 2 + MESSAGES_PILL_WIDTH + PILL_GAP, w: AGENT_PILL_WIDTH };
  } else if (present.messages) pills.messages = { x: -SINGLE_PILL_WIDTH / 2, w: SINGLE_PILL_WIDTH };
  else pills.agent = { x: -SINGLE_PILL_WIDTH / 2, w: SINGLE_PILL_WIDTH };
  const rect = pills[selected] ?? pills.agent ?? pills.messages!;
  const insetLeft = shellWidth / 2 + rect.x;
  return { windowWidth, pills, insetLeft, insetRight: shellWidth - insetLeft - rect.w };
}
/** The pair that joins or leaves moves toward / away from the center: a pill that is gone is laid out as a lone pill. */
export const leavingPillRect = (): PillRect => ({ x: -SINGLE_PILL_WIDTH / 2, w: SINGLE_PILL_WIDTH });
