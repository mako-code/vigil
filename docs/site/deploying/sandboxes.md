---
title: Sandboxes
---

# Sandboxes

A **sandbox** is a microVM: any OCI image (alpine, python, node, ubuntu or your own) booted as a small Linux of its own, with its own kernel, in about a second. Use one to run code you do not trust, try a tool without touching the host, or give an experiment a machine of its own. Vigil makes, runs and removes them through [microsandbox](https://github.com/superradcompany/microsandbox) on any server whose agent has its `msb` command.

## Requirements

- **Linux with `/dev/kvm`** (in a virtual machine, nested virtualization turned on), or **a Mac with Apple Silicon**.
- **msb** on the server. Vigil's images carry msb and its kernel already; run the agent (or Core, for its own host) with the KVM device, and keep `MSB_HOME` (`/var/lib/microsandbox`) in a volume so sandboxes outlive the container. The agent of [Connecting a server](/fleet/connecting), with the two lines added:

```sh
docker run -d --name vigil-agent --restart unless-stopped \
  --device /dev/kvm \
  -v vigil-msb:/var/lib/microsandbox \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v /proc:/host/proc:ro \
  -v /etc/vigil:/etc/vigil \
  -e VIGIL_CORE_ADDRESS=wss://vigil.example.com \
  -e VIGIL_ONBOARDING_KEY=… \
  -e VIGIL_CONNECT_AS=web-1 \
  -e VIGIL_CORE_PUBLIC_KEYS=… \
  -e VIGIL_PROC_DIR=/host/proc -e VIGIL_PORT=0 \
  ghcr.io/mako-code/vigil-agent:1.1.2
```

On a host without the images, install msb (`curl -fsSL https://install.microsandbox.dev | sh`); the agent finds it through `VIGIL_MSB_BIN`, then `PATH`, then `~/.microsandbox/bin/msb`.

### On a Mac with Core in a container

Docker on a Mac runs in a Linux virtual machine without KVM, so Core's own server there cannot run sandboxes, and **New sandbox** says so when you pick it. Run an agent on the Mac itself instead: Apple Silicon boots sandboxes with Hypervisor.framework.

1. Install msb on the Mac: `curl -fsSL https://install.microsandbox.dev | sh`.
2. In a clone of Vigil's repository, install the agent as a launchd agent, listening on the Mac's loopback and trusting only your Core (on **Settings › Core**, copying the key fingerprint copies the whole key):

   ```sh
   node scripts/mac-agent.mjs install --core-key MCowBQYDK2VwAyEA… --docker off --ref release --auto
   ```

   It puts the agent in `~/.vigil-mac-agent` (the commit it was built from and the binary, keys, `agent.log`), listens on `127.0.0.1:8122`, and finds msb in `~/.local/bin` or `~/.microsandbox/bin`. launchd starts it at login and restarts it when it stops. `--docker off` keeps it away from the Mac's Docker: Core's own server already manages that engine.

   `--ref release` makes it run the newest released version (the highest `vX.Y.Z` tag; a release candidate does not count), the one your Core runs. `--auto` keeps it current: every hour it checks the clone for a newer release, and when there is one it builds the new code beside the running agent, starts it once on a spare port, then swaps it in and restarts the agent. When the restarted agent does not answer, the one before comes back. Without `--ref`, it follows the clone's `main`, which holds changes no release has yet (`set ref=main` later does the same).

   The hourly update runs whatever the clone holds, as you, so it only goes forward on the main line: the new commit must contain the one the agent runs, and with `ref=release` a tag counts once its commit is on `main` (`set main=<branch>` for another name). A tag made on a branch of work, an older commit or a rewritten history stops it, with the reason in `~/.vigil-mac-agent/update.log`:

   ```txt
   The newest v* tag is at 3f9c2a71d0, which is not on main: a tag is a release once its commit is merged there. Nothing changed. (update --ref <tag> takes it by hand.)
   ```

   The agent is built on the Mac from the commit (Go as its `agent/go.mod` asks, `brew install go`; no other Go is fetched), its modules checked against the commit's own `go.sum`, into a fresh folder; launchd runs that one binary. `~/.vigil-mac-agent` is readable by you alone. Keep the clone itself yours: whoever can commit to it and move `main` decides what the agent runs within the hour.

   | Command | What it does |
   |---|---|
   | `node scripts/mac-agent.mjs status` | the commit it runs, whether it answers, and how it is updated |
   | `node scripts/mac-agent.mjs update` | update now (`--ref v1.0.0` for a tag or an older commit, your own decision; `--force` to rebuild the same commit, or to take a ref the hourly update refused) |
   | `node scripts/mac-agent.mjs set docker=off port=8122 ref=main` | change a setting; the agent restarts with it |
   | `node scripts/mac-agent.mjs auto on` or `auto off` | the hourly update |
   | `node scripts/mac-agent.mjs uninstall` | stop it and remove the launchd jobs (its files stay) |

   To run it by hand instead, with the release's `vigil-agent-<version>-darwin-arm64` (or `npm run agent:go` in the checkout): `VIGIL_PORT=8122 VIGIL_BIND=127.0.0.1 VIGIL_CORE_PUBLIC_KEYS=MCowBQYDK2VwAyEA… VIGIL_DOCKER=off VIGIL_MSB_BIN=$HOME/.local/bin/msb vigil-agent`.
3. Add a server in Vigil with the address `ws://host.docker.internal:8122`: Core's container reaches the Mac's loopback at that name. Its **Sandboxes** tab then says "microsandbox … runs here" with Hypervisor.framework.

With Docker off, the Mac's server says **Docker off** and shows what it has: its usage, processes, terminal and sandboxes. Its containers stay on Core's own server, listed once. Without `VIGIL_DOCKER=off`, the agent would also drive the Mac's Docker, and both servers would list the same containers. See [An agent without Docker](/fleet/connecting#without-docker).

Open **Apps › Sandboxes** to see where you can run a sandbox. Each server also has a **Sandboxes** tab, even before you create one. It shows the msb version, the hypervisor and the results of `msb doctor`. If a server is missing KVM, for example, the tab explains what you need to set up.

## The Sandboxes page

**Sandboxes** (under Apps in the sidebar) is where you see and start them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/sandboxes-dark.jpg">
  <img src="../public/shots/sandboxes-light.jpg" alt="The Sandboxes page: the table of sandboxes, today's runs under it, then what the running ones use and a quick boot">
</picture>

With no sandbox yet, the page says what a sandbox is and offers three things:

- **Boot one now**: pick **Alpine**, **Python**, **Node.js** or **Ubuntu**, then **Boot Alpine on local** (the button names the image and the server) creates the sandbox at the Small size (1 vCPU, 512 MiB, a 4 GiB disk), with the public internet and no ports, boots it, and opens its page while it boots. With more than one server that can run sandboxes, you choose the server too. **More settings** opens **New sandbox** with the same image and server chosen, on its size step. **Any image** opens **New sandbox** to name one.
- **Where sandboxes run**: every server you may put a sandbox on, **Ready** with its msb version, its platform and how many sandboxes it holds, or why it cannot run them in plain words. A server that is connected but has no working microsandbox shows the line that installs it, which you copy with a press, and **Check again** asks the server afresh.
- **Latest runs**: the last runs on sandboxes, those of sandboxes since deleted included.

With sandboxes, the page is a table: each sandbox's name and image, its state, its server, its size, its published ports (`8000 → 8000`, then how many more), its recent runs and when it was last deployed. The filter bar finds one by name, image or server and narrows to **Running**, **Stopped** or **Failed** (each shows once a sandbox is in it); rows can be shown as cards instead. Pick rows to **Start**, **Stop**, **Restart** or **Destroy** them together, or add tags; Stop and Destroy ask first. A row's **⋯** menu has the same actions for one sandbox, as its page has them (**Stop** in **Start**'s place while it is up), and **Open a terminal** for those with the **Terminal** permission, while it runs.

Beside the table (under it in a window narrower than 1600 pixels): **Usage** (how many run, and the vCPUs and memory the running ones take, in total and per server), **Boot another** (the same quick boot, as two choices), **Where sandboxes run**, the open alerts on sandboxes when there are any, and the latest runs. Under the table: today's runs, the failed ones and how long a run usually takes.

## Creating a sandbox

To use your own image, choose **Any image** and enter an OCI reference such as `ghcr.io/org/app:tag`.
The presets point to upstream images. Vigil ships the sandbox runtime in Core and the agent.
The selected server pulls the guest image on first use.

**Sandboxes → New sandbox** picks a server, an image and a size, then a name, and **Create and boot** creates it and boots it (turn **Boot now** off to create it and boot it later). The steps are one page: each folds into a line once it is done, and pressing a folded step opens it again. Only servers that can run sandboxes can be chosen; the others say why. **The new sandbox**, beside the steps, shows what it will be and what it still needs, and pressing a line there opens its step. Its command, ports and internet access wait under **Command, ports and internet access** in the last step: a sandbox with none of them boots idle, waiting for commands and shells. While it boots, its log shows in place of the steps, and its page opens when it is up.

::: code-group

```yaml [YAML]
kind: Sandbox
name: scratch
config:
  server: local
  image: python:3.12
  cpus: 2
  memory_mib: 1024
  environment: API_TOKEN=${{ secrets.SCRATCH_TOKEN }}
  ports: "8000:8000"
  idle_timeout_minutes: 60
  network:
    enabled: false
    allow: [pypi.org, "*.pythonhosted.org"]     # a value that starts with * needs its quotes
```

```sh [CLI]
vigil run DeploySandbox scratch
vigil run RunSandboxCommand scratch command="python -c 'print(42)'"
```

:::

| Setting | YAML | |
|---|---|---|
| Image | `image` | any OCI image (`alpine` by default) |
| Name in msb | `sandbox_name` | the name msb knows it by; empty uses the sandbox's name |
| Size | `cpus`, `memory_mib`, `root_disk_mib` | 1 CPU, 512 MiB and a 4 GiB disk by default |
| Environment | `environment` | `KEY=value` lines; `${{ secrets.NAME }}` takes a value from [Secrets](/secrets/using-secrets) |
| Ports | `ports` | `host:guest` lines, on `127.0.0.1` unless you write `0.0.0.0:` first |
| Mounts | `mounts` | a host path or volume, the guest path, then `:ro` for read only |
| Network | `network` | outbound on or off, with allow and deny rules |
| Command | `command` | runs as its main process; empty boots it idle, for commands and shells |
| Working directory | `workdir` | where commands run |
| Timeouts | `idle_timeout_minutes`, `max_duration_minutes` | stop it when idle, or after a time; 0 never |
| Labels | `labels` | `KEY=value` lines |

### The network

On, a sandbox reaches the public internet, with private ranges and the host blocked; **deny** takes destinations away. Off, it reaches nothing but what **allow** lists (`example.com`, `*.example.com`, an address or a CIDR), with DNS allowed for them.

## Using a sandbox

A sandbox's page has seven tabs:

| Tab | What it shows |
|---|---|
| Overview | while it runs, its load in one row: CPU as a share of its vCPUs and memory of its limit (each with its last two minutes, read every 2 seconds), its network in and out, its root disk and what was written to it, and how long it has been up. Then **How to reach it**: its ports (one bound to every address is a link) and its own links, and **Latest output**: the last lines it printed, read again every 10 seconds while it runs (the **Logs** permission). Beside them, **The microVM** (its disk, network, command, working folder, when it stops by itself, mounts, runtime; **Change** opens Settings) and its recent runs. Its open alerts, and its server's, come first. |
| Logs | what it prints as it happens, every command and shell session included (the **Logs** permission) |
| Terminal | a shell in it (`msb exec -t`) that ends when you leave the tab; msb keeps a transcript, what you type included (the **Terminal** permission) |
| Run | one command, run with `sh -c` inside it with its environment, in a working folder and with a time limit you choose; its output streams under it (Operate and the **Terminal** permission) |
| Runs | how its runs go (how many, how many failed, how long they usually take) and every run with its log |
| Inspect | what msb records of it, secret values hidden (the **Inspect** permission) |
| Settings | everything in the table above |

Its header says its size, server, image, its name in msb and when it was last deployed. On a phone, **Start** or **Stop** and **Restart** are in its **⋮** menu, beside **Redeploy**. Under the header, Vigil says when its server cannot run sandboxes, and when its settings name another server or name than it runs as, with **Boot now** to move it.

| Execution | Button | |
|---|---|---|
| `DeploySandbox` | Deploy (Redeploy once deployed) | makes it again from its settings |
| `StartSandbox`, `StopSandbox`, `RestartSandbox` | Start, Stop, Restart | Stop asks first |
| `RunSandboxCommand` | Run, on the Run tab | one command; its output is kept in the run |
| `DestroySandbox` | More › Destroy | asks first; removes the microVM and its disk, keeps mounted folders and volumes |

Someone who may only look at a sandbox (View) sees all of it, with its settings as values and none of the buttons.

A sandbox that stops, crashes or vanishes without Vigil asking raises **SandboxStopped** (Critical for a crash).

## Secrets in a sandbox

`${{ secrets.NAME }}` secrets reach msb in a file only its user can read, never on its command line, and never come back: logs, inspect and command output have them hidden. In the sandbox's **Command** a secret is a variable the command reads (`VIGIL_SECRET_NAME`, set at the head of the script the command goes in as), never text in it: [Use a secret in a command](/secrets/using-secrets#use-a-secret-in-a-command). Labels, ports, mounts, the working directory and the image refuse a secret.

## Sandboxes Vigil did not make

A server's **Sandboxes** tab lists every sandbox microsandbox has there, ones created by hand included. Those are unmanaged: listed, never touched.

## Related

- [Sandbox configuration](/reference/resources#sandbox)
- [API: sandboxes](/reference/api/deploying#sandboxes)
