// Runs a probe inside a real agent sandbox (the runtime's own shard driver) in the booted root filesystem, and prints
// what that sandbox can do as JSON. Needs root, /dev/fuse, the capabilities of floq-runtime.service, a running runtime
// (its secrets file, PostgreSQL) and FLOQ_PROBE_CANARY in this process's environment.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readlinkSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { NetnsManager } from "/app/dist/netns.js";
import { LinuxShardDriver } from "/app/dist/shard.js";

const python = `
import json, os, socket, sys, urllib.request
def open_socket(family, kind):
    try:
        socket.socket(family, kind).close()
        return 0
    except OSError as error:
        return error.errno
def read(path):
    try:
        with open(path, "rb") as handle:
            return handle.read()
    except OSError:
        return b""
mount_root, home = sys.argv[1], sys.argv[2]
visible = [p for p in sys.argv[7:] if os.path.lexists(p)]
# Under /mnt there is only the way to this user's own home.
if os.listdir("/mnt") != [os.path.basename(mount_root)]:
    visible.append("/mnt holds %s" % sorted(os.listdir("/mnt")))
if os.listdir(mount_root) != [os.path.basename(home)]:
    visible.append("%s holds %s" % (mount_root, sorted(os.listdir(mount_root))))
# No environment, of this process or any it can see, carries the caller's; the runtime process is not listed.
for pid in filter(str.isdigit, os.listdir("/proc")):
    if any(entry.startswith(b"FLOQ_PROBE_CANARY=") for entry in read("/proc/%s/environ" % pid).split(bytes(1))):
        visible.append("environment of the caller in pid " + pid)
    if b"dist/index.js" in read("/proc/%s/cmdline" % pid).split(bytes(1)):
        visible.append("runtime process " + pid)
if "FLOQ_PROBE_CANARY" in os.environ:
    visible.append("caller environment inherited")
# The network rules of an agent: its own namespace, the runtime's port on the gateway and nothing else of this machine.
def reaches(host, port):
    try:
        socket.create_connection((host, port), 3).close()
        return True
    except OSError:
        return False
def online(check):
    try:
        check()
        return "ok"
    except Exception as error:
        return "%s: %s" % (type(error).__name__, error)
gateway, address, port = sys.argv[3], sys.argv[4], int(sys.argv[5])
net = {
    "namespace": os.readlink("/proc/self/ns/net") != sys.argv[6],
    "runtime": reaches(gateway, 8787),
    "dns": online(lambda: socket.getaddrinfo("github.com", 443, socket.AF_INET)),
    "https": online(lambda: urllib.request.urlopen("https://github.com", timeout=15).close()),
    "leaks": [name for name, host, at in (("own loopback", "127.0.0.1", 8787), ("another loopback port", gateway, port),
                                           ("the machine's address", address, port)) if reaches(host, at)],
}
status = dict(line.split(":\\t", 1) for line in open("/proc/self/status").read().splitlines())
print(json.dumps({
    "unix": open_socket(socket.AF_UNIX, socket.SOCK_STREAM),
    "alg": open_socket(38, socket.SOCK_SEQPACKET),
    "vsock": open_socket(40, socket.SOCK_STREAM),
    "uid": os.getuid(), "capEff": int(status["CapEff"], 16), "noNewPrivs": int(status["NoNewPrivs"]), "seccomp": int(status["Seccomp"]),
    "visible": visible, "net": net,
}))
`;

// Things that must exist out here, or their absence in the sandbox would prove nothing.
const present = ["/run/floq/env", "/run/postgresql/.s.PGSQL.5432", "/var/lib/floq/postgres/PG_VERSION", "/etc/floq/runtime.env", "/mnt/floq"];
const hidden = [...present, "/run/floq", "/run/floq/local-secret", "/run/postgresql", "/var/lib/floq", "/etc/floq", "/mnt/wsl"];

if (!process.env.FLOQ_PROBE_CANARY) throw new Error("FLOQ_PROBE_CANARY is not set");
const base = mkdtempSync("/var/tmp/floq-probe-");
// Homes must sit in a mount root directly under /mnt (sandboxPaths.ts); this one belongs to the probe alone.
const mountRoot = mkdtempSync("/mnt/floq-probe-");
chmodSync(mountRoot, 0o711);
// Its own directory: the manager removes every namespace it finds at startup, and the live runtime has one too.
const netns = new NetnsManager({ mode: "required", runtimePort: 8787, metaDir: base, dir: "/run/floq-probe-netns", publicIpUrl: null });
const driver = new LinuxShardDriver({ shardRoot: base + "/shards", mountRoot }, netns);
// A listener the sandbox must not reach, on loopback and on the machine's own address.
const address = Object.values(networkInterfaces()).flat().find((i) => i.family === "IPv4" && !i.internal && !i.address.startsWith("10.255."))?.address;
const listener = createServer((socket) => socket.destroy());
const handles = [];
let code = 1;
try {
  if (!address) throw new Error("no address besides loopback to test against");
  await new Promise((resolve) => listener.listen(0, "0.0.0.0", resolve));
  const { port } = listener.address();
  for (const host of ["127.0.0.1", address]) {
    await new Promise((resolve, reject) => connect(port, host).on("connect", function () { this.destroy(); resolve(); }).on("error", reject));
  }
  await driver.init();
  for (const uid of [29999, 29998]) handles.push(await driver.wake({ userId: "probe-" + uid, uid }, randomBytes(32)));
  const [own, other] = handles;
  const otherFile = join(other.mountPath, "private");
  writeFileSync(otherFile, "another user's file", { mode: 0o644 });
  present.push(otherFile);
  const missing = present.filter((path) => !existsSync(path));
  if (missing.length) throw new Error("control failed, not present outside the sandbox: " + missing.join(" "));
  // PATH as agents get it: floq-bwrap, which starts the sandbox, is looked up here and lives in /usr/local/bin.
  const child = driver.spawnPipe(own, {
    file: "python3",
    args: ["-I", "-c", python, mountRoot, own.mountPath, "10.255.255.1", address, String(port), readlinkSync("/proc/self/ns/net"), ...hidden, other.mountPath, otherFile, base],
    env: { PATH: "/usr/local/bin:/usr/bin:/bin" },
    cwd: "probe",
  });
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve(status ?? 1));
  });
} finally {
  listener.close();
  for (const handle of handles) await driver.sleep(handle);
  // rmdir, never a recursive delete: a home that is still mounted must not be emptied. A leftover is reported and does
  // not replace the error that brought us here.
  for (const dir of [...handles.map((handle) => handle.mountPath), mountRoot]) {
    try { rmdirSync(dir); } catch (error) { console.error("probe cleanup:", error.message); }
  }
  rmSync(base, { recursive: true, force: true });
}
process.exit(code);
