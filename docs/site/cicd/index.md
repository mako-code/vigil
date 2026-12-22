---
title: CI/CD
---

# CI/CD

Your pipeline builds an image, and Vigil deploys it: to staging first, then to production once it passed. The pipeline waits for the deploy, fails when the deploy fails, and shows the result where you look (the job's log, its summary, GitHub's Environments).

Three ways in, all with the same `vigil` CLI:

- **[GitHub Actions](./github-actions)**: the `vigil/deploy` Action, which also reports a GitHub Deployment.
- **[GitLab CI](./gitlab-ci)**: the `vigil-cli` image.
- **[Any shell](./shell)**: the CLI as one file, on Node 20 or later.

Then [roll back and promote](./rollback-promote), and give each pull request [a preview app](./preview-apps).

A pipeline that cannot run the CLI can still send [a signed request](/deploying/webhooks#from-ci); it starts a deploy, but does not wait for it.

## The CLI in a pipeline

`vigil app deploy` starts the deploy, prints its log as it runs, and exits with what it came to:

```sh
vigil app deploy api --image ghcr.io/acme/api@sha256:4f0c… --timeout 15m
```

| Exit status | When |
|---|---|
| `0` | the deploy succeeded |
| `1` | it failed (Verify caught a crash, a pull failed…), or Vigil refused it |
| `2` | still running when the wait ended (it carries on in Vigil): `--timeout` was over, Vigil could not be reached for two minutes, or a job's own [credential](./ci-trust#the-credential) ended and could not be renewed; or held up by the [vulnerability policy](/security/scans#policies) until someone deploys it anyway; or the app is [protected](/security/approvals) and the deploy now waits for approval (the request's id is printed, and written to the step's outputs as `approval-request` with `status=waits_for_approval`) |

`--output json` prints the result as one JSON object (the log goes to stderr), and `--no-wait` only starts the deploy and prints its id. Inside GitHub Actions the CLI also writes the step's outputs (`update-id`, `status`, `url`) and a job summary with the result, the duration and a link to the run in Vigil. The [CLI reference](/reference/cli#exit-status) has the whole list.

The CLI signs in with an API key from the environment: `VIGIL_URL`, `VIGIL_API_KEY` and `VIGIL_API_SECRET`. Make a key for the pipeline that reaches only what it deploys, and ends:

```sh
vigil key make ci-api --access operate --resources App:api,App:api-staging --expires 90d
```

::: tip Signing in with the pipeline's own identity
On GitHub Actions and GitLab CI a job can sign in with its own identity instead, so no key is stored in CI: see [CI trust](./ci-trust). Anywhere else, keep the key and its secret in your CI's secrets.
:::

## An image app's image

An [image app](/deploying/apps#one-image) takes the image your pipeline built, as a tag (`1.4.3`), a digest (`sha256:…`) or a whole reference, always of the repository it already runs. Another repository is refused, so a pipeline can choose a version, never what runs:

```sh
vigil app deploy api --image ghcr.io/acme/api@sha256:4f0c…   # becomes api's image once the run gets past the scan
vigil app deploy api --image evil.example/api:1              # refused: not the image api runs
```

A digest never moves, so a deploy by digest runs exactly what was built and tested, and does not pull again when the server has it.

## An app at a commit, with CI images {#an-app-at-a-commit-with-ci-images}

An app from a repository deploys the commit your pipeline built, not whatever the branch's head is by the time the deploy runs:

```sh
vigil app deploy shop --commit "$GITHUB_SHA"
```

The commit must be in the app's repository. One on another branch, or older than the branch's recent history, is fetched by itself (a whole commit name only; GitHub, GitLab and Gitea serve them).

An app also takes new images for its services, each of the repository that service runs:

```sh
vigil app deploy shop --commit "$GITHUB_SHA" --images web=ghcr.io/acme/web@sha256:4f0c…,worker=ghcr.io/acme/worker:1.4.3
```

Vigil writes each image where the app's compose file names it:

| The compose file says | Vigil changes |
|---|---|
| `image: ghcr.io/acme/web:1.4` in an app written in the app | that line in its compose file, comments and all |
| `image: ghcr.io/acme/web:${WEB_TAG}` | `WEB_TAG` in the app's environment (a tag only) |
| `image: ${WEB_IMAGE}` | `WEB_IMAGE` in the app's environment (a digest too). Set it there first, to the image it runs now, so Vigil knows its repository |

A variable may have a default (`${WEB_TAG:-main}`, `${WEB_IMAGE:-ghcr.io/acme/web:1.4}`): it counts while the environment does not set the variable.

A compose file in a repository is never rewritten: write its images with a variable, as below, and Vigil sets the variable.

```yaml
# compose.yaml in acme/shop
services:
  web:
    image: ${WEB_IMAGE}
  worker:
    image: ghcr.io/acme/worker:${WORKER_TAG}
```

```txt
# the app's environment in Vigil
WEB_IMAGE=ghcr.io/acme/web:1.4.2
WORKER_TAG=1.4.2
```

The run's log says what it used: a **Ref** stage with the commit, and an **Images** stage with each service's image before and after (`web: ghcr.io/acme/web:1.4.2 → ghcr.io/acme/web@sha256:4f0c… (WEB_IMAGE)`). The app's deploy history keeps both, so a [rollback](./rollback-promote) puts them back and a [promotion](./rollback-promote#promote) hands them on.

## Who may choose an image

Choosing the image an app runs takes **Manage** on it. When it takes CI deploys (**A signed request from CI** in its settings, `deploy_on: { ci: true }`, with **Only manually** off), **Operate** is enough: someone with Manage turned that on to let pipelines ship new versions of the same images. So a pipeline's key can be run-only:

| The target | Its key needs |
|---|---|
| takes CI deploys | View and operate on it (`--access operate`) |
| does not | Manage on it (`--access manage --resources App:shop`) |

Deploying a commit needs Operate, as deploying a tag or a branch does. Every image still goes through the target's own [vulnerability policy](/security/scans#policies) and [Verify](/deploying/deploy-safety).

## Related

- [CLI reference](/reference/cli)
- [Webhooks › From CI](/deploying/webhooks#from-ci): the signed request.
- [API keys and service users](/security/api-keys)
- [Verify and roll back](/deploying/deploy-safety)
