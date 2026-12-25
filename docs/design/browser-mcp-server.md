# Shared browser MCP and project Playwright design

Status: shared browser MCP endpoint implemented in the runtime. Project Playwright integration remains a proposal.

The runtime exposes one authenticated Streamable HTTP MCP endpoint and starts one pinned Playwright MCP worker per user on the first browser tool call. It serves the generated tool list without starting a browser or worker. Each MCP session gets its own Playwright server and project file root while using the same owner's persistent browser context, so login state is intentionally shared across that owner's agents. A second user is refused. The real-browser MCP gate passed with cached Chromium r1254 and image-pinned r1252; worker PSS samples were captured with r1254.

## Goals and constraints

- Keep browser tools available through one runtime-owned Streamable HTTP endpoint; do not start a Playwright MCP process for each agent.
- Keep the existing browser daemon, sandbox, egress policy, tool names and schemas, redaction, and user-visible browser status/version/restart behavior.
- `tools/list` must work while the browser is stopped. Starting a browser or Playwright worker happens on the first browser tool call. Keep a worker while any MCP session remains open, so idle time cannot discard tabs or interrupt another call. A worker is eligible to stop only after its sessions close.
- Every request is authorized as one agent session. The session can reach only its user's browser and the Browser nodes linked to that session. Origin and Host are checked before MCP handling. Tokens stay out of argv, logs, and shared-readable files.
- Browser automation for projects is separate from the interactive browser profile and cookies. Test processes and browser processes remain in the same per-user sandbox network so project localhost stays reachable.

## Shared MCP service

Two implementations were considered:

1. **One pinned `@playwright/mcp` worker per user, started on first use and proxied by the runtime.** This keeps the existing user's persistent profile and cookies available to the wired agents, and could lower helper RAM from one process per connected agent to one per active user. The runtime must scope only session-owned state: tabs, element references, snapshots, dialogs, file choosers, downloads and output files. An agent can list/select/close another agent's tabs only when both sessions are wired to the same Browser node, matching current behavior. The pinned package exposes an `isolatedContext` argument on some tools and a `--shared-browser-context` option, but that is not enough evidence that all state is isolated by authenticated MCP session. Do not enable this mode until concurrent-session tests pass.
2. **Runtime-owned MCP endpoint with one lazy worker per user.** Keep MCP transport/authentication and per-session authorization in the runtime, and keep Playwright imports and its heap out of the long-lived runtime process. The worker starts on first call and exits after idle. Preserve the persistent profile for same-user interactive sessions; scope session-owned state and enforce the existing shared Browser-node rules. The runtime passes only the calling session's authorized node/page and sandbox file bridge. Never attach project test contexts to the interactive daemon/profile.

**Implementation:** use option 2. `@playwright/mcp` 0.0.84 exports `createConnection(config, contextGetter)`, allowing one worker process to host an MCP server instance per authenticated session with a session-specific context getter. The generated tool list excludes `browser_run_code_unsafe`; that tool can execute code in the server process and is rejected by both runtime and worker allow-lists. `browser_evaluate` remains page-scoped. The daemon also rejects non-http(s)/about:blank target creation and page navigation, including attempts from page scripts. Before this guard, direct MCP navigation was delegated to Playwright/Chromium without the daemon's UI URL validation. The tool-list test compares all remaining schemas to the pinned package. Provider stdio adapters, if needed, still require PSS measurement.

The runtime must reject cross-origin requests and invalid Host values before token lookup. For every tool call, resolve the existing session token and session/user mapping, then check current Browser-node links. Do not accept a client-supplied user id, context id, file root, or browser endpoint as authority. Reconnect after runtime restart by reinitializing the HTTP MCP session with the session token; discard expired transport sessions and recreate their isolated contexts.

All four providers need to be checked against the runtime's actual pinned versions and configuration paths. Current documentation indicates remote HTTP header support for Claude Code, Codex, OpenCode, and Antigravity. Keep the agent token in the provider process environment and refer to it from MCP configuration; never write the value into config. If a shipped provider cannot inject an Authorization header from environment, the smallest fallback is its local stdio adapter that reads the token from its inherited environment and forwards requests over loopback HTTP. This adapter must not add the token to argv or a file.

