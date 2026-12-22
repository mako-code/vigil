---
title: Rollback and promote
---

# Rollback and promote

Vigil keeps every successful deploy of an app: the image it ran (and its digest), or the commit, files, environment and images. Rollback deploys one of them again on the same target; promote deploys the newest one of one target on another.

## Roll back

```sh
vigil app rollback api
```

goes back to the last successful deploy before the current one that ran something else: a deploy that ran the same release again is passed over, so a rollback never lands where it started. To go to a deploy of your choosing, name it:

```sh
vigil read ListAppDeployHistory '{"app": "api"}'
vigil app rollback api --to 7c1e0a5b2d9f4e8a1b3c6d0e
```

It runs `RollbackApp`, waits, and exits as a deploy does (0, 1, or 2). Each service runs [the exact image](/deploying/deploy-safety#the-exact-images) it ran then. The same rules as **Roll back** in the app hold: a release goes back only on the authority of whoever saved it (see [Verify and roll back](/deploying/deploy-safety#rolling-back-by-hand)).

From a workflow, to undo a production deploy by hand:

```yaml
on: { workflow_dispatch: {} }
jobs:
  rollback:
    environment: production
    runs-on: ubuntu-latest
    steps:
      - run: |
          curl -fsSLo vigil.mjs https://github.com/mako-code/vigil/releases/download/v1.1.4/vigil-1.1.4.mjs
          node vigil.mjs app rollback api --timeout 15m
        env:
          VIGIL_URL: https://vigil.example.com
          VIGIL_API_KEY: ${{ secrets.VIGIL_API_KEY }}
          VIGIL_API_SECRET: ${{ secrets.VIGIL_API_SECRET }}
```

## Promote {#promote}

```sh
vigil app promote api --from api-staging
```

reads what `api-staging` last deployed successfully and deploys exactly that to `api`:

| The source is | The target gets |
|---|---|
| an image app | its image by the digest it ran (`ghcr.io/acme/api@sha256:…`), when the registry gave one; otherwise the image as it ran |
| an app from git | its commit, and the images a pipeline gave it that it still runs |

The target deploys it as its own run: through its own [vulnerability policy](/security/scans#policies), its own [Verify](/deploying/deploy-safety) and its rollback on failure. The image must be of the repository the target runs, and an app's commit of the target's repository (two apps from different repositories are refused before anything runs). An image app is promoted to an image app, a compose app to a compose app.

Promote needs **View** on the source, and on the target what [choosing an image](./#who-may-choose-an-image) needs: **Manage**, or **Operate** when it takes CI deploys.

In GitHub Actions, the production job of [the deploy workflow](./github-actions#build-then-staging-then-production) can promote staging instead of naming the image again:

```yaml
  production:
    needs: staging
    environment: production
    runs-on: ubuntu-latest
    steps:
      - run: |
          curl -fsSLo vigil.mjs https://github.com/mako-code/vigil/releases/download/v1.1.4/vigil-1.1.4.mjs
          node vigil.mjs app promote api --from api-staging --timeout 15m
        env:
          VIGIL_URL: https://vigil.example.com
          VIGIL_API_KEY: ${{ secrets.VIGIL_API_KEY }}
          VIGIL_API_SECRET: ${{ secrets.VIGIL_API_SECRET }}
```

Its key reaches both: `vigil key make ci-prod --access operate --resources App:api,App:api-staging --expires 90d`.

## Related

- [Verify and roll back](/deploying/deploy-safety)
- [CI/CD](./)
- [CLI reference](/reference/cli)
