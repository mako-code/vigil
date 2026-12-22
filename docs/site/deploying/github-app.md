---
title: The GitHub App
---

# The GitHub App

Vigil can make a GitHub App of its own. Install it on an account or an organisation and its repositories deploy, private ones included, with no token to paste and no webhook to set up per repository. Pushes and releases reach Vigil through one webhook for all of them, and each pushed commit is marked with how its deploy went.

Only an admin can create, install or remove the app.

## Before you start

GitHub must be able to reach your Vigil to deliver events. Set `VIGIL_PUBLIC_URL` to its public address and open Vigil there:

```yaml
    environment:
      VIGIL_PUBLIC_URL: https://vigil.example.com
```

**Settings › GitHub App** says so ("GitHub cannot reach this Vigil") when the public URL is `localhost` or a private address. With an app made, the same notice offers to [check for new commits instead](#when-github-cannot-reach-vigil).

::: warning An auth gate in front of Vigil
If an auth proxy or an access list guards your Vigil, let `/listener/` through: GitHub cannot sign in. Every delivery is checked against the app's webhook secret instead. The browser steps (`/auth/github-app/…`) stay behind the gate.
:::

## Creating the app

1. Open **Settings › GitHub App**. Under **Create the GitHub App**, choose **My account** or **An organisation** (give the organisation's login, for example `acme`) and keep or change the name GitHub will show, up to 34 characters. Then choose **Create the GitHub App**. The button stays unavailable until the form is whole, and says what is missing when you point at it.
2. GitHub shows the app Vigil asks for: its name, its addresses and the permissions below. Confirm it.
3. GitHub sends you back to Vigil, which says the app is created and keeps the app's private key, client secret and webhook secret sealed with the [vault key](/security/secrets#what-is-encrypted). It never shows them again.

An app you already have goes in by hand: choose **Enter an existing app** and give its App ID, private key and webhook secret. Vigil asks GitHub with the key before it keeps anything, and says so in the dialog when GitHub refuses it. Point the app's webhook at the address under **Addresses GitHub is given**, on the same page with the two addresses GitHub sends you back to, each with a copy button. Once there is an app, **The app** shows its webhook address the same way. For **GitHub Enterprise Server**, give the server's address; Vigil reads its API under `/api/v3`. (`VIGIL_GITHUB_URL` and `VIGIL_GITHUB_API_URL` point all of Core's GitHub calls at an Enterprise Server.)

**What it asks for**, on the same page, lists the permissions and the events, as below.

### What it asks for

| Permission | Why |
|---|---|
| Contents: read | clone repositories, read compose files and branches |
| Metadata: read | list an installation's repositories |
| Commit statuses: write | mark each pushed commit with how its deploy went (failed, when Core restarted during it) |

It listens for the **push** and **release** events.

## Installing it

**Install on an account** takes you to GitHub to choose the account and its repositories. Back in Vigil, they show up in **Deploy an app** at once. An app, build or blueprint on one of them needs no git account: when it clones, Vigil asks GitHub for a short-lived token for that one repository, uses it, and never stores or logs it.

Once there is an app, the page puts the work first: **Installations**, **Repositories**, **What a push runs** and **Recent deliveries**. Beside them sit **The app** (its owner, App ID, whether GitHub accepts its key, and its webhook address), **What it asks for** and **Remove**. On a narrow window the second group comes after the first. **Open on GitHub** and **Install on an account** are at the top.

**Installations** lists each installation and its repositories, with **Configure on GitHub** to change which repositories it covers. GitHub keeps the list current as you add and remove them, and the page reads it again when such a change arrives. **Refresh** asks GitHub now. **Repositories** shows the repositories the installations cover: choose one to deploy it as an app.

When the app is public on GitHub (any GitHub account can install it), the page says so at the top, with the way to make it private under the app's **Advanced** settings on GitHub.

## Deploying on a push

Installing the app arms nothing by itself. An app or build runs from the app's events only when its **When to deploy** has **From the GitHub App** on (`deploy_on.github_app`). When the GitHub App reads a repository during app creation, **Deploy on pushes** starts on. Check the branch in **Review**. You can turn it off independently of **Deploy now**. For example, turn off both switches to save a draft that ignores GitHub App pushes. This leaves the app's own signed webhook settings unchanged.

It then runs what its own webhook would: its **When to deploy** decides (pushes to its branches, tags like `v*`, releases), and a tag or release deploys exactly that commit. A blueprint that turns it on gets its pending changes refreshed for review, never applied: a person runs it.

**What a push runs** in **Settings › GitHub App** lists, for each repository, what its pushes reach: **Runs on push**, or **Its own webhook only**. **Recent deliveries** lists what GitHub sent and what each delivery ran, each run linked to its log. New deliveries show up while the page is open, every few seconds.

## When GitHub cannot reach Vigil {#when-github-cannot-reach-vigil}

GitHub sends the app's pushes to Vigil's public address. A Vigil on a private network still clones through the app (Vigil reaches GitHub), but no push arrives. Choose **Check for new commits instead** in the "GitHub cannot reach this Vigil" notice (`SetGithubAppPolling` with `on: true`; admins only), and everything that takes the app's pushes (**From the GitHub App** on) has its repository asked through the app instead, on its own schedule (every 5 minutes unless set otherwise; **Check every** in its **When to deploy**). The notice then reads "GitHub cannot reach this Vigil: it checks for new commits instead", with **Stop checking** beside it.

Vigil reads the repository's branches, tags and releases from GitHub's API with a token for that one repository (Contents: read), and a new commit, tag or release runs what the app's push would, its commit marked with how its run went. A commit pushed while the app is busy is marked as waiting first. Nothing new runs nothing. It follows the app's rules: only what an admin saved last, and only while its webhooks are on. An app or build can also turn on **Check for new commits** for itself; see [Deploying without inbound access](./webhooks#check-for-new-commits) for how checking works and how it compares with a webhook.

## Who the app works for

What the app can read is an admin's to give. It fills in its token only for an app, build or blueprint that an admin saved last, and only on Core's own host or a server an admin set up.

Someone who is not an admin can still deploy a private repository through the app: they make the app, and an admin opens it and saves it, which approves it as it is. Their next change to it withdraws that until an admin saves it again; until then each run says in its log that the app's token was kept back, and why.

## Removing the app

**Remove the app** (under **Remove**) forgets its keys, installations and deliveries. Vigil asks first: choose **Remove the app** again to go on, or **Keep the app**. Uninstall it on GitHub too (the app's settings there), so GitHub stops sending events.

## Related

- [Webhooks](./webhooks): for every other git host, and for CI.
- [API: git and the GitHub App](/reference/api/deploying#git-and-the-github-app)
