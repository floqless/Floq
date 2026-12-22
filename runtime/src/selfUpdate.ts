/**
 * "Update runtime" inside Docker, with no platform API: the runtime talks to the Docker Engine through the socket that
 * docker-compose.yml mounts at DOCKER_SOCK (under /run, which agent sandboxes replace with a tmpfs, and owned by root, so
 * agents never reach it). The runtime starts a short-lived helper container from its own image; the helper pulls the
 * image published for that release (.github/workflows/release-runtime.yml; nothing is compiled on this server), then
 * recreates the runtime container with its exact config (env, volumes, networks, labels). If the new container fails to
 * start, the old one is put back.
 */
import { request } from "node:http";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { conflict } from "./errors.js";
import type { UpdateLast } from "./updates.js";

export const DOCKER_SOCK = "/run/floq-docker.sock";
const API = "/v1.44";

interface DockerRes { status: number; body: string }

export function dockerRequest(method: string, path: string, body?: unknown, opts: { timeoutMs?: number } = {}): Promise<DockerRes> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const req = request({ socketPath: DOCKER_SOCK, path: API + path, method, headers, timeout: opts.timeoutMs ?? 60_000 }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data }));
    });
    req.on("timeout", () => req.destroy(new Error(`Docker ${method} ${path} timed out`)));
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

export async function dockerOk(method: string, path: string, body?: unknown, opts?: { timeoutMs?: number }): Promise<string> {
  const r = await dockerRequest(method, path, body, opts);
  if (r.status >= 300) throw new Error(`Docker ${method} ${path.split("?")[0]} answered ${r.status}: ${r.body.slice(0, 300)}`);
  return r.body;
}

const enc = encodeURIComponent;

export function dockerSelfUpdateAvailable(): boolean {
  return existsSync(DOCKER_SOCK);
}

/** Collect completed helper outcomes; running helpers are left alone. The optional adapter keeps this testable without Docker. */
export async function collectDockerUpdateResults(adapter: {
  request?: typeof dockerRequest; collect?: boolean;
} = {}): Promise<{ inProgress: boolean; last: UpdateLast | null }> {
  const requestImpl = adapter.request ?? dockerRequest;
  const call = async (method:string,path:string) => requestImpl(method,path);
  const listed = await call("GET", "/containers/json?all=1&filters=" + encodeURIComponent(JSON.stringify({label:["app.floq.updater=1"]})));
  if (listed.status >= 300) throw new Error("Could not list updater containers");
  const containers = JSON.parse(listed.body) as {Id:string;State:string;Names?:string[]}[];
  let inProgress=false, last:UpdateLast|null=null;
  for (const c of containers) {
    if (c.State === "running") { inProgress=true; continue; }
    if (adapter.collect === false) continue;
    const inspected=await call("GET",`/containers/${enc(c.Id)}/json`);
    if(inspected.status>=300) continue;
    const info=JSON.parse(inspected.body) as {State:{ExitCode:number};Config?:{Cmd?:string[]}};
    const logs=await call("GET",`/containers/${enc(c.Id)}/logs?stdout=1&stderr=1&tail=20`);
    const text=logs.body.replace(/[\x00-\x02]\x00\x00\x00[\s\S]{4}/g,"").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,"").trim().split("\n").slice(-20).join("\n").slice(-4000);
    const image=info.Config?.Cmd?.[1]??null;
    last={at:new Date().toISOString(),ok:info.State.ExitCode===0,from:null,to:image?.split(":").at(-1)??null,message:info.State.ExitCode===0?(text||"Runtime update completed"):(text||`Updater exited with code ${info.State.ExitCode}`),automatic:false};
    await call("DELETE",`/containers/${enc(c.Id)}?force=1`);
  }
  return {inProgress,last};
}

interface Inspect {
  Id: string;
  Name: string;
  Image: string;
  Config: Record<string, unknown> & { Image: string; Hostname?: string };
  HostConfig: Record<string, unknown>;
  NetworkSettings: { Networks?: Record<string, { Aliases?: string[] | null; IPAMConfig?: unknown }> };
  Mounts?: { Source: string; Destination: string }[];
}

const RELEASE_TAG = /^v?\d+\.\d+\.\d+$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;

/** The image a release publishes: floqless/Floq v1.2.3 -> ghcr.io/floqless/floq-runtime:1.2.3. */
export function releaseImage(repo: string, tag: string): string {
  if (!REPO.test(repo) || !RELEASE_TAG.test(tag)) throw new Error("invalid release");
  return `ghcr.io/${repo.toLowerCase()}-runtime:${tag.replace(/^v/, "")}`;
}

/** Docker answers a failed pull with 200 and an error line in the progress stream. */
export function assertPulled(progress: string): void {
  for (const line of progress.split("\n")) {
    if (!line.trim()) continue;
    let msg: { error?: string };
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.error) throw new Error("image pull failed: " + msg.error.slice(0, 300));
  }
}

export async function pullImage(repo: string, tag: string, timeoutMs = 15 * 60_000): Promise<void> {
  assertPulled(await dockerOk("POST", `/images/create?fromImage=${enc(repo)}&tag=${enc(tag)}`, undefined, { timeoutMs }));
}

