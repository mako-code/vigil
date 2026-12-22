---
title: Alerts and notification channels
---

# Alerts and notification channels

Vigil watches your fleet and opens an **alert** when something needs a person: a server it cannot reach, a disk filling up, a deploy that failed, a container that stopped. An alert stays open until what caused it is resolved, and closes by itself then. A **notification channel** sends alerts somewhere you will see them: Slack, Discord, ntfy, email, and eight more.

## Alerts

**Alerts** (under Watch) has three tabs: what is open, what happened, and where alerts go.

- **Open** lists every open alert, worst first: each shows its type's icon in its level's colour, what happened, where and for how long. The chips above the list filter by level (**Critical 3**, **Warning 1**), and the card says how many are open. Press an alert to open its record under it: its detail, how such an alert is usually resolved, which notification channels it was sent to, and what came before on the same resource. Beside them are the last two weeks (a bar a day, once two days had alerts), where alerts go (each channel with what it takes; **All notification channels** opens the Channels tab), and the resources with the most alerts (once one has two or more).
- **History** lists resolved alerts and one-off events, newest first. Filter by **All alert types** or **All resources**. Use **Show 50 older** to go further back, then select an alert to see its record.
- **Channels** holds the [notification channels](#notification-channels).

**The last two weeks** counts alerts you can view that opened today or in the previous 13 calendar days in your browser’s time zone. Open and resolved alerts each count once. **Most alerts** uses the same period and lists up to five resources with at least two alerts. Both reports include all matching stored alerts. Paging through History or filtering either list leaves the reports unchanged.

Open a row in **Open** or **History** to see **Deliveries**. Each attempt shows the channel, the time and the outcome. For an alert that stays open until it clears, you can tell the original notification from the resolution. You only see attempts for channels you can view. Older attempts may have expired under your retention settings.

Use **Copy alert link** in an expanded row to share the exact record. The link opens that alert even after it moves off the first page. Readers need permission to view the alert. **Earlier alerts** links to preceding alerts on the same resource in the loaded list.

Use **Send an alert** to write a [custom alert](#your-own-alerts). Choose a level and enter a message. The dialog shows how many channels will receive it. By default Vigil uses every matching channel you can operate. If you can operate none, the button is not there.

To limit the audience, select **Choose channels** and pick one or more names. Changing the level removes picks that no longer match. If none remain, choose another channel or select **Use all matching**. Channels in maintenance are skipped. When all the selected channels are in maintenance, **Record alert** saves a history entry without notifying anyone.

The bell counts open alerts across all tags. The Dashboard narrows resource alerts to [the tags you select](/start/first-steps#dashboard). If an alert refresh fails, the bell shows an exclamation mark. Open it to see when Vigil last checked the list and choose **Try again**. If Vigil has never received the list, it reports that alerts are unavailable.

An alert reads in your language on every page that shows it, whatever language Core or its notification channels speak ([Language](/start/language#alerts-on-pages)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/alerts-dark.jpg">
  <img src="../public/shots/alerts-light.jpg" alt="Alerts: what is open, worst first, beside the last two weeks, where alerts go and what has the most">
</picture>

Each alert has a **level**:

| Level | |
|---|---|
| **Critical** | needs someone now: a server unreachable, a disk at 95%, a failing uptime check, a sandbox that crashed |
| **Warning** | needs a look: a deploy failed, a newer image is out, a disk at 75% |
| **Notice** | for the record: a scheduled run, a resolution. The API and the CLI call this level `Ok` |

A resolved alert keeps the level it reached, and notification channels are told when it resolves: always after they were told it opened, also when a channel is slow or Core restarts in between. A channel that was told an alert opened is told it ended whatever its levels: one for Critical alone hears the end too, sent as Notice. After a restart a channel may hear an opening twice, with the same delivery id. **Dismiss** (`CloseAlert`) resolves one by hand, from the Alerts page, the bell or the Dashboard. No channel is told of that, nor is one whose maintenance window was still holding the alert. An admin may dismiss any alert, anyone else the alerts of what they manage; Core's own alerts (such as Core downgraded) are an admin's to dismiss, so nobody else is offered it. Resolved alerts are kept for 30 days (`VIGIL_KEEP_ALERTS_FOR_DAYS`).

## Alert types {#alert-types}

| Type | Named in the app | Opens when |
|---|---|---|
| **Servers and swarms** | | |
| `ServerUnreachable` | Unreachable | Core cannot reach a server's agent |
| `ServerCpu` | CPU | CPU use is over the server's thresholds (90% Warning, 99% Critical) |
| `ServerMem` | Memory | memory use is over its thresholds (75%, 95%) |
| `ServerDisk` | Disk | a disk's use is over its thresholds (75%, 95%) |
| `ServerVersionMismatch` | Agent version | the agent's version differs from Core's |
| `SwarmUnhealthy` | Swarm unhealthy | a swarm's managers report it unhealthy, or none of them can be asked, twice in a row (after Core starts, agents get 45 seconds to connect first) |
| `ImageVulnerabilities` | Image vulnerabilities | a scheduled scan finds fixable vulnerabilities at the server's severity |
| **Apps and sandboxes** | | |
| `ContainerStateChange` | Container state | a container of an app stopped, died or turned unhealthy |
| `AppStateChange` | App state | an app is no longer running as deployed |
| `AppImageUpdateAvailable` | App image update | a newer image is out for an app's service |
| `AppAutoUpdated` | App auto-updated | Vigil deployed a newer image by itself |
| `SandboxStopped` | Sandbox stopped | a sandbox stopped, crashed or vanished without Vigil asking |
| **Deploys and checks** | | |
| `AppDeployFailed` | App deploy failed | an app's deploy failed (until the next good one) |
| `ImageUpdateBlocked` | Update held up by a scan | a [vulnerability policy](/security/scans#policies) held up an update; no deploy-failed alert opens beside it |
| `CheckFailing` | Check failing | an [uptime check](./checks) failed more often than its retries allow |
| `CertificateExpiring` | Certificate ending | an https check's certificate ends within its warning days |
| **Runs** | | |
| `BuildFailed` | Build failed | a build failed, or Core restarted during it |
| `WorkflowFailed` | Workflow failed | a workflow's run failed (when its failure alert is on) |
| `ScheduleRun` | Scheduled run | a schedule started a workflow (when its schedule alert is on) |
| `VolumeBackupFailed` | Volume backup failed | a volume backup failed (until the next good one) |
| `VolumeRestoreIncomplete` | Volume partly restored | a restore cleared a volume and [was cut off](/fleet/volumes#when-a-restore-is-cut-off) before it had filled it: Critical, until a restore of that volume is through, the volume is gone, or you dismiss it. Dismissing it says that the volume is fine as it is: Vigil starts what it had left stopped, and backs the volume up again |
| `BlueprintChangesPending` | Blueprint pending | a blueprint has changes waiting to be applied |
| `BuildMachineLeftRunning` | Build machine left running | EC2 refused to terminate the instance an [AWS build machine](/deploying/builds#build-machines) started for a build; open on the build until the instance is gone or you dismiss it |
| `Custom` | Custom | `SendAlert`, from a workflow, a script or the API |
| **Security** | | |
| `AccountWaitingForApproval` | Account waiting for approval | a first sign-in through a [sign-in provider](/security/sso#first-sign-in) made an account that waits; open until you approve or deny it |
| `SecretsPasswordFailures` | Secrets password given wrong | five wrong secrets passwords or recovery keys within 15 minutes |
| `SecretInRepository` | Secret in the repo | a deploy's [scan of an app's repo](/security/leak-scanning#when-an-app-deploys-from-a-repo) found a secret written out in it (until a later scan finds none) |
| `AuditForwardingFailing` | Audit sink behind | an [audit log sink](/security/audit-log#forwarding) has not taken events for 15 minutes; closed when it takes them again |
| `AccountLocked` | Account locked out | one address is locked out of an account, or the account is locked for everyone, after too many wrong sign-ins, when the [security policy](/security/policies#lockout) tells admins |
| `SuperAdminTransferred` | Super admin handed over | the super admin handed the role to someone else |
| `CoreDatabaseRestored` | Database restored | Core started on a [restored backup](/operations/backups#restoring) of its database: Critical, with who restored it and when the backup was made, and sent to every notification channel whatever it filters by |
| `ApprovalRequested` | Approval requested | a deploy, a destroy or a config change of a [protected app](/security/approvals), or a change in a protected secret environment, waits for approval; shown in Vigil only to the people who may decide it, and open until it is decided, withdrawn or closes |
| `BreakGlass` | Break-glass | an admin opened a [break-glass window](/security/approvals#break-glass): Critical, open until the window ends, and sent to every notification channel whatever it filters by |
| `SecretsChangedSinceDeploy` | Secrets changed since deploy | a [secret an app was deployed with](/secrets/using-secrets#when-a-secret-changes) has another value now (until its next deploy, or until the value is what it was deployed with) |
| **Vigil** | | |
| `CoreDowngraded` | Core downgraded | Core started on an older version than the newest it was upgraded to from the app, often because compose made the container again from a file that still names the old image (until it runs that version again; see [Upgrading Vigil](/operations/upgrading)) |

Each resource has switches for the alerts it raises: a server's **When CPU crosses a line**, an app's **Alert when its state changes**, a workflow's **Alert when a run fails**. `ListAlertTypes` returns this list. A notification channel's **Send a test** sends one more type, `Test`, which opens no alert.

### Your own alerts

`SendAlert` raises a Custom alert, from a [workflow](/automation/workflows)'s call or script, or your own script:

```sh
vigil run SendAlert level=Warning message="Disk swap on db-1 tonight" details="22:00 to 23:00 UTC"
```

You need **Operate** on at least one enabled channel that accepts custom alerts at that level. Omit `level` to use `Ok`. Pass channel IDs or names in `channels` to limit the recipients. Omitting `channels` or passing an empty list selects every matching channel you can operate.

Set `record_only` to `true` to save the alert in history without sending it. The same channel and permission checks apply. Vigil skips delivery even if a maintenance window ends before the request runs.

## Notification channels {#notification-channels}

The **Channels** tab of **Alerts** lists your notification channels: whether each is on, its sends of the last 24 hours, which alerts it takes and its last send (in red when it failed). Under the list are the latest sends, which kinds of alert go where (and the kinds nothing takes), and the latest changes to channels. You see the channels you have access to; without any, the page says **No channel you may see**, and alerts may still go to others. A row opens the channel's page, under Alerts (`/alerts/channels/<id>`).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/channels-dark.jpg">
  <img src="../public/shots/channels-light.jpg" alt="Alerts › Channels: where alerts go">
</picture>

**New notification channel** asks where to send, that kind's settings (checked as you type), which alerts, and a name, and sends a test before you save (`TestNotificationEndpoint`). Only admins make notification channels: a notification channel's address receives every alert it takes.

| Channel | You give it |
|---|---|
| **Browser notifications** | nothing: each browser turns itself on, on the channel's page ([how](/start/app#notifications); https or localhost only) |
| **Slack** | an incoming webhook address |
| **Discord** | a channel webhook address |
| **Microsoft Teams** | a webhook address (a workflow's or an incoming webhook's) |
| **Google Chat** | a space's incoming webhook address |
| **ntfy** | the topic's address (`https://ntfy.sh/your-topic`), and an access token for a protected topic |
| **Pushover** | an app token and your user key |
| **Telegram** | a bot token and a chat id |
| **Gotify** | the server's address and an app token |
| **Matrix** | a homeserver (matrix.org by default), an access token and a room id |
| **Email** | an SMTP host, port (587), user, password, sender and recipients |
| **Custom** | any address; Vigil posts each alert as JSON, signed |

A **Browser notifications** notification channel sends to the browsers and installed apps people turn it on in, each only the alerts its person may read; anyone who may read the notification channel turns it on in their own browser. See [Installing Vigil as an app](/start/app#notifications).

Addresses and tokens take `${{ secrets.NAME }}`, so they can live in [secrets](/secrets/), and are sealed in the database either way.

::: code-group

```yaml [YAML]
kind: NotificationChannel
name: ops-slack
config:
  endpoint:
    type: Slack
    params:
      url: "${{ secrets.SLACK_OPS_WEBHOOK }}"     # a value that is all ${{ secrets.NAME }} needs its quotes
  alert_levels: [Critical, Warning]
  skip_resources:
    - { type: App, id: playground }
```

```sh [CLI]
vigil run TestNotificationChannel ops-slack
```

:::

### Which alerts it sends

| Filter | YAML | |
|---|---|---|
| Types | `alert_types` | only these types; empty sends every type |
| Levels | `alert_levels` | only these levels; empty sends every level |
| Resources | `resources` | only alerts about these; empty: every resource |
| Except | `skip_resources` | never alerts about these |
| Maintenance windows | `maintenance_windows` | times when it sends nothing |
| Enabled | `enabled` | off sends nothing |
| Language | `language` | the language its alerts are written in (`en`, `de`); empty: Core's default ([Language](/start/language#alerts-in-a-language-of-their-own)) |

**Send a test** on a notification channel's page (`TestNotificationChannel`) sends one through a saved notification channel; what you changed on the page is saved first. Its page opens on its **Overview**: where it sends (the kind and the address, never a secret) and its last sends, beside which alerts it takes and when it holds them. **Endpoint** (the kind, chosen from a list that says what each one is, and that kind's settings), **Filters** and **Maintenance** change those, with one save bar for all three; **Deliveries** lists every send and how it went; **Runs** is its history of changes and tests.

## A Custom channel's requests {#signature}

A Custom notification channel POSTs each alert as JSON to its address. Leave **Body template** empty and the body is the alert:

```json
{
  "version": 1,
  "id": "6741d0…",
  "ts": 1763484000000,
  "resolved": false,
  "resolved_ts": null,
  "level": "Critical",
  "target": { "type": "App", "id": "6731aa…" },
  "target_name": "web",
  "type": "AppDeployFailed",
  "data": { "run_id": "6741cf…", "error": "Verify failed: web exited (1)" },
  "title": "web's deploy failed",
  "message": "web's deploy failed\n…",
  "link": "https://vigil.example.com/apps/6731aa…",
  "delivery": "6741d0…-ops-hook"
}
```

`version` is the body's shape (1 from Vigil 1.0); `data` holds what that alert type carries. Give a template to send your own JSON instead, with `{{field}}` placeholders:

```json [alert-template]
{
  "summary": "{{level}}: {{title}}",
  "detail": "{{message}}",
  "resolved": {{resolved}},
  "link": "{{link}}"
}
```

The fields are `id`, `delivery`, `type`, `level`, `resolved`, `title`, `message`, `target_type`, `target_name`, `server`, `time` and `link`. Inside a JSON string a value goes in escaped; outside one it goes in as a whole JSON value. A template that is not JSON once filled in is refused when you save it.

### Its signature

Give the notification channel a **Signing secret** (`secret`) and every request is signed:

```txt
X-Vigil-Timestamp: 1763484000
X-Vigil-Signature: t=1763484000,v1=<hex HMAC-SHA256 of "1763484000.<the raw body>", keyed with the secret>
X-Vigil-Delivery: <the same id on every try of one alert>
```

To check one, recompute the HMAC over the timestamp, a dot and the body exactly as received, compare in constant time, and refuse a timestamp more than five minutes off:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(req.headers['x-vigil-signature']) ?? [];
const want = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
const ok = !!v1 && timingSafeEqual(Buffer.from(v1, 'hex'), want) && Math.abs(Date.now() / 1000 - Number(t)) < 300;
```

A 5xx answer, or none, is tried again after 1, 3 and 9 seconds, each try signed afresh; a 2xx ends it; any other answer is a failed delivery on the channel's page. Redirects are never followed.

To take each alert once, deduplicate on the body's `delivery` field, which the signature covers. `X-Vigil-Delivery` carries the same id for receivers that do not check signatures, but it is not signed.

## Related

- [Installing Vigil as an app, and browser notifications](/start/app)
- [Maintenance windows](./maintenance)
- [Uptime and certificate checks](./checks)
- [Notification channel configuration](/reference/resources#notificationchannel)
- [API: alerts](/reference/api/observability#alerts) and [notification channels](/reference/api/observability#notificationchannels)
