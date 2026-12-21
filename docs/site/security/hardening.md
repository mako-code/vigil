---
title: Hardening
---

# Hardening

Vigil drives Docker on every server it manages, and whoever drives Docker is root on that host. This page says what Vigil protects, what it trusts, and what to set before it faces the internet.

## What to trust with what

| Holds | Can |
|---|---|
| **Core's host** (its data directory and `keys/`) | everything: every secret, every server. Guard it as you would your most trusted machine |
| **An admin account** | everything Vigil can do, on every server; read secrets once it proves the [secrets password](./secrets#the-secrets-password) |
| **Terminal on a server** | root on that host |
| **Manage on an app, build or repo** that runs on a server | a shell on that server, as its agent: their pre-deploy, post-deploy, pre-build, on-clone and on-pull commands run there, and a compose file or a volume setting may mount any folder of the host. Treat it as root on that host |
| **Manage on a server** | change how Vigil reaches it, its volumes' files and backups |
| **Operate on an app** | deploy whatever its config says, as configured by someone with Manage |
| **An agent's host** | that host, and the secrets of that host alone; never Core or other servers |
| **A webhook secret** | run what that resource's webhook runs, nothing else |

## Before Vigil faces the internet

1. **Nobody claims a fresh install.** Core makes its first admin with a random password in a file only Core's user can read, and asks for a new one at the first sign-in. Sign in before anyone else can reach it.
2. **https in front.** Put Core behind a reverse proxy with TLS and set `VIGIL_PUBLIC_URL` to its https address: cookies are then marked secure and browsers get HSTS. See [Installation › Behind a reverse proxy](/start/installation#behind-a-reverse-proxy).
3. **Only the proxy reaches Core's port.** Core speaks plain HTTP inside its container. The quick start publishes the port on loopback for a proxy on the same host. Check the mapping on older installs. If you rely on loopback publishing alone, use [Docker Engine 28.0.0 or later](https://docs.docker.com/engine/network/port-publishing/). With an older engine, also restrict the port to the host at the network firewall or use [Tailscale without a published port](/start/installation#tailscale). See [Run Core tighter](#run-core-tighter).
4. **Two-step sign-in for every admin**, required and not only asked for: set **Required for** to Admins or Everyone in the [security policy](./policies#two-step-sign-in).
5. **Sign-ups stay off.** They are off on a fresh install; bring people in with [invitations](./users#invitations), or let your identity provider [provision](./scim) them, so that leaving the directory ends their access here at once.
6. **One way in.** If your people sign in through an identity provider, turn password sign-in off once every admin has linked their account: **Settings › Sign-in › Password sign-in**. Vigil lets you only with a provider that passed a test sign-in and your own identity there, and `vigil enable-password-sign-in` on Core's host turns it back on if the provider fails. See [Turning password sign-in off](./sso#password-sign-in).
7. **A secrets password**, so a stolen admin session cannot read secrets. See [The secrets password](./secrets#the-secrets-password).
8. **Outbound agents.** They need no open port on the server, and trust only Core's key.
9. **Least access.** Give people levels per resource or type, not admin. Give CI a [service user](./api-keys#service-users) with Operate on what it deploys, or [a signed request from CI](/deploying/webhooks#from-ci) per resource.
10. **A webhook secret per resource**, rather than Core's shared one.
11. **Back up `keys/` apart** from the database: one without the other opens nothing sealed. See [Backups and restore](/operations/backups).
12. **Trusted proxies.** Set `VIGIL_TRUSTED_PROXIES` (addresses, ranges such as `172.16.0.0/12`, or `loopback`) so lockouts and network rules see each client, not your proxy. Core takes the last address in `X-Forwarded-For` that is not one of your proxies, so a header a client typed is never believed.
13. **Admin calls from your own networks only**, and API keys that expire: [Networks](./policies#networks) and [API keys](./policies#api-keys) in the security policy.
14. **Deactivate, do not wait.** When someone leaves, [deactivate](./users#deactivating-someone) them: sessions, keys and grants end in one step. Hand on what runs as them before you delete the account.
15. **Run a version you chose.** Pin the image to a version, or to its digest, and check its signature. See [The images](#the-images).
16. **Upgrade.** Security fixes ship in releases; see the [Upgrade guide](/prologue/upgrade).

## What Vigil does for you

- **Between Core and agents**: Ed25519 keys on both sides, a signed handshake, AES-256-GCM sessions from a fresh X25519 exchange, replayed frames refused, keys that rotate daily. An onboarding key is sent only inside that session. Until a peer has proven its key it may send 64 KiB a message, and only a few such connections wait at once. See [Connecting a server](/fleet/connecting#keys-and-rotation).
- **At rest**: the data directory is mode 0700, the database 0600. Every secret in the database is sealed with the vault key, which lives apart in `keys/`; so does the session key. See [What is encrypted](./secrets#what-is-encrypted).
- **Secrets in output**: every form a secret can be printed in is hidden from logs, Activity, inspect output and errors.
- **Sign-in providers**: a provider only says who someone is; an account is found by the provider's own id for the person, never by an email address; ID tokens are checked against the provider's keys; state and nonce work once and only in the browser that started. See [What Vigil checks](./sso#what-vigil-checks).
- **Sign-in**: five wrong passwords for an account from one address within 15 minutes make that address wait 15 minutes, so someone guessing at `admin` locks themselves out and not you; an account waits for everyone only at twenty times that count from many addresses, and an address that tries many names waits at four times it; each lock that follows doubles the wait, up to a day (the [security policy](./policies#lockout) changes the numbers); a wrong sign-in takes the same time whether the username exists or not; second steps are limited per sign-in and per account. Passwords are checked away from the thread that answers requests, two at a time, so a burst of sign-ins does not hold up the app, the API or the agents; when more than 64 checks are already waiting, the next is refused with `503` and can be tried again a moment later. Signing out ends the session's live connection, with its log streams and terminals.
- **The browser**: a strict [Content-Security-Policy](#content-security-policy), no framing (unless `VIGIL_FRAME_ANCESTORS` names who may), a cookie that other sites cannot send, and calls carried by the cookie refused from other origins. A sign-in your reverse proxy adds in front (HTTP Basic, for example) does not change that: only an API key or a bearer token Vigil issued stands in for the cookie.
- **Request sizes**: a sign-in request is read up to 256 KiB, a one-off command up to 1 MiB, an API call up to 16 MiB, whether or not the request says how long it is; a larger one gets `413` and the connection is closed.
- **Outbound requests**: a server's and a build machine's address, a notification channel's endpoint, a browser's push address, a directory's address and the git hosts and registries **Settings › Diagnostics** checks are checked (never a link-local or cloud metadata address; public addresses only for an address someone who is not an admin gave) and the request goes to the address that was checked, so a name that answers differently a moment later is not followed. Redirects are never followed.
- **Webhooks**: every delivery signed, checked in constant time over the bytes sent, taken once, a push over a day old refused, at most 25 MiB, and an address with 20 failures in a minute refused.
- **Addresses Vigil fetches** (template sources, newer tags, notification channels, checks) go through a guard that refuses cloud metadata addresses, and private ones where the address is someone else's to give.
- **Sessions**: each sign-in is a session you can list and end; one ends after 12 hours without use and 7 days in all, and ending it closes its connections at once. See [Sessions](./sessions).
- **An audit log**: sign-ins, failures, lock-outs, reveals of secrets, exports and changes to who may do what, hash-chained, signed every hour and forwarded to your SIEM. See [Audit log](./audit-log).
- **Name patterns** (a call's `pattern`, a workflow step's `targets`) run in linear time, so no pattern can stall Core.

Core tells browsers and proxies to skip storing sign-in responses, API data and errors. The installed app caches its static files so it can start offline.

### The Content-Security-Policy {#content-security-policy}

Every page Core serves (the app, these docs) carries one policy. It lets the page load and reach only what Vigil needs, so that a script injected into a page, should one ever get in, has no ready way to send out what the page can read:

```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self';
frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'
```

- **Calls and sockets go to Core and nowhere else** (`connect-src 'self'`). The app's API calls and its one WebSocket, which also carries terminals and log streams, go to the address the page came from. `'self'` covers that socket in current Chrome, Edge and Firefox and in Safari from 15.4; an older Safari blocks it, and the app then shows no live updates and no terminal.
- **Images come from Core, and from two hosts Core names when you use them** (`img-src`). No page shows an image from an address someone typed, so no other host is allowed:
  - the host of your logo, when `VIGIL_LOGO_URL` is an `https://` address: `VIGIL_LOGO_URL=https://cdn.example.com/logo.svg` adds `https://cdn.example.com`;
  - the hosts GitHub serves avatars from, for the accounts your [GitHub App](/deploying/github-app) is installed on (`https://avatars.githubusercontent.com`, or your GitHub Enterprise Server's own).
- **Styles** may be inline, because the interface sets sizes and positions as it draws. Scripts may not.
- **Framing** is off unless `VIGIL_FRAME_ANCESTORS` lists who may frame Vigil.

A [share link's page](/secrets/sharing#open-a-link) is opened by people who are not signed in, so it carries a tighter policy of its own:

```text
default-src 'none'; script-src 'self'; style-src 'self' 'sha256-…'; img-src 'self';
font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'
```

Nothing loads unless the policy names it. Styles come from Vigil's own files, plus one built-in sheet (the icons' motion) allowed by its hash: no other inline style is. The page opens in no frame, whatever `VIGIL_FRAME_ANCESTORS` lists, and is sent with `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow` and, over HTTPS, `Cross-Origin-Opener-Policy: same-origin`.

The page that hands an admin over to GitHub to [create the GitHub App](/deploying/github-app) carries the same policy with one difference: it asks Core for nothing (no `connect-src`), and its one form may go to GitHub's address and back to Vigil (`form-action https://github.com 'self'`, or your GitHub Enterprise Server's address).

A reverse proxy must pass this header on as it is. If yours adds a policy of its own, the browser applies both, and the stricter one wins.

## Network

| Port | Who reaches it |
|---|---|
| Core, 8460 (behind your proxy) | people, the CLI, git hosts (`/listener/`), outbound agents (`/agent/ws`) |
| An inbound agent, 8461 | Core only. Firewall it to Core's address. It refuses browsers (any request with an `Origin`) |
| An outbound agent | nothing: it dials Core |

An auth gate in front of Vigil must let `/listener/` through for webhooks, and `/agent/ws` for outbound agents; both authenticate on their own.

An inbound agent listens on every interface of its container, and refuses to listen beyond loopback until it knows Core's key: `VIGIL_CORE_PUBLIC_KEYS`, as **Connect a server** writes it into the command. `VIGIL_TRUST_FIRST_CORE=1` makes it trust whichever Core connects first instead; use it only on a network where nothing but your Core can reach the port.

### What answers without a sign-in

| Address | What it gives |
|---|---|
| `/health` | `{"ok":true,"version":"1.1.0"}`: that Vigil runs, and its version |
| `/docs/` | this documentation |
| `/openapi.json`, `/schema/vigil.json` | the shape of the API and of blueprint files; nothing of yours |
| `/auth/…` | the sign-in pages and calls, and an invitation's page (`/auth/invite/<token>`: nothing without the token) |
| `/scim/v2/…` | provisioning, with a connection's token only |
| `/listener/…` | webhooks, each checked against its signature |
| `/agent/ws` | outbound agents, each checked against its key |
| `/metrics` | nothing (404) until you set a token; then only with it |

Everything else needs a session or an API key. If the version in `/health` is more than you want to tell the internet, let your proxy answer `/health` itself; Vigil's own health check asks from inside the container. An agent's own port tells nobody its version: its `/health` answers `{"ok":true}`, and it says its version only to a Core it has let in.

## The images {#the-images}

All three images are built from one `Dockerfile` in the repository. What a build takes from outside is pinned to its content: the Node base image and microsandbox by digest, the Docker CLI by SHA-256, Compose and Buildx by Go module checksums, every npm package by the hash in the lockfile. The two images an agent pulls by itself are pinned by digest too: the vulnerability scanner, and the small busybox image that volume backups, restores and file edits run in. A check in CI fails when something is not. If you name your own with `VIGIL_SCANNER_IMAGE` or `VIGIL_HELPER_IMAGE`, give it a digest as well (`registry.example.com/busybox:1.37@sha256:…`): a tag alone can be moved.

- **Run a version you chose.** `latest` is whatever the registry says it is on the day a host pulls it. Pin a version (`ghcr.io/mako-code/vigil-core:1.1.0`), or its digest, which cannot be moved at all:

  ```sh
  docker pull ghcr.io/mako-code/vigil-core:1.1.0
  docker inspect --format '{{index .RepoDigests 0}}' ghcr.io/mako-code/vigil-core:1.1.0
  # ghcr.io/mako-code/vigil-core@sha256:4f1c…
  VIGIL_IMAGE=ghcr.io/mako-code/vigil-core@sha256:4f1c… docker compose up -d
  ```

- **Check the signature** before the first start: [Installation › Pin a version](/start/installation#pin-a-version). Upgrades from the app check it for you, every time; see [Upgrading Vigil](/operations/upgrading#the-signature-check).
- **Scan them** as you scan your other images: [Vulnerability scans](./scans) work on Vigil's own images too. Release builds refresh the Wolfi runtime packages. Deploy updated images to pick up those fixes.
- **They run as root.** They drive Docker through its socket, and the data directory holds app folders the host's Docker writes as root. Nothing in the images is setuid, and they carry no compiler and no package manager for Node.

### The Docker socket

Core's own agent and every other agent mount `/var/run/docker.sock`. Through it they start, stop, inspect and remove containers, pull and build images, make networks and volumes, run commands in containers, and read logs and events: all of the Docker API. Whoever has the socket can start a container with the host's disk in it, so **the socket is root on the host**. There is no smaller mount that still lets Vigil deploy.

So:

- an agent's container is as trusted as its host. Keep other workloads from reaching its socket or its `/etc/vigil`;
- a socket proxy that filters the Docker API takes away the calls Vigil is there to make. If you run one anyway, a server whose agent cannot make a call says so in the run that needed it;
- to keep one host's blast radius to that host, give each server its own agent (never one agent with several Docker hosts' sockets), and prefer [outbound agents](/fleet/connecting).

A server that should run no Docker work at all (sandboxes only) can run its agent with `VIGIL_DOCKER=off` and no socket.

[Connecting a server › What the agent's container is given](/fleet/connecting#the-agents-container) lists each mount of the agent's container, why it is there and what cannot be taken away.

### The agent connection

- **Pin Core's key on every agent** (`VIGIL_CORE_PUBLIC_KEYS`), and compare its [fingerprint](/fleet/connecting#fingerprints), all eight groups, with **Settings › Core** when you set a server up by hand.
- **Prefer outbound agents over `wss://`.** They open no port. An inbound agent's port 8461 should take connections from Core's address only.
- **Core and its agents run one version and one protocol.** Another protocol is refused before anything is signed.
- **A connection that goes quiet is closed** within 45 seconds and shown as unreachable ([liveness](/fleet/connecting#liveness)); what an agent may answer is held to a size by call, so an agent that was taken over cannot fill Core's memory with one answer.
- **Rotate Core's key with every server connected** (Settings › Core): each agent then stops trusting the old key in the same run.

### Run Core tighter {#run-core-tighter}

Core starts and serves with a read-only root file system and without the ability to gain privileges. With these lines in the `vigil` service of your compose file, the only places it can write are its data directory, `/tmp` and root's home:

```yaml
    ports:
      - "127.0.0.1:8460:8460"      # only this host's proxy reaches Core
    read_only: true
    tmpfs:
      - /tmp
      - /root
    security_opt:
      - no-new-privileges:true
```

`/tmp` holds registry logins and build secrets for the length of one run; `/root` holds what a server terminal on Core's host leaves in the shell's home. Both are gone when the container stops. Keep the capabilities Docker gives by default: Core reads and removes app folders whose files belong to other users, which a container without them cannot.

Every change to Vigil is checked to start this way. An agent's container was not tried like this: it also writes to `/etc/vigil` and, for sandboxes, `/var/lib/microsandbox`.

## Upgrades from the app

Core upgrades itself and its agents only to an image that carries a signature made with the release key and names that image's digest; the host then pulls that digest and nothing else. What that leaves:

| | |
|---|---|
| **The key** | Core carries the project's public key. `VIGIL_UPDATE_KEY` replaces it: whoever sets Core's environment decides whose releases it runs |
| **Allow unsigned images** | off unless an admin turns it on in **Settings › Core**. While it is on, the registry decides what runs. Leave it off unless you build your own images, and turn it off again after |
| **Another registry** (`VIGIL_UPDATE_REGISTRY`) | may be on your network and plain http. The signature check is the same there: a registry, or someone between, can keep a new version from you, but cannot make Vigil run an image the key did not sign |
| **Going back** | never from the app: an older version is refused, and an image that says another version than the one chosen is not started |
| **A version withheld** | a registry that hides a newer release leaves you on the one you run. Read the release notes somewhere other than your own registry now and then |

For the agents:

- Give every agent Core's key (`VIGIL_CORE_PUBLIC_KEYS`). The commands Vigil shows carry it. An agent without one listens on loopback only and dials only a `wss://` address or its own host; there it trusts and pins the first Core it meets.
- Use `wss://` for outbound agents. The session is sealed either way, but over `ws://` anyone on the path sees which keys talk and can cut the connection.
- If Core's key may have leaked, **Rotate Core's key** with every server connected: each agent then refuses the old key. Check the run: a server that says "Still trusts the old key" needs its agent upgraded or reconnected.
- If an onboarding key may have leaked, delete it in **Settings › Onboarding keys**. Servers it added stay; no new one can use it.

## Metrics

`GET /metrics` is off until you set `VIGIL_METRICS_TOKEN` (24 characters at least). It holds no secrets, but it does name your servers and resources: keep the token as you would any. See [Metrics](/observability/metrics).

## Reporting a vulnerability

Report it privately to the maintainers through the repository's security advisories, not in a public issue.

## Related

- [Permissions](./permissions)
- [Vault key and secrets password](./secrets)
