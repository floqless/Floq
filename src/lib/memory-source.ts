import { RuntimeError, type RuntimeClient } from "./runtime/client";
import type { Memory, MemoryGraph } from "./runtime/types";

/** Reads several projects as one. What belongs to all projects comes back from each of them and is kept once. */
async function each<T>(ids: readonly string[], read: (id: string) => Promise<T>): Promise<{ got: T[]; failed: number }> {
  const answers = await Promise.allSettled(ids.map(read));
  const got = answers.flatMap((a) => (a.status === "fulfilled" ? [a.value] : []));
  const errors = answers.flatMap((a) => (a.status === "rejected" ? [a.reason as unknown] : []));
  // Memory that is off is off everywhere.
  const off = errors.find((e) => e instanceof RuntimeError && e.status === 503);
  if (off) throw off;
  if (errors.length && !got.length) throw errors[0];
  return { got, failed: errors.length };
}

export async function listMemories(client: RuntimeClient, projectIds: readonly string[], opts: { q?: string; includeInvalid?: boolean }): Promise<{ memories: Memory[]; mode: string; failed: number }> {
  const { got, failed } = await each(projectIds, (id) => client.projectMemories(id, opts));
  const all = new Map<string, Memory>();
  for (const { memories } of got) for (const m of memories) if (!all.has(m.id)) all.set(m.id, m);
  const memories = [...all.values()];
  if (opts.q && got.length > 1) memories.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  return { memories, mode: got[0]?.mode ?? "fulltext", failed };
}

/** Null when the projects measure likeness in different ways: their numbers cannot be put side by side. */
export async function graphMemories(client: RuntimeClient, projectIds: readonly string[], opts: { includeInvalid?: boolean; k?: number; min?: number }): Promise<MemoryGraph | null> {
  const { got } = await each(projectIds, (id) => client.projectMemoryGraph(id, opts));
  if (got.length === 1) return got[0]!;
  const used = got.filter((g) => g.nodes.length > 1);
  if (new Set(used.map((g) => g.mode)).size > 1) return null;
  const nodes = new Map(got.flatMap((g) => g.nodes.map((n) => [n.id, n] as const)));
  const edges = new Map<string, MemoryGraph["edges"][number]>();
  for (const e of got.flatMap((g) => g.edges)) {
    const key = e.kind === "supersedes" ? `s|${e.source}|${e.target}` : `q|${[e.source, e.target].sort().join("|")}`;
    if ((edges.get(key)?.weight ?? -1) < e.weight) edges.set(key, e);
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()], mode: used[0]?.mode ?? "keyword" };
}
