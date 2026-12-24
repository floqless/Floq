# WSL spike

One script for a real Windows PC. It answers task 1 (spikes S1 to S5) of
[the bundled runtime design](../../docs/design/bundled-desktop-runtime.md) and measures the memory WSL uses.

## Run it

Needs x64 Windows (written for Windows 11), WSL 2.5.0 or newer, and 14 GB of free disk space. Open a normal
PowerShell window (not "as administrator"), go to the folder with the script and run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\floq-wsl-spike.ps1
```

It says what it will do and asks once. Add `-SkipImage` to skip S3: 21 MB instead of 1.85 GB of download, 3 GB of disk.
The result is `floq-wsl-spike-result-<date>.json` and `.txt` in the current folder. Nothing is uploaded.

## What it leaves alone

- It only creates, stops and removes distributions named `floq-spike-*`, and only those it created in that run.
  It refuses to start if one already exists.
- No administrator rights, no installation, no `wsl --shutdown`, no change to `.wslconfig`.
- Its files are in `%LOCALAPPDATA%\floq-spike`. They are removed at the end, after an error and after Ctrl+C.
- While S1 runs, other running distributions can see its test folder, because WSL shares `/mnt/wsl` between all of them.
- The report has no user name, computer name, IP address or path. Captured error text is filtered, so read the
  report before you share it.

Closing the window or losing power skips the cleanup. Then run these and ignore "not found" errors:

```powershell
'data','sys','hold','ctl','xz','rt' | ForEach-Object { wsl.exe --unregister "floq-spike-$_" }
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\floq-spike"
```

## Reading the result

Each check is `pass`, `fail` or `not run`, with a reason. Limits to keep in mind:

- **S2 imitates the desktop app, it is not the app.** A child PowerShell starts a hidden `wsl.exe` and exits. The Tauri
  app may put its children in a job object that ends them with the app, so repeat this test with the real app.
- **S3 runs as root in WSL**, without the capability limits and seccomp profile of the container. The commands and
  arguments come from `runtime/src/netns.ts` and `runtime/src/shard.ts`, minus some read-only binds (`/opt/floq`, fonts,
  apt, Claude settings). The network check contacts `ghcr.io`.
- **S4 connects from the same PC.** Another computer on the network can get a different answer because of the Windows
  firewall. Only the current networking mode is tested; the other one needs a `.wslconfig` change and a second run.
- **S5 imports a 17 MB xz file**, not one the size of the Floq runtime, and only on the installed WSL version.
- **Memory** is the working set of the WSL virtual machine, which all distributions share. If the report shows other
  running distributions, the numbers include them. "Returned" means at most 256 MB above the value before the test.

## Pinned downloads

| File | Pinned by | SHA-256 from |
|---|---|---|
| Alpine 3.25.1 minirootfs (gzip) | version | `.sha256` file on dl-cdn.alpinelinux.org |
| Debian bookworm-slim rootfs (xz) | commit `c09b102c` of debuerreotype/docker-debian-artifacts | `rootfs.tar.xz.sha256` in that commit |
| crane 0.22.1 | release | `checksums.txt` of the release |
| Floq runtime image, amd64 | manifest digest | the digest itself; crane checks every layer |

The Debian commit is from 2024 on purpose: newer ones no longer contain an xz file.
