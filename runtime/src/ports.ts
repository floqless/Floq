import { execFile } from "node:child_process";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import type { WebSocket } from "ws";
import { procNetTcpPaths } from "./netns.js";
import { windowsSessionPorts, windowsTerminalIsBusy } from "./windowsProcesses.js";

/**
 * Port forwarding support. Sandboxed sessions run under bwrap WITHOUT --unshare-net (see shard.ts), so a
 * session's listening sockets live in the runtime host's network namespace and are reachable at 127.0.0.1.
 * We attribute a listener to a session by matching socket inodes held by the session's process tree, never by
 * port number alone, so a tunnel can only reach ports the session itself opened. If the sandbox ever gains its
 * own netns, connect from inside it (e.g. via nsenter) instead of net.connect here.
 */

export interface ListeningPort {
  port: number;
  /** Address the session bound (0.0.0.0 / :: mean all interfaces). */
  address: string;
}

export interface RawListener extends ListeningPort {
  inode: string;
  /** uid that owns the listening socket (/proc/net/tcp column 8). */
  uid: number;
}

/** Manual-tunnel limits: the port must be listened on by the session's uid, and by no other uid. */
export interface ManualTunnelOptions {
  denyPorts: readonly number[];
  /** uid the session's processes run as; null when unknown, which refuses every manual tunnel. */
  uid: number | null;
  /** Every LISTEN socket on the host (all sandboxes share the network namespace). */
  listeners: readonly RawListener[];
}

/**
 * Manual tunnels are fail-closed: the session's uid must be known, must listen on the port, and no other uid may.
 * Re-check right before connecting (see server.ts): while the owner holds the port, no other uid can bind it
 * (SO_REUSEPORT requires the same effective uid), so a port that passes here cannot be swapped for another tenant's.
 */
export function manualPortOwned(listeners: readonly RawListener[], port: number, uid: number | null): boolean {
  if (uid === null) return false;
  const onPort = listeners.filter((l) => l.port === port);
  return onPort.length > 0 && onPort.every((l) => l.uid === uid);
}

const TCP_LISTEN = "0A";
const HIGH_WATER = 1024 * 1024;
const MIN_MANUAL_PORT = 1024;
/** Never tunnel these on a manual request: the database default, plus the runtime's own listen port (added by the caller). */
export const MANUAL_DENY_PORTS: readonly number[] = [5432];

function hexToIpv4(hex: string): string {
  const n = Number.parseInt(hex, 16);
  return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff].join(".");
}

function hexToIpv6(hex: string): string {
  // /proc prints four 32-bit words, each in host (little-endian) byte order.
  const bytes: number[] = [];
  for (let i = 0; i < 32; i += 8) {
    for (let j = 6; j >= 0; j -= 2) bytes.push(Number.parseInt(hex.slice(i + j, i + j + 2), 16));
  }
  if (bytes.every((b) => b === 0)) return "::";
  if (bytes.slice(0, 15).every((b) => b === 0) && bytes[15] === 1) return "::1";
  if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) return bytes.slice(12).join(".");
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  return groups.join(":");
}

/** Parse the contents of /proc/net/tcp or /proc/net/tcp6, keeping LISTEN sockets only. */
export function parseProcNetTcp(text: string, v6: boolean): RawListener[] {
  const out: RawListener[] = [];
  for (const line of text.split("\n").slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 10 || cols[3] !== TCP_LISTEN) continue;
    const [addr, portHex] = cols[1].split(":");
    const port = Number.parseInt(portHex ?? "", 16);
    const inode = cols[9];
    const uid = Number.parseInt(cols[7], 10);
    if (!addr || !Number.isInteger(port) || port < 1 || port > 65535 || !inode || inode === "0" || !Number.isInteger(uid)) continue;
    out.push({ port, address: v6 ? hexToIpv6(addr) : hexToIpv4(addr), inode, uid });
  }
  return out;
}

