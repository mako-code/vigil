---
title: Provisioning (SCIM)
---

# Provisioning (SCIM)

With SCIM your identity provider makes people's accounts in Vigil and ends their access the moment the directory does. When someone is deactivated in Okta or Microsoft Entra ID, their Vigil sessions close, their terminals end and their API keys stop, at once and not at their next sign-in.

Vigil speaks SCIM 2.0 for **users only**. Groups, roles and permissions are set in Vigil: nothing a provider sends changes them.

## Make a connection

1. Open **Settings › Sign-in › Directory sign-in** and find **Provisioning (SCIM)**.
2. **New connection**, and name it after the provider, for example `Okta`.
3. Copy the **bearer token**. It is shown once and Vigil keeps only its hash.

The token works at `/scim/v2` and nowhere else. It cannot call the API, open a terminal or sign in. Keep it like an admin's password all the same: it ends people's access.

### Which accounts a connection reaches

A new connection reaches **only the accounts it made**. Every other account (one you made in Vigil, an admin's, another connection's) is not there for it: it is not in its list, a request for it answers 404, and the connection cannot change it, rename it, deactivate it or take it over. A username that is already taken answers 409.

That fits a connection that only makes and ends its own accounts. When the connection is your directory and should manage the people who already have an account, turn on **Manage every account** on its row (admins only):

```sh
vigil write UpdateScimConnection '{"id": "Okta", "manage_all": true}'
```

It then lists, changes, renames and deactivates every person's account, except what [it can never do](#what-the-provider-can-do). Turning it on or off is in the audit log (`policy.changed`).

## Okta

In your app, open **Provisioning › Integration** and choose SCIM version 2.0.

| Field in Okta | Value |
|---|---|
| SCIM connector base URL | `https://vigil.example.com/scim/v2` |
| Unique identifier field for users | `userName` |
| Supported provisioning actions | Push New Users, Push Profile Activity. Leave Push Groups off. |
| Authentication mode | HTTP Header |
| Authorization (Bearer) | the connection's token |

## Microsoft Entra ID

In **Enterprise applications › your app › Provisioning**, set the mode to Automatic.

| Field in Entra | Value |
|---|---|
| Tenant URL | `https://vigil.example.com/scim/v2` |
| Secret token | the connection's token |
| Scope | Only assigned users and groups |
| Attribute mapping | `userPrincipalName` to `userName` |
| Provision groups | off: Vigil takes users only |

## What the provider can do

| The provider | In Vigil |
|---|---|
| creates a user | an account with that username, name and email. It is enabled and has no password |
| changes a name or email | the account's name and email change. A change Vigil refuses changes nothing: a `userName` is 1 to 64 letters, digits and `. _ @ + -`, and a longer one is answered with `400`, never shortened |
| sets `active` to false | the account is [deactivated](./users#deactivating-someone): sessions, API keys and grants end at once |
| sets `active` to true | an account the provider turned off, or made inactive itself, can sign in. Its API keys stay off. An account an admin deactivated, and one that waits for an admin's approval (a sign-up), stays off: the provider is told so (409) |
| deletes a user | the account is deactivated and hidden from the provider. Nothing is deleted, so an admin can still [hand on what it held](./users#when-someone-leaves) |

A provisioned account has no password. Its person signs in through a [sign-in provider](./sso). To have that first sign-in land on the provisioned account, open the provider under **Settings › Sign-in** and turn on **Link accounts this directory provisioned** (OpenID Connect only, and only for the identity provider that provisions here): Vigil then links the sign-in to the provisioned account the first time, by the username or email the provider gives. An account that was not provisioned, or that already has a way in, is never taken over this way.

If an account with the same username already exists, the provider is told the name is taken (409). With **Manage every account** on, the provider finds that account in its list and manages it from then on.

## What the provider cannot do

- **Remove your last admin.** Deactivating or deleting the super admin, or the last enabled admin, is refused with `409` and the reason.
- **Undo an admin's decision.** An account an admin deactivated in Vigil stays off, whatever the directory pushes. Enable it in Vigil.
- **Touch groups, roles or permissions.** There is no Groups endpoint. A group or role sent with a user is ignored.
- **Set a password.** A password in a request is not kept.
- **See service users.**

## Limits

Each connection may send 1,200 requests a minute; past that Vigil answers `429` with `Retry-After`. Ten wrong tokens from one address make that address wait, as wrong passwords do. A right token is never held up by someone else's wrong ones.

Lists are paged with `startIndex` and `count` (100 by default, 200 at most). Filters: `userName eq`, `externalId eq`, `emails.value eq`.

## What is recorded

Every change a provider makes is in the [audit log](./audit-log) with the connection as its actor (`actor_type` `scim`): `scim.user.created`, `scim.user.updated`, `scim.user.deactivated`, `scim.user.deleted`. A request with no token or a wrong one is `scim.request.denied`.

## Remove a connection

Delete it under **Settings › Sign-in › Directory sign-in › Provisioning (SCIM)**. Its token stops working at once. The accounts it managed stay, and you change them in Vigil from then on.

## Related

- [Sign-in providers](./sso)
- [Users, groups and roles](./users)
- [Security policy](./policies)
- [Audit log](./audit-log)
