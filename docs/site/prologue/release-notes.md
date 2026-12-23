---
title: Release notes
---

# Release notes

What each version of Vigil brings, newest first. Anything in a later version that changes how an existing install behaves is also in the [Upgrade guide](./upgrade), with what to do about it.

## Versioning

Vigil follows semantic versioning. Core and every agent report one version; an agent whose version differs from Core's raises a **ServerVersionMismatch** alert (turn it off on a server's **Settings** tab with **When its agent's version differs from Core's**). Upgrade Core first, then the agents.

Each release is published as three images, `ghcr.io/mako-code/vigil-core`, `ghcr.io/mako-code/vigil-agent` and `ghcr.io/mako-code/vigil-cli`, for linux/amd64 and linux/arm64, signed with cosign and the project's key (`cosign.pub` in the repository; see [Installation](/start/installation)) and carrying an SBOM and provenance. Each is tagged with its version (`1.1.4`), its minor line (`1.1`, which moves to each patch), its major (`1`) and `latest`. The public release workflow gives a pre-release its exact version tag (for example, `1.1.0-rc.1`). Until the first stable version is tagged, it also assigns `latest` to pre-release images. Pin the exact version when testing. The GitHub release attaches the CLI as one file (`vigil-<version>.mjs`) and the agent as one file per platform, each signed with the same key (`<file>.sigstore.json`) and with its SHA-256, and lists every change since the release before.

The API, the file formats, the settings and the environment variables keep their names within a major version. [Compatibility](/reference/compatibility) says what that promise covers.

## 1.1.5 {#v1-1-5}

