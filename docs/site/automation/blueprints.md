---
title: Blueprints
---

# Blueprints

A **blueprint** keeps Vigil's resources, secrets, user groups and roles declared in YAML files: in a git repository, in a folder on Core's host, or written in the app. Vigil reads the files, works out what applying them would change, shows you the plan as diffs, and applies it when you say so. With **managed** on, it also works the other way: changes made in the app are written back into the files that declare them.

This is how you keep your fleet in git: review changes in pull requests, see who changed what, and rebuild a Vigil from its files.

## The files

Each resource is one YAML document: its `kind`, its `name`, and its settings under `config`. Settings you leave out take their defaults; the [resource configuration](/reference/resources) lists them all.

```yaml
kind: App
name: shop
config:
  server: web-1
  repo: acme/shop
```

A document has these keys:

| Key | |
|---|---|
| `kind` | what it declares: `Server`, `Swarm`, `App`, `Build`, `Workflow`, `Blueprint`, `NotificationChannel`, `Sandbox`, or `Secret`, `UserGroup` and `Role` |
| `name` | its name; resources point at each other by it |
| `description` | what it is for, as its page shows it |
| `tags` | its tags, made when they do not exist yet |
| `template` | a [template](/deploying/templates) (`true`), left out of your lists' counts |
| `deploy` | an app only: deploy it when the blueprint makes it, changes its config, or finds it stopped |
| `after` | an app only: the apps it deploys after |
| `config` | its settings, by the names the [resource configuration](/reference/resources) gives |

A file may hold several documents, separated by `---`. Vigil reads `.yaml`, `.yml` and `.json` files. Point a blueprint at a folder and it reads every such file inside, at any depth; another tool's file there is left out: one with no `kind` in it at all (a compose file, a chart's `values.yaml`), a template, a Kubernetes file (`apiVersion`). Files are UTF-8 text.

### A whole fleet

Here is a small fleet, one file a resource, as **Export everything** writes it. Two servers:

`vigil/servers/web-1.yaml`

```yaml
# yaml-language-server: $schema=https://vigil.example.com/schema/vigil.json
kind: Server
name: web-1
tags: [production]
config:
  public_address: web-1.example.com
  disk_warn_at: 80
```

`vigil/servers/web-2.yaml`

```yaml
# yaml-language-server: $schema=https://vigil.example.com/schema/vigil.json
kind: Server
name: web-2
tags: [production]
config:
  address: wss://web-2.example.com:8461
  public_address: web-2.example.com
```

An app from git, with its environment, a secret, and deploys on pushes to `main` and on version tags. It deploys after the API:

`vigil/apps/shop.yaml`

```yaml
# yaml-language-server: $schema=https://vigil.example.com/schema/vigil.json
kind: App
name: shop
description: The shop's web front and its workers
tags: [production]
deploy: true
after: [api]
config:
  server: web-1
  repo: acme/shop
  branch: main
  files: [compose.yaml]
  deploy_on:
    push: [main]
    tags: ["v*"]
  environment: |
    DOMAIN=shop.example.com
    DATABASE_URL=${{ secrets.SHOP_DATABASE_URL }}
    LOG_LEVEL=${{ secrets.LOG_LEVEL }}
```

