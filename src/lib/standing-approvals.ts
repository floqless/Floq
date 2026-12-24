import type { CreateStandingApprovalInput, StandingApprovalView } from "./runtime/types.ts";

/**
 * Pure helpers for standing approvals (shared between UI and unit tests; mirrors runtime/src/approvalText.ts
 * and runtime/src/standingApprovals.ts). Keep free of React and DOM APIs so `node --test` can import it directly.
 */

export const MAX_STANDING_PATTERNS = 20;
export const MAX_STANDING_PATTERN_LEN = 200;
export const MAX_STANDING_NOTE_LEN = 500;
export const MAX_STANDING_USES = 1000;
export const MAX_STANDING_WINDOW_MS = 24 * 60 * 60_000;

/**
 * Tokens that require literal coverage in a standing approval pattern (never satisfied by a `*` wildcard).
 * Mirrors STANDING_DANGER in runtime/src/approvalText.ts.
 */
export const STANDING_DANGER = [
  "main",
  "master",
  "--force",
  "--force-with-lease",
  "-f",
  "+",
  "--delete",
  "-d",
  "-D",
  ":",
  "delete",
  "drop",
  "truncate",
  "reset",
  "rm",
  "destroy",
  "wipe",
  "release",
  "publish",
  "production",
  "prod",
  "tag",
] as const;

const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]+/g;

/** One line, no invisible/control characters, double quotes folded to single, spaces collapsed. */
export function cleanPatternText(text: string): string {
  return text
    .replace(INVISIBLE, "")
    .normalize("NFKC")
    .replace(/[\r\n\t]+/g, " ")
    .replace(CONTROL, " ")
    .replace(/"/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizedAction(action: string): string {
  return action.replace(/\s+/g, " ").trim().toLowerCase();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Returns every danger token present in `text` (word-boundary / argument-aware, matching runtime/src/approvalText.ts).
 */
export function dangerTokens(text: string): string[] {
  const cleaned = cleanPatternText(text);
  const s = normalizedAction(cleaned);
  if (!s) return [];
  const found = new Set<string>();
  const hasGitPush = /\bgit\s+push\b/i.test(cleaned);
  for (const token of STANDING_DANGER) {
    if (token === "+") {
      if (/(?:^|\s)\+[^\s]+/.test(s)) found.add(token);
    } else if (token === ":") {
      if (/(?:^|\s):[^\s]*/.test(s)) found.add(token);
    } else if (token === "-f") {
      if (/\bgit\s+push\b[^\n]*(?:^|\s)-f(?:\s|$)/.test(s)) found.add(token);
    } else if (token === "-d") {
      if (hasGitPush && /(?:^|\s)-d(?:\s|$)/.test(cleaned)) found.add(token);
    } else if (token === "-D") {
      if (hasGitPush && /(?:^|\s)-D(?:\s|$)/.test(cleaned)) found.add(token);
    } else {
      const re = new RegExp(`(?:^|[^a-z0-9_-])${escapeRegExp(token)}(?=$|[^a-z0-9_-])`, "i");
      if (re.test(s)) found.add(token);
    }
  }
  return [...found];
}

export interface DangerousPatternMatch {
  pattern: string;
  tokens: string[];
}

export function findDangerousPatterns(patterns: readonly string[]): DangerousPatternMatch[] {
  const out: DangerousPatternMatch[] = [];
  for (const pattern of patterns) {
    const tokens = dangerTokens(pattern);
    if (tokens.length > 0) out.push({ pattern, tokens });
  }
  return out;
}

export interface ParsedPatterns {
  patterns: string[];
  error: string | null;
  dangerous: DangerousPatternMatch[];
}

export function parsePatternLines(raw: string): ParsedPatterns {
  const lines = raw.split(/\r?\n/);
  const patterns: string[] = [];
  let tooLong = false;
  for (const line of lines) {
    const cleaned = cleanPatternText(line);
    if (!cleaned) continue;
    if (cleaned.length > MAX_STANDING_PATTERN_LEN) tooLong = true;
    patterns.push(cleaned);
  }
  const dangerous = findDangerousPatterns(patterns);
  if (patterns.length === 0) {
    return { patterns, error: "Enter at least one allowed action pattern.", dangerous };
  }
  if (patterns.length > MAX_STANDING_PATTERNS) {
    return { patterns, error: `At most ${MAX_STANDING_PATTERNS} patterns per standing approval.`, dangerous };
  }
  if (tooLong) {
    return { patterns, error: `Each pattern must be at most ${MAX_STANDING_PATTERN_LEN} characters.`, dangerous };
  }
  return { patterns, error: null, dangerous };
}

/**
 * Default expiration: the next 10:00 in local time (today at 10:00 if before 10:00, otherwise tomorrow at 10:00).
 * Clamped to <= 24h from `now` so DST fall-back days never exceed the runtime's 24h ceiling.
 */
export function defaultNextTenAmLocal(now: Date = new Date()): Date {
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 10, 0, 0, 0);
  if (target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1);
  }
  const maxAllowed = now.getTime() + MAX_STANDING_WINDOW_MS - 60_000;
  if (target.getTime() > maxAllowed) {
    return new Date(Math.floor(maxAllowed / 60_000) * 60_000);
  }
  return target;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Formats a Date for `<input type="datetime-local">` ("YYYY-MM-DDTHH:MM" in local time). */
export function formatLocalDateTimeInput(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** Parses a `<input type="datetime-local">` string into a local Date. */
export function parseLocalDateTimeInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match;
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), s ? Number(s) : 0, 0);
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== Number(y) ||
    date.getMonth() !== Number(mo) - 1 ||
    date.getDate() !== Number(d) ||
    date.getHours() !== Number(h) ||
    date.getMinutes() !== Number(mi)
  ) {
    return null;
  }
  return date;
}

