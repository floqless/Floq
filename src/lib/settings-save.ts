/** Optimistic saving of user settings, field by field. Pure and React free: runs under plain node tests. */

export interface SettingsSaver<S extends object> {
  /** Shows `update` at once, sends it, and settles only its own fields. Rejects when the save failed. */
  save(update: Partial<S>, current: S, send: () => Promise<S>, apply: (change: (now: S) => S) => void): Promise<void>;
}

/**
 * Saves can overlap. A reply is a snapshot of all settings and may be older than a change made since, so only the fields of its own save
 * are taken from it; and a failed save goes back to the last value the server confirmed, unless a newer save of that field is on its way.
 * Requests are sent one after the other, so the last change is also the last one the server sees.
 */
export function createSettingsSaver<S extends object>(): SettingsSaver<S> {
  let saves = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const newest = new Map<keyof S, number>();
  const confirmed = new Map<keyof S, S[keyof S]>();
  return {
    async save(update, current, send, apply) {
      const mine = ++saves;
      const fields = Object.keys(update) as (keyof S)[];
      for (const field of fields) {
        if (!newest.has(field)) confirmed.set(field, current[field]);
        newest.set(field, mine);
      }
      apply((now) => ({ ...now, ...update }));
      const settle = () => {
        const values: Partial<S> = {};
        for (const field of fields) {
          if (newest.get(field) !== mine) continue;
          values[field] = confirmed.get(field) as S[keyof S];
          newest.delete(field); confirmed.delete(field);
        }
        apply((now) => ({ ...now, ...values }));
      };
      const sent = queue.then(send);
      queue = sent.catch(() => undefined);
      try {
        const saved = await sent;
        for (const field of fields) confirmed.set(field, saved[field]);
      } finally { settle(); }
    },
  };
}

/** Keeps a read of the settings from returning what they were before a change: every read and write of one client goes through it. */
export function createSettingsGate<S>() {
  let writes = 0;
  const pending = new Set<Promise<unknown>>();
  return {
    write(send: () => Promise<S>): Promise<S> {
      writes++;
      const sent = send();
      const done: Promise<unknown> = sent.then(() => undefined, () => undefined).then(() => { pending.delete(done); });
      pending.add(done);
      return sent;
    },
    /** Waits for writes on their way, and reads again when one started meanwhile. */
    async read(get: () => Promise<S>): Promise<S> {
      for (;;) {
        while (pending.size) await Promise.all(pending);
        const before = writes;
        const value = await get();
        if (writes === before) return value;
      }
    },
  };
}
