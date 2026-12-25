// Desktop-only store for "route the agent browser's traffic through this computer" (docs/design/browser-user-egress.md §4/§5.FE).
// The relay itself is Rust (src-tauri/src/egress.rs); this file holds the per-machine choice, the policy and the live status.
import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { RuntimeClient } from "@/lib/runtime/client";
import type { BrowserEgress, BrowserEgressMode, BrowserState } from "@/lib/runtime/browser-types";

/** Fired on `window` (detail: the new mode) after the mode setting changed so the relay host reacts without waiting for its poll. */
export const EGRESS_SETTINGS_EVENT = "floq:browser-egress-settings";

/** The relay needs the desktop app: the connection to the runtime and the TCP sockets live in Rust. */
export const egressSupported = () => isTauri();

export interface EgressRecent { host: string; port: number; bytes: number; start: number; end: number; result: string }
/** Mirror of the Rust `Status` (egress://status) and, with `recent`, of `egress_status`. */
export interface EgressStatus {
  running: boolean;
  /** off | connecting | up | standby | paused | error */
  state: "off" | "connecting" | "up" | "standby" | "paused" | "error";
  error: string | null;
  streams: number;
  bytesPerMin: number;
  rttMs: number | null;
  usedToday: number;
  dailyCap: number;
  machine: string | null;
  recent?: EgressRecent[];
}
/** allowedNetworks: private networks (a company VPN, an intranet) the agent browser may reach through this computer, any port: "10.1.32.0/24" or "10.1.32.254". */
export interface EgressPolicy { allowOtherPorts: boolean; dailyCapBytes: number; allowedNetworks: string[] }

export const GIB = 1024 ** 3;
export const DEFAULT_POLICY: EgressPolicy = { allowOtherPorts: false, dailyCapBytes: 10 * GIB, allowedNetworks: [] };

/** "10.1.32.0/24" or a bare address; v4 prefixes /8../32, v6 /32../128. Same rule as the desktop guard (egress.rs parse_net). */
export function parseNetwork(entry: string): string | null {
  const t = entry.trim();
  const [addr, p, extra] = t.split("/");
  if (extra !== undefined || !addr) return null;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  const v6 = !v4 && /^[0-9a-f:]+$/i.test(addr) && addr.includes(":");
  if (!v4 && !v6) return null;
  if (v4 && v4.slice(1).some((n) => Number(n) > 255)) return null;
  const max = v4 ? 32 : 128, min = v4 ? 8 : 32;
  const prefix = p === undefined ? max : /^\d{1,3}$/.test(p) ? Number(p) : NaN;
  if (!(prefix >= min && prefix <= max)) return null;
  if (v4 && (Number(v4[1]) === 127 || Number(v4[1]) === 0 || (Number(v4[1]) === 169 && Number(v4[2]) === 254))) return null;
  return p === undefined ? addr : `${addr}/${prefix}`;
}

/** Private IPv4 space a VPN or intranet uses (RFC1918 and CGNAT): the only blocked destinations worth asking about. */
export function isPrivateV4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}(?::\d+)?$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** Networks the agent browser was just refused that the user could allow: private IPv4 literals, not allowed yet, not asked yet. */
export function blockedNetworksToAsk(recent: EgressRecent[] | undefined, allowed: string[], asked: ReadonlySet<string>): Array<{ network: string; host: string }> {
  const out = new Map<string, { network: string; host: string }>();
  for (const r of recent ?? []) {
    if (!/^denied/.test(r.result) || !isPrivateV4(r.host)) continue;
    const network = networkOf(r.host);
    if (!network || allowed.includes(network) || allowed.includes(r.host) || asked.has(network) || out.has(network)) continue;
    out.set(network, { network, host: r.port === 443 || r.port === 80 ? r.host : `${r.host}:${r.port}` });
  }
  return [...out.values()];
}

/** The /24 around a blocked private IPv4 destination ("10.1.32.254:44300" -> "10.1.32.0/24"), for the one-click allow. */
export function networkOf(host: string): string | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}(?::\d+)?$/.exec(host);
  return m ? parseNetwork(`${m[1]}.${m[2]}.${m[3]}.0/24`) : null;
}
const HERE_KEY = "floq.browserEgress.here";
const POLICY_KEY = "floq.browserEgress.policy";

