---
title: Generated values and rotation
---

# Generated values and rotation

## Let Vigil make the value

For a secret no person needs to know, such as a session key, let Vigil generate it.

```sh
vigil write CreateSecret '{"path": "/shop", "name": "SESSION_KEY",
  "generate": {"kind": "hex", "length": 64}, "generator": {"kind": "hex", "length": 64}}'
```

| Kind | Makes | Length |
|---|---|---|
| `password` | Letters and digits, or an `alphabet` of your own (10 to 128 characters) | 16 to 1,024, default 32 |
| `hex` | Hex digits | 16 to 1,024, default 32 |
| `base64url` | Letters, digits, `-` and `_` | 16 to 1,024, default 32 |
| `uuid` | A random UUID | |
| `words` | Short words joined by `-` | 4 to 24 words, default 8 |

Values come from the system's secure random source, and every character is drawn evenly. A `words` value of 8 words has 71 bits; use 12 or more for something long-lived.

The answer never holds the value. Read it with `vigil secrets get` if you need it.

`GenerateSecretValue` makes a new value for an existing secret with its saved generator.

A secret made in a protected environment keeps the generator you gave it once the change is approved.

The generator is the secret's own, the same in every environment. To change it, you need Manage in each environment where the secret has a value or is rotated.

In the app, a secret's generator is under its **Settings** tab, in **Generator**: the **Kind** (Password, Hex, Base64url, UUID or Words) and its length. To set a generated value in one environment, press **Change** on that environment's row of the **Overview**, turn on **Generate a value**, and press **Generate and save**.

## Rotate on a schedule

```sh
vigil write UpdateSecretSettings '{"path": "/shop", "name": "SESSION_KEY",
  "rotation": {"schedule": "every 30 days", "envs": ["staging", "production"], "then": "notice"}}'
```

| Field | |
|---|---|
| `schedule` | `every 30 days`, `every 2 weeks`, `every 12 hours` (counted from the last rotation), or a [schedule](/automation/workflows#schedules) in English or cron, such as `every monday at 03:00`, in Core's time zone (`VIGIL_TIMEZONE`, else the host's). One Vigil cannot read, or one that would never run, is refused, and the refusal says why. Empty turns rotation off |
| `envs` | The environments to rotate in. Empty means every environment the secret has a value in. An environment you delete leaves the list; when it was the only one, the rotation turns off |
| `then` | `notice`: tell the resources that use it. `redeploy`: also deploy those with `deploy_on.secret_change` on |

When the time comes, Vigil generates a new value in each environment as one change with the source `rotation`. In a [protected environment](./approvals) that change waits. `RotateSecretNow` does it at once.

You need Manage in every environment the rotation writes to. To change a rotation or turn it off, you also need it in the environments it covers now: someone who manages only Staging cannot take Production out.

In the app, the same fields are in the secret's **Settings** tab, under **Rotation**: **Schedule** (`every 30 days`), **Rotate in** (leave it empty for every environment the secret has a value in), and **Then**: **Tell me** or **Redeploy**. **Save** applies them. **Rotate now** in the secret's header rotates at once. It names the environments and the kind of value first, and asks before it does anything. The header shows the schedule, such as "Rotates every 30 days", and the Overview's details give the next rotation.

Each rotation is recorded, and the resources that use the secret show [Secrets changed since deploy](./using-secrets#when-a-secret-changes).

## What rotation does not do

Vigil rotates the value **it** holds. It does not change the password in your database or at your provider. A rotated `DB_PASSWORD` is a new value in Vigil that your Postgres has never heard of.

Use rotation for values your own apps make up and check, such as signing keys and session secrets. For a credential another system holds, change it there, then set the new value in Vigil.

## Related

- [History](./history): every rotation is a version you can roll back
