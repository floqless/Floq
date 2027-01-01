import { test } from "node:test";
import assert from "node:assert/strict";
import { ChatBrowserRelay, PanelLaunches } from "../src/chatBrowser.js";

test("desktop grants exactly one session, delivers once, revokes pending actions", async () => {
  const relay = new ChatBrowserRelay();
  const owner = "00000000-0000-4000-8000-000000000001";
  relay.poll("u", "a", { owner });
  assert.throws(() => relay.execute("u", "b", ["read"]));
  assert.throws(() => relay.execute("other", "a", ["read"]));
  assert.throws(() => relay.execute("u", "a", ["eval", "code"]));
  const result = relay.execute("u", "a", ["read"]);
  const { request } = relay.poll("u", "a", { owner });
  assert.deepEqual(request?.args, ["read"]);
  assert.equal(relay.poll("u", "a", { owner }).request, null);
  relay.poll("u", "a", { owner, id: request?.id, result: "title" });
  assert.equal(await result, "title");
  const pending = relay.execute("u", "a", ["click", "2"]);
  relay.poll("u", "a", { owner, stop: true });
  assert.equal(await pending, "Browser control ended");
  assert.throws(() => relay.execute("u", "a", ["read"]));
});
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

test("floq browser chat passes the selected action and preserves spaces", async () => {
  let received;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    received = { path: req.url, body: JSON.parse(raw) };
    res.end(JSON.stringify({ result: "Filled" }));
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const cli = fileURLToPath(new URL("../image/floq.mts", import.meta.url));
    const child = spawn(process.execPath, ["--import", "tsx", cli, "browser", "chat", "fill", "3", "Sao Paulo"], {
      env: { ...process.env, FLOQ_API_URL: "http://127.0.0.1:" + address.port, FLOQ_AGENT_TOKEN: "test" },
    });
    let output = "";
    child.stdout.on("data", chunk => output += chunk);
    assert.equal(await new Promise(resolve => child.on("close", resolve)), 0);
    assert.match(output, /Filled/);
    assert.deepEqual(received, { path: "/internal/browser/chat", body: { args: ["fill", "3", "Sao Paulo"] } });
  } finally { server.close(); }
});

test("TinyDroid isolates grants and restricts device input", async () => {
  const tiny = new ChatBrowserRelay("TinyDroid");
  const owner = "00000000-0000-4000-8000-000000000001";
  tiny.poll("u", "a", { owner });
  assert.throws(() => new ChatBrowserRelay().execute("u", "a", ["read"]));
  assert.throws(() => tiny.execute("u", "b", ["read"]));
  for (const args of [["go"], ["shell"], ["type", "a&b"], ["tap", "1", "10000"], ["home", "x"]])
    assert.throws(() => tiny.execute("u", "a", args));
  const args = ["swipe", "1", "2", "3", "4"];
  const result = tiny.execute("u", "a", args);
  assert.deepEqual(tiny.poll("u", "a", { owner }).request?.args, args);
  tiny.poll("u", "a", { owner, stop: true });
  assert.equal(await result, "TinyDroid control ended");
});
test("floq tinydroid passes the selected action and preserves spaces", async () => {
  let received;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    received = { path: req.url, body: JSON.parse(raw) };
    res.end(JSON.stringify({ result: "Filled" }));
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const cli = fileURLToPath(new URL("../image/floq.mts", import.meta.url));
    const child = spawn(process.execPath, ["--import", "tsx", cli, "tinydroid", "type", "Sao Paulo"], {
      env: { ...process.env, FLOQ_API_URL: "http://127.0.0.1:" + address.port, FLOQ_AGENT_TOKEN: "test" },
    });
    let output = "";
    child.stdout.on("data", chunk => output += chunk);
    assert.equal(await new Promise(resolve => child.on("close", resolve)), 0);
    assert.match(output, /Filled/);
    assert.deepEqual(received, { path: "/internal/tinydroid", body: { args: ["type", "Sao Paulo"] } });
  } finally { server.close(); }
});

