---
title: Sharing a secret once
---

# Sharing a secret once

A share link lets someone read a password or message once. The recipient needs access to the same Vigil address you use. If you connect through a private network, they need access to that network too.

## Create a link

Open Vigil over HTTPS. Choose one of these starting points in **Secrets**.

- **Share once** opens a box for a password or private message. You can paste multiple lines, up to 64 KiB of UTF-8 text. The message stays out of your saved secrets. The link defaults to one hour.
- For a saved value, open the secret and choose **Share**. Select the environment. You need **Reveal** for a secret or **View** for a plain value. Vigil asks for the secrets password if you need to unlock your session.

1. Choose how long the link **Works for**. Your administrator can limit the choices.
2. Turn on **Sign-in required** to restrict access to people signed in to Vigil. Anyone who meets that condition and has the link can open it.
3. Choose **Create link**, then **Copy link**. You cannot retrieve the complete link again after closing the dialog.
4. Send the full link privately. Treat it like the password itself. If you sent it to the wrong person, go to **Secrets › Share links not yet opened**. Match the first eight characters after `/share/` and choose **Take back**.

A link nobody opened yet stops working when it expires, when you take it back, when an admin turns sharing off, and when your account is [deactivated](/security/users#deactivating-someone) or deleted.

### A link made from a saved secret ends with its value {#ends-with-its-value}

A link you made from a saved secret (**Share** on the secret) is tied to that secret in that environment. Vigil takes the link back at once, before anyone opened it, when:

- the secret's value in that environment **changes** (a new value typed in, a rotation, an import, a blueprint's sync),
- the value is **rolled back** to an earlier version, or the environment is restored to an earlier moment,
- the value or the whole secret is **deleted**,
- the **environment** is deleted.

For example, you share `/shop/DB_PASSWORD` from **Production** with a contractor, then learn the link went to the wrong address. Rotate the secret: the link is dead the moment the new value is saved, and there is nothing else to do.

Whoever opens such a link sees **This link was taken back** and is asked to get a new one from you; the page never says what happened to the secret. In **Secrets › Share links not yet opened** the link stays listed until it would have expired, marked **Taken back** with the reason ("taken back 2 minutes ago: its secret changed"), and the [audit log](/security/audit-log) has one `secret.changed` event for the secret, with how many links ended and why. To hand out the new value, create a new link.

A change to the same secret in another environment, or to a server's own override of it, ends nothing: those are other values. A link for a message you typed into **Share once** belongs to no saved secret and is never taken back this way.

You can have 200 links waiting at once. Past that, Vigil asks you to take one back or wait until one is opened or expires.

## Open a link

A share link opens a small page of its own, in English or German by your browser's languages and in your system's light or dark theme. You do not need an account, unless the sender asked for sign-in.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/share-link-dark.jpg">
  <img src="../public/shots/share-link-light.jpg" alt="The page a share link opens: Someone shared a secret with you, and Show the secret">
</picture>

Opening the page leaves the message available: nothing is read until you choose **Show the secret**. Vigil removes the encrypted message as it returns it to your browser, so the first request gets the message. Reloading the page or following the link again cannot recover it. Once the message is shown, the key is taken out of the address bar.

Choose **Copy** if needed, then **Clear value** to remove the message from the page. Leaving the page removes it too. Clearing the page leaves the clipboard unchanged. A one-time link cannot prevent someone from keeping a copy.

What the page can say instead:

