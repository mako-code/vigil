---
title: Sessions
---

# Sessions

Each time you sign in, Vigil starts a **session**: this browser, signed in as you. You can see every session you have, and end any of them.

## Your sessions

**Your account › Sessions** (the account menu at the foot of the sidebar → **Your account**, then **Sessions**) lists where you are signed in:

- the device, read from the browser ("Firefox on Windows");
- how you signed in: password, directory, a passkey, or the sign-in provider's name (Authentik, for example), and the second step when there was one;
- the address it came from;
- when you signed in and when the session was last used;
- **This one** marks the session you are looking at; it comes first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/sessions-dark.jpg">
  <img src="../public/shots/sessions-light.jpg" alt="Your sessions">
</picture>

**Sign out** ends one session. **Sign out everywhere else** ends all but this one, and **Sign out everywhere** ends this one too; both ask first.

```sh
vigil read ListMySessions
vigil write RevokeMySession '{"id":"q750buHRGnVQgYWvs4WF5oMi"}'
vigil write RevokeMyOtherSessions
vigil write SignOutEverywhere
```

## When a session ends by itself

| When | What ends |
|---|---|
| 12 hours without a request | that session. `VIGIL_SESSION_IDLE_S` changes the 12 hours; `0` turns the idle limit off. |
| 7 days after signing in | that session, however much it was used. `VIGIL_JWT_TTL_S` changes the 7 days. |
| You change your password, turn two-step sign-in on or off, or add or remove a passkey | every other session. The browser you did it in carries on, in a session that counts as signed in when the one before it was (it is [not a new sign-in](./two-step#confirming)). |
| An admin sets your password or resets your two-step sign-in, or either is reset on Core's host (`reset-password`, `reset-two-step`) | every session of yours |
| Your account is [deactivated](./users#deactivating-someone) or deleted, or the directory no longer lets you in | every session of yours. Letting the account sign in again does not bring them back. |
| An admin [restores a backup](/operations/backups#what-comes-back) of Core's database | every session of everyone, when Core starts on the restored database. A session that was ended after the backup was made does not come back with it. |

An open page keeps working only while its session does. A page that only shows live updates does not count as use; anything that asks Core for data does (opening a page, a list that refreshes itself, a save).

When a session ends while a page is open, Vigil asks you to sign in over that page, within seconds and even if you do not touch it, and secrets shown on it are hidden. Sign in as the same person and you go on where you were, with what you had typed still there. Someone else who signs in there starts with a page of their own, and what you had typed is gone.

This holds however you sign in. A [sign-in provider](./sso) opens in a window of its own, for example **Continue with Authentik**: sign in there, the window closes, and your page goes on. If your browser blocks that window, the page says so and leaves only when you press **Leave this page and sign in at Authentik**; what you typed is lost then.

With Vigil open in several tabs, signing in again in one lets the others go on too, as long as it is the same person. A tab with another person's page keeps waiting for them.

If Core does not answer when you sign out, Vigil says **You are still signed in** and offers **Try again**. Do that before you leave a shared computer.

## What ending a session does

It takes effect at once:

- the next request with that session's cookie gets `401`;
- its live connection closes, and with it every log it follows and every shell it has open;
- a command it is running through `/terminal/run` ends;
- its [reveal grant](./secrets#the-secrets-password) for secrets ends.

For example, sign out in one tab, and a terminal left open in another tab of the same browser closes within a few seconds.

## Someone else's sessions

Admins see a person's sessions in **Settings › Users** → the person → **Sessions**, and can sign out one or all of them (`ListUserSessions`, `RevokeUserSessions`).

```sh
vigil write RevokeUserSessions '{"user":"maria"}'
```

Only a super admin can sign out an admin or a super admin. Without admin, nobody sees or ends another person's sessions.

## In the audit log

`session.created`, `session.revoked` (with who ended it and why) and `session.expired_idle` are in the [audit log](./audit-log), beside `auth.sign_in.succeeded` and `auth.sign_out`. An event names a session by its id, never by its token.

## API keys

An API key is not a session: it does not go idle and is not listed here. See [API keys](./api-keys).

## Related

- [Users](./users)
- [Two-step sign-in and passkeys](./two-step)
- [Audit log](./audit-log)
