---
title: Apps
---

# Apps

An **app** is what Vigil deploys. It always runs as a compose project: its compose file is written in Vigil, kept in a folder on the server, read from a git repository, or written by Vigil for you from **one image** and a short form. Vigil runs `docker compose` on the app's server through its agent (`docker stack deploy` on a swarm), checks that what started stays up, and keeps every deploy so you can go back to one.

## Creating an app

Press **Deploy an app** on the **Apps** list or the Dashboard, or the **+** at the top of the sidebar. The flow is one page of five steps: where the compose file comes from, what it runs, the server and name, the variables it asks for, and a last look at what will happen. Once you continue past a step it folds into a line that says what you chose, with **Change** to open it again. Beside the steps, **The new app** shows the app as it will be; each of its rows opens the step it was chosen in, and **Still needed** names what is missing. The last step's button says what it does: **Create and deploy**, or **Create app** when you turn **Deploy now** off. It is never greyed out: press it with something missing and it opens the step that wants it, with what is missing said there. If Core refuses the app (a name already taken, say), its words show under the button.

When the GitHub App reads your repository, **Review** offers two switches. **Deploy now** starts the first deployment when you create the app. **Deploy on pushes to main** applies to future pushes from the GitHub App and shows your chosen branch in place of `main`. Both start on when the server is available. You can skip the first deployment and still deploy on push. Turn both off to skip both actions.

When a server is offline, **Review** or the image form's **Container** step turns **Deploy now** off and offers **Check connection** in a new tab. Use **Create app** to save without running an immediate deployment. The separate GitHub push setting still applies to GitHub App repositories and stays on by default. Check that setting too if you want to prevent deployments on push.

After the server reconnects, choose **Deploy** for the first successful release. Further releases use **Redeploy**. **Start** needs existing, stopped containers. A protected deployment can still be requested for approval while the server is offline.

Choosing a source with the mouse or arrow keys leaves the current draft in place. Press **Continue** to use that source. Each Compose source keeps its own variable edits while the wizard is open. If going to the image form, switching back to Compose or opening Import would discard your edits, Vigil asks first. **Keep editing** leaves the draft intact.

