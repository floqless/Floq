import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { delimiter, join, parse } from "node:path";

/** What Windows programs expect to find. None of it is secret. */
const WINDOWS_NAMES = ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "OS", "USERNAME", "USERDOMAIN", "COMPUTERNAME", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "ProgramData", "ALLUSERSPROFILE", "PUBLIC", "PSModulePath"];

const LOOPBACK = ["localhost", "127.0.0.1", "::1"];

/** The proxy set in Windows, from `reg query` of "Internet Settings"; null when there is none. Programs from Unix only know variables. */
export function parseSystemProxy(output: string): string | null {
  if (!/^\s*ProxyEnable\s+REG_DWORD\s+0x1\s*$/m.test(output)) return null;
  const value = /^\s*ProxyServer\s+REG_SZ\s+(\S+)\s*$/m.exec(output)?.[1];
  if (!value) return null;
  // One address for everything, or one per protocol: "http=a:1;https=b:2".
  const byProtocol = new Map(value.split(";").filter((part) => part.includes("=")).map((part) => part.split("=", 2) as [string, string]));
  const address = byProtocol.size ? byProtocol.get("https") ?? byProtocol.get("http") : value;
  if (!address) return null;
  return /^\w+:\/\//.test(address) ? address : `http://${address}`;
}

function systemProxy(): string | null {
  if (process.platform !== "win32") return null;
  try {
    return parseSystemProxy(execFileSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"], { encoding: "utf8", windowsHide: true, timeout: 5_000 }));
  } catch { return null; }
}

/**
 * Agents use the connection of this computer as it is. A VPN needs nothing; a proxy, and the certificate a company adds,
 * are only found through variables. Read at every start of a terminal, since both come and go. Floq itself is never proxied.
 */
export function connectionEnv(host: NodeJS.ProcessEnv, proxy: () => string | null = systemProxy): Record<string, string> {
  const next: Record<string, string> = {};
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"]) if (host[name]) next[name] = host[name];
  if (!next.HTTP_PROXY && !next.HTTPS_PROXY && !next.ALL_PROXY) {
    const found = proxy();
    if (!found) return next;
    next.HTTP_PROXY = next.HTTPS_PROXY = found;
  }
  next.NO_PROXY = [...new Set([...(host.NO_PROXY ?? "").split(",").map((entry) => entry.trim()).filter(Boolean), ...LOOPBACK])].join(",");
  return next;
}

/**
 * The environment of an agent in the Native engine: its home is the user's folder in Floq, not their Windows profile, so
 * the agents' logins, settings and caches stay apart from the ones the user has outside Floq. This is tidiness, not a
 * sandbox: the program runs as the user and can reach what they can.
 */
export function nativeEnv(home: string, env: Record<string, string>, host: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const drive = parse(home).root.replace(/[\\/]+$/, "");
  const roaming = join(home, "AppData", "Roaming");
  const local = join(home, "AppData", "Local");
  const temp = join(local, "Temp");
  const next: Record<string, string> = {};
  for (const name of WINDOWS_NAMES) if (host[name]) next[name] = host[name];
  Object.assign(next, connectionEnv(host), env, {
    HOME: home,
    USERPROFILE: home,
    HOMEDRIVE: drive,
    HOMEPATH: home.slice(drive.length),
    APPDATA: roaming,
    LOCALAPPDATA: local,
    TEMP: temp,
    TMP: temp,
    // Global npm packages of the agents.
    PATH: [env.PATH, join(roaming, "npm")].filter(Boolean).join(delimiter),
    // Git's own sign-in window would open on the user's screen.
    GCM_INTERACTIVE: "never",
  });
  if (host.FLOQ_GIT_BASH) next.CLAUDE_CODE_GIT_BASH_PATH = host.FLOQ_GIT_BASH;
  // The image sets the commit hook in /etc/gitconfig.
  if (host.FLOQ_GIT_HOOKS_DIR) {
    const count = Number(next.GIT_CONFIG_COUNT ?? 0);
    next["GIT_CONFIG_KEY_" + count] = "core.hooksPath";
    next["GIT_CONFIG_VALUE_" + count] = host.FLOQ_GIT_HOOKS_DIR.replaceAll("\\", "/");
    next.GIT_CONFIG_COUNT = String(count + 1);
  }
  mkdirSync(temp, { recursive: true });
  mkdirSync(roaming, { recursive: true });
  return next;
}
