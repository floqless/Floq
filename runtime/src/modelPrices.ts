export interface ModelPrice { input: number; output: number; cacheWrite: number; cacheRead: number }
const claude: Record<string, ModelPrice> = {
  opus: { input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 },
  sonnet: { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  haiku: { input: 0.8, output: 4, cacheWrite: 1, cacheRead: 0.08 },
};
const gpt5: ModelPrice = { input: 1.25, output: 10, cacheWrite: 1.25, cacheRead: 0.125 };
const gpt6: ModelPrice = { input: 2, output: 12, cacheWrite: 2, cacheRead: 0.2 };
export function modelPrice(model: string): ModelPrice | null {
  const id = model.toLowerCase();
  if (/^claude-.*opus/.test(id)) return claude.opus!;
  if (/^claude-.*sonnet/.test(id)) return claude.sonnet!;
  if (/^claude-.*haiku/.test(id)) return claude.haiku!;
  if (/^gpt-6.*codex/.test(id)) return gpt6;
  if (/^gpt-5.*codex/.test(id)) return gpt5;
  return null;
}
export function estimateModelCost(model: string, input: number, output: number, cacheWrite: number, cacheRead: number): number {
  const price = modelPrice(model);
  return price ? (input * price.input + output * price.output + cacheWrite * price.cacheWrite + cacheRead * price.cacheRead) / 1_000_000 : 0;
}
