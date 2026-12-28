// Decides what a run of build-windows.yml builds, from the tag:
//   v1.2.3-native, v1.2.3-wsl, v1.2.3-docker, v1.2.3-native-wsl, …   only these engines
//   v1.2.3                                                           every engine
//   a push to main or a manual run                                   Native and WSL, as v1.2.3-native-wsl would
// The app is built every time. For an engine that is not built it names the last published one, so nobody loses theirs.
// When a finished run on main built this exact commit, a tag publishes its engines, and -native-wsl its app too. For other tags
// the app is built again, because it has the release and hash of its engines compiled in.
//   GITHUB_REPOSITORY=owner/name GITHUB_SHA=<commit> GITHUB_REF=<ref> [GH_TOKEN=…] [REUSE=false] node scripts/updater/plan.mjs
//   TAG=v1.2.3-native NATIVE_RUN=… WSL_RUN=… node scripts/updater/plan.mjs engines <engine-hashes.txt>   the hashes of those engines
// Prints name=value lines for $GITHUB_OUTPUT.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { compareVersions } from "./latest-json.mjs";

export const WORKFLOW = "build-windows.yml";
export const KINDS = ["native", "wsl", "docker"];
/** What main builds, and the name under which its app looks for the engines. */
export const MAIN = "-native-wsl";
const TAG = /^v(\d+\.\d+\.\d+)((?:-(?:native|wsl|docker))*)$/;
export const JOBS = ["Runtime image (WSL)", "Native engine (Windows)", "Build (windows-latest)"];
export const ENGINES = ["runtime-image", "native-engine"];

export function parseTag(tag) {
  const match = TAG.exec(tag);
  if (!match) throw new Error(`Not a release tag: ${tag}. Use v1.2.3, or v1.2.3 followed by -native, -wsl or -docker`);
  const named = match[2].split("-").filter(Boolean);
  return { version: match[1], builds: named.length ? KINDS.filter((kind) => named.includes(kind)) : [...KINDS] };
}

/** Only our own pushes to main: a pull request from a fork must never end up in a release. */
export function candidates(runs, sha) {
  return runs.filter((run) => run.head_sha === sha && run.event === "push" && run.head_branch === "main" && run.conclusion === "success");
}

/** The app's artifact, when everything that a release needs is there. Main skips the engines when they did not change. */
export function reusableApp(jobs, artifacts, sha) {
  if (!JOBS.every((name) => jobs.some((job) => job.name === name && job.conclusion === "success"))) return null;
  const kept = artifacts.filter((artifact) => !artifact.expired).map((artifact) => artifact.name);
  if (!ENGINES.every((name) => kept.includes(name))) return null;
  return kept.find((name) => /^floq-windows-[0-9A-Za-z.-]+$/.test(name) && name.endsWith(`-${sha.slice(0, 7)}`)) ?? null;
}

/** Published releases, newest version first. `except` is the one being made. */
export function newestFirst(releases, except) {
  return releases
    .filter((release) => !release.draft && release.tag_name !== except && TAG.test(release.tag_name))
    .sort((a, b) => compareVersions(parseTag(b.tag_name).version, parseTag(a.tag_name).version));
}

/** The newest release that has all these files. */
export function releaseWith(releases, files) {
  return releases.find((release) => files.every((file) => release.assets.some((asset) => asset.name === file)))?.tag_name ?? null;
}

export function hashOf(sums, file) {
  const hash = sums.split("\n").map((line) => /^([0-9a-f]{64})  (\S+)$/.exec(line.trim())).find((match) => match?.[2] === file)?.[1];
  if (!hash) throw new Error(`SHA256SUMS has no hash of ${file}`);
  return hash;
}

/** What to take from main's run: its app only for the tag it was built for, its engines for every tag that names them. */
export function takeFromMain(tag, runId, app, reuseApp) {
  const { version, builds } = parseTag(tag);
  const whole = reuseApp && tag === `v${version}${MAIN}`;
  const engines = { "native-run": builds.includes("native") ? runId : "", "wsl-run": builds.includes("wsl") ? runId : "" };
  return { ...engines, run: whole ? runId : "", app: whole ? app : "", "hashes-from": !whole && (engines["native-run"] || engines["wsl-run"]) ? app : "" };
}

