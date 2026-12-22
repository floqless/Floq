import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { badRequest, conflict, HttpError } from "./errors.js";
import { log } from "./logger.js";
import { dockerSelfUpdateAvailable, startDockerSelfUpdate, latestReleaseTag, collectDockerUpdateResults } from "./selfUpdate.js";
import type pg from "pg";

export const UPDATE_TARGETS = ["runtime", "claude", "codex", "whatsapp"] as const;
export type UpdateTarget = (typeof UPDATE_TARGETS)[number];

export function isUpdateTarget(value: unknown): value is UpdateTarget {
  return typeof value === "string" && (UPDATE_TARGETS as readonly string[]).includes(value);
}

export interface UpdateItem {
  target: UpdateTarget;
  current: string | null;
  latest: string | null;
  updateAvailable: boolean;
  source: string;
  error?: string;
  /** WhatsApp server only: false = an external WAHA, listed but updated where it is hosted. */
  managed?: boolean;
  last?: UpdateLast | null;
  inProgress?: boolean;
}
export interface UpdateLast { at: string; ok: boolean; from: string | null; to: string | null; message: string; automatic: boolean }

/** The built-in WhatsApp server (whatsappServer.ts), as far as updates are concerned. */
export interface WhatsappUpdates {
  updateItem(): Promise<UpdateItem | null>;
  applyUpdate(actorId: string, force: boolean): Promise<{ log: string }>;
}

export interface UpdatesConfig {
  version: string;
  providers: { claude: string; codex: string };
  /** "owner/name" for GitHub releases. */
  repo: string;
  runtimeDir: string;
  /** Operator-defined argv that upgrades the runtime (e.g. a deploy script). Never derived from requests. */
  runtimeCommand: string[] | null;
  /** Docker self-update (socket mounted, see selfUpdate.ts). Injected for tests; defaults to checking the socket. */
  dockerSelfUpdate?: boolean;
  pool?: pg.Pool;
  fetchImpl?: typeof fetch;
  run?: typeof run;
}
const CLI_PACKAGES: Record<"claude" | "codex", string> = { claude: "@anthropic-ai/claude-code", codex: "@openai/codex" };
const CACHE_MS = 10 * 60_000;
const NET_TIMEOUT_MS = 8_000;
const APPLY_TIMEOUT_MS = 10 * 60_000;
const SEMVER = /\b(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?\b/;

/** Extract the first semver-looking token from CLI output or a tag such as "v1.2.3". */
export function parseVersion(text: string): string | null {
  const m = SEMVER.exec(text.replace(/(^|\s)v(?=\d)/, "$1"));
  return m ? m[0] : null;
}
export function isSemver(text: string): boolean { return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/.test(text); }

/** Negative if a < b, 0 if equal, positive if a > b. Prereleases sort before the release. Unparseable gives NaN. */
export function compareVersions(a: string, b: string): number {
  const pa = SEMVER.exec(a.replace(/^v(?=\d)/, ""));
  const pb = SEMVER.exec(b.replace(/^v(?=\d)/, ""));
  if (!pa || !pb) return NaN;
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d) return d;
  }
  if (pa[4] === pb[4]) return 0;
  if (!pa[4]) return 1;
  if (!pb[4]) return -1;
  return pa[4] < pb[4] ? -1 : 1;
}

export function isNewer(current: string | null, latest: string | null): boolean {
  if (!current || !latest) return false;
  const c = compareVersions(latest, current);
  return Number.isFinite(c) && c > 0;
}

/** Operator-provided JSON argv array, e.g. ["/usr/local/bin/floq-upgrade"]. Invalid values are ignored. */
export function parseCommand(raw: string | undefined): string[] | null {
  if (!raw?.trim()) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x.length > 0)) return v as string[];
  } catch {
    // fall through
  }
  return null;
}

export function updatesConfigFromEnv(env: NodeJS.ProcessEnv, base: { version: string; providers: { claude: string; codex: string } }): UpdatesConfig {
  const repo = env.FLOQ_UPDATE_REPO?.trim() || "floqless/Floq";
  return {
    ...base,
    repo: /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : "floqless/Floq",
    runtimeDir: env.FLOQ_UPDATE_RUNTIME_DIR?.trim() || process.cwd(),
    runtimeCommand: parseCommand(env.FLOQ_UPDATE_RUNTIME_COMMAND),
  };
}