interface State {
  here: boolean;
  policy: EgressPolicy;
  status: EgressStatus | null;
  /** When the relay last went "up" on this computer (epoch ms), null while it is not up. */
  upSince: number | null;
  /** The user pressed Stop, and the runtime has not said yet that the browser left the connection. */
  stopAsked: boolean;
  /** A Stop save failed or timed out without an authoritative confirmation yet. */
  stopUnconfirmed: boolean;
}

function readLocal(): State {
  let here = false;
  let policy = DEFAULT_POLICY;
  try {
    here = localStorage.getItem(HERE_KEY) === "1";
    const raw = localStorage.getItem(POLICY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<EgressPolicy>;
      policy = {
        allowOtherPorts: parsed.allowOtherPorts === true,
        dailyCapBytes: typeof parsed.dailyCapBytes === "number" && parsed.dailyCapBytes > 0 ? parsed.dailyCapBytes : DEFAULT_POLICY.dailyCapBytes,
        allowedNetworks: Array.isArray(parsed.allowedNetworks) ? parsed.allowedNetworks.map((n) => (typeof n === "string" ? parseNetwork(n) : null)).filter((n): n is string => !!n).slice(0, 32) : [],
      };
    }
  } catch { /* storage unavailable: defaults (off) */ }
  return { here, policy, status: null, upSince: null, stopAsked: false, stopUnconfirmed: false };
}

let state: State = readLocal();
const listeners = new Set<() => void>();
function set(next: State) { state = next; listeners.forEach((l) => l()); }

export function useBrowserEgress(): State {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => state, () => state);
}

/**
 * Generation fence for Stop acknowledgement:
 * - stopGen increments when Stop is requested and when its save is acknowledged.
 * - stopAckGen is null while Stop is unacknowledged; otherwise the generation of the ack.
 * Only a status request started at or after stopAckGen may clear stopAsked.
 */
let stopGen = 0;
let stopAckGen: number | null = 0;

/** Snapshot taken right before calling client.browserStatus(). */
export const routeCheckToken = (): number => stopGen;

/** Whether a status check started with token is fresh enough to confirm the latest Stop. */
export const isRouteTokenFresh = (token: number | undefined): boolean =>
  stopAckGen !== null && token !== undefined && token >= stopAckGen;

const browserNotRunning = (browserState: BrowserState | undefined, egress: BrowserEgress | null | undefined): boolean => {
  if (egress?.effective === "desktop") return false;
  return browserState === "stopped" || browserState === "disabled" || browserState === "unavailable";
};

/** Current stop generation (read synchronously before an async write so its rejection fences only itself). */
export const currentStopGen = (): number => stopGen;

/** Mark the given (or current) unacknowledged stop as unconfirmed before starting a post-write read. */
export function markStopUnconfirmed(forGen?: number): number | undefined {
  if (!state.stopAsked || stopAckGen !== null) return undefined;
  if (forGen !== undefined && forGen !== stopGen) return undefined;
  if (!state.stopUnconfirmed) set({ ...state, stopUnconfirmed: true });
  return forGen ?? stopGen;
}

/** Reconcile an unconfirmed stop when an authoritative post-write settings read confirms the runtime is on server mode. */
export function reconcileStopUnconfirmed(mode: BrowserEgressMode | undefined, stopGenAtRead?: number) {
  if (!state.stopUnconfirmed && !(state.stopAsked && stopAckGen === null)) return;
  if (stopGenAtRead !== undefined && stopGenAtRead !== stopGen) return;
  if (mode === "server") {
    stopAckGen = ++stopGen;
    set({ ...state, stopUnconfirmed: false });
  }
}

/** What the runtime says about the route: it ends a stop only after ack (or on a fresh authoritative server/stopped status for an unconfirmed stop), never while effective is desktop. */
export function noteRoute(egress: BrowserEgress | null | undefined, token?: number, browserState?: BrowserState) {
  if (!state.stopAsked) return;
  const confirmedServer = !!egress && egress.mode === "server" && egress.effective === "server";
  const settled = confirmedServer || browserNotRunning(browserState, egress);
  if (!settled) return;
  if (isRouteTokenFresh(token)) {
    set({ ...state, stopAsked: false, stopUnconfirmed: false });
    return;
  }
  if (state.stopUnconfirmed && token !== undefined && token >= stopGen) {
    stopAckGen = ++stopGen;
    set({ ...state, stopAsked: false, stopUnconfirmed: false });
  }
}

