// Starts a built Native engine on this computer, uses it once and stops it.
//   node native/check.mjs <engine folder> <new folder for its data>
// FLOQ_CHECK_REDIS, the address of a Redis or Dragonfly for tests, also checks agent memory.
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [engine, data] = process.argv.slice(2).map((path) => resolve(path));
if (existsSync(data)) throw new Error(`${data} exists already: the check makes its own secrets and needs a new folder`);
const hex = () => randomBytes(32).toString("hex");
const config = { port: 8797, authSecret: hex(), encryptionKey: hex(), localSecret: hex(), gitBash: process.env.FLOQ_BASH ?? "C:\\Program Files\\Git\\bin\\bash.exe" };
if (process.env.FLOQ_CHECK_REDIS) config.redisUrl = process.env.FLOQ_CHECK_REDIS;
const base = `http://127.0.0.1:${config.port}`;
const sign = (...parts) => createHmac("sha256", config.localSecret).update(parts.join("|")).digest("hex");
const must = (ok, what) => { if (!ok) throw new Error(what); console.log(`ok   ${what}`); };

// Stands for the desktop app: the engine must end with it.
const app = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
config.app = app.pid;
const child = spawn(join(engine, "node.exe"), [join(engine, "engine.mjs"), data], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
child.stdin.end(JSON.stringify(config));
let ended = false;
child.once("exit", () => { ended = true; });

const headers = { Origin: "http://tauri.localhost", "Content-Type": "application/json" };
const call = async (method, path, body) => {
  const response = await fetch(base + path, { method, headers: { ...headers, "Idempotency-Key": randomUUID() }, body: body && JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};

try {
  const nonce = hex();
  let proof;
  for (const end = Date.now() + 240_000; !proof && !ended && Date.now() < end; await sleep(500)) {
    proof = await fetch(`${base}/healthz?nonce=${nonce}`).then((r) => r.json()).then((r) => r.proof, () => undefined);
  }
  must(proof === sign("floq-health-v1", nonce), "the engine starts and proves itself");
  const challenge = await call("GET", "/v1/local/challenge");
  headers.Authorization = "Bearer " + (await call("POST", "/v1/local/session", { nonce: challenge.nonce, proof: sign("floq-session-v1", challenge.nonce) })).token;
  headers["X-Floq-Organization"] = (await call("GET", "/v1/organizations")).organizations[0].id;
  const { providers } = await call("GET", "/v1/info");
  for (const id of ["claude", "codex", "opencode", "antigravity", "shell"]) must(providers.find((p) => p.id === id)?.available, `${id} runs`);
  const created = await call("POST", "/v1/projects", { name: "check" });
  const project = created.project ?? created;
  if (config.redisUrl) {
    let status;
    for (let i = 0; i < 40 && !status?.redis; i++) { await sleep(500); status = await call("GET", "/v1/memory/status"); }
    must(status.enabled && status.redis, `the memory database is connected (${status.backend}, embeddings ${status.embeddings})`);
    await call("POST", `/v1/projects/${project.id}/memories`, { text: "The deploy script lives in tools/ship.sh", type: "fact" });
    const { memories } = await call("GET", `/v1/projects/${project.id}/memories?q=deploy`);
    must(memories.some((memory) => memory.text.includes("tools/ship.sh")), "a memory is saved and found again");
    for (const memory of memories) await call("DELETE", `/v1/memories/${memory.id}`);
  } else must(!(await call("GET", "/v1/memory/status")).enabled, "without a database agent memory is off");
  const { session } = await call("POST", "/v1/sessions", { provider: "shell", projectId: project.id });
  let output = "";
  const socket = new WebSocket(`${base.replace("http", "ws")}/v1/sessions/${session.id}/stream?token=${encodeURIComponent(headers.Authorization.slice(7))}`);
  socket.onmessage = (event) => {
    try { const frame = JSON.parse(event.data); output += frame.encoding === "base64" ? Buffer.from(frame.data, "base64") : frame.data ?? ""; } catch { /* not a frame of text */ }
  };
  await sleep(4_000);
  await call("POST", `/v1/sessions/${session.id}/input`, { data: 'floq --help >/dev/null && git --version && echo "WORK""S" || echo "BROK""EN"\r' });
  for (let i = 0; i < 60 && !/WORKS|BROKEN/.test(output); i++) await sleep(500);
  if (!output.includes("WORKS")) console.error(output.slice(-1500));
  must(output.includes("WORKS"), "a terminal has floq and git");
  await call("POST", `/v1/sessions/${session.id}/input`, { data: "node -e 'require(\"http\").createServer((q,r)=>r.end(\"hello\")).listen(5199)'\r" });
  let ports = [];
  for (let i = 0; i < 60 && !ports.length; i++) { await sleep(500); ports = (await call("GET", `/v1/sessions/${session.id}/ports`)).ports.map((p) => p.port); }
  must(ports.includes(5199) && await fetch("http://localhost:5199").then((r) => r.text()) === "hello", "a server an agent starts is found and answers on localhost");
  socket.close();
  await call("DELETE", `/v1/sessions/${session.id}`);
  must(!existsSync(join(data, "local-secret")), "the app's secret does not stay on the disk");
  app.kill();
  for (let i = 0; i < 100 && !ended; i++) await sleep(500);
  must(ended && !existsSync(join(data, "engine.pid")), "it stops when the app is gone");
} catch (error) {
  console.error(`FAIL ${error.message}\n--- engine.log`);
  try { console.error(readFileSync(join(data, "logs/engine.log"), "utf8").slice(-6000)); } catch { /* it never got that far */ }
  app.kill();
  // Also ends its database.
  writeFileSync(join(data, "stop"), "");
  for (let i = 0; i < 80 && !ended; i++) await sleep(500);
  child.kill();
  process.exit(1);
}
