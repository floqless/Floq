// Imported first: a fake desktop for the setup screen. Tests change window.__pc (what this computer has) and read window.__calls.
const w = window as unknown as Record<string, any>;
const q = new URLSearchParams(location.search);
const wslState = q.get("wsl") ?? "ready";
const nativeState = q.get("native") ?? "ready";
const dockerState = q.get("docker") ?? "missing";
w.__calls = [];
/** How often the engine does not answer before it does. */
w.__silent = Number(q.get("silent") ?? 0);
w.__pc = {
  engine: null, version: null, installed: false, running: false, healthy: false, url: "http://127.0.0.1:8787", updateAvailable: false,
  options: {
    native: { state: nativeState, freeBytes: nativeState === "lowDisk" ? 3 * 1024 ** 3 : null },
    choosing: q.get("choosing") === "1",
    wsl: { state: wslState, version: "3.0.5", freeBytes: wslState === "lowDisk" ? 3 * 1024 ** 3 : null },
    docker: { state: dockerState, name: dockerState === "missing" ? null : "Docker 29.1.3", canOpen: dockerState === "stopped" },
    dockerData: q.get("data") === "1",
  },
};
if (q.get("installed") === "docker") Object.assign(w.__pc, { engine: "Docker", version: "29.1.3", installed: true });
let nextId = 1;
const callbacks = new Map<number, (event: unknown) => void>();
const listeners = new Map<string, number>();
w.__say = (line: string) => callbacks.get(listeners.get("local-runtime-progress") ?? -1)?.({ event: "local-runtime-progress", id: 1, payload: line });
w.isTauri = true;
w.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
  transformCallback: (callback: (event: unknown) => void) => { callbacks.set(nextId, callback); return nextId++; },
  unregisterCallback() {},
  convertFileSrc: (s: string) => s,
  async invoke(cmd: string, args: any) {
    if (cmd !== "local_runtime_status") w.__calls.push({ cmd, args });
    if (cmd === "plugin:event|listen") { listeners.set(args.event, args.handler); return 1; }
    if (cmd === "local_runtime_status") return structuredClone(w.__pc);
    if (cmd === "local_runtime_pull") return new Promise<void>((resolve, reject) => { w.__pulled = resolve; w.__pullFailed = reject; });
    if (cmd === "local_memory_check") { if (w.__memory) throw w.__memory; return null; }
    if (cmd === "local_runtime_start") { Object.assign(w.__pc, { running: true, healthy: true }); return null; }
    if (cmd === "local_runtime_session" && w.__silent-- > 0) throw "Local runtime is not healthy yet";
    if (cmd === "local_runtime_session") return { token: "t", user: { id: "u", name: "You", email: "owner@floq.invalid" } };
    return null;
  },
};
w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
export {};