/** Whether THIS machine is the one egressing. Per machine, in local storage; the mode itself is a runtime setting. */
export function setEgressHere(here: boolean) {
  try { localStorage.setItem(HERE_KEY, here ? "1" : "0"); } catch { /* ignore */ }
  set({ ...state, here });
}
/** The current policy outside React (toast actions run after the render that created them). */
export const getEgressPolicy = (): EgressPolicy => state.policy;
export function setEgressPolicy(policy: EgressPolicy) {
  try { localStorage.setItem(POLICY_KEY, JSON.stringify(policy)); } catch { /* ignore */ }
  set({ ...state, policy });
}
export function setEgressStatus(status: EgressStatus | null) {
  const up = status?.state === "up";
  // egress://status events carry no recent list; keep the last one instead of dropping it (the popover list blinked off and on every event).
  const merged = status && status.recent === undefined && state.status?.recent ? { ...status, recent: state.status.recent } : status;
  set({ ...state, status: merged, upSince: up ? state.upSince ?? Date.now() : null });
}

const message = (error: unknown) => (typeof error === "string" ? error : error instanceof Error ? error.message : "Could not start the connection relay");

export async function startEgress(client: RuntimeClient, policy: EgressPolicy): Promise<void> {
  if (!egressSupported()) throw new Error("Available in the desktop app");
  if (!client.token) throw new Error("Sign in first");
  try {
    await invoke("egress_start", { url: client.browserEgressUrl(), token: client.token, policy });
  } catch (error) { throw new Error(message(error)); }
}

/** The kill switch: closes the WebSocket and every stream at once. False when the relay did not confirm it. */
export async function stopEgress(): Promise<boolean> {
  const stopped = !egressSupported() || await invoke("egress_stop").then(() => true, () => false);
  setEgressStatus(null);
  return stopped;
}

/** Counts the user's choices about the route, so one that is still being prepared does not undo a later one. */
let choices = 0;

/** Stops the relay here first, then lets `save` switch the setting off for every computer. Rejects with what is still open. */
export async function stopRouting(save: (myStop: number) => Promise<unknown>): Promise<void> {
  choices++;
  const myStop = ++stopGen;
  stopAckGen = null;
  set({ ...state, stopAsked: true, stopUnconfirmed: false });
  setEgressHere(false);
  // Asked for at once: nothing the user chose before may be saved after it.
  const saved = save(myStop).then(
    () => null,
    (error: unknown) => {
      if (stopGen === myStop) set({ ...state, stopUnconfirmed: true });
      return { error };
    },
  );
  const stopped = await stopEgress();
  const failure = await saved;
  if (!failure && stopGen === myStop) {
    stopAckGen = ++stopGen;
    set({ ...state, stopUnconfirmed: false });
  }
  if (failure) {
    if (stopGen === myStop && !state.stopUnconfirmed) set({ ...state, stopUnconfirmed: true });
    const { error } = failure;
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(stopped
      ? `This computer stopped, but the server did not save the change, so another computer of yours may still be used. Try again. (${why})`
      : `The relay on this computer did not confirm that it stopped, and the server did not save the change. Try again, or close Floq here. (${why})`);
  }
  if (!stopped) throw new Error("The setting is off, but the relay on this computer did not confirm that it stopped. Restart Floq here to be sure.");
}

export async function refreshEgressStatus(): Promise<EgressStatus | null> {
  if (!egressSupported()) return null;
  try {
    const status = await invoke<EgressStatus>("egress_status");
    setEgressStatus(status);
    return status;
  } catch { return null; }
}

