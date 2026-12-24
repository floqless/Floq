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

/** Shown when an old link targets a section that is hidden in local mode. */
export const LOCAL_MODE_NO_ACCOUNTS_NOTE = "Floq on this computer has no accounts.";

/** Note shown next to every "Connect to a server" entry point. */
export const CONNECT_TO_SERVER_NOTE = "A server has its own projects. Projects here stay here.";

/** Whether the connected runtime reports local mode. Never guesses from the address. */
export function isLocalMode(capabilities: readonly string[] | undefined | null): boolean {
  return Boolean(capabilities?.includes(LOCAL_MODE_CAPABILITY));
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

/** Whether the one-time local first-start provider prompt should appear. */
export function shouldShowLocalFirstStart(params: {
  localMode: boolean;
  hasProvider: boolean;
  dismissed: boolean;
}): boolean {
  return params.localMode && !params.hasProvider && !params.dismissed;
}
