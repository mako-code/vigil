---
title: Vault key and secrets password
---

# Vault key and secrets password

The values your configs use as `${{ secrets.NAME }}` live in the secret store, which has a section of its own: start at [Secrets](/secrets/), and see [The Secrets page](/secrets/in-the-app) for **Secrets** in the app.

This page covers what sits beside the secret store: secrets that never enter the database, git and registry accounts, the vault key that seals everything Vigil keeps, and the secrets password that guards reading a value.

## Secrets that never enter the database

### Core's own

`VIGIL_SECRET_<NAME>` in Core's environment is a secret named `NAME`, used as `${{ secrets.NAME }}` like any other, never stored, never shown. Use the `_FILE` form with Docker secrets:

```yaml
    environment:
      VIGIL_SECRET_REGISTRY_TOKEN_FILE: /run/secrets/registry_token
```

Who may use one is decided as for a base value of that name at the root: `REGISTRY_TOKEN` is used by whoever holds Use on `base:/REGISTRY_TOKEN`. On a fresh install that is everyone signed in ([the grant every install starts with](/secrets/access#the-grant-every-install-starts-with)); once you give Use only by grant, give it for the names people need:

```sh
vigil write SetSecretGrant '{"subject": {"type": "UserGroup", "id": "deployers"},
  "pattern": "base:/REGISTRY_TOKEN", "level": "Operate"}'
```

It is checked when a resource is saved and again at every run, like every secret. Resources an admin saved last pass.

### A server's own {#a-server-s-own-secrets}

An agent can hold secrets that never leave its host: `VIGIL_SECRET_<NAME>` in the agent's environment. Apps, builds and workflow checkouts on that server use them as `${{ secrets.NAME }}`; they are filled in on the host, where Core left the name unfilled (in a command as an environment variable of that command, never as text in it: [Use a secret in a command](/secrets/using-secrets#use-a-secret-in-a-command)). Core and the browser only ever see «secret». `ListSecrets` with the server as its target lists their names.

Use these for what one host needs and Core should never hold: that server's database password, a key only it uses.

## Git and registry accounts

**Settings › Git and registry accounts** holds tokens for private repositories and registries: a domain, a username and a token. Apps, builds, blueprints and workflow checkouts name an account by its username; the token is filled in on its way to the server and never sent to the browser. Press an account's row to open it: its domain, whether a git account clones over HTTPS, how a config names it (`git_account = "acme-bot"`) and which apps, builds and workflows use it, with **Replace the token** and **Remove** for admins. A token can be replaced, never read back.

Each domain and username pair must be unique within its account type. You can change both in one edit. If another account already uses that pair, Vigil keeps the original settings and tells you why the edit failed. API clients receive HTTP 409 for this conflict.

Accounts can also come from Core's environment, never stored (`VIGIL_GIT_PROVIDERS`, `VIGIL_IMAGE_REGISTRIES`):

```yaml
    environment:
      VIGIL_GIT_PROVIDERS: '[{"domain": "github.com", "accounts": [{"username": "acme-bot", "token": "…"}]}]'
```

On GitHub, the [GitHub App](/deploying/github-app) needs no account at all.

## What is encrypted {#what-is-encrypted}

Every secret the database keeps is sealed with AES-256-GCM. The **vault key** is kept apart from the database: `keys/vault.key` in the data directory (made on first start), or `VIGIL_VAULT_KEY` (32 bytes, as base64 or 64 hex digits). The values of the secret store are sealed under their environment's own data key, and those data keys under the vault key: see [Encryption](/secrets/encryption). The rest is sealed with the vault key itself:

| Sealed | |
|---|---|
| The data keys of secret environments | one per environment |
| Webhook secrets | each resource's own |
| Notification channels' endpoints | the address (which is the token for Slack, Discord, Teams and Google Chat), bot and app tokens, SMTP passwords, a Custom channel's signing secret |
| A blueprint's YAML written in the app | with the files it read and its plan |
| Two-step secrets | authenticator app secrets |
| Git and registry tokens | |
| The GitHub App | its private key, client secret and webhook secret |
| Sign-in providers | each provider's client secret |
| Directory sign-in | the bind password |
| Volume backups | the access key and secret of an S3 destination |
| Audit log forwarding | each destination's secret |
| Approval requests | what a waiting change or run was asked with; a change's goes when its request is decided |

Not sealed: plain values (by your choice), configs' other fields (a password typed straight into a compose file instead of `${{ secrets.NAME }}` is part of the config, as typed: [leak scanning](./leak-scanning) points it out), Activity and alerts (secrets in them are hidden when they are written), and password, API-key, SCIM-token and recovery-code hashes.

A copy of `vigil.db` alone opens none of these, and signs no session. With `keys/` beside it, it opens everything, as Core does: back up and guard the two together, and keep them apart when you can. See [Backups and restore](/operations/backups).

### A new vault key {#rotating-the-vault-key}

**New vault key** in the **Secrets password** section of the **Secrets** page (`RotateVaultKey`, or `vigil rotate-vault-key`) makes a new `keys/vault.key` and seals everything sealed with the old one again, in one transaction, then rewrites the database file so nothing sealed under the old key is left in it. For the secret store that is the data keys only: no value is touched, however many there are. Admins only; once a secrets password is set, unlock secrets first.

```sh
vigil rotate-vault-key          # asks first; --yes does not
```

The old key is kept in `keys/old/<id>.key` (and as `keys/vault.key.old`): backups made before the rotation hold values sealed with it, and opening one restored needs it. Delete it once no backup from before is kept. `GetVaultKeyStatus` shows the current key's id and the old ones kept. A key given in `VIGIL_VAULT_KEY` is not rotated here: change it there.

## The secrets password {#the-secrets-password}

Admins can read secrets, and so can whoever holds [Reveal](/secrets/access#reading-a-value) on one. A stolen session or API key could too, so an admin can set a **secrets password**: from then on, a secret is shown as typed only to a session or key that proved it in the last five minutes.

On the **Secrets** page, the **Secrets password** section (admins) → **Set a secrets password**. It is separate from sign-in passwords, at least as long as the [security policy](./policies) asks of a sign-in password, and kept as a hash. Vigil then shows a **recovery key**, once: keep it somewhere safe.

| Without proving it | With it (five minutes) |
|---|---|
| reading a stored secret is refused | a stored secret you hold Reveal on can be read, one at a time (each read is recorded) |
| webhook secrets, notification channel endpoints and a blueprint's text show as `********` to admins | they show as typed to admins |
| exports (`vigil export`) write those fields as `********` | an admin's export writes them as typed, and is recorded in the audit log. A stored secret's value is never in an export either way |
| a masked webhook secret or endpoint saved back keeps the stored one | |

In the app, a stored secret in a field (the webhook secret: **Secret for this app**, **Secret for this build**, **Secret for this repo**; a Custom channel's **Signing secret**, a notification channel's bot token) shows as dots with an eye at the field's end. Press the eye: while you have no grant it asks for the secrets password (**Show secrets**), then shows the real value; press it again to hide it. When the grant ends the field goes back to dots. Only admins get the eye on a stored secret. A value you type in its place is yours to see: the eye then shows it without asking. Secrets on the **Secrets** page have an eye in each cell (**Reveal**), which asks the same way.

Prove it with **Show secrets** in the app, `UnlockSecrets` in the API, or `vigil unlock-secrets`; end it at once with `LockSecrets` or `vigil lock-secrets`. A grant also ends when Core restarts, the password changes, or its holder is no longer an admin and holds Reveal on nothing. Someone who is not an admin can unlock only when they hold Reveal on a secret, and unlocking lets them read that secret and nothing else: webhook secrets, notification channel endpoints and exports with secrets stay an admin's. A list never shows a stored secret's value, unlocked or not.

```sh
VIGIL_SECRETS_PASSWORD=… vigil export > vigil.yaml     # secrets as typed
vigil export --masked > vigil.yaml                     # never asks
```

Wrong passwords and recovery keys are slowed down as wrong sign-ins are. Every attempt is recorded in Activity and an event in the [audit log](./audit-log) (never what was typed), and five wrong ones within 15 minutes raise a **Secrets password given wrong** alert.

### Forgot it

**Reset with the recovery key** sets a new password with the recovery key. The key works once: a new one is created and shown. **Create a new recovery key** (`RotateSecretsRecoveryKey`) replaces it while you still know the password.

### What it does not do

It guards **reading** secrets, not **using** them. An admin can still point a notification channel, an app or a workflow's script at `${{ secrets.A_SECRET }}` and have Core send it where they choose, because Core opens secrets itself to run what admins set up. So a stolen admin session cannot read secrets through the API, but can still make Core use them: that is what the Activity and the failure alert are for. Nor does it guard against someone with Core's host: Core opens every secret with `keys/vault.key`.

Restoring a backup keeps this install's secrets password.

## Related

- [Hardening](./hardening)
- [Leak scanning](./leak-scanning): a credential written out in a compose file, an environment or a repo is said, with **Turn it into a secret**
- [API: secrets](/reference/api/security#secrets) and [the secrets password](/reference/api/security#the-secrets-password)
