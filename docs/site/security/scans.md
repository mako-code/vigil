---
title: Vulnerability scans
---

# Vulnerability scans

Vigil scans images for known vulnerabilities with [Trivy](https://trivy.dev), on the server the image is on. Scan one image by hand, or have a server scan every image its containers use once a day and alert you when a fixable vulnerability turns up.

## Scanning an image

The scan button on an image's row on a server's **Images** tab (it says **Scan** and the image's name, or **Scan … again** once it has been scanned) runs a scan (`ScanImage`), and the row's scan result opens its findings; an app's services show their images' last one:

```sh
vigil run ScanImage local image=nginx:1.27
```

The result counts findings by severity (critical, high, medium, low) and lists them, the most severe 2,000 kept, each with its package, installed and fixed versions. Scanning needs **Operate** on the server; reading results needs **View**. One scan runs per server at a time.

### How a scan runs

The agent saves the image to a file and runs Trivy on it in a throwaway container, with no network and no access to Docker's socket. Trivy's vulnerability database is kept in a volume (`vigil-trivy-cache`), so only the first scan on a server downloads it. The scanner image is pinned by digest (`aquasec/trivy:0.77.0`); `VIGIL_SCANNER_IMAGE` on the agent changes it.

## Scheduled scans

Turn on **Scan the images in use daily** in a server's settings (`scan_images`) and Vigil scans the images its running containers use, once a day, one at a time. When a scan finds vulnerabilities that **have a fix** at or above the server's **alert severity** (`scan_alert_severity`: high by default), an **ImageVulnerabilities** alert opens for that image. A clean scan resolves it, and so does the image no longer being used.

```yaml
kind: Server
name: web-1
config:
  scan_images: true
  scan_alert_severity: CRITICAL     # CRITICAL, HIGH, MEDIUM or LOW
```

Only findings with a fix count toward the alert: there is something to do about each of them. The alert reports; a [policy](#policies) is what holds an update up.

## Vulnerability policies {#policies}

A **vulnerability policy** holds up an update whose new image breaks it. Before an auto update (or a newer tag you apply) deploys, Vigil pulls the new image onto the server and scans it there; if the scan finds what the policy forbids, nothing moves: the config keeps its tag and what runs keeps running.

Core has one policy, in **Settings › Vulnerability policy**, under **Sign-in and security** in Settings' navigation. Admins change it; everyone else reads it there, with its settings shown as values. It holds nothing up until you choose a severity. Choosing **Never** asks first, since nothing is held up from then on.

| Setting | | YAML |
|---|---|---|
| Hold up at | never (the default), critical, high or critical, medium or worse | `scan_block_severity`: `none`, `CRITICAL`, `HIGH`, `MEDIUM` |
| Only findings with a fix | count only vulnerabilities that have a fixed version | `scan_fixable_only` |
| All deploys | scan before every deploy, not only updates | `scan_every_deploy` |
| Ignore | findings that never count, written like a `.trivyignore` | `scan_ignore` |

An app can have **its own policy** on its Settings tab (`scan_policy_own: true`), which it then works under instead of Core's. Core's ignore list and its own add up.

```yaml
kind: App
name: shop
config:
  scan_policy_own: true
  scan_block_severity: HIGH
  scan_fixable_only: true
  scan_ignore: |
    # a false positive in the base image: the vulnerable code is never loaded
    CVE-2026-20977
    # fixed upstream next week; count it again after the end of the month
    CVE-2026-21410 exp:2026-12-31
```

An ignore line is an id, then `exp:YYYY-MM-DD` to count it again after that day; the reason goes after `#` or on the comment line above.

### What gets scanned

- every **auto update**, of a newer digest or a newer tag;
- applying a **newer tag** by hand (`DeployApp` with `follow`);
- with **All deploys** on, every deploy, including a roll back you ask for and one a [CI webhook](/deploying/webhooks) starts with a new image. A CI deploy that is held up leaves the app's image as it was; Deploy anyway runs the image the CI sent and saves it then.

What is scanned is what the deploy is about to start, with your latest edits, its environment and the services it depends on. A service behind a compose profile counts when the deploy names it. Some images are only known once the app's files are on the server: one the deploy builds, or one a **Command before deploy** or a wrapper names. Those are scanned then, before any container is stopped or started. This needs an agent of 1.1.4 or later; with an older one the run says that such an image was not scanned.

When a deploy fails and Vigil puts the last good release back in the same run, that is never held up. An image that cannot be scanned is held up the same way as one that breaks the policy.

### When an update is held up

The run fails its **Scan** stage in plain words:

```txt
▸ Scan
ghcr.io/acme/api:1.4.3 has 2 critical vulnerabilities with fixes (CVE-2026-20977, CVE-2026-21410);
the update was not applied. What runs now keeps running. Allow it once (Deploy anyway), ignore them,
or change the policy.
```

An **Update held up by a scan** alert (`ImageUpdateBlocked`) opens on the app, and its Overview shows a card with the held-up image's findings, ranked. An auto update held up is not tried again for the same images under the same policy for a day (`VIGIL_SCAN_HOLD_S`).

Then you can:

- **Deploy anyway**: run the held-up update once, as it was. It needs **Manage** on the app, asks first, works once per held-up run (a second try is refused with 409 before anything runs: `… already deployed that run anyway (run …)`), and the run says who allowed what (`DeployApp` with `anyway`, the held-up run's id).
- **Ignore** the findings in the policy, with a reason and an end date.
- **Change the policy**.

## Reading a scan

Findings are ranked by severity, then whether a fix exists, then whether the vulnerability is **known exploited**. Known-exploited marks come from Trivy's own data, and from a copy of CISA's list on Core's disk if you put one there (`<data dir>/kev.json`, or `VIGIL_KEV_FILE`); nothing is fetched.

**Export CSV** on any scan's results downloads its findings, ranked (`ExportImageScanCsv`).

## Related

- [Containers, images and networks](/fleet/docker#images)
- [Alerts › Alert types](/observability/alerts#alert-types)
- [API: vulnerability scans](/reference/api/security#vulnerability-scans)
