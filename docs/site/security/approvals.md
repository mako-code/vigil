---
title: Approvals and break-glass
---

# Approvals and break-glass

An approval puts a second person between a request and what it does. You **protect** an app, and from then on a deploy of it starts nothing: it makes a request, and someone else decides it. A [protected secret environment](/secrets/approvals) works the same way for its values.

Nobody approves what they asked for themselves. In an emergency an admin can **break glass**: act without approval for a short time, with a reason, and loudly.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/approvals-dark.jpg">
  <img src="../public/shots/approvals-light.jpg" alt="The Approvals page">
</picture>

## Protect an app

Open the app, then **Settings › Protection**. Only an admin sets this; everyone who sees the app can read it.

| Setting | What it means |
|---|---|
| **Needs approval** | What waits: **Deploys**, **Destroy and delete**, **Config changes**. Deploys and Destroy are ticked on a new policy. |
| **Approver groups** | The groups whose members decide. With none ticked, whoever holds **Manage** on the app decides. |
| **Approvals needed** | 1 to 5. Each approver counts once. |
| **A request waits for** | 1 to 168 hours (24 by default). After that the request expires. |

From the CLI:

```sh
vigil approvals policy set shop --groups release-managers --required 2 --covers deploy,destroy,config
vigil approvals policy shop
vigil approvals policy remove shop
```

A protected app shows **Protected** in its header, and its **Deploy** button reads **Request deploy**.

