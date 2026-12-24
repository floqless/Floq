/** Optimistic saving of user settings, field by field. Pure and React free: runs under plain node tests. */

export interface SettingsSaver<S extends object> {
  /** Shows `update` at once, sends it, and settles only its own fields. Rejects when the save failed. */
  save(update: Partial<S>, current: S, send: () => Promise<S>, apply: (change: (now: S) => S) => void): Promise<void>;
}

/**
 * Saves can overlap. A reply is a snapshot of all settings and may be older than a change made since, so only the fields of its own save
 * are taken from it; and a failed save goes back to the last value the server confirmed, unless a newer save of that field is on its way.
 * `send` is called at once: the client's gate keeps every write in the order it was asked for, also those that do not come from here.
 */
export function createSettingsSaver<S extends object>(): SettingsSaver<S> {
  let saves = 0;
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
      try {
        const saved = await send();
        for (const field of fields) confirmed.set(field, saved[field]);
      } finally { settle(); }
    },
  };
}

/**
 * Every read and write of one client's settings goes through it. Writes are sent one after the other, in the order they were asked for, so a
 * slow older one can never land after a newer one (a Stop must win). A read does not return what the settings were before a change.
 */
export function createSettingsGate<S>() {
  let writes = 0;
  let last: Promise<unknown> = Promise.resolve();
  const pending = new Set<Promise<unknown>>();
  return {
    write(send: () => Promise<S>): Promise<S> {
      writes++;
      const sent = last.then(send);
      last = sent.catch(() => undefined);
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
