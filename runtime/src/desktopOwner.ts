import type pg from "pg";
import type { Auth } from "./auth.js";
import { registerBootstrapAdmin } from "./bootstrapRegistration.js";
import { log } from "./logger.js";

/** Can never receive mail (RFC 2606). The desktop app signs in with it (owner.rs) and never shows it. */
export const DESKTOP_OWNER_EMAIL = "owner@floq.invalid";

export interface DesktopOwnerConfig { password: string; name: string }

/**
 * FLOQ_LOCAL_OWNER_PASSWORD: set only by the desktop's own Compose project, which generates it. The person using that
 * runtime never sees an email or a password; the desktop signs in for them.
 */
export function desktopOwnerConfig(env: NodeJS.ProcessEnv): DesktopOwnerConfig | null {
  const password = env.FLOQ_LOCAL_OWNER_PASSWORD?.trim();
  if (!password) return null;
  if (env.FLOQ_BOOTSTRAP_ADMIN_EMAIL?.trim()) throw new Error("FLOQ_LOCAL_OWNER_PASSWORD is for the desktop app only and cannot be combined with FLOQ_BOOTSTRAP_ADMIN_EMAIL");
  if (password.length < 32 || password.length > 128) throw new Error("FLOQ_LOCAL_OWNER_PASSWORD must be 32-128 characters");
  return { password, name: env.FLOQ_LOCAL_OWNER_NAME?.trim().slice(0, 80) || "You" };
}

/** First start: creates the owner. A database that already has any account is left alone (installs made with an email). */
export async function ensureDesktopOwner(auth: Pick<Auth, "$context">, pool: pg.Pool, owner: DesktopOwnerConfig): Promise<boolean> {
  const existing = await pool.query('SELECT 1 FROM public."user" LIMIT 1');
  if (existing.rows.length) return false;
  const context = await auth.$context;
  const created = await registerBootstrapAdmin(
    pool,
    { email: DESKTOP_OWNER_EMAIL, password: owner.password, name: owner.name, companyName: "Personal" },
    (value) => context.password.hash(value),
  );
  if (created) log.info("auth.desktop_owner_created", {});
  return created;
}
