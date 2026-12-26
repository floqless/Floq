#!/bin/sh
# boot.sh IMAGE [ARCHIVE]: export the wsl stage image (or take the ARCHIVE already exported from it), import the archive as `wsl --import` would see it, boot it with systemd in a
# privileged container and check it. Used by .github/workflows/build-windows.yml; needs Docker.
# Every check runs even after one failed (each CI run is expensive); diagnostics and sizes are always printed.
set -eu
image=$1
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
name=floq-wsl-boot
failed=0
cleanup() {
  status=$?
  docker rm -fv "$name" >/dev/null 2>&1 || true
  docker volume rm floq-wsl-data >/dev/null 2>&1 || true
  docker image rm floq-wsl-rootfs >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

# check NAME COMMAND...
check() {
  label=$1; shift
  if "$@"; then echo "PASS: $label"; else echo "FAIL: $label"; failed=1; fi
}
# wait_for COMMAND...: up to three minutes.
wait_for() {
  for _ in $(seq 90); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
inside() { docker exec "$name" "$@"; }
# Up to three minutes, but no longer than the unit lives: a runtime that ended will not answer any more.
runtime_answers() {
  for _ in $(seq 90); do
    if inside curl -fsS http://127.0.0.1:8787/healthz >/dev/null 2>&1; then return 0; fi
    case $(inside systemctl show -p ActiveState --value floq-runtime.service) in
      inactive | failed) echo "floq-runtime ended by itself"; return 1 ;;
    esac
    sleep 2
  done
  return 1
}

# Nothing can be checked without the archive and the container, so these abort.
archive=${2:-$work/rootfs.tar.gz}
[ -n "${2:-}" ] || FLOQ_GZIP_LEVEL=1 sh "$here/../export-rootfs.sh" "$image" "$archive"
docker import "$archive" floq-wsl-rootfs >/dev/null
rm -f "$work/rootfs.tar.gz"
echo "PASS: archive exported, verified and imported"

# The volume stands in for the data distribution's shared directory, so the bind mount of floq-data is exercised.
docker run -d --name "$name" --privileged --cgroupns=private -e container=docker --tmpfs /run --tmpfs /run/lock \
  -v floq-wsl-data:/mnt/wsl/floq-data floq-wsl-rootfs /sbin/init >/dev/null

# is-active succeeds if any listed unit is active, so each unit is asked for on its own.
check "floq-data is active" wait_for inside systemctl is-active floq-data.service
check "floq-postgres is active" wait_for inside systemctl is-active floq-postgres.service
check "the data directory is the bound volume" inside findmnt /var/lib/floq
check "PostgreSQL created its cluster there" inside test -f /mnt/wsl/floq-data/postgres/PG_VERSION

# Fresh throwaway secrets, by stdin only.
local_secret=$(openssl rand -hex 32)
send_secrets() {
  printf 'BETTER_AUTH_SECRET=%s\nFLOQ_ENCRYPTION_KEY=%s\nFLOQ_LOCAL_SECRET=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" "$local_secret" \
    | docker exec -i "$name" floq-secrets
}
check "floq-secrets accepts stdin and starts the runtime" send_secrets
# What the desktop app does before it trusts the runtime, then how it signs in (src-tauri/src/local_runtime/host.rs).
sign() { printf '%s' "$1" | openssl dgst -sha256 -hmac "$local_secret" | sed 's/.*= *//'; }
app_can_prove() {
  inside curl -fsS "http://127.0.0.1:8787/healthz?nonce=boot-check-0123456789" | grep -q "$(sign 'floq-health-v1|boot-check-0123456789')"
}
app_can_open() {
  nonce=$(inside curl -fsS http://127.0.0.1:8787/v1/local/challenge | sed 's/.*"nonce":"\([^"]*\)".*/\1/')
  inside curl -fsS -H 'Content-Type: application/json' -d "{\"nonce\":\"$nonce\",\"proof\":\"$(sign "floq-session-v1|$nonce")\"}" \
    http://127.0.0.1:8787/v1/local/session | grep -q '"token"'
}
answers=1
check "/healthz answers" runtime_answers
[ "$failed" = 0 ] || answers=0
if [ "$answers" = 1 ]; then
  check "the runtime proves itself to the app" app_can_prove
  check "the app opens it without an account" app_can_open
fi

inside mkdir -p /opt/floq-test || true
docker cp "$here/." "$name:/opt/floq-test" || true
# These need a running runtime; without one each only waits for its own time limits.
if [ "$answers" = 1 ]; then check "sandbox hardening" inside sh /opt/floq-test/hardening.sh; fi
check "floq-storage.target is active" inside systemctl is-active floq-storage.target
if [ "$answers" = 1 ]; then check "update, rollback and recovery" inside sh /opt/floq-test/payload.sh; else echo "SKIP: hardening and updates, the runtime does not run"; fi
# The trimmed native modules still load: a terminal and the CPU embedding backend.
check "node-pty spawns" docker exec -w /app "$name" timeout 30 node -e 'require("node-pty").spawn("true", [], {}).onExit(e => process.exit(e.exitCode))'
check "onnxruntime has its CPU backend" docker exec -w /app "$name" timeout 60 node -e 'const o = require("onnxruntime-node"); if (!o.listSupportedBackends().some(b => b.name === "cpu")) process.exit(1)'
check "opencode runs" inside timeout 60 opencode --version

echo "## Failed units"
inside systemctl --no-pager --failed || true
echo "## Unit status"
inside systemctl --no-pager status 'floq-*' || true
echo "## Journal (floq units, then errors of the whole boot)"
inside journalctl --no-pager -n 200 -u 'floq-*' || true
inside journalctl --no-pager -n 80 -p err || true
[ "$answers" = 0 ] || check "size and memory report" inside sh /opt/floq-test/report.sh

if [ "$failed" = 0 ]; then echo "PASS: all checks"; else echo "FAIL: at least one check"; fi
exit "$failed"
