/**
 * Local mode: the runtime on the user's own computer, without a user account (docs/design/bundled-desktop-runtime.md §6a).
 * One fixed owner; the desktop app proves it is the app with a per-install secret and receives an ordinary better-auth
 * session, so userFor, WebSocket revalidation and every /v1 route work as on a server. Off unless FLOQ_LOCAL_MODE is set.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type pg from "pg";
import type { Auth } from "./auth.js";
import { HttpError, badRequest, forbidden, notFound, unauthorized } from "./errors.js";
import { log } from "./logger.js";
import { OrganizationsService } from "./organizations.js";

/** The only user of a local runtime. The email column is required; .invalid can never be delivered to (RFC 2606). */
export const LOCAL_OWNER = { id: "00000000-0000-4000-8000-000000000001", name: "You", email: "owner@floq.invalid" } as const;
export const LOCAL_CAPABILITY = "local-mode";
export const LOCAL_SESSION = { expiresIn: 60 * 60, updateAge: 5 * 60 };

/**
 * What the desktop's Rust side signs: lowercase hex HMAC-SHA256 over the label and its parts joined with "|". The key is
 * the secret file's text without trailing whitespace. One label per use, so an answer for one is never a proof for another.
 */
export const PROOF_LABELS = { health: "floq-health-v1", session: "floq-session-v1", vault: "floq-vault-v1" } as const;

export function localProof(secret: Buffer, label: string, ...parts: string[]): string {
  return createHmac("sha256", secret).update([label, ...parts].join("|")).digest("hex");
}

export function proofMatches(secret: Buffer, proof: unknown, label: string, ...parts: string[]): boolean {
  if (typeof proof !== "string" || !/^[0-9a-f]{64}$/i.test(proof)) return false;
  return timingSafeEqual(Buffer.from(proof, "hex"), Buffer.from(localProof(secret, label, ...parts), "hex"));
}

const TAURI_ORIGINS = ["tauri://localhost", "http://tauri.localhost"];
/** The Vite dev server: allowed only when a development build lists it in FLOQ_ALLOWED_ORIGINS. */
const DEV_ORIGIN = "http://localhost:1420";
const DEFAULT_SECRET_FILE = "/run/floq/local-secret";

export interface LocalModeConfig {
  secretFile: string;
  /** No agent sandbox: only under the development opt-in, since agents could then read the secret. */
  unsandboxed: boolean;
}

function enabled(value: string | undefined): boolean {
  return ["1", "true", "yes", "on"].includes((value ?? "").trim().toLowerCase());
}

function loopbackHttp(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * The local-mode part of the configuration. Throws (the runtime does not start) when FLOQ_LOCAL_MODE is combined with
 * anything that only makes sense on a server, so the flag cannot open a server without accounts.
 */
export function localModeConfig(env: NodeJS.ProcessEnv, at: { host: string; authUrl: string; allowedOrigins: string[]; shardDriver: "auto" | "linux" | "local" }): { localMode: LocalModeConfig | null; allowedOrigins: string[] } {
  if (!enabled(env.FLOQ_LOCAL_MODE)) return { localMode: null, allowedOrigins: at.allowedOrigins };
  const allowedOrigins = env.FLOQ_ALLOWED_ORIGINS?.trim() ? at.allowedOrigins : [...TAURI_ORIGINS];
  // Resolved as createShardDriver does. Only the linux driver sandboxes agents away from the secret.
  const unsandboxed = (at.shardDriver === "auto" ? process.platform : at.shardDriver) !== "linux";
  const problems = [
    // Not ::1: agents call 127.0.0.1 and would not reach it.
    at.host !== "127.0.0.1" && "FLOQ_HOST must be 127.0.0.1",
    unsandboxed && !enabled(env.FLOQ_LOCAL_ALLOW_UNSANDBOXED) && "FLOQ_SHARD_DRIVER must resolve to linux (agents without the sandbox can read the secret; development only: FLOQ_LOCAL_ALLOW_UNSANDBOXED=1)",
    !loopbackHttp(at.authUrl) && "BETTER_AUTH_URL must be a loopback http URL",
    env.FLOQ_PUBLIC_URL?.trim() && "FLOQ_PUBLIC_URL must not be set",
    enabled(env.FLOQ_TRUST_PROXY) && "FLOQ_TRUST_PROXY must not be on",
    enabled(env.FLOQ_ALLOW_SIGNUP) && "FLOQ_ALLOW_SIGNUP must not be on",
    env.FLOQ_BOOTSTRAP_ADMIN_EMAIL?.trim() && "FLOQ_BOOTSTRAP_ADMIN_EMAIL must not be set",
    env.FLOQ_LOCAL_OWNER_PASSWORD?.trim() && "FLOQ_LOCAL_OWNER_PASSWORD must not be set",
    allowedOrigins.some((origin) => origin !== DEV_ORIGIN && !TAURI_ORIGINS.includes(origin)) && "FLOQ_ALLOWED_ORIGINS may only list the desktop app's origins",
  ].filter(Boolean);
  if (problems.length) throw new Error(`FLOQ_LOCAL_MODE is for the desktop app only and cannot start here: ${problems.join("; ")}`);
  return { localMode: { secretFile: env.FLOQ_LOCAL_SECRET_FILE?.trim() || DEFAULT_SECRET_FILE, unsandboxed }, allowedOrigins };
}

/** The per-install secret. Refused when missing, not a plain file of ours, open to other users, empty or short. */
export function readLocalSecret(path: string): Buffer {
  const refuse = (why: string) => new Error(`Local mode cannot start: the secret file ${path} ${why}`);
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw refuse("is missing or cannot be read");
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw refuse("is not a regular file");
    // Windows has no such modes: the app keeps the folder to the user's own account.
    if (process.platform !== "win32" && stat.mode & 0o077) throw refuse("is readable by others (it must be mode 0600)");
    if (process.getuid && stat.uid !== 0 && stat.uid !== process.getuid()) throw refuse("belongs to another user");
    if (stat.size > 4096) throw refuse("is too long");
    const secret = Buffer.from(readFileSync(fd, "utf8").trimEnd(), "utf8");
    if (!secret.length) throw refuse("is empty");
    if (secret.length < 32) throw refuse("is too short (32 characters at least)");
    return secret;
  } finally {
    closeSync(fd);
  }
}

