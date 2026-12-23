---
title: Volumes and their backups
---

# Volumes and their backups

Named volumes hold what your containers keep: databases, uploads, state. Vigil lists every volume on every server, lets you browse and edit what is inside one, and backs volumes up to a folder on the server or to S3, by hand or on a schedule.

## Browsing a volume

A server's **Volumes** tab lists its volumes in one table: each one's name, driver and size, and whether a container mounts it (**In use** or **Unused**), with how many there are and how much space they take above it. Show **All**, **In use** or **Unused**, or type part of a name in **Find a volume**. A volume with no name (one Docker made for a single container) shows as `Anonymous 3cda6f471518`. Click a row to open the volume's page. The table shows 50 volumes at a time: **Show 50 more** under it brings the next ones (it says how many are left when fewer remain).

A volume's page (Servers / local / Volumes / pgdata) says how much it holds, which containers mount it, its driver, scope and age, and its mount point on the server (click it to copy). It has three tabs:

- **Overview**: the containers that mount it, where and whether they may write to it (each opens its container), what it holds at the top (each opens in **Files**), its last three backups and its labels.
- **Files**: its folders as columns. Click a folder to open it beside the one before; click a text file to show it in the last column (up to 256 KB is shown whole). While nothing is chosen, the last column shows the volume's README, or what changed last. The keys work too: Up and Down within a column, Right into a folder, Left back out.
- **Backups**: its backups, and the server's rules that back it up on a schedule (see below).

With **Manage** on the server, **Files** also lets you:

- **Edit** a text file under the columns and save it with **Save file** (or Cmd-S, Ctrl-S); its owner and mode are kept. A file that is not UTF-8 text is shown and says so, but is not edited here: saving would lose the characters Vigil cannot read.
- **Upload** a file (up to 512 MB) into the folder open now, make a **New folder**, and under **⋮** **Rename or move** or **Delete** what is chosen (Delete asks first).

Each change is recorded in Activity that names the path, never the contents. Opening a file is written to the [audit log](/security/audit-log) (`volume.file_read`): who read which path in which volume, and from where. Files are read and written by a small helper container with no network that stays inside the volume: nothing is read or written through a link out of it. It reads past the modes files have, so the private folder of a database opens too; nothing about who may read them changes. A folder with more than 20,000 entries shows the first 20,000 and says how many there are.

## Backing up a volume

**Back up now**, at the top of a volume's page on every tab (`BackupVolume`), writes a gzipped tar of it, with a manifest beside it that records its size, its sha256 checksum and the files it holds. Both are [encrypted with the backup key](/operations/backups#encryption) (their names end in `.vgb`), unless encryption is off:

- to **a folder on the server** (`VIGIL_VOLUME_BACKUP_DIR` on the agent, or `volume-backups` in its root), readable by the agent's user only, or
- to **S3** (or anything that speaks its API: MinIO, R2, B2), uploaded in parts.

```sh
vigil run BackupVolume local volume=pgdata destination=s3 stop=true
```

With `stop` (**Stop 1 running container while it is copied** in the dialog), the containers that use the volume are stopped while it is copied and started again after, so a database's files are consistent. Without it, the dialog says which running containers the copy is taken from live; a file that goes away during such a copy is left out, and the run says how many did. When a file is cut short during it (a log that is emptied), Vigil copies the volume once more from the start, and the run says so. Backing up needs **Manage** on the server: a backup reads all of a volume.

What uses a volume is stopped like this:

- A **container** is stopped and started again. One that is restarting again and again, or is paused, counts as using the volume too; a paused one is paused again after. Docker removes a container started with `--rm` as it stops, so while one uses the volume nothing is stopped and the run says which: stop it yourself first.
- A **swarm service** is scaled to 0 and back to the replicas it had, since the swarm would start another task at once. The server has to be a manager of the swarm. A global service or a job cannot be scaled to 0: the backup stops with the reason, before anything is stopped. After a backup, `docker service rollback` goes back to the service as it is: Docker keeps one earlier version, and the two scalings use it up.
- **Vigil's own container** is never stopped. Vigil's own data has [backups of its own](/operations/backups).

