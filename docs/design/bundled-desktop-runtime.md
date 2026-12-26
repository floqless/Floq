# Bundled desktop runtime

Status (2026-12-25): the system image was built and booted in CI at `fe87b99`; later changes to it have not been. The spikes of task 1 passed on one Windows 11 PC (results below). The Rust host exists, but no screen uses it yet and nothing downloads or bundles the archives. Written 2026-12-24. Claims marked **[unverified]** need a test or a real Windows machine, unless the results below settle them.

### Spike results (2026-12-25, Windows build 26300, WSL 3.0.5, kernel 6.18.58.1, NAT)

- S1: a directory of one distribution is usable from another through `/mnt/wsl` (owners, `flock`, `fsync`), also after restarting either or both.
- S2: a detached hidden `wsl.exe` keeps the instance running after its parent exits. Imitated with PowerShell; to be repeated with the real app.
- S3: the published runtime image imports without Docker, and gocryptfs, nftables, pasta and bubblewrap work in it, with network access from the sandbox.
- S4: a server on `127.0.0.1` is reachable from Windows and not from the LAN. Mirrored mode was not tested.
- S5: `wsl --import` accepts an xz archive on WSL 3.0.5. The minimum version, 2.5.0, was not tested, so the archives stay gzip.
- Memory: the VM used 0.9 to 1.1 GB, without the Floq services running, and returned all of it within 90 s of stopping.
- `wsl --list --verbose` fails on a PC without distributions; `wsl --list --quiet` does not, so the host uses that.

### Archives

The `runtime-image` job of `build-windows.yml` (v* tags and manual runs) makes `floq-base.tar.gz` (the `wsl` stage) and `floq-data.tar.gz` (`runtime/wsl/data`: Alpine plus a boot command that shares `/srv/floq-data` as `/mnt/wsl/floq-data`), compiles their SHA-256 into the app and attaches both to the release.

## Recommendations

