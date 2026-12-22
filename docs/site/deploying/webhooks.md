---
title: Webhooks
---

# Webhooks

A webhook lets a git host tell Vigil that something changed, so a push, a tag or a release deploys by itself. Every app, build, blueprint and workflow has webhook addresses, and each one decides for itself which events it acts on. Your CI can deploy the same way with a signed request of its own.

On GitHub, the [GitHub App](./github-app) does all of this with no webhook to set up per repository. This page is for every other case, and for a Vigil your git host cannot reach: [Deploying without inbound access](#check-for-new-commits).

## The address

```txt
POST https://vigil.example.com/listener/<host>/<type>/<id or name>/<action>
```

| Part | Values |
|---|---|
| `<host>` | `github`, `gitlab`, `gitea`, `forgejo`, `bitbucket` |
| `<type>` | `app`, `build`, `blueprint`, `workflow` |
| `<action>` | app: `deploy`, `refresh` · build: `build` · blueprint: `refresh`, `apply` · workflow: the branch to listen for (`main`, or `__ANY__`) |

Each resource's **Webhooks** settings show its addresses ready to copy, and so does `GetWebhookUrls`. Point your git host at the address, as a push event, with the content type `application/json`.

Each address sits on one line with a copy button beside it. When it is too long for the line, as on a phone, the middle gives way: `http://vigil.example.com/listener/github/app/66a1f0c2e4b7d9a8c3e5f210/deploy` reads `…66a1f0c2e4b7d9a8c3e5f210/deploy` or `http://vigil.exa…/66a1f0c2e4b7d9a8c3e5f210/deploy`, so the end that tells one address from the next (the id and the action) is always in view. Hold the pointer over it for the whole address; the copy button always copies all of it.

## The secret

Every request must be signed. Vigil checks it with the resource's own webhook secret (**Secret for this app** and so on, under **Webhooks**; `webhook_secret`), or, when it has none, Core's shared one (`VIGIL_WEBHOOK_SECRET`). An [image app](./apps#one-image) takes its own secret only, never the shared one. With neither, every request is refused: an unsigned hook would let anyone who reaches Core deploy.

| Git host | Where the signature goes |
|---|---|
| GitHub | `X-Hub-Signature-256: sha256=<HMAC-SHA256 of the body>`: set the webhook's **Secret** |
| GitLab | `X-Gitlab-Token: <the secret>`: set the webhook's **Secret token** |
| Gitea | `X-Gitea-Signature: <hex HMAC-SHA256>` |
| Forgejo | `X-Forgejo-Signature` or `X-Gitea-Signature` |
| Bitbucket | `X-Hub-Signature: sha256=<hex HMAC-SHA256>` |

Give each resource a secret of its own where you can. A resource that relies on Core's shared secret and has a repository takes deliveries for that repository only; its **Webhooks** settings say when it relies on the shared secret.

## When to deploy {#when-to-deploy}

An app, build or blueprint decides which events it acts on with **When to deploy** (`deploy_on`). Several can be on at once:

| Trigger | YAML | Runs on |
|---|---|---|
| Pushes to | `push: [main, "release/*"]` | a push to a branch matching one of these |
| Tags | `tags: ["v*"]` | a tag pushed that matches; deploys exactly that tag's commit |
| Releases | `releases: true` | a release published on the git host (**Pre-releases too**, `prereleases: true`, for those too) |
| From the GitHub App | `github_app: true` | the [GitHub App](./github-app)'s pushes and releases |
| Check for new commits | `poll: true` | what Vigil finds by asking the repository itself, on a schedule: [Deploying without inbound access](#check-for-new-commits) (apps and builds) |
| A signed request from CI | `ci: true` | a [signed request from CI](#from-ci) (apps) |
| Only manually | `manual: true` | nothing: a person or a workflow runs it |

Saying nothing means pushes to its branch. Naming tags or releases without `push` means only those:

```yaml
kind: App
name: web
config:
  branch: main
  deploy_on: { tags: ["v*"], releases: true }
```

The settings page says it in a sentence as you choose: "Deploys when a tag like v1.2.3 is pushed, and when a release is published."

Patterns: `*` matches within one part of a name (`release/*` takes `release/1.2`, not `release/1/2`), `**` across parts, `?` one character, `[0-9]` one of a set. A pattern has at most 200 characters and 8 wildcards. A tag or release deploys exactly that tag's commit, and a tag and its release are one run. A tag you move to another commit deploys again. When you push a branch and a tag together, each one that a trigger takes runs, one after the other; a newer push to a branch cancels the build of that branch that is still running, and no other.

A push to an app deploys it **if changed**: only when its commit, its compose files, its settings (the environment among them) or the value of a secret it uses differ from what is deployed. Turn on **Deploy even when nothing changed** (`push_always_deploys`) to deploy on every push. Tags and releases always deploy.

A workflow runs on pushes to the branch its address names, once its **Listen for pushes** is on.

## Deploying without inbound access {#check-for-new-commits}

A webhook needs your git host to reach Vigil. A Vigil on a home network, behind NAT or on a VPN only you can reach gets nothing from a hosted git service: every push stays on the host. Turn on **Check for new commits** in an app's or a build's **When to deploy** (`deploy_on: { poll: true }`) and Vigil asks the repository itself instead, on a schedule.

```yaml
kind: App
name: web
config:
  repo: acme/web
  branch: main
  deploy_on: { push: [main], tags: ["v*"], poll: true, poll_interval_s: 120 }
```

- **Check every** (`poll_interval_s`, in seconds; the form says minutes) is how often. `0`, the default, takes Core's interval, `VIGIL_RESOURCE_POLL_INTERVAL_S` (300 seconds unless you set it). It is at least a minute and at most a day, and each check comes up to a tenth earlier or later, so many apps do not ask at once.
- A branch head that moved (or a new branch) its **Pushes to** take, a new tag its **Tags** match, or a new release, runs exactly what a push would: the same triggers, [approvals](/security/approvals), queueing and [scans](/security/scans#policies), as whoever last saved it, and the run shows in its **Runs** like a push's. Several new tags at once deploy the newest only (by version: `v1.10.0` after `v1.9.0`, and after `v1.10.0-rc.1`).
- Nothing new: nothing runs, and nothing is written to Activity.
- The first check after you turn it on, or after you change its repository, branch or triggers, only notes where each branch and tag is. Nothing deploys until something moves after it; to deploy what is there now, deploy it.
- Vigil asks with git, from the server the app deploys on (a build on a build machine: Core's own host), with the same git account a deploy uses. A repository the [GitHub App](./github-app) covers is asked through GitHub's API instead, with a short-lived token for that one repository, sent in a header and never written anywhere. As for a deploy, that is only for an app or build [an admin saved last](./github-app#who-the-app-works-for): anyone else's is asked with git, without the app's token, even when an admin's app checks the same repository at the same moment. Releases are seen only through the GitHub App: git has none.
- A push that a webhook delivers and a check also finds deploys once. A push that was refused before anything started (whoever last saved the app may no longer run it, say) counts as not taken: once that is put right, the next check or a new delivery of it runs it.
- It is not a webhook: **Listen to the git host** can stay off. A check that fails is tried again, later each time (at most an hour apart, or one interval when that is longer), and the app's page says what went wrong.

The app's **Overview** says how it stands under **New commits**, such as "Checked every 2 minutes · last checked 1 minute ago". **Check now** asks at once, as a run of its own (`CheckForCommits`; it needs Operate on the app), and its log says what it found: "main moved to 3f2a9c1: DeployApp started".

### A webhook or checking

| | Webhook | Check for new commits |
|---|---|---|
| Needs | your git host to reach Vigil's `/listener/` | Vigil to reach your git host |
| A push deploys | within seconds | within one interval (5 minutes unless set otherwise) |
| Asks | nothing: one request arrives per push | the repository, once an interval, push or not |
| Releases | yes | through the GitHub App only |
| Set up | an address and a secret on each repository (or the GitHub App) | one switch |

Use a webhook when your git host can reach Vigil, and checking when it cannot. Both can be on: a push either one finds deploys once. With the GitHub App, **Settings › GitHub App** turns checking on for everything that takes the app's pushes when GitHub cannot reach Vigil: see [The GitHub App](./github-app#when-github-cannot-reach-vigil).

## What Vigil answers

| Status | Means |
|---|---|
| `202` | taken; the body holds the run's id (for a Bitbucket push of several branches or tags, `changes` holds the answer for each). A delivery that lands while the app (or build, or blueprint) is busy waits, and what waits starts in the order it came, so an older release never runs after a newer one. The same work (the same tag pushed again, say) is queued once, and goes behind what came in between. Each waits up to an hour for the app to get free; an hour begins again whenever something that waited before it starts. For a [protected app](/security/approvals) the body holds `approval_request` instead: nothing ran, and nothing is queued; the deploy waits until someone approves it |
| `200` | not for this resource (another branch, a tag it does not take), or its webhooks are off; nothing ran |
| `400` | an action the type does not have ("An app webhook does deploy or refresh, not build"), a body that is not JSON, or a push or release the git host says was made over a day ago (GitHub says when it was pushed; the others do not, and when a commit was made does not matter) |
| `401` | the signature is wrong, the resource has no webhook secret, or there is no such resource: all three answer alike, so a caller who cannot sign learns nothing about a resource |
| `403` | from CI, its CI switch is off; a delivery signed with Core's shared secret for a repository the resource does not use; or whoever last saved it may no longer run it (save it again to take it over) |
| `404` | no such host or type |
| `409` | already taken: each delivery is taken once, for 30 days |
| `413` | the body is over 25 MiB |
| `429` | 20 failed requests from that address in the last minute |

Accepted work runs as whoever last saved the resource.

## From CI {#from-ci}

Your CI can deploy an app directly, with a request signed as Vigil signs its own:

```txt
POST https://vigil.example.com/listener/custom/app/<id or name>/deploy
X-Vigil-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>." and the raw body>
```

The body is JSON, and every field is optional (`{}` deploys as it is). For an image app it may name the image to run: a tag or digest of the app's own repository, never another image.

```json
{ "image": "ghcr.io/acme/api:1.4.3" }
```

For any other app it may name an exact commit of its repository, and new images for its services, each of the repository that service runs. Vigil writes each image where the compose file names it, as [Deploying an exact commit or CI-built images](/cicd/#an-app-at-a-commit-with-ci-images) describes:

```json
{ "commit": "3f2a9c1b04de", "images": { "web": "ghcr.io/acme/web@sha256:4f0c…", "worker": "ghcr.io/acme/worker:1.4.3" } }
```

A request that names an image of another repository, or a service Vigil cannot write the image of, is refused with 400 and runs nothing.

When your CI can run the Vigil CLI, it does more than this request: it waits for the result, fails the job when the deploy fails, and reports to GitHub. See [CI/CD](/cicd/).

It takes the resource's own webhook secret only (never Core's shared one), and only while **A signed request from CI** is on: in an app's **When to deploy**, or `deploy_on: { ci: true }`. The time must be within five minutes of Core's clock; at most one CI request waits per resource (a newer one takes its place), and one signed before the newest taken is refused with 409.

An image app saves the CI's image as its own (any other app, its images) once the run gets past the [vulnerability policy](/security/scans#policies). When the policy scans every deploy and holds this one up, the app keeps the image it had; **Deploy anyway** runs the CI's image and saves it.

A GitHub Actions step:

```yaml
- name: Deploy to Vigil
  env:
    SECRET: ${{ secrets.VIGIL_WEBHOOK_SECRET }}
  run: |
    body='{"image":"ghcr.io/acme/api:${{ github.sha }}"}'
    t=$(date +%s)
    sig=$(printf '%s.%s' "$t" "$body" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/.* //')
    curl -fsS -X POST https://vigil.example.com/listener/custom/app/api/deploy \
      -H 'content-type: application/json' \
      -H "X-Vigil-Signature: t=$t,v1=$sig" \
      --data "$body"
```

## Checking it works

A resource's **Webhooks** settings say whether a push can reach it and when its webhook last delivered (`GetPushDelivery`, which also says how Check for new commits stands). Each accepted delivery is a run in its **Runs** tab, marked with the event that started it.

## Related

- [CI/CD](/cicd/): deploy from a pipeline with the CLI or the GitHub Action, and wait for the result
- [The GitHub App](./github-app)
- [Hardening](/security/hardening): let `/listener/` through an auth gate.
