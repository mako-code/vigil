---
title: Audit log
---

# Audit log

The audit log is Vigil's security record: who signed in and who did not, who saw a secret, who changed who may do what, what left Vigil. It is kept apart from [Activity](/observability/activity), which is the activity log of runs and changes. An event in the audit log is written once and never changed.

Open **Security › Audit log** as an admin or a member of a role with the [audit capability](#who-can-read-it). You can also see the **Security** card on the [Dashboard](/start/first-steps#dashboard). It shows the last 24 hours of sign-ins, failed attempts, account lockouts and refused requests, plus the three latest successful access changes in that window. Choose a row to open the corresponding audit filter.

Use `vigil read GetAuditSummary '{}'` to fetch the same totals. They cover every retained event in that window, including events beyond the first page. Signing in twice counts as two sign-ins by one person.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/audit-log-dark.jpg">
  <img src="../public/shots/audit-log-light.jpg" alt="The audit log">
</picture>

## What is recorded

Each event has a stable name, so rules in your SIEM keep working across versions.

| Group | Events |
|---|---|
| Sign-in | `auth.sign_in.succeeded`, `auth.sign_in.failed`, `auth.second_factor.failed`, `auth.locked`, `auth.unlocked`, `auth.sign_out`, `auth.password.changed`, `auth.password.reset`, `auth.two_step.enabled`, `auth.two_step.disabled`, `auth.two_step.reset`, `auth.passkey.added`, `auth.passkey.removed`, `auth.login.linked`, `auth.login.unlinked`, `auth.provider.created`, `auth.provider.updated`, `auth.provider.deleted`, `auth.provider.tested`, `auth.password_sign_in.changed` |
| Sessions | `session.created`, `session.revoked`, `session.expired_idle` |
| API keys | `api_key.created`, `api_key.changed`, `api_key.disabled`, `api_key.enabled`, `api_key.deleted`, `api_key.refused_network` |
| Users | `user.created`, `user.approved`, `user.denied`, `user.enabled`, `user.disabled`, `user.deleted`, `user.admin_changed`, `user.renamed`, `user.invited`, `user.invitation_accepted`, `user.invitation_revoked`, `user.transferred`, `user.super_admin_transferred` |
| Groups, permissions, roles | `group.created`, `group.renamed`, `group.deleted`, `group.member_added`, `group.member_removed`, `group.members_set`, `group.everyone_changed`, `group.membership_synced`, `permission.changed`, `role.created`, `role.updated`, `role.deleted`, `role.bound`, `role.unbound` |
| Security settings | `policy.changed` (the security policy, directory sign-in, the MCP server, the vulnerability policy, backup encryption, the secrets policy, secret environments, and **Allow unsigned images** turned on or off) |
| Secrets | `secret.revealed` (one value read; a swarm's join token read counts, with `kind: swarm_join_token` and the token's role in `scope`), `secret.exported`, `secret.changed`, `variable.changed` (a change of plain values only), `secret.rolled_back`, `secret.rotated`, `secret.shared`, `secret.share_viewed`, `secret_sync.pushed` (the names pushed to GitHub and where to, never a value), `secrets.unlocked`, `secrets.unlock_failed`, `secrets.locked`, `secrets.password.set`, `secrets.password.changed`, `secrets.password.reset`, `secrets.password.failed`, `secrets.recovery_key.rotated`, `vault.rotated` (`details.operation` says which: a new vault key, one environment's data key, or `ReplaceLostKeys`, when Core started [without the vault key](/operations/backups#without-the-vault-key) its own keys were sealed with) |
| Approvals | `approval.requested`, `approval.approved`, `approval.rejected`, `approval.expired`, `approval.withdrawn`, `approval.stale`, `approval.bypassed`, `break_glass.started`, `break_glass.ended` |
| CI trust | `oidc_trust.exchange.succeeded`, `oidc_trust.exchange.denied` (a job's token taken or refused), `oidc_trust.used` (what the job's credential did) |
| Provisioning | `scim.token.created`, `scim.token.deleted`, `scim.user.created`, `scim.user.updated`, `scim.user.deactivated`, `scim.user.deleted`, `scim.request.denied` |
| Imports | `import.completed`, `import.handed_over` (the run of an import from another tool, and the old tool told to stop managing what came over; the tool's key is never in an event) |
| Exports and backups | `export.resources`, `volume.file_read` (a file read out of a volume: the server, the volume and the path, never the contents), `backup.created`, `backup.restore_staged`, `backup.restore_cancelled`, `backup_key.rotated`, `backup_key.added` |
| Keys and integrations | `github_app.created`, `github_app.registered`, `github_app.installed`, `github_app.removed`, `provider_account.created`, `provider_account.updated`, `onboarding_key.created`, `onboarding_key.deleted`, `agent_key.changed` |
| The audit log itself | `audit.exported`, `audit.chain.verified`, `audit.chain.anchored`, `audit.chain.restored`, `audit.retention.pruned`, `audit.settings.changed`, `audit.sink.created`, `audit.sink.updated`, `audit.sink.deleted`, `audit.sink.tested`, `audit.sink.failing`, `audit.sink.recovered` |

`auth.passkey.added` and `auth.passkey.removed` are written for a [security key](./two-step#security-keys) as well as for a passkey: `details.kind` says which (`passkey` or `security_key`). `auth.two_step.enabled` and `auth.two_step.disabled` are an authenticator app set up and removed. `auth.two_step.reset` is every second step of an account removed at once: by an admin (**Reset two-step sign-in**), or on Core's host with [`reset-two-step`](./users#reset-two-step), where the actor is the system, `details.reason` is `shell` and `details.count` says how many credentials went.

An event says:

- **what** happened (`action`) and **how it ended** (`outcome`: `success`, `failure` or `denied`, with the refusal's code in `reason_code`);
- **who** did it (`actor_type`: `user`, `api_key`, `service`, `system`, `ci_oidc` (a CI job signed in by a [CI trust](/cicd/ci-trust) rule), `scim` or `anonymous`; the name and id), with which session or API key (`credential`: the session's id or the key's public id, never a token or a secret);
- **from where** (`ip`, `user_agent`, and `via`: `ui`, `api`, `cli`, `mcp`, `webhook`);
- **to whom or what** (`target_type`, `target_id`, `target_name`; the page says a session as the device it was on, "Firefox on Linux", with its id when you point at it);
- `details`: names, counts and what changed;
- `run_id`: the run that records the same change, when there is one.

Here is a wrong password for the account `maria`:

```json
{
  "seq": 412, "ts": 1795564490958,
  "action": "auth.sign_in.failed", "outcome": "failure",
  "actor_type": "anonymous", "actor_id": "", "actor_name": "", "credential": "",
  "ip": "203.0.113.7", "user_agent": "Mozilla/5.0 …", "via": "ui",
  "target_type": "User", "target_id": "b6e57654465c4494b40f336a", "target_name": "maria",
  "reason_code": "err.authRoutes.thatUsernameAndPasswordDoNot",
  "details": { "method": "password", "username": "maria" },
  "run_id": null,
  "prev_hash": "5b1bfccc…", "hash": "125aea95…"
}
```

### What is never recorded

No value of a secret, no password, no code, no recovery key, no token. `details` holds only a fixed list of fields (names, counts, methods, reasons), and every text in an event is checked once more against every secret value Vigil knows before it is written.

A username typed at the sign-in form is recorded only when an account has that name. For any other name the event holds `username_hash` (an HMAC of the name), so the same wrong name can still be counted, and a password typed into the username field by mistake is never stored.

A refused sign-in while a name or an address waits after too many wrong tries is written once a minute, not once a try. An `auth.locked` event says in `scope` what now waits: `account_address` (one address, at that account), `account` (the account, for everyone), `address` (the address, whatever it names) or `second_factor`.

## Reading it

The **Events** tab lists events, newest first, one line each: the time, who, what happened in words ("Signed in", "API key created"), the target, how it ended (**Succeeded**, **Failed** or **Refused**) and the address it came from. An event's name (`auth.sign_in.succeeded`) shows when you point at the words, and in its record.

- **Filter** by kind (**All kinds**), outcome (**All outcomes**) and time (**Last 7 days** to start with; **Last 24 hours**, **Last 30 days** or **Everything kept**), or search by name, address or event: the words you see (**Signed in**) or the event's own name (`auth.sign_in.succeeded`). The bar says how many events are shown, for example "48 events".
- **Load older events**, under the last row, goes further back, 200 events at a time.
- **New events** that match the filters are asked for every 10 seconds. While you read (the pointer or the focus on the rows, the rows scrolled, or an event open), they wait behind **3 new events** at the end of the bar, so nothing moves under you; press it to bring them in. With the rows at the top and left alone, they arrive by themselves.
- **Press a row** to see the whole event beside the table: every field, its details, its number and hash in the chain, and for an admin **Open the run** (when it has one) and **Open the person** (when it is about a user).

As the window narrows, **From** and then **Target** leave the table (an event's record still has them); on a phone each event is a card with every field under its name.

From a script:

```sh
vigil read ListAuditEvents '{"groups":["auth"],"outcome":"failure","limit":100}'
```

`ListAuditEvents` takes `from` and `to` (milliseconds), `actions` (event names), `groups`, `actor`, `target`, `outcome`, `ip` and `q`. Each page holds up to `limit` events (100 by default, at most 500), newest first. The sequence numbers at either end of a query are exclusive.

- To read **older events**, pass the last event's `seq` as `before_seq`. Stop when `has_more` is false.
- To **follow new events**, keep the initial response's `head_seq`. Pass it as `after_seq` on your next request. You get the next matching page, even if several pages arrived. While `has_more` is true, use the first event's `seq` as the next `after_seq`. Once caught up, save the latest `head_seq`, even if the page was empty.

Start a new query when you change filters. A cursor only tracks matches for the current filter.

## Who can read it

- **Admins** read it, export it, and manage its retention and sinks.
- An **auditor** reads it, verifies it and exports it, and changes nothing. An auditor is anyone who holds a role with the capability **Reads the audit log**; a fresh Vigil has the role **Auditor** ready. Give it on the person's page → **Groups and roles** ([Roles](./users#roles)). The role gives nothing else.
- An **API key** reads it only when it is a Manage key of an admin or an auditor. A key limited to reading, or to some resources, reads none of it.
- **Anyone else** who opens `/audit` sees "You cannot read the audit log" and how to get a role that reads it, and nothing of the log.

## Tamper evidence

Every event carries the hash of the event before it:

```txt
hash = SHA-256(prev_hash + canonical JSON of the event without its hash)
```

The canonical JSON has its keys sorted at every depth. The first event's `prev_hash` is `SHA-256("vigil-audit:" + this install's id)`.

- The database refuses to change an event, and refuses to delete one unless retention has signed for it.
- Every hour, and when Core stops, Core signs the newest event's number and hash with its Ed25519 key (the key your agents pin). That is an **anchor**. Each anchor is also an event (`audit.chain.anchored`), so it reaches your sinks.
- **Verify chain** (the Forwarding tab, in **The chain**, or `VerifyAuditChain`) checks every hash, every link and every anchor, and says where the chain breaks: a changed event, a missing one, events cut off the end, a removed beginning. **The chain** also says how many events there are, the oldest, how long they are kept, when Core last signed, and Core's public key, with a button that copies it.

Vigil 1.1.3 and older could cut a long name in the middle of an emoji, and stored half of that character. The hash was made with the half, so the chain looked broken at that event for good. **Verify chain** now puts the missing half back, and when the hash then fits, it goes on: `ok` stays `true`, `cut` counts those events and `cut_at` lists the first 20. The hash fits only when nothing else in the event changed, so a changed event is still reported as one. A copy of such an event in your SIEM fails the same check there.

Someone who has the database file and time could rewrite every event and every hash. They cannot sign an anchor: Core's key is not in the database. So keep a copy outside Vigil, by [forwarding](#forwarding) or by exporting, and check against it:

```sh
# the anchors from an export made last month
vigil read VerifyAuditChain '{"anchors":[{"kind":"checkpoint","seq":4096,"ts":1795564652473,"hash":"186a4c4f…","signature":"XRmFmbDw…"}]}'
```

```json
{ "ok": false, "checked": 5210, "first_seq": 1, "head_seq": 5210, "broken_at": 4096, "reason": "anchor", "anchors": 1, "anchors_other_key": 0 }
```

The beginning of the log is checked the same way. Where old events were removed, the log must start right after a `pruned` anchor that Core's current key signed. An anchor signed by any other key does not count there, so events cannot be cut off the beginning under an anchor someone wrote themselves (`"reason": "start"`).

An anchor you pass in counts only when Core's current key signed it. After you rotate Core's key, Core signs the newest anchors again with the new key; older ones are counted in `anchors_other_key`.

## Exporting

**Export CSV** at the top of the Events tab (or **Export JSONL** from the menu beside it) writes the events of the time range you are looking at to a file, with the anchors that cover them, and downloads it. The kind, outcome and search do not narrow an export: it holds every event of the time range. The export is recorded in Activity and an event (`audit.exported`), which the list then shows. The file is kept on Core for a day.

A JSONL export starts with a header line (with Core's public key), then one event a line, then one anchor a line as `{"anchor": …}`. In a CSV, a cell that would start a formula in a spreadsheet is held by an apostrophe.

```sh
vigil run ExportAuditEvents from=0 to=1795564800000 format=jsonl
# the run names the file; then:
curl -H "X-Api-Key: $KEY" -H "X-Api-Secret: $SECRET" -O https://vigil.example.com/audit-export/audit-2026-11-25T00-10-52-473Z-1a2b3c4d.jsonl
```

## Forwarding

A **sink** receives every event, in order. Add one on the **Forwarding** tab (admins): **Add a sink**, at the top. Give it a name and choose its kind; for a webhook, its address (`https://siem.example.com/vigil`) and a signing secret; for syslog, a host, a port and a CA when you need one. **Send events to it** turns it on or off; **Send everything kept so far, not only new events** is offered when you add one.

| Kind | What it sends |
|---|---|
| **Syslog over TLS** | RFC 5424 messages over TLS with octet counting (RFC 5425), facility 13 (log audit). Structured data `[vigil@32473 seq="…" action="…" outcome="…" actor="…" ip="…" target="…" hash="…"]`, and the event's JSON as the message. Give a host, a port (6514 unless you say otherwise) and, when your server's certificate comes from a CA of your own, that CA. Vigil sends no client certificate: a receiver that requires one refuses the connection, and the sink says so. Never UDP, never plain TCP. |
| **Webhook** | A POST of up to 500 events as JSON: `{ "sink", "delivery", "events": [ … ] }`. With a signing secret (at least 16 characters), each request carries `X-Vigil-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. The secret is sealed and never shown again. |

A syslog message looks like this:

```txt
<110>1 2026-11-25T00:12:01.958Z vigil.example.com vigil 1 auth.sign_in.succeeded [vigil@32473 seq="413" action="auth.sign_in.succeeded" outcome="success" actor_type="user" actor="maria" ip="203.0.113.7" target_type="User" target="maria" hash="9f2c…"] {"seq":413,…}
```

Check a webhook's signature like this:

```js
const [, t, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(req.headers['x-vigil-signature']);
const ok = crypto.timingSafeEqual(Buffer.from(mac, 'hex'), crypto.createHmac('sha256', SECRET).update(`${t}.${rawBody}`).digest());
```

How delivery works:

- **In order, at least once.** Each sink remembers the last event it took. An event counts as taken when the syslog receiver closed the connection without an error after it was sent (one that keeps its side open has two seconds to refuse), or when the webhook answered 2xx. A sink that is away gets everything it missed when it is back, also after Core restarts. An event can arrive twice; its `seq` tells you.
- **Retries.** A failed send is tried again after a second, then two, doubling up to an hour.
- **The alert.** A sink that is 15 minutes behind raises [`AuditForwardingFailing`](/observability/alerts), closed when it accepts events again, or when you turn the sink off or remove it. `VIGIL_AUDIT_FORWARD_ALERT_S` changes the 15 minutes.
- **A new sink** starts with what happens from now. Turn on **Send everything kept so far, not only new events** to send the whole log.
- **Addresses.** A private or loopback address is fine: a SIEM usually has one. A link-local or cloud metadata address is refused, when you save the sink and again each time Vigil sends.
- **Test** on a sink's row sends one test event, apart from the queue, and says what the sink answered. **Edit** changes its name, address and whether it sends (a webhook's secret stays unless you type a new one; the kind is fixed). **Remove** asks first; events that wait for that sink are then not sent, and the events themselves stay in Vigil.

The Forwarding tab shows each sink's state, read again every 10 seconds: up to date, how many events wait and for how long, or why it fails. An auditor sees that events are forwarded and how far behind, not where to, and has no **Add a sink**, **Test**, **Edit**, **Remove** or **Change retention**.

## Retention

Events are kept for 365 days. Change it on the Forwarding tab (**Change retention**, in **The chain**: a whole number of days), with `UpdateAuditSettings {"keep_days": 730}`, or set the default with `VIGIL_KEEP_AUDIT_FOR_DAYS`. `0` keeps events for ever.

Before old events are removed, Core signs the number and hash of the last one removed (a `pruned` anchor), so the log still verifies from where it now starts. An event a sink has not taken yet is not removed.

Retention of the audit log has nothing to do with `VIGIL_KEEP_RUNS_FOR_DAYS`.

## After a restore

A [restored database](/operations/backups#restoring) brings its own audit log: the events between the backup and the restore are not in it. When Core starts on it, Core signs where the chain stood (a `restored` anchor) and writes `audit.chain.restored`, naming the backup, when it was made (`backup_made_at`) and who staged it. That admin proved who they are as they staged it (their password or a code); a try that failed the proof is a `backup.restore_staged` event with the outcome `denied`. A Critical [`CoreDatabaseRestored`](/observability/alerts#alert-types) alert goes to every notification channel. Your sinks hold the events that the restore dropped, and will receive new events with the same numbers and other hashes. That overlap is how a restore shows in your SIEM.

## Related

- [Sessions](./sessions)
- [Hardening](./hardening)
- [Alerts](/observability/alerts)
- [API: the audit log](/reference/api/security)
