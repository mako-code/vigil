---
title: Containers, images and networks
---

# Containers, images and networks

Vigil shows every Docker object on every server, whether Vigil made it or not, and lets you act on each one. Apps are the way to run things you keep; this page is about looking at and tidying what is there.

## Containers

Check the server count before treating an empty inventory as complete. For example, **1 of 2 servers connected** lists the missing server and links to its connection settings. **Waiting for a connection** means no server in this view is reporting. An empty inventory on a connected server shows **No containers**.

**Containers** (under Fleet) lists every container on every server you can read: its name with its image under it, its state, its server, the app or swarm it belongs to, its published ports, its live CPU and memory, and how long it has been up. Above the table, find a container by its name, image or owner, show only some states (**Running**, **Not running**, **Unhealthy** when one is, each on or off; **All** turns them off), one server or one owner (**Not managed** for those no app owns), and switch between rows and cards. Select several rows to start, restart, stop or remove them at once; removing asks first, with how many.

Point at a row for **Start** or **Restart** and a shell in it; its **⋮** holds the rest: **Stop…** (it asks first), **Logs**, **Shell** and **Inspect**. **New container** makes one from an image on a server you manage. A server's **Containers** tab shows the same list for that server alone. What you see in a row follows your permission on the container's server: without Operate there is no Start or Stop, without **Terminal** no shell.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/containers-dark.jpg">
  <img src="../public/shots/containers-light.jpg" alt="Containers waiting for edge-west, with a link to its connection settings">
</picture>

A container's page has its **Overview** (its latest log lines and mounts beside its load, the container's details, such as its image, ports and **Restart policy**, and what it belongs to), its **Logs** (followed live, searchable, and **Download** as a `.log` file), **Inspect** (its `docker inspect` with secrets hidden), its **Processes** and a **Shell**. The header says how long it has been up and how often it restarted, with **Stop** or **Start**, **Restart** and its **⋮**: **Pause**, the shell on a page of its own, **Attach to its main process**, **Adopt as an app…** (for one no app owns), **Save as an image…**, and **Destroy container** last. Stop and Destroy ask first. On a phone, **Stop** or **Start** and **Restart** are in the **⋮** menu too. A link to a container by its id (`/containers/<server>/<id>`) opens it under its name.

Logs hide secrets too, on every way to read them (the page, the API, the CLI, an AI client): the secrets of the app the container belongs to, and every other value Vigil holds, show as `«secret»`. A search looks at the lines as you see them, so searching for a secret's value finds nothing, whether the guess is right or wrong. A search reads the newest 50,000 lines.

| Execution | |
|---|---|
| `StartContainer`, `StopContainer`, `RestartContainer` | |
| `PauseContainer`, `UnpauseContainer` | |
| `DestroyContainer` | removes it; asks first |
| `StartAllContainers`, `RestartAllContainers`, `StopAllContainers`, … | every container on the server but the one Vigil runs in; the run says it was left alone. Stop and restart take one that is restarting again and again too, and stop takes a paused one |
| `PruneContainers` | removes stopped containers |
| `CommitContainer` | **Save as an image**: the container as a new image (needs Manage on the server) |
| `CreateContainer` | **New container**: a container from a form, on a server you may change |

Each takes the `server` and the `container`'s name:

```sh
vigil run RestartContainer local container=web-app-1
```

What each permission lets you see of a container:

| Permission | |
|---|---|
| View on the server | the container, its state and stats |
| **Logs** | its logs |
| **Inspect** | `docker inspect` |
| **Processes** | its processes, and the host's |
| **Terminal** | a shell in it |
| **Attach** | attach to its main process |

## Images

A server's **Images** tab lists its images in one table: their tags (or the start of the id, for an image with none), when each was made, its size, how many containers use it, and its latest vulnerability scan. The head of the table says how many images there are, how much space they take and how much of it nothing uses, for example "8 images · 369 MB · 5 unused, 228 MB".

The bar above the rows picks **All**, **In use**, **Unused** or **Critical or high** (images whose latest scan found critical or high vulnerabilities; shown once there are any), and **Find an image** searches tags and ids. The choice stays in the address, so `/servers/<id>?tab=images&state=unused` opens the unused ones. The table shows 50 images at a time: **Show 50 more** under it brings the next ones (it says how many are left when fewer remain).

Point at a row, or move the focus into it, for its actions: **Scan** (**Scan again** once scanned; see [Vulnerability scans](/security/scans)), **Add a tag** and **Delete**. Delete stays unavailable, and says why, while a container uses the image. **Add a tag** (Manage on the server) gives the image another `name:tag`, such as `registry.example.com/team/nginx:1.27`: the same image under a second name, nothing is copied.

Press an image's name to see what Docker says about it:

