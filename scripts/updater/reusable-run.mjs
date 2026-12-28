// Finds the finished run on main that already built and checked this exact commit, so a release tag publishes those files
// instead of building them again.
//   GITHUB_REPOSITORY=owner/name GITHUB_SHA=<commit> [GH_TOKEN=…] node scripts/updater/reusable-run.mjs
// Prints "run=<id>" and "app=<artifact>", for $GITHUB_OUTPUT. Prints an empty "run=" when there is none: build everything.
import { pathToFileURL } from "node:url";

export const WORKFLOW = "build-windows.yml";
/** Jobs that a push to main skips when the engine did not change. Without them its app has no engines to download. */
export const JOBS = ["Runtime image (WSL)", "Native engine (Windows)", "Publish engine image (Docker)", "Build (windows-latest)"];
export const ENGINES = ["runtime-image", "native-engine"];

/** Only our own pushes to main: a pull request from a fork must never end up in a release. */
export function candidates(runs, sha) {
  return runs.filter((run) => run.head_sha === sha && run.event === "push" && run.head_branch === "main" && run.conclusion === "success");
}

/** The app's artifact, when everything that a release needs is there. */
export function reusableApp(jobs, artifacts, sha) {
  if (!JOBS.every((name) => jobs.some((job) => job.name === name && job.conclusion === "success"))) return null;
  const kept = artifacts.filter((artifact) => !artifact.expired).map((artifact) => artifact.name);
  if (!ENGINES.every((name) => kept.includes(name))) return null;
  return kept.find((name) => /^floq-windows-[0-9A-Za-z.-]+$/.test(name) && name.endsWith(`-${sha.slice(0, 7)}`)) ?? null;
}

async function main() {
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GH_TOKEN: token } = process.env;
  const get = async (path) => {
    const response = await fetch(`https://api.github.com/repos/${repo}/actions/${path}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "floq-release", ...(token && { Authorization: `Bearer ${token}` }) },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response.json();
  };
  try {
    const { workflow_runs: runs } = await get(`workflows/${WORKFLOW}/runs?head_sha=${sha}&per_page=100`);
    for (const run of candidates(runs, sha)) {
      const [{ jobs }, { artifacts }] = await Promise.all([get(`runs/${run.id}/jobs?per_page=100`), get(`runs/${run.id}/artifacts?per_page=100`)]);
      const app = reusableApp(jobs, artifacts, sha);
      if (app) {
        console.error(`Reusing what run ${run.id} built: ${app}`);
        console.log(`run=${run.id}\napp=${app}`);
        return;
      }
    }
    console.error("No finished build of this commit on main has everything: building it now");
  } catch (error) {
    console.error(`Could not look for an earlier build (${error.message}): building it now`);
  }
  console.log("run=");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
