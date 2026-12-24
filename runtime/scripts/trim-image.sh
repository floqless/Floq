#!/bin/sh
# Removes files the image ships but can never load (see docs/design/bundled-desktop-runtime.md section 1).
# Every removal must match something: a version bump that moves a file fails the build instead of bringing the size back.
#   trim-image.sh node-modules <app/node_modules> <1 if the local embedding stack was left out, else 0>
#   trim-image.sh opencode <global node_modules>
set -eu

fail() { echo "trim-image: $*" >&2; exit 1; }

# drop <path>...: the caller passes unquoted globs; an unmatched glob arrives literally and does not exist.
drop() {
  for path in "$@"; do
    [ -e "$path" ] || fail "nothing matches $path (did a version bump move it?)"
    rm -rf -- "$path"
  done
}

exists() { [ -e "$1" ]; }

trim_node_modules() {
  root=$1
  without_embeddings=$2
  pty=$root/node-pty
  drop "$pty"/prebuilds/darwin-* "$pty"/prebuilds/win32-*
  exists "$pty/build/Release/pty.node" || exists "$pty"/prebuilds/linux-*/pty.node || fail "node-pty has no Linux binary left"

  if [ "$without_embeddings" = 1 ]; then
    [ ! -e "$root/onnxruntime-node" ] || fail "onnxruntime-node is present although embeddings were left out"
    return 0
  fi
  bin=$root/onnxruntime-node/bin
  drop "$bin"/napi-v*/darwin "$bin"/napi-v*/win32
  exists "$bin"/napi-v*/linux/*/onnxruntime_binding.node || fail "onnxruntime-node has no Linux binding left"
  exists "$bin"/napi-v*/linux/*/libonnxruntime.so* || fail "onnxruntime-node has no CPU library left"
  # The GPU providers (hundreds of MB) are downloaded by the package's postinstall; ONNXRUNTIME_NODE_INSTALL=skip stops that.
  for lib in "$bin"/napi-v*/linux/*/libonnxruntime_providers_*; do
    [ ! -e "$lib" ] || fail "GPU provider $lib was installed; is ONNXRUNTIME_NODE_INSTALL=skip still honoured?"
  done
}

# opencode-ai's postinstall hard links one platform binary to bin/opencode.exe. On x64 npm also installs the
# "baseline" (no AVX2) build, a second 214 MB copy that is never run.
trim_opencode() {
  pkg=$1/opencode-ai
  arch=${TRIM_ARCH:-$(dpkg --print-architecture)}
  case "$arch" in
    amd64) used=opencode-linux-x64 ;;
    arm64) used=opencode-linux-arm64 ;;
    *) fail "unsupported architecture $arch" ;;
  esac
  [ "$pkg/bin/opencode.exe" -ef "$pkg/node_modules/$used/bin/opencode" ] || fail "bin/opencode.exe is not the $used binary"
  if [ "$arch" = amd64 ]; then drop "$pkg/node_modules/opencode-linux-x64-baseline"; fi
  for other in "$pkg"/node_modules/opencode-*; do
    [ "$other" = "$pkg/node_modules/$used" ] || fail "unexpected extra opencode package: $other"
  done
}

case "${1:-}" in
  node-modules) trim_node_modules "$2" "$3" ;;
  opencode) trim_opencode "$2" ;;
  *) fail "usage: trim-image.sh node-modules <dir> <0|1> | opencode <dir>" ;;
esac
