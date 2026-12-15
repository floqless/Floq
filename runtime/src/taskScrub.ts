/**
 * Cleans a recruit task before it leaves the machine for a model advisor: the user's vault values, token-shaped strings, e-mail
 * addresses and home paths are redacted, then the text is capped. Redaction happens before the cap, so a cut never leaves half a secret.
 */
export const TASK_MAX_CHARS = 4000;
const REDACTED = "[redacted]";
/** Shorter values would redact ordinary words all over the text. */
const MIN_SECRET_CHARS = 4;
const MIN_SECRET_LINE_CHARS = 12;

function secretForms(values: Iterable<string>): string[] {
  const forms = new Set<string>();
  for (const value of values) {
    for (const part of [value, value.trim()]) {
      if (part.length < MIN_SECRET_CHARS) continue;
      forms.add(part).add(encodeURIComponent(part)).add(JSON.stringify(part).slice(1, -1)).add(Buffer.from(part).toString("base64"));
    }
    if (value.includes("\n")) for (const line of value.split("\n")) if (line.trim().length >= MIN_SECRET_LINE_CHARS) forms.add(line.trim());
  }
  // Longest first, so a value that contains another one goes away whole.
  return [...forms].sort((a, b) => b.length - a.length);
}

const mixed = (s: string) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s);

const PATTERNS: [RegExp, string | ((match: string, ...groups: string[]) => string)][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED],
  [/\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, REDACTED],
  [/\b(?:sk|rk|pk)[-_][\w-]{8,}/g, REDACTED],
  [/\b(?:gh[pousr]_|github_pat_|glpat-|npm_|hf_|xox[abposr]-)[\w-]{8,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  [/\bAIza[\w-]{20,}/g, REDACTED],
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, (_m, scheme) => scheme + REDACTED + "@"],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/g, (_m, kind) => kind + " " + REDACTED],
  [/((?:password|passwd|senha|secret|token|api[_-]?key|access[_-]?key)["']?\s*[=:]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;"']+)/gi, (_m, label) => label + REDACTED],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]"],
  // Home paths carry user and repository names; only the file name is useful to a classifier.
  [/(?:~|\/(?:home|Users)\/[^\/\s"'`]+|\/root|[A-Za-z]:\\Users\\[^\\\s"'`]+)(?:[\/\\][^\/\\\s"'`:,;()]*)+/g,
    (path) => "~/…/" + (path.split(/[\/\\]/).filter(Boolean).pop() ?? "")],
  [/\b[0-9a-fA-F]{32,}\b/g, REDACTED],
  [/[A-Za-z0-9+/_-]{32,}={0,2}/g, (run) => (run.split(/[/_-]/).some((part) => part.length >= 20 && mixed(part)) ? REDACTED : run)],
];

/** A brief's "Task:" / "GOAL:" section goes first: it says more than a preamble, and the text is capped. */
function taskSectionFirst(text: string): string {
  const at = text.search(/^[ \t]*(?:#+[ \t]*)?(?:task|goal)[ \t]*:/im);
  return at > 0 ? text.slice(at) + "\n" + text.slice(0, at) : text;
}

export function scrubTask(task: string, secrets: Iterable<string> = [], maxChars = TASK_MAX_CHARS): string {
  // The subagent/orchestrator preamble names the recruiting agent and says nothing about the work.
  let text = task.replace(/^\[Floq (?:subagent|orchestrator)\] .*$/gm, "");
  for (const form of secretForms(secrets)) text = text.split(form).join(REDACTED);
  for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement as string);
  return taskSectionFirst(text.trim()).slice(0, maxChars);
}
