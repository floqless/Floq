# Local runtime

Floq can run its engine on the same computer as the desktop app. Choose **Run Floq on this computer** and then where it runs:

| | WSL (Windows only) | Docker |
| --- | --- | --- |
| Needs | Windows 10 or 11 with WSL 2 | Docker Engine or Docker Desktop with Compose v2 |
| Floq installs | Two WSL systems of its own: `floq-sys-<id>` (the engine) and `floq-data` (your data) | The Compose project `floq-local` with the image `ghcr.io/floqless/floq-runtime:<version>` |
| Memories between sessions | Not yet | Yes, with Dragonfly or your own Redis |

Floq checks both. It tells a Docker that is installed but closed, which it can open for you, from one that is not installed. An installation that already runs in Docker stays there.

## First setup

1. At sign-in or in **Settings → Runtime**, choose **Run Floq on this computer**. You can type your name; it is optional. There is no email, password or sign-in.
2. Choose WSL or Docker and start. The first start downloads about 1.4 GB. A download that was interrupted goes on where it stopped.
3. Connect the providers you use (Claude, Codex, Gemini, or an API key for OpenCode) or skip.

Showing a vault secret asks for Windows Hello, or a system question, instead of a password.

## In WSL

- Both systems live in `%LOCALAPPDATA%\FloqRuntime`. The secrets are encrypted for your Windows account in `secrets.bin` in the same folder.
- The engine answers on `127.0.0.1` only, on port 8787 or the next free one. The app checks a signed answer before it trusts what listens there.
- An update installs a new system, starts it on the same data and removes the old one afterwards. The data system is never replaced.
- Floq only touches the WSL systems it created. Your other distributions are left alone.

## In Docker

Floq generates `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET` and `FLOQ_ENCRYPTION_KEY` as random values and keeps them in its managed `.env` file. Do not copy them into chat or logs. It writes the Compose file and its seccomp profile, then pulls and starts the image. On first start the runtime creates its owner with `FLOQ_LOCAL_OWNER_PASSWORD`, a random value in the same file, and the app signs in with it. An installation that already has an email account keeps it and signs in as before.

The Compose stack contains only PostgreSQL and the runtime. It publishes the runtime on `127.0.0.1:8787`, so it is reachable from this computer and is not exposed on the LAN. PostgreSQL is available only on the private Compose network. Persistent named volumes hold the database, encrypted user shards, and downloaded embedding models. Removing those volumes deletes the corresponding local data.

### Requirements and sandbox limits

The runtime's agent sandboxes need a Linux Docker host with `/dev/fuse`, `/dev/net/tun`, network namespaces and nftables support, and permission for the capabilities declared in the local Compose file. Floq keeps network namespace isolation required. Hosts that cannot provide these Linux features cannot run isolated agent sandboxes. In particular, macOS and Windows Docker Desktop, and rootless Docker may not expose the required devices or namespace capabilities to this stack; their behavior depends on the daemon's Linux host and configuration. On Windows, WSL is the better choice.

The runtime uses bubblewrap, FUSE, AppArmor settings and a seccomp profile to create agent sandboxes. The local Compose service carries the required device and capability settings and uses the seccomp profile written beside it. Docker's support for these features depends on the host and daemon configuration.

## Manage the installation

In **Settings → Runtime**, use **Start**, **Stop**, or **Logs** to manage the local server. After a desktop upgrade, choose **Update** when available to get the matching engine and restart it. Updates keep your data.

**Remove** requires confirmation. Leave **Delete data** unchecked to keep your data (the Docker volumes, or `floq-data` in WSL) and the keys needed to reopen it. Checking it permanently removes the database, your agents' files and the local configuration. With Docker, keep the managed `.env` in the app data directory private and back it up securely alongside any volume backups. Losing its encryption key can make the data unreadable.
