import { spawnSync } from "node:child_process";
import type { RuntimeProfile } from "../settings.js";

export interface AcpAgent {
  id: string;
  label: string;
  command: string;
  args: string[];
  installed: boolean;
  builtin: boolean;
  supportsResume: boolean;
}

// Commands are included only when verified in the vendors' own documentation.
export const BUILTIN_ACP_AGENTS: readonly Omit<AcpAgent, "installed">[] = [
  { id: "copilot", label: "GitHub Copilot CLI", command: "copilot", args: ["--acp", "--stdio"], builtin: true, supportsResume: false },
  { id: "kimi", label: "Kimi Code CLI", command: "kimi", args: ["acp"], builtin: true, supportsResume: true },
  { id: "vibe", label: "Mistral Vibe", command: "vibe-acp", args: [], builtin: true, supportsResume: false },
];

export function acpAgents(profile: RuntimeProfile, env: NodeJS.ProcessEnv = process.env): AcpAgent[] {
  const custom = (profile.acpAgents ?? []).map((agent) => ({ ...agent, args: agent.args ?? [], builtin: false, supportsResume: false }));
  const all = [...BUILTIN_ACP_AGENTS, ...custom];
  return all.map((agent) => ({ ...agent, installed: commandExists(agent.command, env) }));
}

export function resolveAcpAgent(profile: RuntimeProfile, requested?: string | null, env?: NodeJS.ProcessEnv): AcpAgent {
  const agents = acpAgents(profile, env);
  const selected = requested ? agents.find((agent) => agent.id === requested) : agents.find((agent) => agent.installed);
  if (!selected) throw new Error(requested ? `Unknown ACP agent: ${requested}` : "No installed ACP agent is configured");
  return selected;
}

function commandExists(command: string, env: NodeJS.ProcessEnv): boolean {
  if (command.includes("/")) return spawnSync("test", ["-x", command], { env }).status === 0;
  return spawnSync("sh", ["-c", "command -v -- \"$1\" >/dev/null 2>&1", "sh", command], { env }).status === 0;
}
