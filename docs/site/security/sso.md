---
title: Sign-in providers
---

# Sign-in providers

People can sign in to Vigil through your identity provider: Authentik, Keycloak, Entra ID, Google, Okta, Zitadel and anything else that speaks OpenID Connect, or a plain OAuth 2.0 provider such as GitHub. You set providers up in the app, under **Settings › Sign-in**, and you can have several at once.

A provider only says who someone is. What an account may do is set in Vigil, with [users, groups and roles](./users). Groups, roles and admin flags a provider sends are ignored.

## Add a provider

**Settings › Sign-in › Add provider**. Pick a preset (Authentik, Keycloak, Entra ID, Google, GitHub) and it fills the fields, or start empty.

| Field | |
|---|---|
| **Name** and **Icon** | what the sign-in button shows: "Continue with Authentik" |
| **Kind** | **OpenID Connect**: you give the issuer, Vigil reads the rest from its discovery document. **OAuth 2.0**: you give the three addresses and the userinfo fields yourself |
| **Redirect address** | the address to register at the provider, exactly: `https://vigil.example.com/auth/sso/authentik/callback`. Its last part before `/callback` is the provider's id, made from the name and fixed once saved |
| **Issuer** (OpenID Connect) | for example `https://authentik.example.com/application/o/vigil/` |
| **Authorization, Token and Userinfo address** (OAuth 2.0) | the provider's three endpoints |
| **Stable id, Username, Email and Display name field** (OAuth 2.0) | which fields of the userinfo answer hold them. The stable id must never change for a person (GitHub: `id`); a dot reaches inside an object (`data.id`) |
| **Client ID** and **Client secret** | what the provider gave you. The secret is sealed with the vault key and never shown again; type a new one to replace it |
| **Scopes** | `openid email profile` for OpenID Connect |
| **When someone signs in for the first time** | see [First sign-in](#first-sign-in) |

A new provider starts **off**. Run **Test sign-in** first: you sign in at the provider, and Vigil shows who the provider said you are (the stable id, username, email and display name), or why it did not work. A test makes no account and signs nobody in. Then turn the provider on.

Provider addresses must be `https`. Plain `http` is taken only for a provider on Core's own machine.

## Authentik, step by step {#authentik}

1. In Vigil, open **Settings › Sign-in › Add provider** and choose **Authentik**. Keep the dialog open and copy the **Redirect address**, for example `https://vigil.example.com/auth/sso/authentik/callback`.
2. In Authentik's admin interface, open **Applications › Providers › Create** and choose **OAuth2/OpenID Provider**.
   - **Name**: `Vigil`.
   - **Authorization flow**: one of yours, for example the default explicit consent flow.
   - **Client type**: **Confidential**.
   - **Redirect URIs**: add the address you copied, with the matching mode **Strict**.
   - **Signing Key**: choose a certificate (the self-signed one Authentik made is fine). Without one the ID token is signed with the client secret, which Vigil refuses.
   - Under **Advanced protocol settings › Scopes**, keep `openid`, `email` and `profile`.
   - Save, then copy the **Client ID** and **Client Secret**.
3. Open **Applications › Applications › Create**. Give it the name `Vigil` and the slug `vigil`, and choose the provider you just made. Save.
4. Back in Vigil's dialog:
   - **Issuer**: `https://authentik.example.com/application/o/vigil/` (your Authentik's address, then `/application/o/`, the application's slug, and a slash).
   - **Client ID** and **Client secret**: the two values from Authentik.
   - **Scopes**: `openid email profile`.
   - Choose what a first sign-in does, and **Add provider**.
5. Press **Test sign-in** on the provider's row. Authentik asks you to sign in, and Vigil shows what it saw. Then turn the provider on.

The sign-in page now has **Continue with Authentik**.

If the test fails:

| Vigil says | Do this |
|---|---|
| The discovery document was not found | check the issuer: the slug, and the slash at its end |
| The ID token is signed with an algorithm Vigil does not take | choose a **Signing Key** on the Authentik provider |
| The provider did not accept the sign-in code (invalid_client) | the client secret is wrong: copy it again |
| redirect_uri mismatch, shown by Authentik | the redirect address in Authentik is not exactly Vigil's |

## Other providers

### Keycloak

In your realm, **Clients › Create client**: client type **OpenID Connect**, a client ID such as `vigil`, **Client authentication** on, **Standard flow** on, and Vigil's redirect address under **Valid redirect URIs**. Copy the secret from the **Credentials** tab. In Vigil, the issuer is `https://keycloak.example.com/realms/<realm>`.

### Entra ID

**App registrations › New registration**, single tenant, with Vigil's redirect address as a **Web** redirect URI. Make a secret under **Certificates & secrets**. In Vigil, the issuer is `https://login.microsoftonline.com/<tenant id>/v2.0`, the client ID is the **Application (client) ID**. Only a single tenant works: the multi-tenant endpoint names a different issuer per tenant.

### Google

In the Google Cloud console, **APIs & Services › Credentials › Create credentials › OAuth client ID**, application type **Web application**, with Vigil's redirect address under **Authorized redirect URIs**. In Vigil, the issuer is `https://accounts.google.com`.

Anyone with a Google account can then reach the first sign-in, so choose **Refuse** or **Pending account** there.

### GitHub

**Settings › Developer settings › OAuth Apps › New OAuth App**, with Vigil's redirect address as the **Authorization callback URL**. Make a client secret. In Vigil, choose the **GitHub** preset: it is an OAuth 2.0 provider with GitHub's three addresses, the scopes `read:user user:email`, and `id` as the stable id field.

This is separate from the [GitHub App](/deploying/github-app), which deploys from repositories and signs nobody in.

## First sign-in {#first-sign-in}

Each provider says what happens when someone signs in through it and no account is linked to them yet:

| Rule | What happens |
|---|---|
| **Refuse** | nothing: only accounts already linked to this provider sign in |
| **Pending account** (the default) | an account is made, off. The person reads "Your account waits for an admin", and you approve or deny it under **Settings › Users › Waiting for approval** |
| **Account with no access** | an account is made and can sign in, but sees nothing until you grant it something |
| **Account in chosen groups** | an account is made and joins the Vigil groups you pick in the provider's dialog. The groups are Vigil's; nothing comes from the provider |

For example, with Authentik set to **Account in chosen groups** and the group `ops` chosen, Ada's first sign-in makes the account `ada` in `ops`, with whatever `ops` grants.

The new account takes its username, email and display name from the provider. If the username is taken, it gets a number: `ada-2`.

`VIGIL_DISABLE_USER_REGISTRATION=true` overrides every rule: nobody makes an account for themselves, as with **Refuse**. The security policy's **Sign-ups** setting is about the sign-up form only and does not change these rules.

Two things let someone in whatever the rule says, because someone vouches for them:

- **An invitation.** The invited person chooses the provider on the [invitation's](./users#invitations) page. The account gets the invitation's username and groups, and is linked to the identity they signed in with.
- **Provisioning.** If your identity provider [provisions](./scim) accounts here, turn on **Link accounts this directory provisioned** in that provider's dialog (OpenID Connect only). An account the connection made, that has no way in yet and is not an admin, is then linked at its person's first sign-in, by the username or email the provider gives. An email the provider reports as not verified (`email_verified: false`) finds no account. Leave it off for every other provider, and for one where people choose their own username.

## How an account is found

An account is found by the provider and the provider's own id for the person (the `sub` claim, or the stable id field). Never by an email address or a username, with the one exception you turn on yourself: [accounts your directory provisioned](#first-sign-in). If a provider names the email address of someone who already has a Vigil account, that person's account is not touched: the sign-in follows the first sign-in rule like any other new person.

To let an existing account sign in through a provider, its owner [links it](#linking).

## Linking {#linking}

On **Your account › Sign-in** (the account menu → **Your account**), under **Sign-in providers**, choose **Link** next to a provider. Vigil asks for your password or a code from your authenticator first, then sends you to the provider to sign in as the identity to link. An account with neither (it signs in through a provider only) links in the 10 minutes after it signed in, and is asked to [sign in again first](./two-step#confirming) after that. From then on that identity signs you in to this account. Linking never changes what you may do.

**Unlink** takes an identity away again, after the same question. Your last way in stays: Vigil refuses to unlink the only thing that still signs you in.

## Turning password sign-in off {#password-sign-in}

With a provider in place you can make it the only way in: **Settings › Sign-in › Password sign-in**. The switch can be turned off only when both of these hold, so that you cannot lock yourself out:

1. a provider is on and has passed a test sign-in;
2. your own account is linked to that provider.

While it is off:

- the sign-in page shows only the providers. With exactly one it goes there by itself after a moment; **Stay here** stops it, and so does opening `/?stay`;
- a username and password sign nobody in, a directory account included; neither does a passkey on its own;
- nobody can sign up, or set or change a password;
- API keys, service users and the CLI signed in with a key work as before;
- you cannot turn off or remove the last provider you are linked to.

Accounts with no identity at a provider cannot sign in until one is linked, so have people link theirs before you turn passwords off.

### Locked out

If the provider stops working while passwords are off, turn them back on from Core's host. The command needs the data directory, so nobody can run it over the network:

```sh
docker exec -it vigil vigil enable-password-sign-in              # in Core's container
VIGIL_DATA_DIR=/var/lib/vigil node packages/core/src/main.ts enable-password-sign-in   # from source
```

It changes nothing else: providers, identities and passwords stay as they are. It is recorded in Activity and in the audit log. If you have also forgotten your password, [reset it](./users#locked-out) next.

## Two-step sign-in

An account with a code or a passkey set up in Vigil is asked for it after the provider's sign-in, so a provider never weakens it. See [Two-step sign-in and passkeys](./two-step).

If your OpenID Connect provider already asks for a second factor, an admin can turn on **Trust the provider's two-step check** in the [security policy](./policies#two-step-sign-in): a sign-in then counts as two-step when the ID token's `amr` claim holds `mfa`, `otp`, `hwk` or `swk`. A token without that claim is still asked, and so is every OAuth 2.0 sign-in.

## What Vigil checks

- The sign-in uses the authorization code flow with PKCE. Its `state` and `nonce` are random, work once, last ten minutes, and are tied to the browser that started the sign-in.
- Each provider has its own redirect address, and an answer that names another issuer is refused.
- An ID token must be signed by one of the provider's published keys with an asymmetric algorithm, name Vigil's client as its audience, be current, and carry this sign-in's nonce.
- Access, refresh and ID tokens are used for one request and never stored or logged.
- After signing in you land on a page of Vigil, never on another site.
- Every change to a provider, every sign-in and failure, every pending account, approval, link and unlink is in the [audit log](./audit-log).

## Related

- [Users, groups and roles](./users)
- [Two-step sign-in and passkeys](./two-step)
- [Sessions](./sessions)
- [Hardening](./hardening)
- [Directory sign-in (LDAP)](./ldap)
- [API: sign-in providers](/reference/api/security#sign-in-providers)
