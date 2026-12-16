const listeners = new Map<string, Set<(targetId: string) => void>>();
const pending = new Map<string, string[]>();

/** Navigate to a target project's canvas and queue its reveal for the canvas page. */
export function revealCanvasTarget(openCanvas: (projectId: string) => void, projectId: string | null, targetId: string) {
  if (!projectId) return;
  openCanvas(projectId);
  const subscribers = listeners.get(projectId);
  if (subscribers?.size) for (const reveal of subscribers) reveal(targetId);
  else pending.set(projectId, [...(pending.get(projectId) ?? []), targetId]);
}

export function subscribeCanvasReveal(projectId: string, reveal: (targetId: string) => void) {
  const subscribers = listeners.get(projectId) ?? new Set();
  subscribers.add(reveal);
  listeners.set(projectId, subscribers);
  for (const targetId of pending.get(projectId) ?? []) reveal(targetId);
  pending.delete(projectId);
  return () => {
    subscribers.delete(reveal);
    if (!subscribers.size) listeners.delete(projectId);
  };
}
