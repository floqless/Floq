/**
 * Local mode helpers (no accounts, running on this computer).
 * Decided ONLY by what the runtime reports in its `capabilities` list, never by guessing from the URL.
 * Pure and React-free so it runs under plain Node unit tests.
 */
export const LOCAL_MODE_CAPABILITY = "local-mode";

/** Settings sections hidden in local mode (no accounts, organizations, or users). */
export const LOCAL_MODE_HIDDEN_SECTIONS: ReadonlySet<string> = new Set([
  "account",
  "organization",
  "users",
]);

/** Settings rows hidden in local mode (agents already use this computer's internet connection). */
export const LOCAL_MODE_HIDDEN_ROWS: ReadonlySet<string> = new Set([
  "browser-egress",
]);

/** Settings rows for an email account, hidden for the owner Floq created on this computer. */
export const LOCAL_OWNER_HIDDEN_ROWS: ReadonlySet<string> = new Set([
  "account-password",
  "account-signout",
]);

/** Shown when an old link targets a section that is hidden in local mode. */
export const LOCAL_MODE_NO_ACCOUNTS_NOTE = "Floq on this computer has no accounts.";

/** Note shown next to every "Connect to a server" entry point. */
export const CONNECT_TO_SERVER_NOTE = "A server has its own projects. Projects here stay here.";

/** Whether the connected runtime reports local mode. Never guesses from the address. */
export function isLocalMode(capabilities: readonly string[] | undefined | null): boolean {
  return Boolean(capabilities?.includes(LOCAL_MODE_CAPABILITY));
}

/** How vault unlock authenticates: the desktop asks the person on this computer to confirm, or the account password on a server. */
export function vaultUnlockMode(capabilities: readonly string[] | undefined | null, localOwner = false): "proof" | "password" {
  return localOwner || isLocalMode(capabilities) ? "proof" : "password";
}

/** Whether a settings section or row should be hidden in local mode. */
export function isHiddenInLocalMode(section: string, id?: string): boolean {
  if (LOCAL_MODE_HIDDEN_SECTIONS.has(section)) return true;
  if (id && LOCAL_MODE_HIDDEN_ROWS.has(id)) return true;
  return false;
}

/** Lifecycle states for the bundled local runtime. */
export type LocalRuntimeState = "starting" | "running" | "stopped" | "needs_repair";

export function describeLocalRuntimeState(state: LocalRuntimeState): { title: string; description: string } {
  switch (state) {
    case "starting":
      return {
        title: "Starting Floq on this computer…",
        description: "Wait a moment while the local runtime starts up.",
      };
    case "stopped":
      return {
        title: "Floq on this computer is stopped",
        description: "Start the local runtime to use your projects and agents here.",
      };
    case "needs_repair":
      return {
        title: "Floq on this computer needs repair",
        description: "The local runtime could not start cleanly. Repair it in Runtime settings, or connect to a server.",
      };
    case "running":
      return {
        title: "Run Floq on this computer: in use",
        description: "Your projects and agents run locally with no account required.",
      };
  }
}

export const LOCAL_FIRST_START_KEY = "floq.localFirstStart.done";

/** Vault names OpenCode reads model access from (it has no login). Names of Claude's and Codex's own keys are reserved. */
export const OPENCODE_KEYS = [
  { name: "OPENROUTER_API_KEY", label: "OpenRouter" },
  { name: "OPENCODE_API_KEY", label: "OpenCode Zen" },
] as const;

/** Whether the one-time first-start provider step should appear. */
export function shouldShowLocalFirstStart(params: {
  onThisComputer: boolean;
  hasProvider: boolean;
  dismissed: boolean;
}): boolean {
  return params.onThisComputer && !params.hasProvider && !params.dismissed;
}

/** Agreed Tauri command names and shapes for the bundled local host (owned by src-tauri). */
export const LOCAL_HOST_COMMANDS = {
  status: "local_host_status",
  install: "local_host_install",
  start: "local_host_start",
  stop: "local_host_stop",
  logs: "local_host_logs",
  session: "local_session",
  vaultProof: "local_vault_proof",
} as const;

export const LOCAL_HOST_PROGRESS_EVENT = "local-host-progress";

export interface LocalHostStatus {
  state: string;
  installed?: boolean;
  healthy?: boolean;
  url?: string;
  error?: string | null;
}

export interface LocalSession {
  url: string;
  token: string;
  expiresAt: string | number;
}

export interface LocalVaultProof {
  nonce: string;
  proof: string;
}

/**
 * Map a LocalHostStatus from the desktop host to the UI lifecycle state:
 * - stays "starting" until health proof succeeds
 * - "unhealthy" maps to "needs_repair" (repair/logs)
 */
export function localHostToRuntimeState(status: Pick<LocalHostStatus, "state" | "healthy">): LocalRuntimeState {
  const s = status.state.toLowerCase();
  if (s === "unhealthy" || s === "error" || s === "needs_repair" || s === "repair") return "needs_repair";
  if (s === "stopped" || s === "not_installed" || s === "missing") return "stopped";
  if (s === "running" && status.healthy === true) return "running";
  return "starting";
}
