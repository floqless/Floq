import test from "node:test";
import assert from "node:assert/strict";
import { linkMessage, startMessage, type LinkState } from "../src/lib/local-link.ts";

const state = (over: Partial<LinkState> = {}): LinkState => ({ connection: "failed", local: true, reason: "starting", waking: false, line: null, startError: null, ...over });

test("Floq on this computer is started, never reached", () => {
  for (const connection of ["connecting", "reconnecting", "failed"] as const) {
    const said = linkMessage(state({ connection }));
    assert.equal(said.kind, "loading");
    assert.equal(said.title, "Starting Floq…");
    assert.equal(said.action, undefined);
  }
});

test("a runtime elsewhere keeps its own words", () => {
  const titles = (["connecting", "reconnecting", "failed"] as const).map((connection) => linkMessage(state({ local: false, connection })).title);
  assert.deepEqual(titles, ["Connecting to your runtime…", "Connection lost. Reconnecting…", "Can't reach your runtime"]);
});

test("each thing that needs the person has its button", () => {
  assert.equal(linkMessage(state({ reason: "docker_closed" })).action, "openDocker");
  assert.equal(linkMessage(state({ reason: "docker_closed_by_hand" })).action, "retry");
  assert.equal(linkMessage(state({ reason: "stopped" })).action, "start");
  const failed = linkMessage(state({ reason: "stopped", startError: "Port 4600 is taken." }));
  assert.deepEqual([failed.title, failed.description, failed.action], ["Floq could not start", "Port 4600 is taken.", "start"]);
});

test("an old error is not shown while it starts again", () => {
  assert.equal(linkMessage(state({ reason: "stopped", waking: true, startError: "Port 4600 is taken." })).kind, "loading");
});

test("progress lines tell an update from a start", () => {
  assert.equal(startMessage("Updating the engine").title, "Updating Floq's engine…");
  assert.deepEqual(startMessage("Downloading 40%"), { title: "Updating Floq's engine…", description: "Downloading 40%" });
  assert.equal(startMessage("Starting the database").title, "Starting Floq…");
  assert.match(startMessage("The update did not start, going back").description, /previous one is used/);
});
