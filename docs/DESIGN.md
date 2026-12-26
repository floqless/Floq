---
name: Floq
description: A focused workspace for running and directing coding agents.
colors:
  frame-light: "#ffffff"
  sheet-light: "#ffffff"
  panel-light: "#f6f6f5"
  card-light: "#ffffff"
  ink: "#17181a"
  frame-dark: "#131517"
  sheet-dark: "#131517"
  panel-dark: "#1b1d20"
  card-dark: "#1b1d20"
  raised-dark: "#222528"
  selection-dark: "#1d2023"
  text-dark: "#f2f3f4"
  secondary-text-light: "#5f6368"
  secondary-text-dark: "#a3a8ae"
  border-light: "#e4e4e1"
  border-dark: "#2a2e32"
  attention-light: "#fdf0e4"
  attention-dark: "#2c2520"
  primary-orange: "#f97316"
  primary-orange-hover: "#ea580c"
  primary-orange-text-light: "#b54708"
  primary-orange-foreground: "#211007"
typography:
  display:
    fontFamily: "Inter Variable, sans-serif"
    fontSize: "52px"
    fontWeight: 600
    lineHeight: 1.02
    letterSpacing: "-0.035em"
  title:
    fontFamily: "Inter Variable, sans-serif"
    fontSize: "24px"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Inter Variable, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Inter Variable, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.35
  mono:
    fontFamily: "Geist Mono Variable, ui-monospace, monospace"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
rounded:
  nav: "8px"
  control: "8px"
  panel: "12px"
  dialog: "12px"
  settings-dialog: "14px"
  canvas-card: "12px"
  workspace-corner: "12px"
spacing:
  xxs: "4px"
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "24px"
  xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.primary-orange}"
    textColor: "{colors.primary-orange-foreground}"
    rounded: "{rounded.control}"
    height: "32px"
    padding: "0 12px"
  button-secondary:
    backgroundColor: "{colors.card-dark}"
    textColor: "{colors.text-dark}"
    rounded: "{rounded.control}"
    height: "32px"
    padding: "0 12px"
  sidebar-selection:
    backgroundColor: "{colors.selection-dark}"
    textColor: "{colors.text-dark}"
    rounded: "{rounded.nav}"
    height: "32px"
  dialog-dark:
    backgroundColor: "{colors.card-dark}"
    textColor: "{colors.text-dark}"
    rounded: "{rounded.dialog}"
  sidebar-search:
    backgroundColor: "{colors.card-dark}"
    textColor: "{colors.text-dark}"
    rounded: "{rounded.nav}"
    height: "36px"
    padding: "0 10px"
  canvas-agent-card:
    backgroundColor: "{colors.card-dark}"
    textColor: "{colors.text-dark}"
    rounded: "{rounded.canvas-card}"
---

# Floq interface design

## North star

Floq is a focused desktop workspace for directing coding agents: a flock on a wire. The chrome is quiet and continuous so terminal output, agent status and user intent stay prominent; the agents, with their colours and eyes, are the lively thing on the screen; orange marks the one thing to do next.

## Visual register

