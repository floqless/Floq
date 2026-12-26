// What GET /v1/inbox/agents/:id/transcript answers, with every kind of entry a CLI records.
import type { AgentActivity, FileChange, ToolCall, TranscriptAnswer, TranscriptEntry } from "@/components/inbox/transcript-model";

export const TRANSCRIPT_PROMPT = "The build fails on Windows. Find out why and fix it.";
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const tool = (over: Partial<ToolCall> & Pick<ToolCall, "kind">): ToolCall => ({ name: over.kind, status: "done", target: null, title: null, command: null, output: null, outputCut: false, files: [], plan: [], questions: [], ...over });
const file = (path: string, lines: string[], change: FileChange["change"] = "edited"): FileChange => ({ path, change, added: lines.filter((l) => l[0] === "+").length, removed: lines.filter((l) => l[0] === "-").length, lines, cut: false });

export function transcriptFixture(cli: "claude" | "codex" | "antigravity" | "opencode", status: AgentActivity, depth: number): TranscriptAnswer {
  let n = 0;
  const id = () => "e" + ++n;
  const call = (min: number, t: ToolCall): TranscriptEntry => ({ id: id(), at: at(min), type: "tool", tool: t });
  const say = (type: "user" | "text" | "thinking", min: number, text: string, images = 0): TranscriptEntry => ({ id: id(), at: at(min), type, text, images });
  const paths = ["/w/scripts/build.mjs", "/w/src/lib/paths.ts"];
  const edits = [file(paths[0]!, [' import { join } from "node:path";', "-const out = root + '/dist';", '+const out = join(root, "dist");', "@", "+await mkdir(out, { recursive: true });"]), file(paths[1]!, ["+export const toPosix = (path: string) => path.replaceAll(\"\\\\\", \"/\");"], "added")];
  const older: TranscriptEntry[] = depth > 1 ? Array.from({ length: 12 }, (_, i) => say(i % 2 ? "text" : "user", 200 - i, i % 2 ? "An earlier answer." : `Earlier message ${i / 2 + 1}`)) : [];
  const entries: TranscriptEntry[] = [
    ...older,
    say("user", 30, "/compact"),
    { id: id(), at: at(29), type: "notice", level: "info", text: "Earlier messages were summarized to make room", detail: null, background: false },
    say("user", 9, TRANSCRIPT_PROMPT, 1),
    say("thinking", 9, "**Looking at the build script**\n\nThe error mentions a path with two kinds of slashes."),
    say("text", 8.8, "I will look at the build script and run it once."),
    call(8.7, tool({ kind: "read", target: paths[0]! })),
    call(8.6, tool({ kind: "search", target: "root \\+ '/" , output: "scripts/build.mjs:12" })),
    call(8.5, tool({ kind: "command", title: cli === "codex" ? null : "Build once", command: "npm run build", status: "failed", output: "Error: ENOENT: no such file or directory, open 'C:\\w/dist/index.html'\n    at build (scripts/build.mjs:12)" })),
    { id: id(), at: at(8.4), type: "notice", level: "info", text: "Background command \"Watch the tests\" completed", detail: "142 passed", background: true },
    say("text", 8, "The script joins paths by hand. I will use `join` and create the folder first."),
    call(7.8, tool({ kind: "edit", target: paths[0]!, files: edits })),
    call(7.6, tool({ kind: "command", command: "npm run build && npm test", output: "142 passed" })),
    say("text", 7.4, "The build works now, and all 142 tests pass."),
    say("user", 6, "Great. Release it, but ask me before the version."),
    call(5.8, tool({ kind: "question", questions: [{ question: "Which version should it be?", options: ["1.0.107", "1.1.0"], answer: "1.0.107" }] })),
    { id: id(), at: at(5), type: "notice", level: "error", text: "Could not reach the model: Overloaded. Trying again.", detail: null, background: false },
    call(4, tool({ kind: "plan", plan: [{ text: "Set the version", state: "done" }, { text: "Write the release notes", state: "doing" }, { text: "Push the tag", state: "todo" }] })),
    call(3, tool({ kind: "command", command: "git push --force", status: "declined", output: "The user doesn't want to proceed" })),
    call(2.5, tool({ kind: "mcp", name: "github: list releases" })),
    ...(status === "waiting-for-input" ? [call(1, tool({ kind: "question", status: "running", questions: [{ question: "Publish the notes in English only?", options: ["English only", "English and Portuguese"], answer: null }] }))]
      : status === "working" ? [call(1, tool({ kind: "command", command: "npm version 1.0.107", status: "running" }))]
      : [call(1, tool({ kind: "edit", target: "/w/CHANGELOG.md", files: [file("/w/CHANGELOG.md", ["+## 1.0.107", "+- The build works on Windows"])] })), say("text", 0.5, "Version 1.0.107 is ready.")]),
  ];
  return { state: "ok", status, stamp: `${cli}:${depth}:${status}`, entries, cut: depth < 4 };
}
