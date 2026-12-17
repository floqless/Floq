import type { StatusGroup } from "./status-view";

export const statusSeenKey = (session: string) => `waha-status-seen:${session || "default"}`;

export function loadSeenStatusIds(session: string, storage?: Pick<Storage, "getItem">): Set<string> {
  try {
    const store = storage ?? localStorage;
    const ids: unknown = JSON.parse(store.getItem(statusSeenKey(session)) ?? "[]");
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  } catch { return new Set(); }
}

export function unseenStatusCount(groups: StatusGroup[], seen: Set<string>): number {
  return groups.reduce((count, group) => count + group.items.filter((item) => !seen.has(item.id)).length, 0);
}

export function saveSeenStatusIds(session: string, ids: Set<string>, storage?: Pick<Storage, "setItem">): void {
  try { (storage ?? localStorage).setItem(statusSeenKey(session), JSON.stringify([...ids].slice(-400))); } catch { /* private mode */ }
}
