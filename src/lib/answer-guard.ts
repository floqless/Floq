/**
 * Decides whether a click or key may answer the request on screen. Pure and React free: runs under plain node tests.
 *
 * A request can be replaced under the pointer: the one before it was answered, expired, or was answered on another device. A click or
 * key that was already on its way must not land on the new one, so nothing answers it until it has been on screen for a moment.
 */
export const ANSWER_GUARD_MS = 600;

export interface AnswerGuard {
  /** What is on screen now; null when nothing is. The same key again changes nothing. */
  show(key: string | null): void;
  /** True once per key, and only while that key is on screen and has been for ANSWER_GUARD_MS. The caller may then send the answer. */
  take(key: string): boolean;
  /** The answer failed: allow another try. */
  release(key: string): void;
}

export function createAnswerGuard(now: () => number = () => performance.now()): AnswerGuard {
  let shown: string | null = null;
  let since = 0;
  let taken = false;
  return {
    show(key) {
      if (key === shown) return;
      shown = key; since = now(); taken = false;
    },
    take(key) {
      if (taken || key !== shown || now() - since < ANSWER_GUARD_MS) return false;
      taken = true;
      return true;
    },
    release(key) { if (key === shown) taken = false; },
  };
}
