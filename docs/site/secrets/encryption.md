---
title: Encryption
---

# Encryption

## Two layers of keys

Each environment has its own **data key**: 32 random bytes. Every secret value in that environment is sealed with it (AES-256-GCM).

The data keys are sealed in turn with the **vault key**, which is kept apart from the database: `keys/vault.key` in the data directory, or `VIGIL_VAULT_KEY`.

```txt
vault key  ──seals──▶  data key of Production  ──seals──▶  every value in Production
           ──seals──▶  data key of Staging     ──seals──▶  every value in Staging
           ──seals──▶  data key of base        ──seals──▶  every base value
```

A sealed value is bound to its own row: the secret, the environment, the server it is for and the version number. A sealed value copied onto another row does not open there.

## What is and is not sealed

| | |
|---|---|
| A secret's value, in every version | Sealed with its environment's data key |
| A change that waits in a protected environment | Its draft is sealed the same way |
| A plain value | Kept as typed, by your choice |
| Digests | A keyed hash. The database alone says nothing about a value, and the same value under two names has two digests |
| A share link | Only the encrypted value. The key is never stored |

A copy of `vigil.db` alone opens no secret. With `keys/` beside it, it opens everything, as Core does. Back up and guard the two together, and keep them apart when you can. See [Backups and restore](/operations/backups).

The webhook secrets, notification channel endpoints, tokens and other values Vigil seals outside the secret store are listed in [Security › Vault key and secrets password](/security/secrets#what-is-encrypted).

## In memory

Core holds the data keys in memory and no values. A value is opened when a deploy needs it and is gone when that deploy's work is done. Nothing in the process keeps an opened value between two runs.

## Rotating the vault key {#rotating-the-vault-key}

`vigil rotate-vault-key` makes a new vault key and seals the data keys again with it. It does not touch a single version, so it takes as long with a million values as with ten. See [A new vault key](/security/secrets#rotating-the-vault-key) for the old key and backups.

## If the vault key is lost {#lost-vault-key}

Nothing opens the values it protected. When Core starts and none of its vault keys opens an environment's data key, it makes a new data key, so you can store values again, and keeps the old one sealed. **Settings › Diagnostics** names each secret that does not open until you enter it again. If the old key turns up, put it into `keys/old/` and restart Core: the old values open again. See [Without the old vault key](/operations/backups#without-the-vault-key).

Core never does this because a key file is damaged or cannot be read: then it stops, or leaves the data keys alone, and its log names the file.

## Rotating an environment's data key

If you think one environment's data key leaked, give it a new one:

```sh
vigil write RotateEnvironmentKey '{"env": "production"}'
```

Every version in that environment is sealed again under a new data key, in one step, and the database is rewritten so nothing sealed under the old key is left in the file. Other environments are not touched. Admins only; unlock secrets first once a secrets password is set.

In the app, an admin opens the environment and chooses **More › Rotate data key…**. It says how many values are sealed again and asks first, then asks for the secrets password when one is set. The environment's **Overview** shows the id of its data key, which changes.

This protects against someone who has the old data key. It does not help against someone who has already read the values: change those at their source and set the new ones.

## Deleting an environment {#deleting-an-environment}

Deleting an environment destroys its data key first. From that moment its values cannot be read, in the database or in any copy of those rows someone took. Then the rows go.

A backup made before the delete still holds the sealed data key, and opens with the vault key of the time. To put the values out of reach of old backups too, delete those backups, or rotate the vault key and delete the old key once no backup from before is kept.

## What encryption does not stop

Core opens secrets itself to run what you set up. Someone with Core's host and its `keys/` folder can open everything.

## Related

- [Hardening](/security/hardening)
- [Backups and restore](/operations/backups)
