#!/bin/sh
# export-rootfs.sh IMAGE OUT.tar.gz: the wsl stage image as a distribution archive for `wsl --import`.
# FLOQ_GZIP_LEVEL (default 9, the release format) lets a check trade size for minutes.
set -eu
image=$1 out=$2
level=${FLOQ_GZIP_LEVEL:-9}
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
cid=$(docker create "$image" true)
trap 'docker rm -fv "$cid" >/dev/null; rm -rf "$work"' EXIT
docker export -o "$work/export.tar" "$cid"
fail() { echo "export-rootfs: $*" >&2; rm -f "$out"; exit 1; }
# Files Docker injects into every container.
injected='^(\./)?(\.dockerenv|etc/(resolv\.conf|hostname|hosts))$'

tar -tf "$work/export.tar" >"$work/before"
python3 -I "$here/filter-rootfs.py" "$work/export.tar" "$work/rootfs.tar"
rm "$work/export.tar"
gzip=$(command -v pigz || command -v gzip)
"$gzip" "-${level}" -n -c "$work/rootfs.tar" >"$out"

# Read the result back in full with GNU tar, which did not write it.
tar -tzf "$out" >"$work/after" || fail "the archive does not read back"
if grep -qE "$injected" "$work/after"; then fail "an injected file is still in the archive"; fi
removed=$(grep -cE "$injected" "$work/before" || true)
before=$(wc -l <"$work/before") after=$(wc -l <"$work/after")
[ "$after" -eq $((before - removed)) ] || fail "$after entries, expected $before minus $removed"

echo "rootfs entries: $after ($removed injected files removed)"
echo "rootfs bytes unpacked: $(stat -c %s "$work/rootfs.tar")"
echo "rootfs bytes gzip -$level: $(stat -c %s "$out")"