An [image app](/deploying/apps#one-image) your CI hands new images to, with a [signed request](/deploying/webhooks#from-ci):

`vigil/apps/api.yaml`

```yaml
# yaml-language-server: $schema=https://vigil.example.com/schema/vigil.json
kind: App
name: api
tags: [production]
deploy: true
config:
  server: web-2
  image: ghcr.io/acme/api:1.4.2   # an app written as its image alone runs that one image
  environment:
    DATABASE_URL: "${{ secrets.API_DATABASE_URL }}"
    LOG_LEVEL: info
  deploy_on: { ci: true }
  webhook_secret: "********"   # set on the app's page; ******** keeps what Vigil holds
```

Write ports, volumes and the rest under `service` (`service: { image: …, ports: "127.0.0.1:8080:8080" }`) when the app needs more than its image.

When CI deploys a new image, the app keeps it as its own image, so the file's `1.4.2` is now older than what runs: the blueprint's **Overview** shows it as a change, and **Commit** on a [managed](#managed-blueprints) blueprint writes the new image into `api.yaml`.

A workflow of two steps: the API first, then the shop:

`vigil/workflows/release.yaml`

```yaml
# yaml-language-server: $schema=https://vigil.example.com/schema/vigil.json
kind: Workflow
name: release
config:
  steps:
    - { name: API, call: DeployApp, params: { app: api } }
    - name: Shop and its checks
      steps:
        - { call: DeployApp, params: { app: shop, only_if_changed: true } }
        - { call: RunCheck, params: { app: shop } }
```

A notification channel that sends warnings and critical alerts to Slack, its address kept in a secret:

`vigil/settings/notifications/ops-slack.yaml`

```yaml
# yaml-language-server: $schema=https://vigil.example.com/schema/vigil.json
kind: NotificationChannel
name: ops-slack
config:
  endpoint:
    type: Slack
    params:
      url: "${{ secrets.SLACK_HOOK }}"
  alert_levels: [Critical, Warning]
```

The secrets, all in one file, a document per value. `LOG_LEVEL` is a plain value, `info` everywhere and `debug` on `web-2`; the secrets have no value in the file:

`vigil/secrets.yaml`

```yaml
# yaml-language-server: $schema=https://vigil.example.com/schema/vigil.json
kind: Secret
name: LOG_LEVEL
is_secret: false
value: info
---
kind: Secret
name: LOG_LEVEL
target: server:web-2
is_secret: false
value: debug
---
kind: Secret
name: SHOP_DATABASE_URL
description: The shop's Postgres address, password included
---
kind: Secret
name: API_DATABASE_URL
---
kind: Secret
name: SLACK_HOOK
```

A user group: View on every server, Operate and logs on every app, and Manage on the shop:

`vigil/groups/developers.yaml`

```yaml
# yaml-language-server: $schema=https://vigil.example.com/schema/vigil.json
kind: UserGroup
name: developers
users: [ada, grace]
all:
  Server: View
  App: { level: Operate, specific: [Logs] }
permissions:
  - target: { type: App, id: shop }
    level: Manage
```

### Where files go

Export with one file a resource and **Commit** on a managed blueprint put each kind in a folder of its own:

| File | Holds |
|---|---|
| `vigil/servers/web-1.yaml` | the server `web-1` (and `swarms/`, `builds/`, `sandboxes/` likewise) |
| `vigil/apps/shop.yaml` | the app `shop` |
| `vigil/workflows/release.yaml` | the workflow `release` |
| `vigil/settings/notifications/ops-slack.yaml` | the notification channel `ops-slack` |
| `vigil/blueprints/fleet.yaml` | the blueprint `fleet` |
| `vigil/secrets.yaml` | every secret's values, a document each |
| `vigil/groups/developers.yaml` | the user group `developers` |
| `vigil/roles/deployers.yaml` | the role `deployers` |

This is a habit, not a rule: the folder never decides what a document is, its `kind` does. Put the whole fleet in one `vigil.yaml`, or group an app with the servers it runs on, and the blueprint reads it the same. A resource declared twice, in one file or two, is an error that names both places.

### Names, not ids

Resources point at each other by name, with these words:

| Write | For |
|---|---|
| `server: web-1` | the server an app, a build or a sandbox runs on |
| `swarm: prod` | the swarm an app runs on |
| `build_machine: aws-large` | the [build machine](/deploying/builds#build-machines) a build runs on (Settings › Build machines; files do not declare build machines) |
| `servers: [manager-1, manager-2]` | a swarm's managers |

The API's own names (`server_id`, `swarm_id`, `server_ids`) are not used in files: write `server_id` and Vigil says "server_id: no such app setting. Did you mean server?". A workflow's calls name their target by name too: `{ call: DeployApp, params: { app: shop } }`.

A workflow's step may leave the name to its run: `{ app: "${{ inputs.app }}" }` passes, and the plan says it is decided when the workflow runs. What any other setting names must exist.

A name that does not exist in the files or in Vigil stops the plan: "There is no server named web-3. Servers: web-1, web-2".

### Where an app comes from

An app's `source` is `git`, `image`, `host` or `vigil` (a compose file written in Vigil). Leave it out and Vigil reads it off what you declare: `repo` makes it `git`, `image` or `service` an image app, `directory` alone files on its server, `compose` one written in Vigil.

An app Vigil has already keeps the source it was saved with. If its file leaves `source` out and gives nothing for the saved one to deploy, the plan says so and names the line to add, for example `source: git`.

### Shorthands

**An image as its reference.** An app that runs one image from a registry may be written as that image alone; one of your builds is written in its service with its name and version:

```yaml
image: ghcr.io/acme/api:1.4.2
```

```yaml
service: { name: api, build: api-image, build_version: "1.4.0" }
```

A build's own `version` is written the same way: `version: "1.4.0"`. Version `0.0.0` means the build's latest.

**The environment as lines or as a map.** `environment` is `KEY=value` lines, written as a block:

```yaml
environment: |
  DOMAIN=shop.example.com
  DATABASE_URL=${{ secrets.SHOP_DATABASE_URL }}
```

or as a map, which Vigil turns into the same lines. In a map the value is what counts: one with ` #`, quotes, spaces at its ends or a line break reaches the container whole, as Vigil quotes its line. `$NAME` in it is still filled in by compose:

```yaml
environment:
  DOMAIN: shop.example.com
  DATABASE_URL: "${{ secrets.SHOP_DATABASE_URL }}"
```

### Anchors and shared parts

Anchors (`&name`), aliases (`*name`) and merge keys (`<<: *name`) work inside one document, as in compose files. Keys at the top of a document that start with `x-` are ignored, so they can hold the parts you reuse:

```yaml
kind: App
name: shop
x-check: &check
  kind: http
  interval_s: 30
  retries: 2
config:
  server: web-1
  checks:
    - <<: *check
      name: home
      url: https://shop.example.com/
    - <<: *check
      name: admin
      url: https://shop.example.com/admin
```

### What YAML would read otherwise

Vigil reads every value against the setting it is for, so YAML's surprises do not reach your fleet:

- **Text stays text.** Where a setting is text, a value is kept as you wrote it: `commit: 5e12345` is the commit `5e12345`, and `follow_tag: 1.10` is `1.10`, not the number 1.1.
- **True or false only.** `pull: yes` is a problem ("pull must be true or false, not yes"), not a silent `true`.
- **Quote a value that is all `${{ secrets.NAME }}`.** To YAML, `url: ${{ secrets.SLACK_HOOK }}` is a list in a list. Write `url: "${{ secrets.SLACK_HOOK }}"`. Inside a block (`environment: |`) or after other text (`DATABASE_URL=${{ secrets.SHOP_DATABASE_URL }}`) it needs nothing.
- **Quote a value that starts with `*`.** To YAML, `*` starts an alias: write `pattern: "*"` and `allow: ["*.pythonhosted.org"]`.
- **YAML 1.2 only.** A `%YAML 1.1` line is ignored.

## Secrets {#secrets}

A `Secret` document is one value of a [secret](/secrets/) (or of a plain value): its `name`, its folder (`path`, `/` unless you say), and where the value applies: the base environment, one environment (`env`), or one server or swarm (`target`). A secret is one unless the document says `is_secret: false`.

| Key | |
|---|---|
| `name` | its name, as `${{ secrets.NAME }}` uses it |
| `path` | its folder: `/shop/payments` (an app in that folder finds it as `${{ secrets.STRIPE_KEY }}`) |
| `env` | an environment's slug: its value there; left out, the base value |
| `target` | `server:<name>` or `swarm:<name>`: its value on that server or swarm only (a base value; never with `env`) |
| `value` | the value. **Left out, Vigil keeps the one it holds** |
| `is_secret` | `false` for a plain value; a secret otherwise |
| `description` | what it is for (on the base value) |

```yaml
kind: Secret
name: LOG_LEVEL
is_secret: false
value: info
---
kind: Secret
name: LOG_LEVEL
env: staging
is_secret: false
value: debug
---
kind: Secret
name: STRIPE_KEY
path: /shop/payments
env: production
```

**A secret's value never goes into a file.** Declare it with no `value` and set the value in **Secrets** (or with `vigil secrets set`). A secret that has no value in Vigil yet shows on its **Overview** as "STRIPE_KEY in production has no value yet: set it in Secrets". Export and **Commit** write plain values and leave every secret's value out.

Settings that are secrets in themselves, a webhook secret or a notification channel's address and tokens, are written as `********` by export and **Commit**. Applied, `********` keeps the value Vigil holds, so a file never needs the real one.

A blueprint applies secrets only with **Secrets** on, and user groups and roles only with **User groups and roles** on; see [Creating a blueprint](#creating-a-blueprint). A value for a protected environment waits for approval, as any change there does.

## User groups

A `UserGroup` document says who is in the group and what it may do:

| Key | |
|---|---|
| `users` | usernames: `[ada, grace]` |
| `everyone` | `true`: everyone signed in is in it |
| `all` | a level on every resource of a kind: `Server: View`, or with specific permissions `App: { level: Operate, specific: [Logs] }` |
| `permissions` | a level on one resource: `{ target: { type: App, id: shop }, level: Manage }`. An `id` between backslashes is a pattern: `id: '\^staging-\'` |

See [Permissions](/security/permissions) for what each level allows.

A username the files name that no account has is left out: the plan warns of it at its line, the run says so (`no such users: ada`), and the rest of the group applies. The name is reserved from then on, in a group's `users` and in a role's `bindings.users` alike: nobody can rename their account to `ada`, sign up as `ada`, or get `ada` from a first sign-in through a provider, because the next apply would put them in the group. Only an admin gives a reserved name to an account, by creating or inviting it (a SCIM connection and directory sign-in count too). That holds for a person who left as well: delete Ada's account and `ada` stays hers in the files until you take the line out. A name is free again once no blueprint's files name it.

Vigil learns the names when it reads the files. Name people who have an account already, and take a name out of the files when its person leaves.

## Roles

A `Role` document is a [role](/security/users#roles): grants on every resource of a kind and on single resources by name, capabilities, and who holds it (people and groups):

```yaml
kind: Role
name: deployers
config:
  description: Deploys the shop
  all: { App: { level: Operate, specific: [Logs] } }
  targets:
    - { type: Server, name: prod-1, level: View, specific: [Terminal] }
  capabilities: [audit.read]
  bindings: { users: [ada], groups: [platform] }
```

A person, group or resource a role names that is not there is said on the blueprint's **Overview** and left out; the rest of the role still applies. With delete on, roles the files do not declare are deleted.

## In your editor

Core serves the JSON Schema of these files at `/schema/vigil.json`, open to anyone (it describes the shape of the files, nothing of yours). The first line of every file Vigil writes points at it:

```yaml
# yaml-language-server: $schema=https://vigil.example.com/schema/vigil.json
```

An editor that reads this line completes kinds and setting names as you type, shows each setting's help when you point at it, and marks a misspelt key or a wrong value before you commit. Without Core at hand, `vigil schema` prints the same schema from the CLI:

```sh
vigil schema > vigil.schema.json
```

## Problems

When Vigil reads the files, each problem names its file, line and column, in words:

```txt
vigil/apps/shop.yaml:4:3  servr: no such app setting. Did you mean server?
vigil/apps/shop.yaml:6:13  verify_s must be at most 900, not 9000
vigil/apps/api.yaml:4:11  There is no server named web-3. Servers: web-1, web-2
vigil/secrets.yaml:9:1  Secret LOG_LEVEL (staging) is declared twice, the other is at vigil/secrets.yaml:1
```

**Errors stop the whole plan.** While any is left, nothing is applied, not even the files without one: its **Overview** lists them under "The files have errors: nothing is applied until they are fixed". A YAML mistake, a value a setting does not take, a name that does not exist and a resource declared twice are errors. One thing is no error there: a file found in a folder that declares nothing else and has a YAML mistake. It is a warning at its line, and the other files apply; `vigil validate` fails on it.

**An unknown key is a warning in the app.** The plan goes ahead without it, so a file written for a newer Vigil does not stop an older one. `vigil validate` treats it as an error, so CI catches the typo.

## Creating a blueprint

**Blueprints → New blueprint** asks for the source and what it manages, and shows what the files declare before it is made. From a repository, it lists the repository's YAML files that declare something, for you to choose from.

```yaml
kind: Blueprint
name: fleet
config:
  repo: acme/infra
  branch: main
  paths: [vigil/]
  include_secrets: true
  manage_user_groups: true
  managed: true
```

| Setting | YAML | |
|---|---|---|
| Source | `repo`, `files_on_host`, `file_contents` | a repository, a folder on Core's host, or YAML written in the app |
| Resource paths | `paths` | files or folders, relative to the repository (empty: all of it), or on Core's host (relative paths are under the blueprint's folder in Core's data folder, `blueprints/<its name>`, which moves with it when you rename the blueprint) |
| Resources | `manage_resources` | apply the resources (on by default) |
| Secrets | `include_secrets` | apply the secrets' values too |
| User groups and roles | `manage_user_groups` | apply the user groups and roles too |
| Script steps, Vigil's own host and roles | `script_steps` | let the files declare workflows with script steps, anything on Vigil's own server, and roles (off by default; see [Script steps, Vigil's own host and roles](#script-steps)) |
| Only with tags | `only_tags` | only resources with these tags |
| Delete what the files leave out | `delete` | delete resources of the kinds it manages that the files no longer declare |
| Managed | `managed` | write changes made in the app back into the files |
| Alert while changes are pending | `alert_while_pending` | keep a **BlueprintChangesPending** alert open while changes wait (on by default). A blueprint whose files have errors or cannot be read is **Failed** instead, with no such alert |
| When to deploy | `deploy_on` | which pushes refresh or run it; see [Webhooks](/deploying/webhooks#when-to-deploy) |

A blueprint's files may declare kinds it does not manage (secrets, say, with secrets off); its page says so, with a way to turn the kind on.

### Script steps, Vigil's own host and roles {#script-steps}

A [workflow's script step](./workflows#scripts) runs on Vigil's own host, with Vigil's own rights. A blueprint applies what its files say as an admin would, so whoever can change the files (push to the repository, write the folder) could run code on that host by declaring a workflow with a script step.

That is why **Script steps, Vigil's own host and roles** is off for every new blueprint. While it is off, files that would make or change a workflow with a script step are refused, the step alone or inside a group of steps (a workflow you made in Vigil and **Commit** wrote into the files is what Vigil already holds, and is left alone): the blueprint's page shows the reason at the file and line, and nothing of the files is applied until the step leaves the file or the switch is on.

```
vigil/release.yaml:1:1  The workflow nightly-report has a script step, and script steps are off for the blueprint
fleet: a script runs on Vigil's own host. An admin can turn them on in the blueprint's settings (Script steps), or
take the step out of the file
```

The same switch holds the other ways files reach Vigil's own host or hand out rights. While it is off, files are refused that would make or change:

- **anything on Vigil's own server** (the server named `local`, the one Vigil's own agent is): an app or a build that runs there, or on a swarm that server is part of. An app there can mount Vigil's data folder.
- **a workflow with a checkout step on that server**, whose commands run there as Vigil's user, or with a **call step on that server** (by name, or by a pattern that matches it);
- **a role** (with **User groups and roles** on): a role gives people whatever it names.

```
vigil/apps/tools.yaml:1:1  The App tools runs on Vigil's own server, and that is off for the blueprint fleet: what
runs there runs on Vigil's own host. An admin can turn it on in the blueprint's settings (Script steps, Vigil's own
host and roles), or take it out of the file
```

As with script steps, what Vigil already holds is left alone: an app you made on Vigil's own server and **Commit** wrote into the files changes nothing, and is not refused. A file that would change it is.

Turn it on under the blueprint's **Settings › What it manages › Script steps, Vigil's own host and roles** only when you trust everyone who can change the files as you trust an admin of Vigil. The switch is set in Vigil and nowhere else: a file cannot turn it on (a blueprint declared with `script_steps: true` is refused), it is not written into the files by **Commit**, and it is left out of an export.

With the switch off, the files are still an admin of everything else the blueprint manages: an app on any other server, a checkout step with commands there, user groups and their permissions. Give write access to its files accordingly.

## Reviewing and applying

A blueprint's page has **Overview** (with the number of changes waiting on its tab), **Files**, **Runs** and **Settings**; **Export everything** is under **More**. The header says **Its files have errors** when the files were read and something in them is refused, and **Its files cannot be read** when they could not be read at all.

- **A path that cannot be read deletes nothing**: with **Delete what the files leave out** on, a path that is not there, or folders that hold no blueprint file (an unmounted disk, say), stop every delete. Applying still creates and updates what the other paths declare, and the run ends as failed, naming the path.
- **A file that cannot be read deletes nothing it may declare**: with **Delete what the files leave out** on, a delete is held when a file Vigil could not read may declare that very thing, and only that delete. That is so when the name stands in a file with a YAML mistake, and when the file that declared it is still there and declares nothing any more: it is empty, a Git LFS pointer, not UTF-8 text, or its `kind` is gone. The plan and the run name the file, the line and what was not deleted, and everything else applies:

  ```text
  warning: vigil/apps/db.yaml:4:1  This is not valid YAML: …
  warning: vigil/apps/db.yaml:4:1  Not deleted, though the files as read leave it out: db. It may be declared here
  ```

  The same holds when the file now has a name Vigil does not read, beside where it was (`db.yaml.bak`, `db.txt`), or lies behind a link to a folder in a repository. Mend the file, or take it away if the delete is what you want. A file whose document you commented out holds nothing.
- **A secret's value that is skipped keeps the stored one**: when its `env` or `target` isn't there, the stored values of that name for one environment, server or swarm are kept, and the plan says so. A mistyped `env` keeps the base value too, unless the files declare it elsewhere.
- **Overview** shows what applying the files would change: each resource, secret, group and role to create, update or delete, as a diff, the deploys it would run, and the problems, each at its `file:line:col`. It is worked out again when the repository changes, on **Refresh** (`RefreshBlueprintPlan`), and on a push to its webhook (`/listener/github/blueprint/<name>/refresh`). Beside it: **How it works** (where its files are, what it manages, what happens to resources the files leave out, how it runs), its webhooks and its last runs.
- **Files** shows the YAML the blueprint reads. A blueprint written in the app has one editor, named `vigil.yaml`; one from git or Core's host shows each of its files.
- **Export everything**, under **More**, opens everything you can read as YAML in a panel, with **Copy** and **Download** (`vigil.yaml`).

**Apply blueprint** (`ApplyBlueprint`) applies it: what others point at first (servers before the apps on them), then the deploys, in the order `after` gives. To apply only some resources, name them (`resources`) or their type (`resource_type`): nothing else is applied, no secret, group or role either, and the run says what it left out. Cancelling the run stops it before its next change, deletes included, and ends the deploys it started. Every change is recorded in Activity that keeps the YAML before and after (the [Activity](/observability/activity) page shows it as a diff). While changes wait, a **BlueprintChangesPending** alert stays open (**Alert while changes are pending**, `alert_while_pending`, on by default).

A push can also apply it directly (`/listener/github/blueprint/<name>/apply`). A push from the GitHub App only ever refreshes the plan for review: a person applies it.

### At a commit {#at-a-commit}

For a blueprint from git, `ApplyBlueprint` reads the files at the head of its branch, or at a tag or a commit you name. Running a blueprint at the commit your CI just tested applies exactly what was reviewed, even when the branch has moved on since:

::: code-group

```sh [CLI]
vigil apply --blueprint fleet --ref 3f9c2e1a
```

```sh [API]
curl -X POST https://vigil.example.com/api/v1/ApplyBlueprint \
  -H "X-Api-Key: $VIGIL_API_KEY" -H "X-Api-Secret: $VIGIL_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"blueprint": "fleet", "ref": {"kind": "commit", "name": "3f9c2e1a"}}'
```

:::

A run at a tag or a commit leaves the blueprint's **Overview** as the branch's head says it.

## Protected apps

A blueprint cannot carry an app past its [approval policy](/security/approvals). A deploy of a protected app that Apply would start becomes an approval request. Where the policy covers config changes, the blueprint's change to that app is not made either: it waits as a request, and the run's log says "waits for approval". Everything else in the blueprint is applied.

A policy is not part of a blueprint file. Who approves is set in Vigil by an admin.

## Managed blueprints {#managed-blueprints}

With **managed** on, **Commit** (`SaveToBlueprint`, admins) writes what Vigil holds now into the blueprint's files: a commit pushed to the repository, files written in the folder on Core's host, or the blueprint's own YAML in the app. Your git history then holds every change, wherever it was made. A managed blueprint may span as many files as you like.

Commit edits your files the way you would:

- **Each resource is changed in the file that declares it**, and nothing else there moves: comments, the order of keys, blank lines and anchors stay. A changed value is replaced where it is.
- **A value that comes from an anchor is left alone.** The document that uses it gets a key of its own with the new value, so the other documents sharing the anchor do not change.
- **A new resource gets a file of its own**, `<kind's folder>/<name>.yaml` under the blueprint's first path (`vigil/apps/cache.yaml`), or goes at the end of the blueprint's file when its path is a single YAML file.
- **A resource deleted in Vigil leaves its file**: its document is taken out, and a file left with nothing in it is removed. What the files declare and Vigil never had, such as a file a colleague pushed since the last apply, stays, and the run names it.
- **What a colleague changed in the files and nobody applied is left alone**: Vigil's version of that resource is not written over it, and the run names it under **Changed in the files**. Apply the blueprint to take the files' version, or change the file to say what you want to keep. With **Delete what the files leave out** on, a document taken out of the files is left out the same way.
- **What is written reads back the same.** Vigil reads the edited file before it writes it. When an edit in place would not say what Vigil holds, that one document is written whole (its comments go). A resource that a file with a mistake in it may declare is not written a second time somewhere else: the run names it and the file, and writes the rest.
- **What only the files say stays**: an app's `deploy` and `after`, and keys that start with `x-`.
- **A `.json` file stays JSON.** A file in which nothing changed is not written. It holds one document, so a new resource goes to the first resource path that is a folder or a YAML file; with none, the run says it was not written.
- **Secrets never go into the files.** Secret settings are written as `********` and a secret's value is left out; both keep what Vigil holds when the files are applied again.

## Checking files before they land {#ci}

The `vigil` CLI checks a blueprint's files on your machine and in CI:

| Command | |
|---|---|
| `vigil validate [paths…]` | reads the files on their own, without Core: YAML, every setting against the schema, and the names the files point at among themselves. Exits 1 on any problem |
| `vigil plan [paths…] --blueprint <name>` | sends the files to Core and prints what applying them to that blueprint would change, with its settings, against Vigil as it is now. Applies nothing. Exits 0 when nothing would change, 2 when something would, 1 on problems |
| `vigil apply --blueprint <name>` | runs the blueprint and follows its log; `--ref <commit>` runs it [at a commit](#at-a-commit), `--no-wait` starts it and returns |
| `vigil export` | everything you can read as YAML; `--split vigil/` writes a file a resource, laid out as [above](#where-files-go) |
| `vigil schema` | the JSON Schema of the files |

```sh
vigil validate vigil/
vigil plan vigil/ --blueprint fleet
```

Send `vigil plan` the files the blueprint reads (the folder of its **Resource paths**): with **Delete what the files leave out** on, what the files leave out is planned as deleted. A plan takes up to 500 files, 4 MB in all.

`--output github` prints each problem as an annotation GitHub Actions puts on the line it is about (`::error file=vigil/apps/shop.yaml,line=6,col=13::verify_s must be at most 900, not 9000`); `--json` prints it all for a script.

`vigil plan` needs View on the blueprint, so a **View only** [API key](/security/api-keys) will do. `vigil apply` needs Operate on the blueprint and a **Manage** key on all resources: a **View and operate** key, or one limited to some resources, runs no blueprint.

### A plan on every pull request

The repository has a GitHub Action at `actions/blueprint-plan` that runs `vigil plan` on a pull request, puts each problem on its line, and keeps one comment on the pull request up to date with the plan:

```yaml
# .github/workflows/vigil-plan.yml
name: Vigil plan
on:
  pull_request:
    paths: ["vigil/**"]

permissions:
  contents: read
  pull-requests: write

jobs:
  plan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: mako-code/vigil/actions/blueprint-plan@v1.1.4
        with:
          url: https://vigil.example.com
          blueprint: fleet
          paths: vigil
          api-key: ${{ secrets.VIGIL_API_KEY }}
          api-secret: ${{ secrets.VIGIL_API_SECRET }}
          github-token: ${{ github.token }}
```

| Input | |
|---|---|
| `url` | your Vigil's address |
| `blueprint` | the blueprint to plan against |
| `paths` | the files or folders to send (`vigil` by default) |
| `api-key`, `api-secret` | a View only API key, kept in the repository's secrets |
| `github-token` | to write the comment (the job's own token by default) |
| `comment` | `true` (the default): keep the plan as one comment on the pull request |
| `fail-on-changes` | `true`: fail the job when the plan has changes; by default only problems fail it |

Its outputs are `status` (`errors`, `changes` or `clean`) and `changes` (`true` or `false`). A pull request from a fork gets no secrets, so with no key the Action checks the files offline with `vigil validate` instead of planning them.

## Exporting

**Export everything** under **More** on a blueprint's page (or `vigil export`, `ExportAllResources`) writes every resource you can read as YAML, ready to commit and point a blueprint at. With `layout: files` (`vigil export --split vigil/`) it writes a file a resource; secrets, user groups and roles come along when you ask for them. `ExportResources` exports the resources you name, with the secrets they use.

```sh
vigil export > vigil.yaml
vigil export --split vigil/
```

The files `--split` writes are readable by you alone (mode 600): an export holds every plain value and every config you may read.

Secret settings are written as `********` unless you may see them (an admin who has unlocked the [secrets password](/security/secrets#the-secrets-password)); a secret's value is never written. Applied back, `********` and a missing value both keep what Vigil holds, so an export loses nothing. Every export is recorded in the [audit log](/security/audit-log).

## Related

- [Resource configuration](/reference/resources)
- [Blueprint configuration](/reference/resources#blueprint)
- [Secrets](/secrets/)
- [API keys](/security/api-keys)
- [The CLI](/reference/cli)
- [API: ApplyBlueprint](/reference/api/automation#ApplyBlueprint)
