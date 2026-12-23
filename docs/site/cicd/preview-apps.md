---
title: Preview apps
---

# Preview apps

A preview app runs a pull request's code on a server of its own, at an address of its own, while the pull request is open. This page is a recipe with the CLI: a workflow copies a template app for each pull request at its branch when it opens, deploys each push, and destroys and deletes the copy when it closes.

## What you need

- **A template app** from the repository, on a server kept for previews (`preview-1`), here `shop-preview`. Its compose file reads the address from a variable, for the proxy you run there (Vigil runs none):

  ```yaml
  # compose.yaml in acme/shop
  services:
    web:
      image: ghcr.io/acme/web:${WEB_TAG:-main}
      labels:
        # a list, not a map: compose fills a variable in a value, never in a key
        - "traefik.http.routers.${PREVIEW_NAME:-shop}.rule=Host(`${PREVIEW_HOST:-shop.preview.example.com}`)"
  ```

  Turn on **Template** in its settings so it stays out of your lists.

- **A service user** for previews, and a key of its own. A key limited to some resources makes nothing (it would not reach what it made), so the limit is the user's: it may create apps, holds **View** on `shop-preview`, **View** and **Attach** on `preview-1`, and nothing else ([Users, groups and roles](/security/users), [API keys and service users](/security/api-keys)). Its key has an end date:

  ```sh
  vigil key make ci-preview --expires 90d      # signed in as the service user
  ```

## The workflow

```yaml
# .github/workflows/preview.yml in acme/shop
on:
  pull_request:
    types: [opened, synchronize, reopened, closed]
env:
  VIGIL_URL: https://vigil.example.com
  VIGIL_API_KEY: ${{ secrets.VIGIL_PREVIEW_KEY }}
  VIGIL_API_SECRET: ${{ secrets.VIGIL_PREVIEW_SECRET }}
  NAME: shop-pr-${{ github.event.number }}
jobs:
  preview:
    # a fork's pull request gets no secrets: it gets no preview either
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    steps:
      - run: curl -fsSLo vigil.mjs https://github.com/mako-code/vigil/releases/download/v1.1.5/vigil-1.1.5.mjs
      - name: Make or update the preview
        if: github.event.action != 'closed'
        run: |
          node vigil.mjs get app "$NAME" >/dev/null 2>&1 || node vigil.mjs write CopyApp "{\"app\": \"shop-preview\", \"name\": \"$NAME\"}"
          node vigil.mjs write UpdateApp "{\"app\": \"$NAME\", \"config\": {\"branch\": \"${{ github.head_ref }}\", \"environment\": \"PREVIEW_NAME=$NAME\nPREVIEW_HOST=pr-${{ github.event.number }}.preview.example.com\nWEB_TAG=main\"}}"
          node vigil.mjs app deploy "$NAME" --commit "${{ github.event.pull_request.head.sha }}" --timeout 15m
      - name: Remove the preview
        if: github.event.action == 'closed'
        run: |
          node vigil.mjs run DestroyApp "$NAME" remove_orphans=true --timeout 10m
          node vigil.mjs write DeleteApp "{\"app\": \"$NAME\"}"
```

Each copy is an app of its own: its own compose project (`shop-pr-123`), its own folder on the server and its own runs. `--commit` deploys exactly the pull request's head, not whatever its branch is by the time the deploy runs. When the pipeline builds images for the pull request, pass them too: `--images web=ghcr.io/acme/web:pr-123`.

## Keep it tidy

- Put a limit on the server: previews that pile up are apps like any other. `vigil ls apps` lists them (`shop-pr-…`).
- A pull request closed while the workflow was off leaves its copy: remove it by hand with **Destroy** and **Delete** on its page.

## Related

- [Templates](/deploying/templates)
- [CI/CD](./)
- [Apps](/deploying/apps)
