---
title: Verify and roll back
---

# Verify and roll back

`docker compose up` finishing is not the same as your app running. A container can start and crash a second later, sit in a restart loop, or come up unhealthy. So a Vigil deploy does not count until what it started has stayed up, and when it has not, Vigil can put the last good release back in the same run.

## Verify

After compose up (or `docker stack deploy` on a swarm), the agent watches what the deploy started, for **Watch for** seconds under **After deploy** (`verify_s`: 20 by default, at most 900):

| It sees | Then |
|---|---|
| a container restarting, or restarted since the watch began | the deploy fails at once |
| a container that exited with an error | the deploy fails at once |
| a container whose health check says unhealthy, or a paused one | the deploy fails at once |
| a container still starting, or its health check pending | it waits |
| a one-shot container that exited 0 (a migration) | it passes |
| a container whose health check says healthy | it passes |
| a container without a health check, running for 5 seconds without a restart | it passes |

On a swarm, a service that is being updated is watched by the swarm itself, for as long as **Watch for** (at most a minute); the services that did not change need the same 5 seconds. When an update takes longer than **Watch for**, Vigil waits until the swarm is done.

The watch ends early once everything has settled. The run's log has a **Verify** stage that says what it saw:

```txt
▸ Verify
app is healthy
worker is running
migrate ran and exited 0
Settled in 7 s.
```

Set **Watch for** to 0 to skip the watch. Services you list in **Ignore services** are left out of it.

### A health address

Give the app a **Health URL** (`health_url`) and, once the containers have settled, the agent asks it from the server itself until it answers with a status in **Answers that pass** (`health_expect`: `200-399` by default; `200,204` and `2xx` work too) or the window ends. Because the server asks, `http://localhost:8080/health` reaches a port published only on the server.

```yaml
kind: App
name: web
config:
  verify_s: 60
  health_url: http://localhost:8080/health
  health_expect: "200"
```

## Rolling back on failure

With **Roll back when it fails** (`rollback_on_failure`) on, a deploy that fails Verify puts the previous release back in the same run:

- **An app** deploys its last good release again: the files, images and environment of the last deploy that passed. Each service runs exactly the image it ran then, also when its tag (`latest`, say) has moved since.
- **A swarm** service rolls back by itself (`failure_action: rollback`).

Each service goes back to what it ran. After a deploy (or an auto update) of some services only, the others go back to their own last deploy, never to changes you saved and have not deployed.

The run stays failed (what you asked for did not happen) and says it rolled back. An [AppDeployFailed alert](/observability/alerts#alert-types) opens until the next good deploy.

It is on by default.

### If Core restarts during a deploy

Vigil watches a deploy from Core. If Core stops or restarts before the deploy has ended, nobody watched the new release settle, so the run is closed as failed with **Interrupted** as its last step, and nothing is rolled back: the new release may be up and fine, or not. The AppDeployFailed alert says so. Look at the app, then deploy it again or roll back by hand.

Every other run that was going on ends the same way, with its own alert: a build, a workflow or a volume backup.

### Rolled back auto updates

An auto update does not bring the image it was rolled back from again. The next newer image is a new update, with its own [wait](./auto-updates#auto-update).

## Rolling back by hand

Every deploy is kept. An app's **Runs** tab lists its earlier deploys with the commit, files or image each used. **Roll back** on one deploys it again. `vigil app rollback` goes back to the last successful deploy before the current one that ran something else, or to the one you name, and waits for the result:

::: code-group

```sh [CLI]
vigil app rollback web
vigil app rollback web --to 7c1e0a5b2d9f4e8a1b3c6d0e   # an id from ListAppDeployHistory
```

```sh [API]
curl -X POST https://vigil.example.com/api/v1/RollbackApp \
  -H "X-Api-Key: $VIGIL_API_KEY" -H "X-Api-Secret: $VIGIL_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"app": "web", "history_id": "…"}'
```

:::

After a deploy that failed, `RollbackApp` takes the app alone, without `history_id`: it goes back to the last deploy that went well. When the last deploy went well it asks which one you mean, and changes nothing.

### The exact images

Vigil keeps the image each service of a deploy ran, by its digest, and a roll back runs those again. The run's **Images** stage names them:

```txt
▸ Images
web: ghcr.io/acme/web:1 as it ran then, ghcr.io/acme/web@sha256:4f0c…
```

It is for that run only: your compose file keeps its tag, and the next deploy runs what the tag names then.

- `--pull` and `--build` in **Extra up arguments** are left out for the services whose image is known: it is on the server by then.
- When you deploy only a service that is behind a compose profile and it fails, that service is put back with the others.
- An image that is no longer on the server is pulled by its digest. When its registry does not have it any more either, the roll back stops before it touches a container, and says which image is gone.
- An image that was built on the server and pushed nowhere is run again while the server still has it. After that, an app that builds its images builds it again from that release's files; for any other app the roll back stops before it touches a container and says so.
- A deploy from before Vigil 1.1.4 has no digests, except an image app's: a roll back to it runs what its tags name now. So does one on a server whose agent is older than 1.1.4, and the run says so.
- An app from git goes back to its commit. The branch or tag it was deployed from may be deleted.
- Vigil never keeps a secret's value. When a compose file on the server held one, that file cannot be written again as it was, and the roll back is refused with the file's name. Nothing changes on the server.

::: info Who may roll back to what
A release carries who saved the config it ran. Vigil rolls back to it, by hand or by itself, only when that person is Vigil itself or an admin who is not turned off, or is still the person the app runs as, is not turned off, and still holds **Attach** on its server or swarm. Someone whose access was taken away cannot have their old config come back through a rollback. A release from before Vigil kept who saved it goes back only when an admin rolls back to it by hand.
:::

## Related

- [Uptime and certificate checks](/observability/checks): keep asking after the deploy.
- [When to deploy](./webhooks#when-to-deploy)
- [Rollback and promote from CI](/cicd/rollback-promote)
