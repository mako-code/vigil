---
title: Secrets
---

# Secrets

Vigil keeps the values your configs need: a database password, an API token, a domain, a region. You set a value once, give it a name, and write `${{ secrets.NAME }}` wherever a config needs it. Vigil fills it in when the config runs.

A **secret** is a value that is never shown back. Lists, logs, Activity, alerts and the browser see `********` or nothing at all. A **plain value** is one you do not mind people reading, such as a domain. A value you send as a secret is always sealed: if its name was plain, [the name becomes a secret](./history#plain-to-secret).

```ini
# an app's environment
DOMAIN=${{ secrets.WEB_DOMAIN }}
DATABASE_URL=postgres://app:${{ secrets.DB_PASSWORD }}@db:5432/app
```

## What you get

| | |
|---|---|
| [The Secrets page](./in-the-app) | The matrix of names and environments, a secret's page, an environment's page, and the **Syncs** tab for admins. |
| [Environments and folders](./environments-and-folders) | One name with a different value in staging and in production. Folders such as `/shop/payments` keep a team's names together. |
| [Using secrets](./using-secrets) | `${{ secrets.NAME }}`, `${{ secrets['/folder/NAME'] }}`, one secret inside another, and the order values are looked up in. |
| [Access](./access) | Who may list, use, change and read a secret, by environment and folder. Reading a value is always one at a time and always recorded. |
| [History](./history) | Every value is a version. Compare two, roll one back, undo a whole change, or put an environment back as it was last Tuesday. |
| [Protected environments](./approvals) | A change to a protected environment waits until someone else approves it. |
| [Sharing](./sharing) | A link that shows one value once. |
| [Generated values and rotation](./rotation) | Let Vigil make a value, and make it again on a schedule. |
| [The CLI](./cli) | `vigil secrets get`, `set`, `export`, `import`, `run` and more. |
| [Leak scanning](/security/leak-scanning) | A credential written out in a compose file is found and can be made a secret in one step. |
| [Encryption](./encryption) | How values are sealed, and what a copy of the database does and does not open. |

## A first secret

```sh
# the value comes from stdin, never from the command line
printf %s 'hunter2-but-longer' | vigil secrets set DB_PASSWORD
vigil secrets set WEB_DOMAIN --plain <<< 'web.example.com'
vigil secrets list
```

```txt
NAME           KIND    ENVIRONMENTS  USED BY  CHANGED
/DB_PASSWORD   secret  base          0        25/11/2026, 10:14:02
/WEB_DOMAIN    plain   base          0        25/11/2026, 10:14:09
```

Then write `${{ secrets.DB_PASSWORD }}` in an app's environment and deploy it. In the app, **Secrets** (in the sidebar's **Security** group, at `/secrets`) shows every name in a folder against every environment, with **New secret** and **Import** at the top ([The Secrets page](./in-the-app)); admins also find its **Syncs** tab there.

## Related

- [Vault key and secrets password](/security/secrets): the secrets password, the vault key, git and registry accounts, secrets that stay on a server
- [API keys](/security/api-keys): a key that may read secrets for a CI job
