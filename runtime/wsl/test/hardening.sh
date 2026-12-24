#!/bin/sh
# Run as root inside the booted root filesystem: hardening.sh. An agent sandbox must not open AF_VSOCK or AF_ALG, must
# have its own network that reaches only the runtime's port of this machine, and the
# runtime must hold the compose capability set. Every check is repeated with each of the two locks alone.
# All checks run even after one failed; the exit status says whether any did.
set -u
here=$(dirname "$0")
unit=/etc/systemd/system/floq-runtime.service
loader="/usr/local/bin/floq-seccomp /etc/floq/seccomp.json --"
caps=$(sed -n 's/^CapabilityBoundingSet=//p' "$unit")
families=$(sed -n 's/^RestrictAddressFamilies=//p' "$unit")
failed=0
fail() { echo "FAIL: hardening: $*"; failed=1; }
pass() { echo "PASS: hardening: $*"; }
if [ -n "$caps" ] && [ -n "$families" ]; then pass "the unit sets capabilities and address families"; else fail "the unit lost its capability set or address family filter"; fi
if grep -q "^ExecStart=$loader " "$unit"; then pass "the unit starts through floq-seccomp"; else fail "the unit does not start through floq-seccomp"; fi

# The live runtime. CHOWN DAC_OVERRIDE FOWNER SETGID SETUID SETPCAP NET_ADMIN SYS_CHROOT SYS_ADMIN, nothing else.
mask=0
for bit in 0 1 3 6 7 8 12 18 21; do mask=$((mask | 1 << bit)); done
want=$(printf '%016x' "$mask")
pid=$(systemctl show -p MainPID --value floq-runtime.service)
# The value of a field of /proc/<runtime>/status.
status() { awk -v key="$1:" '$1 == key { print $2 }' "/proc/$pid/status" 2>/dev/null; }
if [ "${pid:-0}" -gt 1 ]; then
  for set in CapBnd CapEff; do
    have=$(status "$set")
    if [ "$have" = "$want" ]; then pass "runtime $set is $want"; else fail "runtime $set is $have, expected $want"; fi
  done
  if [ "$(status Seccomp)" = 2 ]; then pass "the runtime has a syscall filter"; else fail "the runtime has no syscall filter"; fi
else
  fail "floq-runtime is not running"
fi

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
  if ! out=$(timeout 120 systemd-run --wait --pipe --quiet --collect -p "CapabilityBoundingSet=$caps" --setenv=FLOQ_PROBE_CANARY=1 "$@" node "$here/sandbox-probe.mjs"); then
    fail "$name: the probe did not run: $out"
    return
  fi
  # The driver logs JSON lines on stdout too; the probe's own line is the one that starts with "unix".
  line=$(printf '%s\n' "$out" | grep '^{"unix": ' | tail -1)
  echo "$name: $line"
  if printf '%s' "$line" | python3 -I -c '
import json, sys
r, errnos = json.load(sys.stdin), {int(n) for n in sys.argv[1].split(",")}
assert r["unix"] == 0, "AF_UNIX must work"
assert r["alg"] in errnos and r["vsock"] in errnos, "AF_ALG/AF_VSOCK not blocked"
assert r["uid"] == 29999 and r["capEff"] == 0 and r["noNewPrivs"] == 1, "not an agent sandbox"
assert r["visible"] == [], "the sandbox sees %s" % r["visible"]
net = r["net"]
assert net["namespace"], "the sandbox shares the network of the machine"
assert net["runtime"], "the sandbox cannot reach the runtime on its gateway"
assert net["dns"] == "ok" and net["https"] == "ok", "the sandbox is cut off: DNS %s, HTTPS %s" % (net["dns"], net["https"])
assert net["leaks"] == [], "the sandbox reaches %s" % net["leaks"]
' "$errnos"; then pass "$name"; else fail "$name"; fi
}

# errno 1 (EPERM) comes from floq-seccomp, 97 (EAFNOSUPPORT) from RestrictAddressFamilies.
probe "syscall filter alone" 1 $loader
probe "address family filter alone" 97 -p "RestrictAddressFamilies=$families"
probe "as the unit runs" 1,97 -p "RestrictAddressFamilies=$families" $loader
exit "$failed"
