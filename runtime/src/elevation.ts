import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { createServer } from "node:net";
import { isAbsolute, join } from "node:path";
import { containsApprovalMarker, foldLookalikes } from "./approvalText.js";
import { badRequest, notFound } from "./errors.js";
import { log } from "./logger.js";

/**
 * Commands that need administrator rights on Windows (`floq elevate`), for the Native engine.
 *
 * The user allows the exact text in the Floq app (approvals.ts, `admin`): no permission mode and no standing approval answers
 * it, because Windows may be set to elevate without a prompt of its own, and Floq's question is then the only one. The runtime
 * starts what was approved itself; the agent never gets a program with those rights, only the output.
 */

/** The whole command must be readable where it is approved: the island shows no more than this. */
export const ELEVATE_MAX = 240;
const RUN_MAX_MS = 30 * 60_000;
const OUTPUT_MAX = 40_000;
const KEEP_MS = 30 * 60_000;
/** ERROR_CANCELLED: the user said No in the Windows prompt. */
const DECLINED = 1223;

/** Refuses what the user could not read as it will run. Nothing is cleaned up: what is shown and what runs are the same text. */
export function checkElevatedCommand(command: unknown): string {
  if (typeof command !== "string" || !command.trim()) throw badRequest('command required, e.g. floq elevate "winget upgrade Python.Python.3.15"', "invalid_command");
  const text = command.trim();
  if (text.length > ELEVATE_MAX) throw badRequest(`The command is longer than ${ELEVATE_MAX} characters, too long for the user to check. Do only the part that needs administrator rights.`, "invalid_command");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]| {4}/.test(text)) throw badRequest("The command must be one line without control characters or wide gaps", "invalid_command");
  if (foldLookalikes(text) !== text || containsApprovalMarker(text)) throw badRequest("The command has characters that look like others or cannot be seen", "invalid_command");
  return text;
}

export function checkElevatedFolder(cwd: unknown): string {
  if (typeof cwd !== "string" || cwd.length > 260 || !isAbsolute(cwd) || /[\u0000-\u001f\u007f-\u009f]/.test(cwd) || foldLookalikes(cwd) !== cwd) throw badRequest("The folder to run in is not valid", "invalid_folder");
  try { if (statSync(cwd).isDirectory()) return cwd; } catch { /* below */ }
  throw badRequest("The folder to run in does not exist", "invalid_folder");
}

/** A PowerShell literal. It also closes on the typographic quotes. */
const quote = (text: string) => `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
/** One argument on a Windows command line. */
const argument = (text: string) => `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;

/**
 * Runs with the rights. Its output comes back over a named pipe: a file in a folder every program of the user can write to
 * could be swapped for a link, and then anything on the computer could be overwritten.
 */
export function elevatedScript(pipe: string, mark: string, command: string, cwd: string): string {
  return [
    "$ProgressPreference='SilentlyContinue'",
    `$floqPipe=New-Object IO.Pipes.NamedPipeClientStream('.',${quote(pipe)},'Out')`,
    "$floqPipe.Connect(15000)",
    "$floqOut=New-Object IO.StreamWriter($floqPipe,(New-Object Text.UTF8Encoding $false))",
    "$floqOut.AutoFlush=$true",
    "try{[Console]::OutputEncoding=[Text.Encoding]::UTF8}catch{}",
    "$floqBad=0;$global:LASTEXITCODE=$null",
    `try{Set-Location -LiteralPath ${quote(cwd)} -ErrorAction Stop`,
    `&([ScriptBlock]::Create(${quote(command)})) *>&1|ForEach-Object{if($_ -is [Management.Automation.ErrorRecord]){if($_.FullyQualifiedErrorId -notlike 'NativeCommandError*'){$floqBad=1};$_.ToString()}else{$_}}|Out-String -Stream -Width 200|ForEach-Object{$floqOut.WriteLine($_)}}` +
      "catch{$floqBad=1;$floqOut.WriteLine($_.ToString())}",
    "$floqCode=if($LASTEXITCODE){$LASTEXITCODE}else{$floqBad}",
    `$floqOut.WriteLine(${quote(mark)}+$floqCode)`,
    "$floqOut.Dispose()",
  ].join(";");
}

/** Runs without the rights and asks Windows for them. `verb` is only left out in tests. */
export function launchScript(powershell: string, script: string, verb = "runas"): string {
  return [
    "$ErrorActionPreference='Stop'",
    "$i=New-Object Diagnostics.ProcessStartInfo",
    `$i.FileName=${quote(powershell)}`,
    `$i.Arguments=${quote("-NoLogo -NoProfile -NonInteractive -Command " + argument(script))}`,
    "$i.UseShellExecute=$true",
    ...(verb ? [`$i.Verb=${quote(verb)}`] : []),
    "$i.WindowStyle='Hidden'",
    "try{$p=[Diagnostics.Process]::Start($i)}catch{$e=$_.Exception;while($e.InnerException){$e=$e.InnerException};if($e.NativeErrorCode){exit $e.NativeErrorCode};exit 1}",
    "$p.WaitForExit()",
    "exit 0",
  ].join(";");
}

