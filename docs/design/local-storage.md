# Local storage design

## Goals

Keep agent homes and working data local to the runtime, bound disk use per user, and make admission stop before a write can be damaged. Reuse the existing Storage Sense accounting and cleanup planner. Do not add a resident storage service.

## Layout and accounting

Keep the POSIX shard interface (`FLOQ_SHARD_ROOT`) and its `cipher/<uid>` encrypted backing tree. Each user gets an independent gocryptfs mount. Per-user quota enforcement is off by default on servers. Do not apply a fixed per-user cap to bundled desktop mode: a single owner could otherwise be capped below the available space of the data VHDX. Desktop mode is bounded by its data VHDX capacity and host free-space admission thresholds. No project-size limit may refuse or stop an agent; project usage is informational only.

Project usage is accounted from the visible plaintext tree using Storage Sense bounded scans. It may generate a warning, but never refuses, pauses, or stops an agent. Do not use ext4 project quotas to enforce nested project limits: gocryptfs encrypts names and the backing tree is organized by user, so project boundaries are not represented there.

For bundled WSL, keep user data in a separate, non-sparse data VHDX. Cap its initial size at `min(100 GiB, 60% of free Windows host space)` and query Windows host free space rather than `df` in WSL, which reports the virtual filesystem size. The desktop app refreshes `/run/floq/host-disk-space.json` with `{ "freeBytes": number, "timestamp": epochMilliseconds }`; telemetry older than five minutes or with an invalid timestamp is ignored. Admission warns below 10 GiB and refuses AI agent starts/resumes below 5 GiB. Below 2 GiB, a periodic check pauses idle AI agents longest-idle first through the normal resumable sleep path. It never pauses working agents or agents waiting for user input. A 1 GiB hysteresis margin is required before recovering a level. Plain terminals and Storage Sense stay available at all levels so users can free space. The runtime, database, sign-in, and file APIs remain available. Notify users once per level change with the free-space reading and direct them to Storage Sense usage when category sizes are available. Unknown readings fail open. The system VHDX should remain separate so shard growth cannot consume the runtime's system volume. Server installs should likewise place shard data on a dedicated filesystem when possible and reserve capacity for the runtime and database.

## Cleanup and caches

Use Storage Sense's existing bounded scans and safety checks: 45-second overall usage budget, bounded per-path scans, no symlink following, and cleanup candidate limits. Report incomplete scans as unknown, never as zero. Prefer deleting regenerable data over user data:

- Eligible for automatic cleanup: expired runtime temporary files and identified build/package caches, only when the owning session is inactive and the path is still within its expected root.
- Keep package caches per user by default. A shared writable cache can expose private package contents or permit cache poisoning. Ship tools and browser binaries once in the read-only runtime image. Do not add a cache service.
- Codex and OpenCode session cache directories link to one per-user shared cache, including Codex's remote plugin catalog. Move a private cache into the shared location only when that session is inactive; Storage Sense ages shared entries for 3 days and keeps them whenever any session is running or sleeping. OpenCode databases and per-session config remain separate. Keep homes while the session row exists; for a removed agent, keep homes up to 30 days, with homes over 512 MiB eligible after 7 inactive days.
- Persistent `~/.floq/tmp` is pruned only when its shard is inactive: remove Git-free, non-session entries older than 7 days, then use a configurable 5 GiB cap (0 disables it) against entries idle for at least 48 hours. Never prune an entry containing a `.git` file/directory or a scratchpad tree owned by an existing session. A bounded walk that cannot establish tree size is unknown and keeps the entry.
- Preserve artifacts, uploads, browser profiles, project files, and any worktree with uncommitted work or commits whose last local ref would be removed. Stashes belong to the shared repository and do not block removing one linked worktree; standalone clones retain their stash check. Detached commits stay protected. Never clean a path whose ownership or status is uncertain. Git worktrees for the same repository can reuse one object database; do not share a writable `.git` directory across users.
- Do not enable gocryptfs `-sharedstorage`: it disables stat caching and hard-link tracking/creation. Normal exclusive per-user mounts retain gocryptfs hard-link tracking within that user's filesystem. Reflinks/FICLONE are not supported through the current gocryptfs/FUSE path, so do not count on reflink deduplication.

Current Storage Sense already measures projects, worktrees, scratchpads, temp, uploads, caches, checkpoints, artifacts, transcripts/history, and browser profiles. Its 30-minute usage cache is for display; admission decisions must use fresh free-space telemetry. Unknown is reported as unknown and does not block new work. Storage Sense protects any scratchpad whose session row still exists and any temporary tree containing Git metadata.

## Free-space recovery

Deleting files frees blocks inside the ext4 filesystem, but does not necessarily shrink a fixed-size VHDX on the Windows host. Offer guided manual recovery only: run `fstrim` in the data distro, stop WSL, then compact the data VHDX with the supported Windows administrative workflow. Treat this path as unverified until exercised on supported WSL releases. Never run `wsl --shutdown` automatically, since it stops unrelated distros too. Do not promise online shrink; WSL VHDX resize is an expansion operation for this design.

## gocryptfs memory and compatibility

No reliable gocryptfs PSS or per-home size measurement was available in the current agent environment: the home is a gocryptfs mount, bounded `du` scans timed out, and no gocryptfs process was visible to inspect. Measure each live mount process from the runtime host via `/proc/<pid>/smaps_rollup` and record PSS separately from encrypted data size. The `-scryptn 12` setting in `runtime/src/shard.ts` affects initialization cost; it is not a steady-state memory cap. Do not invent a gocryptfs cache limit until the process measurement identifies one.

gocryptfs exposes ordinary file operations needed by clients, but it cannot provide FUSE reflink support. Test hard-link behavior and application compatibility on the mounted path. Quotas, unlink-while-open behavior, and space return should be verified on each supported filesystem/runtime combination before claiming production guarantees.

## Storage CLI contract

Keep the existing directory root and expose `floq-storage probe|format|start|stop|status|check` as a small management interface. Commands return JSON and use exit status 0 only on success. `probe` reports backend support and a reason when unavailable; `status` reports mount state and total/free space; `check` reports quota, host-space, and filesystem health. No separate storage daemon is required.

## Measurements and limits

The current mounted home reported 259.15 GB total, 243.69 GB used, and 15.44 GB available (95%); this is the backing filesystem view, not a per-user measurement. Category scans were bounded and timed out, so no category totals are claimed. Historical project memory identified large duplicated per-agent caches (remote plugin catalog around 360 MB per Codex home; roughly 16 GB across 67 homes at the time) and unbounded `~/.floq/opencode` and `~/.floq/tmp` growth. Treat those as historical signals only. A host-side inventory should establish current per-user allocations before changing quota defaults.

## Open validation

1. Confirm user-quota accounting through the root-owned gocryptfs mount on the target ext4 configuration.
2. Measure PSS for idle and active gocryptfs processes and test whether any supported cache control is warranted.
3. Verify low-space admission and clean stop behavior using host free-space telemetry.
4. Verify `fstrim` plus manual VHDX compaction on supported WSL versions.
5. Confirm cleanup never selects uncommitted or unpushed work and does not race an active session.
