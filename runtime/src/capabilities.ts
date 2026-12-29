/**
 * Features this runtime offers beyond the base protocol, advertised in /v1/info so a newer app can fall back on an
 * older runtime (the runtime is deployed separately from the desktop app). Old runtimes omit the field.
 * - branch-switch-v2: POST .../branch honours {dryRun:true} as a read-only pre-flight, never requires agents to be
 *   asleep, and lets git decide about local changes.
 * - session-provider-switch-force: POST .../provider honours {force:true}, which interrupts the agent's current turn.
 * - vault-view: POST /v1/vault/unlock and /v1/vault/:name/view let the owner read a secret after entering their password.
 * - vault-transfer: passphrase-protected owner vault export and import.
 * - inbox: /v1/inbox and the agent chat routes are a core feature, not part of a plugin.
 * - model-routing: GET/PUT /v1/model-routing (Jev model routing; it was the plugin "jev-router").
 * - compaction: GET/PUT /v1/compaction (the Claude Code plugin fast-jev-compaction).
 * - project-group: GET /v1/projects/:id/group, the group chat of a project (messages through /v1/channels/:id).
 * - session-model-switch: POST .../provider with the same provider and another model restarts the agent on that model.
 * - session-permissions: POST .../permissions sets what one chat may do without asking; `permissionMode` in session summaries.
 * - host-ports: agents run directly on the user's computer (Native engine): the ports they open are its ports, so nothing is
 *   forwarded, and they use its connection.
 * - bots: /v1/bots and /v1/bot-templates, and `botId` on POST /v1/sessions and in session summaries.
 */
export const RUNTIME_CAPABILITIES: readonly string[] = ["branch-switch-v2", "session-provider-switch", "session-provider-switch-force", "vault-view", "vault-transfer", "inbox", "model-routing", "compaction", "bots", "ag-ui-bots", "project-group", "session-model-switch", "session-permissions"];

/** The agent browser in this runtime's image: "available", "disabled" (FLOQ_AGENT_BROWSER=off) or "missing" (image built without it). */
export type BrowserCapability = "available" | "disabled" | "missing";

/** The base capability list plus "agent-browser" when the browser is usable on this server. */
export function runtimeCapabilities(browser: BrowserCapability = "missing", hostPorts = false): string[] {
  return [...RUNTIME_CAPABILITIES, ...(browser === "available" ? ["agent-browser"] : []), ...(hostPorts ? ["host-ports"] : [])];
}