1. Keep the WSL2 starting proposal: a private distribution, no Docker Desktop.
2. Split it in two: a `floq-data` distribution (database, shards, keys' ciphertext) and a replaceable `floq-sys` distribution (base rootfs). Ship the Floq application as a small **payload** on top of the base.
3. Ship the base rootfs **inside** a full installer. The updater uses a slim installer that carries only the payload.
4. Supervise with systemd. Elevate only to install WSL itself.
5. Storage is a plain directory on ext4 (`local`), behind a narrow interface. 3FS is dropped (appendix). No custom kernel.
6. Do the spikes in task 1 before anything else: two assumptions can change the design.

Why WSL2 holds up: the runtime needs FUSE, TUN, user and network namespaces and nftables, and the stock WSL kernel config enables them ([config-wsl](https://github.com/microsoft/WSL2-Linux-Kernel/blob/linux-msft-wsl-6.18.58.1/arch/x86/configs/config-wsl)). The alternatives are worse: a Hyper-V VM needs Pro editions and admin for every start, and a QEMU VM adds a hypervisor we would have to ship and update.

## 1. Building the root filesystem

`runtime/Dockerfile` stays the single source, so servers and desktop cannot drift. Docker is used to **build**, never on the user's machine.

- New stage `wsl` (`FROM runtime`, built with `--target wsl`, amd64 only) adds: `systemd`, `systemd-sysv`, PostgreSQL 17 from the PGDG apt repository (same major as the server compose; pin package version and key checksum), unit files, `/etc/wsl.conf`, `/etc/wsl-distribution.conf`.
- Export with `docker create` + `docker export` + `gzip -9n`. [Microsoft recommends gzip](https://learn.microsoft.com/en-us/windows/wsl/build-custom-distro) and warns other formats may break older WSL.
- `docker export` keeps files only. Every `ENV`, `WORKDIR` and `CMD` from the Dockerfile (`NODE_ENV`, `FLOQ_*`, `PLAYWRIGHT_BROWSERS_PATH`, `UV_*`) must be written to `/etc/floq/runtime.env` and the unit. A build test compares the image config with that file.
- Follow the [custom distribution rules](https://learn.microsoft.com/en-us/windows/wsl/build-custom-distro): no `resolv.conf`, no password hashes, root is uid 0, mask `systemd-resolved`, `systemd-networkd`, `systemd-tmpfiles-*`, `tmp.mount`, `console-getty`.
- Trim: `libonnxruntime_providers_cuda.so` (272 MB), darwin and win32 binaries of `onnxruntime-node` (about 150 MB), non-Linux `node-pty` prebuilds, the duplicate `opencode` binary (214 MB; hard link). Servers benefit too.

Supervision: systemd ([supported in WSL 0.67.6+](https://learn.microsoft.com/en-us/windows/wsl/systemd)). Units, in order:

| Unit | Role |
|---|---|
| `floq-data.mount` | bind mount of the data distribution's directory |
| `floq-postgres` | Unix socket only (`listen_addresses=''`), peer authentication, on ext4. Debian's `postgresql.service` is masked |
| `floq-storage.target` | `local`: a plain directory on ext4 |
| `floq-runtime` | `Requires=` the two above; `Restart=on-failure`; `TasksMax=4096`. Not enabled at boot: `floq-secrets` starts it |

The runtime runs `prisma` migrations as it does today; that they work over a Unix socket URL is **[unverified]**.

**Gap that leaving Docker opens.** Today the container gets a capability bounding set and [a seccomp profile](../../runtime/seccomp-floq.json) that blocks `AF_ALG` and `AF_VSOCK` sockets; agent sandboxes inherit both, and `shard.ts` adds no seccomp of its own. In WSL, vsock is how a guest reaches the host. `floq-runtime.service` therefore sets the same `CapabilityBoundingSet=` as the compose file and `RestrictAddressFamilies=~AF_VSOCK AF_ALG`, and starts through `floq-seccomp`, which loads `runtime/seccomp-floq.json` itself with libseccomp. `SystemCallFilter=` cannot express the profile's argument filters. Two differences from Docker: syscalls libseccomp 2.5.4 does not know stay denied to 32-bit processes, and syscalls newer than the profile return `EPERM`, not `ENOSYS`. `runtime/wsl/test/hardening.sh` checks that an agent sandbox cannot open a vsock or `AF_ALG` socket.

## 2. Delivery and size

Measured on 2026-12-24 from the public registry (`ghcr.io/floqless/floq-runtime:1.0.104`, amd64): **1.81 GB** compressed (sum of manifest layer sizes), **4.39 GB** unpacked (sum of gzip size trailers). The installer today is **11 MB** (release asset).

Estimate for the trimmed WSL rootfs: about 3.8 GB unpacked, **about 1.6 GB gzip**, about 0.7 GB xz. Method: measured total, minus the trims above, plus an allowance for systemd and PostgreSQL (**[unverified]**, their sizes were not measured). The xz figure applies the xz/gzip ratio of the first 48 MB of the two largest layers (0.38 and 0.55).

| Limit | Value |
|---|---|
| NSIS | about 2 GiB: data block offsets are signed 32-bit ([build.cpp](https://github.com/kichik/nsis/blob/master/Source/build.cpp), inference from source) |
| GitHub release asset | [under 2 GiB each](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases), no total or bandwidth limit |
| Tauri updater | no documented limit found; it holds the download in memory ([updater.md](../updater.md)) |

**Decision.** Two artifacts per tag:

- `Floq_<v>_x64-full-setup.exe`: app, payload and `floq-base-<hash>.tar.gz` as a resource, NSIS `compression: none` (already compressed). This is the download for new users, with no first-run download.
- `Floq_<v>_x64-setup.exe`: app and payload, about 15 MB. The updater feed points here.

**Payload and base.** The base holds the OS, CLIs, browser and `node_modules`; its id is a hash of its inputs (Dockerfile stages, lockfile). The payload holds `dist` and `prisma`, a few MB (the helper scripts stay in the base, see section 5b), unpacked to `/opt/floq/app/<v>` with a `current` symlink. Most releases change only the payload, so the slim update is complete by itself.

**The one download, and why.** When a release changes the base (CLI bumps, apt packages, dependencies), a slim-updated app downloads the new base from the same release. Putting it in every update would push 1.6 GB through the in-memory updater on each of very frequent releases. The same path covers someone who installed the slim file.

The margin under 2 GiB is about 25%. CI fails the build if the base exceeds 1.9 GB. If it does, or SignPath rejects a file this large (**[unverified]**), ship the base as a separate file next to the installer, picked up by a `NSIS_HOOK_POSTINSTALL` hook. If xz import is verified on the minimum WSL version, switch to xz and the margin stops mattering.

The app deletes the installed resource after a successful import.

## 3. First run

Requirements: Windows build 19041+ ([install](https://learn.microsoft.com/en-us/windows/wsl/install)), x64, **WSL 2.5.0 or newer** (for `wsl --manage --resize`, [disk space](https://learn.microsoft.com/en-us/windows/wsl/disk-space); systemd needs only 0.67.6). ARM64 is out of scope.

The app checks `wsl.exe --version` with `WSL_UTF8=1` (**[unverified]** variable), reading version numbers by position, never localized labels. A missing `--version` means too old. The kernel is read inside the distribution with `uname -r`.

Only `wsl --install --no-distribution` is elevated ([install](https://learn.microsoft.com/en-us/windows/wsl/install), [commands](https://learn.microsoft.com/en-us/windows/wsl/basic-commands)). Import runs as the signed-in user: distributions are per Windows user, so importing from an elevated prompt under another admin account would put it in the wrong profile.

| State | Detection | Message |
|---|---|---|
| WSL not installed | `wsl --status` fails | "Floq needs the Windows Subsystem for Linux. Windows will ask for permission, then you restart." Button: Install |
| Standard user | UAC prompt is declined or fails | "An administrator must approve this once. Ask your IT team to run: wsl --install --no-distribution" |
| Restart pending | flag written with the boot time, WSL still not ready, boot time unchanged | "Restart Windows to finish. Floq continues afterwards." |
| WSL too old | version below 2.5.0 | "Update WSL." Runs `wsl --update`, offering `--web-download` if the Store is blocked. |
| Virtualization off or Virtual Machine Platform missing | error `0x80370102` ([troubleshooting](https://learn.microsoft.com/en-us/windows/wsl/troubleshooting)) | "Turn on virtualization in your PC's firmware (BIOS/UEFI), and the Virtual Machine Platform feature." Link to the article. In a VM: nested virtualization. |
| Blocked by policy | install or launch refused; Intune [`AllowWSL`](https://learn.microsoft.com/en-us/windows/wsl/intune). Exact error codes **[unverified]** | "Your organization disabled WSL. Ask IT to allow it, or connect Floq to a server." |
| `localhostForwarding=false` | healthy inside, unreachable from Windows | "Your .wslconfig disables localhost forwarding. Floq needs it." Floq never edits `.wslconfig`. |
| Low disk | under 15 GB free on the chosen drive | "Floq needs 15 GB free." Offer another drive. |

Every state keeps "Connect to a server" available and shows the raw error in a details panel. Without network, a machine that lacks WSL cannot be set up: Floq does not bundle the WSL package (about 370 MB).

## 4. Lifecycle

- **Install:** verify hash, `wsl --import floq-data <dir> data.tar.gz --version 2` (tiny rootfs), `wsl --import floq-sys-<base> <dir> floq-base.tar.gz --version 2` ([import](https://learn.microsoft.com/en-us/windows/wsl/use-custom-distro)), apply payload, start, health check, then the app opens signed in as the local owner (section 6a). Import failure: unregister the partial `sys`; never touch `data`.
- **Keeping it alive:** systemd services do **not** keep a WSL instance alive ([systemd](https://learn.microsoft.com/en-us/windows/wsl/systemd)); idle distributions stop after 15 s by default ([`instanceIdleTimeout`](https://learn.microsoft.com/en-us/windows/wsl/wsl-config), a global setting we do not change). The app starts one hidden, detached `wsl.exe` holder process per distribution. That a detached holder survives app exit is **[unverified]**.
- **Closing Floq:** setting "Keep the runtime running after Floq closes", **off** by default (low RAM; this differs from the Docker stack today). Its text says: "Scheduled tasks only run while the runtime is running. With this off, they do not run while Floq is closed." If agents are working at close: "N agents are still working. Keep running until they finish?" Yes keeps the holders until the runtime reports no working agent, then stops; No stops now. With none working, stop the runtime and both distributions. The count comes from a new runtime endpoint, and the holder itself watches it, so no app process is needed. Stopping is the **Stop** step below.
- **Start with the app:** probe, start holders, health check. After a Windows restart the existing autostart entry brings it back; with "keep running" off it runs only while Floq is open. How the runtime treats schedules missed during long downtime is **[unverified]**.
- **Stop:** `systemctl stop`, kill holders, `wsl --terminate` both. Never `wsl --shutdown` automatically: it stops the user's other distributions.
- **Sleep and resume:** on a wall-clock jump, probe; restart our units, then terminate and restart our distributions if still unhealthy.
- **Crash:** systemd restarts units; the app restarts holders with backoff and stops after 5 tries with the log. A distribution mounted read-only gets the documented [`e2fsck` repair](https://learn.microsoft.com/en-us/windows/wsl/disk-space), which needs admin and `--shutdown`, so show instructions.
- **Payload update:** `floq-payload apply` (section 5b): unpack beside the old one, stop, `pg_dump`, flip symlink, start, health check within 120 s. On failure flip back and restore the dump.
- **Base update:** import `floq-sys-<new>` next to the old one, `pg_dump`, stop old, start new on the same data, health check, then unregister old. On failure start the old one again. A storage format change (such as a PostgreSQL major version) is one-way and needs its own release step with a copy.
- **Uninstall:** `NSIS_HOOK_PREUNINSTALL`, skipped during upgrades (existing marker). Ask "Keep your Floq projects and agent data?" default **keep**; silent uninstall keeps. Keep: unregister `sys` only; `data` and the key file remain and a reinstall finds them. Delete: `wsl --unregister` both, then the folder.
- **Port:** before start, bind-test `127.0.0.1:8787`. First install picks a free port if busy and persists it. Later conflicts show which process holds it. All WSL distributions share one network namespace (**[unverified]**), so another distribution can also take it.
- **Identity:** before asking for a session, the app challenges `/healthz` with a nonce and expects an HMAC with an instance secret, so another local account squatting the port is rejected.

## 5. Storage

**Location.** `%LOCALAPPDATA%\\FloqRuntime\\{sys-<base>,data}`, choosable at first run. Not inside `%LOCALAPPDATA%\\Floq` (the install folder) nor the Tauri app data folder, so the uninstaller's "delete app data" cannot remove a registered disk.

**Two distributions.** `floq-data` bind-mounts its data directory under `/mnt/wsl`, and `floq-sys` uses it from there. Same kernel, native ext4, and no admin ([`wsl --mount`](https://learn.microsoft.com/en-us/windows/wsl/wsl2-mount-disk) of a second VHDX would need admin every boot, so it is rejected). Cross-distribution bind mounts under `/mnt/wsl` are **[unverified]**: spike S1. Fallback if they fail: one distribution, payload updates as above, and base updates copy data with `wsl -d old tar -c | wsl -d new tar -x` (needs double the space).

**Growth.** VHDX files grow on demand and do not shrink by themselves; default maximum 1 TB ([disk space](https://learn.microsoft.com/en-us/windows/wsl/disk-space)). Cap `floq-data` with `wsl --manage floq-data --resize` to a user setting (default: the smaller of 100 GB and 60% of free space). Do not mark it sparse ([troubleshooting](https://learn.microsoft.com/en-us/windows/wsl/troubleshooting) lists a sparse-disk failure). Offer "Reclaim space" as guided manual steps (`fstrim`, stop WSL, `diskpart` compact, admin; **[unverified]**).

**Low space.** `df` inside WSL reports the virtual size, not the host drive. The app pushes host free space into the distribution: warn under 10 GB, refuse new sessions under 5 GB, stop the runtime cleanly under 2 GB.

**Interface for the storage layer.** The runtime already consumes one thing: a POSIX directory at `FLOQ_SHARD_ROOT`. Keep it that way. A backend is `floq-storage.target` plus one script:

```
floq-storage probe|format|start|stop|status|check   # JSON on stdout, exit 0 = ok
```

`probe` returns `{backend, supported, reason}`; `status` returns `{mounted, totalBytes, freeBytes}`. Nothing else in the desktop code knows which backend runs. `local` is the only backend: a directory in `floq-data`, with gocryptfs on top as today. PostgreSQL uses ext4 too.

**Limits and cleanup**, agreed with the local storage design (`docs/design/local-storage.md`, commit `dad5f0a5`); all values are first proposals, not measured:

- Disk thresholds are the Windows host ones above. The data VHDX stays non-sparse, capped at the smaller of 100 GB and 60% of free space, separate from the system disk.
- Project budget: warn at 4 GiB, refuse new sessions at 5 GiB. It is a runtime admission check, because gocryptfs backing names do not map project boundaries.
- Per-user quota (ext4: warn 16 GiB, refuse new sessions 20 GiB, hard 24 GiB) is for **servers**. The desktop has one owner, so it would cap the whole installation below the VHDX limit; on the desktop the VHDX cap is the per-user limit.
- Cleanup reuses Storage Sense's bounded scans and active-session guards: expired runtime temporaries and regenerable per-user build and package caches. Package caches stay private per user; tool and browser binaries ship once, read-only, in the base. Artifacts, uploads, browser profiles, project data and uncommitted or unpushed work are never removed; **worktree cleanup needs a new unpushed-commit guard first**.
- gocryptfs runs without `-sharedstorage` (it disables stat caching and hard links). Its memory per home is not measured; section 9 gets the figure from `smaps_rollup`.

## 5a. Interface: `floq-storage`

For the Rust side (tasks 8 and 9). Call it as root inside `floq-sys`: `wsl -d floq-sys-<base> -u root --exec floq-storage <command>`. It prints **one JSON object on stdout**, always with `backend`. Exit 0 = ok, 1 = not ok, 2 = usage. Errors are `{"backend","error":{"code","message"}}`. No stdin, no daemon. Allow 30 s.

| Command | Success | Notes |
|---|---|---|
| `probe` | `{supported, reason}` | exit 1 when unsupported, with the reason |
| `format` | `{formatted:true, changed}` | creates the directory; never removes anything |
| `start` | `{started:true}` | `error.code` `not-formatted` when the directory is missing |
| `stop` | `{stopped:true}` | nothing to tear down |
| `status` | `{mounted, totalBytes, freeBytes}` | bytes are `null` when not mounted |
| `check` | `{ok, level, freeBytes, hostFreeBytes, quota:"off", problems}` | `level`: `ok`, `warning` (under 10 GiB), `refuse` (under 5 GiB), `critical` (under 2 GiB), `unknown`. Exit 1 for `refuse`, `critical` or a missing directory |
| `host-space <bytes>` | `{recorded:true}` | writes `/run/floq/host-disk-space.json` |

The system runs `format` and `start` itself (`floq-storage.service`). The app's part is **`host-space` with the Windows drive's free bytes, at start and at least every 4 minutes**: readings older than 5 minutes are ignored. The guest stamps the time, so clock drift after sleep does not discard readings. There is no per-user quota and no project limit on the desktop (`local-storage.md`).

## 5b. Interface: `floq-payload`

Same calling rules: root, one JSON object on stdout, progress text on stderr. Errors are `{"error":{"code","message"}}`. The automount is off, so **the payload travels on stdin**.

| Command | stdin | Success | Time limit |
|---|---|---|---|
| `status` | | `{current, previous, pending, restoring, backups}`; `restoring` is the name of the copy an unfinished restore is loading, or `null`; `current` and `previous` are `{version, path}` or `null`; `pending` is `{phase, from, to}` or `null` | 30 s |
| `apply --sha256 <64 hex> [--health-timeout <s>]` | the `.tar.gz`, at most 512 MiB | `{changed:true, current, previous, backup}`, or `{changed:false, current}` for the version already installed | 45 min |
| `recover [--health-timeout <s>]` | | `{recovered:"nothing"\|"committed"\|"unchanged"\|"rolled-back"\|"restored", current}` | 30 min |
| `backup` | | `{backup:{name, sha256, bytes}}` | 15 min |
| `restore <name>` | | `{restored:name}` | 30 min |

`recover --boot` is for the runtime unit only. The time limits are upper bounds for a large database (each dump or load is cut off at 10 minutes; the health check waits 120 s by default), not measurements.

| Exit | Meaning | What the app does |
|---|---|---|
| 0 | done | continue |
| 1 | failed, the previous version and database are as before. Codes: `no-secrets`, `postgres`, `disk-full`, `pending`, `runtime-running`, `no-backup`, `failed` | show the message; retry later |
| 2 | usage | a bug in the caller |
| 3 | `rolled-back`: the new version ran and failed; the previous one is back | keep the old version; do not retry this payload on its own |
| 4 | `rollback-incomplete`, `backup-damaged`, `restore-incomplete`, `database-missing` or `corrupt-state` | call `recover`; if it fails again show the message and the log; `restore <name>` with another copy also ends an unfinished restore. Never delete `data` or the backups |
| 5 | payload refused, nothing changed: `hash-mismatch`, `too-large`, `unsafe-archive`, `bad-payload`, `needs-base` | download again, or for `needs-base` update the base |
| 6 | `busy`: another one is running | wait and ask `status` |

Order for `apply`: `floq-secrets` first (it starts the runtime), then `apply`. **If `apply` is killed or its exit code is lost, call `recover`** before using the runtime. For a base update (task 10): stop the runtime in the old system, `backup`, stop the old system, start the new one; on failure stop the new one and, in the old one, `restore <name>` before `floq-secrets`.

**Who vouches for a payload.** `floq-payload` does **not** verify a publisher's signature. `--sha256` only proves that the bytes are the ones the caller meant. The app must take that hash from something a signature covers: the hash compiled into the app binary at release (section 6), which the Tauri updater's signature verifies before installing. It must never take it from the downloaded payload, from a file beside it, or from an unsigned feed.

**Restoring.** Every restore, manual or part of a rollback, first writes `restore-pending.json` next to the copies on the **data** disk and removes it only when the copy is fully loaded. While it exists, the runtime does not start (`recover --boot` finishes the restore from the same copy, and fails if it cannot), whichever system boots. The database is created once: if it is later missing, `floq-postgres` does not create an empty one and `recover --boot` refuses with `database-missing`.

**Payload format 1.** A gzip tar with only plain files and directories, relative paths: `manifest.json` (`{"format":1,"version":"x.y.z"}`), `package.json` (same version), `dist/`, `prisma/`, `prisma.config.ts`. No `node_modules`: its `dependencies` must equal the base's, else `needs-base`.

**How an update stays safe.** Versions live in `/opt/floq/app/<version>`; `current` is a symlink (at first to the base's `/app`). In order: read stdin into a private copy and check its hash; unpack and validate; stop the runtime; `pg_dump` into `/var/lib/floq/backups` (on the data disk) and read it back; record "switched"; flip the link; start; health check; commit. The journal (`journal.json`) makes each step recoverable: before the commit, recovery **restores the database copy and the previous version**; after it, recovery only tidies up. The runtime unit runs `recover --boot` before every start, so a half-done update never runs. A copy whose hash changed is never used to replace the database. Kept after a success: the current and previous versions and the two newest copies of each kind.

Limits: only the database is rolled back, not other files a new version might rewrite under `/var/lib/floq`. Anything written to a new version that never passed its health check, or before an interrupted update was committed, is lost in the rollback. The scripts themselves and the helper scripts in `/usr/local/bin` belong to the base, not the payload (different from section 2), so an update cannot break the updater.

## 6. Security

- **Loopback only.** `FLOQ_HOST=127.0.0.1`; NAT mode [forwards localhost binds](https://learn.microsoft.com/en-us/windows/wsl/wsl-config) to Windows. Check with `netstat` in NAT and [mirrored](https://learn.microsoft.com/en-us/windows/wsl/networking) modes that nothing listens on a LAN address (**[unverified]**).
- **Secrets.** There is **no database password**: PostgreSQL identifies the caller on the Unix socket (peer authentication maps `root` to the role `floq`), so the app sends no `DATABASE_URL` and runs `pg_dump` inside the distribution as the `postgres` user. The app generates `BETTER_AUTH_SECRET`, `FLOQ_ENCRYPTION_KEY` and the per-install secret with the current CSPRNG code and stores them **DPAPI-protected** in `%LOCALAPPDATA%\\FloqRuntime\\secrets.bin`. At each start they go by **stdin** (never argv or environment) to `floq-secrets`, which writes `/run/floq/env` and `/run/floq/local-secret` (tmpfs, root 0600) and restarts `floq-runtime`. It accepts `BETTER_AUTH_SECRET`, `FLOQ_ENCRYPTION_KEY`, and optionally `FLOQ_LOCAL_SECRET` and `FLOQ_PORT`; anything else is refused. A copied data VHDX is then useless without the Windows login. **Caveat:** tmpfs and process memory can be swapped to WSL's swap disk on the Windows drive, so "never written to disk" covers the files Floq writes, not swap. Floq does not edit `.wslconfig`, where swap is configured. Because losing the Windows profile loses the data, offer "Export recovery key".
- **Windows files.** `wsl.conf`: `[automount] enabled=false, mountFsTab=false`; `[interop] enabled=false, appendWindowsPath=false` ([wsl-config](https://learn.microsoft.com/en-us/windows/wsl/wsl-config)). These are **not a boundary against root**, which can mount drives again (**[unverified]**). The boundary for agents stays the sandbox: unprivileged uid, no `/mnt`, private `/run`, plus the syscall filter from section 1.
- **Trust limit, stated to users:** any process of the same Windows user can run `wsl -d floq-sys-<base> -u root`. Floq protects the computer from agents, not the runtime from its owner's account.
- **Verification before import.** The release workflow builds the base and payload first and compiles their SHA-256 into the app. The app hashes a private copy and imports that copy. Downloads are checked against the same compiled hash, so no second signing key is needed. The slim installer is covered by the existing updater signature.
- **Licences:** distributing the CLIs and a Debian rootfs inside an installer is redistribution; the public image already does it, but the terms of the proprietary CLIs should be checked (**[unverified]**).

## 6a. Local mode: no account

Decided 2026-12-24: on this computer there is no sign-up, email, password, administrator setup or one-time token. Server mode keeps accounts as today. Read from the code on this branch; nothing below has been run.

### Identity

At first start in local mode the runtime creates one owner: fixed id `00000000-0000-4000-8000-000000000001`, name "You", email `owner@floq.invalid` (the column is required; [`.invalid`](https://www.rfc-editor.org/rfc/rfc2606) can never be delivered to), `emailVerified` true, `admin` in `collaboration.user_roles`, no `credential` account row. The personal organization is created by the existing `ensurePersonal`.

**Smallest change to better-auth:** keep it, and have the runtime create a session for that owner (`(await auth.$context).internalAdapter.createSession`), returned as a bearer token. `userFor`, WebSocket revalidation and every `/v1` route stay as they are. Local mode sets `session.expiresIn` to 1 hour and `updateAge` to 5 minutes, otherwise the 7 day sliding refresh applies. The hour is **sliding**: a session expires after 1 hour of inactivity, not 1 hour after sign-in, and the app's open `/v1/events` socket (revalidated every 30 s) keeps it alive. `better-auth` 1.7.18 accepts such a token as a bearer on `/v1` and WebSockets (tested in `runtime/test/localMode.test.mts`).

### Proving the caller is the app

The per-install secret of section 6 reaches the runtime as `/run/floq/local-secret` (root 0600, outside every sandbox). It is never sent over the network, put in a URL, argument or log.

1. `GET /v1/local/challenge` returns a single-use nonce, valid 30 s.
2. The app's **Rust** side posts `/v1/local/session` with `HMAC(secret, "floq-session-v1" | nonce)` and gets the token. The webview receives only the token, holds it in memory and asks again when it expires.
3. The `/healthz` challenge (section 4) runs first and uses the label `floq-health-v1`, so its answer cannot be replayed as a session proof.

Wire format (`runtime/src/localMode.ts`). The HMAC key is the text of the secret file without trailing whitespace (at least 32 bytes, file mode 0600). A proof is HMAC-SHA256 over the label and its parts joined with `|`, as 64 lowercase hex characters. Every request carries `Host: 127.0.0.1:<port>` (or `localhost:<port>`); the Rust side sends no `Origin`.

```text
GET /healthz?nonce=<app nonce: 16-128 characters of A-Z a-z 0-9 _ ->
200 {"ok":true,"proof":"<HMAC(secret, "floq-health-v1|<app nonce>")>"}
400 {"error":{"code":"invalid_nonce",...}}            (without ?nonce the reply is {"ok":true})

GET /v1/local/challenge
200 {"nonce":"<runtime nonce, opaque>"}               (valid 30 s, one session)

POST /v1/local/session
{"nonce":"<runtime nonce>","proof":"<HMAC(secret, "floq-session-v1|<runtime nonce>")>"}
200 {"token":"<bearer token>","expiresAt":"<ISO 8601>","sessionId":"<id of this session>"}
401 {"error":{"code":"unauthorized",...}}

POST /v1/vault/unlock                                 (Authorization: Bearer <token>)
{"nonce":"<fresh runtime nonce>","proof":"<HMAC(secret, "floq-vault-v1|<runtime nonce>|<sessionId>")>"}
200 {"unlockToken":"...","expiresAt":"<ISO 8601>"}   (5 minutes, this session only)
403 {"error":{"code":"invalid_proof",...}}
400 {"error":{"code":"password_not_accepted",...}}   (a body with "password")
429                                                   (5 attempts a minute)
```

**The session id** is returned with the token by `/v1/local/session`. It is not a credential: without the token it opens nothing and without the secret nothing can be signed for it. Rust keeps the id of the session it obtained and signs only that one; it never takes a session id from the webview. So the vault command takes no argument that the webview chooses: Rust fetches the nonce, shows the Windows prompt, signs, and either posts the unlock itself or hands the webview the `nonce` and `proof`, which work once and only for its own session. A nonce serves one session or one unlock, never both.

```text
GET /v1/working-agents                                (Authorization: Bearer <token>)
200 {"working": 2, "clients": 1}  or  {"working": "unknown", "clients": 1}
```

`clients` is the number of open app connections of the user. The monitor process stops the runtime after five checks in a row, one a minute, that report 0 working agents and 0 clients.

`working` counts the user's live agents that are working, at a permission prompt, or have an approval request open; idle and sleeping agents and plain shells do not count. It is `"unknown"`, never 0, when it cannot be told (unreadable state, or an agent interrupted by the last shutdown is still being resumed). The close dialog and the idle stop must treat `"unknown"` as "agents may be working". A holder that outlives the app signs in with the secret like the app does.

The app must use a fresh random nonce for each health check and compare the proof before it sends anything else.

Request checks in local mode, applied to everything except the agents' `/internal` routes:

- **Origin:** the Tauri origins only. Drop `http://localhost:1420` from the list outside development builds.
- **Host:** must be `127.0.0.1:<port>` or `localhost:<port>`, against DNS rebinding. **There is no Host check today**; it is new work.
- `/api/auth/*`, `/v1/setup/*` and `/v1/organization-invitations/register` answer 404.

Agents in sandboxes can reach the port (that is how `floq` works) but cannot read the secret; their per-session token is still all they have. A browser opening `http://127.0.0.1:8787` has no secret and gets nothing but `/healthz`, the public helper script and routes that carry their own token (downloads, `/dav`, plugin webhooks).

**What this does not stop:** a program running as the same Windows user can decrypt the DPAPI file ([it is bound to the logon](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata)) or enter the distribution as root. It stops other Windows accounts, web pages and sandboxed agents.

### Impossible to enable on a server

`FLOQ_LOCAL_MODE=1` is set only by the desktop's unit. The runtime **refuses to start** if it is combined with: a `FLOQ_HOST` other than `127.0.0.1` (the default is `0.0.0.0`; not `::1`, which agents calling `127.0.0.1` would not reach), a shard driver that does not resolve to `linux` (agents without the sandbox could read the secret; development only: `FLOQ_LOCAL_ALLOW_UNSANDBOXED=1`, logged as a warning), a `BETTER_AUTH_URL` that is not loopback HTTP, `FLOQ_PUBLIC_URL`, `FLOQ_TRUST_PROXY=true`, `FLOQ_ALLOW_SIGNUP=1`, `FLOQ_BOOTSTRAP_ADMIN_EMAIL`, any user row other than the local owner, or a missing secret file. The reverse is refused too: server mode on a database containing the local owner. Each case has a test, including the server compose file with the flag added.

### Actions that asked for the password

Today only reading a vault value does (`vaultUnlock.ts`, `/v1/vault/unlock`). Vault export and import routes are being added on branch `floq/2b133357-4c81-4d88-bf35-92cbe66a90f3` and use `VaultUnlock.require`, so the unlock proof below covers them.

In local mode the app asks Windows to verify the person with Windows Hello (PIN, face or fingerprint) through [`IUserConsentVerifierInterop`](https://learn.microsoft.com/en-us/windows/win32/api/userconsentverifierinterop/nf-userconsentverifierinterop-iuserconsentverifierinterop-requestverificationforwindowasync), the desktop form of [`UserConsentVerifier`](https://learn.microsoft.com/en-us/uwp/api/windows.security.credentials.ui.userconsentverifier). It is a Rust command using the `windows` crate Tauri already depends on; reliability inside the Tauri window is **[unverified]**. Only after success does Rust sign `HMAC(secret, "floq-vault-v1" | nonce | session id)`, which `/v1/vault/unlock` accepts instead of a password for the usual 5 minutes. A compromised webview therefore cannot skip the prompt.

When Hello is not set up or not available (`NotConfiguredForUser`, `DeviceNotPresent`, some remote sessions): a native confirmation dialog, not drawn by the webview, saying that setting up a Windows PIN adds protection. **It does not protect against anyone who uses your unlocked Windows session.** Asking for the Windows password instead is rejected: validating it is unreliable for Microsoft and passwordless accounts (**[unverified]**) and would have Floq handle the password.

Approvals still need a click in the app.

### Every place that expects an email, password or admin role

| Place | Local mode |
|---|---|
| `auth.ts` (email and password, reserved email hook) | routes off; sessions only from the app |
| `index.ts`, `setupToken.ts`, `bootstrapRegistration.ts`, `/v1/setup/*` | not used; replaced by owner creation |
| `invitationRegistration.ts`, invitation routes and accept or decline in `organizations.ts` (verified email) | 404, hidden in the UI |
| `settings.ts` git email falls back to the account email | **skip the owner's `.invalid` email and name "You"**, or commits carry the placeholders; use the GitHub identity or leave unset |
| `admin.ts` roles, `requireAdmin` (plugins, admin routes) | owner is admin; user management hidden |
| `server.ts` `passwordMatches`, `/v1/vault/unlock` | HMAC proof as above |
| `server.ts` task presence name (name or email) | name is "You" |
| sign out (puts agents to sleep) | removed |
| `src/lib/runtime/store.tsx` (a connection requires `user.email`, token stored) | a local connection kind; token not persisted |
| `login-screen.tsx`, `schemas.ts`, `local-runtime-onboarding.tsx` | local path goes straight in; no forms |
| `account-section.tsx`, `user-card.tsx`, `users-section.tsx`, `members-table.tsx`, `invitations-panel.tsx`, `settings-index.ts` | hide password, sign out, members, invitations |
| `view-secret-dialog.tsx`, `client.unlockVault` | Windows prompt instead of the password field |
| `local-runtime.ts`, `local_runtime.rs` (admin email, setup token) | deleted |

The runtime advertises a `local-mode` capability so the UI decides from the server, not from the URL.

### Connecting to a server later

The app keeps the local connection and any server connection side by side and switches between them. A server asks for its own account as today. Nothing is copied or shared: the local secret is only ever used against the verified local runtime, and local data stays in `floq-data`.

## 7. macOS and Linux desktop

Not built now. The design leaves: a Rust trait `RuntimeHost { probe, install, start, stop, update, remove, logs, exec }` with `WslHost` as the only implementation; the same Dockerfile can produce an arm64 rootfs for a macOS VM (Virtualization framework); Linux could run the rootfs under `systemd-nspawn`, which needs root. Until then those desktop builds report "local runtime not available" and connect to servers. With Docker removed they lose today's local option.

## 8. What is removed, and servers

Removed: the Docker and Podman engine code and embedded compose/seccomp in `local_runtime.rs`, `runtime/docker-compose.local.yml`, `runtime/test/localRuntimeCompose.test.mts`, `DOCKER_INSTALL_URL`, the `missing_docker` phase and its texts. `docs/local-runtime.md` is rewritten.

Kept: `runtime/Dockerfile` `runtime` target, `runtime/docker-compose.yml`, the GHCR publish job, Docker self-update. Servers keep the same application and `local` storage. Nothing depends on the current VPS. No migration of old volumes. No tag, push or publish until the storage and bundled-runtime work are both complete (the user's rule; with 3FS dropped, only the user can restate it).

## 9. Memory budget

Low RAM is the priority. Only two numbers below are measurements; the rest are **targets** that spike runs and real machines must confirm.

### The WSL virtual machine

- Defaults: the VM may use **50% of Windows RAM**, swap 25%, and `autoMemoryReclaim` is `dropCache` ([wsl-config](https://learn.microsoft.com/en-us/windows/wsl/wsl-config)).
- `memory`, `swap` and `autoMemoryReclaim` in `.wslconfig` apply to **all of the user's distributions**. Floq never writes them. Settings may explain how, and say that the limit also affects Docker Desktop and any other distribution.
- Floq limits only itself, with cgroup v2 limits on its own units (`CONFIG_MEMCG=y` in the [kernel config](https://github.com/microsoft/WSL2-Linux-Kernel/blob/linux-msft-wsl-6.18.58.1/arch/x86/configs/config-wsl); that the WSL boot setup delegates the memory controller to systemd is **[unverified]**): `MemoryHigh` on the services and on an `agents` slice, so a build is throttled and reclaimed before it pushes the VM into swap. Agents also keep the existing higher OOM score.
- Memory returns to Windows when pages are freed and the VM reclaims cache, and fully only when the VM stops (`vmIdleTimeout`, 60 s by default, after the last distribution idles). With another distribution running, the VM stays. How much returns is **[unverified]**: the spike records it.

### Budget

| Component | Idle target | Setting | Basis |
|---|---|---|---|
| Guest kernel, systemd, journald | 250 MB | `journald RuntimeMaxUse=32M`, masked units | target |
| PostgreSQL | 120 MB | `shared_buffers=64MB`, `max_connections=30` (runtime pool is 10), `work_mem=4MB`, `maintenance_work_mem=32MB`, `jit=off`, `max_parallel_workers_per_gather=0`, `autovacuum_max_workers=1` ([defaults](https://www.postgresql.org/docs/17/runtime-config-resource.html): 128MB, 100) | target |
| Runtime (Node) | 300 MB | | target |
| Local embeddings | 0 (not loaded) | **on** by default: loaded at first use, unloaded after an idle period; memory search is full text while the model is not loaded. Unload is new work (RAM agent) | about +620 MB RSS while loaded, from the measurement noted in `runtime/src/embeddings.ts` |
| **Idle total** | **about 0.7 GB** | | |

### Per agent

One sample from a running Claude Code session inside today's runtime (2026-12-24, proportional set size): **CLI 160 MB, its three MCP servers about 155 MB, total about 320 MB**. Budget **0.5 GB per awake agent**, plus about 0.5 GB while the shared browser runs (**[unverified]**), plus whatever builds use (often gigabytes).

Two changes will lower this, and the figure stays at 0.5 GB until they are measured (RAM agent): the browser tool becomes **one MCP server served by the runtime**, shared by all agents, instead of a process per agent (the sample's Playwright MCP and `floq-browser-mcp`, about 75 MB together), and the TradingView MCP server (about 80 MB of the sample) is going away.

- Desktop sets `FLOQ_SESSION_IDLE_TIMEOUT_MS=300000` (the server compose value), so idle agents sleep and free their processes. The default is 0, never.
- **Admission is by free memory, never by a fixed count.** Start or wake an agent only if `MemAvailable` in the VM covers the per-agent estimate (0.5 GB until measured) plus a 0.25 GB reserve; the estimate should follow the measured size of running agents. Otherwise first put the longest-idle agents to sleep, then queue the start and say why. Pressure (`/proc/pressure/memory`, `CONFIG_PSI=y`) also holds new starts. `FLOQ_MAX_SESSIONS` (default 256) stays only as a runaway guard.
- The browser keeps its existing idle timer; desktop uses a short one.

#### Wire format (runtime)

- `FLOQ_MEMORY_ADMISSION`: on by default in local mode, off on servers. Off, nothing is read, queued or put to sleep.
- `GET /v1/capacity` returns `{ "agents": number | "unknown", "waiting": [{ "id": string, "position": number }] }`. `agents` is how many more fit now, capped by `FLOQ_MAX_SESSIONS`; `"unknown"` when memory cannot be read or admission is off. `waiting` lists only the caller's queued sessions, positions counted over the whole queue from 1.
- A queued create or resume answers with the normal session object: `state: "sleeping"`, `sleepReason: "waiting-for-memory"`. It starts by itself; the client must not retry. `POST /v1/sessions/:id/sleep` or deleting the session takes it out of the queue. A start that fails later gets `sleepReason: "start-failed"` and a notification. An agent put to sleep to make room has `sleepReason: "memory-pressure"`.
- A start that a restart interrupted between its claim and its process has `state: "sleeping"`, `sleepReason: "start-interrupted"` (the row keeps its first prompt). Only a person's resume (`POST /v1/sessions/:id/resume`) starts it, and sends that prompt, which may already have run; `POST /v1/sessions/:id/sleep` dismisses it and deletes the prompt. Boot resume and agent messages do not replay it.
- A row left queued by an earlier run with admission on is still restored and started when admission is off, without memory checks.
- Recruit and orchestrator spawn answer `state: "queued"` with a `note`.
- A full queue (64) answers 429.
- An automatic sleep (memory, critical disk with admission on) is decided by one rule, asked when the agent is picked and again right before its process is stopped, with no await between: not a login or terminal, not still starting, not waiting for a usage limit, an approval, a decision or a question, and idle by its transcript or its screen. A quiet terminal alone is not enough, so opencode and antigravity are never put to sleep this way, nor is a Claude or Codex agent before its transcript exists. Input during the sleep aborts it; input during the last step is typed into the next process, which is started for it. A person's own sleep is unchanged. With admission off, the disk path behaves as before, plus the approval and decision protection.
- An agent woken by a message is not picked again for 5 minutes, unless nothing else is eligible and the person asked for the start.
- A cancelled, removed or locked-out start creates no process, also after it left the queue. One transition runs per session at a time, so a provider switch or fresh start that arrives during a launch waits for it; a manual provider switch during a resume or restart still answers 409 `session_busy`. A replacement of a running process is never queued or refused but is counted.
- Memory that cannot be read admits everything, whatever the pressure says. An agent-made start that waited 2 minutes ranks with the person's. A start refused by the awake-subagent limit keeps its place and is tried again.
- A parent must not wait for a queued child: recruit says so, and `check`/`wait` answer at once. A parent slept for memory is woken when its child reports. There is no special "waiting for a child" state: a parent with an open turn is not put to sleep.
- The queue survives a runtime restart: `agent_sessions.queued_at`, `queued_by_user`, `queued_fresh`, `queued_prompt`. The prompt is user content: never logged; cleared when the agent starts (claimed before the launch, so it is delivered at most once; a runtime killed during the launch loses it) and when the start is cancelled or the agent removed. A failed start, or locking the home, takes the agent out of the queue and keeps the prompt for the next manual resume.

### Machine size

With the WSL default the VM gets half of Windows RAM. The counts are arithmetic on the targets above (idle stack 0.7 GB, 0.5 GB per agent, 0.25 GB reserve), **not measurements and not limits**: admission reads free memory at run time.

| Awake agents | 8 GB PC (4 GB VM) | 16 GB PC (8 GB VM) | 32 GB PC (16 GB VM) |
|---|---|---|---|
| No browser, no builds | about 6 | about 14 | about 30 |
| Shared browser running | about 5 | about 13 | about 29 |
| Embeddings loaded | 1 fewer | 1 fewer | 1 fewer |
| One of them running a 2 to 4 GB build | that one and at most 1 more; swaps at 4 GB | about 6 to 10 | about 22 to 26 |

Sleeping agents cost no processes, so a project can hold many more agents than are awake. **16 GB is recommended**; 8 GB works for a handful of agents with builds one at a time. A user can raise the VM size in `.wslconfig`, which affects all their distributions.

### What stops

| Situation | Stops | Stays |
|---|---|---|
| Agent idle 5 min | that agent's processes | session, resumable |
| Browser idle | Chromium, display, MCP relay | runtime |
| Floq open, no agents awake | all agents | idle stack, about 0.7 GB |
| Floq closed (default) | runtime, PostgreSQL, both distributions | files on disk; the VM stops if no other distribution runs |
| Floq closed, "keep running" | nothing but idle agents | as with Floq open |

## 10. Tasks

CI note: [nested virtualization on GitHub runners is not officially supported](https://docs.github.com/en/actions/concepts/runners/github-hosted-runners), so `windows-latest` is **not** assumed to run WSL2. **CI-U** = ubuntu runner with Docker, **CI-W** = windows-latest, **WIN** = a real Windows 11 and a Windows 10 machine. Runners have 14 GB of SSD, so the base is built on CI-U and passed on as an artifact.

| # | Task | Files | Done when / tests |
|---|---|---|---|
| 1 | Spikes. S1 bind mount across distributions, survives restart. S2 detached holder keeps the instance alive after app exit. S3 bwrap, pasta, nft, gocryptfs probes pass in an imported runtime rootfs. S4 localhost forwarding and LAN exposure in both network modes. S5 xz import on WSL 2.5 | `scripts/wsl-spike/` | WIN: written results with versions. A failed S1 switches to the fallback in section 5 |
| 2 | Trim the image (parallel with 1) | `runtime/Dockerfile` | CI-U: image builds, runtime tests pass, embeddings work on CPU, size reported |
| 3 | `wsl` stage, units, env file, secrets loader | `runtime/Dockerfile`, `runtime/wsl/` | CI-U: rootfs boots with systemd in a privileged container, `/healthz` 200; env parity test; no `resolv.conf` |
| 4 | Sandbox hardening parity | `runtime/wsl/floq-runtime.service` | CI-U: agent sandbox cannot open `AF_VSOCK` or `AF_ALG`; capabilities equal the compose list |
| 5 | Storage contract, `local` backend | `runtime/wsl/floq-storage` | CI-U: JSON contract tests |
| 6 | Payload layout, apply and rollback (parallel with 7) | `runtime/wsl/floq-payload` | CI-U: update, forced health failure, rollback with migration |
| 7 | Healthz challenge, and a working-agent count for close and idle stop | `runtime/src/server.ts`, test | CI-U: right and wrong HMAC; count is right with busy, idle and sleeping agents |
| 7a | Local owner, app session, Host check, startup refusals (section 6a) | `runtime/src/auth.ts`, `server.ts`, `config.ts`, `index.ts`, `settings.ts`, new `localMode.ts` | CI-U: token works on `/v1` and WebSockets and expires in 1 h; wrong, reused or cross-label proof rejected; bad Host and Origin rejected; each refusal case; auth and setup routes 404; a sandbox cannot read the secret; no `.invalid` in git config; server mode tests unchanged |
| 7b | Vault unlock by app proof | `runtime/src/vaultUnlock.ts`, `server.ts` | CI-U: proof grants 5 minutes, bound to the session; password path unchanged on servers |
| 8 | `RuntimeHost` and `WslHost`: detect, import, start/stop, port, holder, logs, token | `src-tauri/src/local_runtime.rs` split into `local_runtime/` | CI-W: unit tests with a fake `wsl.exe` (UTF-16 and localized output, each row of section 3). WIN: fresh install end to end |
| 9 | DPAPI secrets, hash verification, disk monitor | same folder | CI-W: DPAPI round trip, tampered file rejected, thresholds. WIN: copied VHDX unreadable |
| 9a | Session proof and Windows Hello prompt in Rust | `src-tauri/src/local_runtime/` | CI-W: unit tests with a fake verifier, secret absent from logs and arguments. WIN: Hello present, absent, cancelled, remote session |
| 10 | Base and data update and rollback | same folder | CI-W: state machine tests. WIN: base update, kill mid-update, data intact |
| 11 | UI states and texts | `src/lib/local-runtime.ts`, `local-runtime-onboarding.tsx`, `local-runtime-group.tsx` | CI-U: state tests for every row; WIN: visual check |
| 11a | No-account UI, local and server connections side by side. **Split ownership:** the redesign (session `b9c0b417-4a1e-419f-949e-58b8c18da7c4`, its slice 7, last) does the interface; this design's side does the runtime, the `local-mode` capability, Rust, `login-screen.tsx` and the connection logic in `store.tsx` | Redesign: `user-card.tsx`, account and users sections, `settings-index.ts`, org switcher, first-start screen. This side: `login-screen.tsx`, `store.tsx` (**ask `b9c0b417` before editing it**), Rust, runtime | CI-U: local mode shows no sign-in or account controls; switching to a server asks for its account |
| 12 | Installers: full and slim, hooks, size gate | `tauri.conf.json` plus a full override, `installer-hooks.nsh`, `build-windows.yml` | CI-W: both compile, `check-installer-hooks.mjs` passes, base under 1.9 GB, updater feed points to slim. WIN: install, upgrade, both uninstall choices |
| 13 | Remove Docker path, rewrite docs | section 8 list | No `docker` reference left in desktop code; server compose tests pass |
| 14 | Memory limits and settings from section 9, and the capacity number (how many more agents fit), which the runtime reports as `unknown` when it cannot compute it, never 0 | `runtime/wsl/`, `runtime/src/manager.ts` | CI-U: units carry the limits, admission refuses with a reason; capacity is `unknown`, never 0, when it cannot be computed. WIN: idle and per-agent figures measured and written into section 9 |
| 15 | Real-machine matrix | `docs/local-runtime.md` | WIN: standard user, virtualization off, WSL absent, policy block, sleep/resume, forced power-off, low disk, busy port, second distribution present |

Order: 1 and 2 first; 3 then 4 to 7b in parallel; 9a with 9; 11a with 11; 8, then 9 to 11; 12 and 13; 14 with 8 to 11; 15 last.

## Decisions (2026-12-24)

- 3FS is dropped (confirmed by the user); `local` is the only storage backend.
- Low RAM and many agents come before 3FS.
- Embeddings load at first use and unload when idle; the browser tool is one MCP server served by the runtime.
- Two installers: the full one is what users download, the slim one serves the updater.
- "Keep the runtime running after Floq closes" is off by default.
- Local mode has no user account (section 6a); server mode keeps accounts.

## Appendix: why not 3FS

3FS was dropped on 2026-12-24 (user decision): low RAM and many agents come first, and 3FS adds FoundationDB and several storage services sized for servers (its [default configs](https://github.com/deepseek-ai/3FS/tree/e23f2af4a0c39a4270888737a35a7327a5e59a5d/configs) alone reserve gigabytes of buffers and caches). The prototype work, and the local storage design that replaces it, are on branch `floq/f04d52f1-aa22-4a23-96ec-5e37abc100d6`.

## Handoff

- Status: spikes S1 to S5 done; the archives are built by `build-windows.yml`, which has not run with that job yet.
- Artifact: `docs/design/bundled-desktop-runtime.md`.
- Decisions asked: whether the app downloads the base on first setup (small installer) instead of the full installer of section 2.
- Next role: run `build-windows.yml` manually, then connect the UI to the `local_host_*` commands.