/** A database belongs to one mode: local mode refuses other people's accounts, a server refuses the local owner. */
export async function assertUsersMatchMode(pool: Pick<pg.Pool, "query">, local: boolean): Promise<void> {
  if (local) {
    const other = await pool.query('SELECT 1 FROM "user" WHERE id <> $1 LIMIT 1', [LOCAL_OWNER.id]);
    if (other.rows.length) throw new Error("FLOQ_LOCAL_MODE cannot start on a database with user accounts");
  } else {
    const owner = await pool.query('SELECT 1 FROM "user" WHERE id = $1', [LOCAL_OWNER.id]);
    if (owner.rows.length) throw new Error("This database belongs to a local (desktop) runtime and cannot run as a server");
  }
}

/** First start in local mode: the owner, their admin role and personal organization. No credential account. Idempotent. */
export async function ensureLocalOwner(pool: pg.Pool): Promise<void> {
  await pool.query(
    'INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, TRUE, now(), now()) ON CONFLICT (id) DO NOTHING',
    [LOCAL_OWNER.id, LOCAL_OWNER.name, LOCAL_OWNER.email],
  );
  await pool.query(
    "INSERT INTO collaboration.user_roles (user_id, role) VALUES ($1, 'admin') ON CONFLICT (user_id) DO UPDATE SET role = 'admin'",
    [LOCAL_OWNER.id],
  );
  await new OrganizationsService(pool).ensurePersonal(LOCAL_OWNER.id);
}

const NONCE_MS = 30_000;
/** Accounts, sign-in, setup and invitations do not exist in local mode. */
const REMOVED = /^\/(api\/auth|v1\/setup|v1\/organization-invitations|v1\/me\/organization-invitations|v1\/organizations\/[^/]+\/invitations)(\/|$)/;

export class LocalMode {
  private readonly secret: Buffer;
  private readonly hosts: Set<string>;
  private readonly origins: Set<string>;
  private readonly nonceKey = randomBytes(32);
  /** Nonces already redeemed (session or vault), until they expire. Only a valid proof adds one. */
  private readonly spent = new Map<string, number>();

