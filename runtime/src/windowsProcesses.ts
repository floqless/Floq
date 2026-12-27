import { execFile, fork } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { ListeningPort } from "./ports.js";

/** What /proc answers on Linux, for the Native engine on Windows. */

const require = createRequire(import.meta.url);
const system = (program: string) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", program);

export interface OwnedListener extends ListeningPort { pid: number }

/** `netstat -ano` prints one line per socket: protocol, local address, remote address, state, process. Only the state is translated. */
export function parseNetstat(output: string): OwnedListener[] {
  const found: OwnedListener[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*TCP\s+(\S+):(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)\s*$/.exec(line);
    if (match) found.push({ address: match[1]!.replace(/^\[|\]$/g, "").replace(/%\d+$/, ""), port: Number(match[2]), pid: Number(match[3]) });
  }
  return found;
}

const LISTENERS_MS = 2_000;
let listeners: { at: number; value: Promise<OwnedListener[]> } | null = null;

/** Shared by all sessions: the app asks for each terminal it shows every few seconds. */
export function windowsListeners(): Promise<OwnedListener[]> {
  if (!listeners || Date.now() - listeners.at > LISTENERS_MS) {
    listeners = {
      at: Date.now(),
      value: new Promise((resolve) => execFile(system("NETSTAT.EXE"), ["-ano", "-p", "TCP"], { windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (_error, v4) =>
        execFile(system("NETSTAT.EXE"), ["-ano", "-p", "TCPv6"], { windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (_failed, v6) => resolve(parseNetstat((v4 ?? "") + "\n" + (v6 ?? "")))))),
    };
  }
  return listeners.value;
}

/**
 * Every process attached to a terminal's console, its shell included. Parents and children do not say this: Git Bash
 * starts background programs through a process that ends. Asking needs a process of its own (node-pty does the same).
 */
export function consoleProcesses(pid: number): Promise<number[]> {
  return new Promise((resolve) => {
    let done = false;
    const agent = fork(require.resolve("node-pty/lib/conpty_console_list_agent.js"), [String(pid)], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const finish = (pids: number[]) => { if (done) return; done = true; clearTimeout(timer); resolve(pids.filter((entry) => entry !== agent.pid)); };
    const timer = setTimeout(() => { agent.kill(); finish([]); }, 5_000);
    agent.on("message", (message: { consoleProcessList?: number[] }) => finish(message.consoleProcessList ?? []));
    agent.on("error", () => finish([]));
    agent.on("exit", () => finish([]));
  });
}

const PROCESSES_MS = 15_000;
const known = new Map<number, { at: number; listening: string; pids: Set<number> }>();

/** The ports the programs of one terminal listen on. Its processes are looked up again only when some listener changed. */
export async function windowsSessionPorts(pid: number): Promise<ListeningPort[]> {
  const all = await windowsListeners();
  const listening = [...new Set(all.map((entry) => entry.pid))].sort((a, b) => a - b).join(",");
  let entry = known.get(pid);
  if (!entry || entry.listening !== listening || Date.now() - entry.at > PROCESSES_MS) {
    entry = { at: Date.now(), listening, pids: new Set(await consoleProcesses(pid)) };
    known.set(pid, entry);
    for (const [other, old] of known) if (Date.now() - old.at > 10 * PROCESSES_MS) known.delete(other);
  }
  const ports = new Map<number, ListeningPort>();
  for (const { pid: owner, port, address } of all) if (entry.pids.has(owner) && !ports.has(port)) ports.set(port, { port, address });
  return [...ports.values()].sort((a, b) => a.port - b.port);
}

/** Git's bash.exe starts the real one: two processes are an idle shell. */
export async function windowsTerminalIsBusy(pid: number): Promise<boolean> {
  return (await consoleProcesses(pid)).length > 2;
}

/** Ends a process and everything it started. */
export function killTree(pid: number): void {
  execFile(system("taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => undefined);
}
