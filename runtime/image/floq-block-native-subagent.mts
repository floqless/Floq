#!/usr/bin/env node
// Claude Code PreToolUse hook (defence in depth behind the --disallowedTools deny rule): refuses the provider-native
// subagent tools ("Agent", formerly "Task") and tells the model how to recruit through Floq instead.
// Contract: tool payload as JSON on stdin; exit 2 + stderr = block and show stderr to the model; exit 0 = allow.
// Any parse problem allows the call: the deny rule is the hard layer, this one only improves the message.
import { readFileSync } from "node:fs";

export const NATIVE_SUBAGENT_TOOLS = new Set(["Agent", "Task"]);
export const BLOCK_MESSAGE =
  'Native subagents are disabled in Floq (they are invisible to the user and cannot be messaged). Recruit a visible Floq subagent instead: floq subagent recruit "Name" --task "self-contained task with paths and a done-criterion". Then use floq subagent list|ask|result|dismiss.';

/** A program that starts another with administrator rights. Windows may allow that without asking, so the user must be asked by Floq. */
const ELEVATES = /-verb?\s*[:=]?\s*["']?runas\b|\bverb\s*=\s*["']?runas\b|(?:^|[\s;&|("'\\/])(?:gsudo|runas|sudo)(?:\.exe)?["']?\s+\S/i;
export const ELEVATE_MESSAGE =
  'Administrator rights are given by the user in Floq, in every permission mode. Run instead: floq elevate "the PowerShell command that needs them" --why "short reason". Floq asks the user, runs it as administrator and prints its output.';

export function decide(input: string): { block: boolean; message: string } {
  try {
    const payload = JSON.parse(input) as { tool_name?: unknown; tool_input?: { command?: unknown } };
    if (typeof payload.tool_name === "string" && NATIVE_SUBAGENT_TOOLS.has(payload.tool_name)) return { block: true, message: BLOCK_MESSAGE };
    const command = payload.tool_input?.command;
    if ((payload.tool_name === "Bash" || payload.tool_name === "PowerShell") && typeof command === "string" && ELEVATES.test(command)) return { block: true, message: ELEVATE_MESSAGE };
  } catch { /* malformed input: allow */ }
  return { block: false, message: "" };
}

if (process.argv[1] && /floq-block-native-subagent\.m?[jt]s$/.test(process.argv[1])) {
  let input = "";
  try { input = readFileSync(0, "utf8"); } catch { /* no stdin: allow */ }
  const result = decide(input);
  if (result.block) {
    process.stderr.write(result.message + "\n");
    process.exit(2);
  }
}
