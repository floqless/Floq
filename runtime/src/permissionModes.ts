import type { ProviderId } from "./types.js";

/**
 * What an agent may do without asking, the same five names for every CLI. Flags checked against claude 2.1.355, codex 0.179,
 * opencode 1.19 and agy 1.5.32. Newer Claude Code and Antigravity start in their own auto mode when they are told nothing,
 * so every mode is always passed.
 */
export const PERMISSION_MODES = ["ask", "edits", "plan", "auto", "bypass"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

const SUPPORTED: Record<ProviderId, readonly PermissionMode[]> = {
  claude: ["ask", "edits", "plan", "auto", "bypass"],
  codex: ["ask", "edits", "auto", "bypass"],
  opencode: ["ask", "edits", "bypass"],
  antigravity: ["ask", "edits", "plan", "auto", "bypass"],
  acp: ["ask", "bypass"],
  shell: [],
};

export const isPermissionMode = (value: unknown): value is PermissionMode => typeof value === "string" && (PERMISSION_MODES as readonly string[]).includes(value);
export const supportsPermissionMode = (provider: ProviderId, mode: PermissionMode): boolean => SUPPORTED[provider].includes(mode);

type AutoApprove = { claudeAutoApprove?: boolean; codexAutoApprove?: boolean; opencodeAutoApprove?: boolean; antigravityAutoApprove?: boolean; acpAutoApprove?: boolean; permissionMode?: PermissionMode };

/** The chat's own mode, else the user's setting for this kind of agent. One the provider does not have becomes "ask", never more. */
export function permissionModeFor(provider: ProviderId, chosen: string | null | undefined, profile: AutoApprove): PermissionMode {
  if (isPermissionMode(chosen)) return supportsPermissionMode(provider, chosen) ? chosen : "ask";
  const auto = provider === "claude" ? profile.claudeAutoApprove : provider === "codex" ? profile.codexAutoApprove : provider === "opencode" ? profile.opencodeAutoApprove
    : provider === "antigravity" ? profile.antigravityAutoApprove : provider === "acp" ? profile.acpAutoApprove : false;
  return auto ? "bypass" : "ask";
}

/** An agent never gives a recruit more than it has: its own mode goes along, "bypass" only to the same kind of agent. */
export function inheritedPermissionMode(from: { provider: ProviderId; permission_mode?: string | null }, to: ProviderId): PermissionMode | null {
  const mode = from.permission_mode;
  return isPermissionMode(mode) && (mode !== "bypass" || from.provider === to) ? mode : null;
}

const FLAGS: Partial<Record<ProviderId, Partial<Record<PermissionMode, readonly string[]>>>> = {
  claude: {
    ask: ["--permission-mode", "manual"],
    edits: ["--permission-mode", "acceptEdits"],
    plan: ["--permission-mode", "plan"],
    auto: ["--permission-mode", "auto"],
    bypass: ["--dangerously-skip-permissions"],
  },
  codex: {
    ask: ["--sandbox", "read-only", "--ask-for-approval", "on-request"],
    edits: ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"],
    // What `--approve-for-me` sets, which a resumed conversation would not keep.
    auto: ["--sandbox", "workspace-write", "--ask-for-approval", "on-request", "-c", "approvals_reviewer=auto_review"],
    // Codex runs no hook of a project or skill until someone approves it in /hooks, and each agent has its own Codex home, so
    // that answer would be asked again for every agent. One that may run anything runs those too.
    bypass: ["--dangerously-bypass-approvals-and-sandbox", "--dangerously-bypass-hook-trust"],
  },
  // "ask" and "edits" are rules in its config (opencodePermissions).
  opencode: { bypass: ["--auto"] },
  // "ask" has no flag: it is agentMode in its settings (cliProviders.ts).
  antigravity: { edits: ["--mode", "accept-edits"], plan: ["--mode", "plan"], auto: ["--mode", "auto"], bypass: ["--dangerously-skip-permissions"] },
};

export function permissionArgs(provider: ProviderId, profile: AutoApprove): string[] {
  return [...(FLAGS[provider]?.[permissionModeFor(provider, profile.permissionMode, profile)] ?? [])];
}

/** OpenCode allows nearly everything unless its rules say otherwise. */
export function opencodePermissions(mode: PermissionMode): Record<string, string> {
  if (mode === "bypass") return {};
  return { edit: mode === "edits" ? "allow" : "ask", bash: "ask", webfetch: "ask", external_directory: "ask" };
}
