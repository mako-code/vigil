---
title: Servers and agents
---

# Servers and agents

A **server** is a host Vigil manages, through the agent running on it. Everything else Vigil runs is placed on a server: apps, builds, sandboxes, terminals. This page covers what a server shows and what you set on it; [Connecting a server](./connecting) covers bringing one in.

## The server Core runs on

Core carries an agent of its own and manages its own host with no extra container. That server is called `local` (`VIGIL_LOCAL_SERVER_NAME` changes the name; `VIGIL_LOCAL_AGENT=false` turns it off, for a Core that should manage only other hosts).

## The servers list

**Servers** shows each server as a card: its state, its live CPU, memory and disk, and how many containers run. A server that is away says **Unreachable**, with the error on hover and when it was last seen.

| State | Means |
|---|---|
| **OK** | connected |
| **Unreachable** | Core cannot reach it, or it cannot reach Core |
| **Disabled** | turned off in its settings: Core does not connect and nothing runs there |

## A server's page

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/server-dark.jpg">
  <img src="../public/shots/server-light.jpg" alt="A server's page: what is on it, its open alerts and its details">
</picture>

A server's page has these tabs:

- **Overview**: an **Agent upgrade** section while a newer agent is out (see [Upgrading Vigil](/operations/upgrading)), what runs on it (each row opens its page; a compose project or a container Vigil does not manage has **Adopt**), the busiest containers while something works, what has no server yet with **Place it here**, its **Usage** (CPU, memory and each disk now, with the disks its agent's container [cannot read](./connecting#every-disk) named under them, then CPU and memory over the last 10 minutes, 1 h, 6 h, 24 h or 7 d, and the network in a line), and its **Processes**, folded until you open them (with the **Processes** permission). Beside them: its open alerts, its **Details** (address, connection, system, kernel, architecture, CPU, memory, Docker and Compose versions, agent, how long it has been up) and its recent runs.
- **Containers**: every container on it, with its app; start, stop, restart, and a shell. Under them, its **Compose projects**, the ones Vigil does not manage marked, with **Adopt as an app**.
- **Images**, **Networks** and **Volumes**, each a tab of its own: see [Containers, images and networks](./docker) and [Volumes](./volumes). **Networks** shows its networks, a **Map** of which ports reach which containers, or every published **Port**, as you choose at its top.
- **Sandboxes** lists the [sandboxes](/deploying/sandboxes) on this server. Open it before you create your first one to see whether the server is ready and what you need to set up.
- **Runs**: every run on it.
- **Settings**.

`/servers/<id>?tab=containers&at=compose` opens the Containers tab at its compose projects.

A server whose agent runs with `VIGIL_DOCKER=off` says **Docker off** in its header and has no Containers, Images, Networks or Volumes tabs: see [An agent without Docker](./connecting#without-docker).

While one of its [maintenance windows](/observability/maintenance) is open, its header says **In a maintenance window**.

The header's **Clean up** menu removes what nothing uses (stopped containers, images, networks, anonymous volumes), the build cache, or everything unused, each asked first. **Terminal** opens a shell on the server (with the **Terminal** permission). The **⋮** menu beside them has **Start all containers**, **Restart all containers** and **Stop all containers**, and **Rotate keys…** for its agent, then rename, copy, tags, export and delete.

### Read the load charts

Open **Overview** and find **Usage**. **Live** covers the last ten minutes. Choose **1 h**, **6 h**, **24 h** or **7 d** to review earlier readings. Vigil remembers the range in this browser.

The lines average nearby readings to fit the chart. The average and peak figures use the individual samples returned by Core, so a short spike can exceed the highest point on the line. Core samples long histories to limit the response size. A gap means there was no reading in that interval.

When you change the range, the previous chart keeps its time label until the new readings arrive. If the request fails, choose **Try again**. An empty range displays a message instead of reporting zero load.

## Settings

The **Settings** tab groups what you set on a server. Each setting has its name in a blueprint file beside it:

| Setting | YAML | |
|---|---|---|
| **Connection** › Agent address | `address` | inbound only: `ws://host:8461` (or `wss://`); empty for an agent that dials Core |
| **Connection** › Accept any TLS certificate | `insecure_tls` | for a `wss://` address with a certificate of your own |
| **Connection** › Enabled | `enabled` | off: Core neither connects nor runs anything there |
| **Connection** › Address for links | `public_address` | the address people reach published ports at; the app's links to ports use it |
| **Connection** › Region | `region` | a label |
| **Connection** › Rotate keys automatically | `rotate_keys` | the daily key rotation includes it (on by default) |
| **Monitoring** › Collect stats | `collect_stats` | its CPU, memory and disk over time |
| **Monitoring** › CPU, memory and disk warning and critical | `cpu_warn_at`, `cpu_critical_at`, `memory_warn_at`, … | the lines the alerts below cross |
| **Monitoring** › Ignore mounts | `skip_mounts` | mount points left out of disk stats |
| **Housekeeping** › Prune images daily | `prune_images_daily` | prunes untagged images no container uses every day at 04:30; off for a new server |
| **Secrets** › Environment | `secret_environment` | the [secret environment](/secrets/environments-and-folders#which-environment-a-resource-reads) its apps read unless they choose their own; **Base values only** by default |
| **Links** | `links` | addresses shown on its page |

### Alerts

A server raises alerts for what it sees, each one a switch under **Alerts**:

| Switch | YAML | Alert | Default thresholds |
|---|---|---|---|
| When it can't be reached | `alert_unreachable` | **ServerUnreachable** | |
| When CPU crosses a line | `alert_cpu` | **ServerCpu** | Warning at 90%, Critical at 99% |
| When memory crosses a line | `alert_memory` | **ServerMem** | Warning at 75%, Critical at 95% |
| When a disk fills | `alert_disk` | **ServerDisk** | Warning at 75%, Critical at 95% |
| When its agent's version differs from Core's | `alert_version` | **ServerVersionMismatch** | |

**ServerDisk** opens for each disk under **Usage**. One named there as **Not measured** raises none until the agent's container [can read it](./connecting#every-disk).

[Maintenance windows](/observability/maintenance) on a server keep its alerts quiet during planned work.

### Restart unhealthy containers

Turn on **Restart unhealthy containers** (`autoheal`, under **Housekeeping**) and Vigil restarts a container whose health check has said unhealthy for `autoheal_after_s` seconds (120 by default), at most `autoheal_max_per_hour` times an hour (3). Each restart is a `RestartContainer` run that says why, and the app's alert says what Vigil did. A container labelled `vigil.autoheal=false` is left alone, and so is the one Vigil itself runs in.

```yaml
services:
  worker:
    image: acme/worker:2
    labels:
      vigil.autoheal: "false"   # never restarted for being unhealthy
```

### Scan images

Turn on **Scan the images in use daily** (`scan_images`, under **Housekeeping**) and Vigil scans the images its running containers use, once a day; see [Vulnerability scans](/security/scans).

## Disabling and removing

**Enabled** off keeps the server and its resources in Vigil, but Core stops connecting and nothing runs there. **Delete** removes it from Vigil; the agent keeps running on the host until you stop it, and is let in again only with an onboarding key that is still valid. Stop the agent, or delete its onboarding key, so it does not come back.

## Related

- [Connecting a server](./connecting)
- [Server configuration](/reference/resources#server)
- [API: servers and agents](/reference/api/fleet#servers-and-agents)
