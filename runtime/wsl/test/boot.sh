#!/bin/sh
# boot.sh IMAGE: export the wsl stage image, import the archive as `wsl --import` would see it, boot it with systemd in a
# privileged container and check it. Used by .github/workflows/wsl-rootfs.yml; needs Docker.
set -eu
image=$1
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
name=floq-wsl-boot
cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    docker exec "$name" systemctl --no-pager --failed || true
    docker exec "$name" journalctl --no-pager -n 200 -u 'floq-*' || true
  fi
  docker rm -fv "$name" >/dev/null 2>&1 || true
  docker volume rm floq-wsl-data >/dev/null 2>&1 || true
  docker image rm floq-wsl-rootfs >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

sh "$here/../export-rootfs.sh" "$image" "$work/rootfs.tar.gz"
if tar -tzf "$work/rootfs.tar.gz" | grep -qx 'etc/resolv.conf'; then echo "rootfs contains resolv.conf" >&2; exit 1; fi
docker import "$work/rootfs.tar.gz" floq-wsl-rootfs >/dev/null
rm -f "$work/rootfs.tar.gz"

# The volume stands in for the data distribution's shared directory, so the bind mount of floq-data is exercised.
docker run -d --name "$name" --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock \
  -v floq-wsl-data:/mnt/wsl/floq-data floq-wsl-rootfs /sbin/init >/dev/null

wait_for() {
  what=$1; shift
  for _ in $(seq 90); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  echo "timed out waiting for $what" >&2
  return 1
}
# is-active succeeds if any listed unit is active, so ask for the last one in the chain only.
wait_for "systemd and PostgreSQL" docker exec "$name" systemctl is-active floq-postgres.service

# Fresh throwaway secrets, by stdin only.
printf 'BETTER_AUTH_SECRET=%s\nFLOQ_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" \
  | docker exec -i "$name" floq-secrets
wait_for "/healthz" docker exec "$name" curl -fsS http://127.0.0.1:8787/healthz
echo "healthz ok"
docker exec "$name" test -f /var/lib/floq/postgres/PG_VERSION
docker exec "$name" findmnt /var/lib/floq

docker exec "$name" mkdir -p /opt/floq-test
docker cp "$here/." "$name:/opt/floq-test"
docker exec "$name" sh /opt/floq-test/hardening.sh
# The trimmed native modules still load: a terminal and the CPU embedding backend.
docker exec -w /app "$name" node -e 'require("node-pty").spawn("true", [], {}).onExit(e => process.exit(e.exitCode))'
docker exec -w /app "$name" node -e 'const o = require("onnxruntime-node"); if (!o.listSupportedBackends().some(b => b.name === "cpu")) process.exit(1)'
docker exec "$name" opencode --version

docker exec "$name" sh /opt/floq-test/report.sh