If the agent itself ends in between, it starts the containers and scales the services back when it is up again. A restore that had already cleared the volume is the exception: see [When a restore is cut off](#when-a-restore-is-cut-off).

A container that uses several volumes is started again once none of them is being restored or backed up with its containers stopped, so two restores at once never start it on a volume that is still being filled. The run says when a container stays stopped, and for which volume. One you start yourself in the meantime is left as it is.

A backup that ends while Core and the server have lost each other, or while Core restarts, still counts: Vigil asks the agent how it ended once both are back, lists the backup and lets the rule's older ones go. Its run stays in progress until then, for ten minutes at most while the server is away; after that it fails, and is put right when the server returns. A backup whose end nobody knows, because the agent was killed, is removed.

One backup or restore of a volume runs at a time. Another one waits for it, so two rules due at the same minute make two backups.

A backup holds each file's contents, owner, mode and time, folders, links, hard links and pipes. It does not hold extended attributes and access control lists, and a sparse file comes back at its full size.

### On a schedule

**Volume backups**, at the end of a server's **Settings**, holds its rules: **Add rule**, then **Edit…** or remove one (removing asks first). A rule picks volumes (a [name pattern](/automation/workflows#calls): `pgdata`, `data-*`), a schedule, where backups go, and how many to keep; as you type the volumes, the dialog says which of the server's volumes the rule covers now:

| Field | |
|---|---|
| **Volumes** | names, wildcards or a regular expression between backslashes, comma separated |
| Schedule | in English or cron, like [schedules](/automation/workflows#schedules), in Core's time zone (`VIGIL_TIMEZONE`, else the host's). Saving checks it in that same zone: one Vigil cannot read there, or that no date matches (`0 0 31 2 *`), is refused with the reason |
| **Destination** | this server's folder, or S3 |
| **Keep the last** | keep the newest N of the rule's backups of each volume (0: no limit) |
| **And any younger than** | keep the ones younger than N days (0: no age limit). A backup stays while either limit keeps it |
| **Stop the containers that use a volume while it is copied** | stop the containers that use a volume while it is copied |
| **On** | an off rule keeps its settings and does not run |

Two people can change the rules at the same time: each save keeps the rules the other one added or changed. When both changed the same rule, or one removed the rule the other was editing, the second save is refused, and the page shows the rules as they are now. Save again to keep your version. Over the API, `UpdateVolumeBackupSettings` does the same when you send the rules as you read them as `was_rules`; without it, `rules` replaces them all.

A rule's retention only ever lets go of its own backups. A backup that fails opens a **VolumeBackupFailed** alert (Critical) until the next good one. A volume's **Backups** tab lists, under **On a schedule**, the rules that cover it, when each runs next, and where its backups go.

S3 for volume backups is set per server, with **Set up S3…** under **Volume backups**: endpoint, bucket, region, prefix and keys. The keys are never shown again; a new endpoint or bucket needs them typed again. **Remove S3** leaves the backups already there in S3.

Each backup's row says whether it is encrypted (`525 B · encrypted · This server's folder · by ada`), on the **Backups** tab and in the volume's **Overview**, and the **Back up** dialog says whether the backup it makes will be ("An encrypted, gzipped copy of every file in it…"). The server encrypts with the backup key's public half only: it never holds anything that opens a backup.

## Restoring

**Restore…** on a backup's row (`RestoreVolume`) puts it back into **This volume**, or into **A new volume** you name (`pgdata-restored` by default). Over this volume, the dialog says what goes: everything in it now, with its size. While a container that uses the volume runs, **Replace pgdata** waits until you switch on **Stop 1 running container during the restore**; those containers start again after. Before anything is cleared or written, Vigil checks the archive against the checksum it recorded, that the volume has room for it, and every entry. A link comes back as the link it was, also one that points outside the volume: links are made last, so nothing is written through one. An entry with an absolute path or a `..` in it, one that would be written through a link, and a device file are left out, and the run names them. Core opens an encrypted backup's key and sends it to the server for this one restore; nothing decrypted is written anywhere but into the volume.

### When a restore is cut off

A restore clears the volume and fills it again. Until it clears anything you can cancel it, and nothing has changed. From then on it goes on to its end on the server, whatever happens to its caller: a lost connection, a restart of Core and a cancelled workflow do not stop it, and its run says how it ended.

What does stop it is the end of the agent (its container is restarted, or the server goes down; Core's own server has its agent inside Core, so a restart of Core is one there) or a failure of the server, such as a full disk. The volume then holds only part of the backup, so Vigil starts nothing on it:

- The containers and services that were stopped stay stopped, also ones that use another volume too. The run names them. While they wait, Vigil changes the restart policy of a container with `always` to `unless-stopped`, and of one with `on-failure` to `no`, or Docker would start it when the server is back. It gets its own policy back when it starts.
- A **VolumeRestoreIncomplete** alert (Critical) opens, naming the volume and the backup.
- A backup of the volume is refused, by hand and by a rule, so half a volume never takes the place of a good backup. So is a backup that would have to stop a container which also uses such a volume, since Vigil could not start it again.

There are two ways out:

- **Restore the volume again.** The restore clears what is there, fills the volume and starts what was stopped, and the alert closes.
- **Dismiss the alert**, if the volume is fine as it is, for example because you put its files right yourself. Vigil then starts what it had left stopped, and backs the volume up again. If the server is away, this happens once it is back.

You can also start a container by hand. It is yours from then on, and Vigil does not hold it any longer; the volume still counts as partly restored until you do one of the two.

A restore into a new volume that is cut off leaves nothing to put right: the agent removes the new volume when it is back, and you restore once more.

Restoring single files works the same way: once it has begun to replace files it goes on to its end.

**Download** streams a backup through Core to your browser, as it is stored: an encrypted one stays encrypted (open it with [`vigil decrypt-backup`](/operations/backups#opening-a-backup-without-core)). The bin at the row's end (`DeleteVolumeBackup`) deletes one; it asks first, saying when the backup was made, its size and where it is.

### Single files

A backup's row opens the backup's own page (Restore…, Download and Delete, and the page itself, need **Manage** on the server). It shows when the backup was made, whether it is encrypted, its size and where it is, and its folders in the same columns as the volume's files, read from the backup (`ListVolumeBackupFiles`). There you can:

- **Download** one file, opened on the way (`GET /volume-data/backup/file`).
- **Choose** files, and folders from the head of **Files** (**Choose uploads** for the folder open), then **Restore** them (`RestoreVolumeFiles`). What you chose is listed under **Chosen**, beside the files; **×** leaves one out again.

A restore puts each one back at **Where they were**, or under **A folder in the volume** that you name (`restored-20261123T030000Z-ab12` by default), keeping its path below it, so nothing else in the volume is touched. Before anything is written, Vigil checks what is in the way (`PlanVolumeBackupFiles`):

- A file already there is replaced only when you say so: a dialog names it, **Replace them**. Without that, the restore stops and writes nothing.
- The files must fit in what is free on the volume and what the files they replace give back. Otherwise the restore stops and writes nothing.
- A link where a folder is gone through, or a file where a folder goes, is refused whatever you choose. Restore into a new folder instead.
- A folder above a chosen file that is gone from the volume comes back with the owner and mode the backup has for it.
- A chosen hard link comes back with its contents, also when you did not choose the file it was linked to. It is then a file of its own.
- A chosen link that points outside the volume is left out, and the restore's log names it. Everything else you chose is restored.
- Paths with `..`, and folders outside the volume, are refused.
- A file or folder whose name holds a line break is left out, and the restore's log names it.

For example, to put back `app/conf/app.env` from last night's backup of `shop-data`, and the `uploads` folder beside what is there now:

```sh
vigil backup-files local local:shop-data/20261123T030000Z-ab12 app/conf
vigil restore-files local local:shop-data/20261123T030000Z-ab12 app/conf/app.env --yes
vigil restore-files local local:shop-data/20261123T030000Z-ab12 uploads --into restored-uploads
```

`--yes` replaces a file that is already there; `--target <volume>` restores into another volume. Every call needs **Manage** on the server: opening a backup reads what it holds.

A backup's manifest lists up to 200,000 files and folders; a larger one is listed from its archive, which takes longer. A backup of more than a million cannot be browsed: restore it whole.

## Removing volumes

**Delete** at the end of a volume's row on the **Volumes** tab, or **Delete volume** under **⋮** on its page (`DeleteVolume`), asks first, naming it: its data goes for good. While a container mounts the volume, Delete waits and says why: stop or remove what uses it first. **Remove unused** on the **Volumes** tab (`PruneVolumes`) says how many volumes no container mounts and how much space they take before it removes them, named ones too. Who may delete or remove volumes follows the level each execution needs on the server: a button you may not use is not shown.

Both need **Manage** on the server, as making a volume and backing one up do: a server's volumes hold the data of every app on it, also of apps you have no permission on. With Operate, which is for running things, the call is refused with `403` and nothing starts.

## Related

- [Backups and restore](/operations/backups): Core's own database.
- [API: volumes](/reference/api/fleet#volumes)
