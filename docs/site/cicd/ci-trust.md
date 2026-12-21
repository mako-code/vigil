---
title: CI trust
---

# CI trust

With CI trust, a CI job signs in to Vigil with **its own identity**. You store no Vigil key in GitHub or GitLab.

GitHub Actions and GitLab CI give every job a signed token that says which repository, branch, environment and workflow the job runs for. A **CI trust rule** in Vigil says which of those jobs you believe, and what such a job gets:

- a **credential that lasts 15 minutes** and reaches only the apps the rule names, to view them or to deploy them;
- optionally, **values** the job may hand a deploy, such as a migration token.

Only admins make rules: **Settings › CI trust**, under **Sign-in and security** in Settings' navigation. A rule has no page of its own: press it to open it under its row, with **Change** and **Remove** (which asks first).

::: warning Set Vigil's public URL first
A job's token is made for one audience, and Vigil takes only tokens made for **its own public URL**. Set `VIGIL_PUBLIC_URL` to the address your jobs reach Vigil at (for example `https://vigil.example.com`) and start Vigil again. Until you do, no rule can be saved and no token is taken: "This Vigil was not told its public URL". **Settings › CI trust** says so above **What a workflow needs**, with what to set, and **New rule** waits until then. The address Vigil falls back to, `http://localhost:8460`, is the same on every install, so a token made for it would be good for all of them.

To use another audience than the public URL, set `VIGIL_CI_AUDIENCE`.
:::

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/ci-trust-dark.jpg">
  <img src="../public/shots/ci-trust-light.jpg" alt="Settings › CI trust">
</picture>

## Make a rule

Press **New rule** and fill in who you believe and what they get.

