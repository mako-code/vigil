---
title: Backups and restore
---

# Backups and restore

Everything Vigil knows lives in Core's data directory: the database (`vigil.db`), the keys in `keys/`, and the folders of the apps on Core's own host. This page covers backing up the database and its keys, encrypting backups, and putting a backup back. Your containers' own data lives in their volumes; back those up with [volume backups](/fleet/volumes), which are encrypted with the same backup key.

## What to back up

| | Where | |
|---|---|---|
| The database | `<data dir>/vigil.db` | every resource, user, group, secret (sealed), alert, run and the audit log |
| The keys | `<data dir>/keys/` | Core's identity, the session key, the **vault key**, which seals every secret in the database, and the **backup key**, which opens encrypted backups |

A database backup without `keys/` cannot open its secrets, and signs no session. `keys/` without the database is of no use either. Keep both, and keep them apart when you can: whoever holds both holds everything.

## Settings › Backups

**Settings › Backups** is for admins. Its header holds **Back up now**. Over the page, a notice asks for a copy of the backup key until someone takes one, and another says when a restore waits for Core's next start.

Then come the backups on Core's disk, newest first. Each row says when the backup was made, whether it is encrypted (and whether with a key this Core does not have), its size and, once S3 is set up, whether it reached S3. Press a row to open it under the row: its file, its key, where it is in S3, and **Restore**. The up and down arrows open the next or the one before. Under the list, **Backups and restores** lists the latest of them, each opening its run.

Beside the list are **Encryption** (the switch and the backup key), **S3**, and **Where they are**: the folder on Core's host, how many backups are kept, and the last restore. On a narrow screen they come under the list.

## Encryption

Every backup Vigil writes is encrypted with the **backup key**: Core's database backups and every [volume backup](/fleet/volumes), on Core's disk, on a server and in S3. It is on for every new backup unless you turn it off. A backup made before, or with encryption off, stays as it is and still restores.

The backup key is not the vault key. The vault key seals secrets inside the database. The backup key opens whole backups, so a backup can be restored on a new Core that is given this one key.

### The backup key