  constructor(
    config: { localMode: LocalModeConfig; port: number; allowedOrigins: string[] },
    private readonly auth: Auth,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.secret = readLocalSecret(config.localMode.secretFile);
    if (config.localMode.unsandboxed) log.warn("local.unsandboxed", { message: "Local mode without the agent sandbox: agents run as the user of this computer" });
    this.hosts = new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`]);
    this.origins = new Set(config.allowedOrigins);
  }

  /**
   * Checked on every request and WebSocket upgrade before routing. Null = go on. Host stops DNS rebinding; a missing
   * Origin passes here and still needs a token. Agents' /internal routes are reached by other addresses and have their own token.
   */
  refusal(req: IncomingMessage): HttpError | null {
    let path: string;
    try {
      path = new URL(req.url ?? "/", "http://runtime").pathname;
    } catch {
      return notFound();
    }
    if (path.startsWith("/internal/")) return null;
    const host = req.headers.host?.toLowerCase();
    const hostHeaders = req.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === "host").length;
    if (!host || hostHeaders !== 1 || !this.hosts.has(host)) return forbidden();
    const origin = req.headers.origin;
    if (origin !== undefined && !this.origins.has(origin)) return forbidden();
    return REMOVED.test(path) ? notFound() : null;
  }

  /**
   * GET /healthz[?nonce=]: how the app tells this runtime from a squatter on its port before asking for a session.
   * The nonce's charset has no "|" and no ".", so a health answer can never stand for a session or vault proof.
   */
  health(query: URLSearchParams): { ok: true; proof?: string } {
    const nonce = query.get("nonce");
    if (nonce === null) return { ok: true };
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) throw badRequest("nonce must be 16-128 base64url characters", "invalid_nonce");
    return { ok: true, proof: localProof(this.secret, PROOF_LABELS.health, nonce) };
  }

  /** GET /v1/local/challenge and POST /v1/local/session; null for any other request. */
  async answer(method: string, path: string, body: () => Promise<{ nonce?: unknown; proof?: unknown }>): Promise<object | null> {
    if (method === "GET" && path === "/v1/local/challenge") return this.challenge();
    if (method === "POST" && path === "/v1/local/session") {
      const sent = await body();
      return this.session(sent?.nonce, sent?.proof);
    }
    return null;
  }

  /** The nonce carries its own expiry under a key of this process, so asking for one stores nothing. */
  private challenge(): { nonce: string } {
    const body = `${randomBytes(18).toString("base64url")}.${this.now() + NONCE_MS}`;
    return { nonce: `${body}.${this.sign(body)}` };
  }

  private sign(body: string): string {
    return createHmac("sha256", this.nonceKey).update(body).digest("base64url");
  }

  /** Expiry of a nonce of ours that is still valid and unused, else null. */
  private usable(nonce: unknown): number | null {
    if (typeof nonce !== "string" || nonce.length > 128) return null;
    const [random, expires, signature, ...rest] = nonce.split(".");
    if (!signature || rest.length) return null;
    const expected = Buffer.from(this.sign(`${random}.${expires}`));
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return Number(expires) > this.now() && !this.spent.has(nonce) ? Number(expires) : null;
  }

  /**
   * True once per nonce: the nonce is ours and in date and the proof signs it under this label. Spending it is synchronous,
   * so the same proof sent twice at once works once, and a nonce used for a session cannot unlock the vault or the reverse.
   */
  private redeem(nonce: unknown, proof: unknown, label: string, ...parts: string[]): boolean {
    const expires = this.usable(nonce);
    if (expires === null || !proofMatches(this.secret, proof, label, nonce as string, ...parts)) return false;
    for (const [old, until] of this.spent) if (until <= this.now()) this.spent.delete(old);
    this.spent.set(nonce as string, expires);
    return true;
  }

  /**
   * The local stand-in for the account password at /v1/vault/unlock: the app signs a nonce and the calling session's id after
   * the person confirmed in a prompt the webview cannot draw. Passed to VaultUnlock.unlock, which limits the attempts.
   */
  vaultCheck(body: { password?: unknown; nonce?: unknown; proof?: unknown }, authSessionId: string): () => Promise<boolean> {
    if (body.password !== undefined) throw badRequest("This computer has no account password.", "password_not_accepted");
    return async () => {
      if (!authSessionId || !this.redeem(body.nonce, body.proof, PROOF_LABELS.vault, authSessionId)) throw new HttpError(403, "invalid_proof", "Confirm that it is you again.");
      return true;
    };
  }

  private async session(nonce: unknown, proof: unknown): Promise<{ token: string; expiresAt: string; sessionId: string }> {
    if (!this.redeem(nonce, proof, PROOF_LABELS.session)) throw unauthorized();
    const context = await this.auth.$context;
    // The app asks again every hour: drop the rows of sessions that have run out.
    await context.adapter.deleteMany({ model: "session", where: [{ field: "userId", value: LOCAL_OWNER.id }, { field: "expiresAt", value: new Date(this.now()), operator: "lt" }] });
    const session = await context.internalAdapter.createSession(LOCAL_OWNER.id);
    // The id is not a credential: the app keeps it to sign vault proofs for this session only.
    return { token: session.token, expiresAt: new Date(session.expiresAt).toISOString(), sessionId: session.id };
  }
}
