import { randomUUID } from "node:crypto";
import { badRequest, conflict, forbidden } from "./errors.js";

interface Request { id: string; args: string[] }
interface Lease {
  owner: string;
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
    }, this.device === "TinyDroid" ? 12000 : 5000);
    timer.unref();
    if (!lease) {
      lease = { owner, timer };
      this.leases.set(key, lease);
    } else {
      clearTimeout(lease.timer);
      lease.timer = timer;
    }
    const task = lease.pending;
    if (task && body.id === task.request.id && typeof body.result === "string") {
      task.finish(body.result.slice(0, 16000));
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
    if (!lease) throw forbidden(`No access to the ${this.device} panel in this chat. Respect manual takeover.`);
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
      }, 10000);
      lease.pending = { request, delivered: false, finish: (result) => { clearTimeout(timeout); resolve(result); } };
    });
  }
}

function validTinyInput(args: unknown): args is string[] {
  if (!Array.isArray(args) || args.length > 5 || !args.every(a => typeof a === "string" && a.length <= 2048)) return false;
  const [command, ...values] = args;
  switch (command) {
    case "read": case "back": case "home": case "enter": return !values.length;
    case "type": return values.length === 1 && /^[a-zA-Z0-9 ._@-]+$/.test(values[0]);
    case "tap": case "swipe":
      return values.length === (command === "tap" ? 2 : 4) && values.every(v => /^\d{1,4}$/.test(v));
    default: return false;
  }
}
