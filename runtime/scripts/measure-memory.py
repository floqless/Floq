#!/usr/bin/env python3
"""Report Linux PSS, private dirty pages, and swap by runtime process group.

Run the same command and conditions for before/after comparisons. The script
does not change process state and never prints command lines or environments.
"""

from __future__ import annotations

import argparse
import os
import re
import shlex
from collections import defaultdict
from pathlib import Path


PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("database", re.compile(r"(?:^|[/\s])(?:postgres|postmaster|mariadbd|mysqld|redis-server|dragonfly)(?:$|[/\s])|pglite-socket|pglite-server", re.I)),
    ("gocryptfs", re.compile(r"(?:^|[/\s])gocryptfs(?:$|[/\s])", re.I)),
    ("browser", re.compile(r"(?:^|[/\s])(?:floq-browserd|chrome|chromium|chromium-browser|Xvfb)(?:$|[/\s])", re.I)),
    ("mcp", re.compile(r"(?:mcp|model-context-protocol)", re.I)),
    ("provider:claude", re.compile(r"(?:^|[/\s])claude(?:-code)?(?:$|[/\s])|claude-code", re.I)),
    ("provider:codex", re.compile(r"(?:^|[/\s])codex(?:$|[/\s])|@openai/codex", re.I)),
    ("provider:opencode", re.compile(r"(?:^|[/\s])opencode(?:$|[/\s])", re.I)),
    ("provider:antigravity", re.compile(r"(?:antigravity|gemini-cli|@google/gemini-cli)", re.I)),
    ("runtime", re.compile(r"(?:floq-runtime|runtime[/\\](?:dist|src)[/\\]index\.(?:js|ts)|[/\\]runtime[/\\]dist[/\\]index\.js)", re.I)),
)


def processes() -> dict[int, dict[str, object]]:
    found: dict[int, dict[str, object]] = {}
    for item in Path("/proc").iterdir():
        if not item.name.isdigit():
            continue
        pid = int(item.name)
        try:
            raw_stat = (item / "stat").read_text()
            close = raw_stat.rfind(")")
            fields = raw_stat[close + 2 :].split()
            ppid = int(fields[1])
            raw = (item / "cmdline").read_bytes().replace(b"\0", b" ").decode(errors="replace").strip()
            if not raw:
                raw = (item / "comm").read_text().strip()
            # Node launched with a relative entrypoint can be recognized by cwd.
            cwd = os.readlink(item / "cwd")
        except (OSError, ValueError, IndexError):
            continue
        found[pid] = {"ppid": ppid, "raw": raw, "cwd": cwd}
    return found


def direct_group(cmdline: str, cwd: str) -> str | None:
    try:
        argv = shlex.split(cmdline)
    except ValueError:
        argv = cmdline.split()
    if not argv:
        return None
    # Avoid classifying an interactive shell because its command text mentions
    # another process. For node and Python, include only the executable script.
    executable = Path(argv[0]).name
    if executable in {"sh", "bash", "dash", "zsh", "fish"}:
        return None
    script = argv[1] if len(argv) > 1 and executable in {"node", "nodejs", "python", "python3"} else ""
    candidate = f"{argv[0]} {script} {cwd}"
    for group, pattern in PATTERNS:
        if pattern.search(candidate):
            return group
    return None


def smaps(pid: int) -> tuple[int, int, int] | None:
    values = {"Pss": 0, "Private_Dirty": 0, "Swap": 0}
    try:
        for line in (Path("/proc") / str(pid) / "smaps_rollup").read_text().splitlines():
            key, _, rest = line.partition(":")
            if key in values:
                match = re.match(r"\s*(\d+)\s+kB", rest)
                if match:
                    values[key] = int(match.group(1))
    except OSError:
        return None
    return values["Pss"], values["Private_Dirty"], values["Swap"]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--label", default="sample", help="scenario/phase name, e.g. idle or synthetic-3-agents")
    parser.add_argument("--runtime-pid", type=int, help="force this PID into the runtime group")
    args = parser.parse_args()

    procs = processes()
    direct: dict[int, str] = {}
    for pid, info in procs.items():
        group = direct_group(str(info["raw"]), str(info["cwd"]))
        if group:
            direct[pid] = group
    if args.runtime_pid is not None:
        if args.runtime_pid not in procs:
            parser.error(f"runtime PID {args.runtime_pid} is not visible in /proc")
        direct[args.runtime_pid] = "runtime"

    groups: dict[int, str] = {}

    def resolve(pid: int, active: set[int] | None = None) -> str:
        if pid in groups:
            return groups[pid]
        if pid in direct:
            groups[pid] = direct[pid]
            return direct[pid]
        active = active or set()
        if pid in active:
            return "other"
        active.add(pid)
        parent = procs.get(pid, {}).get("ppid")
        parent_group = resolve(int(parent), active) if isinstance(parent, int) and parent in procs else "other"
        active.remove(pid)
        groups[pid] = parent_group
        return parent_group

    totals: dict[str, list[int]] = defaultdict(lambda: [0, 0, 0, 0])
    rows: list[tuple[str, int, tuple[int, int, int]]] = []
    for pid in procs:
        group = resolve(pid)
        usage = smaps(pid)
        if usage is None:
            continue
        rows.append((group, pid, usage))
        totals[group][0] += 1
        for i, value in enumerate(usage, start=1):
            totals[group][i] += value

    print(f"label={args.label} unit=MiB metric=PSS,Private_Dirty,Swap; processes=visible Linux /proc snapshot")
    print("group                 procs       PSS  Private_Dirty      Swap")
    for group in sorted(totals):
        count, pss, private_dirty, swap = totals[group]
        if group == "other" and count == 0:
            continue
        print(f"{group:20} {count:5d} {pss / 1024:10.1f} {private_dirty / 1024:14.1f} {swap / 1024:9.1f}")
    print("\nprocesses (no command lines shown):")
    print("group                 pid       PSS  Private_Dirty      Swap")
    for group, pid, (pss, private_dirty, swap) in sorted(rows):
        if group == "other":
            continue
        print(f"{group:20} {pid:5d} {pss / 1024:10.1f} {private_dirty / 1024:14.1f} {swap / 1024:9.1f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
