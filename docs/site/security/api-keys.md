---
title: API keys and service users
---

# API keys and service users

An **API key** lets a script, CI job or the CLI call Vigil's API as you, without your password or your second step. A **service user** is an account made only to hold API keys: give your CI its own, with only the access it needs, and its runs are recorded under its name instead of yours.

## Making a key

**Your account › API keys** (your account menu → **Your account**, then **API keys**) → **New key**. In the dialog, name it after where it will live ("GitHub Actions", "backup script"), choose its [access and where it reaches](#scope) (the dialog opens at **View and operate** on **All resources**; **Manage** is one choice away), and when it ends: never, in 30 days, in 90 days or in a year. Vigil shows the key and its secret once, with a button to copy the secret; **Done** puts it away for good:

```txt
Key     K-3n0Yk1q2mJ8xXg…
Secret  S-qL0d9Vbq3h7Zk2…
```

Only a hash of the secret is kept. A lost secret cannot be shown again: delete the key and make another.

```sh
vigil key make "backup script" --access view --expires 90d
vigil write CreateApiKey '{"name": "backup script", "access": "View", "expires": 1798761600000}'
```

## A key's scope {#scope}

A key can do less than you. You choose its scope when you make it, and it is fixed from then on: to change it, make a new key and revoke the old one.

**Access**

| Access | What a key with it may do |
|---|---|
| **View only** | View: lists, states, logs, runs. It starts nothing and changes nothing |
| **View and operate** | View, and run executions: deploy, start, stop, restart, run a workflow. It changes no settings, makes nothing, never opens a shell and runs no script or blueprint |
| **Manage** | Everything you can do, admin calls, secrets and shells included (the key of an admin is all of Vigil) |

**Shells are Manage only.** A terminal on a server, a shell or a command in a container (`vigil ssh`, `vigil exec`, **Terminal** on an app or container), a command in a sandbox, attaching to a container, and **Run once** with a command of your own all need a Manage key, whatever you may do yourself. Such a call is refused before anything starts, so no failed run is left behind: "The API key ci is limited (View and operate, on all resources): a shell is a Manage key's only". A View and operate key runs what Vigil already knows how to run; it never types a command of its own. A workflow step that runs a command in a sandbox needs a Manage key to run, too. A checkout step's commands are its saver's: what a run fills into them is [one plain word](/automation/workflows#checkouts), for any key and any person.

**A limited key runs nothing that reaches beyond it.** A key below Manage, or one that reaches only chosen resources, is checked against everything a run would touch before anything starts:

- **Blueprints, and workflows with a script step,** run only on a Manage key on all resources. A script is code that can call anything, and a blueprint applies a whole file of resources; neither knows where your key ends.
- **A workflow** runs only when every enabled step is one the key could run itself: each call's resource inside the key's where and allowed at its access, what a call's pattern picks right now, a checkout's server, and the steps of a workflow it starts. Otherwise the run is refused and the refusal names the first step outside. A workflow with a step that stops an app outside the key, or one that starts a workflow with a script, is refused whole; its first step does not run either. `RunWorkflow` with a `pattern` is checked for every workflow it picks.
- **A call for several** (`DeployApp` with `apps` or a `pattern`, `RunBuild` with `builds` or a `pattern`…) runs only when every resource it names, or its pattern and tags pick, is inside the key.

What you could not do yourself is not part of this check: the run goes ahead and that step fails, as it would for you.

```txt
403  The API key ci shop is limited (View and operate, on the tag shop): nightly's stage Stop staging reaches beyond it (Stop staging-web acts on the app staging-web, which is outside it). Create a key with more access for that.
```

A key never does more than you: on each resource it gets the lower of your level and its access. A View and operate key of someone who may only read an app only reads it.

**Where**

- **All resources**: everything you reach.
- **Only chosen ones**: the resources you pick, and every resource with one of the tags you pick. A resource tagged later is covered from then on. Outside them, the key sees nothing: lists leave them out, and a read, write or run is refused as if you had no access. That holds for a run you started yourself on something outside the key: the key reads its log only where it reaches. The same goes for an approval request you made: the key neither sees it nor takes it back.

A key below Manage, or one that reaches only chosen resources, is refused:

- the admin calls (users and groups, Core's settings, the secrets password, the vault, other people's keys), even when its person is an admin;
- making resources;
- making or revoking API keys (it may revoke itself), and changing its person's name, password, second step, passkeys or linked sign-ins;
- secrets as typed: it cannot unlock them, and reads a stored secret only inside its own [reveal paths](/secrets/access#api-keys) when it was given any. A View only key, and a key that reaches only chosen resources, are not even told which secrets exist: `ListStoredSecrets` leaves them out, but for those inside its reveal paths, and the names of the secrets in Core's or an agent's environment (`VIGIL_SECRET_<NAME>`) are left out of `GetCoreInfo` and `ListSecrets`. The history of secrets, share links and approval requests leave them out too;
- for a key that reaches only chosen resources: changing any secret, also with **Manage**. See [A key for chosen resources](/secrets/access#key-for-chosen-resources).

What such a key saves (a workflow's steps, an app's files) runs later, on a schedule or a webhook, as that key: with its access and where it reaches. Revoke the key and those runs stop until someone saves the resource again.

**A key changes what runs only where it reaches.** An app, a build or a sandbox runs on a server or a swarm, and whoever saved it last needs **Attach** there for it to deploy. So a key that saves what runs (its compose file, environment, image, commands, files, or its name) must itself reach that server with Attach: a key limited to one app does not reach the server it runs on, and its save is refused before anything is stored:

```txt
403  The API key ci shop doesn't reach the server local that shop runs on: it can't change what runs there. Change it in Vigil, or with a key that reaches local.
```

What runs nothing stays savable with such a key: the app's **Links** and which alerts it sends (and its tags and description). When a key that once saved a resource can no longer reach where it runs (a tag taken off the server, say), its deploys are refused naming the key, never its person: save the resource again in Vigil, or with a Manage key on all resources, and it is yours again and deploys.

A refusal names the key and its limit:

```txt
403  The API key backup script is limited (View only, on all resources): it makes no changes (writes). Create a key with more access for that.
```

From the CLI, `vigil key make` takes the scope as flags: `--access view|operate|manage`, `--resources Type:name,…`, `--tags a,b` and `--expires 30d` (or a date):

```sh
# CI that deploys the shop's apps and nothing else
vigil key make "github-actions shop" --access operate --tags shop --expires 365d
# a dashboard script that reads two servers
vigil key make "status board" --access view --resources Server:edge-1,Server:edge-2
```

Over the API, `CreateApiKey` takes `access` (`View`, `Operate` or `Manage`, Manage when left out), `resources` (a list of `{ "type", "id" }`, a name or an id), `tags` (names or ids) and `expires`:

```sh
vigil write CreateApiKey '{"name": "status board", "access": "View", "resources": [{"type": "Server", "id": "edge-1"}]}'
```

**API keys** lists each key with its access, where it reaches, when it was last used and when it ends; `vigil key ls` shows the same.

## Networks {#networks}

A key can be limited to the networks its requests come from: **Allowed from** in the key dialog, or `allowed_cidrs` in the API. For example, a CI key that only works from `10.20.0.0/16`:

```sh
vigil write CreateApiKey '{"name":"ci","access":"Operate","allowed_cidrs":["10.20.0.0/16"]}'
```

From anywhere else the key is refused like a wrong one, and the refusal is in the [audit log](./audit-log) as `api_key.refused_network`. The key's owner or an admin changes its networks later (`UpdateApiKeyNetworks`). When the [security policy](./policies#networks) sets networks for new keys, a key made without its own gets those.

Behind a reverse proxy this needs `VIGIL_TRUSTED_PROXIES`, or every request seems to come from the proxy.

## What the security policy asks of keys

An admin can set, in the [security policy](./policies#api-keys):

- a **longest lifetime**: the dialog then offers only end dates within it, and a key that never ends is refused;
- that **every key needs an expiry**;
- that **unused keys are turned off** after a number of days.

A key that was turned off (it went unused, or its account was deactivated) is marked **Off** in your keys list with the reason. **Turn on** brings it back (`EnableApiKey`); its owner or an admin can. A key of someone who must set up two-step sign-in and has not is refused until they do.

## Calling the API with a key

Send the key and its secret as headers on every call:

```sh
curl -X POST https://vigil.example.com/api/v1/ListApps \
  -H "X-Api-Key: $VIGIL_API_KEY" \
  -H "X-Api-Secret: $VIGIL_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{}'
```

A key acts as the account that made it, with that account's permissions now, within its scope: if your access changes, so does your key's. An account that is turned off takes its keys with it. Each run and change made with a key names it in Activity.

The CLI saves a key in its profile:

```sh
vigil login https://vigil.example.com --key K-… --secret S-…
```

## Service users {#service-users}

**Settings › Users** → **New service user**: a name and a description of what it is for. A service user never signs in to the app. It holds API keys an admin makes for it (on its page, the **API keys** tab, **New key**, with the same choices of scope as yours), and is granted access like anyone else (directly, or through a group).

```sh
vigil write CreateServiceUser '{"username": "ci", "description": "GitHub Actions: deploys on merge"}'
vigil write CreateApiKeyForServiceUser '{"user": "ci", "name": "github-actions", "access": "Operate"}'
```

Then grant it Operate on just the apps it deploys:

```sh
vigil write GrantOnResource '{"user_target": {"type": "User", "id": "ci"}, "resource_target": {"type": "App", "id": "\\^prod-\\"}, "permission": {"level": "Operate", "specific": []}}'
```

Its runs show `ci` as who ran them, in Activity and on every resource's Runs tab.

::: tip Deploying from CI without a key
To deploy one app from CI, you may not need a key at all: [a signed request from CI](/deploying/webhooks#from-ci) deploys it with the resource's own webhook secret, and can do nothing else.

With [CI trust](/cicd/ci-trust), a job signs in with the OIDC token GitHub and GitLab give it, so no key is stored in CI. If you use a key, keep it and its secret in your CI's secrets. See [CI/CD](/cicd/).
:::

## Keys and the secrets password

A key below Manage never sees secrets as typed. Once an admin sets a [secrets password](./secrets#the-secrets-password), an admin's Manage key sees secrets as typed only for five minutes after it proves the password (`UnlockSecrets`, or `vigil unlock-secrets`). Without that, secrets come back as `********`.

## Related

- [Permissions](./permissions)
- [The CLI](/reference/cli)
- [API: API keys and service users](/reference/api/security#api-keys-and-service-users)
