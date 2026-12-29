/**
 * Model routing with Jev, per user. Off until the user turns it on: when it is on, the role and up to 4 KB of the scrubbed task go to
 * TypeSafe or OpenRouter. It used to be the plugin "jev-router" and still keeps its settings, cache and keys where that plugin did, so an
 * existing install carries on as it was. The task and the keys are never logged, and the keys are never returned.
 */
import type pg from "pg";
import { badRequest } from "../errors.js";
import { log } from "../logger.js";
import { JEV_ROUTER_PLUGIN_ID } from "../plugins/retired.js";
import { PluginSecrets } from "../plugins/secrets.js";
import { DECISIONS_URL, DEFAULT_MODEL, JEV_MODELS, JEV_PROVIDERS, TYPESAFE_URL, cacheKey, parseDecision, requestBody, resolveModel, type JevProvider } from "./jev.js";
import { ModelRouter, clampConfidenceFloor, clampTimeoutMs } from "./router.js";
import type { ModelAdvice, ModelAdviceRequest } from "./types.js";

export const KEY_NAMES = ["JEV_API_KEY", "OPENROUTER_API_KEY"] as const;
type KeyName = (typeof KEY_NAMES)[number];
export const CACHE_KEY = "advice-cache";
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const CACHE_MAX = 500;
const FETCH_TIMEOUT_MS = 15_000;
/** A reply is a few hundred bytes. */
export const REPLY_MAX_BYTES = 256 * 1024;
/** `floq_plugins.status` once the old install-wide switch has been taken into account (see `adopt`). */
const ADOPTED = "native";

export interface ModelRoutingView {
  enabled: boolean;
  /** Null: TypeSafe direct when its key is set, else OpenRouter. */
  provider: JevProvider | null;
  model: string;
  confidenceFloor: number;
  timeoutMs: number;
  applyEffort: boolean;
  sendRole: boolean;
  /** Whether each key is set. The values are never returned. */
  keys: Record<KeyName, boolean>;
}

export interface ModelRoutingOptions {
  pool: Pick<pg.Pool, "query" | "connect">;
  /** The runtime master key; the secret store derives its own subkey from it. */
  encryptionKey: Buffer;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

type Cache = Record<string, { at: number; advice: ModelAdvice }>;

export class ModelRouting {
  readonly router: ModelRouter;
  private readonly secrets: PluginSecrets;
  private readonly now: () => number;
  private adopted?: Promise<void>;

  constructor(private readonly opts: ModelRoutingOptions) {
    this.now = opts.now ?? Date.now;
    this.secrets = new PluginSecrets(opts.pool, opts.encryptionKey, (id) => (id === JEV_ROUTER_PLUGIN_ID ? [...KEY_NAMES] : []), { now: opts.now });
    this.router = new ModelRouter({
      isActive: async (userId) => (await this.read(userId)).enabled,
      settings: async (userId) => (await this.read(userId)).settings,
      advise: (request) => this.advise(request),
    }, opts.now);
  }

