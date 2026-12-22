---
title: Maintenance windows
---

# Maintenance windows

A **maintenance window** is a time when you expect trouble: a server's planned restart, a database upgrade, a network change. During one, alerts are still opened and recorded, but nothing is sent, so nobody is woken for work you planned.

## Where they go

| On | Keeps quiet |
|---|---|
| A **server** | the alerts about that server, and its apps, builds and sandboxes |
| A **swarm** | the alerts about that swarm and the apps on it |
| A **notification channel** | everything that notification channel would send |

Add one in the Settings of the server, swarm or notification channel. A server, swarm or notification channel with a window open now says **In a maintenance window** in its header.

## A window

```yaml
kind: Server
name: web-1
config:
  maintenance_windows:
    - name: Sunday patching
      description: OS updates and a reboot
      schedule_type: Weekly
      day_of_week: Sunday
      hour: 3
      minute: 0
      duration_minutes: 90
      timezone: Europe/Berlin
      enabled: true
```

| Field | |
|---|---|
| `schedule_type` | `Daily`, `Weekly` (on `day_of_week`) or `OneTime` (on `date`, `YYYY-MM-DD`) |
| `hour`, `minute` | when it starts |
| `duration_minutes` | how long it lasts |
| `timezone` | an IANA timezone; empty uses Core's |
| `enabled` | off keeps it without using it |

A window that starts late in the evening runs on past midnight for its whole length.

For a one-off upgrade tonight:

```yaml
kind: Server
name: db-1
config:
  maintenance_windows:
    - name: Postgres 17 upgrade
      schedule_type: OneTime
      date: 2026-11-28
      hour: 22
      minute: 30
      duration_minutes: 60
```

## What still happens

- Alerts **open and resolve** as usual, and show on the Alerts page: you can see what happened during the window.
- Uptime checks keep running; deploys, schedules and auto updates are not held.
- A server's windows work the other way for [upgrading its agent](/operations/upgrading#maintenance-windows): it is upgraded only inside one, unless you upgrade it now anyway.
- **Send a test** on a notification channel in a window says so, and sends nothing.

## Related

- [Alerts and notification channels](./alerts)
- [Schedules](/automation/workflows#schedules): the same timezones.
