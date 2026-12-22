---
title: Import from another tool
---

# Import from another tool

**Settings › Import** (also offered as **Import from another tool** under **Optional setup** on the Dashboard until your first app exists, and as a choice on **Deploy an app**'s first step) brings a setup over from the tool you use now: what it runs, its secrets, its git and registry accounts, its automations and its servers. You see everything it found, and what each thing becomes in Vigil, before anything is written. Nothing is deployed during an import and no running container is touched: each app takes over its containers at its first deploy in Vigil.

| Tool | In this version |
|---|---|
| Komodo (1.19 and 2.x) | yes, through its API: [Importing from Komodo](#importing-from-komodo) |
| Compose folders on a server (Dockge's `/opt/stacks`, any tool's) | yes, read by Vigil's agent on the server: [Importing compose folders](#importing-compose-folders-dockge) |
| Portainer (2.39 and 2.45 LTS) | yes, through its API: [Importing from Portainer](#importing-from-portainer) |
| Arcane (2.17 and 3.x) | yes, through its API: [Importing from Arcane](#importing-from-arcane) |

The steps are the same for every tool (where from, connect, the preview, then what was imported and the hand-over); the sections below say what differs. What the preview refuses, how the import runs and what the last step holds are written once, under Komodo, and hold for every tool.

The four steps are on one page. Each step you finish folds into one line that says what it settled, for example *Connect to Komodo `https://komodo.example.net`*, and the next opens under it. **Change** on a folded line opens that step again; once Vigil has read the tool, changing an earlier step ends that import first, so you connect again. **Start over** (**Finish** on the last step) ends the import and brings you back to the first step.

Only admins import, because an import makes every kind of thing, accounts and secrets. With the CLI, use an API key with **Manage** access.

## Importing from Komodo

### 1. Make a key in Komodo

In Komodo, open **Settings › API keys** and make a key. You get a key (`K-…`) and a secret (`S-…`); Komodo shows the secret once.

Use an **admin's** key. Komodo returns the values of secret variables, and the tokens of its git and registry accounts, to admins only. With any other key, the import still reads everything else, and the preview says what is left out.

### 2. Connect

In Vigil, open **Settings › Import**, choose **Komodo**, and give:

- **Address**: where you open Komodo, with its port when it has one, for example `http://10.0.0.5:9120` or `https://komodo.example.net`.
- **API key** and **API secret**.

Choose **Read Komodo**. Vigil reads Komodo once and shows what it found. Nothing is written, in Vigil or in Komodo. A field left empty says so under it, for example *Enter the API key.*

The key is used for this import only. Vigil holds it in memory, never stores or logs it, and forgets it when you choose **Finish** or **Start over**, when you leave the page, or after 30 minutes unused (or when Core restarts). It is never in a run, in the audit log or in the database. Leaving the page once you have typed how to reach the tool, or while its preview waits to be imported, asks first ("Leave without saving?"), since what you typed and chose goes with it.

If Komodo's certificate is self-signed (or for another name), Vigil sends nothing and shows its SHA-256 fingerprint, for example `3F:A1:…:9C`, with a button that copies it. Compare it with the fingerprint of the certificate Komodo serves, and choose **Trust this certificate** only if they are the same. A different certificate at the same address later is refused.

Vigil connects to private and loopback addresses here (Komodo is usually on your own network), never to a link-local or cloud metadata address.

Over plain `http` to another machine, the key and everything read would cross the network unencrypted. Vigil sends nothing and asks first: use `https` if Komodo has it, or choose **Send it over http**, and make a new key in Komodo once you are done. `http` to this machine itself (`localhost`, `127.0.0.1`) is not asked about.

One read of a Komodo takes at most two minutes, and you read one at a time.

### 3. The preview

The preview lists what was found in groups (servers, apps, builds, workflows, blueprints, secrets, accounts, notification channels, tags, people). Each row shows the Komodo thing, what it becomes in Vigil, and your choice:

- **Import**: it comes over as something new.
- **Skip**: it stays behind.
- **Merge**: it becomes part of a thing Vigil already has. A Komodo server with the name or address of one of Vigil's servers is merged into it by default; an app of the same name, or with the same compose project on the same server, can be merged too. A merged app keeps its settings in Vigil and the values it reads now: a value from Komodo is written to its folder only under a name the app reads nothing under yet.

Under each row are its warnings, for example:

- *2 values become secrets, referred to from its environment.*
- *Its schedule is imported turned off: turn it on once the old tool's is off, or the work runs twice.*
- *The name is taken in Vigil: it is imported as `blog-komodo`, or merge it into the one there.*
- *Its files are on the server or in git and still say `[[VARIABLE]]` once: change them to `${{ secrets.NAME }}` there.*
- *Its first deploy replaces the container redis-cache (only a container of its own: never one of a compose project or a swarm).*
- *It is imported turned off. Check where it sends, then turn it on.*

### What the preview refuses

Komodo's answers (and every other tool's, and the files in a folder) are read as data from a tool that may be wrong, or not yours any more. Three rules follow, and the preview says when one applies:

- **Nothing from Komodo names a secret of Vigil's.** A compose file, a command, a value or an alerter's address that holds a reference as Vigil writes one (for example `${{ secrets.STRIPE_KEY }}`) is not imported: the row can only be skipped. Vigil would fill in a secret Komodo was never given, and send it wherever that text goes. Remove the reference in Komodo and read it again.
- **`[[NAME]]` becomes a reference only for a variable that comes over.** If Komodo has no variable `NAME`, or you skip it, `[[NAME]]` stays as written and the row says so. It never comes to name a secret Vigil happened to have under that name.
- **A value from Komodo never replaces a secret Vigil has.** A variable with the name of a secret at Vigil's root is left out unless you choose **Import** for it (which writes a new version). An app's values go to a folder of their own: when `/apps/shop` holds secrets already, they go to `/apps/shop-komodo`.

**Values go to** picks the secret environment where every value that comes over is written (Base by default). Apps read that environment; builds and notification channels read Base unless they say otherwise. A protected environment needs an approval first: what names the values is imported, and works once the change is approved.

### 4. Import

**Import** runs once, as one run in [Activity](/observability/activity) (*Import from another tool*), and writes an `import.completed` event to the [audit log](/security/audit-log). The run says what came over, line by line. The button stays at the foot of the window while you scroll a long preview, and says how many items it imports, for example **Import 15 items**.

The last step counts what was imported, merged into what Vigil had, imported before, left out and failed, says why each failed item was not imported, and links to the run (**Open the run in Activity**).

An import is idempotent: Vigil remembers each thing by its id in Komodo. Importing the same Komodo again changes nothing that came over before; it brings what was added since. If an import stops halfway, import again and it carries on.

### 5. Hand over

Until Komodo is told otherwise, it still updates, polls and runs what came over. **Hand over** turns that off in Komodo, per thing you choose (each is on to start with; turn off the ones Komodo should keep managing, then choose **Hand over 8 items**):

| In Komodo | What the hand-over turns off |
|---|---|
| Stack | auto update, polling for updates, webhooks |
| Deployment | auto update, polling for updates, redeploy on build |
| Build, Repo, Resource sync | webhooks |
| Procedure, Action | schedules, webhooks (an action also its run at startup) |

Komodo keeps every resource, and nothing is stopped or removed. Remove them in Komodo once Vigil runs them, and never with a destroy: that stops their containers. Git provider webhooks that point at Komodo stay on GitHub or GitLab until you remove them there.

### 6. Servers, and what to do by hand

Each Komodo server becomes a server in Vigil, made ahead of its agent (or the server it was merged into). The last step shows, for each one that is not connected yet, the command that installs Vigil's agent there and connects it under that name, for example:

```sh
docker run -d --name vigil-agent --restart unless-stopped \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /proc:/host/proc:ro \
  -v /etc/vigil:/etc/vigil \
  -e VIGIL_CORE_ADDRESS=wss://vigil.example.net \
  -e VIGIL_ONBOARDING_KEY=ob3c1f…  \
  -e VIGIL_CONNECT_AS=edge-1 \
  -e VIGIL_CORE_PUBLIC_KEYS=MCowBQYDK2VwAyEA… \
  -e VIGIL_PROC_DIR=/host/proc -e VIGIL_PORT=0 \
  ghcr.io/mako-code/vigil-agent:1.1.4
```

Choose **Show the install command** to get it: that makes one onboarding key, good for a day, which the command holds. The image is the agent of your Core's own version, from the registry your Core takes its releases from (the same command as **Servers › Connect a server**).

Each server says **Not yet** until its agent connects, and **Connected** once it does, without reloading the page.

Stop Komodo's Periphery on the server once Vigil's agent runs there.

**Manual steps** collects the warnings of what was imported, once each, with the names they are about: scripts to port, schedules to turn on, values to set, files to change.

**Download YAML** gives what was imported as [blueprint](/automation/blueprints) files, to commit to a repository instead of Komodo's TOML sync files.

## What comes over from Komodo

| Komodo | Vigil |
|---|---|
| Stack, written in Komodo | App with its compose file written in Vigil; its environment's values become secrets in `/apps/<app>` |
| Stack, files on the server | App of the files on its server (`source: host`), in the same folder |
| Stack, from git (or a linked Repo) | App from the same repository, branch and folder, with the same git account |
| Deployment | App from an image (one service: ports, volumes, network, restart, command, labels); from a Komodo build, the Vigil build |
| Build (and its builder) | Build on the builder's server; an AWS builder becomes an AWS build machine, without its machine image and boot script (give it an image that runs Vigil's agent) |
| Repo | Workflow with one checkout step on its server (its environment as secrets in `/workflows/<workflow>`). Its path is kept when it is a folder inside Komodo's own; a path elsewhere on the server is left out, as a checkout stays in the agent's folder |
| Procedure | Workflow of call steps (a stage of several is a parallel group), schedules turned off |
| Action | Workflow with one script step, **turned off**: Komodo's `komodo` client is not Vigil's `vigil` client, so port the script first. Its arguments become inputs |
| Resource sync | Blueprint of the same repository and paths (skipped unless you choose it: its files are TOML); it neither manages nor deletes anything until you say so |
| Variable | Secret at the root (`/NAME`); every `[[NAME]]` of a variable that comes over becomes `${{ secrets.NAME }}` |
| Alerter (Slack, Discord, ntfy, Pushover, Custom) | Notification channel, **turned off** until you have looked at where it sends; its address (Pushover: token and user) a secret in `/notifications/<channel>` |
| Git and registry accounts | Vigil's accounts, their tokens sealed |
| Server | Server in Vigil, waiting for its agent |
| Tag | Tag |

Auto update comes over turned off on every app, so Komodo and Vigil never update the same thing at once: turn it on after the hand-over.

A deployment's container is taken over at the app's first deploy only when it is a container of its own. One that belongs to a compose project or a swarm is never set aside, whatever name Komodo gives: the deploy stops with a line that says so, and the next one starts a container of the app's own. Webhook secrets are not imported (Vigil's webhooks are set up anew).

### Procedure steps

| Komodo execution | Vigil call |
|---|---|
| `DeployStack`, `Deploy` | `DeployApp` |
| `DeployStackIfChanged` | `DeployApp` with `only_if_changed` |
| `PullStack`, `PullDeployment` | `PullApp` |
| `StartStack`, `RestartStack`, `StopStack`, `DestroyStack` (and the deployment ones) | `StartApp`, `RestartApp`, `StopApp`, `DestroyApp` |
| `RunStackService` | `RunAppService` |
| `RunBuild`, `CancelBuild` | `RunBuild`, `CancelBuild` |
| `CloneRepo`, `PullRepo`, `RunProcedure`, `RunAction` | `RunWorkflow` (the workflow it became) |
| `RunSync`, `CommitSync` | `ApplyBlueprint`, `SaveToBlueprint` |
| `TestAlerter`, `SendAlert` | `TestNotificationChannel`, `SendAlert` |
| container and server calls (`StartContainer`, `PruneImages`, `DeleteVolume`…) | the same names |
| `PruneDockerBuilders`, `PruneBuildx` | `PruneBuildCache` |
| `ClearRepoCache`, `GlobalAutoUpdate`, `RotateAllServerKeys`, `Sleep` | `ClearGitCache`, `RunAutoUpdates`, `RotateAllServerKeys`, `Sleep` |
| `Batch…` calls | the same call for a name `pattern` (it matches the names in Vigil) |

Left out, and said in the preview: pausing (`PauseStack`, `UnpauseStack` and the deployment ones), `BuildRepo`, `CancelRepoBuild`, `CancelProcedure`, `CancelAction`, Komodo's own `BackupCoreDatabase` and `RotateCoreKeys`, and swarm calls. A step that names something you skipped is left out too.

## What does not come over

- **People.** Komodo's users are counted, never imported: [invite them](/security/users) in Settings › Users. Groups and permissions stay Vigil's.
- **Swarms.** A stack or deployment on a Komodo swarm comes over without a place to run.
- **Values Komodo does not return**: secret variables to a key that is not an admin's, and accounts set in Komodo's own config file (their names are listed: add their tokens in Settings › Git and registry accounts).
- **Builders that are an address** of Komodo's agent: set up a [build machine](/deploying/builds) in Vigil.
- **Files Komodo does not own**: files on the server or in git keep saying `[[VARIABLE]]`; the preview counts them. Change them to `${{ secrets.NAME }}`.

## Importing compose folders (Dockge)

Dockge has no API to read: it keeps each stack as a folder, `/opt/stacks/<name>/` with `compose.yaml` and `.env` beside it, and `global.env` for every stack at the top. Vigil reads such folders through its own agent on the server, with no key. This works for any tool that keeps compose folders on the server, too.

### 1. Read the folder

Install [Vigil's agent](/fleet/connecting) on the server first. Then open **Settings › Import**, choose **Compose folders**, and give:

- **Server**: the server the folder is on (a connected one is chosen for you).
- **Folder**: an absolute path there. The buttons fill in where each tool keeps its folders: Dockge `/opt/stacks`, Arcane `/app/data/projects`, Portainer `/var/lib/docker/volumes/portainer_data/_data/compose`, Komodo `/etc/komodo/stacks`.

Choose **Read the folder**. The agent reads, in the folder and each folder in it: the compose file (`compose.yaml`, `compose.yml`, `docker-compose.yaml` or `docker-compose.yml`), the env files beside it (`.env`, `.env.git`, `project.env`, `stack.env`) and, at the top, `global.env` or `.env.global`. It reads nothing else, follows no link out of the folder, keeps to the agent's allowed paths (`VIGIL_ALLOWED_PATHS`), and writes nothing. A compose file is read up to 1 MiB, an env file up to 256 KiB, 500 folders at most.

### 2. What comes over

| In the folder | Vigil |
|---|---|
| A folder with a compose file | App of the files on its server (`source: host`), in the same folder: its compose file stays where it is |
| Its env files | Secrets in `/apps/<app>`, layered as the tools layer them (`.env.git`, then `stack.env`, `.env`, `project.env`: a later one wins); the app's environment names them |
| `global.env`, `.env.global` | Secrets in `/shared/<folder>` (for `/opt/stacks`: `/shared/stacks`), named first by every app's environment (an app's own value of the same name wins) |
| The compose project running from the folder | Taken over in place: the app runs as that project, found by the folder compose ran in, else named after the folder (as Dockge names it) |

A folder takes over a project only when the project runs from it. A tool that runs in a container says its own path for the folder (Arcane says `/app/data/projects/shop` for what is `/srv/arcane/projects/shop` on the server): such a project is matched by the last two parts of its path when exactly one project ends that way, and the preview says where the project says it runs from, so you can check it is the same folder. When a project of the folder's name runs from somewhere else, for example `/opt/stacks/db` while a project `db` runs from `/srv/prod/db`, the folder can only be left out: its first deploy would replace that project's containers. Rename the folder, or adopt the running project on the server's page instead.

For example, `/opt/stacks/web/.env` holding `DB_PASSWORD=…` and `/opt/stacks/global.env` holding `TZ=Europe/Berlin` come over as the app `web` with this environment:

```
TZ=${{ secrets['/shared/stacks/TZ'] }}
DB_PASSWORD=${{ secrets.DB_PASSWORD }}
```

At each deploy Vigil writes the app's `.env` in the folder from these secrets, as Dockge did from its own.

The values are the ones your containers have now. Vigil reads env files as compose does: quotes are taken off, ` #` starts a comment, a quoted value may span lines, and `${NAME}` is filled in from the lines above it. A stack's environment in Portainer, Arcane and Komodo is read the same way; the values of a standalone container are taken as they are. Two kinds of value are left out, and the preview names each:

- **It cannot be told**: the line names a variable the files do not set, or compose does not read it. Set the value in Vigil.
- **No line of an environment holds it**: a value with a line break, such as a certificate, or one with a single quote beside other special characters. Give it to the app as a file.

### 3. Hand over manually

Nothing acts on these folders but a person, so there is nothing to turn off over an API. The last step lists what to do instead:

- Leave each folder where it is: the app reads its compose file there.
- Stop deploying, stopping and updating these stacks in the old tool: two tools deploying one compose project undo each other.
- Never delete them in Dockge: its delete runs `compose down` and removes the folder.
- Once every stack runs from Vigil, stop Dockge's container. The folders stay as they are.

## Importing from Portainer

### 1. Make an access token

In Portainer, open **My account › Access tokens** and add one, as an administrator (Portainer shows it once). It is the only key: there is no secret beside it.

### 2. Connect

Choose **Portainer** and give its **Address** (usually `https://portainer.example.net:9443`) and the **API key**. Portainer's certificate on 9443 is self-signed by default: Vigil shows its fingerprint, and you trust it as for Komodo. Vigil never signs in to Portainer (it sends the token on each read), makes one request at a time, and stops at the first refusal of the token: Portainer bans an address for an hour after too many failed sign-ins.

### 3. What comes over

| Portainer | Vigil |
|---|---|
| Stack written in Portainer | App with its compose file written in Vigil; its environment's values become secrets |
| Git stack (2.45: of a GitOps source) | App from the same repository, branch, folder and compose files, with the git account |
| Standalone container (not of a compose project or a swarm, not Portainer's own) | App from its image: ports, volumes, network, restart, command and its own labels; its environment less its image's own |
| Environment (Docker, or an agent) | Server in Vigil, waiting for its agent; the socket environment is matched to Vigil's server of the same name |
| Registry with a sign-in | Registry account: Portainer never returns the password, so the preview asks for it |
| Git stack's credentials | Git account: Portainer never returns the password, so the preview asks for it |

Under each account the preview has a **Password or token** field. Give it there and it is sealed as it is stored; leave it empty and the account stays out, to add later in Settings › Git and registry accounts. A git account made by an import signs in over `https`, also when the tool read its repository over plain `http` (for example `http://gitea.lan:3000/team/blog.git`): the run says so, and you change it on the account if plain http is what you mean. With the CLI, pass them as `VIGIL_IMPORT_TOKENS='{"GitAccount:github.com|acme-bot": "…"}'` (the row ids the preview prints), or type them when asked.

A container is taken over at the app's first deploy by its id, only when Vigil's agent finds it on the server as a container of its own; one that is in fact a compose project's or a swarm's is never taken.

### 4. Hand over

| In Portainer | What the hand-over does |
|---|---|
| Git stack with auto update | `AutoUpdate` turned off; its environment, prune setting, reference and compose files are read again at that moment and sent back as they are, and its credentials kept. A stack that is gone, or no git stack any more, is not written to |
| Its GitOps source (2.45) | Polling turned off, once nothing but handed-over stacks deploys from that source: a source polls for everything deployed from it, edge stacks and stacks made after the preview included. Vigil asks Portainer at the hand-over, with an administrator's key; else polling stays on and the run says how many are left |
| Stack written in Portainer, container | Nothing: Portainer does nothing to them by itself |

A git stack that Portainer polled (its auto update's interval on 2.39, its GitOps source's on 2.45) keeps deploying on a push in Vigil: the preview says "The tool checks its repository for new commits every 5 minutes", the app comes over with Portainer's interval and [Check for new commits](/deploying/webhooks#check-for-new-commits) off, and the hand-over turns it on in Vigil as it turns Portainer's polling off. The run says so: "blog: Check for new commits is on in Vigil (every 5 minutes)". A stack that only had Portainer's webhook comes over with nothing on: point your git host's webhook at Vigil, or turn on Check for new commits yourself.

Never delete a stack in Portainer while Vigil runs it: Portainer's delete runs `compose down`.

**Not imported:** users and teams (counted: invite the people in Settings › Users, make groups yourself, no permissions come over), Edge, Kubernetes and Azure environments (and their stacks), swarm stacks' swarm, a stack's extra compose files from Portainer's own volume (the preview counts them).

## Importing from Arcane

### 1. Make a key

In Arcane, open **Settings › API keys** and create one (an `arc_…` key). A key with read access everywhere is enough to import; the hand-over needs one that may change git syncs and webhooks.

### 2. Connect

Choose **Arcane** and give its **Address** (by default `http://arcane.example.net:3552`) and the **API key**. Vigil speaks to Arcane 3.x (`/api/agents`) and 2.17 (`/api/environments`) alike: it asks Arcane its version first.

### 3. What comes over

| Arcane | Vigil |
|---|---|
| Project | App with its compose file written in Vigil; its `.env` (which Arcane layers from `.env.git` and `project.env`) becomes secrets |
| Project with a git sync | App from the sync's repository, branch and compose path, with the git account |
| Global variables (`.env.global`) | Secrets in `/shared/arcane`, named first by every app's environment; a secret variable comes back blank and is left out (set it by hand) |
| Agent or environment | Server in Vigil, waiting for its agent; the manager's own (`0`) is matched to Vigil's server of the same name |
| Git repository (http sign-in), registry | Git and registry accounts: Arcane never returns their tokens, so the preview asks for each |

### 4. Hand over

| In Arcane | What the hand-over does |
|---|---|
| Git sync of an imported project | **Auto sync** off (3.x: a change of that field alone; 2.17: the sync read again and sent back as it is, with auto sync off) |
| Webhooks of the project or its sync | Turned off (2.17: each read again and sent back as it is, turned off) |
| Its auto sync, in Vigil | [Check for new commits](/deploying/webhooks#check-for-new-commits) turned on for the app, at the sync's interval (its **Sync interval** in minutes; 5 when it says none), so a push still deploys |

The records stay in Arcane, and nothing is stopped or removed. Image auto update in Arcane is set per agent or container, not per project: turn it off in Arcane's settings, or label the containers `com.getarcaneapp.arcane.updater=false`.

**Not imported:** users and roles (counted), an override compose file (the preview says so), templates, and the token of any account.

## From the CLI

```sh
export VIGIL_IMPORT_SECRET=S-…        # never an argument: others on the machine can read command lines
vigil import komodo --from https://komodo.example.net --source-key K-… --dry-run
vigil import komodo --from https://komodo.example.net --source-key K-… --env production --hand-over
```

The other tools:

```sh
export VIGIL_IMPORT_KEY=ptr_…          # Portainer's token, Arcane's key: never an argument (or typed when asked)
vigil import portainer --from https://portainer.example.net:9443 --dry-run
vigil import arcane --from http://arcane.lan:3552 --yes --hand-over
vigil import folder --server edge-1 --folder /opt/stacks
```

The preview is printed first (names and counts, never a value), then asked about (`--yes` does not ask). `--skip` and `--only` take row ids as the preview prints them (`Stack:6650a1…`), `--fingerprint` a certificate's fingerprint you confirmed, `--allow-http` says that plain http to another host is what you want. The key's id may be an argument or come from `VIGIL_IMPORT_KEY`; its secret is never an argument. The calls are `ConnectImportSource`, `GetImportPreview`, `RunImport`, `HandOverImport`, `EndImport` and `ListImportedItems` in the [API reference](/reference/api/). AI clients (MCP) cannot import: another tool's key never passes through them.