A first policy applies at once, and so does a change that only tightens one. A change that weakens the protection waits for someone else: see [Weakening a protection](#weakening-a-protection).

### What each tick covers

| Tick | Calls that wait |
|---|---|
| Deploys | `DeployApp`, `RollbackApp`, and a one-off run of a service (`RunAppService`): each runs the files as they are now |
| Destroy and delete | `DestroyApp` (its containers go) and `DeleteApp` |
| Config changes | `UpdateApp`, `RenameApp`, `WriteAppFile`. Links and alert settings save at once: they decide nothing about what runs. |

A deploy that names images (`images`, `image`) or tags to follow (`follow`) writes them into the config before it deploys. With **Config changes** ticked such a deploy waits, also when **Deploys** is not ticked.

Without **Config changes**, anyone with Manage still saves the config at once. That is safe for what runs, because a deploy's approval is on the config as it was when the deploy was asked for: see [What is approved is what runs](#what-is-approved-is-what-runs).

Start, Stop, Restart and Pull images never wait. They change nothing about what the app is.

On an app whose deploys wait, a change you saved is used by nothing until an approved deploy brings it. Until then:

- **Start**, **Stop**, **Restart** and **Destroy** act on the containers alone. They read none of the app's files, so its stop and start hooks do not run, and the run says so.
- **Pull images** is refused: the deploy you request pulls the new images.
- The logs come from the containers, and the resolved compose file is shown without the command wrapper.

## Weakening a protection

The protection is itself protected. If the person who sets a policy could also take it away alone, they could remove it, deploy, and put it back, and the approvers would never have been asked.

So a change that makes a protection weaker is not made. It makes a request, like a deploy does, and **someone else decides it under the policy as it is now**: the approvers and the number of approvals in force, not the ones the change asks for.

| The change | What happens |
|---|---|
| A first policy on an app | Applies at once |
| More approvals needed, more ticks under **Needs approval** | Applies at once |
| Fewer of the approver groups already ticked | Applies at once |
| Another time under **A request waits for** | Applies at once |
| **Remove protection**, or `vigil approvals policy remove` | Waits for approval |
| Fewer approvals needed | Waits for approval |
| A tick removed under **Needs approval** | Waits for approval |
| Any other change of who approves: a group added, a group swapped, the last group unticked | Waits for approval |
| [Unprotecting or deleting a protected secret environment](/secrets/approvals#unprotecting) | Waits for approval |

Who approves counts as tighter only when you untick some of the groups that already approve and keep at least one. A group holds whoever its maker put in it, so naming a new one is a wider set of approvers, also when it replaces "whoever holds Manage".

For example, `shop` needs 2 approvals from `release-managers`. You ask for 1:

```sh
vigil approvals policy set shop --required 1
```

```txt
■ Weakening the protection of shop waits for approval: someone else decides it under the policy as it is now (request 7c41e0…)
Someone else approves it: vigil approvals approve 7c41e0…
```

Two members of `release-managers` approve it, and only then is 1 the number. Removing the policy afterwards waits again, for one of them.

In the app, **Settings › Protection** says **A change that weakens this protection waits for approval**, with a link to the request. The request's page shows the protection as it is and as it will be.

- You cannot approve your own request, whatever group you are in.
- A request about a protection that was changed since is closed as **Changed since**. Ask again.
- What a request asks for is kept sealed with the vault key. On a Core that no longer has that key (a backup restored without it), approving the request closes it and says so. Ask again: that makes a new request.
- A policy is never set, removed or decided through [MCP](/ai/mcp).
- In an emergency an admin [breaks glass](#break-glass): the change is made at once, and the audit log holds an `approval.bypassed` with the window's id and what was weakened.

## Asking

You do not ask in a special place. You do what you meant to do, and Vigil answers that it waits:

```sh
vigil app deploy shop
```

```txt
■ shop is protected: this waits for approval (request 5f0c2a…)
Someone else approves it: vigil approvals approve 5f0c2a…
```

The CLI exits with status 2, as for anything that is held up. The API answers `202` with `{ "approval_request": { "id": "…", "status": "pending" }, "message": "…" }` instead of a run. In the app a toast says so, with **Open request**.

Asking the same thing again while it waits gives you the same request.

## Deciding

**Security › Approvals** lists the requests: what each asks ("Deploy shop"), who asked, how and when, its state, its approvals so far ("0 of 1") and when it closes. The ones you may decide come first, marked **Waits for you** in amber, and are counted in the sidebar; the dashboard shows them under **Waiting for your decision**. You can open **Approvals** even with an empty queue.

Above the list you choose which requests it shows:

| View | What it lists |
|---|---|
| **Waiting** | every request that waits and that you may see |
| **Decided** | the closed ones: approved, rejected, withdrawn, expired or changed since |
| **Asked by me** | yours, waiting or closed |

**No requests waiting** describes the queue. **Protected** separately lists the apps and secret environments you can see that require approval. It shows who approves by default or which groups decide, and how many approvals are needed. An app is protected by its policy. For a secret environment the **Protected** switch decides whether changes wait. With the switch on and no custom policy, one other admin approves. Select a target to open its settings.

**Break glass** shows the open [break-glass](#break-glass) windows. If Vigil cannot check the queue, policies, environments or emergency access, the affected section identifies the failure. Previous results show when Vigil last checked them. Use **Try again** to refresh.

Click a request to open its page. On a phone each request is a card: what it asks and its state, then its approvals and when it closes.

### Being told

When a request is made, its approvers are told: an **Approval requested** alert (`ApprovalRequested`, Warning) opens, with a link to the request. For example, when Ana asks to deploy `shop`, a Slack channel gets "ana asks to deploy shop. It needs 1 approval. Approve or reject it in Vigil. Whoever asked cannot decide it."

- In Vigil, the alert is in the top bar's alerts and on **Watch › Alerts** only for the people who may decide the request now: not whoever asked, and not someone who already decided it. An admin who is not one of the app's approvers does not get it either.
- It goes to your [notification channels](/observability/alerts) like any other alert: a channel's alert types, levels and resources filter it, and a maintenance window on the channel, or on the app's server, holds it until the window ends. A channel is shared, so it tells everyone who reads it; a browser's notifications reach only the approvers.
- It names who asked, what and on which app (for a secret change: how many secrets, in which environment). It never carries a value, a secret's name, the config or the comment.
- It closes with the request: approved, rejected, withdrawn, expired or changed since. Nobody closes it by hand, not even an admin. A channel that got it is told how it ended. On the dashboard a waiting request shows under **Waiting for your decision**, and the line at the top counts it ("1 waits for your decision"), not again among the open alerts.

A request's page says what is asked, its state and its approvals so far, who asked, how (by hand, a workflow, a webhook…), until when, and **what exactly will happen**:

- a deploy, a rollback or a destroy: the config since the last deploy as a diff (an app never deployed shows the config it will deploy), and **What will run**: the app, who it runs as, and what the call was asked with (the services, the version, an earlier deploy to go back to);
- a config change: the config as it is and as it will be;
- a secret change: the names it sets or removes. Never a value.
- a change that weakens a protection: the protection as it is and as it will be.

Secrets in a config are masked, and `${{ secrets.NAME }}` stays as written. Beside it, **Request** lists the facts (the app or environment, which opens its page; who approves; how many approvals are needed; the asker's comment), and **Decisions** each approval or rejection so far, with its comment.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/approval-request-dark.jpg">
  <img src="../public/shots/approval-request-light.jpg" alt="A request's page">
</picture>

**Approve** and **Reject** open a dialog with an optional comment. For a [secret change](/secrets/approvals#approving-a-change), check the environment, the number of changes and each affected name. The dialog shows how many approvals are still needed. The final vote is labelled **Approve and apply**.

Once the request has enough approvals, Vigil carries it out at once **as whoever asked**. The run is theirs and records who approved it. A message confirms the result and offers **Open the run** when a run starts. A rejection closes the request without carrying it out.

The page follows the request as it changes: when someone else decides it, or its asker withdraws it, it shows that at once, without a reload. A closed request says why it closed ("An approver turned it down.", "Nobody decided in time.").

What you see depends on who you are:

- **Whoever asked** sees **Withdraw**, never **Approve** or **Reject**, and a line that says why: "You asked for this yourself. It is decided by release-managers." **Withdraw** asks first; **Keep it waiting** leaves the request as it is. On a phone, when **Approve** and **Reject** are shown too, **Withdraw** is in the **⋮** menu beside them. An admin may withdraw anyone's request.
- **An approver** sees **Reject** and **Approve**. When you already decided it, or the config changed since it was asked for, **Approve** stays but cannot be pressed, and says why when you point at it or reach it with the keyboard.
- **Anyone else who may read it** sees the request and a line saying who decides it.

```sh
vigil approvals                      # what waits
vigil approvals show 5f0c2a…         # who asked, and the diff
vigil approvals approve 5f0c2a… --comment "Checked against staging"
vigil approvals reject 5f0c2a…
vigil approvals withdraw 5f0c2a…     # your own request, taken back
```

### Who may decide

To decide a request you must be all of these:

1. **A person.** A service user decides nothing.
2. **Someone else.** Not whoever asked, and not anyone the asking is traced to:
   - a second session or an API key of the same person is that person;
   - what a service user asks for is also its maker's;
   - what a workflow asks for is also whoever started the workflow's, whether the step is a call or a script that calls Vigil itself;
   - what a webhook, a schedule, an auto update or a blueprint asks for is also whoever last saved the app's;
   - when nobody pressed anything (a push or a schedule ran a workflow, a blueprint or a build), it is also whoever saved that workflow, blueprint or build. An admin's workflow runs as Vigil itself; the deploy it asks for is still that admin's request.
3. **An approver.** In one of the policy's groups; with no group, holding Manage on the app (for a secret environment: an admin).
4. **Allowed to act on it.** Operate on the app; for a secret change, View on every name it touches, and on the server or swarm when a value is for one.

An API key decides only with **Manage** access, and only within its reach: a key limited to some resources decides nothing about other apps, and no secret change. Nothing is decided through [MCP](/ai/mcp): an AI client asks and reads.

A role change in between buys nothing. Whoever asked stays the asker after being added to the approver group, and an approval stops counting when its giver leaves the group or the company. When whoever asked leaves, their request is withdrawn: nobody can approve it any more.

The last approver group of a policy cannot be deleted. Choose another group in the policy first.

## What is approved is what runs

A request holds the call's params and a digest of the app's config as it was when it was asked for.

- **The config changed since?** The request can no longer be approved. An attempt closes it as **Changed since** (`stale`), and you ask again. The page shows what changed.
- **Approved once, run once.** An approved request starts one run. Approving it again is refused, and the next deploy asks again.
- **While an approved run is under way**, saving the app's config is refused until it ends.
- **Whoever asked is gone?** A deactivated account's requests are withdrawn. A request made with an API key that was since revoked is not carried out.

Some things are outside the digest, because they are not in the app's config:

| Outside | What to do where it matters |
|---|---|
| The commit a branch points at when the run starts | Deploy a commit (`vigil app deploy shop --commit 4f0c2a1`), or protect the branch |
| A file kept on the server or in the repository | Tick **Config changes** so that `WriteAppFile` waits. For an app of files on the server, whoever may write that folder another way (a terminal, another app of files on the server in the same folder) changes them: see [the server itself](#what-protection-does-not-cover) |
| What an image tag points at | Name the image by digest (`web@sha256:…`) |
| The value behind `${{ secrets.NAME }}` | Keep it in a [protected environment](/secrets/approvals): its values change only with an approval of their own |
| The [build](/deploying/builds) an image app takes its image from | Give Manage on the build as carefully as on the app |
| The server's or swarm's own settings (its secret environment) | Manage on a server is for the people who run it |

## Nothing skips

Whatever would deploy a protected app without a person makes a request, exactly as a person does. There are no exemptions.

| What starts it | What happens |
|---|---|
| A [workflow](/automation/workflows) step | The step fails with "waits for approval", and a request waits |
| A deploy of several apps (`apps`, `pattern`) | The protected ones are asked for, the others run |
| A [webhook](/deploying/webhooks) or a CI call | Answered `202` with `approval_request`. Nothing is queued to run later by itself. |
| A CI job signed in with [its own identity](/cicd/ci-trust#protected-apps) | The same. The job can wait for the decision (`--wait-approval`). Whoever made or last changed the rule does not approve it (a deploy, values it asks to keep, images it writes into the app), and a GitHub Environment's reviewers do not count. |
| A [schedule](/automation/workflows#schedules), an [auto update](/deploying/auto-updates), a redeploy after a secret changed | A request waits. The next poll finds the same request. |
| A [blueprint](/automation/blueprints) | Its deploy is asked for. With **Config changes** ticked, its change to the app is asked for too, and not made. |

A blueprint cannot declare a policy. Who approves is decided in Vigil by an admin, never by whoever can push to a repository.

## What protection does not cover

Protection is on the app and its calls. Know its edges:

- **Another app with the same compose project.** It cannot exist: Vigil refuses to save an app whose compose project another app on that server already uses, so nobody deploys over a protected app under another name.
- **The server itself.** Whoever holds Operate on the server can still stop or remove a container there, and whoever holds Terminal can open a shell. Give those permissions as carefully as the approver role.
- **Who pushed.** Vigil does not know who pushed to a repository. A push's request is traced to whoever saved the app (and the workflow or blueprint it ran through), not to the person at the keyboard. If your approvers can also push, protect the branch at your git host.
- **Admins.** An admin sets policies (for a secret environment, so does someone whose role [manages secret environments](/security/users#capabilities)), and [cannot weaken or remove one alone](#weakening-a-protection). An admin can still make accounts, put people into an approver group and give Manage on an app, and each of those can add an approver. All three are in the [audit log](/security/audit-log); keep the number of admins small.
- **An app that is deleted and made again.** Without **Destroy and delete** ticked, whoever may delete the app can delete it and make an unprotected one of the same name. Tick it where that matters.


## Break-glass

For an emergency: production is down and no approver can be reached.

Open **Security › Approvals**, press **Break glass**, say **why** (at least 10 characters), choose how long (at most 60 minutes, 30 by default), and prove it is you with [everything your account has, together](./two-step#everything): your password and, if you have a second step, a code from your authenticator or a touch of your passkey or security key as well. The password alone or the second step alone starts nothing, and a recovery code is not accepted. An admin with no password gives the second step. An admin whose account has neither (it signs in through a sign-in provider only) starts one in the 10 minutes after signing in, and is otherwise offered to sign in again. **Start break-glass** opens the window; until everything is there it waits, and says on it what is still missing ("Enter your password", then "Enter a code from your authenticator app").

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/approvals-break-glass-dark.jpg">
  <img src="../public/shots/approvals-break-glass-light.jpg" alt="Starting break-glass">
</picture>

Until the window ends, what **you do yourself** to protected apps and in protected secret environments needs no approval. It is loud everywhere:

- a **Critical alert** (`BreakGlass`) goes to every [notification channel](/observability/alerts), whatever the channel filters by and even in a maintenance window, with your name and your reason. It stays open until the window ends: nobody closes it by hand, not even an admin. End the window and it closes.
- the [audit log](/security/audit-log) records `break_glass.started`, one `approval.bypassed` for each action with the window's id, and `break_glass.ended` with how many went through.
- a band stays under the top bar, over every page of yours, with what you gave as the reason, the time left and **End**.
- the Approvals page's **Break glass** section lists the window with its reason, its time left ("29 min left") and **End**. You see your own; admins and auditors see every open window, and the last eight past ones: when, how long, and how many actions went through ("3 minutes ago · 4 min · 1 action went through"). An admin may end anyone's window there.

Rules that do not bend:

- Admins only, signed in. An API key starts no window and passes through none, and neither does MCP.
- No reason, no window.
- It covers your own direct actions. A workflow you start, a webhook and a schedule still ask.
- It is also the only way an admin deletes or moves a secret that has a value in a protected secret environment.
- It is also the only way an admin weakens or removes a protection alone. Each such change is an `approval.bypassed` that names what was weakened.
- It ends at its time, when you press **End**, when you stop being an admin, or when your account is turned off.

```sh
vigil approvals break-glass            # the open windows
vigil approvals break-glass history    # every window: who, why, how many actions
vigil approvals break-glass end
```

## In the audit log

| Action | When |
|---|---|
| `approval.requested` | a request was made (who, what, how it was started) |
| `approval.approved` | an approval was given; `status` says whether the request is now carried out |
| `approval.rejected`, `approval.withdrawn`, `approval.expired` | a request closed without being carried out |
| `approval.stale` | a request closed because what it asked about changed |
| `approval.bypassed` | an action went through in a break-glass window |
| `break_glass.started`, `break_glass.ended` | a window opened or closed |
| `policy.changed` | a policy was set or removed, or an environment was protected or unprotected. `reason` says in what it is weaker (`weakened: removed`, `required`, `covers`, `approvers`), `was` the number of approvals before. |

A request to weaken a protection is an `approval.requested` of the kind `protection`, with the same `changes`.

Details hold names and counts only. A secret change's request lists names, never a value.

## Related

- [Protected environments](/secrets/approvals)
- [Permissions](./permissions)
- [Audit log](./audit-log)
- [Alerts](/observability/alerts)
