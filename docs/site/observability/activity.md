---
title: Activity
---

# Activity

Every execution and every change in Vigil is a **run** in **Activity**: what ran or changed, on what, who did it, when, how long it took, whether it worked, and the log of each stage. A change to a config keeps the config before and after, as YAML. Activity is what happened to your apps, servers and settings.

Who signed in, who read a secret and who changed who may do what is in the [audit log](/security/audit-log), Vigil's security record, kept apart from Activity.

## Seeing them

- **Activity** (under Watch) has two tabs. **Runs and changes** shows running work first, followed by the newest entries grouped by day. Its header counts all of today's runs and changes. **Docker events** shows [what Docker did](#docker-events).
- **Search activity** checks the entire history you can see for a matching operation, resource name or operator name. Combine the search with **Running** or **Failed** and a resource type. **Show older** brings in up to 100 more matches with the same filters. Copy the page address to reopen the search later.
- While you read away from the top of the list, or with the pointer or the keyboard in its rows, new runs wait behind "3 new runs" and come in when you press it, so the row you are reading never moves. At the top they arrive at once.
- Each resource's **Runs** tab lists its own, with the log opening under each row.
- The clock in the top bar turns into a working mark while something runs, and counts the runs that came since you last looked. When a run ends (a deploy, a build, a workflow), the mark shows how it ended for a few seconds; pointing at it says what ended ("Deploy · web · Done"). Press it for what runs now, each with its current step, then the latest runs; press one to open it. (The bell beside it is for [alerts](./alerts).)
- A change that finishes at once, such as a rename, a switch or a saved setting, does not light the mark: the place you made it says so (the save bar's **Saved**, the new name in the header). A change other than a saved setting that is still going after a second lights it too.
- A run's own page is titled by what ran ("Deploy", "Run of nightly" for a workflow); its header says on what, by whom, when and how it ended, with a button to the thing it ran on (**Open web** for an app named web). It has its log, each stage with its command and output, and for a change, **What changed**: the changed fields as a blueprint file declares them, before and after. A workflow's run lists its **Steps** first, each with how it ended; a step that failed says why under it, once, and the log's line says where it failed ("failed at Deploy"). Beside them are its **Details** (when it started, how long it took, its version and commit) and the other runs of the same thing.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/activity-dark.jpg">
  <img src="../public/shots/activity-light.jpg" alt="Activity: every run and change, newest first">
</picture>

Secrets never reach a run: the values a run uses are hidden from everything it prints, and tokens are scrubbed from every line.

## Docker events {#docker-events}

Check how many servers are connected. If a stream stops, follow the server's **Connection** link or choose **Try again** to reopen the stream. **Waiting for a connection** means there is no live source. The busiest minute stays hidden until a server reports. A connected, quiet server can show a peak of zero. If recent events could not be loaded, the page warns you that the history is incomplete.

The **Docker events** tab of Activity is Docker's own event stream from every server: containers starting and dying, images pulled, networks made. It opens with the last 15 minutes, then follows each connected server live; after the connection to Core drops and comes back, the events in between are read too. Its address is `/activity?tab=events`.

- The chips filter by kind (**Containers**, **Images**, **Networks**, **Volumes**, **Other**), each with its count; **All servers** narrows to one server; **Find an event** finds by name, action or detail.
- A row says when, what (a container's name opens its page), what happened (a kill or a stop in amber, a death with a non-zero exit in red), on which server, and Docker's detail (the image, the exit code, the compose project). The table always fits its card: a name or a detail too long for its column ends in "…", and pointing at it shows all of it. Under 1024 px wide the detail column is left out, and under 768 px the server. Press a row to see the whole event under it, in full at any width: what Docker said, what it touched, the same thing's other events, and **Only** that name.
- **Pause** holds new events back, and the header says how many wait; **Resume** or **Show 4 new** brings them in. **Clear the list** (the eraser) empties it. While you read away from the top, new events also wait behind "4 new events".
- Vigil's own events (the execs of its terminals and health checks, and its helper containers, such as a volume backup's `vigil-vol-…`) are left out unless you switch on **Vigil's own**.
- Beside the table, **A minute at a time** draws the last 15 minutes a bar a minute, and **Most events** lists the names with the most.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/docker-events-dark.jpg">
  <img src="../public/shots/docker-events-light.jpg" alt="Docker events waiting for a connection to edge-west">
</picture>

```sh
vigil read ListDockerEvents '{"since": 1763484000000, "limit": 200}'
```

## What a run holds

```json
{
  "id": "6740c2…",
  "operation": "DeployApp",
  "target": { "type": "App", "id": "6731aa…" },
  "target_name": "web",
  "operator": "6730f1…",
  "operator_name": "ada",
  "status": "Complete",
  "success": true,
  "start_ts": 1763484000000,
  "end_ts": 1763484024000,
  "commit_hash": "3f9c2a1",
  "logs": [
    { "stage": "Compose up", "command": "docker compose up -d", "stdout": "…", "stderr": "", "success": true, "start_ts": 1763484011000, "end_ts": 1763484019000 },
    { "stage": "Verify", "command": "", "stdout": "app: running (5 s)\nUp after 6 s.", "stderr": "", "success": true, "start_ts": 1763484019000, "end_ts": 1763484024000 }
  ]
}
```

`operation` is the name of the execution or write. `operator` is the person, the service user, or `System` for what Vigil did by itself (a seeded schedule, an auto-heal restart).

## From the API and the CLI

```sh
vigil activity -n 20
vigil read ListActivity '{"q": "web", "types": ["App"], "outcome": "failed", "limit": 10}'
vigil read GetRun '{"id": "6740c2…"}'
```

An execution returns its run immediately. Follow it with `GetRun` or live over the `/ws` socket, as `vigil run` does. The socket sends a `run` event when a run starts, moves on to another step or ends, with the run and its `logs` so far, and what a step prints in `update_log` events as it prints it. To follow runs that print a lot, send `{ "t": "runs", "output": false }` once the socket is open: a `run` event then has `steps` instead, each with how much it has printed (`out`, `err`) and none of its text ([the API reference](/reference/api/#the-live-socket) has both). `ListActivity` combines `q` with `target`, `types`, `operation`, `operator` and `outcome` (`failed`, `running`) before applying `limit`. Pass the last result’s `start_ts` as `before` and its `id` as `before_id` to continue even when several runs started in the same millisecond.

## How long they are kept

For ever, by default. Set `VIGIL_KEEP_RUNS_FOR_DAYS` to delete older ones: once an hour, a few at a time, so the first time may take a while and Core goes on answering. Alerts and server stats have their own (`VIGIL_KEEP_ALERTS_FOR_DAYS`, 30; `VIGIL_KEEP_STATS_FOR_DAYS`, 14).

## Related

- [Logs](./logs): your containers' own output.
- [Audit log](/security/audit-log): sign-ins, secrets read, access changed.
- [ListActivity API](/reference/api/system#ListActivity)
