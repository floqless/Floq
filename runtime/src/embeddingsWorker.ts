import { parentPort, workerData } from "node:worker_threads";

/**
 * The embedding model on a thread of its own (embeddings.ts starts it). Loading the model and computing vectors keep a thread
 * busy for seconds, on a loaded computer for a minute: on the engine's own thread nothing else would be answered meanwhile.
 */
type Extractor = (input: string[], options: { pooling: string; normalize: boolean }) => Promise<{ tolist(): number[][] }>;
const { model, dtype, threads, cacheDir } = workerData as { model: string; dtype: string; threads: number; cacheDir?: string };
const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

try {
  // Variable specifier: the package is optional at build time and must never be resolved by tsc.
  const name = "@huggingface/transformers";
  const mod = (await import(name)) as { pipeline: (task: string, model: string, options: Record<string, unknown>) => Promise<Extractor>; env: { cacheDir?: string } };
  if (cacheDir) mod.env.cacheDir = cacheDir;
  const extractor = await mod.pipeline("feature-extraction", model, { dtype, session_options: { intraOpNumThreads: threads } });
  parentPort!.on("message", (job: { id: number; input: string[]; options: { pooling: string; normalize: boolean } }) => {
    void extractor(job.input, job.options).then(
      (out) => parentPort!.postMessage({ id: job.id, vectors: out.tolist() }),
      (error) => parentPort!.postMessage({ id: job.id, error: text(error) }),
    );
  });
  parentPort!.postMessage({ ready: true });
} catch (error) {
  parentPort!.postMessage({ failed: text(error) });
}
