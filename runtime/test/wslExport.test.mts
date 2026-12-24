// The distribution archive (runtime/wsl/export-rootfs.sh), checked with a synthetic export and a stand-in for docker.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const exporter = fileURLToPath(new URL("../wsl/export-rootfs.sh", import.meta.url));
const skip = process.platform !== "linux" || spawnSync("python3", ["-V"]).status !== 0;

// Injected files in both spellings, look-alikes that must stay, and every kind of metadata an image carries.
const build = `
import io, sys, tarfile
fmt = {"pax": tarfile.PAX_FORMAT, "gnu": tarfile.GNU_FORMAT}[sys.argv[2]]
with tarfile.open(sys.argv[1], "w", format=fmt) as tar:
    def add(name, data=b"", kind=tarfile.REGTYPE, link="", mode=0o644, owner=0, xattrs=None):
        member = tarfile.TarInfo(name)
        member.type, member.linkname, member.mode, member.uid, member.gid, member.size = kind, link, mode, owner, owner, len(data)
        if xattrs and fmt == tarfile.PAX_FORMAT:
            member.pax_headers = {"SCHILY.xattr." + key: value for key, value in xattrs.items()}
        tar.addfile(member, io.BytesIO(data))
    add(".dockerenv")
    add("etc", kind=tarfile.DIRTYPE, mode=0o755)
    add("./etc/resolv.conf", b"nameserver x\\n")
    add("etc/hostname", b"abc\\n")
    add("etc/hosts", b"127.0.0.1\\n" * 100)
    add("etc/hosts.allow", b"keep")
    add("srv/etc/hosts", b"keep")
    add("deep/" + "n" * 90 + "/" + "f" * 150, b"long name" * 400)
    add("usr/bin/tool", b"x" * 70000, mode=0o4755, owner=1000, xattrs={"security.capability": "\\x01\\x00\\x00\\x02", "user.note": "kept"})
    add("usr/bin/tool-hard", kind=tarfile.LNKTYPE, link="usr/bin/tool")
    add("usr/bin/tool-soft", kind=tarfile.SYMTYPE, link="tool")
`;

// Every header field and the content of each member, as JSON.
const describe = `
import hashlib, json, sys, tarfile
with tarfile.open(sys.argv[1]) as tar:
    print(json.dumps([[m.name, m.type.decode(), m.mode, m.uid, m.gid, m.size, m.linkname, m.pax_headers,
                       hashlib.sha256(tar.extractfile(m).read()).hexdigest() if m.isreg() else ""] for m in tar]))
`;

const python = (script: string, ...args: string[]) => {
  const result = spawnSync("python3", ["-I", "-c", script, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};

function fixture(format: string) {
  const dir = mkdtempSync(join(tmpdir(), "floq-export-"));
  const source = join(dir, "source.tar");
  python(build, source, format);
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "docker"), '#!/bin/sh\ncase $1 in create) echo cid ;; export) cp "' + source + '" "$3" ;; esac\n', { mode: 0o755 });
  const out = join(dir, "rootfs.tar.gz");
  const run = () => spawnSync("sh", [exporter, "image", out], { encoding: "utf8", env: { ...process.env, PATH: join(dir, "bin") + ":" + process.env.PATH, FLOQ_GZIP_LEVEL: "1" } });
  return { dir, source, out, run };
}

for (const format of ["pax", "gnu"]) {
  test(`export (${format}): drops exactly the injected files and keeps every other member unchanged`, { skip }, (t) => {
    const { dir, source, out, run } = fixture(format);
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^rootfs entries: 7 \(4 injected files removed\)$/m);
    const injected = [".dockerenv", "./etc/resolv.conf", "etc/hostname", "etc/hosts"];
    const expected = JSON.parse(python(describe, source)).filter((m: [string]) => !injected.includes(m[0]));
    assert.deepEqual(JSON.parse(python(describe, out)), expected);
  });
}

test("export: a damaged docker export fails and leaves no archive", { skip }, (t) => {
  const { dir, source, out, run } = fixture("pax");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Overwrite a header in the middle: readers that stop there quietly would lose every file after it.
  python("import sys, tarfile\nat = [m.offset for m in tarfile.open(sys.argv[1])][6]\nf = open(sys.argv[1], 'r+b'); f.seek(at); f.write(b'!' * 1024)", source);
  const result = run();
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(out), false);
  // GNU tar notices first above; the filter must refuse on its own too.
  const filter = spawnSync("python3", ["-I", fileURLToPath(new URL("../wsl/filter-rootfs.py", import.meta.url)), source, join(dir, "filtered.tar")], { encoding: "utf8" });
  assert.notEqual(filter.status, 0);
  assert.match(filter.stderr, /filter-rootfs: /);
});