## Project Playwright

The normal browser daemon cannot serve tests: it is the interactive profile, and exposing its CDP endpoint gives full control of its cookies and tabs. Tests require a separate, ephemeral browser process and context for every run, with a per-run endpoint token, quotas, a short idle timeout, and cleanup when the test process exits or is killed. Run that process inside the calling user's sandbox/network namespace; then its browser can reach the project's dev server on sandbox localhost. A browser outside that namespace cannot.

Options:

- **`launchServer` / `run-server` plus `PW_TEST_CONNECT_WS_ENDPOINT`:** best automation coverage for Playwright Test; the test runner connects to the remote Playwright protocol. The documented compatibility requirement is same Playwright major and minor version (for example, 1.2.3 connects to 1.2.x). Other applications can call `browserType.connect()`. A project on another major/minor must get a clear incompatibility error and an explicit opt-in path for its own versioned server/browser; never silently run a different version. This is not a universal hook for arbitrary Playwright scripts, and projects can override the environment variable.
- **`connectOverCDP`:** Chromium only and documented as lower fidelity than Playwright's protocol. It does not automatically redirect Playwright Test. Reject it as the general solution.
- **Read-only shared browser store:** can avoid duplicate downloads only when the required browser revision exists and the project is configured to use it. `PLAYWRIGHT_BROWSERS_PATH` and `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD` alone do not guarantee revision compatibility. Executable-path overrides are not universal across Node, Python, Java and .NET. This is a fallback for supported exact versions, not the primary transparent integration.

**Recommendation:** first test Playwright's own server protocol. The project's Playwright Test can connect through `PW_TEST_CONNECT_WS_ENDPOINT`; other clients use `browserType.connect()`. Confirm the documented major/minor rule against source and by running Playwright 1.65.0 and 1.65.2 clients against one server. Both are 1.65 minor, while the current image's MCP dependency is 1.65.0-alpha-2026-10-30. If the route cannot work with the shared Chromium daemon and a fresh isolated test context, use a Floq-owned, read-only browser store as fallback. Stable 1.65.0 expects Chromium revision 1254 and 1.65.2 expects 1255; the image alpha currently has revision 1252, so those stable builds need additional verified browser revisions. Floq downloads each revision once; the store is not writable by agents. Provide `PLAYWRIGHT_BROWSERS_PATH` and disable automatic downloads in each sandbox, with a per-project opt-out. Do not edit project files or silently run a mismatched browser.

The server must not share project contexts with the interactive browser. The project can inspect its own sandbox files by design, but cannot read another user's paths: bind all upload/download paths to the invoking sandbox root, reject traversal and symlink escape, and write generated artifacts inside that root. Limit concurrent contexts and browser memory per user. Keep separate ephemeral user-data directories and remove them on normal exit; ensure the sandbox supervisor reaps server and browser processes after killed runs.

## Measurement plan and current evidence

| Scenario | Processes/sessions | PSS samples (MiB) | Chromium included? |
| --- | ---: | --- | --- |
| Before: one pinned `@playwright/mcp` CLI per agent, initialized + tools/list | 1 | 78.1, 78.1, 78.1 | No browser launched |
| Before: one pinned `@playwright/mcp` CLI per agent, initialized + tools/list | 5 | 396.9, 396.9, 396.9 | No browser launched |
| Before: one pinned `@playwright/mcp` CLI per agent, initialized + tools/list | 10 | 791.5, 792.4, 792.8 | No browser launched |
| After: one shared worker | 1 MCP session | 84.8, 84.8, 84.8 | No |
| After: one shared worker | 5 MCP sessions | 100.8, 100.9, 100.8 | No |
| After: one shared worker | 10 MCP sessions | 117.1, 117.1, 117.1 | No |
| Full runtime, SDK unloaded | 1 runtime | 61.9, 62.0, 62.0 | No |
| Full runtime, SDK loaded through the package's CommonJS entries using the inspector | 1 runtime | 75.4, 75.4, 75.3 | No |