/** After a save that failed or has no answer: every screen shows what the runtime has, not what was last on screen. */
export function showSavedRoute(client: RuntimeClient, stopGenAtRead?: number) {
  void client.settings().then((s) => {
    if (stopGenAtRead !== undefined && stopGenAtRead !== stopGen) return;
    reconcileStopUnconfirmed(s.agentBrowserEgress, stopGenAtRead);
    window.dispatchEvent(new CustomEvent(EGRESS_SETTINGS_EVENT, { detail: s.agentBrowserEgress ?? "server" }));
  }, () => undefined);
}

/**
 * The kill switch everywhere (footer, indicator, tray): this computer stops relaying at once and the runtime setting goes back to "server",
 * so no other computer of the user's picks it up either. Resolves when the setting is saved: the running browser changes its route later.
 */
export async function stopUsingMyConnection(client: RuntimeClient): Promise<void> {
  await stopRouting(async (myStop) => {
    try { await client.updateSettings({ agentBrowserEgress: "server" }); }
    catch (error) {
      const gen = markStopUnconfirmed(myStop);
      if (gen !== undefined) showSavedRoute(client, gen);
      throw error;
    }
    window.dispatchEvent(new CustomEvent(EGRESS_SETTINGS_EVENT, { detail: "server" }));
  });
}

/** Turns routing through this computer back on (same as the Settings switch): keeps "desktop-fallback" if that was chosen. */
export async function startUsingMyConnection(client: RuntimeClient): Promise<void> {
  if (!egressSupported()) throw new Error("Available in the desktop app");
  const mine = ++choices;
  // Capture the last seen revision synchronously at the click, before any await.
  const routeState = typeof client.routeState === "function" ? client.routeState() : undefined;
  if (routeState?.stopping) throw new Error("Still stopping. Try again in a moment.");
  if (routeState && !routeState.known) {
    void client.settings().catch(() => undefined);
    throw new Error("Could not check the current setting. Try again.");
  }
  const current = await client.settings().then((s) => s.agentBrowserEgress, () => undefined);
  if (mine !== choices) throw new Error("It was stopped in the meantime.");
  const mode: BrowserEgressMode = current === "desktop-fallback" ? "desktop-fallback" : "desktop";
  set({ ...state, stopAsked: false, stopUnconfirmed: false });
  setEgressHere(true);
  const patch = routeState ? { agentBrowserEgress: mode, agentBrowserEgressRevision: routeState.revision } : { agentBrowserEgress: mode };
  let saved: { agentBrowserEgress?: BrowserEgressMode } | undefined;
  try {
    saved = await client.updateSettings(patch);
  } catch (error) { setEgressHere(false); showSavedRoute(client); throw error; }
  if (mine !== choices) throw new Error("It was stopped in the meantime.");
  const actual = saved?.agentBrowserEgress ?? mode;
  if (actual === "server") {
    setEgressHere(false);
    set({ ...state, stopAsked: false, stopUnconfirmed: false });
    window.dispatchEvent(new CustomEvent(EGRESS_SETTINGS_EVENT, { detail: "server" }));
    throw new Error("Your connection was stopped since. Turn it on again if you still want agents to use it.");
  }
  window.dispatchEvent(new CustomEvent(EGRESS_SETTINGS_EVENT, { detail: actual }));
}

/** Destination hosts of the recent connections, most used first (host:port, count, bytes). */
export function topDestinations(recent: EgressRecent[] | undefined, max = 5): Array<{ host: string; count: number; bytes: number; denied: number }> {
  const by = new Map<string, { host: string; count: number; bytes: number; denied: number }>();
  for (const r of recent ?? []) {
    const key = r.port === 443 || r.port === 80 ? r.host : `${r.host}:${r.port}`;
    const e = by.get(key) ?? { host: key, count: 0, bytes: 0, denied: 0 };
    e.count++; e.bytes += r.bytes; if (/^(denied|refused)/.test(r.result)) e.denied++;
    by.set(key, e);
  }
  return [...by.values()].sort((a, b) => b.count - a.count || b.bytes - a.bytes).slice(0, max);
}

