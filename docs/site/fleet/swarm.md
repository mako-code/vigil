---
title: Swarm
---

# Swarm

Vigil manages Docker Swarm through its managers. A **swarm** resource names the swarm's manager servers; through them Vigil shows its nodes, services, tasks, apps, configs and secrets, and [apps](/deploying/apps) can deploy onto it instead of onto one server.

## A swarm in Vigil

You need at least one of the swarm's managers as a [server](./servers) in Vigil. Then:

- Open **Fleet › Swarms** to add your first swarm. Name its manager servers in the order you want Vigil to try them.
- If no swarm runs on its first manager yet, the swarm's page offers **Start a swarm on web-1** (`InitSwarm`) to whoever has **Manage** on that server: it becomes the first manager of a new swarm.

```yaml
kind: Swarm
name: prod
config:
  servers: [manager-1, manager-2]
```

To add a node, `GetSwarmJoinCommand` (or the swarm's page) gives the `docker swarm join` command for a worker or a manager; run it on the host. The command holds the swarm's join token, so each time it is read is written to the [audit log](/security/audit-log) (`secret.revealed`, which token, never the token). **Leave the swarm** (`LeaveSwarm`) takes a server out.

## A swarm's page

A swarm's page opens on **Overview**, and has six more tabs:

- **Overview**: nodes ready, services at their replica count, tasks running and the swarm's CPU and memory, then its open alerts (when there are any), its first services, its nodes, what Vigil runs on it (its stacks, each a link to its app) and its managers, with the one that answers.
- **Nodes**: each node's role, address, state, availability, capacity, the tasks it runs and its labels. The **⋮** at a row's end holds **Inspect…**, **Activate**, **Pause** or **Drain**, **Promote to manager** or **Demote to worker**, **Edit labels…** (`UpdateSwarmNode`) and **Remove from the swarm…** (`RemoveSwarmNodes`, asks first; a node that is down is removed by force).
- **Services**: the services grouped by stack. A stack's head says whether Vigil manages it (its name links to the app) or it was deployed outside Vigil, and holds the stack's **Inspect** and **Remove** (`RemoveSwarmStacks`, asks first). Press a service's name to open its tasks under it (each with its node and what Docker says of it) and its logs, read through the manager from every node its tasks run on, with their search. **All tasks** opens every service's tasks at once; **Wanted now** or **With history** says whether the tasks Docker keeps after they end show too. Each service has **Inspect** and **Remove** (`RemoveSwarmServices`, asks first).
- **Configs and secrets**: the swarm's configs, then its secrets, each with what uses it, its labels and when it changed. **New config** and **New secret** take a name, the contents or the value, labels and templating; **Rotate** and **Remove** are on each row. A config or secret a service uses cannot be removed: its **Remove** says which services use it.
- **Networks**: its overlay networks, the ingress one marked as the routing mesh.
- **Runs**: every change Vigil made to the swarm, a run's output under its row; beside it, the runs here and on its stacks.
- **Settings**: see below.

**Add a node** in the header shows the `docker swarm join` command for a worker or a manager, with **Copy**. **Inspect** (on a node, service, task, stack, config or secret) shows what Docker says about it, in plain words and as the whole answer; a secret's value is never shown.

Who may act: the actions need **Operate** on the swarm, and someone with **View** sees the page without them. The join command for a manager needs **Manage** on the swarm, and **Start a swarm** and **Leave the swarm** need **Manage** on that server. **Inspect** needs the **Inspect** permission on the swarm, and a service's logs need **Logs**.

Its **Settings** hold the managers, **Secrets › Environment** (`secret_environment`: the [secret environment](/secrets/environments-and-folders#which-environment-a-resource-reads) the apps on it read unless they choose their own), alerts, maintenance windows and links.

A swarm whose managers report it unhealthy opens a **SwarmUnhealthy** alert on the second unhealthy check, and so does one none of whose managers is connected; after Core starts, its agents get 45 seconds to connect first (turn it off with **When it is unhealthy** under its alerts, `alert_unhealthy`).

## Deploying onto a swarm

Give an app a swarm instead of a server (`swarm: prod` in a blueprint file):

- An app deploys with `docker stack deploy` through the first connected manager.
- An [image app](/deploying/apps#one-image)'s one service runs **Replicas** copies (`replicas`), and its restart mode becomes the swarm's restart policy.

A failed deploy on a swarm rolls back by itself (`failure_action: rollback`).

## Rotating configs and secrets

Swarm configs and secrets cannot be changed in place. **Rotate** (`RotateSwarmConfig`, `RotateSwarmSecret`) moves the services that use it to a copy with the new contents, makes it again under its own name, and moves them back. Each service is updated twice, so its tasks are replaced twice.

Vigil waits for each update to settle. When a service does not run with the new contents, the rotation stops, every service goes back to what it had, and the run says which one it was: nothing has changed. A task the swarm finds no node for (a placement no node meets, or more replicas than nodes may hold) counts as that after about 40 seconds, and an update that is not through after ten minutes does too. After a rotation, `docker service rollback` goes back to the service as it is, with the new contents.

```sh
vigil run RotateSwarmSecret prod secret=db_password data="…"
```

## Related

- [API: swarm](/reference/api/fleet#swarm)
- [Swarm configuration](/reference/resources#swarm)
