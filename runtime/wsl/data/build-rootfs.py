#!/usr/bin/env python3
"""build-rootfs.py OUT.tar.gz [ALPINE.tar.gz]: the floq-data distribution as an archive for `wsl --import`.

Alpine's minimal root filesystem, pinned by SHA-256, plus the two files beside this script. The same inputs always give
the same bytes, so the archive's hash only changes when its content does.
"""
import gzip
import hashlib
import io
import pathlib
import sys
import tarfile
import urllib.request

URL = "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/x86_64/alpine-minirootfs-3.25.1-x86_64.tar.gz"
SHA256 = "b1382140c8e6c1b83d2aa7a1e2f1ea96d049110e9e75f79ea64af63ec0fa5a53"
HERE = pathlib.Path(__file__).resolve().parent
ADDED = {"etc/wsl.conf": ("wsl.conf", 0o644), "usr/local/bin/floq-data-publish": ("floq-data-publish", 0o755)}
# WSL writes its own.
DROPPED = {"etc/resolv.conf", "etc/hostname", "etc/hosts"}


def main(out, base=None):
    if base:
        data = pathlib.Path(base).read_bytes()
    else:
        with urllib.request.urlopen(URL, timeout=60) as response:
            data = response.read()
    if hashlib.sha256(data).hexdigest() != SHA256:
        sys.exit("build-rootfs: the Alpine archive does not match its SHA-256")
    plain = io.BytesIO()
    with tarfile.open(fileobj=io.BytesIO(data)) as source, tarfile.open(fileobj=plain, mode="w", format=tarfile.PAX_FORMAT) as target:
        for member in source:
            if member.name.removeprefix("./") not in DROPPED | ADDED.keys():
                target.addfile(member, source.extractfile(member) if member.isreg() else None)
        for name, (file, mode) in ADDED.items():
            # A checkout on Windows may have CRLF line endings.
            content = (HERE / file).read_bytes().replace(b"\r\n", b"\n")
            member = tarfile.TarInfo(name)
            member.size, member.mode = len(content), mode
            target.addfile(member, io.BytesIO(content))
    with open(out, "wb") as file, gzip.GzipFile(filename="", fileobj=file, mode="wb", mtime=0) as archive:
        archive.write(plain.getvalue())
    print("data rootfs bytes: %d" % pathlib.Path(out).stat().st_size)


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        sys.exit("usage: build-rootfs.py OUT.tar.gz [ALPINE.tar.gz]")
    main(*sys.argv[1:])