export interface StandingApprovalDraft {
  sessionId: string;
  includeSubagents: boolean;
  patternsText: string;
  expiresAtLocal: string;
  maxUsesText: string;
  note: string;
}

export interface StandingApprovalFieldErrors {
  sessionId?: string;
  patterns?: string;
  expiresAt?: string;
  maxUses?: string;
  note?: string;
}

export interface StandingApprovalValidation {
  input: CreateStandingApprovalInput | null;
  errors: StandingApprovalFieldErrors;
  patterns: string[];
  dangerous: DangerousPatternMatch[];
  expiresDate: Date | null;
  maxUses: number | null;
}

export function validateStandingApprovalDraft(
  draft: StandingApprovalDraft,
  now: Date = new Date(),
): StandingApprovalValidation {
  const errors: StandingApprovalFieldErrors = {};
  const sessionId = draft.sessionId.trim();
  if (!sessionId) errors.sessionId = "Choose an agent.";

  const parsedPatterns = parsePatternLines(draft.patternsText);
  if (parsedPatterns.error) errors.patterns = parsedPatterns.error;

  const expiresDate = parseLocalDateTimeInput(draft.expiresAtLocal);
  const nowMs = now.getTime();
  if (!expiresDate) {
    errors.expiresAt = "Choose a valid date and time.";
  } else if (expiresDate.getTime() <= nowMs) {
    errors.expiresAt = "Expiration must be in the future.";
  } else if (expiresDate.getTime() > nowMs + MAX_STANDING_WINDOW_MS) {
    errors.expiresAt = "Standing approvals can last at most 24 hours.";
  }

  let maxUses: number | null = null;
  const maxUsesRaw = draft.maxUsesText.trim();
  if (maxUsesRaw !== "") {
    const n = Number(maxUsesRaw);
    if (!Number.isInteger(n) || n < 1 || n > MAX_STANDING_USES) {
      errors.maxUses = `Enter a whole number from 1 to ${MAX_STANDING_USES}, or leave blank for no cap.`;
    } else {
      maxUses = n;
    }
  }

  const cleanedNote = cleanPatternText(draft.note);
  if (cleanedNote.length > MAX_STANDING_NOTE_LEN) {
    errors.note = `Note must be at most ${MAX_STANDING_NOTE_LEN} characters.`;
  }

  const hasError = Object.keys(errors).length > 0;
  return {
    input: hasError || !expiresDate
      ? null
      : {
          sessionId,
          includeSubagents: draft.includeSubagents,
          patterns: parsedPatterns.patterns,
          expiresAt: expiresDate.toISOString(),
          maxUses,
          note: cleanedNote,
        },
    errors,
    patterns: parsedPatterns.patterns,
    dangerous: parsedPatterns.dangerous,
    expiresDate,
    maxUses,
  };
}

/** Active grants first, then newest createdAt first (matches runtime GET /v1/standing-approvals ordering). */
/** The list as it is at `now`: the runtime sends no event when the time of a rule runs out. */
export function expireStandingApprovals(items: readonly StandingApprovalView[], now: number): StandingApprovalView[] {
  return items.map((item) => (item.status === "active" && Date.parse(item.expiresAt) <= now ? { ...item, status: "expired" as const } : item));
}

/** When the next active rule runs out; null when none is active. */
export function nextStandingExpiry(items: readonly StandingApprovalView[]): number | null {
  const times = items.filter((item) => item.status === "active").map((item) => Date.parse(item.expiresAt)).filter(Number.isFinite);
  return times.length ? Math.min(...times) : null;
}

export function sortStandingApprovals(items: readonly StandingApprovalView[]): StandingApprovalView[] {
  return [...items].sort((a, b) => {
    const aActive = a.status === "active" ? 1 : 0;
    const bActive = b.status === "active" ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
}

export function formatUsesCount(uses: number, maxUses: number | null): string {
  return maxUses !== null ? `${uses}/${maxUses}` : `${uses} / unlimited`;
}

export function formatUntilTime(isoOrDate: string | Date, now: Date = new Date()): string {
  const date = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(date.getTime())) return "—";
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startTarget - startToday) / 86_400_000);
  if (dayDiff === 0) return time;
  if (dayDiff === 1) return `tomorrow ${time}`;
  return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

export function isStandingApprovalsUnavailableError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 404 || status === 501;
}
