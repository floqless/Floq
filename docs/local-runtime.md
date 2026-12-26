# Local runtime

Floq can run its server runtime on the same computer as the desktop app. Choose **Run Floq on this computer** to use the managed Compose project. The local stack uses the `floq-local` project and the versioned image `ghcr.io/floqless/floq-runtime:<version>`.

## First setup

1. At sign-in or in **Settings → Runtime**, choose **Run Floq on this computer**. You can type your name; it is optional. There is no email, password or sign-in.
2. Start the local runtime. Floq generates `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, and `FLOQ_ENCRYPTION_KEY` as independent random 64-character hexadecimal values and stores them in its managed `.env` file. Do not copy those secrets into chat or logs.
3. Floq writes the Compose file and its seccomp profile, then pulls and starts the matching runtime image. `FLOQ_VERSION` is a bare semantic version such as `1.2.3`, without a leading `v`. The image package on GitHub Container Registry must be public so the local Docker daemon can pull it without registry credentials.
4. On first start the runtime creates its owner by itself, using `FLOQ_LOCAL_OWNER_PASSWORD`, a random value that Floq keeps in the same `.env` file, and the app signs in with it. Then connect the providers you use (Claude, Codex, Gemini, or an API key for OpenCode) or skip. Showing a vault secret asks for Windows Hello, or a system question, instead of a password. An installation that already has an email account keeps it and signs in as before.

The Compose stack contains only PostgreSQL and the runtime. It publishes the runtime on `127.0.0.1:8787`, so it is reachable from this computer and is not exposed on the LAN. PostgreSQL is available only on the private Compose network. Persistent named volumes hold the database, encrypted user shards, and downloaded embedding models. Removing those volumes deletes the corresponding local data.

## Requirements and sandbox limits

Install Docker Engine with the Docker Compose v2 plugin and allow the desktop app to access that Docker daemon. The local image is pulled from GitHub Container Registry; the matching runtime version must be available there.

The runtime's agent sandboxes need a Linux Docker host with `/dev/fuse`, `/dev/net/tun`, network namespaces and nftables support, and permission for the capabilities declared in the local Compose file. Floq keeps network namespace isolation required. Hosts that cannot provide these Linux features cannot run isolated agent sandboxes. In particular, macOS and Windows Docker Desktop, and rootless Docker may not expose the required devices or namespace capabilities to this stack; their behavior depends on the daemon's Linux host and configuration. Use a supported Linux Docker host for the complete sandbox experience.

The runtime uses bubblewrap, FUSE, AppArmor settings and a seccomp profile to create agent sandboxes. The local Compose service carries the required device and capability settings and uses the seccomp profile written beside it. Docker's support for these features depends on the host and daemon configuration.

## Manage the installation

In **Settings → Runtime**, use **Start**, **Stop**, or **Logs** to manage the local server. After a desktop upgrade, choose **Update** when available to pull the matching image and restart the runtime. Updates keep the named volumes.

**Remove** requires confirmation. Leave **Delete data** unchecked to keep the volumes and the keys needed to reopen them. Checking it permanently removes the database, encrypted shards, embedding cache and local configuration. Keep the managed `.env` in the app data directory private and back it up securely alongside any volume backups. Losing its encryption key can make the data unreadable.
