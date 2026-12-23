---
title: History
---

# History

Every time a value is set or removed, Vigil writes a **version**. Nothing is overwritten. Rolling back, undoing and restoring all write new versions, so the history only grows.

## Versions

```sh
vigil secrets history DB_PASSWORD --env production
```

```txt
ENVIRONMENT  VERSION  WHEN                  BY     DIGEST
production   3        25/11/2026, 14:02:11  ana    9f3a1c0d22e4  current
production   2        18/11/2026, 09:40:57  ben    41bb07c9a310
production   1        02/11/2026, 16:21:30  ana    9f3a1c0d22e4
```

The **digest** tells two versions apart without opening them. Versions 1 and 3 above hold the same value. A digest says nothing about the value, and the same value under two names has two digests.

`DiffSecretVersions` compares two versions by digest. With `values: true` and Reveal it returns both values, and that is recorded as a read.

In the app, open the secret and its **History** tab, then choose the environment. Each version shows its number, its digest, **Current** for the one in use, and who wrote it when. **Compare** on an older version puts it beside the current one and says **The same value** or **A different value**. **Show both values** reads the two values, and that read is recorded.

## Roll one secret back

```sh
vigil secrets rollback DB_PASSWORD --to 2 --env production
```

The value of version 2 becomes version 4. In the app, **Roll back** on that version does the same. It asks first, and in a protected environment the new version waits for approval.

## Changes

One `SetSecrets` call, one import or one blueprint run is a **change**: everything it set and removed, who did it, when, and a comment if you gave one. Each change is also an event in the [audit log](/security/audit-log) with the names it touched: `secret.changed` (`variable.changed` when it touched plain values only), or `secret.rolled_back` and `secret.rotated` for those.

```sh
vigil read ListSecretChanges '{"env": "production"}'
vigil write RevertSecretChange '{"id": "…"}'
```

`RevertSecretChange` undoes one change: every value it wrote goes back to what it was before. It touches only the secrets that change wrote. When one of them is gone, the revert is refused, also when another secret has its name now.

`ListSecretChanges` answers the newest changes that touch a name you may see, up to `limit` (100 unless you say). Changes of names you may not see are left out and do not count.

In the app, an environment's **Changes** tab lists every change made there, newest first. Each is named by its comment; a rollback, a revert or a restore you gave no comment says what it did instead ("Back to version 2", "Reverts the change of 1 Dec 2026, 09:00", "Back to the snapshot “before the migration”"), in your language, and any other change by the names it touched. Press a change to see the names it touched, each with its versions and digest. **Revert** undoes it after asking first.

In the API, such a change carries the `comment` you gave (empty when you gave none) and always a `note` that says what it did: `{"code": "rollback", "version": 2}`, `{"code": "revert", "of": <the reverted change's time>}` or `{"code": "restore", "at": <the moment>, "snapshot": "<its label>"}`. A change in an environment that was deleted since has an empty `env_name`.

### A plain value that becomes a secret {#plain-to-secret}

Whether a name is a secret changes only when someone says so. Another value for a plain name leaves it plain, and the answer of `SetSecrets` and `ImportSecrets` lists it under `plain`: everyone with View reads it.

A value sent as a secret (`is_secret: true`, **Import as secrets** in the app, `vigil secrets set --as-secret`) to a name that is plain makes the name a secret in the same change, also when the value is the same. The change says so: "set /shop/STRIPE_KEY in Production; /shop/STRIPE_KEY is a secret now". You need Manage on the name in every environment where it has a value. An [uptime check](/observability/checks) whose address uses the name stops, as an address may hold no secret: give the check a plain value.

Every earlier version of the name is sealed too, in every environment. That does not take anything back: **until then, everyone with View could read those values**, and a backup made before still holds them as typed. If one of them was a real credential, renew it.

## An environment at a moment

You can see what an environment held at any past moment and put it back.

```sh
# label now, before a risky change
vigil write CreateSecretSnapshot '{"env": "production", "label": "before the migration"}'

# later: what would going back do?
vigil read PreviewEnvironmentAt '{"env": "production", "snapshot": "…"}'
vigil write RestoreEnvironment '{"env": "production", "snapshot": "…"}'
```

A **snapshot** is a label for a moment. You do not need one: `PreviewEnvironmentAt` and `RestoreEnvironment` also take `ts`, a time in milliseconds.

The preview lists each name with what going back would do: set it again because it was removed or changed, or remove it because it was added since. A restore is one change. It needs Manage on every name it touches.

In the app, **Take a snapshot** on the environment's page asks for a label, such as "Before the payment provider switch". On the **Snapshots** tab, **Restore…** first shows the preview: each name, from which version to which, and the two digests, never a value. **Restore** then writes it as one change. In a protected environment the button says **Ask to restore**. The bin beside a snapshot removes only its label, after asking first: every version stays, and you can still restore to that time.

A secret you deleted comes back with its history when you restore to a moment it existed, with its description, generator and rotation; the rotation counts from the restore. Set again by hand under the same name, it keeps its history but starts with none of those settings. If another secret has been moved to its name since, the deleted one gave way: its history is gone and a restore does not bring it back.

## Related

- [Protected environments](./approvals): a rollback or a restore there waits like any change
- [API: history](/reference/api/security#secret-history-and-waiting-changes)
