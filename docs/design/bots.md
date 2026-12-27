# Bots

A bot is a lasting teammate: a name, a job, instructions, an avatar, a provider and a model. Its conversations are ordinary agent sessions with `agent_sessions.bot_id` set, so sleep, resume, fallback, notes and limits work as for any agent. Code: `runtime/src/bots.ts`. Routes: the table in `runtime/README.md`.

## Ownership

`floq_bots` rows belong to one user and one of their organizations. Every route is scoped to both, and anything else is a 404. A bot is not tied to a project: it is a member of the group chat of every project in its organization, and can be asked for work in any of them. The project column of older bots is still accepted but the app does not ask for it. A conversation without a project is listed in its bot's organization. When a team is deleted or its owner leaves it, their bots move to their personal organization, as projects do.

## Starting a conversation

`POST /v1/sessions` with `botId` takes provider, model, effort, title and project from the bot where the request does not name them. The bot's model and effort are used only with the bot's own provider. `role` cannot be combined with `botId`. Claude and Codex may later replace the title with their own, as for any agent, until the user renames it.

## Instructions

`SessionManager.launch` reads the bot on every start and resume and adds a `[FLOQ BOT v1]` block to the same system-level text that carries Floq's policy, so an edit reaches old conversations the next time they start. The block comes after Floq's rules and before the wired context. Its text is the user's, not Floq's: approval markers and `[FLOQ ...]` tags in it are neutralised, and the block says that it cannot approve anything, widen permissions or allow showing secrets. The real limits are enforced by the runtime, not by this wording.

Antigravity and ACP agents have no system prompt. Antigravity already gets this text in its first message of each start; a bot's ACP conversation now gets it the same way.

## Recruiting

There is no orchestrator to pick. `canRecruit` (on by default) becomes the session's `lead` flag, and any lead can recruit, several in one project. Changing it applies to open conversations at once. A bot with it off is refused by `floq recruit`, `floq subagent recruit` and `floq orchestrator spawn`. Role presets remain for agents that agents recruit, and old sessions with the `orchestrator` role still work.

## Deleting

Deleting a bot removes only the bot. The foreign key clears `bot_id`, and the conversations stay as plain agents. Those without a project then belong to the personal organization.