| The page says | What happened | What to do |
|---|---|---|
| **This link is used up** | The message was opened already, the link expired or was taken back, or the address is not a link Vigil made. Vigil gives the same answer for all of them. | Ask the sender for a new link. |
| **This link was taken back** | The saved secret the link was made from [changed or was deleted](#ends-with-its-value). | Ask the sender for a new link. |
| **This link is missing a part** | The address was cut short: the part after `#` is the key, and without all of it nothing can be read. Nothing was asked of Vigil. | Copy the whole link again, `#` and everything after it included. |
| "Sign in to Vigil in a new tab." | The link is only for people signed in to Vigil. The link stays as it was. | Choose **Sign in**, sign in in the new tab, return to the first tab and choose **Show the secret** again. |
| "Too many tries. Wait a minute." | Vigil answers 30 requests for a message a minute from one address, whatever links they name. The link stays as it was. | Wait a minute and choose **Show the secret** again. |
| "Vigil did not answer." | The request did not get through, or Vigil could not answer. | Check your connection and choose **Show the secret** again. |
| **This could not be decrypted** | Vigil returned the message, but the key in your link does not open it. The link is used up. | Ask the sender for a new link. |
| **Decryption unavailable** | Your browser cannot decrypt on this page, usually because the page was not opened over HTTPS. The link stays as it was. | Open the full link over HTTPS in a current browser. |

The page needs JavaScript, because your browser does the decrypting. With JavaScript off it says so and reads nothing.

## What Vigil can see

For a message you type in **Share once**, the sender's browser creates a fresh AES-256-GCM key and encrypts the text. Core receives the encrypted message, the expiry and the sign-in choice. The key travels in the part of the link after `#`, which browsers omit from HTTP requests. The recipient's browser uses it to decrypt the message.

For a saved secret, Core already holds the original value. The browser requests it through the usual access checks and encrypts it with a new key for the link. Core checks that the version still matches before it accepts the encrypted message, and remembers which secret, environment and version the link came from, so it can [take the link back](#ends-with-its-value) when that value changes. If the value changed, create a new link.

Vigil records link creation and opening in the [audit log](/security/audit-log) as `secret.shared` and `secret.share_viewed`. The records omit the value and the link key. Reading a saved secret also records `secret.revealed`.

The page a link opens is served to people who are not signed in, so it has rules of its own, tighter than the app's:

- It loads nothing from any other host, and asks Vigil for nothing until **Show the secret**.
- The key stays in your browser's memory. The page writes nothing to the browser's storage, and takes the key out of the address once the link is used up.
- Browsers and proxies are told never to keep the page (`Cache-Control: no-store`), search engines never to index it, and it sends no referrer and opens in no frame. Its [Content-Security-Policy](/security/hardening#content-security-policy) allows scripts and styles from Vigil's own files only.
- An [installed Vigil app](/start/app) leaves the page and its request to the network: nothing of a share link is kept for offline use.

## CLI and API

To share a stored secret from the CLI, run the following command. Add `--sign-in` to require sign-in.

```sh
vigil secrets share DB_PASSWORD --env staging --hours 2
```

The CLI reads the saved value with your permissions, encrypts it locally and adds the key to the link on your device.

For older API clients that send a stored secret reference without ciphertext, Core encrypts the value and returns the complete link. To encrypt in your own client, send `CreateSecretShare` the base64url encoding of the 12-byte nonce, ciphertext and 16-byte authentication tag as `ciphertext`. Append `#` and the base64url-encoded 32-byte key to the returned path in your client. For a saved value, include `from` with its ID, environment and version.

`ListSecretShares` lists unused links. `RevokeSecretShare` takes one back. A link its secret's change took back stays in the list with `ended_at` and `ended_reason` (`secret_changed`, `secret_rolled_back`, `secret_removed` or `environment_deleted`) until it would have expired; asking for it at `/share/<id>` answers `410`.

## Set the sharing policy

In **Settings › Security policy › Sharing**, an admin can set **Share links** to **Anyone with the link**, **Only for someone signed in** or **Off**. **A link lasts at most** caps the lifetime at up to 24 hours. Turning sharing off destroys every unopened link and records the change.

To limit links to four hours and require sign-in from the CLI, run the following command.

```sh
vigil write SetSecretsPolicy '{"sharing": {"max_hours": 4, "require_sign_in": true}}'
```

## Related

- [Access](./access)
