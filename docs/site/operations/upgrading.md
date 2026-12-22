---
title: Upgrading Vigil
---

# Upgrading Vigil

You can upgrade Vigil's agents and Core from the app. Vigil checks the new image's signature, swaps the container, waits until the new version works, and puts the old one back if it doesn't. This page covers where new versions come from, how each upgrade works, who may run one, and how to upgrade by hand when the app can't. [Compatibility](/reference/compatibility) says which versions work together.

Before you upgrade across versions, read the [Upgrade guide](/prologue/upgrade) for what changes in between. The [Release notes](/prologue/release-notes) list what each version brings.

## Where new versions come from

Core reads the registry the release images are published to: by default `ghcr.io/mako-code/vigil-core` and `ghcr.io/mako-code/vigil-agent`. It asks nowhere else. Only full versions count, like `1.1.0`. The moving tags (`1.0`, `latest`) and pre-releases (`1.1.0-rc.1`) don't, unless an admin turns on **Offer pre-releases**.

Core checks once a day by itself. To check now, open **Settings › Core** and press **Check now**. The page shows:

- the version this Core runs,
- the newest Core and the newest agent,
- the release channel it reads and when it last read it,
- links to **Release notes**, **Breaking changes** (the Upgrade guide) and **How to upgrade** (this page),
- every agent with its server's state and its version, `1.1.0 out` beside the ones behind,
- beside them, Core's identity and addresses (pressing the key fingerprint copies the whole key) and the latest
  upgrades and checks.

A server whose agent is behind says so beside its version, on the **Servers** list and on its page: `v1.0.0 · 1.1.0 out`.

To read the images from somewhere else, such as a mirror on your network, set `VIGIL_UPDATE_REGISTRY` (see [Configuration](/start/configuration)). To release versions you build yourself into a registry on your own machine, see [A private release channel](/operations/private-release-channel). To stop the daily check, set `VIGIL_UPDATE_CHECK=false`.

Vigil reads the release channel without a login. When its registry gives no token, **Last check** says so in Vigil's words, with the registry's own beside them:

```txt
The release channel could not be read: its registry gave Vigil no token, so it may be private. Vigil reads the channel without a login: set VIGIL_UPDATE_REGISTRY (or VIGIL_UPDATE_CORE_IMAGE and VIGIL_UPDATE_AGENT_IMAGE) to a registry or mirror it can read without one. The registry said: ghcr.io gave no token for mako-code/vigil-core (403)
```

The default registry, `ghcr.io`, is only ever asked over https at a public address. A registry you name in `VIGIL_UPDATE_REGISTRY`, `VIGIL_UPDATE_CORE_IMAGE` or `VIGIL_UPDATE_AGENT_IMAGE` is trusted as one in `VIGIL_REGISTRY_ALLOW` is: it may be on your network, and plain http when https can't be spoken there.

## The signature check

Every release image is signed with cosign and the project's key (`cosign.pub` in the repository; Core carries a copy). Before anything is pulled, Core:

1. reads the image's digest from the registry,
2. finds the image's signature in the registry,
3. checks that the signature was made with the release key **and** names that digest.

Then the server pulls exactly that digest (an agent refuses an upgrade whose image is named by a tag), and the image must say it is the version you chose (each release carries its version inside, covered by the signature). A signature names an image, not a version, so this stops a registry from offering an older release under a newer version's tag:

```txt
192.168.1.20:5000/vigil-agent@sha256:8c93000e… says it is version 1.0.0, not 1.1.0: a registry offered another release under this version's tag. Nothing was started.
```