A second release of fixes, more than 130 of them, most for faults older than 1.1.4. The most serious ones: deleting an app could remove another app's folder, a typo in a blueprint's file could delete a running app, an app on a swarm with several services could not be changed with the default settings, and a volume restore that was cut off started the app on half its data. Upgrade Core and every agent, and read [what changes](./upgrade#v1-1-5).

### Security

- **Secrets stored in the clear.** A value sent as a secret to a name that held a plain value was stored plain and shown to everyone who may view it. The name now becomes a secret with it. The CLI and the import say which names are plain and stay so.
- **API keys for chosen resources** could overwrite and delete any secret, and keys that may not know which secrets exist read their names in the history, share links and approval requests.
- **A server's own value** of a secret was given out by an export or a comparison to people who may not see that server.
- **Rotation.** Someone with **Manage** in one environment could stop another environment's rotation of a secret, or weaken its generator.
- **Undoing a change** could delete a different secret that has the name now.
- **Approvals.** The webhook secret in a change that waits for approval was kept readable in the database. A change asked for by an account that 1.1.3 deleted could still be approved. An approval now does only what its request said.
- **Groups.** Renaming a group that the security policy names no longer turns its two-step requirement off. The only group that approves for a protected app or environment can no longer be deleted.
- **Vulnerability policy.** A service behind a Compose profile was started without a scan.
- **A short request could hold Core up for everyone.** Every pattern Core matches against text from outside now takes time in line with the text's length.

### Apps and deploys

- **Folders.** Deleting an app removes its own folder, also after a rename, and never another app's.
- **Swarm apps.** Changing one of several services no longer fails **Verify** while everything runs.
- **Secrets in a Compose file** reach the container exactly: `0123` arrived as `83`, `pass #word` as `pass`. What can't be passed whole stops the deploy and is named.
- **Updates.** An image or a tag you rolled back from stays away until you deploy it, also when another service is updated. **Follow newer tags** goes on with the next version after one that failed.
- **Rollback** works with `--pull=always` and with a command wrapper that covers only some commands. It never writes over the files in your own folder on the server, nor deploys changes you saved but did not deploy.
- **Some services.** A deploy of a few services no longer hides that the others still run an old secret or setting.
- **Pushes** that wait for a busy app are deployed in the order they came. An older release could end up live. Each waits an hour of its own.
- **Moving an app** to another server: its page says that the old copy still runs, and takes it down there.
- **Destroying or deleting an app** also takes down its services behind a Compose profile. They went on running without an app.
- An app whose Compose file broke can still be stopped, started and restarted.
- **Deploy an app** takes the variables of the template or file you chose last. An image named by digest is deployed as written.

### Servers, volumes and swarms

- **Restores.** Once a restore has cleared the volume, it finishes even when Core restarts or the connection drops. If it can't finish, the app stays stopped and a **Volume partly restored** alert says what to do. A volume that is only partly restored is never backed up as if it were good.
- **Restoring single files** no longer deletes a file it cannot put back, and keeps the owner and mode of folders it makes again.
- **Backups** that finished while the connection was lost are listed. A log that is cut short while it is read no longer fails a live backup.
- **Disks and network.** A server whose agent runs in a container shows the host's real network traffic, and never one disk's figures for another. Disks it can't read are named. See [Every disk of the host](/fleet/connecting#every-disk).
- **A long command** run in a container, or one that holds tabs, runs whole and returns.
- **Rotating a swarm config or secret** ends when a task finds no node to run on, and names the service.
- A swarm is no longer reported as unhealthy while its agents reconnect after Core starts.

### Core

- **After a restart**, a deploy, build, workflow or backup that was cut off raises its alert and starts the workflows that react to it, once.
- **A full disk** no longer ends Core or keeps it from starting, and work that waits is kept.
- **Runs that print a lot** no longer take gigabytes of memory or cut off open browsers.
- **Build machines on AWS** are terminated when Core stops during a build, or at its next start.
- **Restored without its vault key**, Core takes secrets again. **Settings › Diagnostics** names every value to enter again.
- **Settings Core can't read**, such as a time with a typo, are named in its log and in Diagnostics. Before, they were ignored without a word.
- **Behind a reverse proxy**, the documented setup now works for a Core that runs in a container, and Core says when a proxy is not trusted.

### Blueprints, workflows, alerts and the CLI

- **Blueprints.** With **Delete what the files leave out** on, something declared in a file that can no longer be read is kept, and the run names the file and line. The rest still applies.
- **Commit** never writes a file that doesn't read back, keeps `.json` files as JSON, and leaves alone what a colleague pushed that you have not applied yet.
- **When a deploy fails**, the starting point for a workflow, really rolls back. Its script never did. Workflows you made from it work now as they are: `RollbackApp` without `history_id` goes back to the last good deploy after one that failed.
- **Alerts.** A channel limited to some levels hears that an alert it was told about has ended.
- **A wait** can come from an input, as `5s`, `2m` or `1h`. One that can't be read fails its step; it was skipped before.
- **CLI.** `vigil run` refuses the name of a call that changes settings and names the right command. `vigil workflow run` refuses words it does not know. Nothing waits for an answer nobody can give.

### In the app

- **Two people** can edit the same backup rules, tags or group: both changes are kept, or the second person is asked.
- **Signing in again** through a provider opens a window of its own, so the page and what you typed stay.
- **Export and Import** of secrets show and write only what you chose last.
- **View only.** People who may only read no longer see switches that flip and buttons that are refused.
- **The variables of an app** keep a `$` you type into a value.
- **The audit log's search** finds the words the list shows, in English and German.
- Workflow groups, schedules in another time zone, long names, phone layouts and many texts were put right.

[Upgrade from 1.1.4](./upgrade#v1-1-5).

## 1.1.4 {#v1-1-4}

A release of fixes. The most serious ones: one very long line of output could end the agent, a rollback could start the broken image again, some volume backups could not be restored, and changing one variable of an app could damage the others. Upgrade Core and every agent, and read [what changes](./upgrade#v1-1-4).

### Security

- **People who leave.** Deleting an account now ends its share links and withdraws its approval requests, as deactivating it does. Before, a deleted person's request could still be approved.
- **Two-step sign-in.** Groups given by name in `VIGIL_SECURITY_POLICY` asked nobody for two-step sign-in. A group that the policy names can no longer be deleted, which turned the requirement off without a word. Someone who joins such a group later gets the full time to set it up.
- **Vulnerability policy.** With **All deploys** on, Vigil scanned the images of the last deploy. It now scans [the ones about to start](/deploying/deploy-safety), also on a first deploy and a rollback by hand.
- **Audit log.** A long name with an emoji at the wrong place made the log look tampered with. A chain broken that way verifies again. Syslog events to a receiver that asked for a client certificate were counted as delivered; they are now sent again, and the failure shows.
- **Secrets on screen** are hidden as soon as your session ends.

### Deploys, builds and Git

- **Rollback** runs exactly the images that ran, by digest, on servers and swarms. A `latest` that turned out broken was started again before. An auto update does not bring back an image you rolled back from. A rollback also works after the branch or tag is gone, and never writes `«secret»` into a file.
- **Pushes.** GitLab, Gitea, Forgejo and Bitbucket pushes of commits older than a day are no longer refused. Every branch and tag of one Bitbucket push counts. Moving a tag deploys again. A push to one branch no longer cancels the build of another ref.
- **Updates.** Private images are checked with the app's own registry account. A registry that does not answer is shown as a failed check, not as "no newer image". Each service has its own waiting time.
- **Deploy if changed** notices a changed environment, secret or setting.
- **Environment.** A secret such as `pass #word` reaches the container whole. Compose cut it at the `#`.
- **Redeploy after a build** waits for a deploy that is still running, instead of being skipped.
- **Pipelines.** `vigil app deploy --wait` keeps asking for two minutes when Core does not answer.
- A Git submodule that moved to a new address, a registry account with capital letters, and `${TAG:-main}` in an image name now work.

### Servers, volumes and swarms

- **The agent** no longer ends when a command prints a line longer than 8,192 characters, and an error in one call fails only that call.
- **Volume backups.** Volumes with links that point elsewhere, long folder names or very many files can be backed up and restored. A restore checks the free space before it clears anything. Containers in a restart loop and swarm services are stopped too, so nothing writes to the volume meanwhile. Two backup rules due at once both run.
- **Browsing a volume** works for private folders such as a database's, and for folders with very many files. A file that is not UTF-8 text is no longer offered for editing, which damaged it.
- **Stop all containers** leaves Vigil's own container running.
- **Rotating a swarm config or secret** waits for each service, and puts all of them back when one refuses the new value.
- **Logs** show long lines as they were printed. **Run a command** returns when the command ends in a comment, `&` or `;`.
- A global swarm service that no node may run no longer makes the swarm critical.

### Blueprints, workflows, alerts and import

- **Large files.** Saving an app or planning a blueprint with thousands of lines no longer blocks Core.
- **Blueprints.** An app declared with only `repo` or `service` gets the right source. Changes to roles alone are applied. Swarms, masked addresses and workflows that use `${{ inputs.X }}` no longer keep a blueprint pending or stop its plan. **Commit** keeps what a colleague pushed in the meantime.
- **Cancel** stops everything the run started, also what a step started on several resources.
- **Workflows** that start themselves are stopped. Schedules say when they really run.
- **Alerts.** A channel always hears that an alert ended, also after a restart. Long reports are shortened to what each service accepts. Failed workflows and builds arrive on ntfy and Pushover as failures.
- **Checks** with the same name on one app are refused; the second was never run.
- **Import** reads `.env` files by Compose's rules, so values with quotes, comments, `${OTHER}` and several lines arrive as they were. What cannot be taken over is named.
- **Secrets.** YAML and JSON imports keep `0123` and `1.10` as written, and a `.env` import names the lines it cannot read. A secret made again under a deleted name no longer inherits the old rotation, which replaced its value.
- **Directory and SCIM.** A person whose Vigil name differs from the directory's is no longer signed out every few minutes. A refused SCIM change changes nothing.

### In the app

- **Your work is kept.** Changing one variable leaves every other line and comment as it was. Words typed while a save is under way stay. A pasted key or certificate keeps its lines, and stays hidden.
- **When your session ends**, Vigil asks you to [sign in over the page](/security/sessions#when-a-session-ends-by-itself), and what you typed is still there.
- **When someone deletes what you have open**, the page says who did, and lets you copy what you typed.
- **Terminals** whose shell ended offer **Open it again**.
- **Logs** mark the place where lines are missing after a lost connection.
- **Activity** gets the days right after midnight and when the clocks change, and **Show older** skips nothing.
- `vigil run DeployApp shop commit=12e4567` deploys that commit, and `vigil ssh web rm -f file` passes every option on to the server.

[Upgrade from 1.1.3](./upgrade#v1-1-4).

## 1.1.3 {#v1-1-3}

This release fixes several security problems that let people with limited access reach further than their grants: see the [security advisory](https://github.com/mako-code/vigil/security/advisories/GHSA-fqr9-jpxc-859w). Upgrade Core and every agent, and read [what to check](./upgrade#v1-1-3).

### Security

- **Compose command wrapper.** With a wrapper that puts quotes around `${{ command }}`, such as `sops exec-env .env.enc '${{ command }}'`, someone with only **Operate** on the app could run a command on its server through **Run service**. The command now stays one argument, however the wrapper quotes it.
- **Attach on the server.** Reading and writing an app's or a build's files on its server, checking its compose file and asking its repository for new commits now need whoever saved it last to hold **Attach** there, as deploying it does. Before, **Manage** on the app was enough to reach the host.
- **Run service.** A command of your own now needs **Terminal** on the app, like a shell in its container. The service's own command still needs only **Operate**.
- **Protected apps.** A change saved on an app whose deploys wait for approval is [used by nothing else](/security/approvals) until an approved deploy brings it. Restart, Destroy, Pull images and the logs could run its new wrapper or hooks before. An approved deploy no longer approves what a workflow changes on its event, and a break-glass window covers only what the admin does themselves.
- **Secrets.** Someone who holds **Manage** without **Reveal** could read a value by deleting it and setting it again as plain, by moving it, or by making it plain where another environment still had an old value. Each now needs **Reveal**. An export asks for Reveal on Core's own secrets too, names only what you may view, and swarm inspect hides secret values.
- **Passwords.** Setting a first password on an account that has an authenticator app or a key asks for a code or a touch of the key. Wrong tries at `UpdateUserPassword` are counted.
- **Repositories and builds.** Reading a repository for a new app no longer fetches its submodules, whose addresses could point inside your network. A Dockerfile written in Vigil no longer follows a link an earlier checkout left behind.

### Fixed

- **Blueprints.** With **Delete what the files leave out** on, a path that could not be read, or an empty folder where a disk was not mounted, deleted everything declared there. Now nothing is deleted, and the run fails and names the path.
- **Upgrades.** If the upgrade helper runs into an error after it stopped Core, such as a full disk, it starts the old Core again.
- **Runs.** A run cancelled between two steps no longer starts the next one. Cancelling a workflow stops only the runs it started, and cancelling a command stops everything the command started. A full disk no longer ends Core. Core keeps the last 4 MB of each step's output while it streams.
- **Deleting an app** is refused while a deploy changes its containers, and a first deploy that was cancelled no longer leaves containers behind.
- **Alerts and checks.** A check that still fails after a restart is no longer announced as recovered. A recovery inside a maintenance window is sent when the window ends. Image updates are not announced again after a restart.
- **Maintenance windows** open once, for their whole length, on the days the clocks change.
- **Auto updates** leave an app you stopped alone, and keep their waiting time when a registry does not answer.
- **Volume backups** start the containers they stopped again when the agent or Core restarts in between.
- **Submodules.** A deploy or build whose Git submodules cannot be updated now fails instead of running their old code, and a pinned commit gets its own submodules.
- **Terminals and logs.** A large paste no longer blocks the server's connection. A log that comes faster than your browser takes it stops and says so. A stream ends when your access to it does.

### Easier to use

- The app's page says why a deploy failed, and says so when the saved compose file is not what runs, after an automatic rollback too.
- `vigil` refuses an option it does not know and suggests the one you meant, and `vigil run` does the same for a call's parameters. `vigil login` hides your password and checks the address first. `vigil app logs -f` follows every replica and takes `-n`.
- **New secret** and **Import** ask before Escape discards what you typed or pasted. Signing in with an empty password or a missing two-step code says what is missing, and no longer counts as a wrong try.
- A server without the Docker Compose plugin is named as such when a deploy fails.

[Upgrade from 1.1.2](./upgrade#v1-1-3).

## 1.1.2 {#v1-1-2}

- **App status.** After a deployment or removal, a slow monitoring check could briefly bring back an older container list. Vigil now keeps the newer list.
- **Komodo imports.** Large procedures preview faster because Vigil no longer looks up every step’s target just to count stages and show warnings.
- **Release checks.** Fresh installs and upgrades from the latest stable release must pass on both native Linux AMD64 and ARM64 runners before publication.
- **Dependencies.** Updated the web interface libraries, Core and CLI dependencies, and the agent’s WebSocket library.

[Upgrade from 1.1.1](./upgrade#v1-1-2).

## 1.1.1 {#v1-1-1}

- **Terminals.** Recreating a terminal with the same name now closes the old session and keeps the new shell available. If the replacement cannot start, the original session stays open.
- **Documentation.** Screenshots on 18 pages now display in light and dark mode on GitHub. The built-in docs still follow the selected theme.

[Upgrade from 1.1.0](./upgrade#v1-1-1).

## 1.1.0 {#v1-1-0}

Vigil’s first public release brings deployment, monitoring, secrets and access controls together on your own infrastructure. Start with [one Docker host](/start/installation), then [connect more servers](/fleet/connecting) as your fleet grows. Use a fresh data directory for this release. See the [upgrade guide](./upgrade#v1-1-0).

### Highlights

- **Deployments.** The [app wizard](/deploying/apps) keeps edits as you switch between Compose sources. Review shows where each variable will be stored and separates the first deployment from future GitHub App pushes. The [rollback workflow](/automation/workflows) shows which apps can trigger it.
- **Secrets and approvals.** If only some environments accept a [new secret](/secrets/in-the-app), retry the failed values without writing the others again. [Approval reviews](/security/approvals) explain when your vote will apply a change and keep secret values hidden.
- **Monitoring.** [Activity](/observability/activity) searches the full history you can see. Combine a name or operation with a resource type and an outcome. [Alerts](/observability/alerts) reports the last 14 local calendar days independently of the current list filters.
- **Disconnected servers.** An unverified service has a connection check and retry path. [Logs](/observability/logs) show interrupted streams so you can retry them while keeping the lines already received.
- **Access.** Search distinguishes opening a page, executing an operation and asking for approval. Review [user access](/security/users) before saving grant changes.
- **API.** [ListActivity](/reference/api/system#ListActivity) adds optional `q`, `q_operations` and `before_id`. [CountAlerts](/reference/api/observability#CountAlerts) accepts optional `day_bounds` for interval counts. Omitting the bounds or sending `null` returns the usual open counts.

## Platform overview

Core serves the web app, API and documentation. Its embedded agent manages the local host. Add an agent to each additional server you want to manage.

### Apps

- An [app](/deploying/apps) is what you deploy: a compose project on a server, or a stack on a swarm. Its [source](/deploying/apps#sources) is a **Compose file** you write in Vigil, a **Git repository** (GitHub, GitLab, Gitea, Forgejo, Bitbucket or any other host), a **Host folder** on the server, or an **Image**. A compose app can use several files, env files, and commands to run before and after a deploy.
- An **Image** app runs [one image](/deploying/apps#one-image): from a registry, or one of your builds, with its ports, volumes, networks, restart policy, command, labels, replicas, memory and CPU limits, and a health check in a form. **Edit as compose** turns it into a compose file you write yourself.
- **Deploy an app** starts from GitHub (your GitHub App's repositories, a git account's, or a public search), any git host by its address, a folder on the server, a [template](/deploying/templates), a compose file you write, or an image. Vigil finds the compose files and the variables they ask for.
- **Adopt** what already runs: a compose project becomes an app, and so does a lone container. The container keeps running until the app's first deploy recreates it, and is put back as it was if that deploy fails.
- [Deploy checks](/deploying/deploy-safety) watch for restarts, early exits and failed health checks. If a deploy fails, Vigil can restore the last good release in the same run.
- **When to deploy** says what deploys an app: a push to a branch, a tag such as `v*`, a release or a signed request ([webhooks](/deploying/webhooks)). With **Only manually** on, only a person, a schedule or a workflow deploys it. A delivery sent twice runs once.
- [Auto update](/deploying/auto-updates) looks for newer images, follows tags such as `1.x` or `stable`, and can restrict automatic updates to the days and hours you choose. Updates found outside that window stay visible until the window opens.
- [Rollback and promote](/cicd/rollback-promote): every good deploy is kept, so you can deploy an earlier one again, or deploy exactly what staging runs to production.
- Logs, terminals, inspect and autoheal for every app's containers, and a notice (or, if you choose, a redeploy) when a secret it uses changed since its last deploy.
- [Check for new commits](/deploying/webhooks#check-for-new-commits) lets apps and builds follow git without inbound access.

### Builds

- A [build](/deploying/builds) turns a git repository into an image, versions and tags it, and pushes it to one or several registries. An app that uses it can redeploy after each build.
- A build runs on a server of yours or on a **build machine**: an agent at an address, or an AWS instance started for the build and terminated after it. Admins keep build machines in **Settings › Build machines**.

### Servers and the agent

- [Tailscale Serve](/start/installation#tailscale) gives Core private HTTPS access. Connect a server over Tailscale or [add a private HTTPS endpoint](/deploying/apps#tailscale) to a Compose app.
- The agent is one small program, written in Go, the same on every server: run its image or the single file attached to each release. It connects out to Core, so the server opens no port, or Core connects in to it. Core runs its own agent for the machine it is on.
- Each agent has its own key, Core checks it on every connection, and the keys rotate.
- An [agent without Docker](/fleet/connecting#without-docker) (`VIGIL_DOCKER=off`) runs sandboxes, a host terminal and usage figures, and never touches Docker.
- Every container, image, network and volume on each server, on its **Containers**, **Images**, **Networks** and **Volumes** tabs, with Docker events and a port map. [Volume backups](/fleet/volumes) go to a folder or S3, encrypted, and you can restore a single file from one.
- [Swarm](/fleet/swarm): nodes, services, tasks, stacks, configs and secrets.
- [Terminals](/fleet/terminals) in the browser that survive a closed tab, and `vigil ssh` from yours.
- [Sandboxes](/deploying/sandboxes): microVMs from any image, with microsandbox.
- Podman works through its Docker-compatible socket.

### Workflows, schedules and blueprints

- A [workflow](/automation/workflows) is steps that run in order: a call (deploy an app, run a build, prune a server, start another workflow), a TypeScript script with Vigil's API client ready, a checkout that clones a repository on a server and runs commands in it, or a group of steps that start together.
- A workflow runs when you start it, on a [schedule](/automation/workflows#schedules) written in plain English or cron, from a signed push, or when something happens in Vigil: a deploy that went well or failed, an alert, Core starting.
- [Blueprints](/automation/blueprints) declare your setup in YAML files in git: one document per resource (`kind`, `name`, `config`), secrets and roles included (a secret's value is never written back). Vigil shows the plan before it applies anything, can commit changes made in the app back to the files (keeping your comments), and points to a problem by file, line and column. `/schema/vigil.json` gives your editor completion.
- A blueprint can't declare a workflow with a script, anything on Vigil's own server or a role until an admin turns that on for it.

### Secrets

- [Secrets](/secrets/) has a place of its own: names in folders, a value per environment (Development, Staging, Production, or your own), overrides per server, and references between secrets. An app says which environment and folder it reads; `${{ secrets.NAME }}` finds the nearest value, `${{ secrets['/shop/payments/STRIPE_KEY'] }}` picks one by its full path.
- Who may view, use, change or reveal a secret is granted per environment and folder. No list ever shows a value. A reveal shows one value and is written to the audit log.
- Every change is a version: compare, roll back, take a snapshot, or put a whole environment back as it was at a moment.
- Each environment has its own key, sealed by Core's vault key. Deleting an environment makes its values unreadable for good.
- Values can be generated and rotated on a schedule. **Share once** creates a [one-view link](/secrets/sharing) for a password or message without saving it. The web app encrypts both new messages and saved values in the sender’s browser. The recipient needs no account: the link opens a page of its own that reads nothing until they choose **Show the secret**, decrypts in their browser, and loads nothing from anywhere but Vigil. A link made from a saved secret is taken back the moment that secret's value changes or is deleted.
- A secret reaches a command as an environment variable, never as text inside the command.
- [Secret syncs](/secrets/github-sync) push a folder to a repository's GitHub Actions secrets and show when GitHub's copy has drifted.
- [Leak scanning](/security/leak-scanning) points out a password or token written into a compose file or an environment when you save, with **Turn it into a secret**, and scans an app's repository for secrets on each deploy.
- `vigil secrets` in the CLI: `get`, `set`, `export`, `import`, `share`, `history`, `rollback`, and `run -- <command>`, which puts the values only in that command's environment.

### Approvals and break-glass

- [Protect](/security/approvals) an app, and a deploy of it (or its destruction, or a change to its settings, as you choose) creates a request instead. Someone else decides it, one to five approvers, from the groups you choose. A [protected secret environment](/secrets/approvals)'s changes wait for approval the same way.
- Nobody approves their own request, and a request that changed since it was created can't be approved. Weakening a protection waits for approval too.
- Requests show on the Approvals page, on the dashboard and in your notification channels, and `vigil approvals` decides them from the CLI.
- In an emergency an admin can **break glass**: act without approval for up to 60 minutes, with a reason, after proving it is them with everything their account has: the password and the second step together (a code, or a touch of a passkey or security key), never a recovery code. Handing the super admin role on asks for the same. A critical alert goes to every notification channel, a band stays over the admin's pages until the window ends, and the audit log records each action taken in it.

### CI/CD

- The `vigil` CLI ships as one file for Node 20 or later and as the `vigil-cli` image. It waits for a deploy, exits 0, 1 or 2, and prints JSON or a GitHub job summary.
- The [deploy GitHub Action](/cicd/github-actions) (`mako-code/vigil/actions/deploy`) deploys and reports GitHub Deployments, and `mako-code/vigil/actions/blueprint-plan` posts a blueprint's plan on a pull request. [GitLab CI](/cicd/gitlab-ci) and [any shell](/cicd/shell) use the CLI.
- Apps can deploy an exact commit and images built in CI.
- [CI trust](/cicd/ci-trust): a GitHub Actions or GitLab CI job signs in with its own identity, so you keep no Vigil key in CI. A rule says which repositories, branches, environments and workflows you trust. A matching job gets a credential that lasts 15 minutes and reaches only the apps the rule lists, and can hand values to that one deploy. A protected app still waits for approval.
- [Preview apps](/cicd/preview-apps): a recipe for an app per pull request.

### People and sign-in

- [Accounts, groups and roles](/security/users): a role bound to a person or a group applies at once, and a change to it reaches everyone who has it. An **Auditor** role reads the audit log and changes nothing.
- [Permissions](/security/permissions) per resource and per type: **None**, **View**, **Operate** and **Manage**, plus Terminal, Attach, Inspect, Logs and Processes, which no level includes.
- Sign-ups are off by default: people join with a single-use **invitation**. Deactivating someone ends their sessions, API keys and grants at once. What runs as them is listed on their **Ownership** tab, to hand over to someone else before they are deleted.
- Sign in with a password, a [passkey](/security/two-step) (also without a password), [LDAP or Active Directory](/security/ldap), or [sign-in providers](/security/sso): OpenID Connect (Authentik, Keycloak, Microsoft Entra ID, Google) and GitHub. A provider only says who someone is; what they may do is set in Vigil. Once a provider works and your own account is linked to it, you can turn password sign-in off.
- [Security keys](/security/two-step#security-keys) beside passkeys: a hardware key (FIDO2 or U2F) is added as a second step after the password, with nothing stored on the key. Each passkey and key shows whether it stays on one device or is synced. **Your account › Sign-in** [says what your second step is](/security/two-step#the-card), what the security policy asks of you and what is still missing.
- Every change to how an account signs in asks its person to [confirm it is them](/security/two-step#confirming): the password, a code, a touch of a passkey or security key, or, for an account that has none of these, a sign-in of the last 10 minutes.
- [SCIM 2.0](/security/scim) creates, changes and deactivates accounts from Okta or Microsoft Entra ID. A connection manages only the accounts it created unless an admin lets it manage every account.
- The [security policy](/security/policies): two-step sign-in for everyone, admins or chosen groups, and [what counts](/security/policies#what-counts) as one (any second step, a passkey or security key, or a key bound to one device), held at sign-in too: someone who has the key the policy asks for signs in with it, and a code from an app is refused; password rules; lockout after wrong tries; session and API key limits; the networks admins and API keys may come from.
- Two commands on Core's host for an admin who is locked out, with no network path to either: [`vigil reset-password`](/security/users#locked-out) for a forgotten password, and [`vigil reset-two-step`](/security/users#reset-two-step) for a lost key or phone with no recovery code left.
- [Sessions](/security/sessions) you can see and end. A session ends after 12 hours without use and after 7 days in any case.
- The [audit log](/security/audit-log), kept apart from Activity: sign-ins, lockouts, reveals and exports, every change to who may do what. It is hash-chained and signed, exported as JSONL or CSV, and forwarded to syslog over TLS or a signed webhook.
- [API keys and service users](/security/api-keys): a key is **View only**, **View and operate** or **Manage**, on everything or only on chosen resources and tags, with an end date.

### Watching

- The [dashboard](/start/first-steps#dashboard) tells you in one line how the fleet stands ("12 apps, 11 running, 1 failing · 3 servers, all reachable · no open alerts"), then shows open alerts first, what waits for your decision, what changed, and how your secrets and security stand.
- [Alerts](/observability/alerts) of 34 types, sent to 12 kinds of notification channel (Slack, Discord, Teams, email, ntfy, Telegram, a signed webhook, browser notifications and more), with filters and [maintenance windows](/observability/maintenance).
- Choose which channels receive a custom alert. See each delivery attempt and [copy a link to the exact alert](/observability/alerts#alerts) even after it moves off the first page.
- [Uptime and certificate checks](/observability/checks) for what an app serves, run from its own server.
- [Activity](/observability/activity) keeps every run and change with its log and the settings before and after.
- [Vulnerability scans](/security/scans) of images, scheduled per server, with policies that hold up an update whose image breaks them.
- [Prometheus metrics](/observability/metrics) at `/metrics`.

### Coming from another tool

- [Import](/operations/import) a setup from Komodo, Portainer (2.39 and 2.45), Arcane (2.17 and 3.x) or compose folders on a server (such as Dockge's) with **Import from another tool** (on the Dashboard until your first app exists, on **Deploy an app**'s first step and in search), in **Settings › Import**, or with `vigil import`: a preview first, nothing deployed and no container touched, values as secrets, and a hand-over that turns off the old tool's auto update, polling, webhooks and schedules.

### The app and the tools

- Pin frequent destinations to Search. Open it with <kbd>⌘</kbd> <kbd>K</kbd> or <kbd>Ctrl</kbd> <kbd>K</kbd>. Press <kbd>?</kbd> to [customize page shortcuts](/start/first-steps#keyboard). Vigil remembers your shortcuts, pins and sidebar width for your account in this browser.
- [Install Vigil](/start/app) on a phone or computer. The interface adapts to narrow screens and the system setting for reduced motion.
- [Colour pairs](/start/first-steps#appearance): seven bright pairs in your account menu, **Current** by default, in a light and a dark theme.
- In [English and German](/start/language): each person reads Vigil, its alerts and Core's messages in their own language.
- The interface is built with Etro. Vigil is under MIT; Etro's own files are under the Etro Attribution License, which asks for the "Built with Etro" credit Vigil shows.
- The [API reference](/reference/api/) lets you explore request and response fields, including pending approvals and errors. Select **TypeScript** to download the client for this version of Core or copy an example. The [CLI](/reference/cli) uses the same named calls.
- An [MCP server](/ai/mcp) at `/mcp` and `vigil mcp` for AI clients: 28 tools under the key's own permissions, secrets always masked, and destructive calls asked first.
- [Backups](/operations/backups) of Core's database, encrypted with a key you keep. A restore asks its admin to confirm it is them, and tells every notification channel when Core starts on the restored database.
- [Upgrades](/operations/upgrading) of Core and its agents from the app, with the images' signatures checked.

### Security

- Core and its agents speak protocol 4: every message is sealed with a key per direction, numbered and accepted only in order, and everything an agent says about itself is signed. An agent or Core of another protocol is refused, with a message that says which side to upgrade.
- Request bodies are bounded, signing out ends a session's live connection at once, a failed sign-in takes as long for an unknown username as for a real one, passwords are checked without holding up other requests, and Vigil connects only to the address it checked. Behind a proxy, Vigil uses the client's address from the last hop that isn't a trusted proxy.
- Secrets never leave Core interpolated, are masked in every log, and git and registry tokens never reach the browser. Cloud credentials in Core's environment never reach Core's own agent or what it runs.
- The images are signed, carry an SBOM and provenance, pin their base by digest, check every download against its SHA-256 and contain no setuid files. An upgrade pulls its image by digest only.
- A fresh install creates its admin account with a random password in a file only Core's user can read, and asks for a new one at the first sign-in.
