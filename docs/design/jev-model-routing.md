# Model advice for "auto" recruits (Jev routing)

Status: implemented as a core feature (it was the bundled plugin `jev-router` before). The app side is **Settings > Model routing**.

## What it does

An automatic model pick (`--model auto`, or a role preset recruited without a model) resolves a capability tier against the provider's live catalog (`runtime/src/modelTiers.ts`). With model routing on, Floq asks TypeSafe's Jev for that tier — either directly via TypeSafe's System One API (`POST https://api.typesafe.ai/v1/systemone`, models `jev-1.14.0` and `jev-latest`) or through OpenRouter's Decisions API (`POST https://openrouter.ai/api/v1/decisions`, models `typesafe/jev-1.14` and `~typesafe/jev-latest`) — in one call with a tier question and an effort question. No completion is generated and Jev never names a model.

## Rules

- Off by default, per user. Each user turns it on and stores their own `JEV_API_KEY` (TypeSafe direct) and/or `OPENROUTER_API_KEY` (OpenRouter). Keys are encrypted in `plugin_secrets`, never in the vault, and never reach an agent's sandbox.
- Provider choice (`Provider` setting: `TypeSafe direct` or `OpenRouter`): uses the key matching the selected provider without falling back to the other; when unset, picks TypeSafe direct if `JEV_API_KEY` is present, else OpenRouter.
- An explicit model (including `default`) never reaches the advisor.
- The role's tier is a floor. Advice can raise it, never lower it. Below the confidence floor (0.6) advice never goes under the default tier (`standard` without a role).
- 600 ms deadline. Timeout, error, refusal, invalid reply or an open circuit (3 failures, 30 s) give the deterministic choice. A recruit never fails because of the advisor.
- Only answers at or above the confidence floor are cached (24 h, 500 per user, keyed by a hash that includes the resolved wire model).

Code, in `runtime/src/modelRouting/`: `router.ts` (deadline, breaker, validation, fallback, the decision), `jev.ts` (the request and the reply), `service.ts` (settings, keys, cache, network). Requests go only to the two addresses above: https, no redirects, 15 s, 256 KiB.

## API (signed-in user, own settings)

- `GET /v1/model-routing` returns `{ enabled, provider, model, confidenceFloor, timeoutMs, applyEffort, sendRole, keys }`. `provider` is `"typesafe"`, `"openrouter"` or `null` (the automatic choice); `model` is `"typesafe/jev-1.14"` or `"~typesafe/jev-latest"`; `keys` holds a boolean per key, never a value.
- `PUT /v1/model-routing` takes any part of those fields and returns the same shape. `keys: { JEV_API_KEY: "..." }` stores a key, `null` removes it. `confidenceFloor` is 0.5 to 0.9 and `timeoutMs` 200 to 2000; anything invalid is a 400 and changes nothing.
- `/v1/info` lists the capability `model-routing`.

## Installs that used the plugin

Settings, cache and keys stay where the plugin kept them (`floq_plugin_user_settings` and `plugin_secrets`, id `jev-router`), so nothing has to be entered again. The plugin also had an install-wide switch. On first use the runtime takes it into account once: where it was off, the users' own switches are turned off, so an update never starts sending tasks. The row in `floq_plugins` is then marked `native`. The id is retired (`runtime/src/plugins/retired.ts`): it is not listed as a plugin and nothing can be installed under it. The model-advice hook for other plugins (`ctx.modelAdvisor`, `contributes.modelAdvisor`) is gone; nothing else used it.

Effort is passed as `claude --effort`, codex `-c model_reasoning_effort=`, and `agy --effort` (not when the model id already names an effort). The OpenCode TUI takes none, so the decision records `effortApplied: false`.

`floq models --explain "task"` shows what an auto recruit would pick. `floq recruit` (orchestrator) carries no task text, so only the role decides there; `floq subagent recruit` sends its brief.

## Privacy

With model routing on, this leaves the machine for TypeSafe (US-hosted) or OpenRouter/TypeSafe: the role id, its capability, and up to 4000 characters of the task, after `runtime/src/taskScrub.ts` redacts the user's vault values, token-shaped strings, e-mail addresses, home paths and the recruiter's name. Scrubbing is a best effort: names, business details and secrets in no recognisable shape that are not in the vault are sent as written. If the vault cannot be read, nothing is sent. Neither TypeSafe direct nor OpenRouter's Jev route offers EU in-region routing.

Never sent: file contents, the working directory, project or user identity, conversation history, attachments.

Stored with the agent (`agent_sessions.model_decision`) and logged (`model.auto_decision`, without the hash): advisor, model version, tier, effort, confidence, final model, reason, latency, cost, a hash and length of the scrubbed text. Never the text or a key.

## Not built

Per-project opt-out.
