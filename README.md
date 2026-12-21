<h1 align="center">
  <img src=".github/assets/vigil.svg" width="100%" alt="Vigil">
</h1>

<p align="center"><strong>A self-hosted control plane for your Docker fleet</strong><br>
  Build from Git, deploy across servers, automate workflows and monitor every release.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#explore-vigil">Tour</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="CHANGELOG.md">Releases</a>
</p>

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/site/public/shots/app-dark.jpg">
  <img src="docs/site/public/shots/app-light.jpg" width="100%" alt="A running app in Vigil showing service health, CPU and memory use, live logs and the Redeploy button.">
</picture>
</p>

Follow a change from commit to production. Review approvals, manage secrets by environment
and trace an alert back to the deployment and its logs. If a release fails its health checks, Vigil can
restore the previous version automatically.

Start with one Docker host. **Core** serves the web app, API and built-in docs.
Core manages that host directly. To add another, open **Servers → Connect a server** and run the
agent command on the new host.

## Quick start

Start on a Linux host with Docker Engine 28 or later and a Compose plugin that supports `up --wait`.
For older engines, Podman or a custom setup, see [Installation](docs/site/start/installation.md).

> [!IMPORTANT]
> Core has access to the Docker socket. Treat a Vigil administrator account like root access to the host.
> The default setup binds the web app to the host's loopback interface.

### 1. Start Core

Build from the default branch to try Vigil before the first image release. Run these commands on the Docker host.

```sh
git clone https://github.com/mako-code/vigil.git
cd vigil
version=$(awk -F'"' '/^  "version":/ {print $4; exit}' package.json)
docker build --target core --build-arg VERSION="$version" -t vigil-core .
echo 'VIGIL_IMAGE=vigil-core' > .env
docker compose up -d --wait
```

Compose reads `.env` on each restart. The version argument keeps the embedded agent in sync with Core.

<details>
<summary><strong>Install a published image instead</strong></summary>