- **Summary** (needs the **Inspect** permission on the server): its id, platform (`linux / arm64 / v8`), when it was made, its size, the command it runs, its working directory and user, the ports it exposes, its volumes, how many variables it sets, its digest (or that it was built here and has none), its tags and labels.
- **Layers**: the commands that made it, each with its size and when it ran (`COPY …`, `RUN apk add …`).
- **Vulnerabilities**: its latest scan, with **Scan again**. Pressing the scan in a row opens the image here.
- **Everything** (with **Inspect**): the whole `docker inspect` answer as JSON, to fold and copy.

**Pull image** opens a dialog. Type a reference such as `nginx:1.27-alpine`, or `registry.example.com/team/app:1.4` for another registry (without one, Docker Hub), pick the **Account** to pull with when the registry is private (the list shows once you have an account in [Settings › Git and registry accounts](/security/secrets#git-and-registry-accounts)), and press **Pull**. The pull's own output streams in under the form, and the image shows in the list when it lands. While it pulls the dialog stays open; then **Pull another** or **Close**.

**Remove unused** removes every image no container uses, stopped ones included, after saying how many go and how much space they take.

| Execution | |
|---|---|
| `PullImage` | **Pull image**: pulls an image onto the server, with a registry account when given |
| `DeleteImage` | **Delete**: removes an image no container uses |
| `PruneImages` | removes dangling images; with `all: true` (**Remove unused**), every image no container uses |
| `TagImage` | **Add a tag**: another `name:tag` for an image (needs Manage on the server) |
| `ScanImage` | **Scan**: a vulnerability scan of the image |

```sh
vigil run PullImage server=local image=nginx:1.27-alpine
vigil run TagImage local image=nginx:1.27-alpine target=registry.example.com/team/nginx:1.27
```

## Networks and ports

A server's **Networks** tab shows its networks three ways. Pick one in the tab's bar; the choice stays in the address (`?view=map`, `?view=ports`):

- **Networks**: every network with its driver and scope, its subnet, its flags (internal, attachable) and how many containers are on it, the busiest first and Docker's own `bridge`, `host` and `none` last. **Delete**, under the pointer, removes a network (`DeleteNetwork`); it says why it waits while containers are on the network, and Docker's own three have none.
- **Map** (needs the **Inspect** permission on the server): host ports on the left, containers in the middle, networks on the right, linked. Point at one, or focus it, to light its links: a lit link says the container's address on that network, or the container port a host port reaches. A port claimed twice is drawn in amber. Press a container to open its page, or a network to see what Docker says about it.
- **Ports**: every port a container publishes on this server: the host port, the container and its port, the addresses it listens on (**every address** for `0.0.0.0` and `::`), the app or other owner and the container's state. A port two containers claim is marked, and the line above the table says how many.

Every view reads again every 8 seconds while the window is in view.

With the **Inspect** permission, pressing a network's name (or a network on the Map) shows what Docker says about it: its **Summary** (driver and scope, subnet, gateway, whether it is internal or attachable, IPv6, when it was made, its labels), its **Containers** with their IPv4 and MAC addresses (a container opens its page; Docker's own load balancers and sandboxes are listed without one), and **Everything**, the JSON.

**New network** (Manage on the server) creates one (`CreateNetwork`): its **Name** (letters, digits, dots, dashes and underscores, such as `backend`), the **Driver** (bridge for one host, overlay across a swarm, macvlan on the LAN, or ipvlan), a **Subnet** such as `10.20.0.0/24` when Docker should not pick one, and whether it is **Internal** (no way out to the internet) or **Attachable** (containers outside a swarm service may join an overlay network). A name or subnet Docker would refuse is said under its field before anything is sent. `PruneNetworks` (in **Clean up**) removes every network no container is on.

`ListPorts` shows every published port across the servers you can read, and which of them clash. New apps check against it before you deploy.

## Docker events

Docker's own event stream from every server (containers starting and dying, images pulled, networks made) is the **Docker events** tab of **Activity**. See [Docker events](/observability/activity#docker-events).

## Pruning

**Clean up** on a server's page lists what can go, each with what it removes:

| In **Clean up** | Execution | What goes |
|---|---|---|
| Prune stopped containers | `PruneContainers` | every stopped container, with its writable layer |
| Prune images | `PruneImages` | untagged images no container uses; with `all: true` (**Remove unused** on the **Images** tab), every image no container uses |
| Prune unused networks | `PruneNetworks` | networks no container is on (`bridge`, `host` and `none` stay) |
| Remove unused anonymous volumes | `PruneVolumes` | volumes with no name that no container mounts, with their data (**Remove unused** on the **Volumes** tab takes named ones too). Needs Manage on the server |
| Prune build cache | `PruneBuildCache` | `docker builder prune`: the build cache of the server's default builder, the one every build on it uses |
| Prune everything unused | `PruneSystem` | stopped containers, unused networks, dangling images and the build cache (never volumes). Needs Manage on the server |

Each asks first. The others need Operate on the server. A server with **Prune images daily** on (`prune_images_daily`, in its settings) runs `PruneImages` every day at 04:30: untagged images no container uses go.

## Related

- [Volumes and their backups](./volumes)
- [Terminals](./terminals)
- [API: fleet](/reference/api/fleet)
