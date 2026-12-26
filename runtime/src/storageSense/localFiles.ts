import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunGit } from "../worktreeDelete.js";

/** Files people keep out of git on purpose and cannot get back from it: environment files, keys, local databases, local overrides. */
const PRECIOUS = /(^|\/)(\.env(\.[^/]+)?|\.envrc|\.dev\.vars|[^/]+\.(pem|key|p12|pfx|jks|keystore|sqlite3?|db)|[^/]+\.local\.(json|ya?ml|toml|properties)|local\.properties)$/i;
const MAX_COMPARE_BYTES = 1 << 20;

export function isPreciousName(path: string): boolean { return !path.endsWith("/") && PRECIOUS.test(path); }

/**
 * How many ignored files of a worktree would be lost with it: named like settings, keys or data, and not identical to the same file in the
 * main checkout (a copied .env is no loss). Ignored folders such as node_modules are not entered. null when git could not list them.
 */
export async function countLocalFiles(run: RunGit, home: string, cwd: string, mainCwd: string | null): Promise<number | null> {
  const listed = await run(cwd, ["-c", "core.quotePath=false", "ls-files", "--others", "--ignored", "--exclude-standard", "--directory"]);
  if (listed.exitCode !== 0) return null;
  let count = 0;
  for (const line of listed.stdout.split(/\r?\n/)) {
    const path = line.trim().replace(/^"(.*)"$/, "$1");
    if (!path || !isPreciousName(path)) continue;
    if (mainCwd === null || !(await sameFile(join(home, cwd, path), join(home, mainCwd, path)))) count++;
  }
  return count;
}

async function sameFile(a: string, b: string): Promise<boolean> {
  try {
    const [x, y] = await Promise.all([lstat(a), lstat(b)]);
    if (!x.isFile() || !y.isFile() || x.size !== y.size || x.size > MAX_COMPARE_BYTES) return false;
    const [p, q] = await Promise.all([readFile(a), readFile(b)]);
    return p.equals(q);
  } catch { return false; }
}

/** Whether git ignores a generated folder and holds nothing of it: only then can it be made again. A committed dist/ or a source folder named target/ is not. */
export async function isIgnoredByGit(run: RunGit, checkout: string, inside: string): Promise<boolean> {
  if ((await run(checkout, ["check-ignore", "-q", "--", inside])).exitCode !== 0) return false;
  const tracked = await run(checkout, ["ls-files", "--", inside]);
  return tracked.exitCode === 0 && tracked.stdout.trim() === "";
}
