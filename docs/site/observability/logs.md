---
title: Logs
---

# Logs

Your containers' output is a click away wherever they appear: an app's services, a container, a swarm service, a sandbox. Logs follow live as they are written, search across lines, and download as a file. Reading them needs the **Logs** permission on the server or swarm (or on the app or sandbox).

## In the app

- An app's **Logs** tab: every service at once, or the ones you choose, each line marked with its service.
- A container's page, a swarm service, a sandbox's page.
- An Overview shows the latest few lines, live.

Each opens on the last lines and follows from there. A log is a stream: lines appear at the bottom and nothing moves under you. **Search** keeps the lines holding your words; **Download** saves what is shown as a `.log` file.

If a stream ends, the log view names the source and shows **Ended** or **Interrupted**, plus the last receipt time if it received a line. For example, **2 of 3 live** means two sources are still connected. Choose **Try again** beside the affected source to reconnect it. Earlier lines remain visible and the other streams continue. A quiet source can still be live.

When the connection is lost and comes back, the last lines are read again. If more was printed meanwhile than that, a line in the log says **Lines are missing here** at the place. Press Enter in the search to look through the whole log.

## From the CLI

```sh
vigil app logs web               # the last 200 lines of every service of the app
vigil app logs web -n 50
vigil app logs api -f            # followed
```

## From the API

| Read | |
|---|---|
| `GetAppLog` | an app's services: `services`, `tail` (300 by default, at most 10,000), `timestamps` |
| `GetContainerLog` | any container on a server: `tail` (500 by default, at most 20,000) |
| `GetSwarmServiceLog` | a swarm service, from every node its tasks run on: `tail` (200, at most 20,000) |
| `GetSandboxLog` | a sandbox: `tail` (300, at most 20,000); `source` is `app` (its own output), `system` (msb's) or `all` |

Each has a `Search…` twin that takes `terms` (matched without regard to case, after secrets are hidden), with `combinator` (`And`: a line must hold every term; `Or`, the default: any one of them) and `invert`, which keeps the lines that do not match instead: with `Or`, the lines that hold none of the terms; with `And`, the lines that lack at least one. With no terms, every line is returned, whatever `invert` says:

```sh
vigil read SearchAppLog '{"app": "web", "terms": ["error", "timeout"], "combinator": "Or"}'
```

The secrets an app or sandbox was given are hidden from its log lines before they reach you, in the app, the CLI and the API.

## Run logs

What a deploy, build or workflow printed is not your container's log: it is the run's, kept in its [run](./activity) and shown on the resource's **Runs** tab.

## Related

- [Permissions › Specific permissions](/security/permissions#specific-permissions)
- [Docker events](/observability/activity#docker-events)
