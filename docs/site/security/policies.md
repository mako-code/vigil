---
title: Security policy
---

# Security policy

The security policy is one page of rules for every account on your Vigil: who must use two-step sign-in, what a password must be, when an account waits after wrong sign-ins, how long sessions and API keys last, and where admin calls may come from. Admins set it under **Settings › Security policy**. A change applies at once, also to sessions that are open.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/security-policy-dark.jpg">
  <img src="../public/shots/security-policy-light.jpg" alt="The security policy">
</picture>

Nothing is saved blind. **Save** first shows what the change does: who must set two-step sign-in up and by when, which API keys are over the limit, how many sessions end, and whether your own address is inside the admin networks. A change that would shut you out is refused there, with the reason.

## Sign-ups

On a fresh Vigil the sign-up form is **off**: the sign-in page shows no "Create an account", and people come in by [invitation](./users#invitations), single sign-on or [provisioning](./scim).

| Sign-ups | What happens |
|---|---|
| Off (default) | nobody makes their own account |
| On, with an admin's approval | anyone who reaches the sign-in page may make an account; it waits until an admin lets it in |

This setting is about the sign-up form only. Whether a first sign-in with a provider makes an account is set with that provider.

## Two-step sign-in

Choose who must have a second step: nobody, admins, everyone, or the members of chosen groups. For example, require it for the group `Finance` and give them 7 days.

- **Time to set it up** is counted from when the requirement began for a person: the save that asked for it, or the day they joined a group it names or became an admin. Until then they work as before, and [the card on their account page](./two-step#the-card) says what is missing and by when. The users list marks them **Two-step due**; its **Two-step** column says **On** for anyone who has a second step, also one that does not count for the policy.
- After that, their session can do one thing: set two-step sign-in up. Every other page, the API, their API keys and their open terminals are refused until it is done. Setting it up opens everything again at once.
- A group the policy names cannot be deleted. You can rename it: the requirement stays with the group, also when `VIGIL_SECURITY_POLICY` names it by its old name (a new group with that name is asked too). If one is gone all the same, the page says so, and a policy whose only group is gone stays at **Chosen groups** until you choose another.
- Service users are never asked. Their API keys follow the rules for keys below.
- **Trust the provider's two-step check**: a single sign-on counts as two-step when your provider says it asked for a second factor, so people are not asked twice (the `amr` claim of its ID token holds `mfa`, `otp`, `hwk` or `swk`). With this off, Vigil always asks for its own second step after single sign-on. Nobody can switch this for themselves.

If you require it for everyone and have none yourself, you get the setup screen too. The preview names you among the people who must set it up.

### What counts {#what-counts}

**What counts** says which second step is enough for the people the policy names. It appears once the requirement is on:

| Choice | What a person must have | `two_step.counts` |
|---|---|---|
| **Any second step** | an authenticator app, a [passkey](./two-step#passkeys) or a [security key](./two-step#security-keys). This is the choice unless you change it, and what Vigil asked before the choice existed | `any` |
| **A passkey or a security key** | a passkey or a security key. A code from an authenticator app can be typed into a fake sign-in page, so an app alone does not count | `phishing_resistant` |
| **A key bound to one device** | a key that cannot leave its device: a security key, or a passkey the device does not sync. A passkey synced between devices does not count, and neither does one added before Vigil [recorded where it lives](./two-step#the-list) | `device_bound` |

Under the choice, the page says what it means and how many of the people named already have it, for example "3 people it names already have one (5 named)", before anything is saved. **Save** then lists who must set one up, as for any change to this section.

A stronger choice is a new requirement for the people who do not meet it yet: their **time to set it up** starts again from the save, and after it they get the setup screen, which offers only what counts. The rule is the same everywhere: the setup screen, API keys, and the **Two-step** column of **Settings › Users** all read it.

### What counts is held at sign-in {#at-sign-in}

The choice decides two things with one rule: what a person must have set up, and what their sign-in accepts.

With **A passkey or a security key** or **A key bound to one device** chosen, a person the policy names who **has** such a key must use it as their second step. A code from an authenticator app is refused for them, even a correct one: a code that was phished would be just as correct. With **A key bound to one device**, a synced passkey is refused the same way, as a second step and as a sign-in on its own, for someone who has a key that stays on its device.

- **The sign-in page offers only what will be accepted.** After the password, such a person sees the key and, if they have recovery codes, **Lost your key? Use a recovery code**. They are not shown a code field.
- **A recovery code always works**, once each, counted by the [lockout](#lockout) and written to the audit log, as before. It is the way in for someone who lost their key.
- **Someone who has no such key yet is not locked out.** They sign in as before, with what they have, and get the setup screen to add a key.
- **Someone with no key and no recovery codes** asks an admin, who chooses **Reset two-step sign-in** on their page in **Settings › Users**. They then sign in with their password and set a key up. A sole admin in that spot resets it from Core's host: `docker exec -it vigil vigil reset-two-step ada` ([Locked out of your second step](./users#reset-two-step)). Recovery codes come with an authenticator app, so an admin whose only second step is one key has none: give every admin a second key or an app.
- **Break-glass and the super admin handover follow the same rule**: for such a person their second step there is the key too, and a code from the app is refused. See [Two things ask for more](./two-step#everything).
- A code refused this way answers `403` with `err.authExtra.policyAsksForYourKey` (or `…ForYourDeviceKey`, or `…NotASyncedPasskey` for a synced passkey) and is in the audit log as `auth.second_factor.failed` with the outcome `denied`. It is not a wrong try: nothing was guessed, so it counts against nobody.

Before you save a stronger choice, the page says under it how many of the people named already have such a key and will need it at sign-in from then on, and how many of them use an authenticator app now: "2 people already have such a key and will need it to sign in from then on. A code from an authenticator app is refused for them (1 of them uses one)." **Save** shows the same line.

For example, the policy names the group `Platform` with **A passkey or a security key**. Ana has an authenticator app and a security key: from the save on, her password is followed by a touch of the key, and her app's code is refused. Ben has only an app: he signs in with its code as before, and the setup screen asks him to add a key within the days you gave.

Two things stand beside this rule. **Trust the provider's two-step check**, when it is on, still lets a sign-in through an OpenID Connect provider count as two-step when the provider says it asked for a second factor: that switch takes the provider's word in place of Vigil's own second step. And where Vigil asks someone who is already signed in to [confirm it is them](./two-step#confirming), a code from their app is still a proof.

```sh
vigil write UpdateSecurityPolicy '{"policy": {"two_step": {"required": "admins", "counts": "phishing_resistant"}}}'
```

## Passwords

Vigil follows NIST SP 800-63B: length matters, rules about which characters do not.

| Setting | Default | |
|---|---|---|
| Shortest | 8 | never under `VIGIL_PASSWORD_MIN_LENGTH` |
| Longest | 128 | 64 to 256 |
| Refuse common passwords | on | the 20,000 most used passwords of eight characters or more, whatever their capitals |
| Refuse the username inside | on | `ada.lovelace` cannot use `ada.lovelace-2026` |

The rules apply to every new password: a sign-up, an invitation, a change, one an admin sets, a reset.

## Lockout

Five wrong passwords for an account from one address within 15 minutes make that address wait 15 minutes before it may try that account again. Each lock that follows doubles the wait, up to a day, until a right sign-in from that address or an admin's **Unlock** (the person's page, or `UnlockUser`).

- The wait belongs to the address the wrong tries came from. Someone who guesses at `admin` from `198.51.100.7` locks `198.51.100.7` out of `admin`; you still sign in as `admin` from your own address, and your sign-in does not forgive theirs.
- An account waits for everyone only when wrong tries from many addresses add up to twenty times the count (100) within the 15 minutes. So guessing from a thousand addresses is no faster than from twenty. One address cannot get there by itself, whatever numbers you choose.
- Someone with many addresses can still make an account wait that way. A passkey or single sign-on still signs in then, another admin can **Unlock** it, and `vigil reset-password` on Core's host lifts it: give every admin a passkey.
- An IPv6 address counts as its /64 network, because one host has all of it.
- Wrong tries are kept in the database, so restarting Core forgets none.
- A username nobody has waits exactly as a real one does, so the answers do not say which names exist.
- An address that tries many names waits too, at four times the count.
- A locked account still signs in with a passkey or single sign-on: the lock is on guessing its password.
- **Tell the admins** raises an `AccountLocked` alert, which says whether one address or the whole account waits.

You can change the count, the window and the wait.

## Sessions

The policy can shorten how long a session lasts, never lengthen what Core's environment allows (`VIGIL_SESSION_IDLE_S`, `VIGIL_JWT_TTL_S`): the idle limit in minutes, and the longest a session lasts however much it is used. Shortening the longest applies to open sessions: one older than the new limit ends at its next request. See [Sessions](./sessions).

## Networks

Networks are ranges such as `10.0.0.0/8` or `2001:db8::/32`, or single addresses.

- **Admin calls from**: outside these ranges, an admin is signed in but is no admin. Every admin call is refused, and they see only what their own grants give them. This holds for the super admin and for an admin's API keys.
- **New API keys from**: what a new key is limited to unless it names its own networks. See [API keys](./api-keys#networks).

The page shows the address Core sees you at. Behind a reverse proxy, set `VIGIL_TRUSTED_PROXIES` first, or everyone arrives from the proxy's address (a Core that starts [Tailscale Serve](/start/installation#tailscale) itself trusts it without the setting). Core then takes the last address in `X-Forwarded-For` that is not one of your proxies: an address a client typed into that header is never believed.

If the address admins come from changes and nobody is inside the ranges any more, clear them from Core's host:

```sh
docker exec -it vigil vigil reset-password ada --clear-admin-networks
```

## API keys

| Setting | Default | |
|---|---|---|
| Longest lifetime | none | a new key must expire within this many days |
| Require an expiry date | off | no new key without an end date |
| Turn off unused keys after | never | a key nobody used this long is turned off, not deleted |

Keys made before a rule are never changed silently. The page lists the ones that last longer from today than the policy allows a new key, and **Expire them within N days** gives them an end date counted from today, which takes them off the list. A key that was turned off is turned on again by its owner or an admin.

## Sharing

Whether a secret can be handed over by a [share link](../secrets/sharing): off, only for someone signed in, or anyone with the link, and how many hours a link lasts at most.

## From the environment

| Variable | |
|---|---|
| `VIGIL_SIGN_UPS` | `off` or `approval`: where sign-ups start |
| `VIGIL_SECURITY_POLICY` | any part of the policy as JSON, used as the defaults |
| `VIGIL_SECURITY_POLICY_LOCKED` | `1`: the environment's policy is the policy; the page is read-only |

Groups in `two_step.groups` are named by their name or id here.

```sh
VIGIL_SECURITY_POLICY='{"two_step":{"required":"everyone","grace_days":14},"api_keys":{"max_days":90}}'
```

A policy that cannot be read stops Core at start, with the field that is wrong.

## With the API

```sh
vigil read GetSecurityPolicy
vigil read PreviewSecurityPolicy '{"policy":{"two_step":{"required":"admins"}}}'
vigil write UpdateSecurityPolicy '{"policy":{"lockout":{"attempts":4}}}'
```

A save sends only what changes. Every save is a `policy.changed` event in the [audit log](./audit-log) that names each field with what it was and what it is.

## Related

- [Users, groups and roles](./users)
- [Two-step sign-in and passkeys](./two-step)
- [API keys and service users](./api-keys)
- [Provisioning (SCIM)](./scim)
- [Hardening](./hardening)
