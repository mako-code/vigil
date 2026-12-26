---
title: Auto update and newer tags
---

# Auto update and newer tags

Images move on: a tag you run gets a new digest, or a newer tag comes out. Vigil can tell you when that happens, and deploy it for you, after a delay you choose. This works the same for a compose app and for an [image app](./apps#one-image).

## Polling for newer images

Turn on **Check for newer images** (`check_updates`) and Vigil asks the registry, every five minutes (`VIGIL_RESOURCE_POLL_INTERVAL_S`), whether each image has a newer digest under the same tag. An image pulled on the server (by anything, even by hand) is checked at once too. A newer image shows on the app's page and in its list, and opens an **AppImageUpdateAvailable** alert. An auto update pulls the newer image whatever the server's [pull policy](./apps#pull-policy).

Check now with **Check for newer images** in the app's menu, or `CheckAppForUpdate`. To check them all at once, press **Check for updates** at the top of the **Apps** list (`CheckAppForUpdate` with the pattern `*`); it says what it found, such as "Newer images for 2 of them".

## Auto update

Turn on **Update automatically** (`auto_update`) and Vigil deploys the newer image when it finds one. The deploy is a normal one: it is verified, can roll back, and raises **AppAutoUpdated** so you hear of it.

| Setting | YAML | |
|---|---|---|
| Check for newer images | `check_updates` | look for newer images |
| Update automatically | `auto_update` | deploy them |
| Wait before updating | `auto_update_delay_minutes` | wait this many minutes after a newer image first appears (0: at once); each service waits from when its own newer image was found |
| Redeploy every service | `auto_update_scope: all` | an app redeploys all its services, not only the ones with a newer image (`changed`, the default, redeploys only those). It starts once none of its newer images still waits, and leaves alone what **Never auto update** names |
| Never auto update | `auto_update_except` | services an auto update leaves alone |
| Update only during | `auto_update_windows` | the windows an auto update may deploy in (none: whenever a newer image is found); see [Update windows](#update-windows) |

```yaml
kind: App
name: web
config:
  check_updates: true
  auto_update: true
  auto_update_delay_minutes: 60     # let a bad release be pulled before we take it
  auto_update_except: [db]
```

When a registry does not answer, or refuses the account, the app's service says why it could not be checked. An update found before stays, and so does its waiting time.

When an update fails and is rolled back, or you roll it back yourself, Vigil does not bring that same image (or tag, or build version) again by itself. On a swarm, Vigil remembers which image failed even if another check ran during the deploy. The failed image still shows as a newer image. Vigil deploys the next one as usual, and you can choose **Deploy** to try the failed one again.

The service stays on the image it runs while Vigil updates the app's other services, also with **Redeploy every service** and when an updated service depends on it. The run says so: "web stays on the image it runs: it was rolled back from the newer one." Your own **Deploy** of the app or the service ends that. When Vigil cannot tell which image the app's files would start (a variable set by another env file or by the command wrapper, say), a service that was rolled back is left alone until you deploy it.

An auto update runs as whoever last saved the app, with what they may do now. With a [vulnerability policy](/security/scans#policies), its new image is scanned first, and an image that breaks the policy is held up while what runs keeps running.

A fresh Vigil also has a **Global auto update** workflow, tagged `system`, that runs `RunAutoUpdates` every day at 03:00: it checks every app that checks for updates, and deploys those set to auto update. It is an extra pass, not a window: an app set to auto update still updates as soon as the five-minute check finds a newer image (after its **Wait before updating**), unless it has [update windows](#update-windows). Change the workflow's schedule, or turn it off, like any [workflow](/automation/workflows).

## Update windows {#update-windows}

An app that should only change at quiet hours gets **Update only during** windows, under **Update automatically** in its **Image updates** settings (`auto_update_windows`). Each window is daily, weekly or once, starts at a time in a time zone (Core's when it names none) and lasts some minutes, as [maintenance windows](/observability/maintenance) do.

```yaml
kind: App
name: web
config:
  auto_update: true
  auto_update_windows:
    - { name: Sunday night, schedule_type: Weekly, day_of_week: Sunday, hour: 3, minute: 0, duration_minutes: 120, timezone: Europe/Berlin }
```

Inside a window, an auto update deploys as soon as a newer image is found (after its **Wait before updating**). Outside every window, the newer image is still found and shown, and opens an **AppImageUpdateAvailable** alert that says it updates in its next window; the app's **Overview** says when that opens, such as "A newer image is out for web: it updates in its next window, in 3 hours". The update waits, and deploys at the first check inside the next window, the 03:00 **Global auto update** run included.

- Make each window at least as long as the time between two checks (five minutes unless `VIGIL_RESOURCE_POLL_INTERVAL_S` says otherwise), or a check may never fall inside it.
- A window turned off counts as none; with every window off (or none at all), an auto update deploys whenever it finds a newer image.
- An app you stopped or destroyed is not updated by itself: an update would start it again. Its next deploy brings the newer image.
- A window holds auto updates only. A deploy you run, a push or a schedule deploys whenever it runs.

## Following newer tags

Polling finds a new digest of the tag you run. To move to a newer **tag** (`1.27.2` → `1.27.3`, or `16` → `17`), give a rule to follow:

| Rule | Picks |
|---|---|
| `stable` | the highest release |
| `3.x`, `1.2.x` | the highest release of that major (and minor) |
| `^1.2` | at least 1.2, same major |
| `~1.2.3` | at least 1.2.3, same major and minor |
| `/1\.2\d\.\d+-alpine/` | the highest tag the whole pattern matches |

It is called **Follow newer tags**. An app takes one rule per service (`follow_tags`), `service=rule` a line, with `*` for every service:

```yaml
kind: App
name: web
config:
  follow_tags: |
    web=1.x
    *=stable
  follow_prereleases: false
```

The picked tag keeps your tag's shape: `1.25.3-alpine` follows to `1.25.4-alpine`, never to `1.25.4`, and `v1.2` to `v1.3`. Numbers compare as numbers (1.9 is older than 1.10). Pre-releases (`-rc1`, `-beta.2`) count only with **Prereleases too** (`follow_prereleases`).

A newer tag shows as `1.9.0 → 1.10.0` beside the service, with a link to the image's release notes when its labels name its source. Auto update applies it where Vigil can write the tag: an image app's image, a compose file written in the app, or a variable in the app's environment that holds the tag (`WEB_TAG=1.9.0`, used as `${WEB_TAG}`). A tag written in a compose file in git or on the server is reported and alerted, never applied: change the file.

A newer tag that fails, or cannot be pulled or started, is tried once: it is taken back out of the app, which keeps naming the version it runs, and the next newer tag is deployed as usual. After you roll back by hand, the app's settings still name the version you left; following goes on from there: `1.0.0` runs, the compose file says `1.1.0`, and `1.2.0` is the next one deployed.

## Private registries {#private-registries}

Vigil signs in with the app's registry account at that account's registry only. An image from another registry is asked for without it.

Core reads tags itself, from public registries. A registry on your network is read when:

- an admin has added a registry account for its host (**Settings › Git and registry accounts**; https), or
- its `host[:port]`, as your images name it, is in `VIGIL_REGISTRY_ALLOW`: it may then be private, and is asked over plain http when it does not speak https.

```yaml
    environment:
      VIGIL_REGISTRY_ALLOW: registry.lan:5000,10.0.0.9:5000
```

A check runs only while whoever last saved the app still has **Attach** on its server; otherwise its page says it was not checked, and why.

## Related

- [Verify and roll back](./deploy-safety)
- [Vulnerability policies](/security/scans#policies): hold up an update with known vulnerabilities.
