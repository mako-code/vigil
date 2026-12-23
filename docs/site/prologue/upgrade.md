---
title: Upgrade guide
---

# Upgrade guide

Upgrading Vigil is replacing Core's image (or checkout) and starting it again; Core upgrades its database by itself at start. Then each agent is upgraded to the same version. An admin can do both from the app (**Settings › Core**); [Upgrading Vigil](/operations/upgrading) explains each step in full. This page is the short form: how to prepare, how to upgrade Core and its agents, how to go back, and what a release asks of an existing install.

## Before you upgrade

1. **Back up.** Open **Settings › Backups** and press **Back up now**, or run `BackupCoreDatabase`. Keep the data directory's `keys/` folder too: a database backup without it cannot open its secrets. See [Backups and restore](/operations/backups).
2. **Read the [release notes](./release-notes)** and the [section below](#by-version) for every version between yours and the new one.
3. **Note your version**: **Settings › Core** shows it under **Versions**, and so does `GET /health`.

```sh
curl -s https://vigil.example.com/health
# {"ok":true,"version":"1.1.5"}
```

## Where new versions come from

Core reads the registry the release images are published to (`ghcr.io/mako-code/vigil-core` and `ghcr.io/mako-code/vigil-agent`) once a day, and **Check now** on **Settings › Core** reads it at once. Only full versions such as `1.1.4` are offered; pre-releases only when an admin turns on **Offer pre-releases**. To read a mirror on your network instead, set `VIGIL_UPDATE_REGISTRY`; to release versions you build yourself, see [A private release channel](/operations/private-release-channel).

## Upgrading Core

**From the app:** when Core runs as a container from the vigil-core image, **Settings › Core** offers **Upgrade Core** once a newer version is out. Core backs up its database, checks the image's signature against the release key, and a helper container starts the new Core on the same data. If the new Core doesn't answer its health check within 3 minutes, the helper puts the database and the old Core back. See [Upgrading Core](/operations/upgrading#upgrading-core).

**By hand:** Vigil's `compose.yaml` takes the image from `VIGIL_IMAGE` (`ghcr.io/mako-code/vigil-core:latest` when unset). Pull the new one and recreate the container:

```sh
VIGIL_IMAGE=ghcr.io/mako-code/vigil-core:1.1.5 docker compose pull     # or keep :latest, or :1.1 for its fixes
VIGIL_IMAGE=ghcr.io/mako-code/vigil-core:1.1.5 docker compose up -d
docker compose logs -f vigil                                            # "Vigil Core 1.1.5 on http://…"
```

To check the signature yourself first:

```sh
cosign verify --key cosign.pub --insecure-ignore-tlog=true ghcr.io/mako-code/vigil-core:1.1.5
```

From source:

```sh
git pull
npm ci
npm run agent:go           # the agent Core starts for its own host, at the new version
npm run build -w web
npm run docs:build
# then restart Core
```

Core migrates its database at start; open Vigil and check **Settings › Core** shows the new version.

## Upgrading agents

Upgrade Core first, then each agent, to the same version. Until an agent is upgraded, its server shows a **ServerVersionMismatch** alert; nothing else stops working while the two speak the same protocol.

**From the app:** a server whose agent runs as a container from the vigil-agent image has **Upgrade agent** on its page, and **Settings › Core** has **Upgrade agents** for all of them, one at a time. The agent is swapped for the new version with the same settings and key, and put back if it doesn't connect again within 2 minutes. A server outside its [maintenance windows](/observability/maintenance) waits for one unless you choose **Upgrade now anyway**. See [Upgrading an agent](/operations/upgrading#upgrading-an-agent).

**By hand:** `docker pull ghcr.io/mako-code/vigil-agent:1.1.5`, then remove and run its container again with the same command and the same `/etc/vigil` (it holds the agent's key). See [Upgrading an agent by hand](/operations/upgrading#upgrading-an-agent-by-hand).

The agent Core runs for its own host upgrades with Core: it is in Core's image, and a checkout builds it with `npm run agent:go`.

## Major versions

An upgrade that crosses a major version (`1.x` to `2.0`) may change names the API, the CLI or the settings use ([Compatibility](/reference/compatibility)). From the app it runs only once you tick **I have read the Upgrade guide for these versions**; from the API it needs `"confirm_major": true`. Read the section for every version between yours and the new one first.

## Going back

A database moves to the new version's schema when Core starts, and an older Core refuses to open it after that, without changing it. To go back, stop Core, put back the data directory you backed up before upgrading (the database and its `keys/` folder together), and start the older image. A backup made by a newer Vigil is refused by **Restore**. An agent goes back the same way it went forward: run its container again on the older image with the same `/etc/vigil`.

## By version {#by-version}

### 1.1.5 {#v1-1-5}

Upgrade Core first, then every agent: many of the [fixes](./release-notes#v1-1-5) are in the agent. Until a server's agent is upgraded, a volume restore there still ends with its connection, and Vigil then says that the volume may hold only part of the backup. No database migration or configuration change is needed. Some things behave differently:

- **Secrets in a Compose file** arrive as you stored them. If an app relied on the changed value (`0123` as `83`, `1.10` as `1.1`, `null` as nothing), store that value instead. A secret that is a whole list or map still becomes one where it is all a key holds and Compose takes one there. In a command on one line, a secret with spaces and a sign such as `;` stops the deploy: put the reference in double quotes.
- **API keys for chosen resources** can no longer set, import, move or delete secrets, with **Manage** either. Use a Manage key on all resources. Such keys still deploy apps that name secrets.
- **Plain values.** A value sent with `is_secret: true` to a plain name makes it a secret everywhere. Without it, the name stays plain, as before. If a name was plain by mistake, its old values were readable: replace the credential.
- **A secret sync** where two secrets give the same GitHub name no longer updates that name. Open the sync, look for **Name clash**, and rename one or leave it out. A folder's own secret still wins over one of the same name in a folder below it.
- **Settings.** Look at **Settings › Diagnostics** once: it names settings Core can't read. A time such as `VIGIL_SESSION_IDLE_S=30m`, ignored until now, counts from this version on.
- **`VIGIL_TRUSTED_PROXIES: loopback`** did nothing for a Core in a container. Follow [Behind a reverse proxy](/start/installation#behind-a-reverse-proxy). Lockouts and the networks of admins and API keys then go by each client's own address, so check those networks first.
- **Workflows that react to a failed deploy** now also run when a restart of Core cut the deploy off. One made from **When a deploy fails** starts to roll back: turn it off if you came to rely on it doing nothing.
- **Servers.** Network figures jump to the host's real traffic when the agent runs in a container. A partition the agent can't read, such as `/home`, is shown as **Not measured**: to measure it, see [Every disk of the host](/fleet/connecting#every-disk).
- **Volume backups with stop** are refused, with an alert, when a container started with `--rm` uses the volume: Docker would delete it.
- **Notification channels** that choose alert types don't include `VolumeRestoreIncomplete` until you add it.
- **`vigil validate`** on a folder fails on a Vigil file with a YAML mistake. It passed over such a file before.
- **Moving an app** to another server: on the new one, its project and folder take the app's present name. Set **Project name** first to keep another. When you add a server again as a new record, let it connect before you point its apps at it: they then keep their containers and volumes.
- **An install that was started for the first time with a timezone Vigil can't read** has no default workflows. Create them by hand if you want them: `RunAutoUpdates` every day at 03:00 and `RotateAllServerKeys` every day at 06:00.
- **Going back to 1.1.4** on the same data: decide the waiting approval requests first. 1.1.4 can't read those made or kept by this version.

### 1.1.4 {#v1-1-4}

Upgrade Core first, then every agent: many of the [fixes](./release-notes#v1-1-4) are in the agent. Until a server's agent is upgraded, a rollback there goes by tag and images built on that server are not scanned; the run says so. No database migration or configuration change is needed. Some things behave differently:

- **Two-step sign-in.** People in a group that `VIGIL_SECURITY_POLICY` gives by name are now asked to set it up. Their time to do so counts from the upgrade.
- **Vulnerability policy.** With **All deploys** on, a first deploy and a rollback by hand can now be held up. A rollback that Vigil makes itself after a failed deploy never is.
- **Syslog.** A receiver that asks for a client certificate now shows as failing. Its events were lost before.
- **Deploy if changed** may redeploy an app once, if its settings or secrets changed since its last deploy.
- **Environment values.** A secret that stands alone on its line, or a value you type on the app's page, is now written in quotes where Compose would cut it: `pass #word` arrived as `pass`. The next deploy gives the container the whole value. Lines you put in quotes yourself stay as they are. In a longer line, such a secret stops the deploy with a message that names it.
- **Volume backups with stop** now scale a swarm service to 0 and back. A global service is refused, because it cannot be scaled.
- **Restoring a volume** brings back links that point outside it. When you restore single files, such a link is left out and named.
- **Rotating a swarm config or secret** takes longer, because Vigil waits for each service.
- **Blueprints.** An app that 1.1.3 created from a file without `source` stays as it is until the file says `source: git` (or what it is). An `environment` written as a map with quotes, ` #` or line breaks, and a channel stored by name, show one pending change.
- **Workflows.** A script can no longer start its own workflow.
- **Checks.** Two checks with one name on an app both run, but the next change to its checks asks you to rename one.
- **CLI.** Put options for `vigil ssh` before the server's name: everything after it goes to the server.

At its first start, Core closes alerts of audit destinations that are off or gone, and ends share links and requests of deleted accounts.

### 1.1.3 {#v1-1-3}

Upgrade soon if anyone besides you has an account. Upgrade Core first, then every remote agent: part of the [security fixes](./release-notes#v1-1-3) is in the agent. No database migration or configuration change is needed. Some things now ask for more than they did:

- **Run service** with a command of your own needs **Terminal** on the app. Give it to the people who use it, on the app or on its server.
- An app or a build whose last saver no longer holds **Attach** on its server says so in place of its files. Someone who holds Attach saves it once.
- A key or a person with **Manage** on a secret but no **Reveal** can no longer make it plain, or move it to a folder where they hold Reveal.
- A blueprint with **Delete what the files leave out** on fails when one of its paths cannot be read, or holds no blueprint file. Take a path that is gone out of its **Resource paths**.
- A deploy whose Git submodules cannot be updated now fails; it used to go on with their old code. Check that the server can reach each submodule's address.
- A script that passes `vigil` an option it does not know, or `vigil run` a parameter the call does not take, now stops with exit status 1.

### 1.1.2 {#v1-1-2}

From 1.1.1, upgrade Core first, then update each remote agent to 1.1.2. Core includes the local agent. Keep your existing data directory and agent keys. This [patch](./release-notes#v1-1-2) requires no database migration or configuration changes. Automation defaults are unchanged.

### 1.1.1 {#v1-1-1}

Upgrade Core first, then update each remote agent to 1.1.1 for the [terminal fix](./release-notes#v1-1-1). Core includes the local agent. Finish any work in active terminal sessions before restarting an agent. Keep your existing data directory and agent keys. This patch needs no database migration or configuration changes.

### 1.1.0 {#v1-1-0}

This is the [first public release](./release-notes#v1-1-0). Start with an empty data directory and follow [Installation](/start/installation). Use version `1.1.0` for Core and each agent. Databases from private development builds are unsupported. Keep them separate from the new installation.

When you deploy your first app, review **Deploy now** and future GitHub pushes separately. Turning off the first deployment leaves push deployments enabled. Apps default to automatic rollback if deployment verification fails. If you create a rollback workflow from the template, an empty app name filter matches every app.
