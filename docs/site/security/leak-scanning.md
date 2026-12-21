---
title: Leak scanning
---

# Leak scanning

A password or an API token written straight into a compose file, an environment or a repository can be read by everyone who can read that text. Vigil looks for them in two places and tells you. It never refuses a save or a deploy for one.

- **When you save** an app's compose file or environment, Core checks the text.
- **When an app deploys from a repo**, the server's agent scans the clone.

## When you save

Save this as an app's environment:

```
TZ=Europe/Berlin
DATABASE_URL=postgres://app:kV8nQ2xLm4Rt7w@db:5432/app
STRIPE_KEY=${{ secrets.STRIPE_KEY }}
```

The save goes through, and the **Environment variables** tab shows an amber block:

> **1 secret is written out in this text**
> Environment, line 2 · A password inside an address: `kV8…` (14 characters) · **Turn it into a secret**

The block names the line, what the value looks like, and at most its first four characters with its length. It stays until the text no longer holds the value. The app's **Overview** says it too, in one amber line ("2 secrets are written out as plain text in the compose file"), with **Show** to the tab that holds them. `STRIPE_KEY=${{ secrets.STRIPE_KEY }}` is not flagged: a `${{ secrets.NAME }}` reference is never a finding, and neither is a compose `${VAR}`.

The same check runs on an app's compose file when it is written in Vigil. A compose file that lives on the host or in a repo is not part of what you save in Vigil, so the save check does not read it; for a repo, see [When an app deploys from a repo](#when-an-app-deploys-from-a-repo).

### What it looks for

- About 45 kinds of credentials that carry their own mark: AWS access keys, GitHub, GitLab, Slack, Stripe live keys, Google API keys, npm, PyPI and Docker Hub tokens, and others like them.
- The header of a private key (`-----BEGIN … PRIVATE KEY-----`).
- A signed token (a JWT's three parts).
- A password inside an address: `scheme://user:password@host`.
- A random-looking value on a `KEY=value` line whose key contains `PASS`, `SECRET`, `TOKEN` or `KEY`. "Random-looking" is a Shannon entropy above 4.0 bits a character, which a value of 16 characters or fewer cannot reach.

Placeholders such as `password`, `changeme` or `<your-token>` are left alone. So are public keys, and keys that name a file, a path or an address (`KEY_FILE`, `TOKEN_URL`).

### Turn it into a secret

Whoever may write a secret where the app reads its secrets sees **Turn it into a secret** beside each finding. It opens a small dialog with a suggested name, taken from the line (`DATABASE_PASSWORD` for the example above), which you can change. When you confirm:

1. Vigil creates a secret with that name and the value, in the app's own [secret environment and folder](/secrets/environments-and-folders), [sealed like every secret](/secrets/encryption).
2. The text gets `${{ secrets.DATABASE_PASSWORD }}` where the value stood, and is saved.

```
DATABASE_URL=postgres://app:${{ secrets.DATABASE_PASSWORD }}@db:5432/app
```

The next deploy fills the value in as before, and from then on it is hidden in every log. Your browser does not send the value for this: Core reads it from the text it saved.

The action needs Manage on the app and Manage on that name under [Secrets](/secrets/access), so only people who hold both see it. Everyone else who can read the app sees the findings, and can ask for the grant or change the text themselves. Where the app's environment is [protected](/secrets/approvals), the value waits like any change and the app does not deploy until it is applied. From the API it is `MakeSecretFromFinding`, which takes the app, the finding's `field`, `line`, `col` and `rule`, and the `name`.

A few findings carry **Move this one by hand** instead: a private key (it spans several lines), and a value with a `$`, a quote, a backslash or a space, which compose would read differently once replaced. Set the secret yourself (`vigil secrets set NAME`, or **New secret** in **Secrets**) and write `${{ secrets.NAME }}` in the text.

### Where the value can still be read

- The finding itself never carries the value: not in the answer to a save, not in a run, an alert or Core's log.
- A run keeps a before-and-after of every save. Values the check finds are taken out of both sides (they show as `«secret»`), so making one a secret does not leave it behind in the app's history of changes.
- The **text you saved** still holds the value until you replace it, and anyone with View on the app can read it there.
- An app's **Runs** tab keeps the environment of each earlier deploy under **Deploys you can go back to**, so that you can roll back to it. An entry made before you replaced the value still holds it.
- The value was real before Vigil sealed it. If the text was ever shared, renew the credential.

## When an app deploys from a repo

When an app's files come from a git repo, each deploy scans the clone for secrets, right after the clone and before anything starts. The run gets a stage **Secrets in the repository**:

```
1 secret is written out in the repository. Whoever can read it can read it: renew it, take it out and reference a secret instead. The deploy goes on.
config/app.env:2  GitHub Personal Access Token (github-pat, critical)
```

It lists the file, the line and the kind, never the value or the line's text. A finding also opens a **Secret in the repo** alert (a warning, `SecretInRepository` in the API) on the app. It stays open until a later deploy's scan finds nothing, and closes quietly if you turn the scan off.

The scan never fails a deploy. If it cannot run (the scanner image is missing and cannot be pulled, for example), the stage says why and the deploy goes on.

### How the scan runs

The agent runs the same pinned [Trivy](https://trivy.dev) image it uses for [vulnerability scans](/security/scans) (`fs --scanners secret`), in a throwaway container. The container gets a copy of the clone and nothing else: no network, no access to Docker's socket, a read-only root. Your checkout is only read. Secret scanning needs no database, so nothing is downloaded.

### Turning it off

The scan is on for every app that deploys from a repo. Turn it off under the app's **Settings › Scan the repo for secrets** (`scan_repo_for_secrets`):

```yaml
kind: App
name: shop
config:
  repo: acme/shop
  scan_repo_for_secrets: false
```

## Related

- [Vault key and secrets password](/security/secrets): how secrets are sealed, who may see them; [Secrets](/secrets/) for `${{ secrets.NAME }}`.
- [Vulnerability scans](/security/scans): the same scanner, on images.
- [Alerts](/observability/alerts): every alert type.
