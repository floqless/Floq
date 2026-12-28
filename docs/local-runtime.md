# Local runtime

Floq can run its engine on the same computer as the desktop app. Choose **Run Floq on this computer** and then where it runs:

| | WSL (Windows only) | Native (Windows only) | Docker |
| --- | --- | --- | --- |
| Needs | Windows 10 or 11 with WSL 2 | Windows 10 or 11, 64-bit, with [Git for Windows](https://git-scm.com/download/win) | Docker Engine or Docker Desktop with Compose v2 |
| Floq installs | Two WSL systems of its own: `floq-sys-<id>` (the engine) and `floq-data` (your data) | Programs in `%LOCALAPPDATA%\FloqNative` | The Compose project `floq-local` with the image `ghcr.io/floqless/floq-runtime:<version>` |
| Agents have a sandbox | Yes | **No** | Yes |
| Agent browser | Yes | No | Yes |
| Memories between sessions | With your own Redis or Dragonfly | With your own Redis or Dragonfly, found by their words only | Yes, with Dragonfly or your own Redis |

Floq checks each of them. It tells a Docker that is installed but closed, which it can open for you, from one that is not installed. An installation that already runs in Docker stays there until you choose another engine.

## First setup

1. At sign-in or in **Settings → Runtime**, choose **Run Floq on this computer**. You can type your name; it is optional. There is no email, password or sign-in.
2. Choose WSL, Native or Docker.
3. Choose where agents keep their memories. Docker can run a Dragonfly for you. For your own database, type its address (`redis://:password@localhost:6379`; Redis 8 or newer, or Dragonfly) and press **Test**. Floq tests it again before it downloads anything, and for WSL also from inside WSL: a database on this computer must then listen on all addresses, not on `127.0.0.1` alone. The address is stored encrypted with the engine's other secrets.
4. Start. The first start downloads about 1.4 GB, or 700 MB for Native. A download that was interrupted goes on where it stopped.
5. Connect the providers you use (Claude, Codex, Gemini, or an API key for OpenCode) or skip.

Showing a vault secret asks for Windows Hello, or a system question, instead of a password.

## In WSL

- Both systems live in `%LOCALAPPDATA%\FloqRuntime`. The secrets are encrypted for your Windows account in `secrets.bin` in the same folder.
- The engine answers on `127.0.0.1` only, on port 8787 or the next free one. The app checks a signed answer before it trusts what listens there.
- An update installs a new system, starts it on the same data and removes the old one afterwards. The data system is never replaced.
- Floq only touches the WSL systems it created. Your other distributions are left alone.

## Native, directly on Windows

Floq runs its engine and a private PostgreSQL as ordinary programs of your Windows account, without WSL and without Docker.

- **There is no sandbox.** Agents run as you: they can read and change every file you can, and reach your network. They get a home folder of their own, so they do not find the logins and settings in your Windows profile by accident, but nothing stops them from looking there. Choose WSL or Docker for work you would not run yourself.
- Everything is in `%LOCALAPPDATA%\FloqNative`: the programs in `engine-<id>`, your data in `data`, and the secrets, encrypted for your Windows account, in `secrets.bin`.
- The engine and its database answer on `127.0.0.1` only.
- The engine ends with the app: when you quit Floq, its agents and its database stop too, and they start again when you open it. While Floq is only hidden in the tray, agents keep working.
- Agents use this computer's connection as it is, with its VPN and the proxy set in Windows. A port they open is at `localhost` at once: nothing is forwarded or asked.
- Agent terminals are Git Bash. The commit guard and the `floq` command work as in the other engines. The agent browser and Spec Kit are not included.

## In Docker

Floq generates `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET` and `FLOQ_ENCRYPTION_KEY` as random values and keeps them in its managed `.env` file. Do not copy them into chat or logs. It writes the Compose file and its seccomp profile, then pulls and starts the image. On first start the runtime creates its owner with `FLOQ_LOCAL_OWNER_PASSWORD`, a random value in the same file, and the app signs in with it. An installation that already has an email account keeps it and signs in as before.

The Compose stack contains only PostgreSQL and the runtime. It publishes the runtime on `127.0.0.1:8787`, so it is reachable from this computer and is not exposed on the LAN. PostgreSQL is available only on the private Compose network. Persistent named volumes hold the database, encrypted user shards, and downloaded embedding models. Removing those volumes deletes the corresponding local data.

### Requirements and sandbox limits

The runtime's agent sandboxes need a Linux Docker host with `/dev/fuse`, `/dev/net/tun`, network namespaces and nftables support, and permission for the capabilities declared in the local Compose file. Floq keeps network namespace isolation required. Hosts that cannot provide these Linux features cannot run isolated agent sandboxes. In particular, macOS and Windows Docker Desktop, and rootless Docker may not expose the required devices or namespace capabilities to this stack; their behavior depends on the daemon's Linux host and configuration. On Windows, WSL is the better choice.

The runtime uses bubblewrap, FUSE, AppArmor settings and a seccomp profile to create agent sandboxes. The local Compose service carries the required device and capability settings and uses the seccomp profile written beside it. Docker's support for these features depends on the host and daemon configuration.

## Manage the installation

In **Settings → Runtime**, use **Start**, **Stop**, or **Logs** to manage the local server. After a desktop upgrade, choose **Update** when available to get the matching engine and restart it. Updates keep your data.

**Change…** beside **Engine** stops the engine in use and asks where to run instead. Projects are not moved between engines: they stay with the engine they were made in, and are back when you choose it again.

**Remove** requires confirmation. Leave **Delete data** unchecked to keep your data (the Docker volumes, `floq-data` in WSL, or the `data` folder of Native) and the keys needed to reopen it. Checking it permanently removes the database, your agents' files and the local configuration. With Docker, keep the managed `.env` in the app data directory private and back it up securely alongside any volume backups. Losing its encryption key can make the data unreadable.
