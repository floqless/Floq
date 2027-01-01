import { randomUUID } from "node:crypto";
import { badRequest, conflict, forbidden } from "./errors.js";

interface Request { id: string; args: string[] }
interface Lease {
  owner: string;
  manual?: boolean;
  timer: NodeJS.Timeout;
  pending?: { request: Request; delivered: boolean; finish: (result: string) => void };
}

// Only the authenticated desktop can grant control. No page content is persisted.
export class ChatBrowserRelay {
  constructor(private readonly device: "Browser" | "TinyDroid" = "Browser") {}

  private leases = new Map<string, Lease>();

  poll(user: string, session: string, body: Record<string, unknown>) {
    const key = JSON.stringify([user, session]);
    const owner = body.owner;
    if (typeof owner !== "string" || !/^[a-f0-9-]{36}$/i.test(owner)) throw badRequest(`Invalid ${this.device} owner`);
    let lease = this.leases.get(key);
    if (body.stop) {
      if (lease?.owner === owner) this.stop(key, lease);
      return { request: null };
    }
    if (lease && lease.owner !== owner) throw conflict(`This agent already controls another ${this.device} panel`);
    const timer = setTimeout(() => {
      const active = this.leases.get(key);
      if (active?.timer === timer) this.stop(key, active);
    }, this.device === "TinyDroid" ? 20000 : 5000);
    timer.unref();
    if (!lease) {
      lease = { owner, timer };
      this.leases.set(key, lease);
    } else {
      clearTimeout(lease.timer);
      lease.timer = timer;
    }
    lease.manual = body.manual === true;
    if (lease.manual) {
      lease.pending?.finish("User took control");
      delete lease.pending;
      return { request: null };
    }
    const task = lease.pending;
    if (task && body.id === task.request.id && typeof body.result === "string") {
      const shot = this.device === "TinyDroid" && task.request.args[0] === "shot";
      task.finish(shot && body.result.startsWith("png:")
        ? (body.result.length <= 12 * 1024 * 1024 + 4 ? body.result : "Screenshot too large")
        : body.result.slice(0, 16000));
      delete lease.pending;
    } else if (task && !task.delivered) {
      task.delivered = true;
      return { request: task.request };
    }
    return { request: null };
  }

  private stop(key: string, lease: Lease) {
    clearTimeout(lease.timer);
    this.leases.delete(key);
    lease.pending?.finish(`${this.device} control ended`);
  }

  execute(user: string, session: string, args: unknown) {
    const lease = this.leases.get(JSON.stringify([user, session]));
    if (!lease) throw forbidden(`No active ${this.device} panel in this chat. Run ${this.device === "Browser" ? "floq browser chat open" : "floq tinydroid start"} first.`);
    if (lease.manual) throw forbidden("The user has control. Wait for them to return control to agents.");
    if (lease.pending) throw conflict(`A ${this.device} action is already running`);
    if (this.device === "TinyDroid") {
      if (!validTinyInput(args)) throw badRequest("Invalid TinyDroid command");
    } else if (!Array.isArray(args) || args.length > 3 || !args.every((a) => typeof a === "string" && a.length <= 2048)
        || !["read", "go", "click", "fill", "enter", "scroll", "back", "forward", "reload"].includes(args[0])) throw badRequest("Invalid chat browser command");
    return new Promise<string>((resolve) => {
      const request = { id: randomUUID(), args };
      const timeout = setTimeout(() => {
        if (lease.pending?.request === request) delete lease.pending;
        resolve("Action timed out. Check the screen before retrying.");
      }, this.device === "TinyDroid" && args[0] === "open" ? 18000 : 10000);
      lease.pending = { request, delivered: false, finish: (result) => { clearTimeout(timeout); resolve(result); } };
    });
  }
}

function validTinyInput(args: unknown): args is string[] {
  if (!Array.isArray(args) || args.length > 5 || !args.every(a => typeof a === "string" && a.length <= 2048)) return false;
  const [command, ...values] = args;
  switch (command) {
    case "read": case "shot": case "back": case "home": case "enter": return !values.length;
    case "open": return values.length === 1 && values[0].length <= 255 && /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(values[0]);
    case "type": return values.length === 1 && /^[\p{L}\p{M}\p{N} ._@-]+$/u.test(values[0]);
    case "tap": case "swipe":
      return values.length === (command === "tap" ? 2 : 4) && values.every(v => /^\d{1,4}$/.test(v));
    default: return false;
  }
}

type Desktop = (frame: { type: "panel-launch"; id: string; session: string; kind: "browser" | "tiny" }) => void;

// One desktop handles a launch. Only that same authenticated socket may acknowledge it.
export class PanelLaunches {
  private desktops = new Map<string, Set<Desktop>>();
  private pending = new Map<string, { desktop: Desktop; id: string; finish: (error?: string) => void }>();

  connect(user: string, desktop: Desktop) {
    const peers = this.desktops.get(user) ?? new Set<Desktop>();
    peers.add(desktop);
    this.desktops.set(user, peers);
    return () => {
      peers.delete(desktop);
      if (!peers.size) this.desktops.delete(user);
      const task = this.pending.get(user);
      if (task?.desktop === desktop) task.finish("Floq desktop disconnected.");
    };
  }

  acknowledge(user: string, desktop: Desktop, id: string, error?: string) {
    const task = this.pending.get(user);
    if (task && task.desktop === desktop && task.id === id) task.finish(error);
  }

  open(user: string, session: string, kind: "browser" | "tiny") {
    const desktop = [...(this.desktops.get(user) ?? [])].pop();
    if (!desktop) throw conflict("Floq Native on Windows must be connected.");
    if (this.pending.has(user)) throw conflict("A panel is already opening.");
    return new Promise<void>((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => finish("Panel did not become ready. Check Floq Native."), 45000);
      const finish = (error?: string) => {
        clearTimeout(timer);
        this.pending.delete(user);
        if (error) reject(conflict(error.slice(0, 240)));
        else resolve();
      };
      this.pending.set(user, { desktop, id, finish });
      try { desktop({ type: "panel-launch", id, session, kind }); }
      catch { finish("Floq desktop disconnected."); }
    });
  }
}
