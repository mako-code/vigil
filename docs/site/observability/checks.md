---
title: Uptime and certificate checks
---

# Uptime and certificate checks

A **check** keeps asking whether what an app serves still answers: an HTTP request that must return the right status (and, if you like, hold a word), or a TCP connection that must open. Checks run from the server the app runs on, so they reach ports published only there. An https check also watches its certificate and warns you before it ends.

## Adding a check

An app's **Settings** tab → **Checks** → **Add a check**. An app has at most 20.

```yaml
kind: App
name: shop
config:
  checks:
    - name: home
      kind: http
      url: https://shop.example.com/
      expect: 200-399
      keyword: Add to cart
      interval_s: 60
      retries: 1
      tls_warn_days: 14
    - name: postgres
      kind: tcp
      host: 127.0.0.1
      port: 5432
      interval_s: 30
```

| Field | | Default |
|---|---|---|
| `name` | what the check is called; each check of an app needs a name of its own | `web` |
| `kind` | `http` (a request) or `tcp` (a connection) | `http` |
| `url` | HTTP: the address to ask | |
| `host`, `port` | TCP: where to connect | |
| `expect` | HTTP: the status codes that pass: `200-399`, `200,204`, `2xx` | `200-399` |
| `keyword`, `keyword_absent` | HTTP: a word the answer must hold (or must not) | |
| `interval_s` | seconds between probes, 5 to 86,400; a shorter one counts from the save | 60 |
| `timeout_s` | seconds a probe may take, 1 to 120 | 10 |
| `retries` | failures in a row that are forgiven | 1 |
| `tls_warn_days` | HTTPS: warn this many days before the certificate ends (0: never, and an open warning closes) | 14 |
| `tls_verify` | HTTPS checks verify the certificate and host name before sending the request. Turn this off only for trusted test endpoints without credentials. | on |
| `enabled` | off keeps the check without probing | on |

A check's address may use plain values as `${{ secrets.NAME }}`, never a secret: its address shows in its results. A check that names a secret is refused when you save it, and one whose value was made a secret later is held.

## What it raises

- **CheckFailing** (Critical) opens when a check fails more times in a row than its retries forgive. One alert per app names every check of it that is down, and resolves when the last one passes; its end names every check that was down while it was open.
- **CertificateExpiring** opens when an https check's certificate ends within `tls_warn_days` (Warning; Critical under three days, or past its end), and resolves once a fresh certificate is seen.

An app's **Alert when its state changes** switch keeps both quiet, and its server's [maintenance windows](./maintenance) hold their sending.

## Results

An app's Overview shows each check's state, its last answer and time, and its recent results. Every result is kept for 48 hours, and hourly totals for 90 days (`GetCheckHistory`). **Run now** beside a check probes it at once (`RunCheck`; without a `name`, it probes every check of the app).

```sh
vigil read ListChecks '{"app": "shop"}'
vigil run RunCheck shop
```

## When a check is held

A check shows **Held**, with why, and probes nothing, when:

- the app was never deployed, or was last stopped, paused or destroyed (**Run now** still probes it, since you asked);
- whoever last saved it no longer has **Attach** on its server, or its swarm (a check is that person's text, run on that server). Someone with Attach saves it again to start it.

After Core restarts, checks start spread over their first interval (15 seconds at most), never all at once, and at most 10 probes a second go to one server.

## Related

- [Verify and roll back](/deploying/deploy-safety): the check made once, right after a deploy.
- [Alerts and notification channels](./alerts)
