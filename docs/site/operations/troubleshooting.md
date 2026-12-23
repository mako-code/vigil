---
title: Troubleshooting
---

# Troubleshooting

Vigil tries to say what went wrong in plain words, where it went wrong, and what to do. This page collects the messages you are most likely to meet, grouped by where you meet them, with what each means and the fix. When a run fails, its log in the resource's **Runs** tab is the first place to look: the stage that failed is marked, with the command and its output.

## Signing in

| Message | Means | Do |
|---|---|---|
| That username and password do not match | | check both; usernames are case-sensitive |
| Too many attempts. Try again in 900 s | five wrong passwords for this account from your address within 15 minutes, twenty wrong sign-ins from your address whatever the account, or a hundred wrong passwords for this account from many addresses (the [security policy's lockout](/security/policies#lockout)) | wait, or ask an admin to **Unlock** the account; each lock that follows doubles, up to a day. A passkey or single sign-on still signs in. If everyone sees it at once, Core is behind a proxy it does not trust: **Settings › Diagnostics** and Core's log name its address, to be set in [`VIGIL_TRUSTED_PROXIES`](/start/installation#behind-a-reverse-proxy) |
| This account is not enabled yet. Ask an admin. | the account waits for an admin (a first sign-up or sign-in through a provider), or was turned off | an admin approves it, or turns it on, in **Settings › Users** |
| Sign-ups are closed. Ask an admin for an account. | sign-up is turned off | an admin adds you |
| Password sign-in is turned off: sign in through a provider | an admin turned it off in **Settings › Sign-in** | sign in with the provider's button; if the provider is down, [turn it back on from Core's host](/security/sso#locked-out) |
| This account's credentials are locked | the account is in `VIGIL_LOCKED_LOGINS` | its password cannot be changed here |
| Vigil cannot check your authenticator app or recovery codes | a backup was restored without the `keys/` folder they were made with | an admin resets your two-step sign-in in **Settings › Users**, or on Core's host: `docker exec -it vigil vigil reset-two-step ada`. See [Without the old vault key](/operations/backups#without-the-vault-key) |
| Choose your password | the first sign-in of `admin` with the password Core made | choose one; the password file is deleted then |

Forgot the only admin's password? Reset it from Core's host: see [Users › Locked out](/security/users#locked-out). Lost the only admin's security key or phone, with no recovery code left? Reset their two-step sign-in from Core's host: see [Locked out of your second step](/security/users#reset-two-step).

## Permissions

| Message | Do |
|---|---|
| You need Operate on this app | ask for a grant on it, or its type; see [Permissions](/security/permissions) |
| You need View and Logs on this server | **Logs** is a specific permission no level gives |
| Only admins can do this | |
| You may not create builds | an admin lets you **create builds** (or servers) |
| Changes from the web app are turned off on this Core | `VIGIL_READ_ONLY_UI` is on: use an API key, or ask an admin |
| The person who last saved web can no longer run it. Save it again to take it over. | a webhook, schedule or auto update runs as the last saver, whose access is gone: save it again |
| … This workflow ran as the service user Workflows, which is not an admin … | a workflow's script running on its own called something **Workflows** may not do: give it more in Settings › Users, or run the workflow by hand |
| Unlock secrets with the secrets password first | a new vault key needs the same proof as seeing secrets: **Show secrets** first, then try again |

## Deploying

| Message | Means | Do |
|---|---|---|
| DB_PASSWORD is not defined, so nothing was deployed | the config uses `${{ secrets.DB_PASSWORD }}` and no such secret exists | make it in **Secrets** (in the sidebar), in the environment the app uses or as a base value |
| The value of /WEB_PW does not open: the vault key that sealed it is not here | a backup was restored without its vault key, or `keys/` was lost | enter the value again in **Secrets**; **Settings › Diagnostics** lists every one. With the old key at hand, see [Without the old vault key](/operations/backups#without-the-vault-key) |
| Port 8080 is already in use on web-1 (app could not start) | another container or process holds the port | change the published port, or stop what holds it |
| The image acme/app:1.4 could not be pulled on web-1: it does not exist, or its registry wants a sign-in | | check the name and tag; add a registry account for a private registry |
| The image nginx:9.99 does not exist in its registry (no such tag) | | fix the tag |
| The registry of ghcr.io/acme/app:1.4 cannot be reached on web-1 | the server cannot reach the registry | check the server's DNS, network and proxy |
| compose.yaml line 12: did not find expected key | the compose file is not valid YAML | fix the line it names |
| web-1 is out of disk space | | prune images and volumes, or grow the disk |
| A container named web-app-1 already exists on web-1 | a container from elsewhere has the name | remove it, or set another project or container name |
| App web is deploying | another deploy, stop or restart is running on it | wait for it, or cancel it |
| Files on host need a run directory | **Files on host** is on with no folder | give the folder |
| "/srv/app" is not under an allowed path (VIGIL_ALLOWED_PATHS) | the agent limits where apps may live | use an allowed folder, or widen the agent's list |
| Verify: app restarting | a service crashed after it started | read its logs on the Logs tab; see [Verify and roll back](/deploying/deploy-safety) |
| … has 2 critical vulnerabilities with fixes …; the update was not applied | a [vulnerability policy](/security/scans#policies) held the update up; what runs keeps running | **Deploy anyway** once, ignore the findings, or change the policy |

## Servers and agents

| Message | Means | Do |
|---|---|---|
| Nothing answers at 10.0.0.5:8461 | Core dialled an inbound agent and nothing was listening | is the agent running, port 8461 open to Core? |
| No answer in time | the address answers nothing (a firewall dropping packets) | open the port to Core |
| No address is known for web-1.internal | DNS cannot resolve the name | fix the address or DNS |
| web-1 expects a different key; use a privileged onboarding key to replace it | the agent was reinstalled and has a new key | see [Connecting a server](/fleet/connecting#when-a-server-will-not-connect) |
| The onboarding key has expired | | make a new one in **Settings › Onboarding keys** |
| Refusing to listen: no Core key is pinned (the agent's own log) | an inbound agent with no `VIGIL_CORE_PUBLIC_KEYS` | give it Core's key from Settings › Core |
| web-1 is not connected | the server is unreachable | Settings › Diagnostics shows its connection |

**Settings › Diagnostics** shows each server's connection, engine and versions, and whether Core reaches the outside addresses it needs (git hosts, registries).

- **The checks**, the worst first: each server's connection, its agent, its engine and Docker Compose, the engine's own
  warnings, and (for admins) Core's reach to github.com, docker.io and the git hosts and registries it has accounts for. Each
  says **Passed**, **To look at**, **Failed** or **Skipped**, what it found, and, when it did not pass, what to do:
  "Core reaches web-1 · Nothing answers at 10.0.0.5:8461 → Check that the agent on web-1 runs and that it and Core can
  reach each other." A git host or registry at a link-local or cloud metadata address is not asked: its check fails
  with "169.254.169.254 is a link-local address, where cloud metadata answers: Vigil sends nothing there".
- **Engines**: each engine's version and API, Compose, storage driver, cgroups, operating system, kernel, socket and
  agent.
- **What failed last**, beside them: the last runs that failed, across what you can read.
- **Check again** reads it all again, and asks the git hosts and registries now rather than the answer Core keeps for 30
  seconds. The page also reads again by itself when a server connects or drops.

## Webhooks

| Answer | Do |
|---|---|
| 401 | the resource has no webhook secret, or the secrets at the git host and in Vigil differ: set the resource's webhook secret (or `VIGIL_WEBHOOK_SECRET`) and the same at the git host |
| 409 This delivery was already taken | a redelivery of one Vigil already ran; send a new push |
| 200 ignored | the push was to a branch, or a tag, this resource does not take; see its **When to deploy** |
| 403 does not take signed requests from CI | turn on **A signed request from CI** in its Settings: under **When to deploy** for an app from git, under **Webhooks** for any other app |

See [Webhooks › What Vigil answers](/deploying/webhooks#what-vigil-answers).

## Core will not start

Core stops at start, saying why, rather than run with a setting it cannot honour:

| Message | Do |
|---|---|
| VIGIL_SIGN_UPS is "on": it is off or approval | choose one of the two |
| it cannot listen on VIGIL_BIND 0.0.0.0, VIGIL_PORT 8460: listen EADDRINUSE … | another program has the port: stop it, or set another `VIGIL_PORT` |
| VIGIL_METRICS_TOKEN is 12 characters: give one of at least 24 | make a longer token: `openssl rand -hex 32` |
| VIGIL_FRAME_ANCESTORS: "*" is not an origin | name each origin (`https://dash.example.com`) |
| VIGIL_VAULT_KEY must be 32 bytes, as base64 or 64 hex digits | make one: `openssl rand -base64 32` |
| keys/vault.key is not a vault key | restore `keys/` from a backup; Core never replaces it, as what it sealed would be lost |
| VIGIL_SECRET_X and VIGIL_SECRET_X_FILE are both set: set only one of them | keep one |
| VIGIL_INIT_ADMIN_PASSWORD_FILE names /run/secrets/x, which cannot be read (ENOENT) | mount the file, or fix the path |

## Core does not use a setting

A number, a time, a timezone, a proxy, an origin or a public address Core cannot use does not stop it. Core goes by the default, or the nearest value the setting takes, and says so once in its log at start and in **Settings › Diagnostics**. Correct the value where Core's environment is set, then restart Core.

| In the log | Do |
|---|---|
| VIGIL_SESSION_IDLE_S: "half an hour" is not a time in seconds of at least 0 (as 43200, or with a unit: 90s, 30m, 12h, 7d). 43200 is used | write the time as the message shows: `30m` |
| VIGIL_TIMEZONE: "Berlin" is not a timezone (as Europe/Berlin or UTC). UTC is used | use the zone's name from the [tz database](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones) |
| VIGIL_PUBLIC_URL: "vigil.example.com" is not an http or https address (as https://vigil.example.com). http://vigil.example.com is used | write the whole address, with its `https://` (or `http://`). Until then you can sign in, and the links Vigil sends start with `http://` |
| VIGIL_TRUSTED_PROXIES: "localhost" is not an address, a range or loopback (as 172.30.84.1, 172.16.0.0/12). It is left out | name the proxy's address: see [Behind a reverse proxy](/start/installation#behind-a-reverse-proxy) |

## Sandboxes

| Message | Do |
|---|---|
| This host has no KVM | run on Linux with `/dev/kvm` (nested virtualization on in a VM), or a Mac with Apple Silicon; pass `--device /dev/kvm` to the agent's container |
| microsandbox is not installed on this host | Vigil's images carry it; elsewhere, install microsandbox, or point `VIGIL_MSB_BIN` at it |

## Still stuck

- The run's log, in the resource's **Runs** tab, has every stage's command and output.
- **Settings › Diagnostics** for a server's connection and engine.
- Core's own output: `docker logs vigil`. Each line has its time and level (`time=… level=WARN msg="…"`); set `VIGIL_LOG_LEVEL=debug` for more, and `VIGIL_LOG_FORMAT=json` for a log collector.
- An agent's: `docker logs vigil-agent` on its host.
- "Something went wrong in Core. Its log has the details under error 7f3a9c2e.": Core met an error it did not expect. Its log has one line with that id, the call and the stack: `docker logs vigil 2>&1 | grep error_id=7f3a9c2e`. Put that line in a bug report.
- "id must be text", "limit must be a number", "app is required": an API call (a script, the CLI, a workflow step) sent a parameter of the wrong type, or left one out. The [API reference](/reference/api/) lists what each call takes.
