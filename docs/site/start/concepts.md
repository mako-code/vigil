---
title: Concepts
---

# Concepts

A handful of ideas run through all of Vigil. Once you have them, every page of the app and every API call reads the same way.

## Core and agents

**Core** is the one program you install: the web app, the API, the database (SQLite, in the data directory), the scheduler and the monitor. It decides; it does not touch Docker itself.

An **agent** runs on each server and does the work there: Docker, `docker compose`, git, builds, shells, host stats. Core asks it over one connection, which it signs and encrypts end to end:

```txt
                ┌──────────────── Core ────────────────┐
  browser ───►  │ web app · API · database · scheduler │
  CLI, CI ───►  │          embedded agent              │ ──► Docker on Core's host
                └───────▲────────────────────▲─────────┘
                        │ outbound            │ inbound
                   agent on web-1        agent on db-1
                        │                     │
                     Docker                Docker
```

Core and each agent prove themselves to each other with Ed25519 keys. Each side signs a transcript of the whole handshake, and the session then runs over AES-256-GCM keys from a fresh X25519 exchange; a replayed or altered frame ends it. Keys rotate from the app, by schedule, or by API. [Connecting a server](/fleet/connecting) has the details.

## Servers

A **server** is a host with an agent. It is the first thing every other resource names: an app runs on a server, a build builds on one, a terminal opens on one. The server Core runs on is called `local` and is there from the start.

## Resources

Vigil manages eight kinds of **resource**. Each has a name, tags, a description, and a **config**: the settings you see on its Settings tab, the keys under `config:` in a blueprint's YAML, the body of its `Update…` call. All three are the same thing.

| Resource | What it is |
|---|---|
| [Server](/fleet/servers) | a host with an agent |
| [Swarm](/fleet/swarm) | a Docker Swarm, through its managers |
| [App](/deploying/apps) | what Vigil deploys: a compose project from a compose file kept in Vigil, a host folder or a Git repository, or one image |
| [Sandbox](/deploying/sandboxes) | a microVM from any image |
| [Build](/deploying/builds) | an image built from git or a Dockerfile on a server or a build machine, pushed to registries |
| [Workflow](/automation/workflows) | steps in order: calls, TypeScript scripts, checkouts, groups that run at once |
| [Blueprint](/automation/blueprints) | resources declared in YAML files |
| [Notification channel](/observability/alerts#notification-channels) | where alerts are sent |

A resource can be a **template**: Deploy an app offers apps marked as templates as starting points.

## Reads, writes and executions

Everything Vigil does is one of three kinds of named call, the same for the app, the CLI, actions and your own scripts:

- A **read** answers at once and changes nothing: `ListApps`, `GetServer`, `GetAppLog`.
- A **write** changes config and answers at once: `CreateApp`, `UpdateApp`, `CreateTag`.
- An **execution** starts work: `DeployApp`, `RunBuild`, `PruneImages`. It answers at once with a **run** that tracks the work, and streams its log as it goes.

Every call is `POST /api/v1/<Name>` with a JSON body. The [API reference](/reference/api/) lists all of them.

## Activity

A **run** is Vigil's record of something that happened: every execution, and every write that changed something. It says what ran, on what, by whom, when, whether it worked, and the log of each stage (with secrets hidden). A write keeps the config before and after, as YAML.

**Activity** (under Watch) lists them all; each resource's **Runs** tab lists its own; see [Activity](/observability/activity). Who signed in, who changed a permission and who read a secret are in a separate record, the [Audit log](/security/audit-log), for admins and auditors.

## Permissions

Every person (and every API key, which acts as the person who made it, never with more than they have) has a **level** on each resource:

| Level | May |
|---|---|
| None | not see it |
| View | see it, its state and its config |
| Operate | run it: deploy, restart, build |
| Manage | change and delete it |

Five **specific** permissions are granted on top, because they reach inside a server: **Terminal**, **Attach**, **Inspect**, **Logs** and **Processes**. No level implies them. Admins may do everything. [Permissions](/security/permissions) covers how levels are granted to people, groups and roles, per resource or per type.

## Secrets

Any config can say `${{ secrets.NAME }}`, and Vigil fills in the value of that name when it runs. A **secret** is filled in on the way out and never shown back: logs, Activity, inspect output and the browser see it hidden. A name can have another value in each **environment** (staging, production), lives in a **folder**, and keeps every value it ever had as a version. Secrets are sealed in the database. See [Secrets](/secrets/).

## Alerts

Vigil watches the fleet and opens an **alert** when something needs a person: a server unreachable, a disk at 95%, a deploy that failed, a container that stopped. An alert stays open until the thing resolves, and **notification channels** send it where you will see it. See [Alerts and notification channels](/observability/alerts).
