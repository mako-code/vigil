---
title: Connecting a server
---

# Connecting a server

To bring a host into your fleet, run Vigil's agent on it. The agent and Core then find each other one of two ways: the agent dials Core (**outbound**), or Core dials the agent (**inbound**). Either way, they prove who they are with keys before anything else is said.

## The quick way

Open **Servers › Connect a server**. The page is a few steps, one under the other; each step you finish folds into one line, and **Change** on that line opens it again. **The new server** beside the steps shows what you chose and what is still needed.

1. **Name it**: the server's name in Vigil, such as `web-1`. Every command carries it. The name is lower case letters, digits and dashes: type `Web 1` and the page says "Connects as web-1."
2. **How it connects**: **The agent connects to Vigil** (outbound, the default), **Over Tailscale** (outbound over your private network) or **Vigil connects to the agent** (inbound). `/servers/new?mode=inbound` opens the page on inbound.
3. **Run the agent**: the command to run on the host, with every value filled in. **Copy** copies it as shown.

Vigil checks the name as the agent will use it. If the name is taken, open the existing server or choose another name. An admin can continue with an existing server that an admin prepared for an agent when it is enabled and has no address or pinned key. Use **The agent connects to Vigil** or **Over Tailscale** for that server. To change the address of an existing inbound server, open its connection settings.

