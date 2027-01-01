import type { TranscriptEntry } from "./transcript-model.ts";

// Only return fixed descriptions and numeric durations. Never echo a shell command,
// arguments, terminal output, prompts or model reasoning into the live status.
export function commandActivity(command: string): string {
  const cmd = command.trim();
  const wait = /^(?:sleep|Start-Sleep(?:\s+-Seconds)?)\s+(\d{1,6})(?:s)?(?:\s*;|\s*$)/i.exec(cmd);
  if (wait) return "Waiting " + wait[1] + "s";
  if (/^gh run watch\b/.test(cmd)) return "Monitoring GitHub Actions";
  if (/^gh (?:run|release)\b/.test(cmd)) return "Checking GitHub builds and releases";
  if (/^(?:npm|pnpm|yarn|bun) (?:run )?build\b|^cargo build\b/.test(cmd)) return "Building the project";
  if (/^(?:(?:npm|pnpm|yarn|bun|cargo) (?:run )?test\b|pytest\b|(?:npx )?playwright test\b|node .*--test\b)/.test(cmd)) return "Running tests";
  if (/^git (?:status|diff|log|show)\b/.test(cmd)) return "Inspecting Git changes";
  if (/^(?:rg|grep|find|Select-String)\s/.test(cmd)) return "Searching files";
  if (/^(?:cat|head|tail|Get-Content)\s/.test(cmd)) return "Reading files";
  return "Running a command";
}

export function terminalActivity(screen: string): string {
  const lines = screen.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/^\s*[✢✳✶✻✽✼✹✷✸✺·*]\s+\S.*(?:…|\.\.\.)/.test(lines[i]!)) continue;
    const tasks = /\b(\d{1,3}) background tasks?\b/.exec(lines.slice(i + 1).join("\n"));
    const background = tasks ? " · " + tasks[1] + " background task" + (tasks[1] === "1" ? "" : "s") : "";
    for (let j = i - 1; j >= Math.max(0, i - 8); j--) {
      const line = lines[j]!;
      if (/^\s*[❯>]/.test(line)) break;
      const bullet = /^\s*[●⏺•]\s+(.+)/.exec(line);
      if (!bullet) continue;
      const running = /^Running\s+(.+)/.exec(bullet[1]!);
      if (running) return commandActivity(running[1]!) + background;
      if (/^Waiting\b/.test(bullet[1]!)) return "Waiting for results" + background;
      break;
    }
    break;
  }
  return "";
}

export function transcriptActivity(entries: readonly TranscriptEntry[]): string {
  let last = "";
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.type === "user") break;
    if (entry.type !== "tool") continue;
    const t = entry.tool;
    if (t.status !== "running" && last) continue;
    const base = t.kind === "command" ? commandActivity(t.command ?? "")
      : t.name === "Poll" ? "Waiting for results"
      : ({ read: "Reading files", edit: "Editing files", search: "Searching files", list: "Listing files",
          web: "Looking up information", plan: "Updating the plan", question: "Waiting for input",
          agent: "Working with an agent", mcp: "Using an integration", other: "Using a tool" })[t.kind];
    // Use only metadata already shown on the tool row, never its command or output.
    const name = (t.kind === "read" || t.kind === "edit") ? t.target?.split(/[\\/]/).pop() : null;
    const action = name ? base.replace("files", () => name) : t.title?.trim().slice(0, 140) || base;
    if (t.status === "running") return action;
    last = "Last step: " + action + (t.status === "done" ? "" : " (" + t.status + ")");
  }
  return last;
}

// Prefer a specific tool description. A terminal repaint is not another command.
export function currentActivity(task: string, known: string) {
  const live = known.startsWith("Last step: ") ? "" : known;
  const [command, background] = task.split(" · ");
  const label = live && live !== "Running a command" ? live : command || live;
  return label && background ? label + " · " + background : label;
}
