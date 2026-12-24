// Runs a probe inside a real agent sandbox (the runtime's own shard driver) in the booted root filesystem, and prints
// what that sandbox can do as JSON. Needs root, /dev/fuse and the capabilities of floq-runtime.service.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { LinuxShardDriver } from "/app/dist/shard.js";

const python = `
import json, os, socket
def open_socket(family, kind):
    try:
        socket.socket(family, kind).close()
        return 0
    except OSError as error:
        return error.errno
status = dict(line.split(":\\t", 1) for line in open("/proc/self/status").read().splitlines())
print(json.dumps({
    "unix": open_socket(socket.AF_UNIX, socket.SOCK_STREAM),
    "alg": open_socket(38, socket.SOCK_SEQPACKET),
    "vsock": open_socket(40, socket.SOCK_STREAM),
    "uid": os.getuid(), "capEff": int(status["CapEff"], 16), "noNewPrivs": int(status["NoNewPrivs"]), "seccomp": int(status["Seccomp"]),
    "visible": [p for p in ("/run/floq/env", "/run/floq/local-secret", "/run/postgresql", "/var/lib/floq/postgres", "/etc/floq", "/mnt/wsl") if os.path.exists(p)],
}))
`;

const base = mkdtempSync("/var/tmp/floq-probe-");
const driver = new LinuxShardDriver({ shardRoot: base + "/shards", mountRoot: base + "/mnt" }, null);
const handle = await driver.wake({ userId: "probe", uid: 29999 }, randomBytes(32));
let code = 1;
try {
  const child = driver.spawnPipe(handle, { file: "python3", args: ["-I", "-c", python], env: { PATH: "/usr/bin:/bin" }, cwd: "probe" });
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  code = await new Promise((resolve) => child.on("close", resolve));
} finally {
  await driver.sleep(handle);
  rmSync(base, { recursive: true, force: true });
}
process.exit(code);