**Outbound.** As the command first shows, Vigil creates an onboarding key named "Connect web-1" that works for 24 hours; you find it in **Settings › Onboarding keys**. Choose **In Docker** (the agent's published image of your Core's version) or **Without Docker** (the [agent as one file](#the-agent-binary), on a host with Docker and git). Run the command, and leave the page open: **The new server** says "Waiting for web-1", and as soon as the agent connects, the page becomes web-1's page. **Open web-1** before then says it is still waiting.

For outbound connections Vigil checks that this command's onboarding key registered the expected server, including its original ID when reusing an existing record. After 45 seconds, check whether the agent is running, can reach Core's address and reports an error in its logs. **Check again** refreshes the connection status with the same key.

**Over Tailscale.** An admin can choose this outbound connection after [setting up private access to Core](/start/installation#tailscale). Join the remote host to the tailnet. Allow it to reach Core’s HTTPS port and check that the host or agent container can resolve Core’s full `.ts.net` name. Choose **Over Tailscale**, check the displayed address, then run the command. It pins Core’s public key, uses a `wss://` connection and leaves the agent’s inbound listener off. If the choice is unavailable, check **Settings › Core** and reopen the wizard once Serve is ready.

**Inbound.** Run the command, then give the agent's address in step 4, **Its address** (`ws://10.0.0.5:8461`), and press **Connect web-1**. Vigil creates the server and connects to the address; once it answers, its key's fingerprint shows as **Its key** (compare it with the agent's log), and the page becomes the server's page. If nothing answers, see [Inbound](#inbound).

Only an admin may create an onboarding key, so for anyone else the outbound choice says "Only admins may create the onboarding key this needs." and the page starts on inbound. Someone who may not create servers sees "You may not connect servers" in place of the steps.

The commands run the agent's published image of your Core's version; to build that image yourself, see [Installation › Building the images](/start/installation#building-the-images). If Core knows itself only as `localhost`, the page warns that another host cannot reach that address: set `VIGIL_PUBLIC_URL` on Core, or open Vigil at an address the server can reach.

## Outbound: the agent dials Core {#outbound}

This is the recommended mode. The agent opens the connection, so the host needs no open port and can sit behind NAT or a firewall. It proves itself with an **onboarding key**, and trusts only the Core key it is given.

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
  ghcr.io/mako-code/vigil-agent:1.1.5
```

| Variable | |
|---|---|
| `VIGIL_CORE_ADDRESS` | Core's address, as `wss://` (or `ws://` on your own network) |
| `VIGIL_ONBOARDING_KEY` | the key that lets a new agent add its own server |
| `VIGIL_CONNECT_AS` | the server's name in Vigil |
| `VIGIL_CORE_PUBLIC_KEYS` | Core's public key (**Settings › Core** shows it); the agent trusts no other |
| `VIGIL_PORT=0` | listen for nothing: this agent only dials |

On first contact the agent adds its server, and Core pins the agent's key. From then on the onboarding key is not needed for that server.

Name the version Core runs (`vigil-agent:1.1.5`, as **Connect a server** writes it), or its digest, never `latest`: Core and its agents run the same version.

The onboarding key never travels in clear: the agent sends it only after Core has proven its key and the connection is sealed. Without `VIGIL_CORE_PUBLIC_KEYS` the agent dials only a `wss://` address (or this host), since nothing else tells it who answers; see the warning under [Inbound](#inbound).

Without its image, run the agent as one file: see [The agent as one file](#the-agent-binary).

## Inbound: Core dials the agent {#inbound}

The agent listens on port 8461; you give Core its address. Use it when the host is easier for Core to reach than the other way round.

```sh
docker run -d --name vigil-agent --restart unless-stopped -p 8461:8461 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /proc:/host/proc:ro -v /etc/vigil:/etc/vigil \
  -e VIGIL_CORE_PUBLIC_KEYS=… \
  -e VIGIL_PROC_DIR=/host/proc \
  ghcr.io/mako-code/vigil-agent:1.1.5
```

Then add the server in Vigil with its address, `ws://web-1.internal:8461`. Core pins the agent's key on first contact.

::: warning An agent with no Core key
An agent that is not given `VIGIL_CORE_PUBLIC_KEYS` trusts the first Core it meets, and pins that key. So it listens on loopback only, and dials only a `wss://` address or this host: no one else can claim it first. Set `VIGIL_TRUST_FIRST_CORE=1` to have it listen or dial anyway, on a network you trust.
:::

An inbound agent answers Core only. It refuses any connection that carries an `Origin` header (a web page open in a browser on that host), holds at most 16 connections that have not proven Core's key, and takes 64 KiB a message from them.

`-p 8461:8461` opens the port on every interface of the host. Only Core needs to reach it: publish it on the address Core comes in by (`-p 10.0.0.5:8461:8461`), or let the host's firewall take port 8461 from Core's address alone.

If the connection is refused, or nothing answers within about 12 seconds, Connect a server says "Nothing answered at ws://10.0.0.5:8461" beside the address, with the error Core got. The server is kept, and Core keeps trying it by itself: it connects on its own once the agent answers there. To change the address, correct it and press **Try again**; Vigil saves it on the server and connects again. Open the server's **Overview** for the diagnosis and recovery instructions. On a phone, **Connection** appears below the instructions and opens the server settings.

## The agent as one file {#the-agent-binary}

The agent is one program, `vigil-agent`, with nothing to install beside it. Each release has it for Linux (amd64 and arm64) and for a Mac with Apple Silicon: `vigil-agent-<version>-linux-amd64` and so on, each signed with the project's key (`<file>.sigstore.json`), as the images are. The agent runs as root, so check the signature before you install it: `cosign verify-blob` answers `Verified OK`, or stops with an error for a file that is not the one released. The release also lists SHA-256 sums (`vigil-agent-<version>.sha256`): they tell you a download is whole, not who made it. Use it on a host where you would rather not run the agent's container, or on a Mac.

```sh
curl -fLO https://github.com/mako-code/vigil/releases/download/v1.1.5/vigil-agent-1.1.5-linux-amd64
curl -fLO https://github.com/mako-code/vigil/releases/download/v1.1.5/vigil-agent-1.1.5-linux-amd64.sigstore.json
curl -fLO https://raw.githubusercontent.com/mako-code/vigil/v1.1.5/cosign.pub
cosign verify-blob --key cosign.pub --insecure-ignore-tlog=true \
  --bundle vigil-agent-1.1.5-linux-amd64.sigstore.json vigil-agent-1.1.5-linux-amd64
sudo install -m 0755 vigil-agent-1.1.5-linux-amd64 /usr/local/bin/vigil-agent

sudo VIGIL_CORE_ADDRESS=wss://vigil.example.com \
  VIGIL_ONBOARDING_KEY=… VIGIL_CONNECT_AS=web-1 VIGIL_CORE_PUBLIC_KEYS=… \
  VIGIL_PORT=0 vigil-agent
```

It takes the same settings as the image (`VIGIL_*`, [Configuration](/start/configuration#agent)). What it runs for you must be on the host: `docker` with its compose and buildx plugins for apps and builds, `git` for repositories, `msb` for sandboxes. As root it keeps its keys and apps' folders in `/etc/vigil`, as any other user in `~/.vigil`. Run it under your service manager (a systemd unit with `Restart=always`) so it starts with the host. `vigil-agent version` prints its version.

From a checkout of Vigil, `npm run agent:go` builds it into `agent/bin/vigil-agent` (Go, as `agent/go.mod` asks).

## What the agent's container is given {#the-agents-container}

The commands above give the agent three things from the host, and nothing else:

| Mount | What for | Can it be less? |
|---|---|---|
| `/var/run/docker.sock` | everything Vigil does with Docker on this server | no. The socket is all of the Docker API, and **whoever holds it is root on the host** (a container can be started with the host's disk in it). An agent that should run no Docker work gets no socket and `VIGIL_DOCKER=off` |
| `/etc/vigil` | the agent's key and the Core keys it trusts (`keys/`), every app's folder (`apps/`), checkouts and builds (`.cache/`), volume backups kept on this server (`volume-backups/`) | keep it at the same path inside and outside: Docker reads an app's relative bind mounts on the host. It holds secrets (each app's `.env`, written for its owner only): no other container should mount it |
| `/proc` as `/host/proc`, read-only | the host's CPU, memory, network and process list, and which disks it has (`VIGIL_PROC_DIR`); see [Every disk of the host](#every-disk) | it is read-only, and it is every process's command line and environment on the host. Leave the mount and `VIGIL_PROC_DIR` out and the server shows the agent container's own view |

### Every disk of the host {#every-disk}

The agent's container has the disk Docker keeps its data on, and the disks of the folders mounted into it. A partition of its own that is not among them (`/home`, `/data`) cannot be measured from there: the server's **Usage** names it under **Not measured**, and no **ServerDisk** alert opens when it fills. To measure it, mount it into the agent's container read-only, anywhere under `/host`, with one more line in its `docker run`:

```sh
  -v /home:/host/home:ro \
```

or, for every partition the host has now or gets later, the host's whole file system:

```sh
  -v /:/host:ro,rslave \
```

The second one lets the agent's container read every file on the host, and Docker Desktop refuses it. For Core's own server, add the same mount to `volumes:` in `compose.yaml` (`- /home:/host/home:ro`). To leave a partition out for good, name it under **Ignore mounts** in the server's settings.

### What it can do

The agent needs no `--privileged`, no added capability, no host network and no host PID namespace, and the commands above give it none. It runs as root in its container because the Docker socket and the folders Docker writes belong to root.

What that leaves, said plainly:

- **The agent is root on its host**, through the socket. So is anyone who can make it act: Core (whoever holds Core's key runs commands on every agent), and every person Core lets deploy on that server.
- **Manage on an app or a build that runs on a server is a shell there, and so is a workflow checkout on it.** An app's pre-deploy and post-deploy commands, a build's pre-build command and a checkout step's commands run as the agent, and a compose file may mount any folder of the host. Give Manage on such a resource, and Attach on its server, only to people you would give the host. [Permissions](/security/permissions) has the levels.
- **`VIGIL_DISABLE_TERMINALS` turns off the server's terminal, not those commands.** It is one way less to reach the host, not a wall.
- **One host per agent.** An agent that held two hosts' sockets would make each as trusted as the other.

What the agent does to keep one app's reach to that app, as far as Docker allows: an app's compose files and env files are taken only from its own folder, links followed; a checkout is never cloned over the agent's root or its keys; no call reads or writes the agent's `keys/` folder; values Core sends for one run (a registry login, a container's environment, build secrets) are kept in files only root reads and removed when the run ends, and whatever a killed agent left behind is removed a day later when an agent starts.

## An agent without Docker {#without-docker}

Start an agent with `VIGIL_DOCKER=off` when it should only run [sandboxes](/deploying/sandboxes) and give you the host: for example a Mac whose Docker Core's own server already manages. The agent then never opens the Docker socket and never runs the docker CLI.

```sh
VIGIL_DOCKER=off VIGIL_PORT=8122 VIGIL_BIND=127.0.0.1 VIGIL_CORE_PUBLIC_KEYS=… vigil-agent
```

Its server is **OK** while it is connected, and its header says **Docker off**. It keeps its **Overview** (usage and details), **Processes**, **Sandboxes**, **Runs** and **Settings**, and its terminal; the Containers, Compose, Images, Networks and Volumes tabs are not drawn, and **Clean up** and **Start all** are not offered. Its lists are empty, and Vigil raises no alert for the missing Docker.

An app cannot be put on it: **Deploy an app** shows the server greyed out with "Docker is off on this server", and saving one there is refused with "The app web cannot run on mac: its agent runs with Docker off (VIGIL_DOCKER=off). Pick a server with Docker." Anything else that needs Docker there (pruning, pulling an image, starting a container) is refused before it starts. Upgrade such an agent by hand.

`VIGIL_DOCKER` takes `on` (the default) or `off`; any other value stops the agent with the reason.

## Onboarding keys {#onboarding-keys}

An onboarding key lets a new agent add its own server. Connect a server makes one for a day; **Settings › Onboarding keys** makes keys that last longer, or that many servers can use (say, for a fleet you set up with a script).

| Option | In the API | |
|---|---|---|
| **Works for** | `expires` | a day, a week, 30 days, or until it is deleted |
| **New servers copy** | `copy_settings_of` | a new server starts with that server's settings (alerts, thresholds, links) |
| **New servers' tags** | `tags` | tags every server it adds gets |
| **Privileged** | `privileged` | may replace the key of a server that already has one with the same name: for an agent reinstalled from scratch. Keep these short-lived |

The key is shown once, when it is made, with the `docker run` command for the host: the [outbound](#outbound) command above, with the key and the name you give in **The server's name** (`my-server` until you change it), and **Copy the command**. Press a key in the list to open it under its row: whether it works, when it ends, what new servers copy, their tags, whether it is privileged and the servers it added, each a link to its page. Turn a key off (**Works**) or delete it (**Delete key**, which asks first) to stop new servers using it; servers it already added are not affected.

```sh
vigil write CreateOnboardingKey '{"name": "edge fleet", "tags": ["edge"], "expires": 1924992000000}'
```

## Keys and rotation

Core and every agent have an Ed25519 key pair. When they connect, each signs a transcript of the whole handshake (both keys, both nonces, both session keys, the protocol number, each side's version, and what Core tells an agent as it lets it in: its server's name and whether to send its onboarding key), the listening side checks the dialer before it signs anything, and the session runs over AES-256-GCM keys from a fresh X25519 exchange, one key for each direction. Every frame is numbered: a replayed, altered, reordered or missing frame ends the connection, so nobody between Core and an agent can quietly remove one (the stop of a run, say).

An agent tells its version only to a Core it has let in. Its port answers `/health` with `{"ok":true}` and nothing else.

Core and its agents speak one protocol, protocol 4, and run the same version. A side that speaks another is refused before anything is signed, in words that name the side to upgrade: "The agent speaks protocol 3; this side speaks protocol 4 only: upgrade this agent to Core's version".

### Fingerprints {#fingerprints}

Wherever Vigil shows a key for you to compare (**Settings › Core**, a server's page, the agent's first log lines, the run of a key rotation) it shows the key's **fingerprint**: the first 16 bytes of SHA-256 over the key, as eight groups of four hex digits.

```
Vigil agent 1.1.5. Public key MCowBQYDK2VwAyEAq0v…
Fingerprint 9c1f:07be:52a4:e8d0:6b3a:41f9:d27c:0e55. Root /etc/vigil
```

Compare all eight groups. What is pinned and checked on every connection is always the whole key; the fingerprint is only what a person reads. Copying a fingerprint in the app copies the whole key.

### Rotation

An agent's key **rotates** in two steps: the agent proposes a new key with a signature by it over Core's challenge, Core pins only a key so proven, and then tells the agent to switch.

- **Rotate keys…** on a server's page (`RotateServerKeys`) rotates one.
- A fresh Vigil has a **Rotate server keys** workflow that runs `RotateAllServerKeys` every day at 06:00. It rotates only servers that are enabled, connected, and have **Rotate keys automatically** on (`rotate_keys`, on by default).
- **Rotate Core's key** in Settings › Core (`RotateCoreKeys`) gives Core a new key, tells every connected agent to trust it, and then to stop trusting the old one. The run lists each server: "No longer trusts the old key 9c1f:07be:…". This host's own agent, which Core runs itself, is among them: it stops trusting the old key too, and Core connects to it with the new one. An agent that was not connected trusts only the old key, so it cannot connect again until you give it the new one in `VIGIL_CORE_PUBLIC_KEYS`; rotate with every server connected. A retired key stays refused after the agent restarts, even while its `VIGIL_CORE_PUBLIC_KEYS` still names it; the agent says so at start.

An agent keeps the Core keys it pinned itself (a first Core, a rotation) in `trusted_core_keys` in its keys folder, and trusts them beside `VIGIL_CORE_PUBLIC_KEYS`. When it starts it says how many: "Also trusting 1 Core key pinned in /etc/vigil/keys/trusted_core_keys". Delete that file to trust only the setting.

A server that is offline during a rotation keeps its old key and is rotated next time.

## A connection that goes quiet {#liveness}

Core and the agent each ping the other every 15 seconds. A side that got nothing back for 30 seconds closes the connection, so a connection that died without saying so (a cable pulled, a NAT that forgot it, a host that froze) is noticed within 45 seconds:

- the server turns **Unreachable**, with "The agent has not answered for 31 s", and calls to it fail at once instead of waiting;
- an outbound agent logs "Core has not answered for 31 s: closing the connection" and dials again, with a pause that grows from 1 to 30 seconds; Core dials an inbound agent again the same way.

`VIGIL_PING_SECONDS` (1 to 300, on Core and on the agent) changes the interval; the limit is always twice the interval.

What an agent answers is held to a size by call: 8 MiB for most calls, 32 MiB for a run's logs or a tail of log lines, 16 MiB for files read whole, 2 MiB for one streamed event. Anything longer (an archive, a file out of a backup, a followed log) streams. An answer over its limit is dropped and the call fails with "The agent's answer to system.stats is 9.0 MiB, more than the 8.0 MiB that call may take: dropped"; a message far over it closes the connection.

## When a server will not connect

| You see | What to do |
|---|---|
| **Unreachable**, "connection refused" | inbound: is the agent running, and port 8461 open to Core? |
| "web-1 expects a different key; use a privileged onboarding key to replace it" | the agent was reinstalled and has a new key. Use a **privileged** onboarding key, or paste its key in the server's settings |
| "The onboarding key has expired", "… is disabled", "… is not valid" | make a new key in Settings › Onboarding keys |
| "Unknown agent key. Connect with an onboarding key, or pin this key on a server first." | the agent dialled without an onboarding key, and Core does not know it |
| "The agent speaks protocol 3; this side speaks protocol 4 only: upgrade this agent to Core's version" | the agent is older than Core: start it from the image of Core's version |
| **Unreachable**, "The agent has not answered for 31 s" | the path between Core and the agent went dead. It is dialled again; look at the network between them if it stays |
| "Refusing to dial ws://…: no Core key is pinned" (in the agent's log) | give the agent `VIGIL_CORE_PUBLIC_KEYS`, or a `wss://` address |
| "Core does not connect to 169.254.169.254: it is a link-local address, where cloud metadata answers" (on the server's page) | the server's address is one Core never dials: a link-local or cloud metadata address, or a name that resolves to one. Give the address the agent listens on; private and loopback addresses are fine |
| "web-1 is dialled by Core at its address; it does not connect itself" | the server is set up inbound: remove its address, or run the agent inbound |
| the agent stops at start, saying it will not listen beyond loopback | an inbound agent with no `VIGIL_CORE_PUBLIC_KEYS`: give it Core's key |
| it connected once, then is refused | Core's key was rotated after the agent was set up: update `VIGIL_CORE_PUBLIC_KEYS` |

**Settings › Diagnostics** shows each server's connection, when it was last seen, and what its engine reports. See also [Troubleshooting](/operations/troubleshooting).
