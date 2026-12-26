export type UserRole = "admin" | "member";
export type UpdateTarget = "runtime" | "claude" | "codex";

export interface AdminUser { id: string; name: string; email: string; role: UserRole; createdAt: string; lastActiveAt: string | null }

export interface UpdateLast {
  at: string;
  ok: boolean;
  from: string | null;
  to: string | null;
  message: string;
  automatic: boolean;
}

export interface UpdateItem {
  target: UpdateTarget;
  current: string | null;
  latest: string | null;
  updateAvailable: boolean;
  source: string;
  error?: string;
  last?: UpdateLast | null;
  inProgress?: boolean;
}

export interface UpdatesStatus {
  items: UpdateItem[];
  checkedAt: string;
  activeSessions: number;
  applying: UpdateTarget | null;
  cliAutoUpdate?: { enabled: boolean };
}
export interface UpdateResult { target: UpdateTarget; ok: boolean; restarting: boolean; log: string; activeSessions: number }