The helper checks once more before it swaps anything: the image must be on the host under that digest, be the image for what it replaces (an agent is never swapped for Core's image), and say the version asked for.

Upgrades only go forward: an agent that already runs the version, or a newer one, is left as it is, and Core refuses a version it runs or an older one. To go back, restore a backup made by that version.

The run says what it checked:

```txt
192.168.1.20:5000/vigil-agent:1.1.0 is sha256:8c93000e…
Signature checked: a sigstore bundle signed with the key (key G2FmYDgTRQoU…)
```

An image with no signature is refused:

```txt
ghcr.io/mako-code/vigil-agent:1.1.4 is not signed (the registry holds no signature for it). Nothing was pulled.
An admin can allow unsigned images in Settings › Core.
```

An admin can turn on **Allow unsigned images** in **Settings › Core**, for images you build yourself. Vigil asks you to confirm first, and while it is on the Core page's header and the Settings overview say so in amber. A signature that doesn't verify is always refused, whatever that setting says. Turning it on or off is a `policy.changed` event in the [audit log](/security/audit-log), with what it was and what it is.

## Upgrading an agent

An agent can be upgraded from the app when it runs as a container from the `vigil-agent` image, as [Installation](/start/installation#the-agent) sets it up. Open its server's page: while a newer agent is out, the Overview has an **Agent upgrade** section. Press **Upgrade agent**. The dialog says what happens, then:

1. Core checks the signature, and the agent pulls the image.
2. The agent starts a short-lived **helper** container, named after it (`vigil-agent-upgrade`). The helper runs from the agent's current image, the one known to work.
3. The helper stops the agent and renames its container `vigil-agent-before-upgrade`. It keeps it, stopped.
4. The helper starts a new container on the new image with the same name, settings, environment, mounts, published ports, restart policy and networks. `/etc/vigil` comes along, so the new agent has the same key.
5. The helper waits for the new agent to connect to Core. Core lets it in only with the key it pinned for the server, so a connected agent is the same agent.
6. Connected: the helper removes the old container, and the run ends with the new version.

If the new agent stops, or doesn't connect within 2 minutes (`VIGIL_UPGRADE_TIMEOUT_S`), the helper rolls back: it removes the new container, renames the old one back and starts it. The run fails and says why, with the new agent's last log lines:

```txt
Rolling back: The new agent did not connect to Core within 120 s. Its last lines:
…
Started the old container again as vigil-agent
edge-1 was not upgraded; it was rolled back to 1.0.0
```

The helper removes itself once Core has read what it did.

### Several agents at once

**Settings › Core** lists every agent with its version. **Upgrade agents** upgrades the ones behind, one server at a time with a 10 second pause between them, and stops at the first that fails. A server outside its maintenance windows is skipped.

### Who may upgrade

- An agent: **Manage** on its server. **Upgrade agents** needs Manage on each server it upgrades.
- Core, and the settings in **Settings › Core**: an admin.
- An [API key](/security/api-keys) below **Manage** can't upgrade anything: an agent upgrade needs Manage, and a **View and operate** key never has it.

### Major versions

An upgrade that crosses a major version (`1.x` to `2.0`) can break things, as semantic versioning says. The dialog then links the Upgrade guide and asks you to tick **I have read the Upgrade guide for these versions** before it runs. From the API, such an upgrade needs `"confirm_major": true`; without it, the answer says so:

```txt
Going from 1.4.2 to 2.0.0 crosses a major version (1 to 2): read the Upgrade guide (/docs/prologue/upgrade) and confirm to upgrade edge-1's agent
```

### Maintenance windows

A server with [maintenance windows](/observability/maintenance) is upgraded only inside one. Outside them, the dialog says so and its button is **Upgrade now anyway**. From the API, pass `"anyway": true`.

### From the API

```sh
curl -s https://vigil.example.com/api/v1/UpgradeAgent \
  -H 'x-api-key: K-…' -H 'x-api-secret: S-…' -H 'content-type: application/json' \
  -d '{"server": "edge-1"}'
```

`UpgradeAgent` takes `server`, and optionally `version` (the channel's newest by default), `timeout_s`, `confirm_major` and `anyway`. `UpgradeAgents` takes `servers` (all agents behind, by default) and `pause_s`. `CheckForUpgrades` reads the channel; `GetUpgradeStatus` and `GetAgentUpgrade` say where things stand. See the [API reference](/reference/api/system).

## Upgrading an agent by hand

The app can't upgrade:

- **The agent inside Core.** It upgrades with Core.
- **An agent that doesn't run in a container** (a service, a checkout), or runs from another image. Its **Agent upgrade** section says why, and how to do it by hand.
- **An agent started with `docker run --rm`.** Docker removes it when it stops, so there would be nothing to go back to: the upgrade is refused before anything is touched. Start it again without `--rm`.

For an agent container, pull the new image and start it again with the same settings and the same `/etc/vigil`:

```sh
docker pull ghcr.io/mako-code/vigil-agent:1.1.4
docker rm -f vigil-agent
docker run -d --name vigil-agent --restart unless-stopped \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /etc/vigil:/etc/vigil \
  …the same settings as before… \
  ghcr.io/mako-code/vigil-agent:1.1.4
```

To check the signature yourself first:

```sh
cosign verify --key cosign.pub --insecure-ignore-tlog=true ghcr.io/mako-code/vigil-agent:1.1.4
```

## Upgrading Core

### Core in a container

When Core runs as a container from the `vigil-core` image, **Settings › Core** offers **Upgrade Core** while a newer Core is out (admins only). Core can't replace itself while it runs, so a helper does it:

1. Core backs up its database, encrypted as every backup is (see [Backups and restore](/operations/backups)). If the backup fails, nothing else happens.
2. Core checks the signature, and its own agent pulls the image.
3. The helper (`vigil-upgrade`, from Core's current image) stops Core and keeps its container, stopped, as `vigil-before-upgrade`.
4. It copies the database aside (`<data dir>/upgrade/before`), now that nothing writes to it.
5. It starts the new Core on the same data directory, with the same settings, and waits up to 3 minutes for its health check (`/health`) to answer with the new version.
6. Healthy: it removes the old container and the copy. The new Core finishes the run.

Vigil is away for about a minute; the page comes back by itself. If the new Core doesn't answer in time, the helper removes it, puts the database back as it was, and starts the old Core again, which finishes the run as failed and says why. The new Core may have changed the database at its first start; that is why it is put back.

If the new Core doesn't come up, the copy of the database goes once it is back in place.

### Core run by docker compose

The new container keeps the compose project's labels, so a plain `docker compose up` sees no change and leaves it running. But your compose file still names the old image: the next time compose makes the container again (after a change to the file, a `down` and `up`, or with `--force-recreate`), the old version starts. Vigil sees the labels and says so:

- before the upgrade, in the upgrade's dialog and on **Settings › Core**: which file and service, and the line to put in it;
- after it, on **Settings › Core** and in the run: the exact line, by digest, with **Copy the line**:

```txt
Core runs from /srv/vigil/compose.yaml, service vigil, and was upgraded from 1.0.0 to 1.1.0 here; change its image line to the one below (or the new tag, image: ghcr.io/mako-code/vigil-core:1.1.0), or 1.0.0 comes back the next time compose makes the container again (after a change to the file, a down and up, or with --force-recreate).
image: ghcr.io/mako-code/vigil-core@sha256:4f1c…
```

With the `compose.yaml` Vigil ships, you can set `VIGIL_IMAGE` instead of editing the file:

```sh
VIGIL_IMAGE=ghcr.io/mako-code/vigil-core:1.1.4 docker compose up -d
```

The note goes once compose has made the container again from the file.

To start an older version on purpose, restore the data directory from before the upgrade ([Going back](/prologue/upgrade#going-back)), name the old image and tell compose to make the container again: `docker compose up -d --force-recreate`. Without that flag compose may leave the newer one running.

If an older Core starts anyway, Core raises one **Core downgraded** alert (`CoreDowngraded`) at start, naming the line to fix. It stays open until Core runs the version it was upgraded to again.

### Core from a checkout

When Core runs with Node from a checkout, the app offers nothing it can't do: **Settings › Core** shows the commands instead. Back up first (**Settings › Backups**), then in the checkout:

```sh
git pull
npm ci
npm run agent:go
npm run build -w web
npm run docs:build
```

Restart Core. It upgrades its database by itself at start. Check that **Settings › Core** shows the new version.

## When something is left behind

An upgrade cleans up after itself. If a host restarted in the middle of one, you may find:

| Container | What it is | What to do |
|---|---|---|
| `<name>-upgrade` | the helper; its log says how the upgrade ended | `docker logs <name>-upgrade`, then remove it |
| `<name>-before-upgrade` | the old container, stopped | if the new one runs well, remove it; if not, remove the new one and `docker rename` this one back, then start it |
| `<data dir>/upgrade/before` | Core's database from before the upgrade (Core deletes it when it finishes the run) | if Core runs well on the new version, delete it |

The next upgrade of the same container removes a `-before-upgrade` left by an earlier one. One upgrade of a server's agent runs at a time: another started meanwhile is refused until the first ends.