The old-process baseline starts one pinned `@playwright/mcp` CLI per agent, initializes MCP and calls tools/list; it does not launch a browser. The 75.5 MiB old live-session sample above was from one prior observation and is separate from this repeatable baseline. The shared-worker rows are real browser sessions; PSS excludes Chromium in both cases. The runtime PSS probe ran with no real agents and a PGlite server in a separate process. The runtime migrated successfully and started, then its app pool received `Connection terminated unexpectedly` and repeated `read ECONNRESET` errors; PGlite did not sustain the runtime's pooled connections. The “SDK loaded” row imports the same pinned SDK's CommonJS entries because Node inspector evaluation cannot perform ESM dynamic import; it is a full-runtime loaded-module probe, but it is not the runtime's exact ESM lazy-import path. The r1252 isolation gate passed; its PSS was not measured.

The real-browser MCP gate passes with the added long-call/idle-peer, worker-crash recovery, daemon restart, tab reorder, and forbidden-scheme cases. The standalone worker session-cache race test passes. A focused real-daemon alert/confirm/prompt plus download-start/download-done test passes on r1252. Cross-agent dialog ownership and per-agent download path isolation remain unverified. The older combined dialog/download/copy/crash test still fails after the dialog and download sections, at its clipboard assertion. The r1254 run also logged a browser version mismatch (actual 158, fixture expects 157).

Use PSS from `/proc/<pid>/smaps_rollup` (plus private dirty and swap) for each process and descendants, with the same script and host conditions. Capture cold start, loaded modules, and synthetic sessions with terminal output. Report each provider's idle/working/sleeping state and browser helper counts at 1, 3 and 6 agents. Record process command lines only after redacting credentials. Separate runtime, provider CLI, MCP helpers, browser/daemon, gocryptfs and database groups.

The initial supplied sample is one 18-minute-old Claude session: Claude 184 MB, TradingView MCP 79 MB, Playwright MCP 62 MB, and floq-browser-mcp 14 MB PSS (339 MB total across the sampled groups). The user has decided TradingView MCP is going away, so exclude it from the after design. This sample is a single PSS observation, not a controlled baseline; it does not measure the runtime or Chromium, and does not establish per-agent working/sleeping costs.

The user reports projects on Playwright 1.65.0 and 1.65.2, while the image currently has 1.65.0-alpha-2026-10-30 and Chromium revision 1252. Inspection of the stable `playwright-core` manifests found revisions 1254 and 1255 respectively. Measure actual installed browser directory bytes and package versions, plus PSS for whichever server/store path is implemented. Do not invent disk/RAM savings: measure before and after. A shared read-only store removes duplicate browser downloads only for exact revisions present; browser process memory remains and may increase with concurrent runs. Do not delete existing `ms-playwright` data as part of measurement.

## Memory-aware agent scheduling proposal

Use measured free memory and per-provider state costs, not a fixed agent-count ceiling, to estimate how many additional agents fit. Show the user the estimate with its inputs and reserve margin. On pressure, sleep the longest-idle agents first. Never interrupt an agent that is working or waiting for approval. A candidate must be quiescent, and the runtime must confirm that its provider and children exit before crediting reclaimed memory. Keep explicit user controls to wake/sleep sessions and handle swap/OOM pressure conservatively. Report PSS per idle, working and sleeping agent for Claude, Codex, OpenCode and Antigravity before choosing a policy.

## Verification gates before implementation

1. Measure process and disk baselines, including provider helpers and browser counts at 1/3/6 agents.
2. Prove two simultaneous authenticated sessions cannot observe or affect each other's tabs, dialogs, downloads, snapshots, output files, or element references.
3. Test Origin/Host rejection, expired/restarted sessions, netns-required localhost access, per-user quotas, idle shutdown, and cleanup after SIGTERM/SIGKILL.
4. Verify schemas/output behavior against the pinned MCP version and test all four provider transports.
5. Verify project version mismatch, Firefox/WebKit and unsupported language messaging without modifying project files.
6. Compare measurements from the same scripts and conditions. Do not set a heap limit or claim savings from estimates.
