# Local runtime

Floq can run its server runtime on the same computer as the desktop app. Choose **Run Floq on this computer** to use the managed Compose project. The local stack uses the `floq-local` project and the versioned image `ghcr.io/floqless/floq-runtime:<version>`.

## First setup

1. In Settings, choose **Local runtime** and enter the administrator email for this installation. Floq needs it for the first administrator setup.
2. Start the local runtime. Floq generates `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, and `FLOQ_ENCRYPTION_KEY` as independent random 64-character hexadecimal values and stores them in its managed `.env` file. Do not copy those secrets into chat or logs.
3. Floq writes the Compose file and its seccomp profile, then pulls and starts the matching runtime image. `FLOQ_VERSION` is a bare semantic version such as `1.2.3`, without a leading `v`. The image package on GitHub Container Registry must be public so the local Docker daemon can pull it without registry credentials.
4. Once the local runtime is healthy, complete the one-time administrator setup shown by Floq. The setup token is temporary and is not saved. Later visits use normal sign-in.

The Compose stack contains only PostgreSQL and the runtime. It publishes the runtime on `127.0.0.1:8787`, so it is reachable from this computer and is not exposed on the LAN. PostgreSQL is available only on the private Compose network. Persistent named volumes hold the database, encrypted user shards, and downloaded embedding models. Removing those volumes deletes the corresponding local data.

## Requirements and sandbox limits

Install Docker Engine with the Docker Compose v2 plugin and allow the desktop app to access that Docker daemon. The local image is pulled from GitHub Container Registry; the matching runtime version must be available there.

The runtime's agent sandboxes need a Linux Docker host with `/dev/fuse`, `/dev/net/tun`, network namespaces and nftables support, and permission for the capabilities declared in the local Compose file. Floq keeps network namespace isolation required. Hosts that cannot provide these Linux features cannot run isolated agent sandboxes. In particular, macOS and Windows Docker Desktop, rootless Docker, and remote Docker daemons may not expose the required devices or namespace capabilities to this stack; their behavior depends on the daemon's Linux host and configuration. Use a supported Linux Docker host for the complete sandbox experience.

The runtime uses bubblewrap, FUSE, AppArmor settings and a seccomp profile to create agent sandboxes. The local Compose service carries the required device and capability settings and uses the seccomp profile written beside it. Docker's support for these features depends on the host and daemon configuration. WhatsApp's built-in server is disabled in this local stack.

Floq may recreate the managed Compose file or `.env` during setup or an update. Avoid editing those files directly. To remove the local installation and its data, stop the local runtime and remove the `floq-local` Compose project and its named volumes; removing volumes permanently deletes the database, shards and embedding cache. Updating through Floq pulls the runtime image for the selected Floq release and keeps the named volumes.