- **Palette:** white and neutral greys. Light: sheet `#ffffff`, panels `#f6f6f5`, ink `#17181a`. Dark: sheet `#131517`, panels `#1b1d20`, text `#f2f3f4`. The main button is near-black in light and near-white in dark (`--primary`). Orange (`--brand`, `#f97316`) marks what waits for the user and the brand; never a button fill, selection or decoration. Agent avatars and provider marks carry the other colour. Status colors stay semantic.
- **Typography:** Inter for interface text on every platform and Geist Mono for code and numeric data. Page headings 24 px / 600, dialog headings 16 px / 600, group headings 16 px / 600, controls and dense data 13-14 px. Only the sign-in headline is larger (52 px).
- **One sheet:** icon rail (52 px), side panel, page, and on the right what belongs to the page (project panel or changes). They share one surface; hairlines separate them. No floating islands, gaps or shadows between them.
- **Page titles live in the title bar** of the window (`PageTitle`, `src/components/window/page-title.tsx`): icon or avatar, name, one quiet detail, then the page's own controls. Pages have no title row of their own.
- **Groups are tonal panels:** related rows sit on `--panel` (`material-content`, `settings-group`) with 12 px corners and `--panel-line` between rows. No border, gradient or shadow. A panel that waits for the user takes the attention tone (`data-tone="attention"`, `PermissionsGroup tone`). Fields on a panel use `--field`.
- **Elevation means floating:** menus, dialogs, toasts and controls over the canvas are opaque with one hairline and one `--shadow-elev-*`. Tailwind's `shadow-sm` to `shadow-2xl` map to the same three steps. No decorative texture, glow, grain, pixel dots or glass highlight anywhere.
- **Density and shape:** 32 px project/workspace rows and 28 px agent rows with stable utility-action slots; 8 px controls and navigation rows, 12 px panels, cards and dialogs. Row geometry does not change on hover, selection or keyboard focus.
- **The wire:** `FlockWire` (`src/components/agents/flock-wire.tsx`) perches avatars on a slack line. It appears on sign-in only (six fixed birds) and is static.
- **Native material:** when Mica, Acrylic or vibrancy is active, the window tint alone colours the whole frame, so it stays continuous; the canvas plane, its floating controls and fields, and the right sidebar take theme-matched tints. Panels, cards, terminals, dialogs and menus stay opaque, except the Settings and app dialogs, which show the material through a tint. Solid, OS reduced transparency and forced colours use opaque fills.
- **Notifications:** one Sonner stack at the top center, below the native titlebar. Toasts open from the notch into a plain opaque card with semantic status icons, clear text, compact actions and natural wrapping. Keep the standard live-region, dismissal, action and timeout behavior. On narrow screens, stay inside the safe area and available width.
- **Empty states** are a line icon without a tile, a 16 px heading, one sentence and the next step.
- **Icons:** import them from `@/components/icons`, the one file that names the icon package, so the set can be changed in one place. Plugins import the package themselves. Icons explain an action or model choice and retain accessible names on icon-only controls.
- **Motion:** preserve existing purposeful transitions only where they clarify state; do not add ambient movement. Respect OS and Floq reduced-motion settings.

## Token ownership

`src/index.css` owns the runtime theme variables and typography. Shared UI components under `src/components/ui` consume those tokens. Feature components should use semantic tokens and shared primitives instead of duplicating colors or control behavior.

## Interaction baseline

Controls use native button/link semantics where possible, visible keyboard focus, clear pointer affordance, and a meaningful disabled or loading state. Long dialog content scrolls inside a stable shell; paginated lists may load on scroll when the scroll container and retry state remain clear.

## Theme and runtime mapping

The runtime token source is `src/index.css` (Model B: runtime CSS is canonical; DESIGN.md mirrors accepted values). `:root` holds the light tokens and `.dark` the dark ones; the canvas adds only its own plane, dot and card border in `.canvas-chrome-light` / `.canvas-chrome-dark`. `src/lib/terminal-theme.ts` and `--terminal-bg` change together (`#f5f8f9` light, `#0b1114` dark). Focus uses a clear orange ring (`#c2410c` light, `#fb923c` dark). Main text uses foreground tokens; orange is not used for selected navigation labels or rails.

Keep focus rings clearly visible against both themes. Shared loading placeholders use `AsciiSkeleton` from `ascii-reveal`; data that has arrived can enter with `AsciiReveal`. Preserve final content geometry, keep dense placeholders still by default, and honor both OS and Floq reduced motion. Native Mica, Acrylic, and vibrancy follow the OS transparency preference where supported; Solid is opaque. All materials use accessible forced-color fallbacks, and browsers without backdrop-filter get an opaque surface. Do not add ambient movement behind working surfaces.

## Home

Home answers "what needs me?" and "how is it going?". The title bar has the two tabs, Now and Usage, and New agent. It opens on Now.

- **Now:** on the left three numbers (waiting for you, awake agents, tokens in the last 7 days), usage limits beside work by agent, then the agents. On the right "Needs you"; below a 900 px content width it comes first. Needs you lists requests (approvals and ports), then questions, then failed agents. Each kind has its own number in words. Review opens the existing dialog on that request: Home never has an Allow button. Agents are listed running first, then sleeping, then ended, with their state in words, six at a time. The week's numbers come from one statistics request, repeated every five minutes at most.
- **Unknown is not zero:** "Nothing is waiting for you" shows only after the runtime's lists were read. Before that, and after a failure, Home says so. A limit nobody reported reads "Unknown".
- **Usage:** the range and project filters, totals, token or cost chart, limits, top agents, operations, and usage by model, project and tool. The tab is loaded on first use and unmounted when closed. A failure to load statistics stays in this tab.
- **Empty states** give the next step: Add project, or start the first agent.
- **Work by agent** shows up to five columns in the colour of each agent's face, with the number under it and in the accessible name.
- **Needs you** takes the attention tone only while something waits.