/** The outputs that point the app at main's engines, published under this tag. */
export function engineOutputs(sums, { tag, native, wsl }) {
  const out = {};
  if (native) Object.assign(out, { "native-release": tag, "native-sha256": hashOf(sums, "floq-native-windows.tar.gz") });
  if (wsl) {
    const base = hashOf(sums, "floq-base.tar.gz");
    Object.assign(out, { "wsl-release": tag, "wsl-base-id": base.slice(0, 12), "wsl-base-sha256": base, "wsl-data-sha256": hashOf(sums, "floq-data.tar.gz") });
  }
  return out;
}

const print = (out) => console.log(Object.entries(out).map(([name, value]) => `${name}=${value}`).join("\n"));

async function main() {
  if (process.argv[2] === "engines") {
    const { TAG: tag, NATIVE_RUN: native, WSL_RUN: wsl } = process.env;
    return print(engineOutputs(readFileSync(process.argv[3], "utf8"), { tag, native, wsl }));
  }
  const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, GITHUB_REF: ref = "", GH_TOKEN: token, REUSE: reuse } = process.env;
  const request = async (url, headers = {}) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        const response = await fetch(url, { headers: { "User-Agent": "floq-release", ...headers }, signal: AbortSignal.timeout(30_000) });
        if (response.status === 404 || response.ok) return response;
        throw new Error(`HTTP ${response.status}`);
      } catch (error) {
        if (attempt === 4) throw new Error(`${url}: ${error.message}`, { cause: error });
        await new Promise((resolve) => setTimeout(resolve, 3_000 * attempt));
      }
    }
  };
  const must = async (url, headers) => {
    const response = await request(url, headers);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response;
  };
  const api = async (path) => (await must(`https://api.github.com/repos/${repo}/${path}`, { Accept: "application/vnd.github+json", ...(token && { Authorization: `Bearer ${token}` }) })).json();

  const tagged = ref.startsWith("refs/tags/");
  const own = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version;
  const tag = tagged ? ref.slice("refs/tags/".length) : `v${own}${MAIN}`;
  const { version, builds } = parseTag(tag);
  if (version !== own) throw new Error(`Tag ${tag} does not match tauri.conf.json version ${own}`);
  const out = { tag, version, run: "", app: "", "native-run": "", "wsl-run": "", "hashes-from": "" };
  for (const kind of KINDS) out[kind] = builds.includes(kind);

  // Always all of them: on main an engine that did not change is not built either.
  const releases = newestFirst(await api("releases?per_page=100"), tag);
  const sums = async (release) => (await must(`https://github.com/${repo}/releases/download/${release}/SHA256SUMS`)).text();
  const native = releaseWith(releases, ["floq-native-windows.tar.gz", "SHA256SUMS"]);
  if (native) Object.assign(out, { "native-release": native, "native-sha256": hashOf(await sums(native), "floq-native-windows.tar.gz") });
  const wsl = releaseWith(releases, ["floq-base.tar.gz", "floq-data.tar.gz", "SHA256SUMS"]);
  if (wsl) {
    const text = await sums(wsl);
    const base = hashOf(text, "floq-base.tar.gz");
    Object.assign(out, { "wsl-release": wsl, "wsl-base-id": base.slice(0, 12), "wsl-base-sha256": base, "wsl-data-sha256": hashOf(text, "floq-data.tar.gz") });
  }
  const image = `${repo.toLowerCase()}-runtime`;
  const { token: pull } = await (await must(`https://ghcr.io/token?scope=repository:${image}:pull`)).json();
  for (const release of releases) {
    const found = await request(`https://ghcr.io/v2/${image}/manifests/${parseTag(release.tag_name).version}`, {
      Authorization: `Bearer ${pull}`, Accept: "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json",
    });
    await found.body?.cancel();
    if (found.ok) { out["docker-version"] = parseTag(release.tag_name).version; break; }
  }
  if (builds.includes("docker")) out["docker-version"] = version;
  if (!out["docker-version"]) throw new Error("No published Docker image to keep: use a tag that builds it");

  if (tagged && (out.native || out.wsl)) {
    const { workflow_runs: runs } = await api(`actions/workflows/${WORKFLOW}/runs?head_sha=${sha}&per_page=100`);
    for (const run of candidates(runs, sha)) {
      const [{ jobs }, { artifacts }] = await Promise.all([api(`actions/runs/${run.id}/jobs?per_page=100`), api(`actions/runs/${run.id}/artifacts?per_page=100`)]);
      const app = reusableApp(jobs, artifacts, sha);
      if (app) { Object.assign(out, takeFromMain(tag, run.id, app, reuse !== "false")); break; }
    }
  }
  print(out);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