interface RunResult { stdout: string; stderr: string; ok: boolean; error?: string }

function run(file: string, args: string[], opts: { cwd?: string; timeout?: number } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(file, args, { cwd: opts.cwd, timeout: opts.timeout ?? NET_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ stdout: String(stdout), stderr: String(stderr), ok: !error, error: error ? error.message.split("\n")[0].slice(0, 200) : undefined });
    });
  });
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(NET_TIMEOUT_MS), headers: { Accept: "application/json", "User-Agent": "floq-runtime" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const message = (e: unknown) => (e instanceof Error ? e.message : "unknown error").slice(0, 200);

export class UpdateService {
  private cache: { at: number; items: UpdateItem[] } | null = null;
  private applying: UpdateTarget | null = null;
  private autoEnabled = true;
  private last: Partial<Record<UpdateTarget, UpdateLast>> = {};
  private started = false;
  private runtimeInProgress = false;

  constructor(
    private readonly cfg: UpdatesConfig,
    private readonly liveSessions: () => number,
    private readonly requestRestart: () => void = () => void process.kill(process.pid, "SIGTERM"),
    private readonly whatsapp?: WhatsappUpdates,
  ) {}

  private async saveLast(target: UpdateTarget, value: UpdateLast): Promise<void> {
    this.last[target] = value;
    if (this.cfg.pool) {
      await this.cfg.pool.query("INSERT INTO runtime_update_results(target,result,updated_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT(target) DO UPDATE SET result=EXCLUDED.result, updated_at=EXCLUDED.updated_at", [target, JSON.stringify(value), value.at]);
      if ((target === "claude" || target === "codex") && value.ok && value.to) await this.cfg.pool.query("INSERT INTO runtime_cli_versions(target,version,updated_at) VALUES ($1,$2,$3) ON CONFLICT(target) DO UPDATE SET version=EXCLUDED.version, updated_at=EXCLUDED.updated_at", [target, value.to, value.at]);
    }
  }
  private async loadState(): Promise<void> {
    if (!this.cfg.pool) return;
    try {
      const results = await this.cfg.pool.query("SELECT target, result FROM runtime_update_results");
      for (const row of results.rows as {target:string;result:UpdateLast}[]) if (["claude","codex","runtime"].includes(row.target)) this.last[row.target as UpdateTarget]=row.result;
      const versions = await this.cfg.pool.query("SELECT target, version FROM runtime_cli_versions WHERE target IN ('claude','codex')");
      for (const row of versions.rows as {target:"claude"|"codex";version:string}[]) if (!this.last[row.target] && isSemver(row.version)) this.last[row.target]={at:new Date().toISOString(),ok:true,from:null,to:row.version,message:"",automatic:false};
      const setting = await this.cfg.pool.query("SELECT version FROM runtime_cli_versions WHERE target='settings'");
      if (setting.rows[0]) this.autoEnabled = JSON.parse(String((setting.rows[0] as {version:string}).version)).cliAutoUpdate !== false;
    } catch (error) { log.warn("admin.cli_state_load_failed", { error: message(error) }); }
  }
  async setSettings(body: { cliAutoUpdate?: { enabled?: unknown } }) {
    if (!body.cliAutoUpdate || typeof body.cliAutoUpdate.enabled !== "boolean") throw badRequest("cliAutoUpdate.enabled must be a boolean");
    this.autoEnabled = body.cliAutoUpdate.enabled;
    if (this.cfg.pool) await this.cfg.pool.query("INSERT INTO runtime_cli_versions(target,version,updated_at) VALUES ('settings',$1,now()) ON CONFLICT(target) DO UPDATE SET version=EXCLUDED.version, updated_at=now()", [JSON.stringify({cliAutoUpdate:this.autoEnabled})]);
    this.cache = null;
    return this.check(true);
  }
  startBackground(): void {
    if (this.started) return;
    this.started = true;
    void this.loadState().then(async () => {
      await this.collectRuntimeResults();
      for (const target of ["claude","codex"] as const) await this.reapply(target);
      setTimeout(() => void this.autoUpdate(), 10 * 60_000).unref();
      setInterval(() => void this.autoUpdate(), 6 * 60 * 60_000).unref();
    }).catch((error) => log.warn("admin.updates_boot_failed", { error: message(error) }));
  }
  private async collectRuntimeResults(): Promise<void> {
    if (!(this.cfg.dockerSelfUpdate ?? dockerSelfUpdateAvailable())) { this.runtimeInProgress=false; return; }
    try { const result = await collectDockerUpdateResults(); this.runtimeInProgress=result.inProgress; if (result.last) await this.saveLast("runtime", result.last); }
    catch (error) { log.warn("admin.runtime_result_read_failed", { error: message(error) }); }
  }
  private async reapply(target: "claude"|"codex"): Promise<void> {
    if (this.applying) return;
    const remembered = this.last[target]?.to;
    if (!remembered || !isSemver(remembered)) return;
    this.applying=target;
    try {
      const ver = await (this.cfg.run ?? run)(this.cfg.providers[target], ["--version"]);
      const from = ver.ok ? parseVersion(ver.stdout) : null;
      if (from && compareVersions(from, remembered) >= 0) return;
      const result = await (this.cfg.run ?? run)("npm", ["install","-g",`${CLI_PACKAGES[target]}@${remembered}`], {timeout: APPLY_TIMEOUT_MS});
      await this.saveLast(target, {at:new Date().toISOString(),ok:result.ok,from,to:remembered,message:result.ok ? "Re-applied remembered version" : result.error ?? "Update failed",automatic:true});
      log.info("admin.cli_reapply", {target,ok:result.ok,from,to:remembered});
    } catch(error) { log.warn("admin.cli_reapply_failed", {target,error:message(error)}); }
    finally { this.applying=null; this.cache=null; }
  }
  private async autoUpdate(): Promise<void> {
    if (!this.autoEnabled || this.applying) return;
    try {
      const items = await this.check(true);
      for (const target of ["claude","codex"] as const) {
        if (!this.autoEnabled || this.applying) return;
        const item = items.items.find((entry) => entry.target === target);
        if (item?.updateAvailable && item.current && item.latest) await this.installCli(target,item.current,item.latest,true);
      }
    } catch (error) { log.warn("admin.cli_auto_update_failed", {error:message(error)}); }
  }
  private async installCli(target:"claude"|"codex", from:string|null, version:string, automatic:boolean):Promise<void> {
    if (!isSemver(version)) throw badRequest("version is invalid");
    if (this.applying) throw conflict(`An update for ${this.applying} is already in progress`, "update_in_progress");
    this.applying=target;
    try {
      const r=await (this.cfg.run ?? run)("npm",["install","-g",`${CLI_PACKAGES[target]}@${version}`],{timeout:APPLY_TIMEOUT_MS});
      const last={at:new Date().toISOString(),ok:r.ok,from,to:version,message:r.ok ? "Updated successfully" : r.error ?? "Update failed",automatic};
      await this.saveLast(target,last);
      log.info("admin.update_result",{target,ok:r.ok,automatic});
      if(!r.ok) throw new HttpError(500,"update_failed",last.message);
    } finally { this.applying=null; this.cache=null; }
  }

  async check(force = false) {
    await this.collectRuntimeResults();
    if (!force && this.cache && Date.now() - this.cache.at < CACHE_MS) return this.snapshot();
    const items: UpdateItem[] = await Promise.all([this.checkRuntime(), this.checkCli("claude"), this.checkCli("codex")]);
    // Listed only when there is a WhatsApp server: the built-in one, or an external one the plugin points at.
    const whatsapp = await this.whatsapp?.updateItem().catch(() => null);
    if (whatsapp) items.push(whatsapp);
    this.cache = { at: Date.now(), items };
    return this.snapshot();
  }

  private snapshot() {
    for (const item of this.cache!.items) { item.last=this.last[item.target] ?? null; if(item.target==="runtime") item.inProgress=this.runtimeInProgress; }
    return { items: this.cache!.items, checkedAt: new Date(this.cache!.at).toISOString(), activeSessions: this.liveSessions(), applying: this.applying ?? (this.runtimeInProgress ? "runtime" : null), cliAutoUpdate:{enabled:this.autoEnabled} };
  }

  private gitRoot(): string | null {
    for (const dir of [this.cfg.runtimeDir, this.cfg.runtimeDir + "/.."]) if (existsSync(dir + "/.git")) return dir;
    return null;
  }

  private async checkRuntime(): Promise<UpdateItem> {
    const item: UpdateItem = { target: "runtime", current: this.cfg.version, latest: null, updateAvailable: false, source: `github:${this.cfg.repo}` };
    try {
      const tag = await latestReleaseTag(this.cfg.repo);
      item.latest = tag ? parseVersion(tag) : null;
      item.updateAvailable = isNewer(item.current, item.latest);
      if (!item.latest) item.error = "Latest release has no version tag";
    } catch (error) {
      // No release published: fall back to comparing git HEAD with its upstream when running from a checkout.
      if (this.gitRoot()) return this.checkGit(item, message(error));
      item.error = "Could not read releases: " + message(error);
    }
    return item;
  }

  private async checkGit(item: UpdateItem, releaseError: string): Promise<UpdateItem> {
    const cwd = this.gitRoot()!;
    item.source = "git";
    const fetched = await run("git", ["fetch", "--quiet"], { cwd, timeout: 30_000 });
    const head = await run("git", ["rev-parse", "--short", "HEAD"], { cwd });
    const up = await run("git", ["rev-parse", "--short", "@{u}"], { cwd });
    const behind = await run("git", ["rev-list", "--count", "HEAD..@{u}"], { cwd });
    if (!head.ok || !up.ok || !behind.ok) {
      item.error = `No release (${releaseError}) and git comparison failed`;
      return item;
    }
    item.current = `${this.cfg.version} (${head.stdout.trim()})`;
    item.latest = up.stdout.trim();
    item.updateAvailable = Number(behind.stdout.trim()) > 0;
    if (!fetched.ok) item.error = "git fetch failed: " + (fetched.error ?? "");
    return item;
  }

  private async checkCli(target: "claude" | "codex"): Promise<UpdateItem> {
    const item: UpdateItem = { target, current: null, latest: null, updateAvailable: false, source: `npm:${CLI_PACKAGES[target]}` };
    const errors: string[] = [];
    const [ver, latest] = await Promise.allSettled([
      (this.cfg.run ?? run)(this.cfg.providers[target], ["--version"]),
      (this.cfg.fetchImpl ?? fetch)(`https://registry.npmjs.org/${CLI_PACKAGES[target].replace("/", "%2F")}/latest`, { signal: AbortSignal.timeout(NET_TIMEOUT_MS), headers: { Accept:"application/json", "User-Agent":"floq-runtime" } }).then(async r=>{if(!r.ok)throw new Error(`HTTP ${r.status}`);return r.json();}),
    ]);
    if (ver.status === "fulfilled" && ver.value.ok) item.current = parseVersion(ver.value.stdout);
    if (!item.current) errors.push("Installed version unknown" + (ver.status === "fulfilled" && ver.value.error ? ": " + ver.value.error : ""));
    if (latest.status === "fulfilled") {
      const v = (latest.value as { version?: unknown }).version;
      item.latest = typeof v === "string" ? parseVersion(v) : null;
    }
    if (!item.latest) errors.push("Latest version unavailable" + (latest.status === "rejected" ? ": " + message(latest.reason) : ""));
    item.updateAvailable = isNewer(item.current, item.latest);
    if (errors.length) item.error = errors.join("; ");
    return item;
  }

  /** Fixed argv steps for a validated target. */
  plan(target: UpdateTarget): { file: string; args: string[]; cwd?: string }[] {
    if (target === "whatsapp") throw conflict("The WhatsApp server is updated through Docker, not by a command.", "not_managed");
    if (target !== "runtime") return [{ file: "npm", args: ["install", "-g", `${CLI_PACKAGES[target]}@latest`] }];
    if (this.cfg.runtimeCommand) return [{ file: this.cfg.runtimeCommand[0], args: this.cfg.runtimeCommand.slice(1) }];
    const root = this.gitRoot();
    if (!root) throw conflict("This runtime runs in Docker without access to the Docker socket. Redeploy it once with the docker-compose.yml from v1.0.25 or newer (it mounts the socket); after that Update runtime works by itself.", "update_unsupported");
    return [
      { file: "git", args: ["pull", "--ff-only"], cwd: root },
      { file: "npm", args: ["ci", "--include=dev"], cwd: this.cfg.runtimeDir },
      { file: "npm", args: ["run", "build"], cwd: this.cfg.runtimeDir },
    ];
  }

  /** Docker: start the updater container; it pulls the newest release's published image and swaps this container. */
  private async applyDocker(actorId: string, live: number, force: boolean) {
    this.applying = "runtime";
    try {
      const tag = await latestReleaseTag(this.cfg.repo);
      if (!tag) throw new Error("no release found");
      if (!isNewer(this.cfg.version, parseVersion(tag)) && !force) throw conflict(`Already on the newest release (${tag}).`, "up_to_date");
      log.info("admin.update_apply", { actorId, target: "runtime", via: "docker", tag, activeSessions: live });
      const msg = await startDockerSelfUpdate(this.cfg.repo, tag);
      return { target: "runtime" as const, ok: true, restarting: true, log: msg, activeSessions: live };
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(500, "update_failed", "Could not start the update: " + message(error));
    } finally {
      this.applying = null;
    }
  }

  async apply(actorId: string, body: { target?: unknown; force?: unknown }) {
    if (!isUpdateTarget(body.target)) throw badRequest(`target must be one of: ${UPDATE_TARGETS.join(", ")}`, "invalid_target");
    const target = body.target;
    const live = this.liveSessions();
    if (target === "runtime" && live > 0 && body.force !== true) {
      throw conflict(`${live} agent session(s) are running; restarting the runtime will stop them. Retry with force to continue.`, "sessions_active");
    }
    if (this.applying) throw conflict(`An update for ${this.applying} is already in progress`, "update_in_progress");
    if (target === "whatsapp") {
      // Only the waha container is replaced: the runtime and its agent sessions keep running.
      if (!this.whatsapp) throw conflict("This runtime has no built-in WhatsApp server.", "not_managed");
      this.applying = target;
      log.info("admin.update_apply", { actorId, target, force: body.force === true });
      try {
        const r = await this.whatsapp.applyUpdate(actorId, body.force === true);
        return { target, ok: true, restarting: false, log: r.log, activeSessions: live };
      } finally { this.applying = null; this.cache = null; }
    }
    if (target === "runtime" && !this.cfg.runtimeCommand && !this.gitRoot() && (this.cfg.dockerSelfUpdate ?? dockerSelfUpdateAvailable())) {
      return this.applyDocker(actorId, live, body.force === true);
    }
    if (target === "claude" || target === "codex") {
      const checked = await this.check(true);
      const item = checked.items.find((entry) => entry.target === target)!;
      if (!item.latest || !isSemver(item.latest)) throw new HttpError(503,"version_unavailable","Could not determine a valid latest version");
      await this.installCli(target,item.current,item.latest,false);
      return {target,ok:true,restarting:false,log:`Updated to ${item.latest}`,activeSessions:live};
    }
    const steps = this.plan(target);
    this.applying = target;
    log.info("admin.update_apply", { actorId, target, force: body.force === true, activeSessions: live });
    const lines: string[] = [];
    let ok = true;
    try {
      for (const step of steps) {
        const r = await run(step.file, step.args, { cwd: step.cwd, timeout: APPLY_TIMEOUT_MS });
        lines.push(`$ ${step.file} ${step.args.join(" ")}`, r.stdout.trim().split("\n").slice(-15).join("\n"), r.stderr.trim().split("\n").slice(-15).join("\n"));
        if (!r.ok) {
          ok = false;
          lines.push("FAILED: " + (r.error ?? ""));
          break;
        }
      }
    } finally {
      this.applying = null;
    }
    this.cache = null;
    const tail = lines.filter(Boolean).join("\n").slice(-4000);
    log.info("admin.update_result", { actorId, target, ok });
    if (!ok) throw new HttpError(500, "update_failed", tail || "Update failed");
    const restarting = target === "runtime";
    if (restarting) {
      await this.saveLast("runtime", {at:new Date().toISOString(),ok:true,from:this.cfg.version,to:null,message:"Runtime update command completed",automatic:false});
    }
    // Graceful SIGTERM; the container restart policy (or process supervisor) brings the new build up.
    if (restarting) setTimeout(() => this.requestRestart(), 1000).unref();
    return { target, ok, restarting, log: tail, activeSessions: live };
  }
}