/** What a terminal would show in the end: progress bars write over their own line. */
export function plainOutput(text: string): string {
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").split(/\r?\n/).map((line) => line.replace(/\r+$/, "").split("\r").pop()!.replace(/[\u0000-\u0008\u000b-\u001f]/g, "").trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export type ElevationState = "running" | "done" | "declined" | "failed" | "timeout";
export interface ElevationResult { id: string; state: ElevationState; exitCode: number | null; output: string; cut: boolean }
interface Job extends ElevationResult { userId: string; sessionId: string; finished: Promise<void> }

export class Elevations {
  private readonly jobs = new Map<string, Job>();
  constructor(private readonly options: { verb?: string; maxMs?: number } = {}) {}

  /** `id` is the approval that allowed exactly this; the caller has used it up. */
  start(userId: string, sessionId: string, id: string, command: string, cwd: string): ElevationResult {
    const job: Job = { id, userId, sessionId, state: "running", exitCode: null, output: "", cut: false, finished: Promise.resolve() };
    this.jobs.set(id, job);
    log.info("elevation.started", { userId, sessionId, approvalId: id });
    job.finished = this.run(job, command, cwd)
      .catch((error) => { job.state = "failed"; job.output = "Could not start it: " + String(error instanceof Error ? error.message : error).slice(0, 200); })
      .then(() => {
        log.info("elevation.ended", { userId, sessionId, approvalId: id, state: job.state, exitCode: job.exitCode });
        setTimeout(() => this.jobs.delete(id), KEEP_MS).unref();
      });
    return this.view(job);
  }

  async result(userId: string, sessionId: string, id: unknown, waitMs = 0): Promise<ElevationResult> {
    const job = typeof id === "string" ? this.jobs.get(id) : undefined;
    if (!job || job.userId !== userId || job.sessionId !== sessionId) throw notFound("No such administrator command from this session");
    if (job.state === "running" && waitMs > 0) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([job.finished, new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.min(waitMs, 55_000)); })]);
      clearTimeout(timer);
    }
    return this.view(job);
  }

  private view(job: Job): ElevationResult {
    return { id: job.id, state: job.state, exitCode: job.exitCode, output: plainOutput(job.output), cut: job.cut };
  }

  private async run(job: Job, command: string, cwd: string): Promise<void> {
    const name = "floq-elevate-" + randomBytes(16).toString("hex");
    const mark = "floq-exit-" + randomBytes(16).toString("hex") + ":";
    const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    let text = "";
    let closed: () => void = () => undefined;
    const drained = new Promise<void>((resolve) => { closed = resolve; });
    let connected = false;
    const server = createServer((socket) => {
      if (connected) { socket.destroy(); return; }
      connected = true;
      socket.setEncoding("utf8");
      socket.on("data", (part: string) => {
        text += part;
        if (text.length > OUTPUT_MAX) { text = text.slice(-OUTPUT_MAX); job.cut = true; }
        job.output = text;
      });
      socket.on("error", () => undefined);
      socket.on("close", closed);
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen("\\\\.\\pipe\\" + name, resolve); });
    let timer: NodeJS.Timeout | undefined;
    try {
      const launcher = spawn(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", launchScript(powershell, elevatedScript(name, mark, command, cwd), this.options.verb ?? "runas")], { stdio: "ignore", windowsHide: true });
      const code = await Promise.race([
        new Promise<number | null>((resolve, reject) => { launcher.once("error", reject); launcher.once("exit", resolve); }),
        new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), this.options.maxMs ?? RUN_MAX_MS); }),
      ]);
      // Without the rights Floq cannot end the program; it can only stop listening.
      if (code === "timeout") { launcher.kill(); job.state = "timeout"; return; }
      if (code === DECLINED) { job.state = "declined"; return; }
      if (connected) await Promise.race([drained, new Promise((resolve) => setTimeout(resolve, 3_000))]);
      const at = text.lastIndexOf(mark);
      job.output = at < 0 ? text : text.slice(0, at);
      if (at < 0) { job.state = "failed"; return; }
      job.exitCode = Number.parseInt(text.slice(at + mark.length), 10);
      job.state = "done";
    } finally {
      clearTimeout(timer);
      server.close();
    }
  }
}
