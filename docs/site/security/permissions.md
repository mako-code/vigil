---
title: Permissions
---

# Permissions

Vigil decides what each person may do resource by resource. A **level** says how far they may go with it, and **specific permissions** open the parts that reach inside a server. Grants come from several places, and a person gets the highest of them.

## Levels

| Level | On a resource, you may |
|---|---|
| **None** | not see it at all |
| **View** | see it, its state, its config and its runs |
| **Operate** | run it: deploy, start, stop, build, run, prune containers, images, networks and the build cache |
| **Manage** | change its config, rename and delete it |

Each level includes the ones above it. A page you may only read shows its settings greyed out with "You can read this, not change it". What you may not do is not offered at all: no button for it, nothing in the More (⋮) menu, and no More menu when nothing in it is yours to do. With View on an app, for example, its page has no Deploy, Stop or Restart, and its More menu holds only Export as YAML. A button you may use but that can't run just now (Restart on an app that is not running) is greyed out and says why when you point at it.

A few executions need more than Operate on their target, and say so: adding a tag to an image (`TagImage`), saving a container as an image (`CommitContainer`), backing up or restoring a volume, deleting a volume (`DeleteVolume`), removing unused volumes (`PruneVolumes`) and pruning everything unused (`PruneSystem`) need **Manage** on the server. Someone you gave Operate on a server so they can deploy and restart cannot delete the data of the apps on it.

## Specific permissions

Five permissions reach inside a server, and no level implies them:

| Permission | Lets you |
|---|---|
| **Terminal** | open a shell on the server, or in a container, app service or sandbox, and type a command of your own for **Run service** or a sandbox's **Run a command** |
| **Attach** | use a server or swarm as an app’s deployment target or attach to a container’s main process. Also needed for checks, newer-tag lookups and rollbacks to run as you |
| **Inspect** | read `docker inspect` of containers, services and sandboxes |
| **Logs** | read logs |
| **Processes** | see the processes on the host and in containers |

An app or sandbox has the specific permissions granted on it, plus those granted on the server or swarm it runs on. **Logs** on a server lets you read the logs of every app there.

[`ListAllResources`](/reference/api/system#ListAllResources) and the resource lists include your
`permission_level` on each row. Server and swarm rows also include `can_attach` for destination pickers.
Server rows include `can_terminal` for shell controls. A UI can use these fields without a separate
`GetPermission` request for each resource. Core checks your current grant again when you act.

## Where grants come from

A person's level on a resource is the highest of:

1. **Admin**: admins have Manage and every specific permission, everywhere.
2. **The resource's base permission**: what everyone signed in gets on it (set in its settings).
3. **Their base level for the type**: View on every app, say. Set on a user's or a group's **Access** tab, in its grid of every type: Infrastructure (servers, swarms), Apps (apps, sandboxes, builds) and Automation (workflows, blueprints, notification channels).
4. **Their groups'** base levels for the type.
5. **Grants on the resource itself**, for them or their groups. A grant can name a resource by name or id, or every resource whose name matches a regular expression between backslashes: `\^prod-\`.
6. **Their roles**, and their groups' roles: what each [role](./users#roles) grants, per type and on single resources, as the role is now.

Specific permissions add up the same way.

On the **Access** tab of a user or group, select the indented **Apps** row to grant access to apps alone. **Apps · All 3 types** also includes sandboxes and builds. Each column applies only to the types that support it. Filling a partially checked column preserves any higher levels already selected. Open **Review grants** beside the unsaved count to compare each direct grant with the proposed change. Return to the grid to adjust it, **Discard** to undo the draft or **Save** to apply it.

`VIGIL_EVERYONE_VIEWS` gives everyone signed in View on everything.

::: code-group

```yaml [YAML]
kind: UserGroup
name: developers
users: [ada, grace]
# View on every server and app, with logs; Operate on every app
all:
  Server: { level: View, specific: [Logs] }
  App: { level: Operate, specific: [Logs] }
# Manage on the staging apps
permissions:
  - target: { type: App, id: '\^staging-\' }
    level: Manage
```

```sh [API]
# Operate on every app, for the developers group
curl -X POST https://vigil.example.com/api/v1/GrantOnType \
  -H "X-Api-Key: $VIGIL_API_KEY" -H "X-Api-Secret: $VIGIL_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"user_target": {"type": "UserGroup", "id": "developers"}, "resource_type": "App", "permission": {"level": "Operate", "specific": ["Logs"]}}'

# Manage on one app, for one person
curl -X POST https://vigil.example.com/api/v1/GrantOnResource \
  -H "X-Api-Key: $VIGIL_API_KEY" -H "X-Api-Secret: $VIGIL_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"user_target": {"type": "User", "id": "ada"}, "resource_target": {"type": "App", "id": "web"}, "permission": {"level": "Manage", "specific": []}}'
```

:::

## Creating resources

Anyone signed in may create apps, sandboxes, workflows and swarms. Some kinds are kept back:

| Kind | Who may create it |
|---|---|
| Servers | admins, and people allowed to **create servers** |
| Builds | admins, and people allowed to **create builds** |
| Blueprints, notification channels, a workflow's script steps | admins only (a script is code run on Core's host; a blueprint declares resources as Vigil itself; a notification channel's address gets every alert) |

`VIGIL_ADMINS_CREATE_ONLY` lets only admins create anything. Whoever creates a resource gets Manage on it.

::: warning Manage on what runs on a server is that server
An app or build runs commands of its own on its server (pre-deploy, post-deploy, pre-build, on-clone, on-pull), as the agent, and may mount any folder of the host into a container. So **Manage** on one of them, together with **Attach** on the server it runs on, is root on that host and reaches every other app there. **Operate** runs only what someone with Manage configured. See [Hardening](./hardening#what-to-trust-with-what).
:::

## Who a run acts as

A run you start acts as you. Runs Vigil starts by itself (a webhook, a schedule, an auto update, a rollback) act as **whoever last saved** the resource, with what they may do now. Someone whose access was taken away cannot keep acting through a resource they once saved: save it again to take it over.

## Admin-only settings

Users, groups, roles, sign-in providers, the security policy, directory sign-in, git and registry accounts, onboarding keys, backups, template sources and the GitHub App are admins' to change. Everyone may read the names of accounts; tokens are never sent to the browser.

Secrets have grants of their own, by environment and folder: View, Use, Manage and Reveal. See [Access to secrets](/secrets/access).

## Related

- [Users, groups and roles](./users)
- [API: permissions and roles](/reference/api/security#permissions-and-roles)