test("TinyDroid validates open, shot and Unicode input and keeps takeover reversible", async () => {
  const device = new ChatBrowserRelay("TinyDroid");
  const owner = "00000000-0000-4000-8000-000000000001";
  const poll = (body = {}) => device.poll("u", "s", { owner, ...body });
  const send = (args: string[]) => device.execute("u", "s", args);
  assert.throws(() => send(["shot"]), /No active/);
  poll();
  for (const args of [["install","test.apk"],["shot","path"],["open","-p"],["open","com.foo;id"],["open","a..b"],["type","a\nid"],["type","a&b"]])
    assert.throws(() => send(args), /Invalid/);
  for (const args of [["type","a\u00e7\u00e3o"],["open","com.unify.app"],["shot"]]) {
    const result = send(args);
    const request = poll().request!;
    assert.deepEqual(request.args, args);
    const value = "png:" + "A".repeat(100000);
    poll({ id: request.id, result: value });
    assert.equal((await result).length, args[0] === "shot" ? value.length : 16000);
  }
  const pending = send(["read"]);
  poll({ manual: true });
  assert.match(await pending, /took control/);
  assert.throws(() => send(["shot"]), /user has control/);
  poll();
  const resumed = send(["enter"]);
  assert.equal(poll().request?.args[0], "enter");
  poll({ stop: true });
  assert.match(await resumed, /ended/);
});

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("shot saves a large PNG in the project's Artifacts directory without printing image data", async () => {
  const root = mkdtempSync(join(tmpdir(), "floq-shot-"));
  const bytes = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(100000)]);
  const server = createServer((req, res) => {
    req.resume();
    res.end(JSON.stringify({ result: "png:" + bytes.toString("base64") }));
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const cli = fileURLToPath(new URL("../image/floq.mts", import.meta.url));
    const child = spawn(process.execPath, ["--import", "tsx", cli, "tinydroid", "shot"], {
      env: { ...process.env, FLOQ_ARTIFACTS_DIR: root, FLOQ_API_URL: "http://127.0.0.1:" + address.port, FLOQ_AGENT_TOKEN: "test" },
    });
    let output = "";
    child.stdout.on("data", chunk => output += chunk);
    assert.equal(await new Promise(resolve => child.on("close", resolve)), 0);
    assert.ok(output.startsWith(join(root, "TinyDroid-")) && output.trim().endsWith(".png"));
    assert.deepEqual(readFileSync(output.trim()), bytes);
  } finally { server.close(); rmSync(root, {recursive: true, force: true}); }
});

test("panel launch targets one desktop and requires its own acknowledgement", async () => {
  const launches = new PanelLaunches();
  const frames: Array<{ id: string; session: string; kind: string }> = [];
  const desktop = (frame: typeof frames[number]) => { frames.push(frame); };
  const off = launches.connect("u", desktop);
  assert.throws(() => launches.open("other", "a", "tiny"));
  const opened = launches.open("u", "a", "browser");
  assert.equal(frames[0].session, "a");
  assert.equal(frames[0].kind, "browser");
  launches.acknowledge("u", () => {}, frames[0].id);
  assert.throws(() => launches.open("u", "b", "tiny"));
  launches.acknowledge("u", desktop, frames[0].id);
  await opened;
  const denied = launches.open("u", "b", "tiny");
  launches.acknowledge("u", desktop, frames[1].id, "The user has control.");
  await assert.rejects(denied, /user has control/);
  const pending = launches.open("u", "b", "tiny");
  off();
  await assert.rejects(pending, /disconnected/);
});

test("CLI requests visible panels, keeping Android package open distinct", async () => {
  const requests: unknown[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    requests.push([req.url, JSON.parse(raw).args]);
    res.end(JSON.stringify({ result: "Ready" }));
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const cli = fileURLToPath(new URL("../image/floq.mts", import.meta.url));
    for (const args of [["browser", "chat", "open", "https://example.org/"], ["tinydroid", "start"]]) {
      const child = spawn(process.execPath, ["--import", "tsx", cli, ...args], {
        env: { ...process.env, FLOQ_API_URL: "http://127.0.0.1:" + address.port, FLOQ_AGENT_TOKEN: "test" },
      });
      assert.equal(await new Promise(resolve => child.on("close", resolve)), 0);
    }
    assert.deepEqual(requests, [["/internal/browser/chat", ["open", "https://example.org/"]], ["/internal/tinydroid", ["start"]]]);
  } finally { server.close(); }
});
