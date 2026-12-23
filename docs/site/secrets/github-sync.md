---
title: Pushing secrets to GitHub
---

# Pushing secrets to GitHub

A **secret sync** keeps a repository's GitHub Actions secrets the same as a folder in Vigil. You change a value in one place, Vigil, and push it to where your workflows read it.

The other direction, a workflow handing a value to Vigil, is [values for one deploy](/cicd/ci-trust#values-for-one-deploy).

Only admins make and push syncs: **Secrets › Syncs**, the second tab of the [Secrets page](./in-the-app) (`/secrets?tab=syncs`). Only admins see the tab, and the command palette (⌘K) finds it as **Secret syncs** too. Pushing is an export: everyone who can change workflows in the repository can read what you push.

The tab lists your syncs in a table: each sync's name with its folder (`production:/shop`), where it pushes to, how many names wait and when it last pushed. A row says **2 drifted** when GitHub holds names otherwise than Vigil pushed them, and **Off** when the sync is turned off. Press a row to open it under itself (the address keeps it as `?item=`): what the GitHub App still needs, where from and where to, the last push with its run, when GitHub was last asked, then every name and where it stands, and **Push N names**, **Ask GitHub**, **Change** and **Remove**.

So a push asks what an export asks. You need **Reveal** on each secret it sends (an admin has it). Once a [secrets password](/security/secrets#the-secrets-password) is set, you also need a session that proved it in the last five minutes: unlock on the Secrets page first, then push. An API key must be an admin's, with Manage on all resources. A key with [reveal paths](./access#api-keys) pushes only names those paths cover. A key without any reads as the admin does, so once a secrets password is set it needs that password too.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/secret-sync-dark.jpg">
  <img src="../public/shots/secret-sync-light.jpg" alt="A secret sync with drift">
</picture>

## Before you start

You need the [GitHub App](/deploying/github-app), installed on the repository.

A sync needs one permission the app does not have by default. Vigil asks for it **only when you make a sync**:

| The sync pushes to | The app needs |
|---|---|
| a repository's Actions secrets | **Secrets**: read and write |
| the secrets of one of its environments | **Environments**: read and write |

To grant it:

1. Open the app's settings on GitHub. The sync's page links there when the permission is missing.
2. Under **Permissions & events › Repository permissions**, set the permission to **Read and write**, and save.
3. GitHub asks each installation's owner to accept the new permission. Accept it.
4. Back in Vigil, press **Ask GitHub** on the sync.

Until then a push answers what is missing and where to grant it, and sends nothing.

## Make a sync

Press **New sync** at the top of the tab. **Change** on an open sync opens the same form with its settings.

| Field | What it means |
|---|---|
| **Name** | what the sync is called: `shop-production` |
| **Secret environment** and **Folder** | what is pushed: the folder's values in that environment, picked from your environments (a name without a value there takes the base value) |
| **With its subfolders** | also the folders under it |
| **Repository** | `owner/name` |
| **GitHub environment** | empty: the repository's secrets. A name: that environment's secrets. The environment must exist on GitHub |
| **Prefix** | put before every name: `PROD_` |
| **Other names** | `name=GITHUB_NAME` for single names |
| **Leave out** | names not to push |
| **Remove names Vigil no longer has** | see [Removing](#removing) |
| **On** | off: the sync stays, and pushes nothing until you turn it on again |

Making a sync pushes nothing.

### The repository

Vigil keeps the repository's **id** when you save the sync, and pushes only to that repository.

- A repository you **rename** keeps its id. Change the name in the sync and save it.
- A repository **made again** under the same name, by you or by someone else, is another repository. A push answers that and sends nothing. If you mean the new one, save the sync again.

### Names

GitHub takes letters, digits and underscores, and stores names in capitals. `db_url` becomes `DB_URL`. A Vigil name with a dot or a dash, or one that starts with `GITHUB_`, is shown as **Not a GitHub name** and is not pushed until you give it another name under **Other names**.

Plain values are pushed as secrets too.

Two secrets can give the same GitHub name: `api_key` and `API_KEY`, one renamed onto another under **Other names**, or a `TOKEN` in `/shop/api` and one in `/shop/web`. Vigil then pushes **neither**, and shows each as **Name clash** with the other beside it. A folder's own secret wins over those of the same name in the folders under it: with **With its subfolders**, a `TOKEN` in `/shop` is pushed, and one in `/shop/api` is shown as **Covered**. Two folders beside each other stay a clash however deep they are, such as `/shop/api` and `/shop/web/admin`. What GitHub already has under that name stays as it is, also with **Remove names** on. To solve it, give one of them another name, leave one out, or push the two folders with a sync each and a **Prefix** of their own.

## Pending and Apply

Open a sync (press its row) to see every name and where it stands.

| State | Meaning | A push |
|---|---|---|
| **New** | Vigil has it, and it was never pushed | writes it |
| **Changed** | its value in Vigil changed since the last push | writes it |
| **Missing** | it was pushed, and GitHub no longer has it | writes it again |
| **Drifted** | it was pushed, and someone changed it on GitHub since | writes Vigil's value over it |
| **In sync** | nothing to do | |
| **Removed** | it was pushed, and Vigil no longer has it | removes it, only with **Remove names** on |
| **Not from Vigil** | GitHub has it, and Vigil never pushed it | never touches it |
| **Not a GitHub name** | GitHub would refuse the name | skips it |
| **Name clash** | several secrets give this name | writes none of them |
| **Covered** | a folder above has a secret of the same name | writes the one above |

**Push N names** pushes what waits; with nothing waiting it says **Nothing to push**, and on a sync that is off it says why it cannot push. Nothing is ever pushed by itself, also not when a value changes in Vigil: the sync shows it as **Changed** until you push.

A push sends what you were shown. If a name was added or a value changed between your look and your click, Vigil pushes nothing, says so above the names, and shows the list again.

From the API:

```sh
vigil read GetSecretSync '{"sync":"shop-production"}'      # every name and its state
vigil write ApplySecretSync '{"sync":"shop-production"}'   # push what waits
vigil write ApplySecretSync '{"sync":"shop-production","names":["STRIPE_KEY"]}'
```

`GetSecretSync` answers a `plan`. Give it to `ApplySecretSync` as `"plan"` to push only if what waits is still the same.

## Drift

GitHub never gives a secret's value back. So Vigil cannot compare values. It compares what it knows:

- what it pushed: a keyed digest of each value, and the time GitHub recorded for that push;
- what GitHub lists now: each secret's name and when it last changed.

A secret that changed on GitHub after Vigil's push is **Drifted**. One that is gone is **Missing**. A list row shows how many names drifted.

Vigil asks GitHub every hour for each sync that is on, before and after every push, and when you press **Ask GitHub**.

## Removing

With **Remove names Vigil no longer has** on, a push removes from GitHub the names this sync pushed earlier and that the folder no longer holds. A secret someone else put on GitHub is **Not from Vigil** and is never removed.

**Remove** asks first. Removing a sync leaves everything it pushed on GitHub.

The permission you granted the app stays too. Vigil cannot give it back: GitHub has no call for an app to drop a permission. When you remove your **last** sync, Vigil says so and links to the app's permissions page on GitHub. There, under **Permissions & events › Repository permissions**, set **Secrets** and **Environments** back to **No access** and save. Until you do, the app could still write secrets to the repositories it is installed on.

## How a value travels

- Vigil reads the repository's public key from GitHub and **seals** each value to it. Only GitHub can open it.
- The app's token for a push covers that one repository and holds only the one permission the sync needs. A second token, with the app's usual read of the repository's facts, checks its id first.
- Activity and the [audit log](/security/audit-log) (`secret_sync.pushed`) record who pushed which names to where. They never hold a value.

## Related

- [The GitHub App](/deploying/github-app)
- [CI trust](/cicd/ci-trust)
- [Environments and folders](./environments-and-folders)