/** Started by the runtime: launch the helper and return; the helper stops this container when the new image is ready. */
export async function startDockerSelfUpdate(repo: string, tag: string): Promise<string> {
  const existing = await dockerRequest("GET", "/containers/json?all=1&filters=" + encodeURIComponent(JSON.stringify({label:["app.floq.updater=1"],status:["running"]})));
  if(existing.status===200 && (JSON.parse(existing.body) as unknown[]).length) throw conflict("A runtime updater is already running.","update_in_progress");
  const image = releaseImage(repo, tag);
  // A release appears a few minutes before its image: say so now instead of failing inside the helper, where nobody sees it.
  const published = await dockerRequest("GET", `/distribution/${image}/json`);
  if (published.status !== 200) throw conflict(`The image of ${tag} (${image}) is not available yet. It is published a few minutes after the release: try again shortly.`, "image_not_ready");
  const self = JSON.parse(await dockerOk("GET", `/containers/${enc(hostname())}/json`)) as Inspect;
  const sock = self.Mounts?.find((m) => m.Destination === DOCKER_SOCK)?.Source;
  if (!sock) throw new Error(`the Docker socket is not mounted at ${DOCKER_SOCK}`);
  const name = `floq-updater-${Date.now()}`;
  const created = JSON.parse(await dockerOk("POST", `/containers/create?name=${name}`, {
    Image: self.Image,
    Entrypoint: [process.execPath, fileURLToPath(import.meta.url)],
    Cmd: [self.Id, image],
    Healthcheck: { Test: ["NONE"] },
    Labels: { "app.floq.updater": "1" },
    HostConfig: { AutoRemove: false, Binds: [`${sock}:${DOCKER_SOCK}`], NetworkMode: "bridge" },
  })) as { Id: string };
  await dockerOk("POST", `/containers/${created.Id}/start`);
  return `Updating to ${tag}: downloading ${image}, then the runtime restarts by itself.`;
}

/** Highest x.y.z tag among recent releases (prereleases included; Floq publishes them as such). */
export async function latestReleaseTag(repo: string): Promise<string | null> {
  const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=20`, { signal: AbortSignal.timeout(8000), headers: { Accept: "application/json", "User-Agent": "floq-runtime" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const tags = ((await res.json()) as { tag_name?: string; draft?: boolean }[])
    .filter((r) => !r.draft && typeof r.tag_name === "string" && /^v?\d+\.\d+\.\d+$/.test(r.tag_name))
    .map((r) => r.tag_name!);
  const key = (t: string) => t.replace(/^v/, "").split(".").map(Number);
  tags.sort((a, b) => { const x = key(a), y = key(b); return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]; });
  return tags[0] ?? null;
}

async function recreate(oldId: string, image: string): Promise<void> {
  const old = JSON.parse(await dockerOk("GET", `/containers/${oldId}/json`)) as Inspect;
  const name = old.Name.replace(/^\//, "");
  const nets = Object.entries(old.NetworkSettings.Networks ?? {});
  const endpoint = (aliases?: string[] | null) => ({ Aliases: (aliases ?? []).filter((a) => !old.Id.startsWith(a)) });
  const config = { ...old.Config, Image: image, HostConfig: old.HostConfig, NetworkingConfig: { EndpointsConfig: nets.length ? { [nets[0][0]]: endpoint(nets[0][1].Aliases) } : {} } };
  delete config.Hostname; // the new container gets its own id as hostname, so its self-inspect finds itself
  const parked = `${name}-floq-old-${Date.now()}`;
  await dockerOk("POST", `/containers/${oldId}/stop?t=30`, undefined, { timeoutMs: 90_000 });
  await dockerOk("POST", `/containers/${oldId}/rename?name=${enc(parked)}`);
  let newId: string | null = null;
  try {
    newId = (JSON.parse(await dockerOk("POST", `/containers/create?name=${enc(name)}`, config)) as { Id: string }).Id;
    for (const [net, ep] of nets.slice(1)) await dockerOk("POST", `/networks/${enc(net)}/connect`, { Container: newId, EndpointConfig: endpoint(ep.Aliases) });
    await dockerOk("POST", `/containers/${newId}/start`);
    await new Promise((r) => setTimeout(r, 15_000));
    const state = (JSON.parse(await dockerOk("GET", `/containers/${newId}/json`)) as { State: { Running: boolean } }).State;
    if (!state.Running) throw new Error("the new runtime container exited right after starting");
  } catch (error) {
    console.error("rolling back:", error instanceof Error ? error.message : error);
    if (newId) await dockerRequest("DELETE", `/containers/${newId}?force=1`).catch(() => {});
    await dockerOk("POST", `/containers/${oldId}/rename?name=${enc(name)}`);
    await dockerOk("POST", `/containers/${oldId}/start`);
    throw error;
  }
  await dockerRequest("DELETE", `/containers/${oldId}?force=1`).catch(() => {});
}

/** Helper entry: node selfUpdate.js <containerId> <image:tag> */
async function helperMain([oldId, image]: string[]): Promise<void> {
  if (!/^[0-9a-f]{12,64}$/.test(oldId) || !/^ghcr\.io\/[\w.-]+\/[\w.-]+:\d+\.\d+\.\d+$/.test(image)) throw new Error("bad arguments");
  const i = image.lastIndexOf(":");
  await pullImage(image.slice(0, i), image.slice(i + 1), 60 * 60_000);
  await recreate(oldId, image);
  console.log(`Floq runtime now runs ${image}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  helperMain(process.argv.slice(2)).then(() => process.exit(0), (e) => { console.error("Floq self-update failed:", e instanceof Error ? e.message : e); process.exit(1); });
}
