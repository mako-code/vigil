---
title: The MCP server
---

# The MCP server

Vigil speaks the **Model Context Protocol**, so an AI client (Claude Code, Claude Desktop, or any MCP client) can look at your fleet and act on it: find what runs where, read an app's logs, explain a failed deploy, redeploy a service. It works through Vigil's own API, as the person whose API key it holds, never with more than that person's permissions, and only within the [key's scope](/security/api-keys#scope).

**Settings › AI clients** shows the server's address, creates a key for a client (**New key**) and gives you the configuration to copy for Claude Code, Claude Desktop or another client. The key you just made is filled into that configuration, and its secret is shown under it this once: copy it, then press **Done**. While the server is off, **New key** says so instead of opening.

## Make a limited key {#limited-key}

Give a client a key that can do only what it needs. **New key** opens the key dialog set to **View and operate** on **All resources**: the client can look at everything you can and deploy, start, stop and restart, but it changes no settings, makes nothing, calls nothing that is an admin's, never sees a secret and never opens a shell (a terminal, a command in a container or a sandbox: those need a Manage key). It runs no script or blueprint (those need a Manage key on all resources), and a workflow or a run on a pattern only when everything it would touch is inside the key: otherwise it is refused before anything starts, naming the first stage outside ([what a limited key may run](/security/api-keys#scope)). Choose **View only** for a client that should only look, or **Only chosen ones** to keep it to some resources and tags. **Manage** is one choice away; it is everything you can do, so keep it for a client you would trust with your own account.

From the CLI:

```sh
# look and run, on the apps tagged staging, for 30 days
vigil key make "claude, staging" --access operate --tags staging --expires 30d
```

A client is offered the tools its key can use. A **View only** key gets no tool that deploys, starts, stops, runs or changes anything; a **View and operate** key no tool that changes anything or runs a command of its own (`vigil_create_app`, `vigil_create_sandbox`, `vigil_run_in_sandbox`, `vigil_close_alert`); a **Manage** key gets every tool. `vigil_read`, `vigil_write` and `vigil_execute` are always there. `vigil_fleet_status` says whose key it is and its limit (`"as": "ada (key claude, View and operate, on all resources)"`). A call outside the key answers with an error (the result has `isError`) that names the key and its limit, which the client shows you, and starts nothing:

```txt
The API key claude, staging is limited (View and operate, on the tag staging): this app is outside it. Create a key with more access for that.
```

## Two ways to connect

| | |
|---|---|
| **Over http** | Core serves MCP at `/mcp` on its own port (Streamable HTTP). A client connects to it directly, with an API key |
| **Over stdio** | `vigil mcp` runs on your machine with the CLI's profile and relays to Core's `/mcp`, for clients that start a command |

Every request carries an API key, as `Authorization: Bearer <key>:<secret>`, or as the pair of headers `x-api-key` and `x-api-secret` (as the [HTTP API](/security/api-keys#calling-the-api-with-a-key) takes them). Create one in **Settings › AI clients** or on **Your account › API keys** (the account menu at the foot of the sidebar).

## Claude Code

Over http, with an API key:

```sh
claude mcp add --transport http vigil https://vigil.example.com/mcp \
  --header "Authorization: Bearer K-xxxxxxxx:S-xxxxxxxx"
```

`claude mcp list` shows it, and `/mcp` in a session shows its tools. Add `--scope user` to have it in every project.

Or through the CLI, which uses the profile `vigil login` saved:

```sh
claude mcp add vigil -- vigil mcp
```

## Claude Desktop and other clients

Install the [CLI](/reference/cli) on the same machine and sign in once (`vigil login https://vigil.example.com` saves a profile), then add Vigil to the client's MCP servers, in Claude Desktop's `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "vigil": {
      "command": "vigil",
      "args": ["mcp"],
      "env": { "VIGIL_PROFILE": "default" }
    }
  }
}
```

For a connection without a saved profile, replace the `vigil` entry above with the following object. Fill in the address, key ID and secret.

```json
{
  "command": "vigil",
  "args": ["mcp"],
  "env": {
    "VIGIL_URL": "https://vigil.example.com",
    "VIGIL_API_KEY": "K-…",
    "VIGIL_API_SECRET": "S-…"
  }
}
```

`vigil mcp` writes nothing but the protocol to stdout; what goes wrong is said on stderr (Claude Desktop's MCP log).

For a client that connects over http, give it `https://vigil.example.com/mcp` and the `Authorization` header above.

## Tools

Start with `vigil_fleet_status`. The task-shaped tools cover the day: find resources and read one whole, deploy, start, restart, stop and destroy an app, run a workflow, read logs (tail, since, search), list recent runs and read one, ask why a run failed, list and close alerts, inspect a container, create an app from compose text or a git address (previewed first: nothing is made until you say so), and make, use and destroy sandboxes. For anything else, `vigil_list_calls` lists every call of the [API](/reference/api/) and `vigil_read`, `vigil_write` and `vigil_execute` make it.

A [protected app](/security/approvals) is asked for, never run: a deploy through MCP answers with the approval request it made, and a person decides it in Vigil or with `vigil approvals`. No request is approved or rejected, no policy set and no break-glass window started through MCP.

Executions wait for their end by default and stream their log as progress; `wait: false` answers at once with the run's id, which `vigil_get_run` follows. A failed run's answer carries its explanation.

<!-- mcp-tools:begin -->
<!-- GENERATED by docs/site/scripts/gen.mjs from scripts/mcp-tools.mjs (packages/core/src/mcp/catalog.ts): npm run docs:gen writes it again. Do not edit. -->

| Tool | What it does | Hints |
|---|---|---|
| [`vigil_fleet_status`](/ai/mcp-tools#vigil_fleet_status) | Fleet status | read only, idempotent |
| [`vigil_list_resources`](/ai/mcp-tools#vigil_list_resources) | List or find resources | read only, idempotent |
| [`vigil_get_resource`](/ai/mcp-tools#vigil_get_resource) | A resource: state and facts | read only, idempotent |
| [`vigil_inspect_container`](/ai/mcp-tools#vigil_inspect_container) | Inspect a container | read only, idempotent |
| [`vigil_deploy`](/ai/mcp-tools#vigil_deploy) | Deploy or redeploy | changes things, idempotent |
| [`vigil_start`](/ai/mcp-tools#vigil_start) | Start | changes things, idempotent |
| [`vigil_restart`](/ai/mcp-tools#vigil_restart) | Restart | changes things |
| [`vigil_stop`](/ai/mcp-tools#vigil_stop) | Stop | changes things, **destructive**, idempotent |
| [`vigil_destroy`](/ai/mcp-tools#vigil_destroy) | Destroy containers | changes things, **destructive**, idempotent |
| [`vigil_run`](/ai/mcp-tools#vigil_run) | Run a workflow | changes things, open world |
| [`vigil_get_logs`](/ai/mcp-tools#vigil_get_logs) | Container logs | read only, idempotent |
| [`vigil_list_runs`](/ai/mcp-tools#vigil_list_runs) | Recent runs and changes | read only, idempotent |
| [`vigil_get_run`](/ai/mcp-tools#vigil_get_run) | A run and its log | read only, idempotent |
| [`vigil_explain_failure`](/ai/mcp-tools#vigil_explain_failure) | Why did the last run fail | read only, idempotent |
| [`vigil_list_alerts`](/ai/mcp-tools#vigil_list_alerts) | Open alerts | read only, idempotent |
| [`vigil_close_alert`](/ai/mcp-tools#vigil_close_alert) | Close (acknowledge) an alert | changes things, idempotent |
| [`vigil_list_secret_names`](/ai/mcp-tools#vigil_list_secret_names) | Secret names | read only, idempotent |
| [`vigil_secret_usage`](/ai/mcp-tools#vigil_secret_usage) | Where a secret is used | read only, idempotent |
| [`vigil_secret_history`](/ai/mcp-tools#vigil_secret_history) | A secret’s history | read only, idempotent |
| [`vigil_secrets_changed_since_deploy`](/ai/mcp-tools#vigil_secrets_changed_since_deploy) | Secrets changed since deploy | read only, idempotent |
| [`vigil_create_app`](/ai/mcp-tools#vigil_create_app) | Create an app | changes things, open world |
| [`vigil_create_sandbox`](/ai/mcp-tools#vigil_create_sandbox) | Create a sandbox | changes things, open world |
| [`vigil_run_in_sandbox`](/ai/mcp-tools#vigil_run_in_sandbox) | Run a command in a sandbox | changes things, open world |
| [`vigil_destroy_sandbox`](/ai/mcp-tools#vigil_destroy_sandbox) | Destroy a sandbox | changes things, **destructive**, idempotent |
| [`vigil_list_calls`](/ai/mcp-tools#vigil_list_calls) | List API calls | read only, idempotent |
| [`vigil_read`](/ai/mcp-tools#vigil_read) | Any read | read only, idempotent |
| [`vigil_write`](/ai/mcp-tools#vigil_write) | Any write | changes things, **destructive** |
| [`vigil_execute`](/ai/mcp-tools#vigil_execute) | Any execution | changes things, **destructive** |
<!-- mcp-tools:end -->

Each tool's arguments, and the resources and prompts: [MCP tools](/ai/mcp-tools).

Resources: `vigil://fleet`, `vigil://app/{name}`, `vigil://server/{name}` (state as JSON; a client can subscribe to hear when they change) and `vigil://run/{id}/log`. Prompts: `diagnose_app`, `deploy_compose_safely`, `what_changed`.

## Safety

- **Its permissions are yours, within the key's scope.** The client acts as the user whose key it holds, and can do only what both that user and the key may: what they may not read is not listed, what they may not deploy is refused. [Limit the key](#limited-key) to what the client needs, or give it a [service user](/security/api-keys#service-users) with View on what it should see and Operate only where it should act; everything it does is then recorded under that user.
- **An API key on every request.** No browser session works on `/mcp`. Without a valid key the answer is 401 with `WWW-Authenticate: Bearer`. The key and its user are read again on every call: a disabled user, a deleted or expired key stops at once, even in the middle of a session.
- **Secrets stay hidden.** A client is shown secrets masked, admin or not, and every answer is masked again with every secret value Core holds (container inspect, logs, run output). Configs show secrets and plain values as written (`${{ secrets.NAME }}`). A value never passes through a client in either direction: it can list secret names, where each is used and its history, but the calls that read, export, share or set a value are not offered. Nor are the calls that make API keys, change accounts, the secrets password or the MCP setting, restore Core's database (`RestoreCoreDatabase`) or rotate Core's keys (`RotateCoreKeys`).
- **Keys never cross MCP.** Any call whose name is about a key, the vault, encryption, a password, a recovery key, a token, revealing a value or a swarm's join command is refused, whether it reads, writes or runs: the backup key and its rotation (`ShowBackupKey`, `RotateBackupKey`, `AddBackupKey`, `UpdateBackupEncryption`), the vault key (`RotateVaultKey`), agents' keys (`RotateServerKeys`, `UpdateServerPublicKey`), onboarding keys, `GetSwarmJoinCommand`. The answer is "ShowBackupKey is not offered over MCP: do it in Vigil itself", and `vigil_list_calls` leaves them out. A call added later with such a name is refused from its first day. Six reads that only say a state stay: `GetBackupKey` and `GetVaultKeyStatus` (ids and fingerprints), `GetPushKey` (a public key), `ListApiKeys`, `ListApiKeysForServiceUser` and `ListOnboardingKeys` (names, never a secret).
- **Asked first.** Stop, destroy, and any write or execution that deletes, removes or prunes refuse unless called with `confirm: true`. When the client can ask you (MCP elicitation), Vigil asks too, and a "no" stops it. The tools' hints tell a client which only read, which remove and which can be repeated.
- **Every action is recorded.** Each write and execution is recorded in Activity with the key's user as its operator and the key's name, marked **via MCP** on the Activity page.
- **Browsers.** A request with an `Origin` header is refused (403) unless it is your public URL's origin (`VIGIL_PUBLIC_URL`) or one `VIGIL_ALLOWED_ORIGINS` lists.
- **Sessions.** A session belongs to the key that opened it: another key gets 404 for it. Idle sessions close after 30 minutes (`VIGIL_MCP_IDLE_S`). Each key keeps at most 20 open, each person 40 across all their keys, and Core 500 in all. Opening one more past a key's or a person's limit closes their own oldest; when Core holds 500, the oldest session of whoever holds the most closes. So someone with many keys never closes your sessions: a client of yours is told its session is gone only by its own limits.
- **Off.** **Accept AI clients** on **Settings › AI clients** turns the server off and on (admins). `VIGIL_MCP=false` turns `/mcp` off whatever Settings says. Off, `/mcp` answers 404 and open sessions close.

Not offered over MCP: interactive streams (a terminal, a container's exec or attach, logs followed live: a client reads logs with a tail and a since instead), the GitHub App's setup, signing in, and the calls listed above. Vigil's keys are its own, so there is no OAuth sign-in: a client sends the key as a header.

::: warning A Manage key of an admin is all of Vigil
Do not hand a client an admin's Manage key. An admin can do everything on every server, and an assistant can be talked into things by what it reads: a log line, a commit message, a web page. Give it a View and operate key, or View only, on the resources it works on.
:::

## Related

- [MCP tools](/ai/mcp-tools): every tool's arguments, the resources and the prompts
- [API keys and service users](/security/api-keys)
- [Permissions](/security/permissions)
