export function getOrCreateSession<T>(
  id: string,
  sessions: Map<string, T>,
  creating: Map<string, Promise<T>>,
  create: () => Promise<T>,
): Promise<T> {
  const existing = sessions.get(id);
  if (existing) return Promise.resolve(existing);
  let pending = creating.get(id);
  if (!pending) {
    pending = create();
    creating.set(id, pending);
    const creation = pending;
    void creation.then((value) => { sessions.set(id, value); }).finally(() => {
      if (creating.get(id) === creation) creating.delete(id);
    }).catch(() => undefined);
  }
  return pending;
}