| Field | What it means |
|---|---|
| **CI system** | GitHub Actions or GitLab CI |
| **Repository** | `owner/name`. Vigil keeps the repository's **id** and its **owner's id**, and matches by those, never by the name |
| **Refs** | which refs the job may run on: `refs/heads/main`, `refs/tags/v*`. A name without `refs/` is a branch. Empty: any ref |
| **Only protected branches and tags** | GitLab CI only, on for a new rule. The job is taken only when its branch or tag is protected in the project (`ref_protected` in the rule). See [Protected refs on GitLab](#protected-refs) |
| **Environments** | the job's environment on the CI system, for example `production` |
| **Workflows** | the workflow file and ref, for example `acme/api/.github/workflows/deploy.yml@refs/heads/main` |
| **Events** | empty takes every event except those of a pull request. See [Pull requests](#pull-requests) |
| **Apps** | the apps the credential reaches: names or patterns such as `api-*` |
| **Access** | **View**: read those apps and their runs. **View and operate**: also deploy, roll back, pull, restart, start and stop them |
| **Values** | names the job may hand a deploy. See [Values for one deploy](#values-for-one-deploy) |

A job matches a rule when **every** condition you filled in holds.

### Why ids and not names

A repository's name can change hands. Someone renames `acme/api`, and another account makes a new `acme/api`. A rule matched by name would then believe the stranger.

So Vigil looks up the two ids when you save the rule and matches on them:

- a repository you **rename** keeps its ids, and its rule goes on working;
- a repository **deleted and made again** under the same name has new ids, and matches nothing;
- a **fork** is another repository with its own ids;
- a repository **moved to another owner** no longer matches: the owner's id is part of the rule. Make a new rule for it.

Vigil finds the ids through the [GitHub App](/deploying/github-app) when it covers the repository, or from the host's public API for a public repository. For a private repository without the app, type the two ids yourself. The [token test](#test-a-token) shows them.

### Pull requests

A pull request's job runs code someone proposed, not code you merged. A rule with no **Events** refuses every such job:

- GitHub's `pull_request`, `pull_request_target`, `pull_request_review`, `pull_request_review_comment` and `merge_group` (a merge queue's trial merge);
- GitLab's `merge_request_event` and `external_pull_request_event`;
- any job whose ref is a pull or merge request's (`refs/pull/7/merge`, `refs/merge-requests/7/head`), whatever its event is called.

List one of these events only when proposed code may really deploy, and then name the refs and apps tightly.

Two events are **not** refused, because their workflow file comes from your default branch: `workflow_run` and `issue_comment`. A workflow for them that checks out a pull request's code runs that code with the job's identity. Keep such workflows away from a rule, with **Workflows** or **Environments**.

### Protected refs on GitLab {#protected-refs}

GitLab says in every job's token whether the job's branch or tag is **protected** in the project. A new GitLab rule takes only such jobs: who may push to a protected branch is decided in GitLab, so a rule with **Refs** `refs/heads/*` does not take a job on a branch any developer can make.

For example, a rule for `acme/shop` with **Refs** `refs/heads/release-*`: a job on the protected `release-1.4` gets a credential. A job on `release-test`, which someone pushed and nobody protected, is refused, and the token test says "The job's ref is not a protected branch or tag".

Turn the switch off to take any ref the patterns name. A rule that is saved again without saying keeps what it had. GitHub's tokens do not say whether a branch is protected, so a GitHub rule cannot ask for it: name the refs, and use **Environments** or **Workflows**.

### One address, one CI system

A token is read as its CI system writes it. Two rules that name the same issuer address must name the same CI system. Vigil refuses the second one.

### Who a rule belongs to

A rule lets a repository in without a password, so it counts only while **whoever saved it last is an admin**. When that person is removed, turned off or no longer an admin, the rule shows **Stopped**: its jobs get no credential, and credentials made before stop answering. Another admin opens the rule, checks it and saves it. From then on it is theirs.

For example: Pat made `acme-api-production` and leaves the company. The next deploy from `acme/api` is refused. You open the rule, read what it grants, and save it.

## What Vigil checks on a token

A token is taken only when all of this holds:

1. Its issuer is exactly the issuer of a rule that is on.
2. It is signed with one of that issuer's published keys, with RS256 or ES256. Unsigned tokens and tokens signed with a shared secret are refused before any key is read.
3. Its audience is this Vigil's public URL (or `VIGIL_CI_AUDIENCE`) and nothing else. A Vigil that was told neither takes no token.
4. It has not expired, is already valid, and was not issued in the future (one minute of clock difference is allowed).
5. Every condition of a rule matches.
6. It was never used before. A token is taken **once**.

Vigil fetches an issuer's keys only for issuers your rules name, never from an address a token gives. It follows no redirect, reads at most 256 KB, reads the keys again every hour, and asks again for an unknown key at most once a minute. For github.com and gitlab.com only public addresses are contacted.

When the issuer cannot be reached, Vigil goes on with the keys it has for **24 hours** after it last read them. After that it takes no token of that issuer until it can read the keys again, and the job is told why: "Vigil could not read this issuer's signing keys for more than 24 hours". An issuer that is down for an afternoon stops no deploy; a key the issuer retired is not believed for longer than a day by a Vigil that someone keeps from reaching it.

A refused token gets one answer, whatever was wrong with it. An admin sees the reason in the [audit log](/security/audit-log) and with the token test.

After 20 refused tokens from one address, further refused tokens from it are answered `429` for the [security policy](/security/policies)'s lock time: 15 minutes by default, longer each time it happens again. A token that a rule takes is still taken: runners often share an address, and someone else's wrong tokens must not stop your deploy.

## The credential

The credential is the rule's grant and nothing else.

- It lasts **15 minutes**. Using it does not extend it.
- It reaches the **apps the rule names** as they are named when the job asks. An app that later matches a pattern is reached; one renamed out of it is not.
- It makes only a CI job's calls: read those apps, their runs and deploy history, and deploy, roll back, pull, restart, start or stop them. It reads no secret, lists no people, changes no setting and opens no shell.
- It ends at once when its rule is **changed, turned off or removed**, or [stopped](#who-a-rule-belongs-to).
- The CLI refuses to send a job's token to a plain `http://` address other than this machine's. On a network of your own, pass `--insecure` or set `VIGIL_INSECURE=1`.

It acts as the service user **CI**, which Vigil makes for this. That user has no permission of its own, and giving it one changes nothing a credential reaches.

Every credential is listed with the CI user's sessions (**Settings › Users › CI**), where an admin can end it.

## Sign in from a workflow

The [deploy Action](./github-actions#sign-in-with-the-job-s-identity) does it for you with `auth: oidc`. With the CLI:

```yaml
# .github/workflows/deploy.yml
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: production
    permissions:
      id-token: write        # lets the job ask GitHub for its token
      contents: read
    steps:
      - run: vigil app deploy api --oidc --url https://vigil.example.com --image "ghcr.io/acme/api@$DIGEST"
```

`--oidc` (or `VIGIL_OIDC=1`) makes any command ask the CI system for the job's token, trade it for the credential and use it. Neither is printed, passed as an argument or written to the job summary.

When several commands follow each other, sign in once:

```sh
vigil login --oidc https://vigil.example.com
vigil app deploy api --image "ghcr.io/acme/api@$DIGEST"
```

`vigil login --oidc` keeps the credential in the profile file, which only your user can read, for its 15 minutes.

When more than one rule matches the job, name the one to use: `--rule acme-api-production` (or `VIGIL_OIDC_RULE`).

On GitLab, declare the token in the job. See [GitLab CI](./gitlab-ci#sign-in-with-the-job-s-identity).

## Values for one deploy

A job can hand a deploy values it holds, for example a token only the pipeline knows.

1. In the rule, list the names under **Values**: `MIGRATION_TOKEN`.
2. In the app, use the name like any secret: `${{ secrets.MIGRATION_TOKEN }}`.
3. In the job, pass the name. The value is read from the job's environment:

```sh
MIGRATION_TOKEN=… vigil app deploy api --oidc --url https://vigil.example.com --values MIGRATION_TOKEN
```

Use `--values DB_URL=env:PROD_DB_URL` when the variable has another name. A value is never taken from the command line.

What happens to a value:

- The CLI **seals** it to Vigil's receive key before it leaves the runner. Only Vigil can open it.
- The sealed box names the run and this Vigil. A box copied from one run does not open in another.
- It is used for **that deploy only**. It is not stored, and it is not in Activity, the logs or the audit log: those name it and never show it. In a run's output it is masked like any secret.

To **keep** the values instead, give the rule an environment and folder under **Keep them in environment**. They then become a change in the [secret manager](/secrets/). In a [protected environment](/secrets/approvals) that change waits for approval, and nothing is deployed until it is decided.

Make a new receive key any time with **Create a new key**. Jobs read the key on every run, so no workflow changes.

## Protected apps

A [protected app](/security/approvals) deployed from CI is **not** deployed. The deploy makes an approval request, like any other unattended deploy, and the job is told so.

- Without `--wait-approval`, the job ends with exit status 2 and prints the request's link.
- With `--wait-approval 30m`, the job waits that long. Once someone approves, it follows the run to its end. If the request is rejected, withdrawn or expires, the job fails and says which. If nobody decides in time, the job ends with status 2 and the request stays: whoever approves it later starts the deploy.

```sh
vigil app deploy api --oidc --url https://vigil.example.com --wait-approval 30m
```

Four things to know:

- **A GitHub Environment's reviewers do not replace Vigil's approval.** A job that waited for reviewers in GitHub still asks in Vigil. Use GitHub's gate for who may run the job, and Vigil's for who may change what runs.
- **Whoever made or last changed the rule cannot approve** what its jobs ask for, and neither can whoever last saved the app. The request is traced to them. This holds for a deploy, for values the job asks to keep in a protected environment, and for images the deploy writes into the app.
- **An approved request is carried out as the job**, also after its 15 minutes are over. If the rule changed since the job asked, nothing is carried out and the job asks again.
- **A job that asks again finds its request.** A retried job, or the same run deploying the same app again, gets the request that already waits, also when it hands over [values](#values-for-one-deploy): the values the request was made with are the ones its run gets. Another run, or the same run asking for something else, makes a request of its own.

## Test a token

Under **Test a token**, paste a job's ID token. Vigil says whether it holds, shows what it carries (the repository's id and its owner's id among it), and for each rule whether it matches or which condition stops it.

To get a token to paste, print it once in a throwaway job:

```yaml
      - run: |
          curl -sS -H "Authorization: Bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
            "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=https://vigil.example.com" | jq -r .value | base64
```

The test **uses the token up**, so nobody who saw it can sign in with it, and Vigil never stores it.

## An app's CI facts

An app's **Overview** shows **Deploys from CI** when a rule names it: which repository's jobs reach it, from which refs or environment, and when one last did.

## In the audit log

| Action | When |
|---|---|
| `oidc_trust.exchange.succeeded` | a job got a credential: the repository, ref, workflow, run, environment and rule |
| `oidc_trust.exchange.denied` | a correctly signed token was refused, with the reason (at most once a minute for each repository and reason) |
| `oidc_trust.used` | a credential started a run, or stored values: the app, the run and the values' names |
| `policy.changed` | a rule was made, changed or removed, or a new receive key was made |

## Related

- [GitHub Actions](./github-actions)
- [GitLab CI](./gitlab-ci)
- [Approvals and break-glass](/security/approvals)
- [Pushing secrets to GitHub](/secrets/github-sync)
