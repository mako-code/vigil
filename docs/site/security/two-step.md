---
title: Two-step sign-in and passkeys
---

# Two-step sign-in and passkeys

A Vigil account can reach the Docker socket of every server it may run things on, so a password alone is thin protection. Two-step sign-in asks for a code from your phone, a passkey, or a touch of a security key, after your password. A passkey can also be the whole sign-in, with no password at all.

All of this is on **Your account › Sign-in** (open the account menu, your name at the foot of the sidebar, and choose **Your account**): **Two-step sign-in** says what your second step is and holds the authenticator app, **Passkeys and security keys** holds the keys. **How you sign in**, beside them, shows each way in and leads to its section.

## What the card says {#the-card}

The **Two-step sign-in** card says where your account stands, whatever your second step is:

- **On** or **Off**. It is on as soon as signing in asks for anything after your password: a code from an authenticator app, a passkey or a security key. The chip beside your name at the top of the page says the same, **Two-step on** or **Two-step off**.
- **What the second step is today.** For example, with a security key and no authenticator app it says "Your security key is your second step"; with an app and a passkey, "A code from your authenticator app or your passkey is your second step". With nothing set up it says "Your password alone signs you in".
- **What your security policy asks of you**, when it [names you](#when-your-organisation-requires-it): two-step sign-in, a passkey or a security key, or a key that stays on one device. Under it, either "You have what it asks." or what is still missing and by when, for example "Still missing: a passkey or a security key. A code from an authenticator app alone does not count. Add one by Dec 24, 09:00 AM."

The card reads the same answer that decides what the sign-in page asks you for, so the two cannot disagree. An admin sees it too: the **Two-step** column of **Settings › Users** says **On** for anyone with a second step (point at it to read which), and **Two-step due** beside a name says the security policy asks that person for more than they have.

## Codes from an authenticator app

Under **Two-step sign-in**, choose **Set up**, [confirm it is you](#confirming) with your password (a [directory user](./ldap#how-a-sign-in-works) types their directory password), scan the code with an authenticator app (any app that does TOTP), or type the key shown beside the code into it, then type the six digits it shows: two-step sign-in turns on as the sixth digit lands. From then on, signing in asks for a code after your password.

You get **ten recovery codes**, shown once: **Copy** them, or **Save as a file** (`vigil-recovery-codes.txt`), then choose **I have kept them**. Leaving the page before you did asks first. Keep them somewhere safe: each one signs you in once instead of a code, for the day you lose your phone. **New recovery codes** replaces them all, and **Turn off** removes the app and its recovery codes; both ask for your password or a code first. With a passkey or a security key on the account too, the button says **Remove the app**, because two-step sign-in stays on: signing in then asks for your key.

Recovery codes come with the authenticator app. An account whose only second step is a passkey or a security key has none: add a second key, or an app, so that losing one device does not lock you out.

## Passkeys

A passkey is a key kept by your device (a laptop's fingerprint reader, a phone, a hardware key with a PIN) that signs you in by touch. **Add a passkey**, name it after the device ("MacBook"), [confirm it is you](#confirming), and confirm on the device. You can have several, one per device. Press a passkey's name to rename it; **Remove** asks you to confirm it is you first.

A passkey works two ways:

- **As the second step**: after your password, instead of a code.
- **On its own**: **Sign in with a passkey** on the sign-in page, with no username or password.

Passkeys are tied to Vigil's address (`VIGIL_PUBLIC_URL`). If you reach Vigil under a second address too, list it in `VIGIL_ALLOWED_ORIGINS`.

## Security keys {#security-keys}

A security key is a small hardware key you plug in or tap (FIDO2 or the older U2F). **Add a security key**, name it ("Key on my keyring"), [confirm it is you](#confirming), and touch the key when your browser asks.

A security key is a **second step**: you type your password, then touch the key. It does not sign in on its own, and the dialog says so. That is on purpose:

- Nothing is stored on the key, so a key from before FIDO2 works too, and none of the few slots a key has for stored credentials is used.
- The key needs no PIN. A touch proves the key is there, which is what a second step is for.

If your key has a PIN or a fingerprint reader and you want it to sign in alone, add it with **Add a passkey** instead: your browser then offers to keep a passkey on the key.

### What the list shows {#the-list}

Under **Passkeys and security keys**, each line says what it is and where it lives:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/account-sign-in-dark.jpg">
  <img src="../public/shots/account-sign-in-light.jpg" alt="Your account › Sign-in: Passkeys and security keys, with a synced passkey and a security key in the list">
</picture>

| The line says | It means |
|---|---|
| **passkey** | it signs in on its own, or as the second step |
| **security key, second step only** | it follows your password, and never signs in alone |
| **stays on one device** | the key cannot leave the device that made it: a security key, or a passkey your device does not sync |
| **synced between your devices** | a passkey your password manager or your account with the device's maker copies to your other devices |

Vigil records this from what the device says when you add it.

## Confirming it is you {#confirming}

Every change to how your account signs in asks you to confirm it is you first: setting up or turning off two-step sign-in, new recovery codes, adding or removing a passkey or a security key, linking or unlinking a [sign-in provider](./sso#linking). So does [restoring Core's database](/operations/backups#restoring). You type your password, or a code from your authenticator (a recovery code works too).

**Or touch a key.** If the account has a passkey or a security key, the dialog also offers **Use a passkey or security key**: a touch of one of your own keys is the proof. Vigil makes a new challenge for it each time, for you alone and good once, so an open session cannot answer it without the key. A wrong try counts like a wrong code.

An account with no password and no code has nothing to type. That is an account that signs in only through a sign-in provider, or with a passkey alone. With a passkey or a security key it confirms by touch, as above. With none, the proof is the sign-in itself: the change goes through in the **10 minutes after you signed in**. Later than that, Vigil says **Sign in again first**, with one button, **Sign out and sign in again**. It signs you out, you sign in the way you always do, and you land back on the page you were on, where the change now goes through. For example, Ana signs in through Authentik in the morning and wants to add a passkey after lunch: she chooses **Add a passkey**, then **Sign out and sign in again**, signs in at Authentik, and adds the passkey.

### Two things ask for more {#everything}

Opening a [break-glass window](./approvals#break-glass) and [handing the super admin role on](./users) ask for **everything your account has, together**. A break-glass window lets one admin act with nobody's approval, and the super admin is the one account nobody else can take anything from, so one stolen thing (a password read over a shoulder, an unlocked phone, a session left open) must not be enough for either.

| Your account has | You give |
|---|---|
| A password and a second step (an authenticator app, a passkey or a security key) | The password **and** the second step: a code from the app, or a touch of your key |
| A password and no second step | The password |
| A second step and no password (you sign in through a provider, with an app or a key added) | That second step |
| Neither | Nothing: your sign-in of the last 10 minutes is the proof |

- **One of the two alone is refused**, and the refusal says which is missing: "Your second step is missing: enter a code from your authenticator app" or "Your password is missing".
- **A recovery code is not accepted here.** A recovery code is for getting back in after you lost your second step. Someone down to recovery codes asks another admin to reset their two-step sign-in and sets it up again first.
- **Where the security policy asks you for your key** ([What counts](./policies#at-sign-in)) and you have one, the second step here is that key, as at sign-in: a code from your app is refused.
- The dialog shows exactly the fields your account is asked for, and its button says what is still missing.

For example, Ana is an admin with a password and a security key. To start break-glass she types her password, presses **Start break-glass**, and touches her key when the browser asks. Her password alone would be refused with "Your second step is missing: touch your passkey or security key".

The same holds for setting a first password on such an account (**Set a password**, and `UpdateUserPassword`). An API key is never that proof: a key cannot change how its person signs in unless the person has a password or a code to give with it. The session your browser carries on with after a change is as old as your sign-in was, so one change does not buy another ten minutes.

Without this rule, a few minutes at an unlocked browser would be enough to add a passkey of someone else's to your account and keep a way in for good.

## When someone loses their device

They sign in with a recovery code, which works whatever the [security policy](./policies#at-sign-in) asks for at sign-in. If they have none left, an admin opens them in **Settings › Users** and chooses More → **Reset two-step sign-in** (`ResetUserTwoFactor`): their authenticator app, passkeys, security keys and recovery codes are removed, they are signed out, and they set a second step up again on the next sign-in.

If there is no other admin (you are the only one, or the only one who can sign in), reset it from Core's host:

```sh
docker exec -it vigil vigil reset-two-step ada
```

It does what the admin's reset does, with Core running or stopped, and has no network path: see [Locked out of your second step](./users#reset-two-step). Your password is unchanged; if you lost that too, [`reset-password`](./users#locked-out) is the command beside it.

To stay out of this spot: keep the recovery codes, and have two second steps (a spare security key, or a key and an authenticator app). Recovery codes come with the authenticator app, so an account with only a key has none.

## The CLI and two-step sign-in

`vigil login` with a password cannot answer a second step. Make an API key under **Your account › API keys** and sign the CLI in with it:

```sh
vigil login https://vigil.example.com --key K-… --secret S-…
```

## When your organisation requires it

An admin can require two-step sign-in for admins, for everyone, or for chosen groups, in the [security policy](./policies#two-step-sign-in). When that covers you:

- **Your account › Sign-in** says by when to set it up, above **Two-step sign-in**.
- After that day, signing in shows one screen: **Set up two-step sign-in**. Nothing else opens, and your API keys are refused, until you add an authenticator app, a passkey or a security key. Then Vigil opens as usual.

Your organisation can also say [what counts](./policies#what-counts): any second step, only a passkey or a security key, or only a key that stays on one device. The notice and the setup screen then say which, and offer only what counts.

That choice is [held when you sign in](./policies#at-sign-in) too. Once you have a key that counts, your second step is that key: a code from an authenticator app is no longer accepted, and the sign-in page does not offer the code field. **Your account › Sign-in** says so above **Two-step sign-in**. If you lose the key, choose **Lost your key? Use a recovery code** on the sign-in page; with no recovery code left, an admin resets your two-step sign-in. Until you have such a key, you sign in as before and are asked to add one. For example, with "a passkey or a security key" asked and both an app and a security key on your account, you type your password and touch the key.

## Sign-in providers

An account that signs in through a [sign-in provider](./sso) is still asked for Vigil's own second step when it has one, so a provider never weakens it. For example, you sign in at Authentik, come back to Vigil, and type the six digits from your authenticator.

There is one exception, and it is your organisation's choice, not yours: with **Trust the provider's two-step check** on in the [security policy](./policies#two-step-sign-in), a sign-in through an OpenID Connect provider counts as two-step when the provider says it asked for a second factor itself. **Your account › Sign-in** says so under **Sign-in providers** when it applies. An OAuth 2.0 provider such as GitHub says nothing of the kind, so it is always asked.

While [password sign-in is off](./sso#password-sign-in), a passkey still works as the second step, but not on its own.

## Wrong codes

A second step allows five tries per sign-in, and wrong codes also count per account: after eight (or the [lockout](./policies#lockout)'s count, when you set it higher), the account waits, twice as long each time. The count is kept in the database, so a restart forgets none, and an admin's **Unlock** clears it.

## Related

- [Users, groups and roles](./users)
- [Hardening](./hardening)
