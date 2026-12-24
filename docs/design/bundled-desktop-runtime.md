# Bundled desktop runtime

Status: design only, nothing implemented. Written 2026-12-24. Claims marked **[unverified]** need a test or a real Windows machine; nothing here was run on Windows or WSL.

## Recommendations

1. Keep the WSL2 starting proposal: a private distribution, no Docker Desktop.
2. Split it in two: a `floq-data` distribution (database, shards, keys' ciphertext) and a replaceable `floq-sys` distribution (base rootfs). Ship the Floq application as a small **payload** on top of the base.
3. Ship the base rootfs **inside** a full installer. The updater uses a slim installer that carries only the payload.
4. Supervise with systemd. Elevate only to install WSL itself.
5. 3FS behind a mounted-directory interface, inline over TCP. No custom kernel.
6. Do the spikes in task 1 before anything else: two assumptions can change the design.

Why WSL2 holds up: the runtime needs FUSE, TUN, user and network namespaces and nftables, and the stock WSL kernel config enables them ([config-wsl](https://github.com/microsoft/WSL2-Linux-Kernel/blob/linux-msft-wsl-6.18.58.1/arch/x86/configs/config-wsl)). The alternatives are worse: a Hyper-V VM needs Pro editions and admin for every start, and a QEMU VM adds a hypervisor we would have to ship and update.

## 1. Building the root filesystem

`runtime/Dockerfile` stays the single source, so servers and desktop cannot drift. Docker is used to **build**, never on the user's machine.

- New stage `wsl` (`FROM runtime`, built with `--target wsl`, amd64 only) adds: `systemd`, `systemd-sysv`, PostgreSQL 17 from the PGDG apt repository (same major as the server compose; pin package version and key checksum), FoundationDB client and server `.deb` (pin version and sha256), 3FS binaries built by a separate job from a pinned commit (mgmtd, meta, storage, FUSE client, admin CLI; no ClickHouse, no monitor), unit files, `/etc/wsl.conf`, `/etc/wsl-distribution.conf`.
- Export with `docker create` + `docker export` + `gzip -9n`. [Microsoft recommends gzip](https://learn.microsoft.com/en-us/windows/wsl/build-custom-distro) and warns other formats may break older WSL.
- `docker export` keeps files only. Every `ENV`, `WORKDIR` and `CMD` from the Dockerfile (`NODE_ENV`, `FLOQ_*`, `PLAYWRIGHT_BROWSERS_PATH`, `UV_*`) must be written to `/etc/floq/runtime.env` and the unit. A build test compares the image config with that file.
- Follow the [custom distribution rules](https://learn.microsoft.com/en-us/windows/wsl/build-custom-distro): no `resolv.conf`, no password hashes, root is uid 0, mask `systemd-resolved`, `systemd-networkd`, `systemd-tmpfiles-*`, `tmp.mount`, `console-getty`.
- Trim: `libonnxruntime_providers_cuda.so` (272 MB), darwin and win32 binaries of `onnxruntime-node` (about 150 MB), non-Linux `node-pty` prebuilds, the duplicate `opencode` binary (214 MB; hard link). Servers benefit too.

Supervision: systemd ([supported in WSL 0.67.6+](https://learn.microsoft.com/en-us/windows/wsl/systemd)). Units, in order:

| Unit | Role |
|---|---|
| `floq-data.mount` | bind mount of the data distribution's directory |
| `postgresql` | Unix socket only (`listen_addresses=''`), on ext4 |
| `floq-storage.target` | `local`: plain directory. `3fs`: foundationdb, mgmtd, meta, storage, FUSE mount |
| `floq-runtime` | `Requires=` the two above; `Restart=on-failure`; `TasksMax=4096` |

The runtime runs `prisma` migrations as it does today; that they work over a Unix socket URL is **[unverified]**.

**Gap that leaving Docker opens.** Today the container gets a capability bounding set and [a seccomp profile](../../runtime/seccomp-floq.json) that blocks `AF_ALG` and `AF_VSOCK` sockets; agent sandboxes inherit both, and `shard.ts` adds no seccomp of its own. In WSL, vsock is how a guest reaches the host. `floq-runtime.service` must therefore set the same `CapabilityBoundingSet=` as the compose file, `RestrictAddressFamilies=` and a `SystemCallFilter=` equivalent to the profile, and a test must show an agent cannot open a vsock socket.

## 2. Delivery and size

Measured on 2026-12-24 from the public registry (`ghcr.io/floqless/floq-runtime:1.0.104`, amd64): **1.81 GB** compressed (sum of manifest layer sizes), **4.39 GB** unpacked (sum of gzip size trailers). The installer today is **11 MB** (release asset).

Estimate for the trimmed WSL rootfs: about 4 GB unpacked, **about 1.65 GB gzip**, about 0.8 GB xz. Method: measured total, minus the trims above, plus an allowance for systemd, PostgreSQL, FoundationDB and 3FS (**[unverified]**, their sizes were not measured). The xz figure applies the xz/gzip ratio of the first 48 MB of the two largest layers (0.38 and 0.55).

| Limit | Value |
|---|---|
| NSIS | about 2 GiB: data block offsets are signed 32-bit ([build.cpp](https://github.com/kichik/nsis/blob/master/Source/build.cpp), inference from source) |
| GitHub release asset | [under 2 GiB each](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases), no total or bandwidth limit |
| Tauri updater | no documented limit found; it holds the download in memory ([updater.md](../updater.md)) |

**Decision.** Two artifacts per tag:

- `Floq_<v>_x64-full-setup.exe`: app, payload and `floq-base-<hash>.tar.gz` as a resource, NSIS `compression: none` (already compressed). This is the download for new users, with no first-run download.
- `Floq_<v>_x64-setup.exe`: app and payload, about 15 MB. The updater feed points here.

**Payload and base.** The base holds the OS, CLIs, browser and `node_modules`; its id is a hash of its inputs (Dockerfile stages, lockfile). The payload holds `dist`, `prisma` and the helper scripts, a few MB, unpacked to `/opt/floq/app/<v>` with a `current` symlink. Most releases change only the payload, so the slim update is complete by itself.

**The one download, and why.** When a release changes the base (CLI bumps, apt packages, dependencies), a slim-updated app downloads the new base from the same release. Putting it in every update would push 1.7 GB through the in-memory updater on each of very frequent releases. The same path covers someone who installed the slim file.

The margin under 2 GiB is about 20%. CI fails the build if the base exceeds 1.9 GB. If it does, or SignPath rejects a file this large (**[unverified]**), ship the base as a separate file next to the installer, picked up by a `NSIS_HOOK_POSTINSTALL` hook. If xz import is verified on the minimum WSL version, switch to xz and the margin stops mattering.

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

- **Install:** verify hash, `wsl --import floq-data <dir> data.tar.gz --version 2` (tiny rootfs), `wsl --import floq-sys-<base> <dir> floq-base.tar.gz --version 2` ([import](https://learn.microsoft.com/en-us/windows/wsl/use-custom-distro)), apply payload, start, health check, administrator setup. Import failure: unregister the partial `sys`; never touch `data`.
- **Keeping it alive:** systemd services do **not** keep a WSL instance alive ([systemd](https://learn.microsoft.com/en-us/windows/wsl/systemd)); idle distributions stop after 15 s by default ([`instanceIdleTimeout`](https://learn.microsoft.com/en-us/windows/wsl/wsl-config), a global setting we do not change). The app starts one hidden, detached `wsl.exe` holder process per distribution. Setting "Keep the runtime running after Floq closes", default on (matches Docker today). That a detached holder survives app exit is **[unverified]**.
- **Start with the app:** probe, start holders, health check. After a Windows restart the existing autostart entry brings it back.
- **Stop:** `systemctl stop`, kill holders, `wsl --terminate` both. Never `wsl --shutdown` automatically: it stops the user's other distributions.
- **Sleep and resume:** on a wall-clock jump, probe; restart our units, then terminate and restart our distributions if still unhealthy. FoundationDB behaviour after a clock jump is **[unverified]**.
- **Crash:** systemd restarts units; the app restarts holders with backoff and stops after 5 tries with the log. A distribution mounted read-only gets the documented [`e2fsck` repair](https://learn.microsoft.com/en-us/windows/wsl/disk-space), which needs admin and `--shutdown`, so show instructions.
- **Payload update:** unpack beside the old one, `pg_dump`, flip symlink, restart, health check within 120 s. On failure flip back and restore the dump if migrations ran.
- **Base update:** import `floq-sys-<new>` next to the old one, `pg_dump`, stop old, start new on the same data, health check, then unregister old. On failure start the old one again. A storage format change (PostgreSQL major, 3FS) is one-way and needs its own release step with a copy.
- **Uninstall:** `NSIS_HOOK_PREUNINSTALL`, skipped during upgrades (existing marker). Ask "Keep your Floq projects and agent data?" default **keep**; silent uninstall keeps. Keep: unregister `sys` only; `data` and the key file remain and a reinstall finds them. Delete: `wsl --unregister` both, then the folder.
- **Port:** before start, bind-test `127.0.0.1:8787`. First install picks a free port if busy and persists it. Later conflicts show which process holds it. All WSL distributions share one network namespace (**[unverified]**), so another distribution can also take it, and the internal FoundationDB and 3FS ports: use uncommon ones.
- **Identity:** before sending credentials or a setup token, the app challenges `/healthz` with a nonce and expects an HMAC with an instance secret, so another local account squatting the port is rejected.

## 5. Storage

**Location.** `%LOCALAPPDATA%\\FloqRuntime\\{sys-<base>,data}`, choosable at first run. Not inside `%LOCALAPPDATA%\\Floq` (the install folder) nor the Tauri app data folder, so the uninstaller's "delete app data" cannot remove a registered disk.

**Two distributions.** `floq-data` bind-mounts its data directory under `/mnt/wsl`, and `floq-sys` uses it from there. Same kernel, native ext4, and no admin ([`wsl --mount`](https://learn.microsoft.com/en-us/windows/wsl/wsl2-mount-disk) of a second VHDX would need admin every boot, so it is rejected). Cross-distribution bind mounts under `/mnt/wsl` are **[unverified]**: spike S1. Fallback if they fail: one distribution, payload updates as above, and base updates copy data with `wsl -d old tar -c | wsl -d new tar -x` (needs double the space).

**Growth.** VHDX files grow on demand and do not shrink by themselves; default maximum 1 TB ([disk space](https://learn.microsoft.com/en-us/windows/wsl/disk-space)). Cap `floq-data` with `wsl --manage floq-data --resize` to a user setting (default: the smaller of 100 GB and 60% of free space). Do not mark it sparse ([troubleshooting](https://learn.microsoft.com/en-us/windows/wsl/troubleshooting) lists a sparse-disk failure). Offer "Reclaim space" as guided manual steps (`fstrim`, stop WSL, `diskpart` compact, admin; **[unverified]**).

**Low space.** `df` inside WSL reports the virtual size, not the host drive. The app pushes host free space into the distribution: warn under 10 GB, refuse new sessions under 5 GB, stop the runtime cleanly under 2 GB.

**Interface for the storage layer.** The runtime already consumes one thing: a POSIX directory at `FLOQ_SHARD_ROOT`. Keep it that way. A backend is `floq-storage.target` plus one script:

```
floq-storage probe|format|start|stop|status|check   # JSON on stdout, exit 0 = ok
```

`probe` returns `{backend, supported, reason, transport}`; `status` returns `{mounted, totalBytes, freeBytes}`. Nothing else in the desktop code knows which backend runs. PostgreSQL and FoundationDB stay on ext4.

**3FS transport.** Desktop uses inline over TCP with one replica, as the prototype validates it. Software RDMA is a later option behind a kernel check, because no released WSL can run it today:

| Kernel tag | InfiniBand | Userspace verbs | RXE | In a WSL release |
|---|---|---|---|---|
| [6.6.114.1](https://github.com/microsoft/WSL2-Linux-Kernel/blob/linux-msft-wsl-6.6.114.1/arch/x86/configs/config-wsl) | m | m | no | 2.7.0 pre-release |
| [6.18.58.1](https://github.com/microsoft/WSL2-Linux-Kernel/blob/linux-msft-wsl-6.18.58.1/arch/x86/configs/config-wsl) | no | no | no | [3.0.5](https://github.com/microsoft/WSL/releases/tag/3.0.5), latest stable |
| [6.18.64.2](https://github.com/microsoft/WSL2-Linux-Kernel/blob/linux-msft-wsl-6.18.64.2/arch/x86/configs/config-wsl) | m | **no** | m | [3.1.0](https://github.com/microsoft/WSL/releases/tag/3.1.0) pre-release |
| [6.18.68.2](https://github.com/microsoft/WSL2-Linux-Kernel/blob/linux-msft-wsl-6.18.68.2/arch/x86/configs/config-wsl) ([release](https://github.com/microsoft/WSL2-Linux-Kernel/releases/tag/linux-msft-wsl-6.18.68.2), 2026-12-18) | m | m | m | none found |

So the RDMA path requires kernel **6.18.68.2 or newer**; the WSL version that will carry it is unknown. Gate: `uname -r` >= 6.18.68.2, then `modprobe rdma_rxe` and `/dev/infiniband/uverbs*` present. The probe decides, not the number: that releases ship the module is **[unverified]**.

**A custom kernel** would mean `kernel=` and `kernelModules=` in [`.wslconfig`](https://learn.microsoft.com/en-us/windows/wsl/wsl-config): it replaces the kernel of **every** distribution of the user, needs `wsl --shutdown`, can be [blocked by policy](https://learn.microsoft.com/en-us/windows/wsl/intune), and makes Floq responsible for kernel security updates. Not done unless the user decides it.

**Open prototype risks:** RAM footprint of 3FS plus FoundationDB inside the default WSL memory limit; gocryptfs (FUSE) on top of 3FS (FUSE) for locks, rename, `mmap` and SQLite.

## 6. Security

- **Loopback only.** `FLOQ_HOST=127.0.0.1`; NAT mode [forwards localhost binds](https://learn.microsoft.com/en-us/windows/wsl/wsl-config) to Windows. Check with `netstat` in NAT and [mirrored](https://learn.microsoft.com/en-us/windows/wsl/networking) modes that nothing listens on a LAN address (**[unverified]**).
- **Secrets.** The app generates the database password, `BETTER_AUTH_SECRET`, `FLOQ_ENCRYPTION_KEY` and the instance secret with the current CSPRNG code and stores them **DPAPI-protected** in `%LOCALAPPDATA%\\FloqRuntime\\secrets.bin`. At each start they go by **stdin** (never argv or environment) into `/run/floq/env` (tmpfs, root 0600). A copied VHDX is then useless without the Windows login. Because losing the Windows profile loses the data, offer "Export recovery key".
- **Windows files.** `wsl.conf`: `[automount] enabled=false, mountFsTab=false`; `[interop] enabled=false, appendWindowsPath=false` ([wsl-config](https://learn.microsoft.com/en-us/windows/wsl/wsl-config)). These are **not a boundary against root**, which can mount drives again (**[unverified]**). The boundary for agents stays the sandbox: unprivileged uid, no `/mnt`, private `/run`, plus the syscall filter from section 1.
- **Trust limit, stated to users:** any process of the same Windows user can run `wsl -d floq-sys-<base> -u root`. Floq protects the computer from agents, not the runtime from its owner's account.
- **Verification before import.** The release workflow builds the base and payload first and compiles their SHA-256 into the app. The app hashes a private copy and imports that copy. Downloads are checked against the same compiled hash, so no second signing key is needed. The slim installer is covered by the existing updater signature.
- **Licences:** distributing the CLIs and a Debian rootfs inside an installer is redistribution; the public image already does it, but the terms of the proprietary CLIs should be checked (**[unverified]**).

## 7. macOS and Linux desktop

Not built now. The design leaves: a Rust trait `RuntimeHost { probe, install, start, stop, update, remove, logs, exec }` with `WslHost` as the only implementation; the same Dockerfile can produce an arm64 rootfs for a macOS VM (Virtualization framework); Linux could run the rootfs under `systemd-nspawn`, which needs root. Until then those desktop builds report "local runtime not available" and connect to servers. With Docker removed they lose today's local option.

## 8. What is removed, and servers

Removed: the Docker and Podman engine code and embedded compose/seccomp in `local_runtime.rs`, `runtime/docker-compose.local.yml`, `runtime/test/localRuntimeCompose.test.mts`, `DOCKER_INSTALL_URL`, the `missing_docker` phase and its texts. `docs/local-runtime.md` is rewritten.

Kept: `runtime/Dockerfile` `runtime` target, `runtime/docker-compose.yml`, the GHCR publish job, Docker self-update. Servers keep the same application and `local` storage until 3FS is ready, then run 3FS services as compose services using the same `floq-storage` contract. Nothing depends on the current VPS. No migration of old volumes. No tag, push or publish until 3FS and the bundled runtime are both complete.

## 9. Tasks

CI note: [nested virtualization on GitHub runners is not officially supported](https://docs.github.com/en/actions/concepts/runners/github-hosted-runners), so `windows-latest` is **not** assumed to run WSL2. **CI-U** = ubuntu runner with Docker, **CI-W** = windows-latest, **WIN** = a real Windows 11 and a Windows 10 machine. Runners have 14 GB of SSD, so the base is built on CI-U and passed on as an artifact.

| # | Task | Files | Done when / tests |
|---|---|---|---|
| 1 | Spikes. S1 bind mount across distributions, survives restart. S2 detached holder keeps the instance alive after app exit. S3 bwrap, pasta, nft, gocryptfs probes pass in an imported runtime rootfs. S4 localhost forwarding and LAN exposure in both network modes. S5 xz import on WSL 2.5 | `scripts/wsl-spike/` | WIN: written results with versions. A failed S1 switches to the fallback in section 5 |
| 2 | Trim the image (parallel with 1) | `runtime/Dockerfile` | CI-U: image builds, runtime tests pass, embeddings work on CPU, size reported |
| 3 | `wsl` stage, units, env file, secrets loader | `runtime/Dockerfile`, `runtime/wsl/` | CI-U: rootfs boots with systemd in a privileged container, `/healthz` 200; env parity test; no `resolv.conf` |
| 4 | Sandbox hardening parity | `runtime/wsl/floq-runtime.service` | CI-U: agent sandbox cannot open `AF_VSOCK` or `AF_ALG`; capabilities equal the compose list |
| 5 | Storage contract, `local` backend (3fs plugs in later) | `runtime/wsl/floq-storage` | CI-U: JSON contract tests |
| 6 | Payload layout, apply and rollback (parallel with 7) | `runtime/wsl/floq-payload` | CI-U: update, forced health failure, rollback with migration |
| 7 | Healthz challenge | `runtime/src/server.ts`, test | CI-U: right and wrong HMAC |
| 8 | `RuntimeHost` and `WslHost`: detect, import, start/stop, port, holder, logs, token | `src-tauri/src/local_runtime.rs` split into `local_runtime/` | CI-W: unit tests with a fake `wsl.exe` (UTF-16 and localized output, each row of section 3). WIN: fresh install end to end |
| 9 | DPAPI secrets, hash verification, disk monitor | same folder | CI-W: DPAPI round trip, tampered file rejected, thresholds. WIN: copied VHDX unreadable |
| 10 | Base and data update and rollback | same folder | CI-W: state machine tests. WIN: base update, kill mid-update, data intact |
| 11 | UI states and texts | `src/lib/local-runtime.ts`, `local-runtime-onboarding.tsx`, `local-runtime-group.tsx` | CI-U: state tests for every row; WIN: visual check |
| 12 | Installers: full and slim, hooks, size gate | `tauri.conf.json` plus a full override, `installer-hooks.nsh`, `build-windows.yml` | CI-W: both compile, `check-installer-hooks.mjs` passes, base under 1.9 GB, updater feed points to slim. WIN: install, upgrade, both uninstall choices |
| 13 | Remove Docker path, rewrite docs | section 8 list | No `docker` reference left in desktop code; server compose tests pass |
| 14 | Real-machine matrix | `docs/local-runtime.md` | WIN: standard user, virtualization off, WSL absent, policy block, sleep/resume, forced power-off, low disk, busy port, second distribution present |

Order: 1 and 2 first; 3 then 4 to 7 in parallel; 8, then 9 to 11; 12 and 13; 14 last.

## Open questions

- Does PostgreSQL stay on ext4? This design says yes; "runtime storage will use 3FS" could be read otherwise.
- Is a second, slim installer acceptable, given that the request was for the runtime to ship inside the desktop version?

## Handoff

- Status: design written; no code changed; spikes S1 to S5 not run.
- Artifact: `docs/design/bundled-desktop-runtime.md`.
- Decisions asked: none.
- Next role: implementer for tasks 2 to 4, plus someone with a real Windows machine for task 1.
