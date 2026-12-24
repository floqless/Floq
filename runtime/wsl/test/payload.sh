#!/bin/sh
# Run as root inside the booted root filesystem, after floq-secrets: payload.sh. floq-storage answers, and floq-payload
# updates the running system, rolls a failing version back with its database, and recovers at boot after being killed.
# All checks run even after one failed; the exit status says whether any did.
set -u
work=$(mktemp -d)
failed=0
check() {
  label=$1; shift
  if "$@"; then echo "PASS: payload: $label"; else echo "FAIL: payload: $label"; failed=1; fi
}
healthy() {
  for _ in $(seq 60); do
    if curl -fsS http://127.0.0.1:8787/healthz >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}
current() { node -p 'require("/opt/floq/app/current/package.json").version'; }
# One query as the postgres user; prints the single value.
ask() { runuser -u postgres -- psql -h /run/postgresql -d floq -tAqc "$1"; }
no_probe_table() { [ -z "$(ask "SELECT to_regclass('collaboration.floq_probe')")" ]; }

# pack VERSION [broken]: a payload made of the installed application. "broken" adds a migration and a start that fails
# after it ran.
pack() {
  tree=$work/$1
  mkdir -p "$tree"
  cp -r /app/dist /app/prisma /app/prisma.config.ts /app/package.json "$tree/"
  node -e 'const fs = require("fs"), f = process.argv[1] + "/package.json", p = JSON.parse(fs.readFileSync(f));
    p.version = process.argv[2]; fs.writeFileSync(f, JSON.stringify(p));
    fs.writeFileSync(process.argv[1] + "/manifest.json", JSON.stringify({ format: 1, version: p.version }))' "$tree" "$1"
  if [ "${2:-}" = broken ]; then
    mkdir -p "$tree/prisma/migrations/29990101000000_probe"
    echo 'CREATE TABLE "collaboration"."floq_probe" ("id" INTEGER);' >"$tree/prisma/migrations/29990101000000_probe/migration.sql"
    echo 'import { writeFileSync } from "node:fs"; writeFileSync("/run/floq/probe-started", ""); process.exit(1);' >"$tree/dist/index.js"
  fi
  tar -czf "$work/$1.tar.gz" -C "$tree" .
}
# install VERSION EXPECTED_EXIT [VAR=VALUE...]
install_payload() {
  version=$1 expected=$2
  shift 2
  sum=$(sha256sum "$work/$version.tar.gz" | cut -d' ' -f1)
  env "$@" floq-payload apply --sha256 "$sum" --health-timeout 60 <"$work/$version.tar.gz"
  status=$?
  [ "$status" -eq "$expected" ] || { echo "apply exited $status, expected $expected"; return 1; }
}

check "floq-storage checks out" floq-storage check
pack 9.0.1
pack 9.0.2 broken
pack 9.0.3 broken

check "an update is applied" install_payload 9.0.1 0
check "the new version answers" healthy
check "the new version is current" [ "$(current)" = 9.0.1 ]

rm -f /run/floq/probe-started
check "a failing version is rolled back" install_payload 9.0.2 3
check "it had migrated and started" [ -f /run/floq/probe-started ]
check "its migration is gone" no_probe_table
check "the previous version is back" [ "$(current)" = 9.0.1 ]
check "and answers" healthy

check "an update killed after the switch" install_payload 9.0.3 137 FLOQ_PAYLOAD_DIE_AT=switched
check "the runtime restarts" systemctl restart floq-runtime.service
check "recovery at boot answers" healthy
check "recovery at boot put the previous version back" [ "$(current)" = 9.0.1 ]
check "without its migration" no_probe_table
check "nothing is pending" sh -c 'floq-payload status | grep -q "\"pending\":null"'

rm -rf "$work"
exit "$failed"
