---
title: Workflows
---

# Workflows

A **workflow** is steps that run in order. Each step is one of:

| Step | What it does |
|---|---|
| **Call** | runs any execution: deploy an app, prune a server, run a build, start another workflow… on one thing, or on every one whose name matches a pattern |
| **Script** | TypeScript with Vigil's API client ready, for loops, conditions, reports and calls to other services |
| **Checkout** | clones or pulls a git repository on a server, then runs commands in it |
| **Group** | steps that start together; the group goes well when all of them do |

A workflow runs by hand, on [schedules](#schedules), from a signed push, or when something happens in Vigil (a deploy that went well or failed, an alert opened, Core starting). Each run keeps every step's log.

## Your first workflow

If you choose **When a deploy fails**, check **When it runs** before creating it. **Roll back failed app deployments** starts on. With the name filter empty, a failed deployment can start the workflow for any name. The script acts only on apps and uses the Workflows service account to try to restore the previous deployment.

Enter `shop-*, web` to match names starting with `shop-` and the app named `web`. The summary and final step show the scope. Choose **Create and enable rollback** to use it. To save the workflow with this trigger disabled, turn the switch off and choose **Create with rollback off**. You can change it later on **Triggers**. This switch controls this workflow only. An app's own rollback setting is separate.

**Workflows → New workflow** offers starting points, or a blank one. Pick one, say when it runs, give it a name, and **Create and open its steps**. Then, on its **Steps** tab:

1. **Add a call**, pick **App: Deploy**, the app `shop-db`, and turn on **Only if something changed**.
2. **Add a call** again, pick **Wait** and type `500` ms.
3. **Add a call**, pick **App: Deploy**, choose **All matches**, type `shop-*`, and turn on **Only if something changed**.
4. **Save**, then **Run**.

The run plays out on the **Steps** tab (**Last run**), step by step; on **Runs**, a press on a step opens its own log under its row.

The workflow's header has **Run**, and, for one on a schedule, the time to its next run, by the minute ("next run in 11 h 25 min"). Its steps are a press away on the **Steps** tab, or with **Change** on the Overview's **How it runs**. In the YAML, the summary of **New workflow** and a run, a step that ended well says **succeeded**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/workflow-dark.jpg">
  <img src="../public/shots/workflow-light.jpg" alt="A workflow's page: its steps as a flow, what starts it and its last runs">
</picture>

## Steps

Steps run one after another. A step that fails stops the run, and the steps after it do not run, unless the step **May fail** (`continue_on_error`): then its failure is said, and the workflow goes on. A step that is off (`enabled: false`) is skipped.

On the **Steps** tab, put a step in another place by dragging it by its grip, by pressing **Alt+↑** or **Alt+↓** while you type in it, or by choosing it and pressing **Space**, the arrow keys, then **Space** again. A step's **⋮** menu duplicates or removes it. **Save** keeps the new order.

### Calls

A call names an execution by its API name (`call`) and gives it its params (`params`). It acts on the one thing its params name, or, with **All matches** (`targets`), on every resource of that kind whose name matches the pattern, all at once:

```yaml
- name: Every web app
  call: DeployApp
  params: { only_if_changed: true }
  targets: web-*
```

A pattern is names separated by commas, with `*` and `?` as wildcards, or a regular expression between backslashes (`\^web-[0-9]{1,2}$\`). Only what the person running it may read is matched. A call that starts another workflow (`RunWorkflow`) waits for it.

`Wait` (`Sleep` with `duration_ms`) pauses the run: a number of milliseconds (`1500`), or a time as `30s`, `5m` or `1h`. An input can say it too, `duration_ms: "${{ inputs.nap }}"`. A value that is no time (`soon`) fails the step, which says what it got.

### Scripts

A script is TypeScript, run top to bottom in its own Node process on Core's host. `await` works at the top. These are ready, nothing to import:

| | |
|---|---|
| `vigil.read(name, params)` | any read; answers with its result |
| `vigil.write(name, params)` | any write |
| `vigil.execute(name, params)` | starts an execution; answers with its run at once |
| `vigil.executeAndWait(name, params)` | starts an execution and waits; answers with the finished run (`success` says how it went) |
| `vigil.waitForRun(id)` | waits for any run to finish |
| `inputs` | this run's [inputs](#inputs) |
| `trigger` | what started it: `{ kind: 'manual' }`, `'schedule'`, `'webhook'` (with `branch`, `provider`, `event`, `body`), `'event'` (with `on` and `target`), `'workflow'` |
| `YAML` | `parse`, `stringify`, `parseAll` |
| `log` | `log(…)`, `log.warn(…)`, `log.error(…)` print into the step's log |

A secret goes **inside a string**: `'${{ secrets.NAME }}'`, `"…"` or a template. While the step runs, the script is a file only Core's user can read in Core's data directory (`workflows/`); it is deleted when the step ends or Core stops, and at the latest when Core starts again. The script gets the value exactly as it is set, whatever it holds (quotes, backslashes, several lines), and the value is never read as code:

```ts
const token = '${{ secrets.DEPLOY_TOKEN }}';
await fetch('https://hooks.example.com/deployed', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
```

Written outside a string, only a value that is a plain name or number reads; anything else stops the script before it runs, with the line (`The script stopped at line 1: …`).

```ts
// Redeploy every app whose services are not all running.
const apps = await vigil.read('ListApps', {});
const down = apps.filter((s) => ['Down', 'Unhealthy', 'Restarting'].includes(s.state));
for (const s of down) {
  const run = await vigil.executeAndWait('DeployApp', { app: s.id });
  log(`${s.name}: ${run.success ? 'up again' : 'still failing'}`);
}
```

The editor completes every call by name and the params it knows. When a script throws, the step fails at its line, in Vigil's words: "The script stopped at line 3: boom". A call Vigil refuses stops it the same way: "The script stopped: GetApp answered 404: No app named missing". A script stops after **Stop after** (`timeout_s`, an hour by default, 0 for never), or when the run is cancelled. It has 1 GB of memory: one that needs more is stopped by the system, and the step says so.

Only admins add, change or remove a script step: a script runs on Core's host.

### Checkouts {#checkouts}

A checkout is how you keep a git repository on a server and run commands in it: a static site built into a folder, configuration files your services mount, a migration, `make`. It clones the repository the first time and pulls it on every run after that, then runs its **Commands** in the checkout: once after the first clone, and once after each pull. One command a line; they run one after another and stop at the first that fails, and a line that starts with `#` is skipped.

```yaml
- name: Migrate
  server: db-1
  repo: acme/migrations
  branch: main
  commands: |
    npm ci
    npm run migrate
```

| Setting | YAML | |
|---|---|---|
| Server | `server` | the server it clones on, by name |
| Repository | `repo`, `branch` | `owner/name` and the branch it follows (`main` when empty); `commit` pins one commit |
| Git host | `git_provider`, `git_https`, `git_account` | `github.com` over https by default; a git account, or the [GitHub App](/deploying/github-app), for a private repository |
| Folder | `path` | where on the server; empty is a folder of the agent's own, `workflows/<workflow>/<step>`. A path stays inside the agent's folder |
| Commands | `commands` | run in the checkout; `${{ inputs.NAME }}` is filled in (one plain word), and `${{ secrets.NAME }}` reaches the commands as [an environment variable](/secrets/using-secrets#use-a-secret-in-a-command) |

Saving one needs **Attach** on its server; running it needs **Operate** there. Its commands run as the agent, so a checkout on a server is a shell there: see [Connecting servers](/fleet/connecting).

Whoever runs the workflow chooses its inputs, and they are not to choose its commands. So an input filled into `commands` is one plain word: letters, digits and `_ @ % + = : , . / -`, not starting with a dash (`v1.4.2`, `release/2026-11`, `web`). A run given anything else, such as a space, a quote or a `;`, is refused before the checkout starts:

```txt
The input tag is filled into the commands of step Tools, which a shell runs on the server: there it must be one plain word (letters, digits and _ @ % + = : , . / -, not starting with a dash). Nothing ran.
```

To start one, pick **Clone and run commands** when you make a workflow (it is offered on the empty Workflows list too): a checkout step whose server, repository and branch are inputs. To run it on every push, turn on the workflow's [push webhook](#a-push).

### Groups

A group's steps start together. It fails when one of them fails that may not.

```yaml
- name: Clean up
  steps:
    - { call: PruneImages, targets: '*', continue_on_error: true }
    - { call: PruneBuildCache, targets: '*', continue_on_error: true }
```

## Inputs

**Inputs** are named values a run is given, each with a default:

```yaml
inputs:
  - name: apps
    default: web-*
    description: The apps to deploy
  - name: nap
    default: '100'
    description: How long to wait between two deploys (200, 5s, 2m)
```

A script reads them as `inputs.apps`; any text in a call (its params, its targets, a checkout's server, repository, branch and commands) takes `${{ inputs.apps }}` (in a checkout's commands, [one plain word](#checkouts)). A value that is only `${{ inputs.NAME }}` keeps its type. **Run with inputs…** beside **Run** asks for them; a run started any other way takes the defaults.

```sh
vigil workflow run deploy-web apps='web-1' nap=200      # 200 is read as JSON: the number 200
vigil run RunWorkflow deploy-web inputs='{"apps": "web-1"}'
```

A name the workflow does not declare is refused before anything runs.

## What starts it

| | |
|---|---|
| By hand | **Run**, the command palette, `vigil workflow run <name>`, `RunWorkflow` |
| [Schedules](#schedules) | as many as it needs, in English or cron, each on or off; one switch pauses them all (`schedules_enabled`) |
| A push | its webhook (below) |
| An event | `events` (below) |
| Another workflow | a call to `RunWorkflow` |

### A push

Turn on **Listen for pushes** (`webhook_enabled`, off by default) on its **Triggers** tab and point a git host's push webhook at an address it shows: `/listener/github/workflow/<id>/main` runs on a push to `main`, `/listener/github/workflow/<id>/__ANY__` on a push to any branch. Pushes are signed with its own **Secret** (`webhook_secret`) or Core's; a delivery with a bad signature is refused, and the same delivery twice runs once. The push reaches a script as `trigger` (`branch`, `provider`, `event`, `body`). See [Webhooks](/deploying/webhooks).

### Events

```yaml
events:
  - on: deploy_failed        # deployed, deploy_failed, alert_opened, core_started
    type: App                # what kind of resource; empty: any
    names: shop-*            # which names; empty: any
  - on: alert_opened
    alert_types: [ServerUnreachable]
```

A deploy is any deploy of an app or a sandbox, whoever started it (each app of a `DeployApp` on several is a deploy of its own). An alert is any alert as it opens. The workflow only hears of what whoever last saved it may read. It never starts itself again through what its own run did, a script's calls included (a workflow that deploys on a deploy runs once), and its own alerts never start it.

If Core restarts while a workflow runs, that run ends as failed: the step under way failed, the ones after it did not run. A deploy that was going on failed too, and starts the workflows that listen for one a few seconds after Core is up. When several were cut off at once, the workflows they start run one after another. Each waits at most a minute for the one before it, and the ones that wait go on waiting if Core restarts again. When its turn comes, Vigil looks again: a workflow is not started when the app was deployed or rolled back meanwhile, or when the workflow was switched off for that event or deleted. Core's log says which was left out and why.

## Schedules {#schedules}

A workflow runs on as many schedules as it needs, each written in plain English or as cron, on its **Triggers** tab, where the next runs show beside them as you type. **Workflows** has a **Schedules** tab that lists every workflow's schedules: when each runs in words, its next run, how its last run went, and its switch, which turns that one schedule on or off (without **Manage** on the workflow you see **On** or **Paused** instead). Search them, show **On** or **Paused** ones, and order them by the next run, the last run or the name. Under the list, **The next 24 hours** lists what runs and when, and **The week ahead** shows each day's runs when the days differ. Their times are your browser's; a schedule that keeps another zone's time names it: **Every day at 03:00 (Europe/Berlin)**.

**New schedule** opens **New workflow** with a schedule already chosen: a schedule is a workflow's trigger.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/schedules-dark.jpg">
  <img src="../public/shots/schedules-light.jpg" alt="Workflows › Schedules: every workflow's schedules, and the next 24 hours under them">
</picture>

### In English

Write when it runs the way you would say it. The form shows the next five runs as you type.

| You write | It runs |
|---|---|
| `every day at 03:00` | daily at 03:00 |
| `every weekday at 6:30 pm` | Monday to Friday at 18:30 |
| `every monday at 9am` | weekly |
| `every monday and thursday at noon` | twice a week |
| `weekends at 10:00` | Saturday and Sunday |
| `every month on the 1st at 04:00` | monthly |
| `every 15 minutes` | at :00, :15, :30, :45 |
| `every 6 hours` | at 00:00, 06:00, 12:00, 18:00 |
| `every hour at :20` | hourly, twenty past |
| `every 30 seconds` | |
| `hourly`, `daily`, `weekly`, `monthly`, `at midnight` | |

An interval counts from the start of the hour or the day. `every 45 minutes` runs at :00 and :45 of every hour, so its gaps are 45 and 15 minutes; the form says the times. An interval that fits no hour or day, such as `every 90 minutes`, is refused: write several schedules.

Times can be `03:00`, `3am`, `3:30 pm`, `noon` or `midnight`. A schedule Vigil cannot read says so, with examples, and is not saved: "I couldn't read "every other tuesday". Try "every day at 03:00", "every monday at 9am" or "every 15 minutes"."

### As cron

Choose **Cron** (`format: Cron`) for anything English does not say. Vigil's cron has six fields, seconds first; a five-field expression gets `0` seconds in front. A step can start at a number (`5/15` in the minutes field: 5, 20, 35 and 50; `30/30` is minute 30 of every hour), and `5L` in the weekday field is the last Friday of the month. A step needs its start: write `*/10`, not `/10`. The start is a value of its field, as a number alone would be: `60/5` is refused, because minutes run from 0 to 59. A schedule no date matches, such as `0 0 31 2 *` (31 February), is refused when you save it, because it would never run.

```txt
┌ second (0-59)
│ ┌ minute (0-59)
│ │ ┌ hour (0-23)
│ │ │ ┌ day of month (1-31)
│ │ │ │ ┌ month (1-12)
│ │ │ │ │ ┌ day of week (0-6, Sunday is 0)
0 30 2 * * 1-5        02:30 on weekdays
```

### Timezones

A schedule runs in its own **Time zone** (`timezone`, an IANA name such as `Europe/Berlin`), or Core's (`VIGIL_TIMEZONE`, else the host's) when it names none.

```yaml
kind: Workflow
name: nightly
config:
  schedules:
    - { format: English, schedule: every day at 03:00, timezone: Europe/Berlin }
    - { format: Cron, schedule: 0 30 2 * * 0, enabled: false }
  steps:
    - { call: RunAutoUpdates }
```

### What a scheduled run does

A scheduled run runs as whoever last saved the workflow, with what they may do now; a script in it sees `trigger.kind` `schedule`. With **Alert when a schedule starts it** on (`alert_on_schedule`, off by default), each run raises a **Scheduled run** alert, so a notification channel can tell you it happened.

Turn one schedule off without losing it with its switch (`enabled: false`), or all of a workflow's with **Run on its schedules** (`schedules_enabled: false`). One workflow's schedules, or every one:

```sh
vigil workflow schedules nightly
vigil read ListSchedules '{"workflow": "nightly"}'
```

Check a schedule before saving it:

```sh
vigil read PreviewSchedule '{"schedule": "every weekday at 6:30 pm", "timezone": "Europe/London", "n": 5}'
```

## Circles

A workflow that would start itself, directly or through others, is refused when it is saved, naming the workflows in the circle:

```txt
nightly → release → nightly would run in a circle: a workflow may not start itself, directly or through another workflow
```

A circle an input closes is caught when it runs, in the same words.

## Who it runs as

- A run **you start** acts as you: every call needs what you may do.
- A run from a **schedule, a push or an event** acts as whoever last saved the workflow, with what they may do now. When that was an admin, its scripts call Vigil as the service user **Workflows**: not an admin, with **Operate** on every resource type to begin with, in **Settings › Users** like anyone else.
- Saving a workflow checks its calls: each needs **Operate** on what it names; Core-wide calls, and a call for several by its own params (`DeployApp` with `apps` or `pattern`, `RunBuild` with `builds`), are for admins.

Each script step gets an API key of its own, made for that step, working only from Core's own address, and gone when the step ends. It never reaches the environment, the command line or a file: the script cannot read it. What a script prints, and what Vigil says of how it ended, is shown with that key, and every secret `${{ secrets.NAME }}` filled into the script, as `********`.

An API key limited to some resources runs a workflow only when everything it would reach is inside the key; a workflow with a script runs on a Manage key on all resources only ([API keys](/security/api-keys)).

## Protected apps

A step that deploys, rolls back or destroys a [protected app](/security/approvals) does not do it. The step fails with "waits for approval", and a request waits under **Security › Approvals** in the name of whoever the workflow runs as. Whoever started the workflow cannot approve it. Mark the step **May fail** (`continue_on_error`) if the rest of the workflow should carry on.

## Runs and alerts

**Runs** lists every run, newest first, the chosen one open under its row with its steps; a press on a step opens what it printed (a call: its own run's log). **Cancel** (`CancelWorkflowRun`) stops the steps running now and every run they started, in other workflows and from scripts too; the steps after them do not run. A run that fails raises **Workflow failed** (`alert_on_failure`, on by default); a schedule can raise **Scheduled run** each time it starts it (`alert_on_schedule`).

## Starting points

| Starting point | What it does | When |
|---|---|---|
| Blank | no steps yet | |
| Deploy in order | deploys what changed: the databases (`*db*`, an input) first, then everything else | |
| Clone and run commands | a [checkout](#checkouts) on a server: clones or pulls a repository, then runs commands in it (server, repository and branch are inputs) | |
| Build, then deploy | every build, then every app | |
| Clean up every server | unused images and build cache on every server, at once | every day at 03:00 |
| Deploy every app that changed | `DeployApp` with `only_if_changed` on the apps an input names | every 30 minutes |
| Nightly backup | `BackupCoreDatabase` | every day at 03:00 |
| Fleet report | a script printing every server's load and every app's state | |
| Webhook handler | a script: on a push, the apps that take it (`ListGitEventTargets`), deployed | on a push |
| Alert on stopped apps | a script sending a Custom alert for apps that are down | every 10 minutes |
| When a deploy fails | a script that deploys the app's last good release again (`ListAppDeployHistory`, then `RollbackApp`); it does nothing when there is none, or when the app was rolled back or deployed again already | on a failed deploy |

## In a blueprint file

```yaml
kind: Workflow
name: release-shop
description: Deploys the shop in order
config:
  inputs:
    - { name: apps, default: shop-* }
  steps:
    - { name: Database first, call: DeployApp, params: { app: shop-db, only_if_changed: true } }
    - name: Web and report
      steps:
        - { call: DeployApp, params: { only_if_changed: true }, targets: '${{ inputs.apps }}' }
        - name: Say what runs
          source: |
            const apps = await vigil.read('ListApps', {});
            log(apps.map((s) => s.name).join(', '));
  schedules:
    - { schedule: every weekday at 18:00, timezone: Europe/Berlin }
  events:
    - { on: deploy_failed, names: shop-* }
```

A step's `kind` can be left out: `steps` makes a group, `source` a script, `repo` a checkout, anything else a call. Resources are named by their names.

## From the command line

```sh
vigil workflow ls
vigil workflow run release-shop apps=shop-web
vigil workflow run --pattern 'nightly-*'
vigil workflow cancel release-shop
vigil workflow schedules release-shop
```

## Related

- [Workflow configuration](/reference/resources#workflow)
- [Maintenance windows](/observability/maintenance): quiet times, which use the same timezones
- [Volumes › On a schedule](/fleet/volumes#on-a-schedule): volume backups take schedules too
- [API: automation](/reference/api/automation)
