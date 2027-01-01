import test from "node:test";
import assert from "node:assert/strict";
import { terminalActivity, transcriptActivity, commandActivity } from "../src/components/inbox/live-activity.ts";
import type { TranscriptEntry } from "../src/components/inbox/transcript-model.ts";

test("Claude wait and background count without command arguments or output", () => {
  const screen = "● Running sleep 20; true\n  ⎿ $ sleep 20; true (5s)\n✳ Choreographing… (31m 39s)\n1 background task";
  assert.equal(terminalActivity(screen), "Waiting 20s · 1 background task");
  assert.equal(terminalActivity("● Running curl -H PRIVATE\n✻ Working…"), "Running a command");
  assert.equal(terminalActivity("● Running sleep 20; true\n❯ next\n✳ Doing…"), "");
  assert.equal(commandActivity("gh run watch 42"), "Monitoring GitHub Actions");
});
test("activity belongs to this turn, with a last step distinct from live work", () => {
  const row = { type:"tool",tool:{kind:"read",target:"folder/report.md",status:"running"} } as TranscriptEntry;
  assert.equal(transcriptActivity([row]),"Reading report.md");
  assert.equal(transcriptActivity([row,{type:"user",text:"new turn"} as TranscriptEntry]),"");
  assert.equal(transcriptActivity([{type:"tool",tool:{kind:"command",status:"done",command:"npm test"}} as TranscriptEntry]),"Last step: Running tests");
  assert.equal(transcriptActivity([{type:"thinking",text:"private"} as TranscriptEntry]),"");
});