  /**
   * Once per install: the plugin also had an install-wide switch. Where an administrator had it off, nobody was using it, so the users'
   * own switches go off too: an update must not start sending tasks out. Until this has worked, model routing counts as off.
   */
  private adopt(): Promise<void> {
    return (this.adopted ??= (async () => {
      const client = await this.opts.pool.connect();
      try {
        await client.query("BEGIN");
        const row = (await client.query("SELECT enabled, status FROM floq_plugins WHERE id = $1 FOR UPDATE", [JEV_ROUTER_PLUGIN_ID])).rows[0] as { enabled: boolean; status: string } | undefined;
        if (row?.status !== ADOPTED) {
          if (!row?.enabled) await client.query("UPDATE floq_plugin_user_settings SET enabled = FALSE, updated_at = now() WHERE plugin_id = $1 AND enabled", [JEV_ROUTER_PLUGIN_ID]);
          await client.query(
            `INSERT INTO floq_plugins (id, enabled, status) VALUES ($1, TRUE, $2)
             ON CONFLICT (id) DO UPDATE SET enabled = TRUE, status = EXCLUDED.status, updated_at = now()`, [JEV_ROUTER_PLUGIN_ID, ADOPTED]);
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally { client.release(); }
    })().catch((error) => { this.adopted = undefined; throw error; }));
  }

  private async read(userId: string): Promise<{ enabled: boolean; settings: Record<string, unknown> }> {
    await this.adopt();
    const row = (await this.opts.pool.query("SELECT enabled, settings - '__kv'::text AS settings FROM floq_plugin_user_settings WHERE plugin_id = $1 AND user_id = $2", [JEV_ROUTER_PLUGIN_ID, userId])).rows[0] as { enabled: boolean; settings: Record<string, unknown> | null } | undefined;
    return { enabled: row?.enabled === true, settings: row?.settings ?? {} };
  }

  async view(userId: string): Promise<ModelRoutingView> {
    const { enabled, settings } = await this.read(userId);
    const present = new Map((await this.secrets.status(JEV_ROUTER_PLUGIN_ID, userId)).map((s) => [s.name, s.present]));
    return {
      enabled,
      provider: JEV_PROVIDERS.find((p) => p === settings.provider) ?? null,
      model: JEV_MODELS.find((m) => m === settings.model) ?? DEFAULT_MODEL,
      confidenceFloor: clampConfidenceFloor(settings.confidenceFloor),
      timeoutMs: clampTimeoutMs(settings.timeoutMs),
      applyEffort: settings.applyEffort !== false,
      sendRole: settings.sendRole !== false,
      keys: { JEV_API_KEY: present.get("JEV_API_KEY") === true, OPENROUTER_API_KEY: present.get("OPENROUTER_API_KEY") === true },
    };
  }

  /** Everything is checked before anything is stored. Keys go first, so a switch turned on in the same request already has its key. */
  async update(userId: string, body: unknown): Promise<ModelRoutingView> {
    const { enabled, settings, keys } = parseUpdate(body);
    await this.adopt();
    for (const [name, value] of keys) {
      if (value === null) await this.secrets.remove(JEV_ROUTER_PLUGIN_ID, userId, name, userId);
      else await this.secrets.set(JEV_ROUTER_PLUGIN_ID, userId, name, value, userId);
    }
    if (enabled !== undefined || Object.keys(settings).length) {
      // Merged into what is stored, which also holds the cache (`__kv`).
      await this.opts.pool.query(
        `INSERT INTO floq_plugin_user_settings AS s (plugin_id, user_id, enabled, settings) VALUES ($1, $2, COALESCE($3::boolean, FALSE), $4::jsonb)
         ON CONFLICT (plugin_id, user_id) DO UPDATE SET enabled = COALESCE($3::boolean, s.enabled),
           settings = (CASE WHEN jsonb_typeof(s.settings) = 'object' THEN s.settings ELSE '{}'::jsonb END) || $4::jsonb, updated_at = now()`,
        [JEV_ROUTER_PLUGIN_ID, userId, enabled ?? null, JSON.stringify(settings)]);
    }
    log.info("model_routing.updated", { userId, ...(enabled === undefined ? {} : { enabled }), settings: Object.keys(settings), keys: keys.map(([name]) => name) });
    return this.view(userId);
  }

  /** The user's provider and its key. A chosen provider never falls back to the other one's key. */
  private async auth(userId: string, setting: unknown): Promise<{ provider: JevProvider; key: string } | null> {
    for (const [provider, name] of [["typesafe", "JEV_API_KEY"], ["openrouter", "OPENROUTER_API_KEY"]] as const) {
      if (setting !== provider && JEV_PROVIDERS.some((p) => p === setting)) continue;
      const key = await this.secrets.resolve(JEV_ROUTER_PLUGIN_ID, userId, name);
      if (key) return { provider, key };
    }
    return null;
  }

  /** The user's TypeSafe key, which compaction uses too. */
  async typesafeKey(userId: string): Promise<string | undefined> {
    await this.adopt();
    return this.secrets.resolve(JEV_ROUTER_PLUGIN_ID, userId, "JEV_API_KEY");
  }

  private async advise(request: ModelAdviceRequest): Promise<ModelAdvice | null> {
    const { settings } = await this.read(request.userId);
    const auth = await this.auth(request.userId, settings.provider);
    if (!auth) return null;
    const model = resolveModel(settings.model, auth.provider);
    const sendRole = settings.sendRole !== false;
    const hash = cacheKey(request, model, sendRole);
    const cache = await this.readCache(request.userId);
    const hit = cache[hash];
    if (hit && this.now() - hit.at < CACHE_TTL_MS) return { ...hit.advice, costUsd: 0, cached: true };
    if (request.signal.aborted) return null;

    // Not cancelled at the deadline: a late answer still fills the cache. No retry, not even on 429: the recruit is waiting, and the circuit breaker counts the failure.
    const reply = await this.post(auth.provider === "typesafe" ? TYPESAFE_URL : DECISIONS_URL, auth.key, requestBody(request, model, sendRole));
    const advice = parseDecision(reply, model);
    if (advice && advice.confidence >= clampConfidenceFloor(settings.confidenceFloor)) {
      const at = this.now();
      delete cache[hash];
      // Insertion order is age order (a hit does not refresh the entry), so the oldest go first.
      const kept = Object.entries(cache).filter(([, entry]) => at - entry.at < CACHE_TTL_MS).slice(-(CACHE_MAX - 1));
      void this.writeCache(request.userId, Object.fromEntries([...kept, [hash, { at, advice }]])).catch(() => undefined);
    }
    return advice;
  }

  /** Only ever called with the two fixed https addresses above. Redirects are refused, so the key cannot follow one to another host. */
  private async post(url: typeof TYPESAFE_URL | typeof DECISIONS_URL, key: string, body: unknown): Promise<unknown> {
    const res = await (this.opts.fetchImpl ?? fetch)(url, {
      method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify(body),
      redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) { await res.body?.cancel().catch(() => undefined); throw new Error("model routing request failed: HTTP " + res.status); }
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > REPLY_MAX_BYTES) { await reader.cancel().catch(() => undefined); throw new Error("model routing reply is too large"); }
        chunks.push(value);
      }
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }

  /** Hashes and answers only, never the task. */
  private async readCache(userId: string): Promise<Cache> {
    const r = await this.opts.pool.query("SELECT settings->'__kv'->$3::text AS v FROM floq_plugin_user_settings WHERE plugin_id = $1 AND user_id = $2", [JEV_ROUTER_PLUGIN_ID, userId, CACHE_KEY]);
    const v = r.rows[0]?.v as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Cache) : {};
  }

