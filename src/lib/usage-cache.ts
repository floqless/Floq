import { useSyncExternalStore } from "react";
import type { ProvidersUsage, ProvidersUsageAccounts } from "./runtime/types";

/** How long a usage reading counts as fresh. Readers inside this window share the cached value instead of refetching. */
export const USAGE_TTL_MS = 60_000;

export interface CachedState<T> {
  data: T | null;
  /** Epoch ms of the last successful fetch; 0 when never fetched. */
  fetchedAt: number;
  loading: boolean;
  error: unknown;
}

/** One app-wide cached request: stale-while-revalidate, one request in flight at a time, subscribers re-render on change. */
export class CachedResource<T> {
  private state: CachedState<T> = { data: null, fetchedAt: 0, loading: false, error: null };
  private inflight: Promise<T> | null = null;
  private readonly listeners = new Set<() => void>();

  private readonly fetcher: () => Promise<T>;
  private readonly ttl: number;
  private readonly now: () => number;

  constructor(fetcher: () => Promise<T>, ttl = USAGE_TTL_MS, now: () => number = Date.now) {
    this.fetcher = fetcher;
    this.ttl = ttl;
    this.now = now;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  get = () => this.state;

  isFresh() {
    return this.state.data !== null && this.now() - this.state.fetchedAt < this.ttl;
  }

  /** Resolves the cached value when fresh, otherwise fetches (sharing a request already in flight). force skips the freshness check. */
  load(force = false): Promise<T> {
    if (!force && this.isFresh()) return Promise.resolve(this.state.data as T);
    if (this.inflight) return this.inflight;
    this.set({ loading: true });
    const request: Promise<T> = this.fetcher().then(
      (data) => { if (this.inflight === request) this.inflight = null; this.set({ data, fetchedAt: this.now(), loading: false, error: null }); return data; },
      (error) => { if (this.inflight === request) this.inflight = null; this.set({ loading: false, error }); throw error; },
    );
    this.inflight = request;
    return request;
  }

  private set(patch: Partial<CachedState<T>>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

interface UsageClient {
  providersUsage: () => Promise<ProvidersUsage>;
  providersUsageAccounts: () => Promise<ProvidersUsageAccounts>;
}

export interface UsageCache {
  usage: CachedResource<ProvidersUsage>;
  accounts: CachedResource<ProvidersUsageAccounts>;
}

const caches = new WeakMap<object, UsageCache>();

/** The usage cache of one signed-in runtime client (a new client, e.g. after switching runtime, starts empty). */
export function usageCacheFor(client: UsageClient): UsageCache {
  let cache = caches.get(client);
  if (!cache) {
    cache = {
      usage: new CachedResource(() => client.providersUsage()),
      accounts: new CachedResource(() => client.providersUsageAccounts()),
    };
    caches.set(client, cache);
  }
  return cache;
}

const EMPTY: CachedState<never> = { data: null, fetchedAt: 0, loading: false, error: null };
const noop = () => () => {};

export function useCachedResource<T>(resource: CachedResource<T> | null): CachedState<T> {
  return useSyncExternalStore(resource ? resource.subscribe : noop, resource ? resource.get : () => EMPTY as CachedState<T>);
}
