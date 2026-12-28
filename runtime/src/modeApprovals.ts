import { permissionModeFor } from "./permissionModes.js";
import type { ProviderId } from "./types.js";

/**
 * Which of Floq's own approvals (push, merge, deploy, ...) an agent's permission mode answers by itself.
 * "bypass": all of them. "auto": only those that clearly stay away from production. Every other mode asks the user.
 */
export type ApprovalMode = "bypass" | "auto";

export interface ModeAgent { provider: ProviderId; permission_mode?: string | null }
export interface ModeSettings {
  claudeAutoApprove?: boolean; codexAutoApprove?: boolean; opencodeAutoApprove?: boolean; antigravityAutoApprove?: boolean; acpAutoApprove?: boolean;
  skipFloqApprovals?: boolean;
}

/**
 * "Runs without asking" is what every new user starts with, so on its own it never skips Floq's approvals: that takes a chat
 * the user switched to bypass, or the setting for all of them. The app warns before both.
 */
export function approvalModeOf(agent: ModeAgent, settings: ModeSettings): ApprovalMode | null {
  const mode = permissionModeFor(agent.provider, agent.permission_mode, settings);
  if (mode === "auto") return "auto";
  return mode === "bypass" && (agent.permission_mode === "bypass" || settings.skipFloqApprovals === true) ? "bypass" : null;
}

/** The one that asks and the one that acts must both be allowed to: the stricter mode counts. */
export function strictestMode(modes: ReadonlyArray<ApprovalMode | null>): ApprovalMode | null {
  if (!modes.length || modes.includes(null)) return null;
  return modes.includes("auto") ? "auto" : "bypass";
}

export function modeAnswers(mode: ApprovalMode | null, action: string, detail = ""): boolean {
  return mode === "bypass" || (mode === "auto" && isNonProductionAction(action, detail));
}

/** Any of these anywhere, in the action or its detail, and the user is asked. */
const PRODUCTION = [
  /(?<![a-z])prod(?:u[cç][aã]o|uction|uctive)?(?![a-z])/i,
  /(?<![\w-])(?:main|master|trunk|live|stable|gh-pages)(?![\w/-])/i,
  /\b(?:default|protected)\s+branch/i,
  /(?<![a-z])(?:releas(?:e|es|ed|ing)|publish\w*|hotfix\w*|tags?|tagged|tagging|v\d+\.\d+)(?![a-z])/i,
  /\b(?:force|forced)\b|(?:^|\s)-\w*f\w*(?=\s|$)|\breset\s+--hard\b|\brm\s|\bsudo\b/i,
  /\b(?:customers?|clients?|payments?|billing|refund|charge|purchase|invoice|dns|domain|secrets?|credentials?|e-?mails?)\b/i,
];

const PUSH = /^(?:please\s+)?(?:git\s+)?push\s+(.+)$/i;
/** "to staging", "on the preview server", "--env=dev". Only a named environment counts, not "the staging build". */
const TEST_ENVIRONMENT = /(?:\b(?:to|into|on|in)\s+(?:the\s+|our\s+|my\s+)?|--?(?:env|environment|stage|target)[= ]|\benvironment[= ])["'`]?(?:staging|preview|sandbox|qa|dev|development|testing|localhost)(?![\w.\/:-])/i;
const PULL_REQUEST = /^(?:gh\s+pr\s+(?:create|comment|edit|ready|view)\b|(?:open|create|update|comment\s+on)\s+(?:an?\s+|the\s+)?(?:draft\s+)?(?:pull\s+request|pr)\b)/i;

/** A push that names its branch and only adds commits to it. A bare "git push" may go anywhere, so it is not one. */
function namedBranchPush(part: string): boolean {
  const rest = PUSH.exec(part)?.[1];
  if (!rest) return false;
  const words = rest.split(/\s+/);
  if (words.some((w) => w.startsWith("-") && !["-u", "--set-upstream", "--no-verify", "--verbose", "-v"].includes(w))) return false;
  const args = words.filter((w) => !w.startsWith("-"));
  // git push <remote> <branch>. Anything else (several refs, deletions, wildcards, HEAD) is left to the user.
  if (args.length !== 2 || !/^[\w.-]+$/.test(args[0]!)) return false;
  const refs = args[1]!.split(":");
  return refs.length <= 2 && refs.every((ref) => /^[\w][\w./-]*$/.test(ref)) && !/^(?:HEAD|refs\/.*)$/i.test(refs[refs.length - 1]!);
}

/**
 * Reads the agent's own words, so it is a convenience and not a security boundary. It only says yes to what it recognises:
 * other languages, unknown commands and anything unclear go to the user.
 */
export function isNonProductionAction(action: string, detail = ""): boolean {
  if (/[`$\\<>]/.test(action)) return false;
  const text = `${action}\n${detail}`.replace(/\bnon-?production\b/gi, "");
  if (PRODUCTION.some((sign) => sign.test(text))) return false;
  const parts = action.split(/&&|\|\|?|[;,&\n]|\s(?:and|then|plus|e)\s/i).map((part) => part.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => namedBranchPush(part) || PULL_REQUEST.test(part) || TEST_ENVIRONMENT.test(part));
}