## Project navigation

Use the supplied Orca sidebar reference for density and hierarchy: 32 px project and workspace rows, 28 px agent rows with 4 px between agents, shallow indentation without tree rails, muted branch icons, and a small primary-checkout badge. Retain the existing semantic theme tokens and provider marks. Project, workspace, and folder disclosure state is saved per runtime and user; unseen entries remain expanded by default. Workspace rows provide a direct New agent action that selects the exact project and branch before opening the shared composer. Only the hovered row reveals its utility actions; keyboard focus and open menus reveal them too, and touch keeps them visible. Refresh failures sit below the retained project list with Retry. The terminal split toolbar control is temporarily hidden. The left sidebar starts with an organization block (rounded avatar, bold name, role line, chevron) at the top; it opens the organization list. Search is in the title bar.

The project canvas puts its toolbar (project identity, Wake all, Vault, New agent, canvas tools) in the app titlebar and inherits titlebar chrome; the project identity (project mark, name, and the current branch as muted secondary text, no branch icon) sits on the left right after the back/forward buttons and truncates before touching the toolbar; the toolbar cluster is centred on the window width, not on the leftover slot, with Changes as its own icon button (diff icon plus a capped count badge) at its start, opening the changes panel on the right. Tools fold into a Canvas tools menu at narrow widths while the Changes button stays visible. Vault and New agent always stay visible.

Canvas selection is neutral: the selected-node halo and the marquee rectangle use foreground tokens, never orange or provider accents. Shift/Cmd/Ctrl marquee adds to the selection, and Esc or a pane click clears notes and app windows as well as agents. App windows are canvas nodes (one per running display), resizable when selected. The right sidebar has Files and Artifacts tabs; files open in a document preview dialog and are created inline in the tree. Below 1024 px the right sidebar overlays the workspace with the overlay shadow and no blur plane.

