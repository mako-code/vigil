---
title: Users, groups and roles
---

# Users, groups and roles

Everyone who uses Vigil has an account of their own. An account signs in with a password, a passkey, or through a [sign-in provider](./sso), and starts with no access to anything until an admin grants it. Groups grant access to several people at once, and roles are named sets of grants you give to people and groups.

## Accounts

**Settings › Users** lists every account, with filters for people, service users, those waiting and those invited, and a search. Beside the list: how people here sign in and the latest changes to people and access. Press a row to open the person's page. An admin can:

- **Invite** someone: a link that makes their account, once. See [Invitations](#invitations).
- **New user**: an account that signs in with a password you give it (`CreateLocalUser`). It starts with no access.
- **Deactivate** an account, or let it sign in again. See [Deactivating someone](#deactivating-someone).
- **Unlock** an account that is locked after too many wrong sign-ins.
- **Give admin rights** (the person's page → More). Check the username and the scope of access in the confirmation. **Give admin rights** takes effect immediately and **Cancel** leaves the account unchanged. An admin can manage all resources, settings and other users' access. Only a **super admin** can give or take away admin rights. The first account on a Vigil is one.
- Turn on **May add servers** or **May add builds** on the person's **Access** tab, which an ordinary account may not.
- **Set a password**, which ends their sessions, or **Reset two-step sign-in** for someone who lost their device. Someone who signs in with the [directory](./ldap) has no Vigil password: theirs is the directory's.
- **Delete** an account; everything a [deactivation](#deactivating-someone) ends goes with it, the approval requests they made and the share links nobody opened too. An account that still holds things is handed on first: see [When someone leaves](#when-someone-leaves).

Anyone can change their own username on **Your account** (the account menu at the foot of the sidebar → **Your account**: press your name on **Profile**), and their password on **Your account › Sign-in**. A username a [blueprint](/automation/blueprints#user-groups) gives a group or a role to is reserved, and only an admin gives it to an account. A username must be free: it cannot be another account's username, or another account's id (for example `6e917bb785f8439b9fecd7a1`, which the API also takes to name that account).

Someone who signs in through a [sign-in provider](./sso) (Authentik, say) or with your [directory](./ldap) (LDAP or Active Directory) gets an account at their first sign-in, and the directory's groups can set their Vigil groups ([Groups](./ldap#groups)).

### Signing up

On a fresh Vigil, Core makes the admin itself, `admin`, with a password in `<data dir>/initial-admin-password` that must be changed at the first sign-in (or the one `VIGIL_INIT_ADMIN_USERNAME` and `VIGIL_INIT_ADMIN_PASSWORD` name). After that:

Nobody else makes their own account: the sign-up form is off until an admin opens it under **Settings › Security policy › Sign-ups**. See [Security policy](./policies#sign-ups).

| Setting | Effect |
|---|---|
| Sign-ups (the security policy), `VIGIL_SIGN_UPS` | `off` (default): no sign-up form. `approval`: anyone may ask for an account, which starts off until an admin turns it on. No setting lets a sign-up in without that approval |
| `VIGIL_DISABLE_USER_REGISTRATION` | no sign-up form and no account from a first sign-in through a provider, whatever else is set (invitations and provisioning still make accounts) |

The rules for passwords, and how long an account waits after wrong sign-ins, are in the [security policy](./policies).

These are about the sign-up form. What a first sign-in through a provider does is that provider's own setting: see [First sign-in](./sso#first-sign-in).

### Waiting for approval

When a provider's first sign-in rule is **Pending account**, each new person gets an account that is off, and **Settings › Users** lists it under **Waiting for approval** with who they are and which provider they came through. An alert says so too.

- **Approve** turns the account on. It has no access yet: grant it some, or add it to a group.
- **Deny** removes the account. The person can sign in through the provider again and wait once more; to keep someone out for good, set the provider's rule to **Refuse** or remove them at the provider.

For example, Grace signs in through Authentik for the first time and reads "Your account waits for an admin". You approve `grace`, add her to `ops`, and her next sign-in lands on the dashboard.

If Core is behind a reverse proxy, set `VIGIL_TRUSTED_PROXIES`: without it every person arrives from the proxy's address, and wrong passwords between all of them make everyone wait.

### Locked out

Open **Can’t sign in?** on the sign-in page. If you have a passkey or a sign-in provider, try a method shown there. For a [directory](./ldap) password, contact your organization's IT team. For a forgotten local password, ask your team's Vigil admin to open **Settings › Users**, select your account and choose **More › Set a password**. The help panel also links here for the person who runs Core.

If password sign-in is turned off and the provider no longer lets anyone in, turn it back on first: see [Sign-in providers › Locked out](./sso#locked-out).

If you forget your password and no admin can sign in to reset it, reset it from Core's host. The command needs the data directory, so nobody can run it over the network:

```sh
docker exec -it vigil vigil reset-password ada              # in Core's container
VIGIL_DATA_DIR=/var/lib/vigil node packages/core/src/main.ts reset-password ada   # from source
```

It prints a new random password once, ends every session of that person, lifts a lockout on the account, and is recorded in Activity. `--admin` also makes them an admin and turns the account on; `--revoke-keys` deletes their API keys too; `--stdin` takes the password from a pipe; `--clear-admin-networks` empties the security policy's [admin networks](./policies#networks). It does not turn off two-step sign-in: sign in with a recovery code, have an admin reset it, or, when neither is possible, reset it from Core's host too.

#### Locked out of your second step {#reset-two-step}

If you lost the key or the phone that is your second step, have no recovery code left, and no other admin can press **Reset two-step sign-in** for you, reset it from Core's host. Like `reset-password`, the command opens the database in the data directory itself, so nobody can run it over the network: only someone who already controls the host can.

```sh
docker exec -it vigil vigil reset-two-step ada              # in Core's container
VIGIL_DATA_DIR=/var/lib/vigil node packages/core/src/main.ts reset-two-step ada   # from source
```

It works with Core running or stopped. It removes that account's authenticator app, passkeys, security keys and recovery codes, ends every session of that person, and lifts a wait that wrong codes put on the account. The password and the API keys stay as they are. It prints what it removed, for example:

```text
Two-step sign-in of ada is reset: the authenticator app, 1 passkey, 2 security keys and 10 recovery codes removed. Their sessions have ended; their password and API keys are unchanged.
They sign in with their password alone.
```

- It is recorded in Activity ("Reset two-step sign-in from the shell") and in the [audit log](./audit-log) as `auth.two_step.reset` with the reason **On Core's host**. Vigil does not know who ran it: the event's actor is the system, and the run names the host's user.
- If the [security policy](./policies#two-step-sign-in) asks that person for two-step sign-in and their time to set it up is over, their next sign-in opens the one screen that sets it up, as after an admin's reset. The command says so.
- An account whose passkey was its only way in has no way in afterwards: the command says to give it a password with `reset-password`.
- It refuses a username that does not exist and a service user, and changes nothing for an account with no second step.
- `--data-dir <dir>` names the data directory when `VIGIL_DATA_DIR` is not set. Run it as the user Core runs as.

Anyone who can run this can already read and change everything Vigil stores, so it gives away nothing new. It is still a reason to keep the host's shell and the Docker socket as closely held as Vigil's super admin, and to look at `auth.two_step.reset` events you did not expect.

## Invitations

An invitation is a link that makes one account. It works while sign-ups are off, so you decide who comes in.

1. **Settings › Users › Invite**.
2. Give the account's username (an email too, if you like), and the groups it joins. A super admin can invite someone as an admin.
3. Choose how long the link works: 1, 3 or 7 days.
4. Copy the link and send it yourself. Vigil shows it once and sends no mail.

The person opens the link, chooses a password (or continues with single sign-on), and is signed in. For example, invite `alan.turing` into the group `Operators`: his account exists, in that group, the moment he accepts, and a **Users** page you have open shows it within seconds.

- The link works **once**. Used a second time, or after it ran out, it makes nothing.
- Open invitations are rows of the users list, marked **Invited**. The bin withdraws one at once.
- An invitation stops working when the admin who sent it is deactivated or deleted.

```sh
vigil write CreateInvitation '{"username":"alan.turing","groups":["Operators"],"expires_hours":72}'
```

## Deactivating someone

**Deactivate** (the person's page → More) ends everything they can act through, in one step:

- the account can no longer sign in;
- every session is signed out, and their open terminals and log streams close;
- every API key is turned off;
- invitations they sent stop working;
- [share links](/secrets/sharing) they made that nobody opened yet are taken back;
- [approval requests](./approvals) they made that still wait are withdrawn.

Nothing is deleted. You can give a reason, which is kept in the [audit log](./audit-log).

**Let them sign in** brings the account back. Its API keys stay off: turn on the ones that should work again, one by one. A key that was forgotten does not come back by itself.

The super admin and the last enabled admin cannot be deactivated, by an admin, by the policy or by [provisioning](./scim).

## When someone leaves

An app, workflow or blueprint runs its webhooks and schedules **as whoever saved it last**. When that person is deactivated or deleted, those stop. The person's **Ownership** tab lists what runs as them, then their tags, service users, open invitations and API keys.

**Hand over what they own** (the person's page → More, or **Hand over** on the **Ownership** tab) gives it to someone else. A resource moves only where the new owner has Manage on it; the rest stays and is listed, never forced. Handed to an admin, a resource runs as the platform, exactly as when an admin saves it.

Deleting an account that still owns any of these is refused. Choose who takes them over in the delete dialog, or delete anyway and let those resources stop until someone saves them again.

```sh
vigil read ListUserHoldings '{"user":"ada"}'
vigil write TransferUserHoldings '{"from":"ada","to":"grace"}'
vigil write DeleteUser '{"user":"ada","transfer_to":"grace"}'
```

### Handing on the super admin

Only the super admin makes and unmakes admins. To pass the role on, open the other admin's page → More → **Hand over super admin**. Vigil asks for [everything your account has, together](./two-step#everything): your password and, if you have a second step, a code from your authenticator or a touch of your passkey or security key as well. The password alone or the second step alone is refused, and so is a recovery code. A super admin with no password gives the second step, and one with neither hands the role on in the 10 minutes after signing in. The dialog shows the fields your account is asked for, and **Hand over** says what is still missing. The next super admin must be an enabled admin with two-step sign-in. You stay an admin, and an alert tells every notification channel.

## Service users

A **service user** is an account for CI or a script. It never signs in; it calls the API with [API keys](./api-keys) made for it, and its description says what it is for. See [API keys and service users](./api-keys#service-users).

## User groups

A group grants the same access to everyone in it. **Settings › Groups and roles**:

- **Members**: the people in it. Tick them in the list (type a name to find someone) and **Save**; the save bar says how many you changed. Or turn on **Everyone**: the group then holds everyone, present and future, at once.
- **Access** sets a level and specific permissions for each resource type. Use [Review grants](./permissions#where-grants-come-from) to see which types will change before you save.
- **Resources** lists grants on individual resources and name patterns. It also shows [secret paths](../secrets/access#grants) granted directly to this group. Open a path to change access in its environment.
- **From the directory**: a group's members can also come from directory groups, mapped in **Settings › Sign-in › Directory sign-in**; see [Directory sign-in](./ldap#groups).

A person's access is the highest of their own and every group's they are in.

A group the [security policy](./policies#two-step-sign-in) requires two-step sign-in for cannot be deleted: choose other groups there first. Nor can the only group that [approves](./approvals) for an app or a secret environment: without it nobody could approve there, or change the policy. Choose another group in that policy first. A blueprint that would delete such a group leaves it and says why.

```yaml
kind: UserGroup
name: ops
users: [ada, grace]
all:
  Server: { level: View, specific: [Logs] }
  App: Operate
```

## Roles

A **role** is a named set of grants: levels per type, and on single resources. Make roles under **Settings › Groups and roles**: **New role** opens it in a side panel with the grid of its grants and its capabilities. A role has no page of its own: press it in the list to see what it grants and who holds it, with **Edit role** and **Delete** (which asks first). You **give** a role with a switch: on a person's **Groups and roles** tab, or a group's **Roles** tab (`BindRole`, `UnbindRole`).

A role is bound, never copied. Whoever holds it has what the role grants as the role is now:

- change the role, and everyone who holds it has the change at their next click;
- take the role away, or delete it, and what it gave ends at once;
- give a role to a group, and everyone who joins the group holds it.

For example, make a role `Deployers` with Operate and Logs on every app and give it to the group `Operators`. Add Terminal to the role next month, and all operators have it.

### Capabilities

A role can also carry a capability, which lets its holders do one thing that is otherwise an admin's:

| Capability | Lets them |
|---|---|
| Reads the audit log (`audit.read`) | read, verify and export the [audit log](./audit-log), and change nothing |
| Manages secret environments (`secrets.environments.manage`) | make, change and delete the environments [secrets](../secrets/) are kept in |

A fresh Vigil has one role ready, **Auditor**, with the first. It is a role like any other: change it, give it, or delete it. Admins have every capability. A service user and a limited API key have none.

### In a blueprint

A role is a document of kind `Role`. Resources are named, holders are usernames and group names.

```yaml
kind: Role
name: Deployers
config:
  description: Deploys the shop
  all:
    App: { level: Operate, specific: [Logs] }
  targets:
    - { type: Server, name: prod-1, level: View, specific: [Terminal] }
  capabilities: [audit.read]
  bindings:
    users: [ada]
    groups: [Operators]
```

## Related

- [Permissions](./permissions)
- [Security policy](./policies)
- [Provisioning (SCIM)](./scim)
- [Two-step sign-in and passkeys](./two-step)
- [Sessions](./sessions)
- [Audit log](./audit-log)
- [Sign-in providers](./sso)
- [Directory sign-in (LDAP)](./ldap)
- [API: users](/reference/api/security#users)
