#!/usr/bin/env python3
"""filter-rootfs.py IN.tar OUT.tar: copy a `docker export` archive without the files Docker injects.

Members are copied as raw blocks in one pass, so owners, modes, links, long names, xattrs and file capabilities are
byte for byte what Docker wrote. GNU tar's `--delete` damaged the real archive, so it is not used.
"""
import sys
import tarfile

# WSL generates its own. Exact paths only, with or without a leading "./".
DROP = {".dockerenv", "etc/resolv.conf", "etc/hostname", "etc/hosts"}


def die(message):
    sys.exit("filter-rootfs: " + message)


def plain(name):
    return name[2:] if name.startswith("./") else name


def copy(source, target, start, end):
    source.seek(start)
    left = end - start
    while left:
        chunk = source.read(min(left, 1 << 20))
        if not chunk:
            die("the archive is truncated")
        target.write(chunk)
        left -= len(chunk)


def main(source_path, target_path):
    start = 0
    with tarfile.open(source_path, "r:") as archive, open(source_path, "rb") as source, open(target_path, "wb") as target:
        for member in archive:
            end = archive.offset
            if plain(member.name) not in DROP:
                if member.islnk() and plain(member.linkname) in DROP:
                    die("%s is a hard link to a removed file" % member.name)
                copy(source, target, start, end)
            start = end
        # tarfile stops silently at a header it cannot read: only padding may follow the last member.
        source.seek(start)
        while True:
            chunk = source.read(1 << 20)
            if not chunk:
                break
            if chunk.strip(b"\0"):
                die("unreadable data after offset %d" % start)
        target.write(bytes(1024))
        target.write(bytes(-target.tell() % 10240))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        die("usage: filter-rootfs.py IN.tar OUT.tar")
    try:
        main(sys.argv[1], sys.argv[2])
    except tarfile.TarError as error:
        die(str(error))