Core makes the key with the first backup and keeps it in `keys/backup.key` (readable by Core's user only). **Settings › Backups** shows:

- whether new backups are encrypted (**Encrypt new backups**),
- the key's fingerprint, like `1a2b 3c4d 5e6f 7a8b`, and when it was made,
- whether an admin has taken a copy, and the keys kept for older backups.

Until someone takes a copy, an amber notice at the top of the page asks for it. Its **Show the key** shows the key once, with **Download key file** and **Copy**. The key closes only after you tick **I saved it somewhere apart from the backups** and press **Done**:

```txt
# Vigil backup key 1a2b 3c4d 5e6f 7a8b, made 2026-11-23T03:00:00.000Z. Keep it apart from the backups it opens: without it they cannot be read.
VIGIL-BACKUP-KEY-1:EXAMPLE_not_a_real_key_EXAMPLE_not_a_real_k
```

Keep the file apart from the backups, in a password manager or a safe. Without it, an encrypted backup cannot be read, by you or anyone else. After it is shown, Vigil does not show it again; it stays in `keys/backup.key` on Core's host. A key file Vigil did not make here (one you put in `keys/backup.key` yourself, or a key made after the database backup you restored) is never shown either: take it from Core's host, or make a new key. Showing the key, or making a new one, needs an admin, and the [secrets password](/security/secrets#the-secrets-password) when one is set.

### A new key

**Create a new key** asks first, then makes a new backup key and shows it once. New backups are encrypted with it. The key before is kept in `keys/old/backup-<id>.key`, so the backups it encrypted still open. Keep `keys/old/` for as long as you keep those backups.

### A key from another Core

**Add a key** takes a key file from another Core (paste it, or read it from its file). Core keeps it in `keys/old/` and opens the backups it encrypted. Each backup's row says whether it is encrypted, and with a key this Core does not have, for example "Encrypted with 1a2b 3c4d 5e6f 7a8b, a key this Core does not have". Once you add that key, the row says "Encrypted".

### How backups are encrypted

Each backup has a key of its own, which encrypts it in 64 KiB chunks with AES-256-GCM. That key is sealed with the backup key's public half (X25519) and kept in the backup's header, with the backup key's id. A chunk that was changed, moved, dropped or added is refused, and so is a backup that was cut short. A backup is encrypted as it is written, never held in memory whole.

Servers back their volumes up with the public half only: an agent never holds anything that opens a backup. Core chooses each volume backup's key and records the backup only when its header seals that key, so a server cannot have Core open a backup it did not make (another server's, in a shared bucket). For a restore, Core opens that one backup's key and sends it to the agent.

### Turning it off

Turn **Encrypt new backups** off in **Settings › Backups** (`UpdateBackupEncryption`, admins) to write new backups as plain files. The switch applies at once. When a [secrets password](/security/secrets#the-secrets-password) is set, Vigil asks for it before turning encryption off, as it does before showing the key; turning it on needs nothing more. Backups already made stay as they are.

## Backing up the database

**Settings › Backups** → **Back up now** (`BackupCoreDatabase`, admins) writes a consistent copy of the database while Core runs (SQLite's `VACUUM INTO`), encrypted with the backup key:

```txt
<data dir>/backups/vigil-2026-11-23T03-00-00-000Z.db.vgb
```

Core goes on answering while a large database is copied. With encryption off, it is a plain SQLite file ending in `.db`. The folder is readable by Core's user only. The last 14 are kept; older ones are removed.

```sh
vigil run BackupCoreDatabase
```

### Every night

Make a workflow from the **Nightly backup** starting point: one call, `BackupCoreDatabase`, every day at 03:00.

### To S3

Give Core a bucket and every backup is also uploaded there, encrypted as it is on Core's disk. Anything that speaks S3's API works: AWS, MinIO, R2, B2.

```yaml
    environment:
      VIGIL_BACKUP_S3_BUCKET: acme-vigil-backups
      VIGIL_BACKUP_S3_REGION: eu-central-1
      VIGIL_BACKUP_S3_PREFIX: vigil/
      VIGIL_BACKUP_S3_ACCESS_KEY_ID_FILE: /run/secrets/s3_key_id
      VIGIL_BACKUP_S3_SECRET_ACCESS_KEY_FILE: /run/secrets/s3_secret
      # VIGIL_BACKUP_S3_ENDPOINT: https://minio.internal:9000
```

A failed upload keeps the backup on Core's disk, and the run says why. **Settings › Backups** shows the last upload under **S3**, and each backup's row says whether it reached S3.

### The keys

`keys/` does not change often: back it up once, and again after you rotate Core's key, the [vault key](/security/secrets#rotating-the-vault-key) or the backup key. After a rotation, `keys/old/` holds the keys older backups need. Copy it somewhere other than the database's backups:

```sh
tar -czf vigil-keys.tgz -C /var/lib/vigil keys
```

Or give Core its vault key from outside (`VIGIL_VAULT_KEY_FILE`), kept in your secrets manager; then `keys/vault.key` is only read to open what it sealed before.

## Restoring

In **Settings › Backups**, press a backup to open it, then **Restore** (`RestoreCoreDatabase`, admins). Vigil asks first and says what goes: everything changed since the backup was made, counted as the runs and changes Activity recorded since then ("Since then, Activity recorded 12 runs and 40 changes. They are lost too.").

The same question asks you to **confirm it is you**: type your password, or a code from your authenticator (a recovery code works too). A restore puts back an older state of everything, also what was protected since: an account that was deactivated, an API key that was deleted, an approval policy that did not exist yet. So one admin's open session is not enough to do it. Core checks the proof before anything is staged; a wrong password is said in the dialog and nothing ran. An admin whose account has no password and no code (it signs in through a sign-in provider only) restores in the 10 minutes after signing in, and is otherwise asked to [sign in again first](/security/two-step#confirming).

Nothing is overwritten while Core runs:

1. The backup is opened (an encrypted one with the backup key that encrypted it) and checked: it must be a Vigil database, whole.
2. The current database is copied to `backups/pre-restore/`, so you can go back.
3. The backup is staged, and replaces the database **when Core next starts**.

If this Core does not have the vault key the backup's secrets were sealed with, the run names every secret that will not open, and what to do: see [Without the old vault key](#without-the-vault-key).

Then restart Core:

```sh
docker restart vigil
```

What changes between staging and the restart is lost. Until the restart, a notice at the top of **Settings › Backups** says the restore waits, and its **Take it back** (`CancelRestoreCoreDatabase`) takes it back. While one waits, every other backup's **Restore** is unavailable.

From a script or the CLI the proof goes with the call, as `password` or `code`:

```sh
vigil run RestoreCoreDatabase file=vigil-2026-12-14T02-00-00-000Z.db.vgb --code 123456
echo "$VIGIL_ADMIN_PASSWORD" | vigil run RestoreCoreDatabase file=vigil-2026-12-14T02-00-00-000Z.db.vgb --password-stdin
```

The CLI never takes the password as an argument, so it is not left in your shell's history. Without a proof the call answers `403` and says what to send; an account with no password and no code restores in Vigil itself, signed in. A restore runs only when its admin asks for it themselves: a workflow step, a schedule, a webhook and an [AI client](/ai/mcp) are refused, whatever they send.

The [audit log](/security/audit-log#after-a-restore) comes back as the backup held it. When Core starts on the restored database it signs where the log stood and writes `audit.chain.restored`, so the restore is on record after it: who staged it, the backup's file and when the backup was made (`backup_made_at`); events written after the backup are only in your sinks and exports. A refused proof is in the log too, as `backup.restore_staged` with the outcome `denied`.

**Everyone who is told of alerts hears of it.** As Core starts on the restored database it raises a Critical [`CoreDatabaseRestored`](/observability/alerts#alert-types) alert, "ada restored Core's database from a backup", with the backup's file and time. It goes to every notification channel that is on, whatever the channel filters by, as a break-glass window does. The channels are the ones the restored database holds: a channel added after the backup is gone with everything else, so check them after the restart.

A restore keeps this install's [secrets password](/security/secrets#the-secrets-password) and recovery key, whatever the backup holds. An encrypted backup whose key this Core does not have is refused, naming the key it needs.

### What comes back with a restore {#what-comes-back}

**Everyone signs in again.** A backup holds the sessions that were open when it was made. When Core starts on the restored database it ends every one of them, so a session that was ended since (a sign-out everywhere, a changed password, an admin's sign-out) is never alive again for whoever still holds its cookie. The audit log has a `session.revoked` event for each person, after `audit.chain.restored`, with the reason "A backup was restored: everyone signs in again" (`restored`), so it never reads as an admin's sign-out.

Everything else is as the backup held it, also what you changed on purpose since. Go through it after the restart:

| Back as it was | Check |
|---|---|
| Accounts turned off or deleted since | **Settings › Users**: deactivate them again |
| API keys deleted since, and passwords changed since | delete the keys again (**Your account › API keys**, or a service user's page); have people whose password had leaked choose a new one |
| Permissions, groups and roles | take away again what was taken away since |
| [Approval policies](/security/approvals) and protected secret environments | a policy added since is gone, one weakened or removed since is back |
| The [security policy](/security/policies), sign-in providers, directory sign-in | **Settings › Security policy** |
| Secrets, and every resource's config | a value rotated since is the old one again |

### On a new host

With the old `keys/` folder:

1. Install Vigil on the new host, and stop it before its first start (or remove what that start made, the `initial-admin-password` file too).
2. Put the old `keys/` folder in place, and the backup in `<data dir>/backups/`.
3. Start Core, sign in, and restore the backup from **Settings › Backups**. Restart Core.

With only the backup and its key file (the one you saved from **Show the key**):

1. Install Vigil on the new host and sign in.
2. **Settings › Backups** → **Add a key**: paste the key file, or read it from its file.
3. Copy the backup into `<data dir>/backups/` (`vigil-….db.vgb`). It shows up in the list.
4. **Restore** it, then restart Core.

Agents that dial in (outbound) reconnect by themselves if the new Core has the same address and keys. With only the backup and its key file, the new Core has a key of its own, which your agents do not trust yet: give each agent the new key (**Settings › Core**) in `VIGIL_CORE_PUBLIC_KEYS` ([Connecting a server](/fleet/connecting#when-a-server-will-not-connect)).

#### Without the old vault key {#without-the-vault-key}

A backup holds your secrets sealed, never the vault key that opens them. Restored on a Core that has another vault key, they do not open. **Restore** says so in its run before you restart, with the names, so you can still take it back or fetch the key:

- **You have the old `keys/vault.key`** (or the value of `VIGIL_VAULT_KEY`): put it into `<data dir>/keys/old/` under any name ending in `.key` that does not start with `backup-` (those are backup keys), for example `keys/old/before.key`, and restart Core. Everything opens again. This works before the restore and at any time after it, and what you entered in between stays.
- **You do not**: enter the values again. Core makes new keys of its own when it starts, so every secret takes a new value at once. **Settings › Diagnostics** lists what still does not open (secrets by name and environment, notification channels, git and registry accounts, and so on) until you have entered it, and Core's log names it at every start. A deploy that needs one of these secrets stops and names it. The old values stay in the database, sealed, in case the key turns up.

Two things people hold do not work on the new Core either, as they were made with the old `keys/` folder:

- **Authenticator apps and recovery codes.** At sign-in Vigil says it cannot check them. An admin who can sign in chooses **Reset two-step sign-in** on the person's page in **Settings › Users**. If that is you, and nobody else can sign in, run this on Core's host, then sign in with your password and set it up again:

  ```sh
  docker exec -it vigil vigil reset-two-step ada
  ```

  Passkeys and security keys go on working if Vigil keeps its address.
- **API keys.** Make new ones, also for service users and CI.

### Opening a backup without Core

`vigil decrypt-backup` opens an encrypted backup on any machine with the CLI and the key file. It needs no Core and no network:

```sh
vigil decrypt-backup vigil-2026-11-23T03-00-00-000Z.db.vgb --key-file vigil-backup-key-b8e6459d4cce08fc.txt -o vigil.db
vigil decrypt-backup pgdata-20261123T030000Z-ab12.tar.gz.vgb --key-file vigil-backup-key-b8e6459d4cce08fc.txt -o pgdata.tar.gz
```

## Related

- [Volumes and their backups](/fleet/volumes)
- [Upgrade guide](/prologue/upgrade)
