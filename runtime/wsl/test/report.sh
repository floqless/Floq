#!/bin/sh
# Run inside the booted root filesystem: disk size and idle memory (PSS) per service.
set -eu
echo "## Root filesystem"
echo "used on disk: $(du -sxh / 2>/dev/null | cut -f1)"
du -sxh /app/node_modules /usr/local/lib/node_modules /usr/lib/postgresql /opt/floq 2>/dev/null || true

sleep 60 # let startup work settle before calling the numbers idle
echo "## Idle PSS per service (MB)"
total=0
for group in $(find /sys/fs/cgroup -name cgroup.procs | sort); do
  sum=0
  while read -r pid; do
    kb=$(awk '$1 == "Pss:" { print $2 }' "/proc/$pid/smaps_rollup" 2>/dev/null || true)
    sum=$((sum + ${kb:-0}))
  done <"$group"
  [ "$sum" -gt 0 ] || continue
  total=$((total + sum))
  unit=$(dirname "$group")
  echo "${unit##*/}: $((sum / 1024))"
done
echo "total: $((total / 1024))"
