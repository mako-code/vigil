---
title: Installing Vigil as an app
---

# Installing Vigil as an app

Vigil can be installed on a phone or a computer as an app of its own: its own icon and window, opening at once, and alerts as notifications through a [Browser notifications notification channel](#notifications). It is the same Vigil, served by your Core; nothing else to install.

::: warning Needs https
Installing and notifications work only when Vigil is opened over **https**, or at `localhost` on the machine itself. On plain http under any other name, browsers offer neither: put Core behind a reverse proxy with a certificate and set `VIGIL_PUBLIC_URL` to its https address ([Hardening](/security/hardening)).
:::

## Install it {#install}

| Where | How |
|---|---|
| Chrome, Edge (computer or Android) | **Your account › Appearance › Install Vigil as an app** (the account menu's **Appearance…**), shown when the browser offers it; or the install icon in the address bar |
| Safari on iPhone and iPad | Share, then **Add to Home Screen**; open Vigil from there |
| Safari on a Mac | File, then **Add to Dock** |
| Firefox (Android) | the menu, then **Install** |

Vigil never asks on its own: the offer waits on Your account › Appearance.

## What it keeps on the device {#offline}

The first visit stores the files needed to open Vigil offline, including its styles, fonts and icons. Other pages and tools, such as the terminal and code editor, load as you use them. It never keeps anything it reads from Core: no apps, logs, alerts or secrets are stored, and the API, the documentation, the MCP server and the live connection always go to Core.

Without a network, or when Core is down, the app opens and says **Core can't be reached**, with Core's address; it shows nothing from before, and comes back by itself when Core answers.

After a Core upgrade, Vigil checks for a new version when you return to the app. Save your changes, then select
**Reload** when you see **A new version of Vigil is ready**.

If a page or the Settings menu stops loading during an upgrade, check your connection and select **Reload**.
Vigil checks for the new version and reopens the same address. If only a section failed to fetch its data,
**Try again** refreshes that section while you stay on the page.

## Browser notifications {#notifications}

A **Browser notifications** notification channel sends its alerts as notifications to every browser turned on for it: your phone with Vigil installed, a laptop, a desktop.

1. An admin makes one: **Alerts › Channels › New notification channel › Browser notifications**. Like every notification channel it can take only some levels, types or resources ([Which alerts it sends](/observability/alerts#which-alerts-it-sends)).
2. On the channel's **Endpoint** tab, under **Browsers**, press **Turn on** beside **This browser** and allow notifications. Do it on each device; on an iPhone or iPad, from Vigil installed on the home screen.
3. **Send a test**: it arrives on every browser turned on.

Pressing a notification opens the alert's page in Vigil. A critical alert stays on screen until it is read.

Who gets what:

- Anyone who may read the notification channel turns it on in their own browsers, and sees only their own; admins see and turn off every browser.
- A browser gets an alert only while its person may read what the alert is about: turning a notification channel on shows nobody more than the Alerts page would.
- A browser its push service has forgotten (notifications turned off in the browser, its data cleared) is removed at the next send, and the channel's Deliveries say so.

How it works: each alert goes to the browser's push service (the browser's maker runs it), encrypted for that browser alone (RFC 8291) and signed with Core's key (VAPID, RFC 8292). The push service cannot read it. Core makes its key pair the first time anyone turns notifications on and keeps it in `keys/vapid.json` in its data directory: back it up with the rest of `keys/`. A new key pair (the file removed) means every browser turns its notifications on again. `VIGIL_PUSH_CONTACT` tells push services whom to write to about this Core ([Configuration](/start/configuration)).

If it doesn't work:

| What the row says | What to do |
|---|---|
| Needs https or localhost | open Vigil at its https address |
| Blocked in this browser's settings for this site | allow notifications in the site's settings (the icon beside the address), then **Turn on** again |
| Install Vigil as an app first | on iPhone and iPad, notifications come only to Vigil on the home screen |
| This browser has no web notifications | use another browser |

## Related

- [Alerts and notification channels](/observability/alerts)
- [Configuration](/start/configuration)
- [Hardening](/security/hardening)