/** Match listeners to the socket inodes a session owns; one entry per port, sorted. */
export function selectSessionPorts(listeners: RawListener[], inodes: ReadonlySet<string>): ListeningPort[] {
  const byPort = new Map<number, ListeningPort>();
  for (const l of listeners) {
    if (inodes.has(l.inode) && !byPort.has(l.port)) byPort.set(l.port, { port: l.port, address: l.address });
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

/** Port of a postgres connection string, or 0 when it has none or cannot be parsed. */
export function databasePort(databaseUrl: string): number {
  try { return Number.parseInt(new URL(databaseUrl).port, 10) || 0; } catch { return 0; }
}

/** Where the runtime should connect to reach a listener, or null when the port is not a detected listener. */
export function tunnelTarget(
  ports: ListeningPort[],
  port: number,
  manual?: ManualTunnelOptions,
): { host: string; port: number } | null {
  const found = ports.find((p) => p.port === port);
  if (!found) {
    // Explicit user request for a port detection has not seen (yet): loopback only, unprivileged, never a Floq internal port.
    if (!manual || !Number.isInteger(port) || port < MIN_MANUAL_PORT || port > 65535 || manual.denyPorts.includes(port)) return null;
    // All sandboxes share the host network namespace: only a port the session's own uid listens on (fail closed).
    if (!manualPortOwned(manual.listeners, port, manual.uid)) return null;
    return { host: "127.0.0.1", port };
  }
  const host = found.address === "0.0.0.0" ? "127.0.0.1" : found.address === "::" ? "::1" : found.address;
  return { host, port };
}

interface Process { pid: number; name: string }

/** `root` and every process below it, parents first. */
async function processTree(root: number): Promise<Process[]> {
  const children = new Map<number, Process[]>();
  let first: Process = { pid: root, name: "" };
  for (const entry of await readdir("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const line = await readFile(`/proc/${entry}/stat`, "utf8");
      const end = line.lastIndexOf(")");
      const process = { pid: Number(entry), name: line.slice(line.indexOf("(") + 1, end) };
      if (process.pid === root) first = process;
      const ppid = Number.parseInt(line.slice(end + 2).split(" ")[1], 10);
      const list = children.get(ppid) ?? [];
      list.push(process);
      children.set(ppid, list);
    } catch { /* process exited */ }
  }
  const all = [first];
  for (let i = 0; i < all.length; i++) all.push(...(children.get(all[i].pid) ?? []));
  return all;
}

const descendants = async (root: number): Promise<number[]> => (await processTree(root)).map((p) => p.pid);

/** Whether a terminal runs something besides its sandbox and its shell: a build, a dev server, also one in the background. */
export const hasPrograms = (tree: readonly { name: string }[]): boolean => tree.filter((p) => !/^(floq-)?bwrap$/.test(p.name)).length > 1;

export async function terminalIsBusy(pid: number | null): Promise<boolean> {
  if (pid !== null && process.platform === "win32") return windowsTerminalIsBusy(pid);
  if (pid === null || process.platform !== "linux") return false;
  try { return hasPrograms(await processTree(pid)); } catch { return false; }
}

const SOCKET = /socket:\[(\d+)\]/;

/** The sockets one process holds; null when Linux does not let this process look. */
async function ownSockets(pid: number): Promise<string[] | null> {
  let fds: string[];
  try { fds = await readdir(`/proc/${pid}/fd`); } catch (error) { return refused(error) ? null : []; }
  const inodes: string[] = [];
  for (const fd of fds) {
    try {
      const match = SOCKET.exec(await readlink(`/proc/${pid}/fd/${fd}`));
      if (match) inodes.push(match[1]);
    } catch (error) { if (refused(error)) return null; /* otherwise the fd was closed */ }
  }
  return inodes;
}
const refused = (error: unknown) => ["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "");

/** How to list the sockets of `pids` as their own user. Never as root: that would be this process again. */
export function socketHelperArgv(uid: number, gid: number, pids: readonly number[]): { file: string; args: string[] } {
  if (![uid, gid, ...pids].every((n) => Number.isInteger(n) && n > 0)) throw new Error("invalid id");
  return {
    file: "setpriv",
    args: [`--reuid=${uid}`, `--regid=${gid}`, "--clear-groups", "--no-new-privs", "--inh-caps=-all", "--bounding-set=-all", "find", ...pids.map((pid) => `/proc/${pid}/fd`), "-maxdepth", "1", "-lname", "socket:*", "-printf", "%l\\n"],
  };
}

/**
 * Sockets held by these processes. Reading another user's /proc/<pid>/fd takes CAP_SYS_PTRACE, which the runtime does not
 * have (docker-compose.yml, floq-runtime.service): agents run as their own user, so that user is asked instead.
 */
async function socketInodes(pids: number[]): Promise<Set<string>> {
  const inodes = new Set<string>();
  const others = new Map<string, { uid: number; gid: number; pids: number[] }>();
  for (const pid of pids) {
    const found = await ownSockets(pid);
    if (found) { for (const inode of found) inodes.add(inode); continue; }
    try {
      const { uid, gid } = await stat(`/proc/${pid}`);
      if (!uid || !gid) continue;
      const group = others.get(`${uid}:${gid}`) ?? { uid, gid, pids: [] };
      group.pids.push(pid);
      others.set(`${uid}:${gid}`, group);
    } catch { /* process exited */ }
  }
  for (const group of others.values()) {
    const { file, args } = socketHelperArgv(group.uid, group.gid, group.pids);
    // find exits with 1 when a process ended meanwhile; what it printed until then still counts.
    const out = await new Promise<string>((resolve) => execFile(file, args, { timeout: 5000, maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH } }, (_error, stdout) => resolve(stdout)));
    for (const line of out.split("\n")) { const match = SOCKET.exec(line); if (match) inodes.add(match[1]); }
  }
  return inodes;
}

/**
 * /proc/net/tcp and tcp6 of the host (netnsPid undefined), or of the network namespace the process lives in. With a
 * per-user netns, null (no live process to read the namespace from) yields NO tables: it must never fall back to the host's.
 */
async function readTcpTables(netnsPid?: number | null): Promise<[string, string]> {
  if (netnsPid === null) return ["", ""];
  const [p4, p6] = netnsPid !== undefined ? procNetTcpPaths(netnsPid) : ["/proc/net/tcp", "/proc/net/tcp6"];
  return Promise.all([readFile(p4, "utf8").catch(() => ""), readFile(p6, "utf8").catch(() => "")]);
}

/** Every LISTEN socket on the host (v4 + v6), or in the per-user namespace of `netnsPid`. Empty off Linux or on read failure. */
export async function listAllListeners(netnsPid?: number | null): Promise<RawListener[]> {
  if (process.platform !== "linux") return [];
  const [v4, v6] = await readTcpTables(netnsPid);
  return [...parseProcNetTcp(v4, false), ...parseProcNetTcp(v6, true)];
}

/** TCP ports the process tree rooted at `pid` is listening on. Empty on macOS or on any read failure. */
export async function listSessionPorts(pid: number | null, inNetns = false): Promise<ListeningPort[]> {
  if (pid !== null && process.platform === "win32") return windowsSessionPorts(pid).catch(() => []);
  if (pid === null || process.platform !== "linux") return [];
  try {
    const inodes = await socketInodes(await descendants(pid));
    if (!inodes.size) return [];
    // With a per-user netns the session's sockets live in ITS namespace: read that process's net tables, not the host's.
    const [v4, v6] = await readTcpTables(inNetns ? pid : undefined);
    return selectSessionPorts([...parseProcNetTcp(v4, false), ...parseProcNetTcp(v6, true)], inodes);
  } catch {
    return [];
  }
}

/** Pipe one WebSocket (binary frames) to one TCP connection, with backpressure and close propagation. */
export function pipeTunnel(ws: WebSocket, target: { host: string; port: number }, connectFn: (target: { host: string; port: number }) => Duplex = connect): Duplex {
  const socket = connectFn({ host: target.host, port: target.port });
  const closeBoth = (code = 1000, reason = "") => {
    socket.destroy();
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code, reason);
  };
  socket.on("data", (chunk) => {
    if (ws.readyState !== ws.OPEN) return;
    ws.send(chunk, { binary: true }, () => { if (ws.bufferedAmount < HIGH_WATER) socket.resume(); });
    if (ws.bufferedAmount > HIGH_WATER) socket.pause();
  });
  socket.on("end", () => closeBoth());
  socket.on("close", () => closeBoth());
  socket.on("error", () => closeBoth(1011, "Connection to the port failed"));
  ws.on("message", (raw, isBinary) => {
    if (!isBinary) return;
    const data = Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw as ArrayBuffer);
    if (!socket.write(data)) {
      ws.pause();
      socket.once("drain", () => ws.resume());
    }
  });
  ws.on("close", () => socket.destroy());
  ws.on("error", () => socket.destroy());
  return socket;
}
