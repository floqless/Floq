#!/bin/sh
# Run as root inside the booted root filesystem: hardening.sh. An agent sandbox must not open AF_VSOCK or AF_ALG, and the
# runtime must hold the compose capability set. Every check is repeated with each of the two locks alone.
set -eu
here=$(dirname "$0")
unit=/etc/systemd/system/floq-runtime.service
loader="/usr/local/bin/floq-seccomp /etc/floq/seccomp.json --"
caps=$(sed -n 's/^CapabilityBoundingSet=//p' "$unit")
families=$(sed -n 's/^RestrictAddressFamilies=//p' "$unit")
fail() { echo "hardening: FAIL: $*" >&2; exit 1; }
[ -n "$caps" ] && [ -n "$families" ] || fail "the unit lost its capability set or address family filter"
grep -q "^ExecStart=$loader " "$unit" || fail "the unit does not start through floq-seccomp"

# The live runtime. CHOWN DAC_OVERRIDE FOWNER SETGID SETUID SETPCAP NET_ADMIN SYS_CHROOT SYS_ADMIN, nothing else.
mask=0
for bit in 0 1 3 6 7 8 12 18 21; do mask=$((mask | 1 << bit)); done
want=$(printf '%016x' "$mask")
pid=$(systemctl show -p MainPID --value floq-runtime.service)
[ "$pid" -gt 1 ] || fail "floq-runtime is not running"
for set in CapBnd CapEff; do
  have=$(awk -v key="$set:" '$1 == key { print $2 }' "/proc/$pid/status")
  [ "$have" = "$want" ] || fail "runtime $set is $have, expected $want"
done
[ "$(awk '$1 == "Seccomp:" { print $2 }' "/proc/$pid/status")" = 2 ] || fail "the runtime has no syscall filter"

echo "control, no filter:"
python3 -I -c '
import socket
for name, family, kind in (("alg", 38, socket.SOCK_SEQPACKET), ("vsock", 40, socket.SOCK_STREAM)):
    try:
        socket.socket(family, kind).close(); print(" ", name, "opens")
    except OSError as error:
        print(" ", name, "errno", error.errno, "(the sandbox checks below still require a filter errno)")
'

# probe NAME ERRNOS [systemd-run options and command prefix...]
probe() {
  name=$1 errnos=$2
  shift 2
  out=$(systemd-run --wait --pipe --quiet --collect -p "CapabilityBoundingSet=$caps" -p EnvironmentFile=/etc/floq/runtime.env "$@" node "$here/sandbox-probe.mjs") \
    || fail "$name: the probe did not run: $out"
  line=$(printf '%s\n' "$out" | grep '^{' | tail -1)
  echo "$name: $line"
  printf '%s' "$line" | python3 -I -c '
import json, sys
r, errnos = json.load(sys.stdin), {int(n) for n in sys.argv[1].split(",")}
assert r["unix"] == 0, "AF_UNIX must work"
assert r["alg"] in errnos and r["vsock"] in errnos, "AF_ALG/AF_VSOCK not blocked"
assert r["uid"] == 29999 and r["capEff"] == 0 and r["noNewPrivs"] == 1, "not an agent sandbox"
assert r["visible"] == [], "the sandbox sees %s" % r["visible"]
' "$errnos" || fail "$name"
}

# errno 1 (EPERM) comes from floq-seccomp, 97 (EAFNOSUPPORT) from RestrictAddressFamilies.
probe "syscall filter alone" 1 $loader
probe "address family filter alone" 97 -p "RestrictAddressFamilies=$families"
probe "as the unit runs" 1,97 -p "RestrictAddressFamilies=$families" $loader
echo "hardening: ok"
