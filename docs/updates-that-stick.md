# Updates that stick (spec, 2026-12-22)

Problem: Settings > Updates "Update" for Claude Code / Codex runs `npm install -g <pkg>@latest` inside the running runtime container.
That works, but every redeploy or in-app runtime update recreates the container from the image, which pins older CLIs
(runtime/Dockerfile), so the update silently disappears. The in-app runtime update also gives no result: the helper
container auto-removes itself, so a failure (e.g. disk full) is invisible, and the app never confirms the new version.

## Runtime (runtime/src/updates.ts, selfUpdate.ts, server.ts, db.ts or the existing settings store)
1. Remember CLI updates: after a successful CLI update (manual or automatic), persist {target, version, at} (DB, raw pg,
   idempotent table e.g. runtime_cli_versions(target TEXT PK, version TEXT, updated_at TIMESTAMPTZ)).
2. Re-apply at boot: shortly after start (background, never blocks boot, never fatal), for claude and codex: if the
   installed version is older than the remembered one, run the same fixed argv `npm install -g <pkg>@<remembered version>`
   (exact version, not latest). Log `admin.cli_reapply` with result. Sessions started before it finishes use the image version; fine.
3. Automatic CLI updates: setting `cliAutoUpdate` {enabled: default true}. Once at boot (+10 min) and then every 6 h: for each
   CLI with a newer npm version, install it (running sessions keep their binary; new sessions get the new one). Record result.
   Max one install at a time; skip while a manual apply runs.
4. Last result per target: keep {at, ok, from, to, message, automatic} for claude, codex and runtime; return it in
   GET /v1/admin/updates as `items[].last` (null when none). Add `cliAutoUpdate: {enabled}` to that response and
   POST /v1/admin/updates/settings {cliAutoUpdate: {enabled: boolean}} (admin only) to change it.
5. Runtime self-update result: the helper container must NOT use AutoRemove; it keeps label app.floq.updater=1 and writes its
   outcome as its exit code + last log lines. On runtime boot (and on GET /v1/admin/updates), inspect containers with that label
   (exited ones), record the result for target "runtime" (ok = exit 0; message = last ~20 log lines on failure, via the Docker
   logs API with stdout+stderr), then remove those containers. A helper still running is reported as
   `items[runtime].inProgress = true` (so the UI can say "updating"). Also before starting the helper, refuse with a clear 409
   when another updater container is running.
6. While an update applies, GET /v1/admin/updates keeps `applying` set (already exists) - keep it accurate for CLI auto updates too.
7. Tests (runtime/test/adminUpdates.test.mts style, no real docker/npm): remembered version re-applied only when older; auto
   update respects enabled flag and single-flight; last results returned; runtime helper result recorded from a fake docker.

## API contract (shared with the app)
```ts
interface UpdateLast { at: string; ok: boolean; from: string | null; to: string | null; message: string; automatic: boolean }
interface UpdateItem { /* existing fields */ last?: UpdateLast | null; inProgress?: boolean }
interface UpdatesStatus { /* existing fields */ cliAutoUpdate?: { enabled: boolean } }
// POST /v1/admin/updates/settings  body {cliAutoUpdate: {enabled: boolean}}  -> UpdatesStatus
```

## App (src/components/settings/updates-group.tsx, src/lib/runtime/admin-types.ts, src/lib/runtime/client.ts)
- Show each item's `last` under it (like the WhatsApp "Last update" line): green/neutral when ok, destructive when not, with
  "automatic" marked; message shown in full on failure (expandable if long).
- New row "Update Claude Code and Codex automatically" (Switch) bound to cliAutoUpdate, description: "Installs new versions in
  the background; running agents keep their version until they restart. Updates are kept after a runtime update."
- Runtime update flow: after apply returns restarting, show a persistent toast "Updating Floq Runtime to X..." and poll
  GET /v1/admin/updates every 5 s (tolerate connection errors while it restarts) for up to 15 min; end with success toast
  "Floq Runtime updated to X" when items[runtime].current >= X, or an error toast with `last.message` when last.ok === false,
  or "still updating" after the timeout. Show "Updating..." badge when items[runtime].inProgress.
- CLI update: after success, re-check (already), and the button must stop spinning even when the request is slow
  (keep the existing busy state, but disable only that row's button, not all rows).
- Keep the existing look (shadcn components in the file).
