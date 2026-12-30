import { test } from "node:test";
import assert from "node:assert/strict";
import { ChatBrowserRelay } from "../src/chatBrowser.js";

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
