// Renders the storage dialog from fixture states (the shape GET /state returns). ?case=rich|healthy|nothing|low|error|checking|cleaning|asleep|fresh|loading|failed
import { useState } from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import "./font-shim";
import { StorageDialog } from "@/plugins/storage-sense";
import type { Entry, ProgressEvent, Report, StorageSenseState } from "@/plugins/storage-sense/helpers";

const GB = 1024 ** 3, MB = 1024 ** 2, HOUR = 3600_000;
const now = Date.now();
const iso = (ago: number) => new Date(now - ago).toISOString();
const id = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const go = (category: string, label: string, bytes: number, detail = "Unused"): Entry => ({ category, label, action: "would-remove", reason: "eligible", detail, bytes });
const entries: Entry[] = [
  go("worktree", `.floq/worktrees/${id(1)}`, 2.4 * GB), go("worktree", `.floq/worktrees/${id(2)}`, 1.9 * GB), go("branch", "floq/33333333-0000-4000-8000-000000000000", 0),
  go("build", ".floq/projects/storefront/src-tauri/target", 3.3 * GB), go("tmp", ".floq/tmp/skills-4f9a2c", 680 * MB), go("scratchpad", `.floq/tmp/claude-1001/storefront/${id(4)}`, 140 * MB),
  go("agentCache", `.floq/codex/${id(5)}/cache/models`, 90 * MB), go("pkgcache", ".npm/_cacache", 1.6 * GB), go("idleCheckout", `.floq/worktrees/${id(6)}/node_modules`, 1.1 * GB),
  go("history", `.claude/projects/storefront/${id(7)}.jsonl`, 320 * MB), go("history", `.claude/projects/storefront/${id(8)}.jsonl`, 41 * MB),
  { category: "worktree", label: `.floq/worktrees/${id(9)}`, action: "kept", reason: "unsaved_work", detail: "Has unsaved work: 2 uncommitted file(s)", attention: true, bytes: 310 * MB },
  { category: "sibling", label: ".floq/projects/api-wt-login", action: "kept", reason: "local_files", detail: "Has 1 file that exists only here and that git ignores, such as .env", attention: true },
  { category: "tmp", label: ".floq/tmp/running", action: "kept", reason: "in_use", detail: "A running process is using it", bytes: 50 * GB },
];
const report = (list: Entry[]): Report => ({ at: iso(12 * 60_000), dryRun: true, trigger: "manual", partial: false, freedBytes: 0, counts: { removed: 0, kept: 0, failed: 0, attention: 0 }, entries: list });
const base: StorageSenseState = {
  mode: "clean", awake: true, freePercent: 38, disk: { totalBytes: 250 * GB, freeBytes: 95 * GB }, lastRunAt: now - 5 * HOUR, nextRunAt: now + 19 * HOUR, report: null,
  analysis: { at: iso(12 * 60_000), report: report(entries) },
  usage: { at: now, totalBytes: 98 * GB, items: [
    { key: "projects", label: "Projects and checkouts", bytes: 61 * GB, protected: true }, { key: "worktrees", label: "Agent worktrees", bytes: 14 * GB, protected: false },
    { key: "caches", label: "Caches and package stores", bytes: 11 * GB, protected: false, partial: true }, { key: "artifacts", label: "Artifacts", bytes: 9.2 * GB, protected: true }, { key: "transcripts", label: "Transcripts and agent history", bytes: 2.4 * GB, protected: false },
  ] },
  folders: { at: now, partial: false, unreadable: 0, entries: [
    { label: "~/.floq/projects", path: ".floq/projects", bytes: 61 * GB, root: "home" }, { label: "~/.cache/ms-playwright", path: ".cache/ms-playwright", bytes: 6.4 * GB, root: "home" }, { label: "/tmp/skills-4f9a2c", path: ".floq/tmp/skills-4f9a2c", bytes: 680 * MB, root: "tmp" },
  ] },
  history: [
    { at: iso(5 * HOUR), trigger: "schedule", dryRun: false, status: "ok", removed: 14, failed: 0, freedBytes: 2.4 * GB },
    { at: iso(29 * HOUR), trigger: "manual", dryRun: false, status: "ok", removed: 0, failed: 0, freedBytes: 0 },
    { at: iso(53 * HOUR), trigger: "low-space", dryRun: false, status: "partial", removed: 6, failed: 1, freedBytes: 1.1 * GB },
  ],
  config: { worktreeDays: 30, siblingDays: 7, orphanDays: 14, branchDays: 30, buildDays: 14, gradleDays: 30, tmpDays: 3, scratchpadDays: 7, agentCacheDays: 3, checkpointDays: 30, removedHomesDays: 30, cacheMaxMB: 2048, idleCheckoutDays: 0, historyDays: 0, attachmentDays: 0, lowSpacePercent: 15 },
  lastError: null, activity: null, lowSpace: false,
};
const low = { freePercent: 6, disk: { totalBytes: 250 * GB, freeBytes: 15 * GB }, lowSpace: true };
const cases: Record<string, Partial<StorageSenseState>> = {
  rich: {}, low, nothing: { analysis: { at: iso(60_000), report: report([]) } }, lowNothing: { ...low, analysis: { at: iso(60_000), report: report([]) } },
  error: { lastError: { at: iso(14 * 60_000), trigger: "schedule", message: "Storage Sense stopped after 150 s without finishing (a git command or the filesystem is not responding)" } },
  asleep: { awake: false, freePercent: null, disk: null }, fresh: { analysis: null, usage: null, folders: null, history: [], lastRunAt: null }, checking: {}, cleaning: {},
};
const params = new URLSearchParams(location.search);
const key = params.get("case") ?? "rich";
const log = { cleaned: [] as string[][], checks: 0, saved: [] as unknown[] };
(window as unknown as { __log: typeof log }).__log = log;

function Harness() {
  const [values, setValues] = useState<Record<string, never> | Record<string, unknown>>({});
  const state = key === "loading" || key === "failed" ? null : { ...base, ...cases[key] };
  const progress: ProgressEvent | null = key === "cleaning" ? { running: true, phase: "clean", categoriesDone: 6, categoriesTotal: 15, freedBytes: 2.1 * GB } : null;
  return (
    <StorageDialog open onOpenChange={() => {}} state={state} failed={key === "failed" ? "The disk or git took too long to answer." : null} running={key === "cleaning" ? "clean" : key === "checking" ? "check" : null} progress={progress}
      values={values as never} onRetry={() => { log.checks++; }} onCheck={() => { log.checks++; }} onClean={(c) => { log.cleaned.push(c); }} onStop={() => {}} onSave={(p) => { log.saved.push(p); setValues((v) => ({ ...v, ...p })); }} />
  );
}
ReactDOM.createRoot(document.getElementById("root")!).render(<Harness />);
