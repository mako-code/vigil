---
title: Environments and folders
---

# Environments and folders

## Environments

An **environment** holds one set of values. Every install has the **base** environment. You add your own, such as Staging and Production. While only the base exists, **New environment** on the Secrets page offers Development, Staging and Production; Vigil makes none of them by itself.

A name can have:

- a **base value**, which every environment falls back to;
- a value in **one environment**, which wins there;
- a value for **one server or swarm**, which wins on that server whatever its environment. The one exception: a [protected environment](./approvals)'s own value wins over it.

`LOG_LEVEL` can be `info` as a base value, `debug` in Staging, and `trace` on the server `staging-2` while you chase a bug there.

```sh
vigil write CreateSecretEnvironment '{"name": "Staging"}'
vigil write CreateSecretEnvironment '{"name": "Production", "protected": true}'
vigil secrets set LOG_LEVEL --plain <<< info
vigil secrets set LOG_LEVEL --plain --env staging <<< debug
```

An environment has a name you can change and a **slug** that stays (`production`). The slug is what the API, the CLI and grants use. `base` is the base environment's.

Each environment has a page of its own: its **Overview** (how many secrets have a value there, the changes that wait, its snapshots, its latest changes and its details), **Changes**, **Snapshots** ([History](./history)), **Access** for admins ([Access](./access)) and **Settings**. On **Settings** an admin, or someone whose role manages secret environments, changes its **Name**, turns **Protected** on or off, and moves it with **Earlier** and **Later**: its **Place in the order** is its column on the Secrets page and its place in lists. The base environment always comes first. Under **Protection** they set who approves its changes ([Protected environments](./approvals#who-approves)).

A **protected** environment is one where changes wait until someone else approves them, and where the catch-all grant does not reach. See [Protected environments](./approvals).

### Which environment a resource reads

You do not name an environment in a config. A resource reads one environment, set here:

| On | Setting | Meaning |
|---|---|---|
| A server or swarm | **Settings › Secrets › Secrets environment** (`secret_environment`) | Everything that runs there reads this environment, unless it chooses its own |
| An app | **Settings › Secrets › Secrets environment** (`secret_environment`) | Its own, instead of its server's or swarm's. **From its server** (the default) takes the server's; **Base values only** reads the base values whatever the server says |

Leave both at **Base values only** and **From its server** and the resource reads base values only. A build reads its server's.

For example, open the server `prod-1`, then **Settings**, and under **Secrets** choose **Production** as its **Secrets environment**. Every app on `prod-1` that says **From its server** now deploys with the Production values, and the base values where Production has none. The list offers the environments you may use; one the server already reads stays in it, marked when you may not use it.

You can also set a server's or swarm's environment in a [blueprint](/automation/blueprints) or with `UpdateServer` (`UpdateSwarm` for a swarm):

```yaml
kind: Server
name: prod-1
config:
  secret_environment: production
```

```sh
vigil write UpdateServer '{"server": "prod-1", "config": {"secret_environment": "production"}}'
```

Setting an environment on an app is checked: you can save it only if you may use every secret the app names in that environment. See [Access](./access).

### Why no environment in a reference

There is no `[[production:DB_PASSWORD]]`. If there were, a staging app could name a production value. The environment is a setting on the resource, where it is checked against what its saver may use.

### Deleting an environment

`DeleteSecretEnvironment` destroys the environment's data key. Every value it held is unreadable from that moment, in the database and in any copy of those rows. It asks for the slug to confirm and refuses while a server, swarm, app still reads the environment.

```sh
vigil write DeleteSecretEnvironment '{"env": "staging", "confirm": "staging"}'
```

In the app, an admin or someone whose role manages secret environments chooses **More › Delete the environment…** on its page, types its slug, and presses **Delete for good**. The base environment cannot be deleted.

Someone whose role [manages secret environments](/security/users#capabilities) makes, renames, protects, reorders and deletes environments and sets who approves their changes, in the app as an admin does (**New environment** on the Secrets page, an environment's **Settings** tab and **More › Delete the environment…**) or through the API (`CreateSecretEnvironment`, `UpdateSecretEnvironment`, `DeleteSecretEnvironment`, `SetApprovalPolicy`). Under **Protection** they can tick the groups they belong to, and the groups the policy already names. Unprotecting or deleting a protected one waits for approval as it does for an admin. A new data key and the **Access** tab stay the admins'.

A backup made before the delete still holds the sealed key. See [Encryption](./encryption#deleting-an-environment).

## Folders

A secret lives in a **folder**. The root is `/`. A folder is made by putting a secret in it and is gone when its last secret is.

```sh
printf %s 'sk_live_…' | vigil secrets set STRIPE_KEY --path /shop/payments --env production
vigil secrets list --path /shop
```

A secret's **key** is its folder and name together: `/shop/payments/STRIPE_KEY`. At the root it is `/STRIPE_KEY`.

Folder names are letters, digits, `_`, `.` and `-`, at most eight levels deep. Secret names are letters, digits, `_`, `.` and `-`, and start with a letter or `_`.

### A resource's folder

An app has a folder: **Settings › Secrets › Folder** (`secret_path`, default `/`). `${{ secrets.NAME }}` is looked for there first, then in each folder above it.

```yaml
kind: App
name: checkout
config:
  secret_environment: production
  secret_path: /shop/payments
  environment: |
    STRIPE_KEY=${{ secrets.STRIPE_KEY }}
    SENTRY_DSN=${{ secrets.SENTRY_DSN }}
```

`STRIPE_KEY` is found in `/shop/payments`. `SENTRY_DSN` is not there, so Vigil looks in `/shop`, then in `/`.

Move a secret or rename it with `MoveSecret`, or with **More › Move…** on its page. Its history goes with it. Configs that named it by its old key or relied on finding it from another folder no longer find it, and say so on their next deploy.

## Related

- [Using secrets](./using-secrets)
- [API: secret environments](/reference/api/security#secret-environments-and-keys)
