import test from "node:test";
import assert from "node:assert/strict";
import { createEmbedder, loadInWorker, localSettings } from "../dist/embeddings.js";

// A worker that speaks the protocol of src/embeddingsWorker.ts without a model.
const worker = (body: string) => new URL("data:text/javascript," + encodeURIComponent(`import { parentPort as p, workerData as d } from "node:worker_threads"; ${body}`));
const GOOD = `p.on("message", (m) => m.input[0] === "die" ? process.exit(1) : p.postMessage(m.input[0] === "bad" ? { id: m.id, error: "no vector" } : { id: m.id, vectors: m.input.map((t) => [t.length, d.threads]) })); p.postMessage({ ready: true });`;
const settings = localSettings({ FLOQ_EMBEDDINGS_THREADS: "3" });
const options = { pooling: "cls", normalize: true };
// The worker does not keep the process alive; the last test lets go.
const alive = setInterval(() => {}, 1000);

test("the engine keeps answering while the model loads", async () => {
  let ticks = 0;
  const timer = setInterval(() => ticks++, 20);
  const extractor = await loadInWorker(settings, undefined, worker(`const end = Date.now() + 600; while (Date.now() < end); ${GOOD}`));
  clearInterval(timer);
  assert.ok(ticks > 10, `only ${ticks} ticks in 600 ms`);
  const [a, b] = await Promise.all([extractor(["abc"], options), extractor(["abcde", "x"], options)]);
  assert.deepEqual([a.tolist(), b.tolist()], [[[3, 3]], [[5, 3], [1, 3]]]);
  await assert.rejects(extractor(["bad"], options), /no vector/);
  await extractor.dispose!();
  await assert.rejects(extractor(["abc"], options), /unloaded/);
});

test("a model that cannot load is an error, not a crash", async () => {
  await assert.rejects(loadInWorker(settings, undefined, worker(`p.postMessage({ failed: "no such model" });`)), /no such model/);
  await assert.rejects(loadInWorker(settings, undefined, worker(`throw new Error("broken");`)), /broken/);
});

test("a worker that dies is started again at the next use", async () => {
  let loads = 0;
  const embedder = createEmbedder({ FLOQ_EMBEDDINGS_DIMS: "2" }, { localLoader: (s) => { loads++; return loadInWorker(s, undefined, worker(GOOD)); } });
  assert.equal((await embedder.embed(["abc"], "passage", { wait: true }))!.length, 1);
  assert.equal(await embedder.embed(["die"], "passage", { wait: true }), null);
  assert.equal((await embedder.embed(["abc"], "passage", { wait: true }))!.length, 1);
  assert.equal(loads, 2);
  clearInterval(alive);
});
