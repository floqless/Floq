# Model advice for "auto" recruits (Jev routing)

Status: implemented in the runtime; the recruit-dialog hint and the opt-in notice in the app are pending.

## What it does

An automatic model pick (`--model auto`, or a role preset recruited without a model) resolves a capability tier against the provider's live catalog (`runtime/src/modelTiers.ts`). A plugin may advise that tier. The bundled `jev-router` plugin asks TypeSafe's Jev — either directly via TypeSafe's System One API (`POST https://api.typesafe.ai/v1/systemone`, models `jev-1.14.0` and `jev-latest`) or through OpenRouter's Decisions API (`POST https://openrouter.ai/api/v1/decisions`, models `typesafe/jev-1.14` and `~typesafe/jev-latest`) — in one call with a tier question and an effort question. No completion is generated and Jev never names a model.

## Rules

- Off by default. An administrator enables the plugin, each user switches it on and stores their own `JEV_API_KEY` (TypeSafe direct) and/or `OPENROUTER_API_KEY` (OpenRouter) in the plugin's secret store.
- Provider choice (`Provider` setting: `TypeSafe direct` or `OpenRouter`): uses the key matching the selected provider without falling back to the other; when unset, picks TypeSafe direct if `JEV_API_KEY` is present, else OpenRouter.
- An explicit model (including `default`) never reaches the advisor.
- The role's tier is a floor. Advice can raise it, never lower it. Below the confidence floor (0.6) advice never goes under the default tier (`standard` without a role).
- 600 ms deadline. Timeout, error, refusal, invalid reply or an open circuit (3 failures, 30 s) give the deterministic choice. A recruit never fails because of the advisor.
- Only answers at or above the confidence floor are cached (24 h, 500 per user, keyed by a hash that includes the resolved wire model).

Core: `runtime/src/plugins/modelAdvisor.ts` (deadline, breaker, validation, fallback). Contract: `ctx.modelAdvisor.register` with `contributes.modelAdvisor`. Plugin: `runtime/src/plugins/jev-router/`.

Effort is passed as `claude --effort`, codex `-c model_reasoning_effort=`, and `agy --effort` (not when the model id already names an effort). The OpenCode TUI takes none, so the decision records `effortApplied: false`.

`floq models --explain "task"` shows what an auto recruit would pick. `floq recruit` (orchestrator) carries no task text, so only the role decides there; `floq subagent recruit` sends its brief.

## Privacy

With the plugin on, this leaves the machine for TypeSafe (US-hosted) or OpenRouter/TypeSafe: the role id, its capability, and up to 4000 characters of the task, after `runtime/src/taskScrub.ts` redacts the user's vault values, token-shaped strings, e-mail addresses, home paths and the recruiter's name. Scrubbing is a best effort: names, business details and secrets in no recognisable shape that are not in the vault are sent as written. If the vault cannot be read, nothing is sent. Neither TypeSafe direct nor OpenRouter's Jev route offers EU in-region routing.

Never sent: file contents, the working directory, project or user identity, conversation history, attachments.

Stored with the agent (`agent_sessions.model_decision`) and logged (`model.auto_decision`, without the hash): advisor, model version, tier, effort, confidence, final model, reason, latency, cost, a hash and length of the scrubbed text. Never the text or a key.

## Not built

Per-project opt-out.