/** Whether the relay should be running: this machine chose it AND the user's mode wants a desktop. */
export const relayWanted = (here: boolean, mode: BrowserEgressMode) => here && mode !== "server";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < GIB) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / GIB).toFixed(2)} GB`;
}

/** One line for Settings and the indicator. */
export function describeEgress(status: EgressStatus | null): string {
  if (!status || status.state === "off") return "Off on this computer";
  switch (status.state) {
    case "connecting": return status.error ? `Connecting… (${status.error})` : "Connecting to the server…";
    case "standby": return "Another computer of yours is being used";
    case "paused": return status.error ?? "Paused: limit reached";
    case "error": return status.error ?? "Could not connect";
    default: return status.streams > 0 ? `Agent browser is using your connection · ${status.streams} connection${status.streams === 1 ? "" : "s"}` : "Connected, idle";
  }
}

/** The running browser does not use the chosen connection yet: the runtime restarts it when no page is loading or in use. */
export const routeSwitching = (egress: BrowserEgress): boolean =>
  egress.mode === "server" ? egress.effective === "desktop" : egress.effective === "server" && egress.state === "up" && !egress.override;

/**
 * The connection websites see, for the grant on Permissions; null when nothing is granted. The runtime knows it, also when another
 * computer relays: `egress` is its answer, undefined while loading and null when it could not be read. `here`: this computer relays.
 * `stopAsked`: a stop the runtime has not confirmed; not knowing the route is no proof that it is over.
 */
export function describeRoute(egress: BrowserEgress | null | undefined, mode: BrowserEgressMode | undefined, here: boolean, stopAsked = false): string | null {
  const chosen = egress?.mode ?? mode;
  if (egress && routeSwitching(egress) && chosen === "server") return `Switching to Floq's server. The setting is saved, but until the browser has restarted websites may still see ${egress.machine ? `the address of your computer ${egress.machine}` : "the address of a computer of yours"}. A page in use can delay this by a minute or two.`;
  if ((!chosen || chosen === "server") && stopAsked && (!egress || egress.effective !== "server")) return "Switching to Floq's server. The setting is saved, but Floq could not check yet whether the browser has left the connection of your computer.";
  if (!chosen || chosen === "server") return null;
  if (egress === undefined) return "Checking which connection is in use.";
  if (egress === null) return "Allowed. Could not read which connection is in use.";
  const who = here ? "this computer" : egress.machine ? `another computer of yours, ${egress.machine}` : "another computer of yours";
  if (egress.override) return "Set aside for now: websites see Floq's server until your computer reconnects.";
  if (egress.state === "down" && egress.effective === "server" && chosen === "desktop") return "No computer of yours is connected. Websites see Floq's server until the browser has restarted; after that it has no internet.";
  if (egress.state === "down") return chosen === "desktop-fallback"
    ? "On standby: no computer of yours is connected, so websites see Floq's server. It takes over when one connects."
    : "Paused: no computer of yours is connected, so the browser has no internet.";
  if (egress.effective === "server") return `Changing to ${who}. Websites see Floq's server until the browser has restarted.`;
  return `Websites see the address and location of ${who}.`;
}

export interface EgressBadge { label: string; tone: "green" | "neutral" | "amber"; title: string; paused: boolean }
/** Browser node header badge (design §4.2). null while the runtime has not said anything (older runtimes: no badge). */
export function egressBadge(egress: BrowserEgress | null | undefined): EgressBadge | null {
  if (!egress) return null;
  const who = egress.machine ? egress.machine : "your computer";
  const rtt = typeof egress.rttMs === "number" ? ` · ${Math.round(egress.rttMs)} ms` : "";
  if (egress.override) return { label: "via server (this time)", tone: "amber", title: "Websites see Floq's server connection until your computer reconnects", paused: false };
  if (egress.mode === "server") return { label: "via server", tone: "neutral", title: "Websites see Floq's server connection", paused: false };
  if (egress.state === "up") return { label: "via your connection", tone: "green", title: `Websites see your connection, through ${who}${rtt}`, paused: false };
  if (egress.state === "standby") return { label: "via your connection", tone: "green", title: "Through another computer of yours", paused: false };
  if (egress.mode === "desktop-fallback") return { label: "via server (your computer is offline)", tone: "amber", title: "Floq isn't open on your computer, so the server's connection is used", paused: false };
  return { label: "paused", tone: "amber", title: "The browser uses your computer's connection and Floq isn't open there", paused: true };
}
