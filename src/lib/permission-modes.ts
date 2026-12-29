import type { PermissionModeId, ProviderId, UserSettings } from "./runtime/types.ts";

export interface PermissionChoice { id: PermissionModeId; label: string; hint: string; /** From the switches in Permissions: no prompts, but Floq still asks before a push or deploy. */ byDefault?: true }

/** What each kind of agent offers, the safest first. The same list as runtime/src/permissionModes.ts. */
const CHOICES: Partial<Record<ProviderId, PermissionChoice[]>> = {
  claude: [
    { id: "ask", label: "Ask first", hint: "Asks before it edits files or runs commands" },
    { id: "edits", label: "Accept edits", hint: "Edits files by itself, asks before most commands" },
    { id: "plan", label: "Plan only", hint: "Looks around and writes a plan first" },
    { id: "auto", label: "Auto", hint: "Works alone while Claude checks for risky actions. Floq asks before production" },
    { id: "bypass", label: "Bypass permissions", hint: "Never asks, not even before a push or deploy" },
  ],
  codex: [
    { id: "ask", label: "Ask first", hint: "Only reads by itself, asks for the rest" },
    { id: "edits", label: "Accept edits", hint: "Works inside the project folder, asks to leave it" },
    { id: "auto", label: "Auto", hint: "The same, and Codex reviews the requests. Floq asks before production" },
    { id: "bypass", label: "Full access (yolo)", hint: "No sandbox. Never asks, not even before a push or deploy" },
  ],
  opencode: [
    { id: "ask", label: "Ask first", hint: "Asks before it edits files or runs commands" },
    { id: "edits", label: "Accept edits", hint: "Edits files by itself, asks before commands" },
    { id: "bypass", label: "Bypass permissions", hint: "Never asks, not even before a push or deploy" },
  ],
  antigravity: [
    { id: "ask", label: "Ask first", hint: "Asks before it edits files or runs commands" },
    { id: "edits", label: "Accept edits", hint: "Edits files by itself, asks before commands" },
    { id: "plan", label: "Plan only", hint: "Writes a plan before it changes anything" },
    { id: "auto", label: "Auto", hint: "Runs safe commands alone. Floq asks before production" },
    { id: "bypass", label: "Bypass permissions", hint: "Never asks, not even before a push or deploy" },
  ],
  acp: [
    { id: "ask", label: "Ask first", hint: "The agent asks you" },
    { id: "bypass", label: "Bypass permissions", hint: "Allows everything, also a push or deploy" },
  ],
};
export const permissionChoices = (provider: ProviderId): PermissionChoice[] => CHOICES[provider] ?? [];

const allowed = (provider: ProviderId, s: UserSettings): boolean =>
  provider === "claude" ? s.claudeAutoApprove : provider === "codex" ? s.codexAutoApprove : provider === "opencode" ? s.opencodeAutoApprove ?? true
    : provider === "antigravity" ? s.antigravityAutoApprove ?? true : s.acpAutoApprove ?? false;

/** What a chat runs with: its own choice, else the setting. A choice its agent does not have counts as asking, as on the runtime. */
export function permissionOf(provider: ProviderId, chosen: string | null | undefined, settings: UserSettings): PermissionChoice | undefined {
  const all = permissionChoices(provider);
  const id = chosen ?? (allowed(provider, settings) ? "bypass" : "ask");
  const found = all.find((c) => c.id === id) ?? all[0];
  if (found?.id === "bypass" && !chosen && !settings.skipFloqApprovals) return { ...found, label: "Runs without asking", hint: "Floq still asks before a push or deploy", byDefault: true };
  return found;
}

/** The row on the Permissions page that sets what new chats of this kind start with. */
export const permissionRow = (provider: ProviderId) => `agents-${provider}-auto-approve`;

/** What the user agrees to, wherever bypass is turned on. */
export const bypassWarning = (who: string) => `${who} can then run any command and change any file within reach. Floq's own approvals are skipped too: pushes, merges, releases, deploys and deletions happen without asking you, also in production. Only commands that need administrator rights are still asked.`;