Check [GitHub Releases](https://github.com/mako-code/vigil/releases) for an available version.
Once 1.1.0 is listed, [verify the image signature](#verify-a-release), then run these commands in an empty directory.

```sh
curl -fsSLo compose.yaml https://raw.githubusercontent.com/mako-code/vigil/v1.1.0/compose.yaml
echo 'VIGIL_IMAGE=ghcr.io/mako-code/vigil-core:1.1.0' > .env
docker compose up -d --wait
```

</details>

### 2. Sign in

Wait for Compose to report that Core is healthy, then read the initial password on the Docker host.
If startup fails, check `docker compose logs vigil`. The password file disappears after you choose a new password.

```sh
docker compose exec vigil cat /var/lib/vigil/initial-admin-password
```

<details>
<summary><strong>Running Vigil on a remote server?</strong></summary>

Replace <code>user@host</code> with your SSH destination. Open a tunnel from your computer and keep it running while you sign in.

```sh
ssh -N -L 8460:127.0.0.1:8460 user@host
```

</details>

Open [localhost:8460](http://localhost:8460), sign in as **admin** and choose a new password.
For ongoing remote access, configure [HTTPS](docs/site/start/installation.md#behind-a-reverse-proxy)
or [Tailscale](compose.tailscale.yaml).

### 3. Deploy your first app

Choose **Deploy an app** on the dashboard. To try a small example, choose **Write a compose file** and press **Continue**.
Replace the example with this service, which prints a message every minute.

```yaml
services:
  hello:
    image: busybox:1.37
    command: ["sh", "-c", "while true; do echo 'Hello from Vigil'; sleep 60; done"]
```

Name the app `hello-vigil`, keep the local server selected and continue past the environment step.
Leave **Deploy now** on. After the deployment finishes, open **Logs** and look for `Hello from Vigil`.

[Walk through your first deployment](docs/site/start/first-steps.md) · [Preview an import](docs/site/operations/import.md)

## Explore Vigil

| I want to… | Start here |
| --- | --- |
| Ship a change | [Build an image](docs/site/deploying/builds.md), [deploy an app](docs/site/deploying/apps.md) or [set up rollback](docs/site/deploying/deploy-safety.md). |
| Find out what broke | [Investigate an alert](docs/site/observability/alerts.md), [search activity](docs/site/observability/activity.md) and [follow the logs](docs/site/observability/logs.md). |
| Manage a fleet | [Connect servers](docs/site/fleet/connecting.md), [inspect containers](docs/site/fleet/docker.md) or [manage a Swarm](docs/site/fleet/swarm.md). |
| Automate a task | [Create a workflow](docs/site/automation/workflows.md) or [declare your setup in YAML](docs/site/automation/blueprints.md). |
| Control access | [Assign permissions](docs/site/security/permissions.md), [require approval](docs/site/security/approvals.md) and [manage secrets](docs/site/secrets/in-the-app.md). |

<details>
<summary><strong>See inside Vigil</strong> · Server overview, alerts and workflows</summary>

### Server overview

Check which containers are running and how much CPU and memory they use.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/site/public/shots/server-dark.jpg">
  <img src="docs/site/public/shots/server-light.jpg" alt="Server overview with containers, health, resource usage and recent connections.">
</picture>

### Alerts

See what needs attention and which resources have triggered repeated alerts.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/site/public/shots/alerts-dark.jpg">
  <img src="docs/site/public/shots/alerts-light.jpg" alt="Open alerts with severity filters alongside the two-week alert history.">
</picture>

### Workflows

Follow a run step by step and inspect the result of each task.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/site/public/shots/workflow-dark.jpg">
  <img src="docs/site/public/shots/workflow-light.jpg" alt="A completed workflow with three successful steps and its latest run.">
</picture>

</details>

## Documentation

Every installation serves the docs for its version at **`/docs`** on Core.

- **Install and configure** · [Installation](docs/site/start/installation.md) · [Configuration](docs/site/start/configuration.md) · [Hardening](docs/site/security/hardening.md)
- **Integrate** · [API reference](docs/site/reference/api/index.md) · [CLI](docs/site/reference/cli.md) · [MCP tools](docs/site/ai/mcp-tools.md)
- **Maintain** · [Backups](docs/site/operations/backups.md) · [Upgrading](docs/site/operations/upgrading.md) · [Version changes](CHANGELOG.md)

## Verify a release

Published Core, agent and CLI images support Linux on amd64 and arm64. Each includes a software
bill of materials and build provenance. Use [Vigil's public key](cosign.pub) with cosign to verify
the image or download before running it.

<details>
<summary><strong>Show verification commands</strong></summary>

Run these from the directory containing <code>cosign.pub</code>. Replace the example version with the
published release you're checking.

```sh
version=1.1.0
cosign verify --key cosign.pub --insecure-ignore-tlog=true "ghcr.io/mako-code/vigil-core:$version"
```

For a standalone CLI or agent, download the matching <code>.sigstore.json</code> bundle alongside the file.

```sh
file=vigil-1.1.0.mjs
cosign verify-blob --key cosign.pub --insecure-ignore-tlog=true --bundle "$file.sigstore.json" "$file"
```

</details>

## Contributing

[Report a bug or suggest a feature](CONTRIBUTING.md) · [Set up a development environment](docs/site/prologue/contributing.md#running-it) · [Code of conduct](CODE_OF_CONDUCT.md)

## Security

**Found a vulnerability?** [Report it privately](SECURITY.md). Keep sensitive details out of public issues and pull requests.

## Licence

Vigil uses the [MIT licence](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for bundled software.

Built with [Etro](https://etro.mako-code.dev). The files in `packages/web/src/etro/` are covered separately by the
[Etro Attribution License 1.0](packages/web/src/etro/LICENSE), which requires the “Built with Etro” credit.
