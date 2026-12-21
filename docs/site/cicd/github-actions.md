---
title: GitHub Actions
---

# GitHub Actions

The `vigil/deploy` Action deploys an app with Vigil, waits for the result, and fails the job when the deploy fails. It also reports the deploy to GitHub as a **Deployment** of the commit, so the pull request and the repository's **Environments** show what runs where, with links to the run in Vigil and to the app.

It lives in Vigil's repository at `actions/deploy`, and runs the Vigil CLI bundled beside it on the runner's Node (GitHub's hosted runners have it).

## Build, then staging, then production

A workflow that builds the image once, deploys it to staging, and promotes the same image to production once someone approves it in GitHub:

```yaml
# .github/workflows/deploy.yml in acme/api
on: { push: { branches: [main] } }
jobs:
  build:
    runs-on: ubuntu-latest
    permissions: { contents: read, packages: write }
    outputs:
      digest: ${{ steps.push.outputs.digest }}
    steps:
      - uses: actions/checkout@v4
      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - id: push
        uses: docker/build-push-action@v6
        with:
          push: true
          tags: ghcr.io/acme/api:${{ github.sha }}
  staging:
    needs: build
    environment: staging
    runs-on: ubuntu-latest
    permissions: { deployments: write }
    steps:
      - uses: mako-code/vigil/actions/deploy@v1.1.0
        with:
          url: https://vigil.example.com
          app: api-staging
          image: ghcr.io/acme/api@${{ needs.build.outputs.digest }}
          api-key: ${{ secrets.VIGIL_API_KEY }}
          api-secret: ${{ secrets.VIGIL_API_SECRET }}
  production:
    needs: [build, staging]
    environment: production          # its required reviewers approve here
    runs-on: ubuntu-latest
    permissions: { deployments: write }
    steps:
      - uses: mako-code/vigil/actions/deploy@v1.1.0
        with:
          url: https://vigil.example.com
          app: api
          image: ghcr.io/acme/api@${{ needs.build.outputs.digest }}
          environment-url: https://api.example.com
          api-key: ${{ secrets.VIGIL_API_KEY }}
          api-secret: ${{ secrets.VIGIL_API_SECRET }}
```

Both deploys name the image by its digest, so production runs exactly the bytes staging tested. **Approval lives in GitHub**: give the `production` environment required reviewers (the repository's **Settings › Environments**), and the job waits for them before it starts. Keep `VIGIL_API_KEY` and `VIGIL_API_SECRET` as secrets of each environment, each a key that reaches only that environment's app.

Here `api-staging` and `api` are [image apps](/deploying/apps#one-image): `image` becomes the image their one service runs.

For an app from git, give its `commit` and the `images` it should run, one `service=image` a line:

```yaml
      - uses: mako-code/vigil/actions/deploy@v1.1.0
        with:
          url: https://vigil.example.com
          app: shop
          commit: ${{ github.sha }}
          images: |
            web=ghcr.io/acme/web@${{ needs.build.outputs.web }}
            worker=ghcr.io/acme/worker@${{ needs.build.outputs.worker }}
          api-key: ${{ secrets.VIGIL_API_KEY }}
          api-secret: ${{ secrets.VIGIL_API_SECRET }}
```

See [An app at a commit, with CI images](./#an-app-at-a-commit-with-ci-images) for where Vigil writes each image.

## Sign in with the job's identity

With `auth: oidc` the job stores no Vigil key. GitHub gives the job a signed token, and Vigil trades it for a credential that lasts 15 minutes and reaches only the apps a [CI trust rule](./ci-trust) names.

First make the rule in **Settings › CI trust**: repository `acme/api`, ref `refs/heads/main`, environment `production`, apps `api`, access **View and operate**, values `MIGRATION_TOKEN`. Then:

```yaml
# .github/workflows/deploy.yml in acme/api
name: Deploy
on:
  push:
    branches: [main]

jobs:
  build:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    outputs:
      digest: ${{ steps.push.outputs.digest }}
    steps:
      - uses: actions/checkout@v4
      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - id: push
        uses: docker/build-push-action@v6
        with:
          push: true
          tags: ghcr.io/acme/api:${{ github.sha }}

  production:
    needs: build
    runs-on: ubuntu-latest
    environment: production
    permissions:
      id-token: write          # the job may ask GitHub for its identity token
      deployments: write       # the Action reports a GitHub Deployment
      contents: read
    steps:
      - uses: mako-code/vigil/actions/deploy@v1.1.0
        with:
          url: https://vigil.example.com
          app: api
          image: ghcr.io/acme/api@${{ needs.build.outputs.digest }}
          auth: oidc
          values: MIGRATION_TOKEN
          wait-approval: 30m
        env:
          MIGRATION_TOKEN: ${{ secrets.MIGRATION_TOKEN }}
```

What the Action does:

1. It asks GitHub for the job's token, for the audience `https://vigil.example.com` (your `url`).
2. It trades the token for the credential.
3. It seals `MIGRATION_TOKEN` to Vigil's key and deploys `api` with it. The value is for this deploy only.
4. It waits for the result and reports it.

The token and the credential never appear in the log, in an argument or in the job summary.

`url` must be the address Vigil knows as its own (`VIGIL_PUBLIC_URL`): the token is asked for that audience, and Vigil takes no other. If the job reaches Vigil by another address, give the public one as `audience`.

If `api` is a [protected app](/security/approvals), the deploy makes an approval request. With `wait-approval: 30m` the job waits that long for someone to approve it in Vigil and then follows the run. Without it the step ends at once with status 2, output `status: waits_for_approval` and the request's link. The `production` environment's reviewers in GitHub do not replace this approval.

## Inputs

| Input | Default | |
|---|---|---|
| `url` | | Vigil's address (required) |
| `app` | | the app to deploy, by name or id (required) |
| `image` | | an image app's new image: a tag, a digest or a reference of its own repository |
| `images` | | an app's new images (compose apps), `service=image`, one per line |
| `commit` | | an app's exact commit: in a workflow, the `github.sha` expression |
| `wait` | `true` | wait for the result and fail the job when the deploy fails; `false` only starts it |
| `timeout` | `30m` | how long to wait (`90s`, `10m`, `1h`); the deploy carries on in Vigil after it, and the step fails with status `timeout` |
| `environment` | the app's name | the GitHub environment the Deployment is for |
| `environment-url` | the target's first link in Vigil | the app's address on the Deployment |
| `auth` | `api-key` | how to sign in: `oidc` ([the job's own identity](#sign-in-with-the-job-s-identity), no stored secret; the job needs `permissions: id-token: write`) or `api-key` |
| `api-key`, `api-secret` | | with `auth: api-key`: a Vigil API key and its secret, from secrets |
| `rule` | | with `auth: oidc`: the CI trust rule to sign in under, when more than one matches the job |
| `audience` | `url` | with `auth: oidc`: the audience the token is asked for. It must be Vigil's public URL |
| `values` | | with `auth: oidc`: names of values to hand this deploy, read from the step's `env` (`NAME`, or `NAME=env:OTHER`) |
| `wait-approval` | | a protected app: how long to wait for an approval in Vigil (`30m`, `2h`) |
| `github-token` | the job's `GITHUB_TOKEN` | the token that makes the Deployment |
| `github-deployment` | `true` | `false`: no GitHub Deployment, only the deploy |

## Outputs

| Output | |
|---|---|
| `update-id` | the run's id in Vigil |
| `status` | `success`, `failure`, `timeout`, `held` (held up by the vulnerability policy), `started` (`wait: false`), `waits_for_approval` (a protected app: the request waits), or `rejected`, `withdrawn`, `expired`, `stale` (the request closed without a deploy) |
| `approval-request` | the approval request's id, when the app is protected |
| `url` | the run's page in Vigil |

```yaml
      - id: vigil
        uses: mako-code/vigil/actions/deploy@v1.1.0
        with:
          url: https://vigil.example.com
          app: api
          image: '1.4.3'
          api-key: ${{ secrets.VIGIL_API_KEY }}
          api-secret: ${{ secrets.VIGIL_API_SECRET }}
      - if: always()
        run: 'echo "Vigil said ${{ steps.vigil.outputs.status }}: ${{ steps.vigil.outputs.url }}"'
```

## What GitHub shows

- **The job's log**: the deploy's log in a group, as it runs. What the deploy printed (a build, a container) is never read as a workflow command, so it cannot set outputs or annotations of its own.
- **The job's summary**: the result, the target, the duration, the commit and images, and a link to the run in Vigil.
- **A Deployment** of the commit to the environment, **in progress** while it runs, then **success** or **failure** (**pending** when the vulnerability policy held it up, **error** when the wait ended first). Its log link is the run in Vigil, its environment link the app.

The Deployment is made with the job's own `GITHUB_TOKEN`, so give the job `permissions: { deployments: write }`. Vigil's [GitHub App](/deploying/github-app) needs no new permission for it. A token that may not make one leaves a warning and the deploy goes on.

## Pull requests from forks

A pull request from a fork gets none of the repository's secrets and no identity token, so the Action has nothing to sign in with: with `auth: oidc` it says so and stops. A CI trust rule also refuses a pull request's token unless it lists the event. Run deploys on `push` (or on `pull_request` from branches of the repository itself), never on `pull_request_target`.

## Related

- [CI trust](./ci-trust): the rules behind `auth: oidc`.
- [CI/CD](./): exit statuses, keys and who may choose an image.
- [Rollback and promote](./rollback-promote)
- [Preview apps](./preview-apps)
- [The GitHub App](/deploying/github-app): deploys on a push with no workflow at all.