Agent identity is a Floq avatar: a flat blob with two white eyes, drawn as inline SVG by `src/lib/robot-avatar.ts` and seeded by the session UUID (same seed, same avatar; only append to its tables). Nine original shapes (orb, drop, peak, cloud, pill, clover, tile, wave, bean), six eye styles, a slight tilt and an optional specular highlight (24 px and up only), on a ten-colour palette led by Floq orange (#FF8A08). No outline, gradient or mouth. The provider logo is a small disc fully inside the bottom-right corner, ringed in the surrounding surface colour and never over the eyes; Settings > Appearance > Robot avatars off shows the provider logo alone. The agent card header carries avatar, title, a state label (Running, Starting, Sleeping, Exited, Failed; no status dot), role chips (icon + capitalized label; Orchestrator and Subagent share one chip style), and a trailing Open action; linking is done by dragging between handles or the canvas toolbar, with no per-card link button or "in context" chip.

A bot is a lasting teammate: a face, a name, a job, instructions and what it runs on. Its chats are ordinary agent sessions. In the side panel bots come first and keep their place; agents without a bot follow under "Other agents". The line under a name says the state ("Waiting for your OK", "Asks a question", "Stopped with an error"), else the chat it works on, else its job; the orange dot is only for what waits for the user. A bot's own colour shows on its face and on the cover of its profile, nowhere else. The user picks a face with Shuffle and Colour; every template has a fixed face until then. New bot and Edit are one full page led by the large face, with provider and model in one line and the rest behind "More". Styles: `src/components/bots/bots.css`.

The rail on the left edge holds the pages as icons: Home, Inbox, Permissions, Projects, Skills & MCP, Secrets, Terminal, then plugin pages (past two they go in More); at its foot notifications, settings and the account. An orange mark means something waits there. The rail stays when the side panel is hidden. The side panel lists who works here (48 px rows: avatar, name, one line on what they do, orange mark when they wait for the user), then Projects. Agents that ended normally are not listed. Changes open as a panel on the right, in the place of the project panel: totals, then one collapsible diff per file. The footer order is usage on the left; Requests (only while something waits), network, memory, storage on the right. Tasks is an organization workspace; keep task boards within the established compact, token-based surface language. Skills & MCP is a first-class workspace view; keep the terminal panel mounted but hidden while another view is active so terminal scrollback survives navigation.

The account menu owns the active organization scope shared with Tasks. Show the selected organization in the account card and switch it through the menu; validate persisted selections against the organizations available to the signed-in user. Keep account preferences and the global sidebar state scoped to the runtime and user. Treat local storage as optional and avoid storing credentials there.

An organization is a partition of the signed-in user's own projects, not shared access: every user has an always-present Personal organization (cannot be renamed, left, deleted or invited to) and each project belongs to exactly one organization. Switching organization, from any entry point, runs one flow in the runtime store: the client sends `X-Floq-Organization` on every request, projects and sessions are cleared and in-flight responses from the old organization are dropped, open canvas and session views go home, the folder cache is keyed by organization, and the last canvas is restored per organization if it exists there. Running agents keep running while hidden. Switcher components never carry switch logic. Empty states in an organization say projects created there belong to it. Adding a repository that already exists in another organization offers Switch to that organization or Move here. Sharing projects between members is future work (sandboxes and files are per user). Personal organizations have a NULL slug and the `personal-` slug prefix is reserved. By design, session-id routes (`/v1/sessions/:id/*`, files, artifacts, ports) and the `/v1/events` WebSocket are not organization-scoped: they are always the same user's, so events of sessions in other organizations still stream and clients filter by `session.organizationId`. Agent-facing `/internal` routes (`floq list|ask|link|skills|mcp|projects`) are scoped to the caller's organization and refuse another organization's agents or projects with `cross_org_disabled`. Rollback: an older runtime inserts `user_project_folders` rows by `(user_id)` alone; a trigger fills the organization, but its `ON CONFLICT (user_id)` finds no matching constraint after the primary key became `(user_id, organization_id)`, so downgrading needs manual SQL for folders. `floq_projects.organization_id` is `ON DELETE RESTRICT`: reassign projects before deleting an organization or user outside the runtime.

Tasks uses the app titlebar for a compact, horizontally scrollable board tab strip matching agent tabs. Tabs open on demand, close independently, and keep an active selection; keyboard arrows move between tabs, while B opens the searchable board picker. The picker groups Favorites, Recent, and All boards; searches show a single deduplicated result group and the organization selector changes the shared account organization scope. Persist favorites, recents, open tab IDs, and active board per runtime, user, and organization. Validate every restored board ID against the server's authorized list; preserve an intentionally empty tab set and never open every board automatically. Keep the mobile picker in a bounded dialog. The board canvas uses compact horizontal lists and card stacks. Desktop cards can be dragged between lists; the card detail List selector provides the same move for keyboard and touch users. Card details own editing, assignment, due dates, and deletion. Put infrequent create, invite, join, rename, and destructive actions in focused shared dialogs or menus. Performance preferences are device-local: explain immediate scrollback trimming and the coarse memory hint in the setting copy; reduced background refresh changes polling only while the window is hidden.

Task source navigation is composed through the same slot in desktop and mobile navigation. Future providers such as Movidesk or Azure DevOps should add a source group with a stable source ID, label, and view render slot, then display only real data the user is authorized to access. Keep provider authentication and data loading inside that provider's implementation; do not add placeholder sources or mix external tickets into native board results.

The required sign-in dialog offers a dedicated invitation registration panel without changing public signup policy. Keep token entry in transient form state, use the shared auth field and validation patterns, and cap the dialog height so the content scrolls on short or narrow viewports. Existing accounts sign in and accept the invitation through the same dialog flow.

Workspace rows reserve fixed space for disclosure and worktree menu buttons, including when hidden. Long branch names truncate before these controls; row-specific padding and action offsets take precedence over shared sidebar defaults.

Terminal sessions accept dragged files and a keyboard-accessible picker. Keep upload feedback compact and token-based; show per-file progress/errors while preserving valid files in a mixed selection. Limit files to 4 MiB each, 16 MiB total, and 20 files per drop. Save attachments in the user's private runtime storage outside the checkout, then paste shell-quoted absolute paths into the terminal without executing them. Drag and drop must keep the picker alternative.

## Inbox

- Inbox is a core page in the rail, with its unread count. It holds what agents say (messages), what they ask (questions and requests) and what happened (updates). It is not a plugin and carries no outside messaging service.
- **Layout:** the list on the left, the open conversation on the right. While only one fits, the list gives way to the conversation, which then has a back button.
- **List:** one row per agent, with its messages and open requests together. What waits for the user is on top, then newest first. Filters: Needs you, All. An orange dot waits for the user, a grey dot is unread. Repeated updates are one row with a count.
- **Conversation:** what the user wrote is a quiet bubble on the right; what the agent wrote is plain text on the left. Reports of work in progress fold into one line. A message from another agent, a question, a request and a plan are cards in the same column. An agent that waits opens on its request alone, with Open chat beside the title. While a request for an OK waits, writing in the field denies it first and then sends the text; the field says so. Opening a row marks it read; a hidden window reads nothing.
- **Keyboard:** arrow keys, Home and End move through the rows, also down from the search field. Enter sends, Shift+Enter starts a new line. Ctrl/Cmd+J goes to the next request.
- **Colour:** only app tokens and shared components. No palette, background or font of its own.

## Memory

The Memory dialog (canvas toolbar) is a calm, keyboard-first knowledge view: header, one toolbar, then the list or the graph with a docked detail pane on the right (side by side from 768 px; stacked below). Spacing follows the 4 px grid: 20 px dialog gutters, 12 px between header, toolbar and body, 12 px between panes, rows of 76 px.

- **Colour:** memory types use the Floq palette from `src/lib/robot-avatar.ts`: decision = Floq orange (lead), fact = sky, procedure = teal, episode = violet (hues 60°+ apart). `--mem-<type>` fills discs and dots; `--mem-<type>-ink` is the AA text variant for labels on panes. Selection stays neutral (foreground tint plus a 3 px type-colour tab on the open row).
- **Surfaces:** panes are theme-tinted fills over the dialog. Solid material, reduced transparency and forced colours make them opaque without blur. Floating graph controls use the 8 px dialog blur.
- **Graph:** the stage is the agent canvas plane with the same dot grid, which pans and zooms with the graph. Nodes are soft discs with a stage-coloured cut-out rim; pinned nodes add an outer ring, forgotten nodes are hollow and dashed, groups are tinted bubbles with a count. Links are thin muted quadratic curves (weight sets width and opacity). Hover or selection draws the node's links in its endpoint colours, adds a soft glow and dims the rest; the focused label sits in a pill. Supersedes links are dashed orange curves with an arrow head. Labels are collision-aware and quieter at rest.
- **Dates:** relative ("5m ago") in the UI, absolute in the tooltip and `<time datetime>`; missing or unparseable values render "—".
- **Motion:** the force layout settles visibly and the detail pane slides in 8 px over 200 ms; reduced motion (OS or Floq) solves the layout synchronously and removes both.

## Plugins

- Plugins extend Floq through declared contribution points only. They never restyle core surfaces or change core navigation order.
- **Navigation:** core order stays as in "Project navigation". Enabled plugin views follow Terminal in Tools, in plugin-name order, as tiles with Tabler icons or in its More menu. They behave like core simple views: the terminal stays mounted and hidden, and history covers them.
- **Task sources:** each enabled source is one source group in the Tasks board picker (stable source ID, label, view slot), as already anticipated in "Project navigation". A source shows only data the user is authorized to see, never mixes into native board results, and needs no placeholder sources.
- **Settings page:** Settings fills the work sheet, with its sections on the left and one flat column on the right (`settings.css`: rows between hairlines, no panels). Escape, the close button, Back and any page in the rail close it.
- **Settings:** plugin enablement and configuration live in Settings > Plugins. Credentials are vault secrets referenced by name and are never typed into plugin settings. Model routing (Jev) is not a plugin: it has its own Settings section, off until the user turns it on, and says beside the switch what leaves the computer.
- **Surfaces:** plugin views use `PluginPage` and the plugin kit (`src/plugins/kit`). Plugin views follow the same material, blur and opacity rules as core pages, and plugins add no new blur layers or ambient motion.
- **Failure:** a failing plugin shows its own contained error state, and the rest of Floq stays usable.
