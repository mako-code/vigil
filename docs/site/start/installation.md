---
title: Installation
---

# Installation

Vigil has two parts. **Core** is the app: the web interface, the API, the database, the scheduler. An **agent** runs on each server Vigil manages and does the work there: Docker, compose, git, builds, shells. Core carries an agent of its own for the host it runs on, so a single machine needs only Core.

This page installs Core on one host, then shows how to add the agent to more. It takes about five minutes.

## Requirements

- **A Linux host with Docker** (Docker Engine 24 or later, with the Compose v2 plugin). Podman works through its Docker-compatible socket; see [Podman](#podman).
- **The Docker socket**, `/var/run/docker.sock`, mounted into Core's container. Whoever can use the socket is root on the host, so treat Vigil's admin accounts as root accounts.
- **A port for the web app**, 8460 by default. Put it behind a reverse proxy with https for anything beyond your own machine.
- For [sandboxes](/deploying/sandboxes): `/dev/kvm` (Linux) or a Mac with Apple Silicon. Everything else works without it.

## With Docker Compose

Choose a [published version](https://github.com/mako-code/vigil/releases) or [build Core from source](#building-the-images). For a single host, create a folder and save the following as `compose.yaml`:

```yaml
services:
  vigil:
    image: ${VIGIL_IMAGE:-ghcr.io/mako-code/vigil-core:latest}
    container_name: vigil
    restart: unless-stopped
    ports:
      - "127.0.0.1:8460:8460"
    security_opt: ["no-new-privileges:true"]
    environment:
      VIGIL_DATA_DIR: /var/lib/vigil
      VIGIL_PROC_DIR: /host/proc
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /var/lib/vigil:/var/lib/vigil
      - /proc:/host/proc:ro
```

The images are `ghcr.io/mako-code/vigil-core` and `ghcr.io/mako-code/vigil-agent` (and `ghcr.io/mako-code/vigil-cli`, for CI pipelines), for linux/amd64 and linux/arm64. Both run as root: they drive the host's Docker through its socket, and that is root on the host in any case.

The default file publishes port 8460 on the host’s loopback interface. For a remote host, open an SSH tunnel from your computer with `ssh -N -L 8460:127.0.0.1:8460 user@host`. Keep that terminal open while you set up [an HTTPS proxy](#behind-a-reverse-proxy) or [Tailscale](#tailscale).

Use Docker Engine 28.0.0 or later if you rely on loopback publishing to keep Core local. On older engines, also restrict port 8460 to the host with your network firewall, or use the [private Tailscale setup](#tailscale) that publishes no host port. See [Docker’s guidance on port publishing](https://docs.docker.com/engine/network/port-publishing/).

Start Core and wait for its health check before reading the initial password.

```sh
docker compose up -d --wait
```

On its first start, Core makes the admin account, `admin`, with a random password, and writes the password to a file in its data directory, readable by Core's user only. Its log says where:

```sh
docker compose logs vigil | grep "admin account"
# time=… level=INFO msg="Created the admin account admin. Its password is in /var/lib/vigil/initial-admin-password …"
sudo cat /var/lib/vigil/initial-admin-password
```

Open `http://localhost:8460`. The sign-in page says where that file is; sign in as `admin` with the password in it. Vigil asks you to choose your own at once; the file is deleted then. See [First steps](./first-steps).

::: warning Mount the data directory at the same path
`/var/lib/vigil` is mounted at the **same path** inside and outside the container. Apps live in folders under it, and when a compose file says `./data:/data`, the host's Docker resolves that path on the host. Mounted anywhere else, bind mounts land in the wrong place.
:::

`VIGIL_PROC_DIR` and the `/proc` mount let Vigil read the host's CPU, memory and network instead of the container's, and which disks it has. The disk Docker keeps its data on is measured as it is; a partition of its own, such as `/home`, needs [a mount of its own](/fleet/connecting#every-disk).

`VIGIL_PUBLIC_URL` is the address people and git hosts reach Vigil at; webhook addresses and sign-in redirects are built from it. Leave it out for a first look, and set it when Vigil has its own address (see [Behind a reverse proxy](#behind-a-reverse-proxy)). An `https://` address makes the session cookie https-only: from then on, open Vigil at that address. A browser keeps no sign-in made over plain http on another machine, and the sign-in page says so.

### Pin a version

`latest` follows every release. To upgrade only when you choose, pin a version with `VIGIL_IMAGE`: `1.1` follows that line's fixes, `1.1.4` stays put.

```sh
VIGIL_IMAGE=ghcr.io/mako-code/vigil-core:1.1 docker compose up -d
```

A tag is what the registry says it is on the day you pull. A digest names the image's bytes and cannot be moved; [Hardening › The images](/security/hardening#the-images) shows how to pin one.

Each release is signed with cosign and the project's key by the release workflow. Its public key is `cosign.pub` at the root of the repository. To check an image before you run it, with that file beside you:

```sh
cosign verify --key cosign.pub --insecure-ignore-tlog=true ghcr.io/mako-code/vigil-core:1.1.4
docker buildx imagetools inspect ghcr.io/mako-code/vigil-core:1.1.4 --format '{{ json .SBOM }}'        # its SBOM
```

The signatures are not in a public transparency log, so the check skips it (`--insecure-ignore-tlog=true`); the key is what proves the image came from the release workflow. Each image also carries an SBOM and a provenance attestation.

### Set the first admin ahead of time

To choose the first admin's name and password, save the password in `admin-password.txt` beside `compose.yaml`.
Merge the following settings into the Compose file above. Keep the existing image, ports and volumes.
Core reads these settings only on the first start with no users. It skips generating a password and the prompt to change it.

```yaml
services:
  vigil:
    environment:
      VIGIL_INIT_ADMIN_USERNAME: admin
      VIGIL_INIT_ADMIN_PASSWORD_FILE: /run/secrets/vigil_admin_password
    secrets: [vigil_admin_password]
secrets:
  vigil_admin_password:
    file: ./admin-password.txt
```

Every secret setting can come from a file this way; see [Secrets from files](./configuration#secrets-from-files).

## Behind a reverse proxy

Core speaks plain http; put https in front of it. The proxy must pass WebSockets (the live socket at `/ws` and the agents' at `/agent/ws`). With Caddy, that is all of it:

```txt
vigil.example.com {
    reverse_proxy localhost:8460
}
```

With nginx:

```nginx
server {
    listen 443 ssl;
    server_name vigil.example.com;
    # ssl_certificate …

    client_max_body_size 512m;            # volume file uploads

    location / {
        proxy_pass http://127.0.0.1:8460;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 1h;            # terminals and log streams stay open
    }
}
```

Then tell Core the proxy is one it can believe, so rate limits count each client rather than the proxy, set the public address, and publish Core's port to this host alone, so nobody reaches it around the proxy:

```yaml
services:
  vigil:
    # … as above, plus:
    ports:
      - "127.0.0.1:8460:8460"
    environment:
      VIGIL_PUBLIC_URL: https://vigil.example.com
      VIGIL_TRUSTED_PROXIES: 172.30.84.1     # the gateway of the network below
networks:
  default:
    ipam:
      config:
        - subnet: 172.30.84.0/24
          gateway: 172.30.84.1
```

Core runs in a container here, so a proxy on the host does not reach it from `127.0.0.1`: the connection comes from the gateway of the compose project's network. The `networks` part gives that network a fixed address, so the gateway stays the same; take another private range if yours uses this one. Compose has to make the network again for it:

```sh
docker compose down
docker compose up -d --wait
```

The address differs with where the proxy and Core run:

| Setup | `VIGIL_TRUSTED_PROXIES` |
|---|---|
| Core in a container, the proxy on the same host | the gateway of Core's network, as above |
| Core and the proxy in containers on one network | the proxy container's address, or that network's subnet |
| Core run from source, the proxy on the same host | `loopback` |
| The proxy on another machine | that machine's address |

To check it, sign in and open **Settings › Security policy**: the address it shows as yours should be your own. When a proxy Core does not trust names a client, Core says so once in its log, with the address to set, and **Settings › Diagnostics** lists it:

```txt
level=WARN msg="172.30.84.1 names clients in X-Forwarded-For and Core does not trust it, so everyone who comes through it counts as 172.30.84.1: rate limits lock them out together. If it is your reverse proxy, set VIGIL_TRUSTED_PROXIES=172.30.84.1"
```

Anyone who reaches Core directly can send that header too. If you run no proxy, there is nothing to set.

With an https address in `VIGIL_PUBLIC_URL`, the session cookie is sent over https only and browsers are told to keep to https. With an http one, sign-ins and sessions cross the network readable: fine on your own machine, nowhere else.

The proxy does not need to compress anything. Core sends the web app's scripts and stylesheets already compressed (brotli, or gzip for a browser without it) and marks them to be kept for a year, so a browser fetches each file once per version. A proxy that compresses on its own leaves those files as they are.

::: tip An auth gate in front of Vigil
If you put an access gate (an auth proxy, an IP allow list) in front of a public Vigil, let `/listener/` through: git hosts and the GitHub App post webhooks there, and they cannot sign in. Every request to `/listener/` is checked against its signature instead.
:::

## Private access with Tailscale {#tailscale}

[Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) gives Core an HTTPS address inside your tailnet. Enable HTTPS certificates in Tailscale, choose which devices can reach this port in your tailnet policy, and keep Vigil sign-in enabled. The DNS name appears in public certificate transparency logs. Neither setup enables Funnel.

### Docker Compose

Use the repository's `compose.tailscale.yaml` **instead of** `compose.yaml`. Keep `deploy/tailscale/serve.json` beside it in that directory structure:

```sh
curl -fLO https://raw.githubusercontent.com/mako-code/vigil/main/compose.tailscale.yaml
curl -fL --create-dirs -o deploy/tailscale/serve.json https://raw.githubusercontent.com/mako-code/vigil/main/deploy/tailscale/serve.json
```

This setup uses the [official Tailscale container](https://tailscale.com/docs/features/containers/docker/docker-params) in userspace mode. It shares a network namespace with Core. Neither container publishes a host port.

1. Choose an unused device name, `vigil` by default. Create a one-time, non-ephemeral Tailscale auth key. Store it in a file outside the checkout, readable only by its owner. Only the Tailscale container mounts this file.
2. Set the key file path and the device URL in the shell that runs Compose. Replace the sample tailnet name with yours. Set `TS_HOSTNAME` too if you chose a different device name.

```sh
export TS_AUTHKEY_FILE=/etc/vigil/tailscale-authkey
export VIGIL_PUBLIC_URL=https://vigil.example.ts.net
docker compose -f compose.tailscale.yaml up -d
docker compose -f compose.tailscale.yaml exec tailscale tailscale serve status
```

3. Check the URL against the one Serve reports. If Tailscale assigned a different name, correct `VIGIL_PUBLIC_URL` and run the same `up -d` again. Open that URL on a device in your tailnet and sign in. For a fresh install, read the first password from `/var/lib/vigil/initial-admin-password` on the host.

Keep the `tailscale-state` volume across upgrades so the device keeps its identity. Settings › Core displays the configured address for this setup. Check Serve in the sidecar to confirm it is running.

### Core running directly on the host

Install the Tailscale CLI, sign in on the host and verify that the account running Core can run `tailscale status`. Choose an unused HTTPS port. Set these variables before starting Core, using that host's full Tailscale name.

```sh
export VIGIL_TAILSCALE_SERVE=443
export VIGIL_PUBLIC_URL=https://vigil.example.ts.net
```

Serve reaches Core from `127.0.0.1` and puts the address of the device it took the connection from in `X-Forwarded-For`. Core believes that header from loopback whenever it starts Serve itself, and says so in its log when it starts, so sign-in lockouts, the security policy's networks, API keys' networks and the audit log see each device's tailnet address (`100.101.102.103`), not one address for everyone. You do not set `VIGIL_TRUSTED_PROXIES` for this; if you set it for another proxy, loopback is trusted beside what you list. Any other program on that host that connects to Core's port can name an address the same way. It still needs a session or an API key.

Core listens on `127.0.0.1` by default in this mode. Remove any existing `VIGIL_BIND=0.0.0.0` to avoid exposing HTTP on other interfaces. For another HTTPS port, include it in both settings, for example `9443` and `https://vigil.example.ts.net:9443`. Core starts a foreground Serve session and stops it on shutdown. Settings › Core shows the announced URL. If it fails, check `tailscale status`, HTTPS certificates and `tailscale serve status`, then restart Core.

To disable this setup, remove the Serve setting and restore your previous public URL and proxy settings. Set `VIGIL_BIND=127.0.0.1` explicitly if you want to keep HTTP local.

A private Core cannot receive webhooks from public git hosts. Use [Check for new commits](/deploying/webhooks#check-for-new-commits) for those repositories.

## From source

Vigil runs from its source on Node 26 or later (TypeScript runs natively there), with Go (the version `agent/go.mod` names, to build the agent), Docker and git on the host:

```sh
git clone https://github.com/mako-code/vigil.git
cd vigil
npm ci
npm run agent:go            # the agent Core starts for this host: agent/bin/vigil-agent
npm run build -w web        # the web app Core serves
npm run docs:build          # these docs, served at /docs (optional)
VIGIL_DATA_DIR=./data VIGIL_BIND=127.0.0.1 node packages/core/src/main.ts
```

Core listens on port 8460. With `VIGIL_BIND=127.0.0.1` only this machine reaches it, at `http://localhost:8460`; without it, Core listens on every interface, over plain http, and anyone on your network can reach it. Sign in as `admin` with the password in `./data/initial-admin-password`. Run it under systemd or your process manager of choice for anything long-lived, and run `npm run agent:go` again after every `git pull`: Core runs whatever `agent/bin/vigil-agent` is.

### Building the images

Run these commands from the repository root. Pass the checkout's version to each build so the built-in agent, standalone agents and CLI match Core. For a single host you only need the Core build and the Compose command.

```sh
version=$(awk -F'"' '/^  "version":/ {print $4; exit}' package.json)
docker build --target core --build-arg VERSION="$version" -t vigil-core .
docker build --target agent --build-arg VERSION="$version" -t vigil-agent .
docker build --target cli --build-arg VERSION="$version" -t vigil-cli .
VIGIL_IMAGE=vigil-core docker compose up -d --wait
```

## The agent {#the-agent}

Every other server runs the agent. There are two ways for Core and an agent to meet, and you choose per server:

| | Outbound (recommended) | Inbound |
|---|---|---|
| Who dials | the agent dials Core | Core dials the agent |
| Open ports on the server | none (works behind NAT) | the agent's port, 8461 |
| How the agent proves itself | an onboarding key | its key, pinned on first contact |

The quickest way is from Vigil itself: **Servers → Connect a server** makes an onboarding key and gives you the exact command for that server. It looks like this:

```sh
docker run -d --name vigil-agent --restart unless-stopped \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /proc:/host/proc:ro \
  -v /etc/vigil:/etc/vigil \
  -e VIGIL_CORE_ADDRESS=wss://vigil.example.com \
  -e VIGIL_ONBOARDING_KEY=… \
  -e VIGIL_CONNECT_AS=web-1 \
  -e VIGIL_CORE_PUBLIC_KEYS=… \
  -e VIGIL_PROC_DIR=/host/proc -e VIGIL_PORT=0 \
  ghcr.io/mako-code/vigil-agent:1.1.4
```

Use your Core's own version as the image tag, as **Connect a server** does, never `latest`: an agent that speaks another protocol is refused, and a server whose agent is behind says so until you [upgrade it](/operations/upgrading). `/etc/vigil` holds the agent's key and its apps' folders; keep it on the host so they survive a new container. The socket is all of Docker on that server, and so root on it: see [Hardening › The Docker socket](/security/hardening#the-docker-socket). `VIGIL_PORT=0` means this agent listens on nothing; it only dials Core. [Connecting a server](/fleet/connecting) explains each mode, the keys, and what to do when one does not connect.

## Podman {#podman}

Vigil talks to Podman through its Docker-compatible API. Turn the socket on and mount it where Docker's would be:

```sh
systemctl enable --now podman.socket                    # rootful: /run/podman/podman.sock
systemctl --user enable --now podman.socket             # rootless: $XDG_RUNTIME_DIR/podman/podman.sock

docker run -d --name vigil-agent -v /run/podman/podman.sock:/var/run/docker.sock … vigil-agent
```

Apps run `docker compose`, so the host needs the Docker CLI with its Compose v2 plugin pointed at Podman's socket; `podman-compose` is not a stand-in. Swarm is Docker only. **Settings › Diagnostics** says which engine each server runs.

## Sandboxes and KVM

Both images carry microsandbox, which [sandboxes](/deploying/sandboxes) need. To use them on a Linux host, pass the KVM device. Core keeps its sandboxes in its data folder, which the volume above already holds:

```yaml
services:
  vigil:
    # … as above, plus:
    devices:
      - /dev/kvm
```

An agent on another server keeps its sandboxes in `/var/lib/microsandbox`: add `--device /dev/kvm -v vigil-msb:/var/lib/microsandbox` to its `docker run` command.

A server without KVM says so on its Sandboxes tab and runs everything else as usual.

## Next steps

- [First steps](./first-steps): sign in, deploy your first app, add a server.
- [Configuration](./configuration): every environment variable.
- [Hardening](/security/hardening): what to set before Vigil faces the internet.