  private async writeCache(userId: string, cache: Cache): Promise<void> {
    await this.opts.pool.query(
      `UPDATE floq_plugin_user_settings SET settings = jsonb_set(settings, '{__kv}',
         (CASE WHEN jsonb_typeof(settings->'__kv') = 'object' THEN settings->'__kv' ELSE '{}'::jsonb END) || jsonb_build_object($3::text, $4::jsonb))
       WHERE plugin_id = $1 AND user_id = $2 AND jsonb_typeof(settings) = 'object'`,
      [JEV_ROUTER_PLUGIN_ID, userId, CACHE_KEY, JSON.stringify(cache)]);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Error messages name fields only, never values. */
function parseUpdate(body: unknown): { enabled?: boolean; settings: Record<string, unknown>; keys: [KeyName, string | null][] } {
  const bad = (message: string) => badRequest(message, "invalid_settings");
  if (!isObject(body)) throw bad("The body must be an object");
  const settings: Record<string, unknown> = {};
  const keys: [KeyName, string | null][] = [];
  let enabled: boolean | undefined;
  for (const [field, value] of Object.entries(body)) {
    if (value === undefined) continue;
    switch (field) {
      case "enabled":
        if (typeof value !== "boolean") throw bad("enabled must be true or false");
        enabled = value; break;
      case "applyEffort": case "sendRole":
        if (typeof value !== "boolean") throw bad(field + " must be true or false");
        settings[field] = value; break;
      case "provider":
        if (value !== null && !JEV_PROVIDERS.some((p) => p === value)) throw bad("provider must be typesafe, openrouter or null");
        settings.provider = value; break;
      case "model":
        if (!JEV_MODELS.some((m) => m === value)) throw bad("model must be one of: " + JEV_MODELS.join(", "));
        settings.model = value; break;
      case "confidenceFloor":
        if (typeof value !== "number" || clampConfidenceFloor(value) !== value) throw bad("confidenceFloor must be a number from 0.5 to 0.9");
        settings.confidenceFloor = value; break;
      case "timeoutMs":
        if (typeof value !== "number" || clampTimeoutMs(value) !== value) throw bad("timeoutMs must be a number from 200 to 2000");
        settings.timeoutMs = value; break;
      case "keys":
        if (!isObject(value)) throw bad("keys must be an object");
        for (const [name, key] of Object.entries(value)) {
          const known = KEY_NAMES.find((n) => n === name);
          if (!known) throw bad("keys has an unknown name");
          if (key === undefined) continue;
          if (key === null) { keys.push([known, null]); continue; }
          const text = PluginSecrets.validateValue(typeof key === "string" ? key.trim() : key);
          // It goes into an HTTP header: printable ASCII without spaces.
          if (!/^[\x21-\x7e]+$/.test(text)) throw badRequest("The key contains characters that a key cannot have", "invalid_secret");
          keys.push([known, text]);
        }
        break;
      default: throw bad("The body has an unknown field");
    }
  }
  return { enabled, settings, keys };
}
