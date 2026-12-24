#!/bin/sh
# export-rootfs.sh IMAGE OUT.tar.gz: the wsl stage image as a distribution archive for `wsl --import`.
set -eu
image=$1 out=$2
work=$(mktemp -d)
cid=$(docker create "$image" true)
trap 'docker rm -f "$cid" >/dev/null; rm -rf "$work"' EXIT
docker export -o "$work/rootfs.tar" "$cid"
# Files Docker injects into every container; WSL generates its own.
for member in .dockerenv etc/resolv.conf etc/hostname etc/hosts; do
  if tar -tf "$work/rootfs.tar" "$member" >/dev/null 2>&1; then tar --delete -f "$work/rootfs.tar" "$member"; fi
done
gzip -9nc "$work/rootfs.tar" >"$out"
echo "rootfs bytes unpacked: $(stat -c %s "$work/rootfs.tar")"
echo "rootfs bytes gzip:     $(stat -c %s "$out")"
