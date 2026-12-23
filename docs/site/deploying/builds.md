---
title: Builds
---

# Builds

A **build** makes a Docker image from a git repository (or a Dockerfile written in the app), gives it a version, tags it, and pushes it to your registries. It runs on one of your servers or on a **build machine**: an agent at an address, or an EC2 instance started for each build. [Apps](./apps) can run a build's image by name and version, and deploy again each time it builds.

## Creating a build

**Builds → New build** is one page of three steps. Each step folds into a line once it is done, and you can open it again with **Change**:

1. **Repository**: search your repositories or paste any address (`https://…`, `git@…`, or `http://` on your own network), then its branch. The Dockerfiles on that branch are offered, and you pick one (or write its path when none is found). The name fills in from the repository. **Build context**, folded, is the folder sent to Docker: `.` (the repository's top) unless you change it.
2. **Runs on**: a connected server, a [build machine](#build-machines), or Core's own host (admins only, when its server is not connected). Admins see a link to **Settings › Build machines** here.
3. **Image**: its name (from the build's), and, folded, the **Registry** it is pushed to with its account and an organisation, and **Versions**: where the count starts, **Count up each build**, and which tags each build gets. **Build it now** is on by default.

**The new build** stands beside the steps: every choice (each opens its step), the `docker build` command it comes to, and what is still needed. The last button says what happens: **Create and build**, or **Create without building** when **Build it now** is off. Pressed while something is missing, it opens the step that needs it and says what is missing there. The build then runs in place of the steps, with its log, and its page opens when it is done. If the build fails, the build is still made: **Build again**, or open it and fix it there.

A link to `/builds/new?repo=acme/api` opens New build with that repository chosen.

Admins find **Build machines** beside **New build** on the Builds list: it opens [Settings › Build machines](#build-machines).

::: code-group

```yaml [YAML]
kind: Build
name: api-image
config:
  server: web-1
  repo: acme/api
  branch: main
  build_path: .
  dockerfile_path: Dockerfile
  image_name: acme/api
  registries:
    - { domain: ghcr.io, account: acme-bot }
  build_args: NODE_ENV=production
```

```sh [CLI]
vigil run RunBuild api-image
```

:::

## The build's page

A build's page has five tabs:

- **Overview**: what is wrong, if anything (open alerts, or a last build that failed), its last five versions, and the last build with its log; beside them **How it builds** (where it runs, the image, its tags, the next version, where it is pushed, what starts a build; **Change** opens Settings) and **Where it runs** (the apps that run its image, or **Deploy it** when none does).
- **Dockerfile**: the Dockerfile in an editor, beside its build context and its build arguments. A Dockerfile written here is saved with **Save**; one in a repository is committed with **Commit** and a commit message (if the push is refused, the save bar says why, in the git host's words); one on the server is written there with **Write to host**. Once it has built, **Compare with the last build** shows what changed since.
- **Versions**: every version, newest first, with when it was built, its size, how long it took, its commit (hover to read it whole, press to copy it) and who started it. The latest one shows the tags its build pushed. Each version has its own **Deploy**.
- **Runs**: how its builds go, then every build with its log.
- **Settings**: everything below, with one save bar.

In the header, **Build** starts a build, **Cancel** stops the one that runs, and **Deploy** (once it has built) deploys the latest version: to an app that already runs this build's image, or **A new app of this version…**. **More** has **Reload the Dockerfile**, which reads it again from its repository or server. When the repository has moved past the commit it built, a note under the header says so, with **Build it**.

Someone with View on a build sees all of this, with the settings and the Dockerfile shown as values and no **Build** button.

### Sources

- **A repository**: `repo`, `branch`, and the build context (`build_path`) and Dockerfile (`dockerfile_path`) inside it. Private repositories need a git account or the [GitHub App](./github-app). The repository is part of the build: there is nothing else to set up first.
- **A Dockerfile written in the app** (`dockerfile`), with no repository.
- **Files already on the server it runs on** (`files_on_host`): `build_path` is a folder there. This needs a server in **Runs on**, not a build machine.

## Runs on {#runs-on}

**Runs on**, in the build's settings, is where `docker build` runs. Pick one of:

| Runs on | YAML | |
|---|---|---|
| One of your servers | `server: web-1` | the server's agent builds; it must be connected when the build starts |
| A build machine | `build_machine: aws-large` | one of [Settings › Build machines](#build-machines), by its name |
| Core's own host | neither | for builds an admin set up only |

A build names a server or a build machine, never both: a save with both is refused ("A build can run on a server or on a build machine, not both"). With neither, a build someone other than an admin set up is refused when it runs, with "Pick where it runs (a server or a build machine)".

```yaml
kind: Build
name: api-image-arm
config:
  build_machine: aws-large
  repo: acme/api
  branch: main
  image_name: acme/api
```

A server is named as everywhere in a blueprint file (`server`); a build machine by its name (`build_machine`).

## Versions and tags

Each build has a version, `major.minor.patch`. With **Count up each build** (`bump_version`, on by default) each build raises the patch number. Every build is tagged with:

| Tag | Setting | Example |
|---|---|---|
| `latest` | **Tag latest** (`tag_latest`) | `acme/api:latest` |
| the version, and its major and minor | **Tag the version** (`tag_version`) | `acme/api:1.4.2`, `acme/api:1.4`, `acme/api:1` |
| the commit | **Tag the commit** (`tag_commit`) | `acme/api:3f9c2a1` |
| one of your own, also added to the others as a suffix | **Extra image tag** (`image_tag`) | `acme/api:edge`, `acme/api:1.4.2-edge`, `acme/api:latest-edge` |

With none of these, a build is still tagged `latest`.

In **New build**, **Tags** and the command preview use the same choices. For version `1.4.2`, selecting only **Version tags** gives `1.4.2`, `1.4` and `1`. Selecting only **The latest tag** gives just `latest`, even though the build still has a version number. **Commit tag** shows the first seven characters of the inspected commit, or `<commit>` when the hash is unknown. The actual tag follows the commit at build time. Clearing every box shows the `latest` fallback before you create the build.

The **Versions** tab on the build's page lists every version with its image size, how long it took and its commit. A version's **Deploy** menu deploys it to an image app that runs this build, or **A new app of this version…** opens a new image app of exactly it.

## Registries

`registries` lists where each build is pushed: a registry's domain, the [registry account](/security/secrets#git-and-registry-accounts) to push with, and an organisation to push under instead of the account. A build can push to several.

When an app [follows the build](./apps#one-image) (`redeploy_after_build`), each build redeploys it. If the app is still busy with the redeploy of an earlier build, it is deployed once more when that is done, at the build's latest version.

## Building

**Build** (`RunBuild`) clones the source where the build runs, runs the **Before the build** command (`before_build`), builds (with `docker build`, or `docker buildx build` with **Build with buildx**, `use_buildx`) and pushes. **Cancel build** (`CancelBuild`) stops it.

A `${{ secrets.NAME }}` in the **Before the build** command reaches it as an environment variable of that command, never as text in it: [Use a secret in a command](/secrets/using-secrets#use-a-secret-in-a-command).

`RunBuild` builds one build (`build`) or several: `builds` names them, or `pattern` matches their names. Each runs on its own, as a run under the one you started:

```sh
vigil run RunBuild api-image
vigil run RunBuild pattern='api-*'
```

```http
POST /api/v1/RunBuild
{ "builds": ["api-image", "worker-image"] }
```

| Setting | YAML | |
|---|---|---|
| Build args | `build_args` | `KEY=value` lines, as `--build-arg`; `${{ secrets.NAME }}` takes a value from [Secrets](/secrets/using-secrets) |
| Secret args | `secret_args` | `KEY=value` lines passed as build secrets, never kept in the image's history |
| Labels | `labels` | `KEY=value` lines |
| Extra build arguments | `extra_args` | more `docker build` flags |

A build can run on a push: give it a [webhook](./webhooks) (**Build on push**) or turn on **From the GitHub App**, and choose its **When to build** (pushes, tags, releases). A build that fails raises **BuildFailed**.

## Build machines {#build-machines}

A build machine is a place to build that is not one of your servers. Admins keep them in **Settings › Build machines**: **New build machine** asks for a name, a kind and what that kind needs, and **Add machine** says what is still missing (a name, the agent's address, an AWS region). A build then picks the machine in **Runs on**.

Press a machine in the list to open it under its row: its kind, where it points, its agent key, which builds it accepts, how many builds use it, when it was last used and why it last failed, with **Try it**, **Change** and **Remove**.

Build machines are settings of Vigil, not resources: a blueprint file does not declare them, and a build in one names a machine that is already there.

| Setting | | |
|---|---|---|
| **Name** | `name` | lower case letters, digits and `-` (`aws-large`). It stays once the machine is made: builds name it |
| **Description** | `description` | a line saying what it is for: "ARM builds, 16 cores" |
| **Any build may run here** | `any_build` | off (the default): only builds an admin set up run there. On: anyone who may change a build can send it here |

A build on a machine sends it the build's git and registry tokens and the secrets the build uses, and an AWS machine is paid from Core's AWS account. That is why only admins add and change machines, and why a machine accepts only builds an admin set up until you turn on **Any build may run here**. Everyone else sees a machine's name, kind and description, to pick it.

### An agent at an address

An **agent** machine is a Vigil agent that Core dials at its address for each build (`ws://` or `wss://`). Its key is pinned at first contact, the way a server's is, unless you paste it in **Agent key** (`public_key`). **Accept a certificate that does not verify** (`insecure_tls`) lets a self-signed certificate through; the pinned key still proves the agent. One agent is one server or one build machine: a key another server holds is refused.

```json
{ "name": "arm-box", "machine": { "kind": "agent", "description": "ARM builds, 16 cores", "address": "wss://build-1.example.com:8461" } }
```

### An EC2 instance per build

An **aws** machine starts an EC2 instance for each build, waits for the agent on it to answer, builds there, and terminates the instance after the build. Core needs AWS credentials in its environment: `VIGIL_AWS_ACCESS_KEY_ID` and `VIGIL_AWS_SECRET_ACCESS_KEY` (see [Configuration](/start/configuration#core-aws-build-machines)). Without them, a build there is refused. The plain `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` are not read: Vigil's own names keep the credentials with Core, apart from what its own agent runs.

The **AMI** (`ami_id`) must be an image with Docker and the Vigil agent on it, listening on **Agent port** (`agent_port`, 8461 by default). Core reaches the agent at the instance's private address, or at its public one with **Core reaches it at its public address** (`reach_by_public_ip`); its security groups must let Core in on that port.

```json
{
  "name": "aws-large",
  "machine": {
    "kind": "aws",
    "region": "eu-west-1",
    "instance_type": "c5.2xlarge",
    "disk_gb": 40,
    "ami_id": "ami-0abc…",
    "subnet_id": "subnet-0abc…",
    "security_group_ids": ["sg-0abc…"]
  }
}
```

Core writes each instance down before it launches it. If Core stops during a build, for example for an upgrade, it terminates the instance as it stops. If Core is killed or the server loses power, it terminates the instance when it starts again.

If EC2 refuses to terminate the instance, a **Build machine left running** alert (`BuildMachineLeftRunning`, Critical) opens on the build, naming the instance and its region, so you can terminate it in the EC2 console before it costs more. Core tries again every five minutes, and the alert resolves once the instance is gone.

### Trying and removing a machine

**Try it** (`TestBuildMachine`) checks a machine without building: an agent machine is dialled (and its key pinned, the first time), and for an aws machine EC2 is asked whether it takes Core's credentials. When it does not answer, the button says **No answer**, the row says **Failed last time**, and **Why it failed** gives the reason, for example "Could not reach the agent at ws://build-1.example.com:8461" or "Core has no AWS credentials in its environment". The list shows each machine's builds and when it was last used.

**Remove** asks first, and says how many builds still run there. **Remove machine** (`DeleteBuildMachine`) is refused while a build runs on it: pick another place in **Runs on** for those builds first. Nothing on the machine itself changes.

Every field is in [Build machine settings](/reference/resources#build-machine); the calls (`ListBuildMachines`, `CreateBuildMachine`, `UpdateBuildMachine`, `DeleteBuildMachine`, `TestBuildMachine`) are in the [API reference](/reference/api/deploying#build-machines).

## The git cache {#git-cache}

Your servers keep clones of the repositories of apps, builds and blueprints in a cache, so the next read of a repository is quick. **Clear the cache** in **Settings › Core** (`ClearGitCache`, "Clear the git cache"; admins) removes them on every connected server; the next read clones again, and nothing deployed changes.

## Related

- [Apps › One image](./apps#one-image)
- [Build configuration](/reference/resources#build)
- [API: builds](/reference/api/deploying#builds) and [build machines](/reference/api/deploying#build-machines)
