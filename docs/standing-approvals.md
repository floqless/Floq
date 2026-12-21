# Standing approvals (spec)

Status: in implementation (2026-12-21). Requested by the owner so a lead agent can work overnight on a few
pre-approved outward actions without a fresh single-use approval for each one.

## What it is
A standing approval is a durable, scoped grant created ONLY by the signed-in user in the Floq app. While it is
active, `floq approval request --action "X"` from a covered agent whose action matches one of its patterns is
granted immediately (no user click), producing a normal single-use approval record (status `granted`,
`resolvedVia: "standing:<standingId>"`) that the agent then verifies with the unchanged
`floq approval verify <id> --consume --action "X"`.

## Trust rules (must hold; tests for each)
1. Creation / revocation only through user routes `/v1/standing-approvals*` (the user's app session). There is NO
   agent-side (`/internal/...` / floq CLI) route that creates, extends or edits one. Agents may only LIST the ones
   covering themselves (read-only).
2. Bound to ONE agent session UUID (`sessionId`), optionally also its subagents (`includeSubagents`: sessions whose
   `agent_sessions.parent_session_id` chain reaches `sessionId`, same user).
3. A request matches only when BOTH requester and target are covered sessions (no asking "on behalf of" a covered
   agent from an uncovered one), the standing approval is not revoked, now < expiresAt, and uses < maxUses (when set).
4. Window: `expiresAt` is required, must be in the future and at most 24 h from creation (server-enforced).
5. maxUses optional (1..1000). Use counting is atomic (single SQL UPDATE ... WHERE uses < max_uses ... RETURNING, or an
   in-process lock + DB write), so concurrent requests can never exceed it.
6. Patterns: 1..20 per standing approval, each 1..200 chars after the same cleaning as action text
   (`cleanActionText`). Matching is on the normalized action (lower-case, whitespace collapsed, trimmed, same as
   `actionHash` normalization), anchored at both ends. `*` in a pattern matches ONE OR MORE non-space characters
   (one argument); everything else is literal (escape regex metachars). No other wildcard syntax.
7. Danger guard: if the normalized action contains a danger token, the matching pattern must contain that SAME token
   literally (outside a `*`); a wildcard can never satisfy it. Danger tokens (word-boundary, case-insensitive):
   `main`, `master`, `--force`, `--force-with-lease`, `-f` (as a standalone arg of git push), `+` refspec prefix
   (e.g. `+overnight`), `--delete`, `-d`/`-D` with push, `:` refspec deleting a ref (e.g. `origin :branch`),
   `delete`, `drop`, `truncate`, `reset`, `rm`, `destroy`, `wipe`, `release`, `publish`, `production`, `prod`,
   `tag`. Put them in one exported list in approvalText.ts (`STANDING_DANGER`) so UI and runtime agree.
   The app shows a red warning for any pattern that explicitly contains a danger token.
8. Every automatic grant: persisted audit row, a WS frame to the user's app, and a user notification
   (notifications.ts, category "security" or "agent", title "Standing approval used", body: agent name + action +
   uses N/M). Logged `agent.approval_standing_used`.
9. Revocation takes effect immediately (in-memory + DB); grants already issued from it stay single-use and keep
   their normal 10-minute validity.
10. Survives runtime restarts (loaded from DB). Approvals' pending-request rate limits do not apply to standing
    matches, but a separate cap applies: at most 30 automatic grants per standing approval per 10 minutes.
11. All text shown to agents still goes through `neutralizeApprovalMarker`/`cleanActionText`. The runtime does NOT
    type a `[FLOQ APPROVAL ...]` line for standing grants (the CLI response carries GRANTED directly), except when
    the request was made for another (covered) target: then type the normal granted line into the target.

## Data (runtime/src/db.ts migrateApp, raw pg, idempotent)
```
agent_standing_approvals(id TEXT PK (newApprovalId), user_id TEXT FK user ON DELETE CASCADE,
  session_id UUID NOT NULL, include_subagents BOOLEAN NOT NULL DEFAULT false, patterns JSONB NOT NULL,
  note TEXT NOT NULL DEFAULT '', max_uses INTEGER NULL, uses INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ NULL)
agent_standing_approval_uses(id BIGSERIAL PK, standing_id TEXT NOT NULL REFERENCES agent_standing_approvals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL, approval_id TEXT NOT NULL, session_id UUID NOT NULL, action TEXT NOT NULL, pattern TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now())
```

## Runtime API (contract shared by runtime and app)
User routes (server.ts, next to `/v1/approvals`):
- `GET /v1/standing-approvals` -> `{ standingApprovals: StandingApprovalView[] }` (active first, then the last 20 ended)
- `POST /v1/standing-approvals` body `{ sessionId, includeSubagents?, patterns: string[], expiresAt: ISO string, maxUses?: number|null, note?: string }`
  -> `{ standingApproval: StandingApprovalView }`. 400 with a clear message on any invalid field; 404 if the session is not the user's.
- `POST /v1/standing-approvals/:id/revoke` -> `{ standingApproval }`
- `GET /v1/standing-approvals/:id/uses` -> `{ uses: { approvalId, sessionId, sessionName, action, pattern, at }[] }`
```ts
interface StandingApprovalView { id: string; session: { id: string; name: string; projectId: string|null; projectName: string|null };
  includeSubagents: boolean; patterns: string[]; dangerousPatterns: string[]; note: string; maxUses: number|null; uses: number;
  createdAt: string; expiresAt: string; revokedAt: string|null; status: "active"|"expired"|"revoked"|"used_up"; lastUsedAt: string|null }
```
WS frames (same socket as approval frames): `{ type: "standing-approval-changed", standingApproval: StandingApprovalView }`
(on create/revoke/use/expiry) and `{ type: "standing-approval-used", standingId, approvalId, sessionId, sessionName, action }`.

Agent routes (`/internal/...` switch in server.ts):
- `approvals/request` unchanged input; when a standing approval matches, response is
  `{ id, deduped:false, approval, status: "granted", standing: { id, expiresAt, uses, maxUses } }`.
- `approvals/standing` -> list of active standing approvals covering the caller (patterns, expiresAt, uses/maxUses). Read-only.

## CLI (runtime/image/floq.mts)
- `floq approval request`: when the response has `status: "granted"`, print
  `GRANTED by the user's standing approval <standingId> (uses N/M, until HH:MM UTC)` plus the verify line, exit 0,
  with or without --wait.
- New `floq approval standing` (list what covers me; prints "none" if nothing). No create/edit command.
- Update help lines (~line 103-125) and the policy text in runtime/src/subagents.ts + skills/floq-orchestrate
  (then run scripts/sync-floq-orchestrate-skill.ps1 equivalent copy into runtime/image/skills/) to mention standing approvals.

## App (UI)
- Settings > Agents, "Approvals" area: replace "There is no way to auto-approve." with text describing standing
  approvals; add a "Standing approvals" panel: list (agent, patterns, until, uses N/M, status, Revoke button,
  expandable audit of uses) and a "New standing approval" dialog.
- Also reachable from an agent's context menu / detail ("Grant standing approval...") prefilled with that agent.
- Dialog fields: agent (picker over the user's agents, required), include subagents (switch), allowed actions
  (one pattern per line, `*` = one argument; live warning for danger tokens), until (time picker; default next
  10:00 local; max 24 h), max uses (optional), note. A final summary step ("Agent X may, without asking you, until
  10:00: • ... ; uses ≤ N") with a Grant button.
- Toast/inbox entry when a standing approval is used (from the WS frame / notification).