**From an image** is the sixth choice: one container set up in a form instead of a compose file (see [One image](#one-image)). An admin also sees **Import from another tool**, which opens [Settings › Import](/operations/import) to bring apps over from the tool you used before. A link can choose the source for you: `/apps/new?from=template` opens with **A template** chosen and its step open (`git`, `url`, `host`, `template` and `ui` work the same way). Leaving the page once you have entered something asks first. You can also create one with the API, the CLI or a [blueprint](/automation/blueprints):

::: code-group

```yaml [YAML]
kind: App
name: web
tags: [production]
config:
  source: git
  server: web-1
  repo: acme/web
  branch: main
  files: [compose.yaml]
  environment: |
    DOMAIN=web.example.com
    DATABASE_URL=${{ secrets.WEB_DATABASE_URL }}
```

```sh [API]
curl -X POST https://vigil.example.com/api/v1/CreateApp \
  -H "X-Api-Key: $VIGIL_API_KEY" -H "X-Api-Secret: $VIGIL_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{
    "name": "web",
    "tags": ["production"],
    "config": {
      "source": "git",
      "server_id": "web-1",
      "repo": "acme/web",
      "branch": "main",
      "files": ["compose.yaml"],
      "environment": "DOMAIN=web.example.com\nDATABASE_URL=${{ secrets.WEB_DATABASE_URL }}"
    }
  }'
```

```sh [CLI]
vigil write CreateApp '{"name": "web", "config": {"source": "git", "server_id": "web-1", "repo": "acme/web"}}'
vigil app deploy web
```

:::

An app's name is also its compose project's name (unless you set **Project name**), and its folder on the server: `apps/<name>` under the agent's root. Two servers can use the same project name. Vigil uses the server and project name together to link each container to its app.

On Core's own host the folder is `/var/lib/vigil/agent/apps/<name>`. The folder and the project keep the name the app had at its first deploy: rename the app, and its files and containers stay where they are.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/app-new-dark.jpg">
  <img src="../public/shots/app-new-light.jpg" alt="Deploy an app: the first step, Source, with the steps that follow under it and The new app beside them">
</picture>

## Sources

Where the compose file comes from (`source`) decides where Vigil reads it and what a change means. An app has exactly one source; **Where it comes from**, under **Source** in its settings, changes it. A new app whose config names no `source` gets one from what it does name: a repository is `git`, a `service` is `image`, a `directory` alone is `host`, anything else `vigil`.

| Source | `source` | The compose file |
|---|---|---|
| Compose file | `vigil` | the app's own text (`compose`), written in its editor; Vigil writes it to the app's folder before each deploy |
| Host folder | `host` | a folder on the server (`directory`) that Vigil reads and never changes |
| Git repository | `git` | a repository Vigil clones into the app's folder |
| Image | `image` | written by Vigil from the app's `service` at every deploy |

### A compose file in Vigil

The compose file is the app's own (`compose`):

```yaml
services:
  app:
    image: ghcr.io/acme/app:1.4.2
    environment:
      DATABASE_URL: ${DATABASE_URL}
    ports:
      - "127.0.0.1:8080:8080"
```

### Private HTTPS with Tailscale {#tailscale}

Use **Set up Tailscale** in the Compose editor to make one HTTP service reachable on your tailnet. This works with Docker Compose 2.23.1 or later on a single server. For an image app, use **Edit as compose** first. Multi-file projects, inherited service settings, replicas and swarm stacks need a separate network setup.

1. Enable MagicDNS and HTTPS in Tailscale and limit access to the intended devices in your tailnet policy. Choose a device name suitable for public certificate logs.
2. Save a single-use, non-ephemeral Tailscale auth key in [Secrets](/secrets/in-the-app). Use a separate key for each new device.
3. Choose the HTTP service, device name, internal HTTP port and saved secret. **Update draft** adds a Tailscale container and removes **all** host port mappings for that service. Check the draft before saving. Other services, external proxies and existing routes keep their own access settings.
4. Save and deploy. Open the device’s HTTPS address from Tailscale’s Machines page. If it does not respond, check the Tailscale container logs, your tailnet policy and the internal HTTP port.

The [Tailscale container](https://tailscale.com/blog/docker-tailscale-guide) shares the service’s network namespace. It forwards HTTPS to the service on loopback. The Compose file contains a Vigil secret reference. Docker receives the resolved key in the Tailscale container’s environment at deployment. Keep the `tailscale-state` volume to reuse this device. If you delete it, supply a new key. To stop sharing, remove the `tailscale` service and its Serve configuration from the draft, redeploy with orphan removal and remove the device in Tailscale. Restore host ports only if you intend to publish them again.

### A folder on the server

Choose **Files on host** and give the folder as the **Directory**: an absolute path on the server, `/srv/app`. Vigil runs compose there and never changes your files. A [roll back](./deploy-safety) runs the earlier release from copies beside them (`.vigil-rollback-compose.yaml`), gone again when it ends, so an edit that failed is still there to fix. Only the **Environment** you give the app in Vigil is written, to its env file. On an agent with `VIGIL_ALLOWED_PATHS` set, the folder must be under one of those paths.

### A git repository

Give the repository as `owner/name`, its git host's domain (`github.com` by default), a branch (`main`), and the compose files in it. Vigil clones it into the app's folder on the server and runs compose there.

| Setting | YAML | |
|---|---|---|
| Repository | `repo` | `acme/web` |
| Git host | `git_provider` | `github.com`, `gitlab.com`, `git.example.com` |
| Account | `git_account` | a [git account](/security/secrets#git-and-registry-accounts) for a private repository |
| Branch | `branch` | the branch to follow |
| Commit | `commit` | pin one commit; empty follows the branch |
| Directory | `directory` | the folder inside the repository compose runs in |
| Compose files | `files` | in order, as `docker compose -f a -f b`; empty uses `compose.yaml` |
| Checkout folder | `checkout_dir` | where the clone goes on the server; empty is the app's own folder |
| Clone fresh every deploy | `fresh_clone` | instead of pulling into the checkout |

A private repository needs a git account with a token, or the [GitHub App](./github-app) installed on its owner: then it needs nothing at all.

Vigil reads the repository's newest commit every few minutes, and the app's page says when what is deployed is behind it. Push to deploy with a [webhook](./webhooks) or the GitHub App.

Each deploy scans the clone for secrets written out in it and says what it finds in the run and with an alert; the deploy goes on. See [Leak scanning](/security/leak-scanning#when-an-app-deploys-from-a-repo); **Scan the repo for secrets** (`scan_repo_for_secrets: false`) turns it off.

### One image

An image app runs one service: an image from a registry, or one of your [builds](./builds). **Deploy an app › From an image** sets it up in three steps on the same kind of page: **What it runs** (a popular image, an image and its tag, or an image named by digest (`nginx@sha256:…`), which takes no tag, with a registry account for a private one, or one of your builds at a version, and the app's name), **Where it runs** (the server) and **Container** (ports checked against what the server already publishes, variables with your secrets, then volumes, restart, network and command folded under one line). **Deploy now**, at the end of the last step, decides whether its button is **Create and deploy** or **Create app**. **Compose instead** goes back to the compose flow. Vigil writes the compose file from it at every deploy:

::: code-group

```yaml [YAML]
kind: App
name: api
config:
  server: web-1
  image: ghcr.io/acme/api:1.4.2
  environment: |
    DATABASE_URL=${{ secrets.API_DATABASE_URL }}
```

```yaml [YAML, with its settings]
kind: App
name: api
config:
  source: image
  server: web-1
  service:
    image: ghcr.io/acme/api:1.4.2
    ports: 127.0.0.1:8080:8080
    volumes: api-data:/data
    restart: unless-stopped
  environment: |
    DATABASE_URL=${{ secrets.API_DATABASE_URL }}
```

:::

`image:` alone is the short form of an image app that says nothing else about its service. The compose Vigil writes for the second one, shown on the app's **Image** tab:

```yaml
services:
  app:
    image: ghcr.io/acme/api:1.4.2
    ports:
      - 127.0.0.1:8080:8080
    volumes:
      - api-data:/data
    env_file:
      - .env
    restart: unless-stopped
volumes:
  api-data:
    name: api-data
```

| Setting | YAML (`service.`) | |
|---|---|---|
| Image | `image` | `name:tag`, from Docker Hub or any registry |
| Build | `build`, `build_version` | one of your builds, at a version (`0.0.0`: its latest) |
| Deploy again when the build makes a new image | `redeploy_after_build` | only while it runs the build's latest version |
| Service name | `name` | `app` by default: its name in the compose file, logs and terminals |
| Container name | `container_name` | empty lets compose name it; never on a swarm |
| Ports | `ports` | `host:container` lines; `127.0.0.1:8080:80` publishes on the server only |
| Volumes | `volumes` | `volume:path` or `/host/path:path` lines, `:ro` for read only; a named volume keeps its own name |
| Networks | `networks` | networks made outside the app, a line each; `host`, `none` or `bridge` alone is the network mode (`bridge`, the default, is Docker's default bridge, as `docker run` joins it); empty is the app's own network |
| Restart | `restart` | `no`, `on-failure`, `always`, `unless-stopped` (on a swarm, its restart policy) |
| Command | `command` | runs instead of the image's own |
| Labels | `labels` | `key=value` lines |
| Replicas | `replicas` | how many containers run it |
| Stop signal and timeout | `stop_signal`, `stop_timeout_s` | `SIGTERM` and 10 seconds by default |
| Memory limit | `memory_mb` | the most memory its container may use, in MiB; 0 (the default) is no limit, otherwise at least 6 |
| CPU limit | `cpus` | the most CPU time it may use: `0.5` is half of one CPU, `2` is two; 0 (the default) is no limit, otherwise 0.01 to 1024, to two decimal places |
| Healthcheck | `healthcheck.command` | a command the container's shell runs, exit code 0 healthy; empty (the default) keeps the image's own healthcheck, if it has one |
| Runs every, May take, Failures before unhealthy, Grace after a start | `healthcheck.interval_s`, `timeout_s`, `retries`, `start_period_s` | 30 seconds, 10 seconds, 3, and 0 seconds by default |

What the form says is meant as written: a `$` in it reaches the container as a `$` (Vigil writes it `$$` for compose). The app's environment reaches the container through its env file.

#### Limits and a healthcheck {#limits-and-a-healthcheck}

The limits and the healthcheck are at the end of the image's settings. An app that serves on port 8080 and should stay under half a CPU and 512 MiB:

```yaml
kind: App
name: api
config:
  source: image
  server: web-1
  service:
    image: ghcr.io/acme/api:1.4.2
    memory_mb: 512
    cpus: 0.5
    healthcheck:
      command: wget -qO- http://localhost:8080/health || exit 1
      interval_s: 15
      start_period_s: 20
```

Vigil writes them into the compose file, and the next deploy gives them to the container:

```yaml
services:
  app:
    image: ghcr.io/acme/api:1.4.2
    healthcheck:
      test:
        - CMD-SHELL
        - wget -qO- http://localhost:8080/health || exit 1
      interval: 15s
      timeout: 10s
      retries: 3
      start_period: 20s
    deploy:
      resources:
        limits:
          cpus: "0.5"
          memory: 512m
```

The limits sit under `deploy.resources`, so a swarm gives them to each task too. A container over its memory limit is stopped by the kernel and restarted as its **Restart** says. With a healthcheck, the [watch after a deploy](./deploy-safety) waits for the container to be healthy (an unhealthy one fails the deploy), the app shows **Unhealthy** while it fails, and a server's [autoheal](/fleet/servers#restart-unhealthy-containers) can restart it. The command runs inside the container, so it can only use what the image has (`wget` in a busybox or Alpine image, `curl` where the image installs it).

**Edit as compose** on the **Image** tab turns the app into one with its compose file in Vigil, starting from the text Vigil wrote; from then on you edit the compose file itself.

### On a swarm

Give the app a swarm (`swarm_id`) instead of a server and it deploys with `docker stack deploy` through the swarm's first connected manager. See [Swarm](/fleet/swarm).

## Environment and variables

When you create an app from Compose or an image, enter one variable per row or paste several `KEY=value` lines. Fix or remove any row with a missing, invalid or duplicate key before continuing. Vigil skips completely empty rows. The eye shows or hides a value on screen. Check where each value will be saved before you create the app.

- **Literal in app settings** saves the value as written, even if you have hidden it on screen.
- **Store in Secrets** lets an admin create a secret in the root folder of **Base**. For example, selecting it for `TOKEN` on an app called `checkout` creates `/CHECKOUT_TOKEN` and puts `${{ secrets.CHECKOUT_TOKEN }}` in the app. A name already in use gets a numeric suffix. Check the proposed name beside the row. The image form preselects this option for passwords in image presets and for pasted keys such as `API_TOKEN` that look sensitive. You can change that choice before creating the app.
- To use a secret you already have, insert its name or enter its reference. For example, `TOKEN=${{ secrets.SHARED_TOKEN }}` uses `SHARED_TOKEN` without creating another secret. If you include other text, the app settings keep the whole expression.

**Review** for Compose and **The new app** for an image show keys and storage choices without displaying values. Vigil creates the selected secrets first. If a later save fails, the draft keeps references to the secrets that succeeded. You can fix the error and retry. If you leave instead, those secrets remain in **Secrets**.

An app's **environment** is `KEY=value` lines, written to `.env` beside the compose files (or the file `env_file` names). Compose reads it for `${KEY}` in the compose file, as it always does, and an image app's container gets them as its environment:

```ini
DOMAIN=web.example.com
LOG_LEVEL=info
DATABASE_URL=${{ secrets.WEB_DATABASE_URL }}
```

The app's **Environment variables** tab shows each variable as a row. Changing one rewrites that variable's line alone: your comments, blank lines, order and quotes stay as you wrote them. What you type reaches the container as you typed it: Vigil puts it in quotes where Compose would cut it or read a `$` in it, so `pa$word1` is saved as `'pa$word1'`. Two things are still filled in, because you asked for them: `${NAME}` (with or without a default, `${NAME:-80}`), and `$NAME` when the app has a variable of that name. Put a value in single quotes yourself to keep those as text. Paste a key or a certificate into a value and it stays one value, in quotes over several lines, hidden until you press the eye. An app on a swarm, whose env file holds one variable a line, refuses such a value and says so under the row. A row with a name compose cannot read, or an env file with no path, is said where it stands, and **Save** waits until it is right.

`${{ secrets.NAME }}` anywhere in an app's config takes a value from [Secrets](/secrets/using-secrets): the environment, a compose file kept in Vigil, the commands, even the repository. A secret is filled in on the server and hidden from everything that comes back: the deploy's log, the resolved compose file, container inspect.

The **Secrets** section of the app's settings says which values those names get:

| Setting | YAML | |
|---|---|---|
| Environment | `secret_environment` | **From its server** (or **From its swarm**, the default), **Base values only**, or one environment by its slug (`production`) |
| Folder | `secret_path` | the folder `${{ secrets.NAME }}` is looked for in first, then each folder above it (`/shop`, then `/`) |
| When a secret changes | `deploy_on.secret_change` | **Tell me** (the default: an amber notice and an alert) or **Redeploy** (never where the environment is protected) |

See [Environments and folders](/secrets/environments-and-folders).

A password or token written out in the environment or the compose file is saved as written, and the tab then says so, with **Turn it into a secret** to move it into a secret. See [Leak scanning](/security/leak-scanning).

An app that names a secret Vigil does not have does not deploy, and says which one:

```txt
WEB_DATABASE_URL is not defined, so nothing was deployed. Define it under Secrets (in this environment,
or as a base value), or take ${{ secrets.WEB_DATABASE_URL }} out of the config.
```

Both are on the app's **Environment variables** tab: the variables first, then **Env files** with the **Environment file** they are written to and **More env files**, saved together.

**More env files** (`env_files`) are more files compose reads (`--env-file`); a tracked one counts as a change of the app. **Watched files** (`watch_files`) are other files your services read (an nginx.conf), each with what a change to it does (`on_change`): `nothing`, `restart` the services that read it, or `redeploy` them.

::: tip Secrets a server keeps to itself
An agent can hold secrets that never leave its host: `VIGIL_SECRET_NAME=value` in the agent's environment. Apps on that server use them as `${{ secrets.NAME }}` too; Core and the browser only ever see «secret». See [Vault key and secrets password › A server's own secrets](/security/secrets#a-server-s-own-secrets).
:::

## Deploying

**Deploy** (`DeployApp`; the button reads **Redeploy** once the app has run) runs these stages on the server, each in the run's log as it happens:

1. **Clone or pull** the repository (git apps), or write the compose file (apps whose compose file is in Vigil, and image apps).
2. **Registry login**, when the app names a registry account.
3. **Command before deploy**, in its folder.
4. **Take it down first**, when **Recreate containers** (`recreate`) is **All of them, at every deploy** (`always`): `docker compose down`, so every container is made again. With **The ones that changed** (`changed`, the default) compose makes again only the containers whose config or image changed.
5. **Pull images** (**Pull images first**, `pull`, on by default), and **Build images** when `compose_build` is on. A server whose agent has `VIGIL_PULL_POLICY=missing` pulls only the images it does not have yet (`docker compose pull --policy missing`); an [auto update](./auto-updates) and a CI's call still pull, and **Pull images only** always does. See [Pull policy](#pull-policy).
6. **Compose up**: `docker compose up -d`, with the app's `up_args`.
7. **Command after deploy**.
8. **Verify**: what started must stay up. See [Verify and roll back](./deploy-safety).

### Pull policy

Each server's agent decides when a deploy pulls (`VIGIL_PULL_POLICY`, see [Configuration](/start/configuration)):

| Policy | A deploy pulls |
|---|---|
| `always` (the default) | every image, every time: a tag that moved is picked up by the next deploy |
| `missing` | only an image the server does not have; one it has is used as it is |

`missing` is for a server with little or no way out: an anonymous Docker Hub address that runs into the rate limit, or a host with no internet where the images are loaded by hand. Under it a deploy no longer notices that a tag such as `latest` moved: **Pull images** (`PullApp`) pulls whatever the policy, and so do an [auto update](./auto-updates), a CI's call ([webhooks](./webhooks)) and the scan before an update, whose point is the newer image.

Only one deploy, pull, start, stop, restart or destroy runs on an app at a time; a second is refused with "App web is deploying".

| Execution | Button | What it does |
|---|---|---|
| `DeployApp` | Deploy | the stages above |
| `PullApp` | Pull images | pulls without restarting; refused on a swarm, where each node pulls its own images: deploy instead |
| `StartApp`, `StopApp`, `RestartApp` | Start, Stop, Restart | `docker compose start`, `stop`, `restart` (all services, or the ones named); when the compose file does not read, by the project's name alone |
| `DestroyApp` | Destroy | `docker compose down`; asks first. With `left_on`, only what the app still runs [where it was moved from](#moving-an-app) |
| `RunAppService` | Run service | a one-off `docker compose run` of a service. A command of your own needs **Terminal** on the app too; without one the service's own command runs |
| `CancelAppServiceRun` | Cancel service run | stops a one-off run that is still going: its run ends cancelled and its container is taken down |
| `RollbackApp` | Roll back | deploys an earlier release again |

What `DeployApp` takes besides the app:

| Param | |
|---|---|
| `services` | only these services (a swarm app deploys whole). While the others still run earlier files, settings or secrets, the app keeps saying so, and **Deploy if changed** deploys them |
| `only_if_changed` | only what changed since the last deploy: its files, its settings (the environment among them), a secret's value or watched files (**Deploy if changed**); nothing changed deploys nothing |
| `ref`, `commit` | a tag, a branch or an exact commit of the app's repository |
| `images` | `{ "service": "image" }`: a new image for each service named, of the repository it runs |
| `image` | an image app's new tag, digest or reference of its own repository |
| `version` | an image app of a build: that version, this once |
| `follow` | services to move to the newer tag [follow_tags](./auto-updates) found |
| `anyway` | the id of a run a [scan](/security/scans#policies) held up: that run again, once, its verdict set aside (needs **Manage**) |

`DeployApp`, `PullApp`, `StartApp`, `StopApp`, `RestartApp` and `DestroyApp` act on several apps in one call: `apps` (names or ids) or a name `pattern`, one run each under the call's own run:

```sh
vigil run DeployApp pattern='shop-*' only_if_changed=true
```

`StopApp` and `DestroyApp` also take `timeout_s`, the seconds compose waits before it kills a service (`docker compose stop -t`). A CI's call: see [CI/CD](/cicd/#an-app-at-a-commit-with-ci-images).

### Commands before and after

**Command before deploy** (`before_deploy`) and **Command after deploy** (`after_deploy`) run on the server in the app's folder (or a `path` inside it). Lines are joined with `&&` and lines starting with `#` dropped, unless `shell_mode: true` runs the whole text as one script:

```yaml
kind: App
name: web
config:
  before_deploy:
    command: |
      # migrate before the new version starts
      docker compose run --rm app ./migrate
```

A `${{ secrets.NAME }}` in a command (or in the command wrapper) reaches it as an environment variable of that command, never as text in it: [Use a secret in a command](/secrets/using-secrets#use-a-secret-in-a-command).

## The app's page

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/app-dark.jpg">
  <img src="../public/shots/app-light.jpg" alt="An app's page: its state, its services, its latest log lines and its load">
</picture>

On a phone, the header keeps **Redeploy** and its **⋮** menu; **Restart** and **Stop** (or **Start**) are in that menu.

- **Overview**: its open alerts, its services with their state and load, the latest log lines and what it publishes; beside them its live load (CPU, memory and network, its containers added up), its details (server, source, compose files or image, what starts a deploy, whether a newer commit or image is out) and its recent runs.
- **Services**: each service's container, image, ports and state; a service's own page has its logs, a shell, inspect and its processes. If Vigil cannot verify a service on a disconnected server, use **Check connection**. After reconnecting, **Try again** refreshes the service list without deploying the app. Its header has **Restart**, **Stop** (or **Start**), **Run…** (a one-off command in a new container of the service), **Redeploy** (**Deploy** while it has no container; its arrow offers **Pull its image only** and **Redeploy the whole app**) and the **⋮** menu, which destroys its container; on a phone, Restart, Stop or Start and Run… are in that **⋮** menu too.
- **Compose** (an image app: **Image**): the compose files as deployed and as they are now, as a diff; for an image app, the compose Vigil writes, with **Edit as compose**.
- **Environment variables**: the app's environment and the variables it uses, then its env files.
- **Logs** follows every service you can read with the **Logs** permission. Type to filter the lines on screen, then press **Enter** to search the log on the server. When a Compose service has several replicas, labels such as `api.1` and `api.2` identify each one in live lines, search results and downloads.
- **Runs**: every run on the app, its log opening under its row, and its earlier deploys with **Roll back** on each.
- **Settings**: links at the top jump to each section: **Where it runs** (the server, and the **Links** shown on the app's page), **Source**, **Deploying** (pulls, builds, which containers to recreate, what counts as a good deploy, checks), **When to deploy** (an app from a repository), **Secrets** (its **Secrets environment** and folder), **Image updates**, **Webhooks**, **Alerts** and **Advanced**. **Advanced** is folded until you open it, and says how many of its settings are set: the compose project's name, extra `up` arguments, services left out, the commands before and after a deploy, the command wrapper, and leaving `${{ secrets.NAME }}` as written. Changes are saved with the bar that rises at the bottom. An image app's service is its own section, **Image**.

The **Deploy** button (**Redeploy** once it runs) has a second half that holds **Deploy if changed** and **Pull images only**; the menu beside it has **Check for newer images** and the rest.

## Adopting what already runs

`AdoptApp` makes an app of something already running on a server, without restarting it:

- **A compose project** started by hand shows on the server's **Compose** tab as **Not managed**. **Adopt as an app** makes it an app of files on the host (`{ "server": "web-1", "project": "shop" }`); from then on Vigil deploys it.
- **A lone container**: **Adopt as an app…** in the container page's menu (`{ "server": "web-1", "container": "api" }`). Its image, ports, volumes, networks, variables, labels, command and restart (what differs from its image) become the image app's one service, its name its container name. Nothing changes on the server yet. The app's first deploy recreates the container under compose: the old one is set aside, compose starts the new one, and the old one is removed once the deploy went well (or put back as it was when it did not). Named volumes and folders keep their data; what the container wrote anywhere else is gone.

Adopting needs **Manage** and **Inspect** on the server, and **Attach** to put the app there.

```sh
vigil app adopt web-1 --container api
vigil app deploy api
```

## Moving an app to another server {#moving-an-app}

Change the **Server** (or **Swarm**) in the app's settings, save, and deploy: Vigil starts the app on the new one. It does not stop the old copy by itself, because only you know when the new one has taken over (its volumes and files are not copied).

From the moment you save, the app's **Overview** says "web still runs on web-1" while its old containers are there, and the run that deploys it on the new server says so as well (or that it left stopped containers there, when you stopped the app first). Press **Take it down there** when you are ready:

```sh
vigil run DestroyApp web left_on=web-1
```

This needs **Operate** on the app, as **Destroy** does, and **Attach** on the old server (yours, or that of whoever last saved the app). The old containers and their network go. Volumes and the app's files stay on the old server; **Delete** removes the files there too, and takes down a copy that still runs. An app you move back before that finds its copy as it left it. A [blueprint](/automation/blueprints) that moves an app does the same.

### A new record of the same machine

When you add a server again (its agent was installed anew, or you go from Core's own agent to a separate one), point its apps at the new record before you delete the old one. That is no move: Vigil knows the machine by its Docker engine's ID, so each app goes on with its containers, its compose project and its volumes, also one you renamed. While Vigil has not heard from one of the two servers, it cannot know: the app keeps its project all the same, and no old copy is offered for taking down until it is clear that there is one.

## Removing an app

**Destroy** takes its containers down (`docker compose down`; asks first), services behind a Compose profile too. **Delete** removes the app from Vigil, its containers, and the folder Vigil made for it on the server, with everything in it (a `./data` your compose file mounts from there too). Named volumes stay, and so do a **Host folder** and a **Checkout folder** you set yourself.

## Related

- [Verify and roll back](./deploy-safety): what makes a deploy count, and going back.
- [Auto update and newer tags](./auto-updates): deploying when a newer image is out.
- [Webhooks](./webhooks): deploying on a push, a tag or a release.
- [CI/CD](/cicd/): deploying from a pipeline at a commit or with the images it built, waiting for the result.
- [App configuration](/reference/resources#app): every field.
- [API: apps](/reference/api/deploying#apps).
