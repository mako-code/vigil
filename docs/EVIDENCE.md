# Vigil: what it does, and the evidence

What Vigil does, and how each claim is checked. Every number here comes from a file in this repo; the detail behind
each row is in `docs/FEATURES.md`.

## The API and the features

| | Vigil | Checked |
|---|---|---|
| Executions | 80 | [Registered executions](./FEATURES.md#1-executions-80) |
| Reads | 253 | [Read API](./FEATURES.md#2-read-api-253) |
| Writes | 221 | [Write API](./FEATURES.md#3-write-api-221) |
| API calls in all | 554 | `node scripts/features.mjs` compares the tables with Core's registry or a running Core's OpenAPI document. It reports duplicate, missing and stale names. |
| Alert types | 35 | the test named on each row of `docs/FEATURES.md` §4 (34 types and the test alert; None is listed beside them) |
| Cross-cutting features (apps, sandboxes, builds and build machines, workflows, blueprints, alerting, permissions, terminals, swarm, webhooks, the GitHub App, variables, the UI, deploy safety) | 275 rows | the test named on each row of `docs/FEATURES.md` §7 |

`npm run test:api` runs the full Node test suite against a disposable Docker daemon and records which HTTP
responses its Core processes return. The [tables](./FEATURES.md) separate pending or rejected requests
from calls that returned a result. For executions, the result is a run that can still fail. Follow the
linked test to check its outcome. The local report `.reports/api/coverage.json` includes the response
codes per test file. It omits request parameters, headers and response bodies.

The OpenAPI document at `/openapi.json` describes the parameters and HTTP 200 result of every registered
call. It also distinguishes a pending approval from a refusal. `packages/core/test/openapi-results.test.ts`
checks the schema references, optional fields and response variants. When a test client parses a response,
`npm run test:api` checks its JSON shape in memory. The test also rejects undocumented fields in a
record, including fields inherited from another type. Maps and Docker inspection data can carry
additional keys where the schema allows them. The report in `.reports/api/contracts.json` lists matching
operations, any missing successes and other response codes separately. A match only covers the examples tested.
Set `VIGIL_TEST_RELEASE_VERSION` for the [full release run](./site/prologue/contributing.md#test-a-local-upgrade).
Then every call must have both an observed success and a matching result.

`packages/core/test/api-names.test.ts` compares a live `GetCoreInfo` reply with its schema. The web app's calls are
typed from that document (`packages/shared/src/api-calls.ts`, written by `npm run api:calls`): a call name Core does not
register, a missing param or one of the wrong type fails `npm run typecheck`, and CI fails when the file is not current
(`node scripts/api-calls.mjs --check`). `node e2e/call-sweep.mjs <core>` opens every page and tab of a seeded Core
with its header actions, changes stubbed, and lists any call Core would refuse.

| 1.0's interface | Checked |
|---|---|
| Every API name is final, with no aliases: a resource, user, group, tag, image, network, volume and backup is named by its own word in every call on it | `packages/core/test/api-names.test.ts` (7 tests) |
| A workflow's call names an execution Vigil has, a notification channel's alert types are types Vigil raises: an unknown name is refused by name on save | `api-names.test.ts` "a workflow step calls only an execution Vigil has …", "an alerter takes only alert types Vigil raises; None is not one" |
| Core and its agents speak one protocol: another is refused at the handshake, saying which side to upgrade, in English and German | `packages/shared/test/protocol-match.test.ts` (3 tests) |
| A database a newer Core migrated is refused untouched | `packages/core/test/schema-newer.test.ts` |
| A fresh store is made by the 1.0 baseline alone, the same store (tables, columns, defaults, indices, keys) the migrations 1.0 was built with made; a store made before that baseline is refused | `packages/core/test/schema-baseline.test.ts`; `schema-newer.test.ts` "a store from before 1.0 (its migrations, no baseline) is refused by name, untouched; a 1.0 store has the baseline" |

## Features, and the test for each

| Feature | Checked |
|---|---|
| CI/CD: the CLI as one file for Node 20 or later (release download, the `vigil-cli` image, the deploy Action's copy), run with a plain `node` against a Core | `cicd.test.ts` "the bundle runs on a plain node …"; ci.yml's images job runs the image's `vigil --version`; `node packages/cli/build.mjs --check` |
| CI/CD: `vigil app deploy` waits, exits 0/1/2 (success, failure, timeout or held up), `--output json\|github`, GitHub step outputs and job summary, the run's log fenced from workflow commands | `cicd.test.ts` "deploy waits: …", "ci.ts: …" |
| CI/CD: an app deployed at an exact commit (one the branch lacks is fetched by itself) and with CI images written where its compose names them; another repository's image refused from the API and a CI body; Execute may name images only on a target that takes CI deploys | `cicd.test.ts` "an app deploys an exact commit …", "an app whose UI compose names the image …"; `ci-bodies-templates-channels.test.ts`; `shared/test/cicd-unit.test.ts` |
| CI/CD: `vigil app rollback` to the previous release, `vigil app promote` by digest through the target's own scan gate and Verify | `cicd.test.ts` "rollback goes to …", "promote deploys exactly what the source ran, by its digest …" |
| A push runs what it says on every git host: commits made days ago, each branch and tag of one Bitbucket push, a tag that moved, a GitLab branch forced back and pushed again; a tag and its branch are both built; a commit pushed while its app deploys gets its status | `push-to-deploy.test.ts` (7) |
| A roll back runs exactly the images that ran, by digest, on a server and on a swarm, says when one is gone, needs no branch or tag, and never writes a file whose secrets were taken out. An auto update leaves no failed tag in the app and does not bring back a rolled-back image, tag or version, even when it updates another service or a check runs during a swarm deploy. | `exact-images.test.ts`, `rolled-back-images.test.ts`, `push-to-deploy.test.ts` "a roll back needs the commit alone …", `agent/internal/git/gone_test.go` |
| The vulnerability policy judges the images a deploy is about to start: after an edit, from a CI, built on the server, named by a command before the deploy, of a service behind a profile, and on a roll back; held up, no container was touched | `exact-images.test.ts` "the vulnerability policy judges what is about to run …", "a service behind a profile is scanned …" |
| An update check that could not be made is said, never "up to date"; each service waits from its own newer image; the last of several builds is deployed, once | `exact-images.test.ts`; `registry-and-names-unit.test.ts` "a token service that is busy or down …" |
| A pipeline's wait goes on while Vigil is out of reach for a moment; a promotion hands on the images the source still runs | `cicd.test.ts` "a wait goes on …" |
| CI/CD: the vigil/deploy GitHub Action reports a GitHub Deployment (in progress, then success or failure) linking the Vigil run and the app, with the job's own token | `cicd.test.ts` "the vigil/deploy Action: …" (against a stand-in GitHub API) |
| Vulnerability scanning of images (Trivy on the server, sandboxed: no socket, no network, its own copy of the database) | `fleet-engine.test.ts` "ScanImage runs Trivy …" |
| Scans that block updates: an auto update or a newer tag (or any deploy, when the policy says so) whose new image breaks the vulnerability policy is held up before anything moves (the old version keeps running, ImageUpdateBlocked opens), per-resource policies, an ignore list with expiry, fixable only, Deploy anyway once with Manage, ranked findings with KEV, CSV export | `packages/core/test/scan-gate.test.ts` (4 tests, a stand-in scanner image on the dind; no network), `packages/shared/test/scan-policy.test.ts` |
| Vigil's own secret manager: environments with their own data keys (envelope encryption), folders, versions with keyed digests, changes, snapshots and point-in-time restore; Use asked at save and at every run, of Core's own secrets too (`VIGIL_SECRET_<NAME>` as `base:/<NAME>`); one value read at a time, recorded; share links that show a value once, end with their maker's account, and number at most 200 unopened a person; `vigil secrets` | `github-app-rounds-share-links.test.ts` "deactivating someone takes back the share links they made" (a deactivated person's unopened link opens nothing, someone else's still does, the audit log counts them), "one person has at most 200 unopened share links at once" (the 201st is refused, one taken back makes room); `core-secrets-runner.test.ts` (Core's own secret refused at save, at run and in a command without Use, filled in with it); `secret-store.test.ts` (13: the schema from empty, the seal bound to its row, the pattern matcher, the order of resolution, folders, references and cycles, Use at run, vault and environment key rotation, crypto-shred, restore between versions, waiting changes, generators); `secrets-manager.test.ts` (14: lists that never carry a value, Reveal with the secrets password and its record, API keys and reveal paths, MCP, Use at save and run with a grant taken away in between, the change notice and its deploy against the dind, waiting changes, history, rotation, a share link under four requests at once, import and export, key rotation, and no value in any run, alert, list, log or database file); `secrets-cli.test.ts` (5: `set` from stdin only, `run` with values in the child's environment only and its output masked across chunks, the redactor, `export -o` at 0600, the secrets password); `secrets-key-reveal-refusal.test.ts` "a non-admin's key is told it reads only inside its reveal paths, never to enter a secrets password" (a key with no reveal paths and one asked outside them get their own refusal, from `RevealSecret` and from `CreateSecretShare` of a stored secret, with no secrets password set and with one; inside its paths a key with Manage access makes the link; `vigil secrets get` with such a key asks for no password; an admin's whole key is still asked to unlock) |
| Nothing an app's or a build's config names on a host (its folder, files, compose wrapper) is read, written or run unless its last saver holds Attach there; a caller's text stays one argument inside a quoted compose wrapper; on an app whose deploys wait, a saved change (files, env file, wrapper, hooks) is used by nothing but an approved deploy | `authorization-review-attacks.test.ts` (12, each a control that is refused and the way round it), `agent/internal/compose/compose_test.go` TestAWrappersQuotesNeverRunTheCallersText (single, double and no quotes) |
| Manage without Reveal reads no secret value: not set again as plain, moved, made plain, exported or named in a change | `authorization-review-attacks.test.ts` "Manage without Reveal reads no value …", "an export names no value its reader has no grant on" |
| A first password asks for a code or a key where the account has one; wrong tries are counted through the API too | `authorization-review-attacks.test.ts` "a password is set or guessed at by a session alone nowhere" |
| Reading a repository contacts no address its submodules name; a written Dockerfile follows no link | `one-off-and-browse-attacks.test.ts`, `agent/internal/build/write_test.go` |
| A blueprint that could not read every path, or found no file, deletes nothing and fails | `reliability-review.test.ts` "a blueprint whose path cannot be read, or holds nothing, …" |
| A blueprint with deletes on holds the delete of what a file it could not read may declare (its name in text with a YAML mistake; the file that declared it empty, a Git LFS pointer, not UTF-8, without its `kind`, under a name that is not read, behind a linked folder; a skipped secret value), names file and line, and applies everything else; other tools' files hold nothing up and are not opened for their names | `blueprint-files-safety.test.ts` "with deletes on, …" (4 tests), "files of other tools …"; `shared/test/sync-format.test.ts` "a file of a walked folder …" |
| What Commit writes reads back as Vigil holds it, or nothing is written; a document changed in the files or taken out of them and not applied is left alone and named, and so is what an unreadable file may declare; `deploy`, `after` and a `.json` file's format stay | `blueprint-files-safety.test.ts` "Commit …" (3 tests), "a path that declares nothing yet …"; `shared/test/sync-format.test.ts` "commit-back: …" |
| A cancelled run starts no further step; cancelling a workflow ends only the runs it started; an app is not deleted from under its deploy | `rpc-cancel.test.ts`; `reliability-review.test.ts` |
| A cancelled run ends every run it started, through another workflow, a call on several, a script or a blueprint, and changes nothing more; a workflow is never started again by what its own script did | `workflow-runs-end.test.ts`; `blueprint-applies.test.ts` "a cancelled apply changes nothing more" |
| A blueprint's plan and what it applies agree: roles alone, a channel for something made in the same apply, `********` in an endpoint, a swarm's servers, an app with no `source`, `resources`; an export holds names, never ids; Commit leaves what was pushed and not applied | `blueprint-applies.test.ts`; `sync-yaml.test.ts` "Commit leaves what a colleague pushed …" |
| Blueprint files are written and edited in time that grows with their length (20,000 lines, 3,000 documents), and a random edit always reads back as asked; a large diff is cut and says by how much | `shared/test/sync-format.test.ts`; `blueprint-applies.test.ts` "a diff is cut …" |
| An imported app runs with the environment it had: env files read by compose's rules, compared with `docker compose` itself; what cannot be told or held is named, not guessed | `shared/test/compose-env.test.ts`; `import-folders.test.ts` "an app deployed from an imported folder …"; `import-found-unit.test.ts` |
| A resolution follows its opening on each channel, a slow one and a Core that stopped in between included; every kind of channel takes a report far past its service's limits; an event is as loud as its level | `alert-channels.test.ts` |
| Checks of one name are refused, and both probed where they were saved before; a shorter interval counts at once | `checks-names-and-intervals.test.ts` |
| A Core upgrade that fails after Core was stopped (a full disk, a refused rename) starts the old Core again, with its database; containers a backup stopped are started again after the agent stops or is killed; a cancel ends what a command started | `agent/internal/upgrade/rollback_test.go`; `agent/cmd/vigil-agent/stop_test.go`, `agent/internal/volumes/stopped_test.go`; `agent/internal/proc/group_test.go` |
| A check still failing after a restart is not announced as recovered; a recovery in a maintenance window is sent after it; a window opens once on the days the clocks change | `reliability-review.test.ts`; `packages/shared/test/windows-dst-and-log-cut.test.ts` |
| What a stop of Core cuts off closes whole, alerts once, marks its commit failed and starts the workflows that react, one after another; queued work waits out a full disk, and Core starts on one; a script's file never outlives its Core; an EC2 build machine is terminated | `interrupted-runs.test.ts`; `run-log-store.test.ts`; `github-app-rounds-share-links.test.ts`; `build-machine-restart.test.ts` |
| A run that prints a lot sends each open browser about what it printed, once; a run's page shows it whole from its start, opened late and after the connection broke | `packages/web/test/run-events.test.ts`; `e2e/run-live.mjs --both` |
| A large database is backed up, and its old runs are deleted, while Core goes on answering | `large-store.test.ts` |
| One long text, from anyone, does not hold Core up for the others: every regular expression in Core and the shared code is timed on growing texts | `regex-time.test.ts` |
| Core outlives a full disk and holds the last 4 MB of a step's stream; a browser that does not keep up has its stream ended with the reason; a stream id used again ends the stream before it | `run-log-store.test.ts`; `reliability-review.test.ts`; `ws-stream-id-reuse.test.ts` |
| `vigil` refuses an option no command knows, and names the one that was meant; `vigil app logs -f` follows every replica and fails when its connection does | `packages/cli/test/options.test.ts`, `packages/core/test/cli-run-params.test.ts`; `packages/cli/test/app-logs-follow.test.ts` |
| New secret and Import ask before Escape drops what was typed or pasted; the two-step code submitted empty or short is said and never sent | `e2e/new-secret.mjs --both`; `e2e/two-step-empty.mjs --both` |
| A volume backup rule's schedule is checked when it is saved in Core's timezone (`VIGIL_TIMEZONE`), the zone it then runs in, never the host's | `volume-backup-zone.test.ts` "a backup rule's schedule is read in the timezone Core goes by, also when VIGIL_TIMEZONE is none" (a Core whose zone no schedule reads in refuses cron and English rules with that reason; with the host's zone the same rules were saved and would never have run) |
| What a volume backup took, a restore gives back: odd and very long names, links wherever they point (made last, so nothing is written through one), very many files; a hostile entry is left out by itself and named; the room is checked before anything is cleared; two backups at once are two backups | `agent/internal/tarx/tarx_test.go`, `packages/core/test/volume-safety.test.ts` (11) |
| Nothing runs on half a restored volume, and every backup made is listed: a restore that cleared its volume goes on when the connection is lost, Core restarts or it is cancelled; after a killed agent the app stays stopped with an alert until the next restore; a backup made while Core could not hear of it is listed, and one nobody knows the end of is removed | `packages/core/test/volume-cut-off.test.ts` (3; against the 1.1.4 agent all three fail), `agent/internal/volumes/halves_test.go` |
| What uses a volume stops for its backup and is as it was after, also when the agent is killed in between: containers (restarting and paused ones too) and swarm services; never Vigil's own container | `volume-safety.test.ts` "a container that starts again and again …", "a swarm service is scaled to 0 …"; `agent/internal/volumes/stopped_test.go`, `agent/internal/agent/actions_test.go` |
| Nothing one call prints or is sent ends the agent: a panic fails that call alone; a long line is sent whole, in order, its secrets hidden wherever it is cut | `agent/internal/rpc/panic_test.go`, `agent/internal/proc/proc_test.go`, `agent/internal/text/stream_test.go` |
| Log lines are exact however long, for a container (with a terminal or without), an app and a swarm service, read and followed; a command ends whatever it ends in; a registry password may hold any character; rotating a swarm config or secret never leaves a service with nothing to go back to | `packages/core/test/docker-exact.test.ts` (7), `agent/internal/dockerx/dockerx_test.go` |
| A partial secret save preserves completed writes and pending approvals. Both approval paths review the decision and affected keys before applying it. | `save-environments.test.ts`, `e2e/new-secret.mjs --both`, `e2e/security-approvals.mjs`, `e2e/security-secret-pages.mjs` |
| The Secrets place (Security › Secrets) and a secret's and an environment's pages: the matrix never carries a secret's value; the eye reads one value (RevealSecret, recorded) after the secrets password; who may not reveal gets no eye, who may not write no New secret or Change, and Core refuses them anyway; a waiting change is applied, a snapshot restored after its preview, a share link opens once | `e2e/security-secrets.mjs` checks the masked Base value after creation, Back to the same folder, column alignment while scrolling and live language changes. `e2e/security-secret-pages.mjs` covers the detail pages. `packages/core/test/secrets-ui-api.test.ts` (4: what each person may do per environment, a protected one never reached by `*`; a secret's runs by its key as a whole word, none for a member) |
| Leak scanning: a credential written out in an app's compose text or environment is said on save, masked (the line, at most four characters and the length), never refused; "Make it a secret" seals it and writes `${{ secrets.NAME }}` in its place (admins; hidden from and refused to everyone else); a deploy from git scans the clone with the agent's pinned scanner in a sandbox and raises SecretInRepository; a finding's value reaches no run, alert, API answer or log line | `packages/shared/test/leaks.test.ts` (each of the 44 rules, true and false positives; entropy on and off; references never flagged); `packages/core/test/leaks.test.ts` (8 tests, a stand-in scanner that quotes the secret it found; the runs and alerts tables read from the database file); `agent/internal/scan/scan_test.go` TestSecretReport (the scanner's report as findings); `e2e/leaks-check.mjs` |
| Activity search combines text and other filters before pagination, including operations translated by the web app and rows with equal timestamps. | `activity-history.test.ts` |
| Creating a rollback workflow shows the saved trigger and scope. App creation separates the initial deploy from later pushes. Build tags agree with Core. | `e2e/creation-previews.mjs` compares saved records, signed deliveries to a local test integration and `GetBuildImages`. |
| Effective protection stays visible when the queue empties. Failed reads report missing or stale data and recover. Dashboard links preserve scope. The alert period is independent of paging. | `e2e/operational-status.mjs`, `alert-history.test.ts` |
| Connected, missing and silent servers have distinct states. An interrupted log source can reconnect without restarting the others or replaying retained lines. | `e2e/operational-coverage.mjs` controls socket frames in both browsers and checks a Core without a local agent. |
| Grant scope and administrator changes are reviewable. The command bar respects access and shows what Enter does. Account recovery is available before login. | `e2e/access-decisions.mjs` |
| First deployment and server setup account for connectivity, grants, existing names and deployment history. | `e2e/onboarding.mjs` covers the mobile diagnosis, offline drafts, a recovered host and the first deploy. |
| A Docker events view, a tab of Activity | `fleet.test.ts` "ListDockerEvents …" |
| A port map and network topology per server | `fleet.test.ts` "ListPorts …", "ListNetworkTopology …" |
| Diagnostics: each server's connection and engine | `fleet-engine.test.ts` "diagnostics: …" |
| Podman as well as Docker | run on Podman 4.9.3: `e2e/image-check.mjs` 7/7, `e2e/podman-check.mjs` 12/12 |
| Directory sign-in (LDAP / Active Directory) with group mapping | `ldap.test.ts`; `e2e/ldap-shots.mjs` |
| Roles (named permission bundles) | `identity.test.ts` "permissions: …" |
| Variables scoped to a server or swarm | `core-platform.test.ts` "a server's own value is preferred …" |
| Auto-update with a delay, and checks driven by Docker's events | `follow-tags.test.ts` "follow_tags on an image app: auto update waits out the delay …"; `fleet-engine.test.ts` "an image pulled on a server flags the apps that run it at once, without waiting for the poll" |
| Auto-update only during an app's update windows: outside them a newer image is found, shown and alerted on, and waits for the next window | `follow-tags.test.ts` "an auto update held to its windows …" (a fake registry on this host); `shared.test.ts` "an app's update windows …" |
| App templates (8 built in, and any app can be one) | offered in the Deploy an app wizard (no test of its own) |
| Branding: the title and the logo | `core-platform.test.ts` "the title and logo …" |
| An image builds page and a registries page | `deploy.test.ts` "a build with two image registries …" |
| A build runs where its Runs on says: a server (Attach on it, asked of whoever saved the build), a build machine of Settings › Build machines (an agent dialled with Core's key, pinned at first contact; or an AWS instance per build, terminated after it, also when cancelled), or Core's own host for an admin's build only; one agent is one server or one machine | `deploy.test.ts` "an agent build machine is dialled with Core's key …", "an aws build machine launches an instance …" (fake EC2); `security.test.ts` "a build that names no Runs on …" |
| Build machines are an admin's: only admins add, change, try or remove one (a non-admin sees a machine's name and kind, never where it points); a machine accepts only builds an admin set up unless it says `any_build`, asked at save and again when the build runs; one builds run on is not removed | `security.test.ts` "only admins make, change or remove build machines …"; `refusals-in-words.test.ts` "a server or a build machine still used is not deleted …" |
| One call per verb: RunBuild, like DeployApp, takes one target or several (`builds`, or a name `pattern`; a run each under one), and a limited key is checked against every one it picks; DeleteAllTerminals one server, several or all | `deploy.test.ts` "switching a git build to another branch …, and RunBuild takes several"; `key-reach.test.ts`; `fleet.test.ts` "DeleteAllTerminals with no server …" |
| Alert endpoints: Slack, Discord, ntfy, Pushover, Telegram, Gotify, Microsoft Teams, Email (SMTP), Matrix and custom webhooks | `watch.test.ts` "every endpoint type delivers a test alert in its own shape" |
| The app creation forms protect drafts when switching, reject invalid environment rows and show which values will become managed secrets. A retry reuses references from earlier successful writes. | `environment-plan.test.ts`, `e2e/app-creation.mjs --both`, `e2e/flows-apps.mjs` |
| Deploy an app from GitHub in a wizard: browse repos, branches and compose files, preview the services, edit the env | manual (checked in the browser by hand) |
| Core manages its own host through an embedded agent, with no extra container | `e2e/image-check.mjs`; every Core test |
| Webhook signatures from GitHub, GitLab, Gitea, Forgejo and Bitbucket | `watch.test.ts` "webhooks: a signed push deploys if changed …" |
| Deploy on a push with no way in (Check for new commits): the repository is asked on a schedule, by git on the app's server or through the GitHub App's API, and a new commit, tag or release runs exactly what a push would; nothing new runs nothing and writes nothing to Activity; a push a webhook delivered first runs once, and one refused on either path still runs on the other once it may; what the GitHub App reads is read for one resource at a time: a resource someone who is not an admin saved last is never handed what the app read for another, and does not stop the app's checking of the others | `commit-poll.test.ts` (7: a git host on loopback, a fake GitHub; no network); `github-app-rounds-share-links.test.ts` "a repository the GitHub App read for an admin’s app is not handed to someone else’s in the same round", "someone else’s app, checked first in a round, does not stop the GitHub App’s own checking"; `read-audits-and-limits.test.ts` (a webhook's refused push found by a check, a check's refused push delivered by webhook, a refused tag); `agent/internal/git/git_test.go` TestParseLsRemote |
| A GitHub App: made in one click (or entered by hand, Enterprise Server too), installed on accounts, its repositories in the wizard at once, one webhook for all of them (its pushes and releases run through the same triggers as every webhook), commit statuses | `github-app.test.ts` (16 tests, against a fake GitHub with smart-HTTP git); `e2e/settings-github.mjs` |
| Sandboxes: microsandbox microVMs from any OCI image, made, run, followed and opened in a shell from Vigil, on Linux with KVM or a Mac with Apple Silicon | `agent/internal/msb/msb_test.go`, `core/test/sandboxes.test.ts` (8) against a stand-in msb; for real on msb 0.7.11: `e2e/sandbox-check.mjs` 27/27 |
| The sidebar shows Sandboxes, Swarms and Approvals on the first draw. Late replies and changes in counts leave links in place. Settings opens with its own menu and every server has a Sandboxes tab. | `e2e/release-check.mjs` in Chromium and WebKit, including delayed reads, a delayed Settings import, a long Core title, the mobile drawer and the deploy shortcut for members with and without Attach |
| An agent without Docker (`VIGIL_DOCKER=off`), for a host that should only run sandboxes: it never touches Docker, its server is Ok with empty Docker lists, Docker work and apps on it are refused with a coded reason | `agent/internal/agent/agent_test.go` (a listener on DOCKER_HOST and a `docker` first on PATH are never touched); `core/test/docker-off.test.ts` (5) |
| The agent on a Mac kept current (`scripts/mac-agent.mjs`): installed as a launchd agent, an update built beside the running copy and started once on a spare port before it is swapped in, the old copy back when the restarted agent does not answer, an hourly update when the ref moved; on its own only forward on the main line | `supply-chain.test.ts` (the rule, on a scratch repository: a tag on an unmerged branch, an older commit, a rewritten history); the rest by hand, in a second install (`VIGIL_MAC_AGENT_DIR`, `VIGIL_MAC_AGENT_LABEL`, another port) from a scratch clone: install, an update with nothing new ("Up to date"), a commit that cannot start (refused, the running agent untouched), a commit that stops on its own port (swapped, no answer, the old copy back and answering), the hourly job after the branch moved, uninstall. No automated test: it drives launchd |
| One engine for every app: compose (or `docker stack deploy` on a swarm), whether the compose is written in Vigil, on the host, in git, or written by Vigil from one image or one of your builds; a lone container adopted as an app keeps running until its first deploy, which recreates it under compose and puts it back as it was when that deploy fails | `image-apps.test.ts` (12: the compose Vigil writes, lifecycle and rollback, Edit as compose, a secret, several apps in one call, the image param, a swarm, adopting a container and a failed adoption, a build app redeployed by its build, memory and CPU limits and a healthcheck written and seen on the container); `fleet-engine.test.ts` "compose projects: … adopted as a files-on-host app" |
| A swarm app with several services deploys with the default settings when one of them changes or is added | `swarm-partial-change.test.ts` |
| A command run in a container ends whatever its length; a build started the moment a cancelled one ended finds its Dockerfile | `long-commands-and-rebuilds.test.ts` |
| A deploy of some of an app's services, or an auto update of one, does not hide that the others run an earlier secret, environment, compose text or commit: the mark and its alert stay, and Deploy if changed brings them | `partial-deploys.test.ts` |
| Files on the host are never written: a roll back, by itself or by hand, runs the earlier release from copies beside them | `host-folder-files.test.ts` |
| Deleting an app takes its own containers and folder, also after a rename, also where it ran before it was moved, and also when its compose file no longer reads; never another app's | `app-folders.test.ts`, `app-moves.test.ts` |
| An app moved to another server or swarm says where its old copy still runs, in the run that deploys it and on its page, until someone who may takes it down there; nothing on the new server is taken for the app's before it deploys there | `app-moves.test.ts`; `e2e/app-moved.mjs` (the card, in both languages) |
| A deploy counts once what it started is up (Verify), and rolls back to the last good release when it is not, only to files or an image whose author may still deploy them | `safety-deploy.test.ts` "a service in a restart loop fails Verify, and with rollback on the previous release runs again"; `image-apps.test.ts` "an adopted container comes back as it was when its first deploy fails"; `webhooks-and-git-attacks.test.ts` |
| A failed deploy opens an alert (AppDeployFailed) until the next good one | `safety-deploy.test.ts` "a failing webhook deploy reaches a Custom alerter, the next good deploy resolves it, alerts_on=false stays quiet" |
| When to deploy: pushes to branches, tags matching a pattern, releases, or only by hand; a tag deploys exactly its commit | `safety-triggers.test.ts` "pushes to main deploy, other branches do not; a tag deploys exactly its commit …"; "GitLab, Gitea, Forgejo and Bitbucket tags and releases go through the same triggers"; `github-app.test.ts` "the app’s tag pushes and releases go through triggerFor …" |
| Each webhook delivery is taken once (each signed body per resource for 30 days, whatever its id or path), and a push over a day old is refused; the Custom channel's requests are signed and retried | `safety-triggers.test.ts` "each delivery is taken once …"; "the Custom alerter's requests are signed, and a 503 is retried"; `webhooks-and-git-attacks.test.ts` |
| Uptime checks (HTTP and TCP) and certificate ends, probed from the target's own server, only while the target's last saver holds Attach there, with no secret in their address, at most 20 a target | `safety-checks.test.ts` (4 tests); `checks-and-sandboxes-attacks.test.ts` |
| AI clients drive Vigil through MCP (Claude Code, Claude Desktop, any MCP client): 28 tools, resources and prompts at `/mcp` and `vigil mcp`, as the API key's user with every permission check, never a secret as typed, stops and removals confirmed, every change recorded as coming through MCP; a person's many keys close only their own sessions (20 a key, 40 a person, 500 in all) | `core/test/mcp.test.ts` (12) with the MCP SDK's own client; `core/test/mcp-sessions.test.ts` (3); a real MCP client session listing apps, deploying one and reading its logs (manual) |
| On phones, resource lists retain sorting and selection, secret values remain masked until revealed and dashboard labels wrap. A slow page cannot replace a later selection. | `e2e/release-check.mjs` in Chromium and WebKit, including the on-demand YAML editor and navigation history |
| Vigil installs as an app (a manifest, icons, a service worker that keeps the app shell per build and never answers the API), opens offline to "Core can't be reached", and offers a new build with a Reload snackbar | `e2e/pwa-check.mjs` 44/44 in Chromium, against a Core serving a copy of the build it changes in place |
| Browser notifications: a Browser notification channel sends Web Push, encrypted per RFC 8291 and signed with VAPID on node:crypto, to the browsers people turn it on in; pressing one opens the alert's page | `browser-push.test.ts` (6): RFC 8291's own test vector, and a local push service stand-in that checks the VAPID JWT and decrypts each message as the browser would; `e2e/pwa-check.mjs` 5 (a push shows its notification); never a real push service |
| An API key can do less than its person: View only, View and operate or Manage, on all resources or only chosen ones and tags; below Manage it changes nothing, calls nothing that is an admin's, never sees a secret and never opens a shell (Terminal, Attach, a command of its own); a limited key runs no blueprint or workflow with a script, and a workflow or batch run only when all it would touch is inside it (refused before anything starts); a key on chosen resources makes no keys, and what it saves runs later as that key; an AI client's key is View and operate unless the person chooses; each change names its key | `core/test/scoped-keys.test.ts` (12), MCP calls included; `core/test/scoped-keys-attacks.test.ts` (6); `core/test/key-reach.test.ts` (3); `core/test/limited-keys-backups-browsers.test.ts` (4: a limited key lists, restores and downloads nothing of a volume backup, never touches the backup key and takes over no one's browser; a Manage key on all resources does what its admin does); `e2e/dashboard-account.mjs` |
| One security policy decides who must use two-step sign-in, what a password must be, when an account waits, how long sessions and API keys last and where admin calls and keys may come from; it applies at once, also to open sessions, and a save that shuts its author out is refused | `policy-unit.test.ts` (23) in this process; `policy-api.test.ts` (13) against a running Core: the enrol-only session at every door (API, socket, terminal, downloads, API keys), per-group enforcement, lockout across a restart and from one address while another still signs in, admin networks through a trusted proxy and with a spoofed header, key lifetime, the self-lockout guard |
| Passwords are hashed and checked off Core's one thread (Node's thread pool, the same scrypt parameters and stored form), two at a time with at most 64 waiting, so sign-ins hold up nobody else's request; a stored hash verifies unchanged; tries sent together are still held to the policy's count | `password-hashing.test.ts` (3): a hash made by a synchronous scrypt verifies and a new one is what a synchronous check accepts; eight checks at once leave the thread free and run two at a time, and the 67th of a flood is refused with `503`; a running Core answers `GetVersion` while twelve sign-ins are checked, and of twenty tries sent at once five are counted and fifteen wait, the right password among them |
| An account with no password and no code changes how it signs in only in the ten minutes after a sign-in: a passkey, an authenticator, a first password, a provider linked or unlinked are refused to an older session with "Sign in again first", on the routes and through the API; the time is the session's own row, so a restart changes nothing; an API key, a cookie beside a key and someone else's session are no proof; the session that carries on after a change is as old as the sign-in was | `fresh-sign-in.test.ts` (4) against a running Core and the stand-in provider, the session's row moved back in the database as time would: nine minutes on a passkey is added and the new session is made now but signed in nine minutes ago; past ten, six ways in answer `403` `err.authExtra.signInAgainFirst` and the refused first password is in the audit log as denied; after a restart the old session is still too old and a fresh one still fresh |
| Restoring Core's database is proven by its admin as they ask for it: the password or a code with the call, checked before anything is staged (an account with neither: a sign-in of the last ten minutes); nothing else can start one, not a workflow step, a schedule, a webhook or an AI client; the restore is on record in the restored database with who staged it and when the backup was made, and a Critical alert goes to every notification channel | `restore-proof.test.ts` against a Core restarted on its data folder: no proof and a wrong one answer `403`, stage nothing, start no run and are `backup.restore_staged` `denied` in the audit log; a workflow's step and `vigil_execute` over MCP (with the admin's whole key and the person's yes) are refused; the admin's key with the password stages it, and the password is in neither the run nor the note beside the staged database; after the restart `audit.chain.restored` names the admin, the file and `backup_made_at`, one Critical `CoreDatabaseRestored` alert is on record and a channel that filters for another type was told; a second start says nothing again |
| A share link made from a saved secret ends with the value it was made from: when that secret's value in that environment changes, is rolled back or removed, or the environment is deleted, every unopened link made from it is emptied in the same transaction, its page says it was taken back, its maker's list says why and the audit log has an event; another secret's link, the same name in another environment and a typed value's link stay | `github-app-rounds-share-links.test.ts` against a running Core: two links from one value answer `410` `taken_back` after a rotation and their ciphertext is gone from the database; the list says `secret_changed`; one `secret.changed` event names the secret, two links and the reason, with no value; a rollback, a deletion of the secret and of an environment each end a link with its own reason (a link that asks for a sign-in asks for it before it says anything); a row with no secret id still opens after its secret changed |
| The share link's page keeps a key in the link's fragment and nowhere else, asks Core for nothing until the button is pressed and then exactly once, loads nothing from another host, draws a value as text, is neither stored nor indexed nor framed, and runs under a policy tighter than the app's (no inline script; no inline style but Etro's one icon sheet, by its hash); an installed app's service worker neither answers it nor keeps anything of it; it is made of its own modules and Etro's, and its whole download stays under its own budget | `own-pages.test.ts` in Core (6): the document's headers and policy for every `Accept`, only real SHA-256 hashes taken from the document, no `304`, the app's own policy untouched, the files by name with `no-cache` and the build's compressed copies, no way out of the folder, and `503` with nothing spent where the web app is not built; the GitHub App hand-over as the built document with the form's address and the manifest written in and escaped, under a policy with no inline script or style whose form may go to GitHub alone. `packages/web/test/own-pages.test.ts` (4): the link read only when whole, one JSON request with nothing of the key in it, every answer's outcome and whether it spends the link, and the page's modules (no storage write, no console, no markup, one `fetch`, one `replaceState`). `e2e/secret-share-check.mjs --both`: in Chromium and WebKit, against a Core of its own, every key watched for in every request, console line, storage, history state and title; no request to another host; no view before the button and one on it; markup in a value stays text; Copy, Clear value and leaving the page; a used, revoked, taken-back, sign-in-only, unanswered and rate-limited link; no policy violation; the page past an installed app's service worker with nothing kept. `scripts/bundle-budget.mjs`: the share page's document, scripts and sheet within 146 KiB brotli (the hand-over's within 131), naming nothing of the app's. `e2e/hand-over-shots.mjs`: the hand-over posts once, to the address Core named, the manifest Core made, with GitHub's side stopped in the browser |
| The Content-Security-Policy of every page allows calls and sockets to Core's own origin only (`connect-src 'self'`) and images from Core, data:, blob: and the hosts Core names (an https `VIGIL_LOGO_URL`'s, GitHub's avatar hosts for installed accounts): no whole scheme anywhere; the live socket and a terminal still connect under it | `csp.test.ts` (2): the exact header on the app, an API refusal, the sign-in facts, a share link's one view and `/health`, with a logo's host named and no `ws:`, `wss:` or bare `https:` in any directive; an address that tries to carry a directive names nothing; a GitHub avatar host is named once the module says so. `e2e/csp-sockets.mjs`: in Chromium and WebKit, over http and behind a TLS proxy of its own, the page opens its socket to its own origin with frames both ways, a terminal on a server prints what was typed, and the console holds no error |
| A security key (a hardware key, FIDO2 or U2F) is added as a second step with nothing stored on it, recorded with what its authenticator said, and never signs in alone; a touch of one of the account's own passkeys or security keys is a proof wherever Vigil asks one, for its own challenge, once; the security policy says what counts as two-step for the people it names (any second step, a passkey or security key, a key bound to one device), and the enrol-only session, API keys, the users list and the preview follow one rule | `security-keys.test.ts` (5) against a running Core with software authenticators: the options asked of the browser for each kind, the kind and binding kept and listed, the second step by a touch, a passwordless sign-in with a security key refused (`err.authExtra.aSecurityKeyIsASecondStep`), the audit events' `kind`, an admin's reset; a proof by touch accepted once and refused when replayed, made for another purpose or by another account's key, eight wrong touches make the account wait, a restore proven by a touch; five people (an app, a synced passkey, a security key, a passkey from before bindings were kept, nothing) under each of the three choices: who is sent to the enrol screen, whose API key is refused, what the users list and the preview say. `fresh-sign-in.test.ts`: a provider-only account with an old session links a provider by a touch. `e2e/security-keys.mjs`: the same in a browser with Chromium's virtual authenticator, a U2F key added as a security key and used as the second step and as a proof, a CTAP2 key added as a passkey and used to sign in alone |
| Whether an account has two-step sign-in is one answer wherever it is said: Your account's card and header, the users list, a user's page, who-am-I and the API fields say what the sign-in itself asks for, so a passkey or a security key with no authenticator app reads as on, with what the policy asks of the person and what is missing | `two-step-status.test.ts` (2): the rule for eight kinds of account (nothing, an app, a passkey, a security key, an app and a key, an app and a passkey, all three, a passkey from before kinds were kept) under each choice of what counts, named by the policy or not; against a running Core with software authenticators, six accounts with the policy off and then naming them with each choice: what a password sign-in asks for equals `two_step.asks` in `ListUsers`, `GetUser` and `/auth/me`, `two_factor`, `two_step_ok` and `two_step_due` are parts of it, and the handover refuses an admin whose second step does not count. `packages/web/test/two-step-words.test.ts` (3): the card's and the list's words for all seven combinations and each choice, in English and German. `e2e/security-keys.mjs` in Chromium: the card with a security key alone, the users list and a user's page under a policy |
| Someone locked out of their second step has a way back that only the host's owner can take: `reset-two-step <username>` on Core's host removes the account's authenticator app, passkeys, security keys and recovery codes, ends its sessions and is in Activity and the audit log as done on the host; it has no network path and prints no secret | `reset-two-step.test.ts` (7) against a running Core with software authenticators: an account with an app, a passkey, two security keys, ten recovery codes, an API key and a second step made to wait by wrong codes is reset (the row in the database file, the ended session, the working key, the password alone signing in at once, the run's words, the audit event's actor, target, reason and count, no secret in the output or either record); under a policy that asks for a key with no grace, the next sign-in is the enrol-only session and a new key opens Vigil; an account whose passkey was its only way in is told to get a password; a missing name, a service user, unknown options, a folder with no database and a closed folder are refused and change nothing; no API call or OpenAPI entry of that name; the same through `vigil`; with Core stopped, then Core started on the result (the password signs in, the records are there, the audit chain verifies) |
| What counts as two-step is held at sign-in by the rule that decides enrolment: someone the policy names who has a credential that meets its choice signs in only with such a credential or a recovery code; a code from an authenticator app is refused, and with a key bound to one device a synced passkey is refused as a second step and as a sign-in on its own; someone with no such credential yet signs in as before and is sent to set one up; the sign-in is offered only the ways that will be taken; the preview says how many will need their key | `security-keys.test.ts` "what counts is held at sign-in …" against a running Core: under each choice, what the first step says may be offered (`totp`, `passkey`, `recovery_code`); a right code refused with `403` `err.authExtra.policyAsksForYourKey` and the same sign-in finished with the key; a recovery code accepted once and a wrong one counted; the audit events (`denied` with the policy's choice, the recovery code as the second step); a person with an app only and one with a synced passkey only signing in as before and landing on the enrol-only session; only the credential that counts offered, the synced one refused at the second step and alone; an admin's reset; `PreviewSecurityPolicy`'s `key_at_sign_in` and `code_refused` for each choice. `e2e/security-keys.mjs`: the sign-in page for someone with an app and a key under each choice |
| A page does not cut a text off without an ellipsis or a way to read it whole, and a table with columns off-screen says so | `node e2e/route-clip.mjs`: the finder against 16 planted cases (a cell cut at its card's edge, an ellipsis asked of a flex box, an ellipsis cut off by the card around it, a title, a line clamp, text hidden for a screen reader, a folded `<details>`, a table that scrolls sideways with and without its cue, a log's long line). `e2e/route-sweep.mjs` runs it on every route and tab in both themes (173 views; English and German at 1440 and 390). `e2e/watch.mjs activity`: Docker events with an over-long event at 390, 1440 and 2560 in both languages. `e2e/security-secrets.mjs`: the matrix with nine columns at 1440 and at 390 |
| Leaving ends access at once: deactivating an account closes its sockets, refuses its sessions and API keys and ends its reveal grants in one step, and bringing it back brings no key back; an invitation makes one account once; what runs as someone is handed on before they are deleted | `policy-api.test.ts` "deactivation ends everything at once…", "an invitation is the way in…", "an account that holds things…"; `policy-unit.test.ts` "invitations…", "holdings…" |
| A protected app does nothing without a second person: a deploy, a rollback, a one-off run, a destroy, a delete and (where covered) a config change, a rename and a written file each make a request and answer 202; whoever asked never decides it, through a second session, their own API key, a service user they made, a workflow they started or a webhook of an app they saved last; a service user, an API key below Manage or beyond its reach, and MCP decide nothing | `approvals.test.ts` "a deploy of a protected app starts no run …", "with two approvals needed …", "a service user decides nothing …", "an API key below Manage approves nothing …", "destroy and config changes wait …", "MCP asks and reads, it never decides …" |
| What runs is what was approved: a request is bound to the call's params and a keyed digest of the config; a config changed since closes it as stale; an approved request is carried out once, as whoever asked, and never as an account or key that is gone; a request expires | `approvals.test.ts` "a config changed after the request …", "an approval racing a config save …", "a request made with an API key runs as that key …", "a request nobody decided expires …", "a deactivated requester's requests are withdrawn …" |
| Core dials an agent only where it may fetch from: a server's or a build machine's address that is link-local, a cloud metadata address or name, unspecified or multicast is sent nothing, and the server says why; a private or loopback address is dialled as before, at the address that was checked | `blueprint-usernames-and-dials.test.ts` "Core dials a server only at an address it may fetch from…" (a listener on this machine counts what arrives: nothing for a refused address across several tries, the upgrade request for a loopback one) |
| Diagnostics asks a git host or a registry only where Core may fetch from: a link-local or cloud metadata address is sent nothing and the check says why; a host on a private or loopback address is asked as before, at the address that was checked | `read-audits-and-limits.test.ts` (every probe pointed at 169.254.169.254 is refused by the guard; a listener on loopback gets the HEAD); `fleet-engine.test.ts` "diagnostics: …" |
| A blueprint's groups and roles go to the people its files meant: a username the files name that no account has (its person left, or is yet to come) cannot be taken by renaming, signing up or a first sign-in through a provider; only an admin gives it to an account | `blueprint-usernames-and-dials.test.ts` "a username a blueprint gives a group or a role to is not free for the taking…" (a running Core: the rename and the sign-up refused, the next apply adds nobody, an admin's account gets the group, a name no file holds is free again) |
| Nothing unattended passes a protected app: a workflow, a call for several apps, a CI webhook and a blueprint make a request; nothing is queued to run by itself; there is no exemption | `approvals.test.ts` "a CI webhook cannot skip …", "a workflow, a call for several apps and a blueprint do not carry a deploy or a change past its approval" |
| A protected secret environment's change waits for someone else and is applied with the digest it was approved on; a request, its list and the audit log never carry a value, and a config preview never the app's webhook secret | `approvals.test.ts` "a protected secret change waits for someone else …", "a config changed after the request …"; `secrets-manager.test.ts` "a protected environment through the API …" |
| A request's notification is for its approvers and carries nothing secret: an `ApprovalRequested` alert reaches the channels whose filters want it (held by a maintenance window), is listed, counted, pushed to a browser and sent over the live socket only to whoever may decide the request now (never whoever asked), closes with the request, and holds no value, secret name, config or comment | `approval-notify.test.ts` "a request tells its approvers …", "a channel's type filter and maintenance window …", "a protected secret change's alert …" |
| A CI job's identity cannot be forged, replayed or stretched: a token for another audience or issuer, expired, not yet valid, unsigned, signed HS256 with the issuer's public key or by another key, used twice, of a pull request, of a fork, of a repository made again under the old name or moved to another owner is refused; a renamed repository keeps its rule (ids, not names); the issuer's keys are never read through a redirect or past their size | `ci-trust.test.ts` "a token for another audience …", "alg none, HS256 …", "a repository renamed keeps its rule …", "a pull request's token …", "the issuer's keys …", "the guarded read …", "a job's token is exchanged once …" |
| A CI credential is its rule's grant for 15 minutes and nothing else: no app outside the rule, no call but a CI job's, no secret, no socket, no cookie, nothing after its time or after its rule changed; a grant to the CI user widens nothing | `ci-trust.test.ts` "a credential reaches its rule's apps …", "a credential ends with its rule …", "a credential is nobody once its time is over …" |
| A value a CI job hands a deploy is readable by Core alone and is never written down: sealed to Core's key, bound to its run and this Vigil, taken by name; it reaches the container and is in no run, Activity, audit event, database file or log | `ci-trust.test.ts` "values are sealed to Core's key …", "a sealed value reaches the container …", "values a rule keeps …" |
| CI does not skip a protected app: a deploy with a CI credential makes a request whoever made the rule cannot approve, a GitHub Environment's gate changes nothing, and the CLI and the Action show no token anywhere | `ci-trust.test.ts` "a protected app is not skipped …", "an approved request is carried out after the credential's time …"; `ci-cli.test.ts` "a protected app from CI …", "vigil app deploy --oidc …", "the deploy Action with auth: oidc …" |
| No read tells a limited key, or a person with no grant, of a secret, a server's own value or an app outside its reach, and a Manage key for chosen resources changes no secret; the calls are taken from the registry, so a new one is asked too | `secret-access-rules.test.ts` "no read names a hidden secret …", "no write of a secret goes through …", "a server's own value is nobody's …" |
| A value sent as a secret is never kept as typed: a name that was plain becomes a secret in the same change, with every earlier version, and nothing of it is left in the database's files | `secret-access-rules.test.ts` "a value sent as a secret is sealed …"; `secrets-cli.test.ts` "set and import make a secret of a name that was plain …" |
| What an approval request keeps is sealed, and a change's goes when it is decided; a request whose asker is gone is refused by the decision itself; the only group that approves is not deleted; a renamed group keeps its two-step requirement | `approval-upkeep.test.ts` |
| A secret sync asks GitHub for nothing until it exists, sends values only sealed to the repository's key with a token for that repository and that one permission, sees drift without ever reading a value back, and removes only what it pushed | `secret-sync.test.ts` "with no sync, nothing asks GitHub for more …", "Apply seals each value …", "drift: …", "prune removes only what Vigil pushed …", "a repository's environment …" |
| A push of a secret sync is asked for as an export (Reveal on each value and an unlocked session), goes only to the repository the sync was saved for (by its id), and pushes the plan its person was shown or nothing | `ci-trust-and-secret-syncs.test.ts` "a push is an export …", "Apply pushes what was looked at …", "a sync pushes to the repository it was made for …" |
| A CI trust rule with no events takes no job on proposed code (reviews, a merge queue, a pull or merge request's ref); it stands only while its last saver is an admin; what its job asks to keep is never approved by its makers; one issuer address is one CI system; a locked address still signs a real job in; the CLI sends no job token over plain http; a run's values are its target's alone | `ci-trust-and-secret-syncs.test.ts` (its six CI trust tests); shared `ci-trust-events.test.ts`; `ci-run-values.test.ts` |
| Nobody weakens a protection alone: removing an app's policy, fewer approvals, less covered, other approvers, unprotecting or deleting a protected secret environment each wait for someone else under the policy in force (two steps wait twice; whoever manages environments is no exception); break-glass passes and is audited with what was weakened; tightening is immediate | `protection-weakening.test.ts` (its first five tests: four ways to weaken, and tightening as the control) |
| CI trust has no audience shared between installs, one request for one CI run, protected refs for GitLab rules, and an end to keys it cannot read again (24 hours) | `protection-weakening.test.ts` "a Core that was never told its public URL has no audience …", "a CI job that asks again finds the request that waits …", "a GitLab rule takes only protected branches and tags unless it says otherwise …", "an issuer's signing keys that cannot be read again are believed for 24 hours after they were last read …" |
| Break-glass is loud and bounded: admins only, signed in, never without a reason, proven as it is started with everything the account has (the password and a second step together where it has both, a code or a touch of the admin's own key; never a recovery code; the key where the policy asks for it; a recent sign-in for an account with neither), at most 60 minutes, their own direct actions only; a Critical alert to every notification channel whatever it filters; every action in the audit log with the window's id; it ends at its time, with the admin role or the account; auditors read it | `approvals.test.ts` "break-glass: admins only, with a reason, proven again …", "break-glass asks for the second factor too …", "break-glass ends at its time …"; `security-keys.test.ts` "break-glass asks for everything the account has …"; `fresh-sign-in.test.ts` "break-glass and handing the super admin role on ask an account with no password for what it has …" |
| Roles are live: a change to a role, a binding or a group's members changes what people may do at their next call | `policy-unit.test.ts` "live roles…", "capabilities…"; `policy-api.test.ts` "a role's change applies at once over the API…" |
| An identity provider provisions and deprovisions accounts by SCIM 2.0 (users only): deprovisioning ends sessions and keys at once and deletes nothing, cannot remove the super admin or the last admin or undo an admin's deactivation, and its token is good for nothing else | `scim.test.ts` (9) with Okta- and Entra-shaped requests (`scim-fixtures.ts`); `policy-sso.test.ts` (2) |
| The audit log verifies whatever is in a name: a cut never leaves half a character, and an event 1.1.3 stored with one is told from a changed event by its hash; a sink that is off or gone leaves no alert; syslog counts only what the receiver took | `audit.test.ts` "a name cut through an emoji …"; `people-and-secrets-upkeep.test.ts` "a sink turned off or removed …"; `audit-sinks.test.ts` "syslog: a receiver that wants a client certificate …" |
| A deleted account leaves nothing waiting (requests, share links, invitations); a two-step requirement gives everyone its full time from when it reaches them, and never turns into nobody because a group was deleted; a policy changed from the shell holds in a running Core | `people-and-secrets-upkeep.test.ts`; `policy-unit.test.ts` "required two-step: who joins …", "… an install from 1.1.3 …", "a policy that names a deleted group …", "the shell clears the admin networks …" |
| A directory account stays signed in whatever its Vigil name or the filter's; a refused SCIM change changes nothing | `people-and-secrets-upkeep.test.ts` "a directory account whose Vigil name …", "SCIM: …"; `ldap-unit.test.ts` |
| A secret made again under a deleted name inherits no schedule; a deleted environment leaves the rotations that named it; an import keeps values as written and names the lines it cannot read | `people-and-secrets-upkeep.test.ts` |
| A limited key changes what runs only where it reaches (a key on one app may change its links and alerts, not its compose or settings; refused naming the key and the server); a person's save takes a key-saved app back; a deploy held up by a key names the key, never its person; a shell refusal starts no run and is an MCP error; MCP lists only the tools a key can use and names a limited key in `as`; secret variables' names hidden from View only and resource-limited keys; one-off service runs cancel with their container; the LDAP bind password can be removed; the release channel's failure is coded | `core/test/limited-key-saves.test.ts`, `core/test/mcp.test.ts` (the limited key test), `core/test/service-run-cancel.test.ts`, `core/test/ldap-bind-password-remove.test.ts`, `core/test/release-channel-private.test.ts`, `core/test/alert-language.test.ts` (a scheduled run's type in German), `shared/test/upgrade.test.ts` (channelErrorCode), `web/test/type-groups.test.ts`, `web/test/i18n-check.test.ts` (the widened stray check); `e2e/servers.mjs` (the save bar), `e2e/i18n-leaks.mjs` (0 on 96 pages and tabs) |
| Agents and Core upgrade from the app: the release channel's newest versions, the image's cosign signature checked before the pull, a helper container that swaps the container and rolls back when the new one does not connect (an agent, with the same key) or answer its health check (Core, with its database put back) | `upgrades.test.ts` (12), `upgrade-core.test.ts` (5) and `upgrades-unit.test.ts` (3) in the dind with stand-in images in the local release registry; `shared/test/upgrade.test.ts`, `agent/internal/upgrade/upgrade_test.go`; `supply-chain.test.ts` (an agent takes an upgrade image by digest only and starts the helper only on what was pulled); `e2e/upgrades-check.mjs` 13/13 |
| What the build takes from outside is pinned to its content: the Dockerfile's frontend, base image and microsandbox by digest, the Docker CLI by SHA-256 and Compose and Buildx by Go module checksums, every npm package by the lockfile's hash from registry.npmjs.org or `vendor/`, every GitHub Action by commit, the two images the agent pulls by itself (the scanner, the volume helper) by digest; install scripts run by exact version only; no high or critical advisory in what the images run; the images carry no setuid files, tests, compiler or npm, and Core starts on a read-only root (`docs/DEPENDENCIES.md`) | `node scripts/supply-chain.mjs` and `npm audit --omit=dev --audit-level=high` (CI steps); `supply-chain.test.ts` (10: each rule refuses what it is for, an unpinned Dockerfile fails, this checkout passes); `release-workflow-rules.test.ts` (4: a tag publishes only from the default branch, a stored secret is named only by a job in an environment, a release's files are signed); `agent/internal/config/config_test.go` TestDefaultImagesArePinnedByDigest; `images.test.ts` (the suite's pinned images are the agent's defaults); ci.yml's step The images hold nothing they do not run, and Core starts on a read-only root (`npm run ci -- --job images`); Trivy on the release images (manual, `docs/DEPENDENCIES.md` › Updating) |
| An interface where every card morphs into its page, and every motion has a reduced-motion form | the area scripts (`e2e/apps.mjs`, `e2e/fleet.mjs`, `e2e/fleet-swarm.mjs`, `e2e/automate.mjs`, `e2e/flows-sandboxes.mjs`: a row grows into its page's header); Reduce motion's forms in `styles/motion.css`, held by `scripts/motion-lint.mjs` |

## Built in, and checked

- **Deployment defaults.** `packages/core/test/delivery.test.ts` checks the Compose port mappings and privilege
  settings, the private sidecar's key mount and HTTPS proxy configuration, and the headers Core emits for an HTTPS
  public URL. It checks private response caching separately from the service worker checks in `e2e/pwa-check.mjs`.
  The local checks do not enroll a Tailscale device or establish a real TLS connection.
  `tailscale.test.ts` runs Core behind a stand-in `tailscale` CLI: a Core that starts Serve itself reads each device's
  address from `X-Forwarded-For` with no `VIGIL_TRUSTED_PROXIES` (five wrong passwords lock one device, not the next),
  and a Core with no Serve believes no such header. That Serve sets the header to the one address it saw was read in
  Tailscale's source (`ipn/ipnlocal/serve.go`, v1.106.4), not run.
- **Languages.** Every word of the web app is a message in English and German; `scripts/i18n-check.mjs` (a CI step)
  fails on an English literal in a place a person reads, a key in one language only, values that differ, an unused key
  or German that is the English word for word (unless allow-listed in `scripts/i18n/same.txt`). Formatting is Intl's.
  Core's refusals keep their English in `error` and add a `code`; notification channels write in their own language, else Core's
  default. Tests: `shared/test/i18n.test.ts` (messages and formatters for 0/1/2/many, both locales),
  `core/test/i18n.test.ts` (codes, a person's language, the default, a notification channel's language),
  `web/test/i18n-check.test.ts` (the check catches a planted literal); `e2e/i18n-leaks.mjs` reads every route and tab
  in German as admin (text, titles, labels, placeholders) and fails on any English left: words German never uses, in a
  line that is not German, less the glossary's English terms, names, code in mono and `e2e/i18n-allow.txt`. Etro's
  components ship English and German messages. `EtroLocaleProvider` follows Vigil’s active language.
- **The importer (Komodo).** Settings › Import and `vigil import komodo` read Komodo's JSON API (`ListFull*`,
  `ListVariables`, the accounts; never the TOML export) with a key held in memory for that import only, map it onto
  Vigil's model (`core/src/import/komodo-plan.ts`, pure), and import it in one run, idempotent by Komodo's ids
  (`import_items`). Every value becomes a sealed secret; `[[VAR]]` becomes `${{ secrets.VAR }}`; nothing deploys,
  runs or pulls, and running containers are not touched. The address goes through `guardHost` (private allowed,
  metadata refused), a certificate that does not check is trusted only by its confirmed SHA-256 fingerprint (the key
  is not sent before), answers are bounded (16 MB each, 96 MB in all, 2000 a kind, 20 s a request). Tests:
  `core/test/import-komodo-unit.test.ts` (13: rewriting, environments into secrets, every mapped execution is
  Vigil's, the plan carries no value, a masked variable, the address guard, the size bound and timeout, no redirect,
  the pinned fingerprint with nothing sent before) and `core/test/import-komodo.test.ts` (11, a real Core on the
  dind against `core/test/fake-komodo.ts`: a non-admin refused, metadata addresses refused, the preview writes
  nothing, the import makes the right things with every value sealed, again changes nothing, a running compose
  project taken over with its container untouched, the hand-over's writes, the key nowhere in runs, the audit log,
  Core's output or the database, a self-signed Komodo, a huge answer, a non-admin key, the CLI). Not checked: a real
  Komodo (the stand-in follows komodo_client's entities at 2.3.4).
- **The importer against a hostile tool.** What a tool returns is an attacker's to choose: no text or
  value of it names a secret of Vigil's (`foreignRefs`, `RefRules`, `strayRefs`), a value never replaces or shadows
  a secret Vigil has (`VigilView.foreign`, `folderFor`), a container is taken over by its id and never one of a
  compose project or a swarm (`takeOverRefusal`), channels come over off, an AWS builder without its image and boot
  script, plain http to another host only when said, a read ends after 120 s in all. Tests:
  `core/test/komodo-import-attacks.test.ts` (13: a secret of Vigil's reaching an address the
  Komodo alerter named, another project's container set aside at a first deploy, and the rest) and `web/test/agent-command.test.ts` (3: the install command's image and its name
  as one shell word).
- **The importer: compose folders, Portainer, Arcane.** One shape for the compose-shaped sources
  (`core/src/import/found.ts`, pure), each source read into it: a folder through Vigil's own agent
  (`files.compose_folders`, `agent/internal/agent/folders.go`: an absolute folder through `Guard.Dir`, every file
  `paths.Inside` it, links out not followed, regular files only, 1 MiB a compose file, 256 KiB an env file, 500
  folders, 12 MiB in all), Portainer (`import/portainer.ts`: X-API-Key, no sign-in ever, one request at a time, the
  first refused key stops it) and Arcane (`import/arcane.ts`: its version picks `/api/agents` or
  `/api/environments`). The importer's rules hold for each: a text naming a secret of Vigil's is skip-only, values go to a
  folder no other secret is in, stray references are refused before a thing is made, a container is taken over by
  its id only after `takeOverRefusal`, names through `plainName`, an overall deadline, plain http asked first. The
  passwords Portainer and Arcane never return are asked for in the preview (`RunImport tokens`): held for the run,
  scrubbed from its log, sealed as they are stored. Tests: `core/test/import-found-unit.test.ts` (8),
  `import-folders.test.ts` (4, the dind: a running project taken over in place, values sealed, the folder
  untouched), `import-portainer.test.ts` (9: one keyed request on a wrong key, a container of a compose project
  never taken, the hand-over's body on 2.45 and 2.39, the key and passwords nowhere), `import-arcane.test.ts` (5:
  both generations' routes and update methods, the hand-over's writes and nothing else), `agent/internal/agent/
  folders_test.go` (2). Not checked: a real Portainer, Arcane or Dockge (the stand-ins follow their source at
  2.45.4, 3.1.1).
- **The compose-shaped sources against a hostile tool and a hostile folder.** The agent opens every file
  of a folder through the folder itself (`os.Root`: a link swapped in after the check leads nowhere outside), waits
  on no FIFO and bounds its answer as it is sent (`agent/internal/agent/folders_swap_test.go`, 3). A hand-over
  reads the tool again before every write and sends back what it has at that moment (Portainer's stack, Arcane
  2.17's sync and webhooks); a GitOps source's polling stops only when Portainer lists nothing else deployed from
  it; a folder never takes a compose project that runs from another folder; an account an import makes signs in
  over https. Tests: `core/test/blueprint-usernames-and-dials.test.ts` (4).
- **The agent channel.** Ed25519 keys sign a transcript of the whole handshake, and the session runs over AES-256-GCM
  keys from an ephemeral X25519 exchange; replayed or tampered frames end it. Tests: `shared/test` "a real handshake
  admits …", "a tampered or replayed frame ends the connection".
- **Protocol 4.** A sealed frame's counter is exactly the next one on every receiver, both implementations
  (a frame dropped on the way ends the connection); everything `ready` says is signed; the transcript is
  length-prefixed; each direction's key has its own HKDF info; a listener says its version only in `ready`. Tests:
  `shared/test/sealed-frames.test.ts`; `agent/internal/handshake/frames_test.go`; fuzzed 65 s each (FuzzHello, FuzzReady,
  FuzzTranscript, FuzzOpen). Key rotation with every kind of agent: `core/test/key-rotation-go-agent.test.ts` (four).
- **The protocol, written down and spoken twice.** `docs/AGENT_PROTOCOL.md` is protocol 4 from the code; the Go agent
  (`agent/`) writes exactly the frames
  the TypeScript code makes, replayed from golden vectors that code made (`scripts/agent-vectors.mts`,
  `agent/testdata/vectors.json`, checked in CI), and is stricter on one point: a sealed frame must carry the next
  counter. Tests: `go test ./...` in `agent/` (the vectors, every refusal of the handshake over real sockets, the
  trust store, key rotation, Docker off; fuzz targets for sealed frames, hellos and RPC frames), and `packages/core/test/go-agent.test.ts`: a real Core connects to the Go binary inbound and outbound
  (enrolling sealed), lists the dind's containers and reads stats, with Docker on and off.
- **Before a peer has proven its key**. Bytes that are not WebSocket close the socket and end nothing; a
  message is 64 KiB at most, four frames wait, and 16 such sockets (64 at Core) are held; an inbound agent refuses a
  request with an `Origin`; a hello's fields are checked before use; a connected agent's malformed call is refused,
  not run. An onboarding key is sent only sealed, to a Core that proved its key; a hello that carries one is refused.
  An agent with no Core key dials only `wss://` or its own host. Tests: `shared/test/handshake-onboarding.test.ts`,
  `core/test/agent-connection-attacks.test.ts`, `agent/internal/server/server_test.go`.
- **The connection itself**. Each side signs the protocol number and version both said, and
  another protocol is refused before anything is signed. Each side pings every 15 s and ends a connection silent for
  30 s, so a half-open one shows as unreachable within 45 s and is dialled again. An agent's answer is held to a size
  by call (8 MiB, 32 MiB for runs and log tails, 2 MiB an event). The fingerprint people compare is 16 bytes of
  SHA-256. Tests: `shared/test/handshake-protocol.test.ts`,
  `core/test/agent-liveness-and-protocol.test.ts`, `agent/internal/rpc/peer_test.go`, `agent/internal/server/server_test.go`.
- **The agent's handlers**. A restore refuses an archive whose entry tar would read another way than the
  check (a file named with a trailing slash); no call reaches the agent's keys folder, and a checkout is never its
  root; an app's compose files and env files stay in its folder; a probe never reaches a cloud metadata address;
  git speaks network transports only; a killed agent's temp folders are swept. Tests: `go test ./...` in `agent/`
  (`internal/agent`, `internal/paths`, `internal/probe`, `internal/tarx`).
- **A value stays a value where it is used**. A secret filled into a workflow's script is text in whatever
  string it stands in and never code; an input filled into a checkout's commands is one plain word; a value with a
  line break is refused where a compose file, an env file or a build's arguments name it; what a script reports of how
  it ended is masked like what it prints. Tests: `core/test/script-and-checkout-injection.test.ts`; `shared/test/value-escaping.test.ts`.
- **A secret is never part of a command**. `${{ secrets.NAME }}` in an app's commands before and after a
  deploy, its command wrapper, a build's command before the build, a checkout's commands and a sandbox's command is
  written as an environment variable (`"${VIGIL_SECRET_NAME}"`, shared `commandSecrets`) and its value set in the
  environment of that one process (a sandbox: at the head of its 0600 script, quoted whole): a value with quotes,
  `$( )`, `;` or line breaks is data, is not on the command line, and is in no run, audit event or log. A reference in
  arithmetic or under a quoted here-document delimiter is refused. A value in extra arguments is one argument and
  never an option; a value with a line break is refused in a Dockerfile. Tests: `core/test/secrets-as-variables.test.ts`; `shared/test/command-secrets.test.ts`;
  `agent/internal/agent/middleware_test.go`, `agent/internal/compose/compose_test.go`, `agent/internal/msb/msb_test.go`,
  `FuzzScript`.
- **Who a sign-in and a key reach**. An email a provider reports as unverified finds no provisioned account;
  a limited API key reads a run only inside the key, whoever started it. Tests: `core/test/script-and-checkout-injection.test.ts`.
- **The agent asks its engine what was meant**. An image update check names an image reference and no other
  path of the engine's API; the engine client follows no redirect and reads a JSON answer up to a size; a container, a
  service and a tag are names, never options; a sandbox command's output hides a secret a flush cut; a metadata
  address inside an IPv4-translated or ISATAP address is refused. Tests: under `agent/internal/`, see `agent/image_check_test.go`,
  `dockerx/engine_answer_test.go`, `terminals/container_name_test.go`, `build/tags_test.go`, `msb/exec_output_test.go`
  and `probe/translated_test.go`. See also the fuzz targets
  `FuzzRefPath` and `FuzzRefusedAddress`, and `core/test/image-checks-scim-blueprints.test.ts`.
- **A provisioning connection, the leak scan**. A connection turns on only an account it turned off or made;
  the leak scan reads a line once. Tests: `core/test/image-checks-scim-blueprints.test.ts`, `shared/test/leaks.test.ts`.
- **A blueprint's script steps, Core's cloud credentials**. A blueprint
  declares a workflow with a script step only when an admin turned Script steps on for it, and no file turns them on;
  Core's own agent gets no cloud credentials from Core's environment, and build machines read Vigil's own names only.
  Tests: `core/test/image-checks-scim-blueprints.test.ts`.
- **A protected environment's value is the one that runs; nobody approves their own asking**. In a protected
  secret environment the environment's own value comes before a base value in a nearer folder and before a server's
  own; a request made by a run nobody pressed is also theirs who saved the workflow, blueprint or build, and a script
  step's call is its run's; an admin deletes or moves a secret out of a protected environment only inside a
  break-glass window, whose alert closes with the window and not by hand; where config changes wait, a deploy that
  writes an image or a followed tag waits. Tests: `core/test/protected-environments.test.ts`.
- **The audit chain's beginning, an export's files, Core's own names**. Old events are gone only under a
  `pruned` anchor Core's current key signed; `vigil export --split` writes files of its user's alone; no account is
  named System or Vigil. Tests: `core/test/protected-environments.test.ts`, `core/test/sync-cli.test.ts`.
- **A provisioning connection's reach, a blueprint and Core's own host**. A
  connection lists and changes only the accounts it made unless an admin turned on "manage every account" for it; a
  blueprint's files declare nothing on Core's own server (an app, a checkout step, a call on it) and no role unless
  an admin turned its switch on. Tests: `core/test/protected-environments.test.ts`.
- **Core's key rotation retires the old key**. Each connected agent stops trusting it, across restarts and
  whatever its setting names; an agent that was away is asked when it connects. Tests:
  `core/test/key-rotation-go-agent.test.ts` (a dial with the old key is admitted before the rotation and refused after).
- **Key rotation.** The agent proposes a new key and proves it with a signature over Core's challenge; Core pins it,
  then the agent switches. One rotation per server runs at a time. If the switch's answer is lost, the old key stays
  reserved for that server, and an agent that connects with it is never used as the server: it is asked to switch to
  the key it proposed (only the real agent holds that), and anyone else holding the old key is refused. Tests:
  `security.test.ts`.
- **Secrets.** Stored and returned before interpolation. Each secret is hidden in every form compose and YAML print it
  back in, URL-encoded, JSON-escaped (`\uXXXX` too), in hex, and in base64 and base64url at every alignment (a
  Basic-auth header) and wrapped at 76 or 64 columns; each line of a multi-line secret is hidden alone, so a key printed
  line by line or behind a prefix stays hidden. In a compose file and an env file each value is written so that compose
  reads it back exactly, or the deploy is refused by the secret's name before anything starts. Tests:
  `security.test.ts`; `shared/test/redact.test.ts`; `shared/test/secrets-in-compose.test.ts` (odd values in every place,
  read back by the real `docker compose config`); `image-apps.test.ts` "a secret reaches the container exactly …".
- **Swarm logs.** Read and followed through the manager, from every node a service's tasks run on. A read ends even
  where Docker's own read would hang, after a forced update. Tests: `apps.test.ts` "a swarm app's service logs are
  followed live …".
- **The GitHub App.** Its private key, client secret and webhook secret are sealed with AES-256-GCM under a key kept
  apart from the database, and no read returns them (a test calls every read in the OpenAPI document and looks for
  each). Its manifest and install round trips carry a state signed for the admin's session, good once for 10 minutes;
  an installation is believed only once GitHub, asked as the app, says it is the app's. Installation tokens are made
  for one `owner/name` of the installation's own account with the least permission, kept in memory only, and scrubbed
  from every log, clone URLs included. A token is filled in only for a source Core marked itself (a Symbol no request
  can carry), only for an app, build or blueprint an admin saved last, and only as the call leaves on a peer that may
  hold Core's tokens; a covered source goes as `owner/name` on the app's host, so no address a person writes decides
  where the token goes. Deliveries are checked in constant time over the bytes sent, read with a cap while they
  stream, and taken once for 30 days, by the app only; a push made over a day ago is refused. Their pushes and
  releases then go through the same triggers as every webhook (a tag or a release deploys exactly that tag's commit),
  and only to what an admin saved last: the app neither runs nor posts a status for a non-admin's resource.
  Core vouches for what its own redirects tell the settings page with a one-time flash, and says when the app is
  public. The agent's git turns off the host's credential helpers, so no token is ever kept in a keychain. Tests:
  `github-app.test.ts`; `security.test.ts`.
- **At rest.** The data dir is mode 0700 and the database, its WAL and shared-memory files 0600, set on create and on
  every start. `keys/` (0700) holds what a copy of the database must not carry: Core's identity (`core.pem`), the
  session key (`session.key`, which signs sessions and keys the API-key hashes) and the vault key (`vault.key`). There is
  one session key: a `session.key` Core did not make is refused at start, and an API key whose hash was not made
  under it signs nobody in. A copy of `vigil.db` alone
  signs no session and opens nothing sealed: the GitHub App's key and secrets, the tokens of stored git and registry
  accounts, and every other secret the database keeps: secret variables' values (global
  and for each server or swarm), resources' own webhook secrets, notification channels' endpoints (the URL, which is the token for
  Slack, Discord, Teams and Google Chat; bot and app tokens; SMTP passwords; a Custom channel's signing secret), a
  blueprint's YAML written in the UI with the files it read and its plan, and TOTP secrets (and one being set up). Each is
  AES-256-GCM with the vault key, marked `vault:` and bound to its row (a blob moved to another variable or resource
  does not open there; typed by hand, it is kept as typed text, and one that does not open never stops a read or Core's
  start); a value the database holds without the mark is not one Core wrote, and is not read. Core opens them itself, with no unlock step: a text opens only
  the secrets it names and nothing opened is kept, and interpolation stays quick (`secrets-sealed.test.ts`
  "interpolation over 500 stored secrets: a text opens only what it names, nothing opened is kept, and it stays quick"). What a copy of the database alone still carries as
  typed: plain variables (not secrets, by their owner's choice), password, API-key, recovery-code and recovery-key
  hashes (scrypt; SHA-256 for keys of 160 bits), configs' other fields (a secret written straight into a compose file
  or an environment instead of `${{ secrets.NAME }}` is part of the config, as typed) and Activity and alerts (secrets in them are
  masked or redacted when they are written). S3 keys and Core's own secrets come from Core's environment, never the
  database; a sign-in provider's client secret is in the database sealed with the vault key, bound to its provider. A copy of the database together with `keys/` opens everything,
  as Core does. A backup restored on another host needs `keys/` beside
  it. A restored database's sessions are the backup's: Core ends every one of them when it starts on it (one
  `session.revoked` a person, after `audit.chain.restored`, with the reason `restored`, never an admin's sign-out), so a session ended after the backup was made never signs
  anyone in again (`restore-sessions.test.ts`: a real Core backed up, a session ended, the backup restored,
  Core restarted, the old cookie refused).
- **Sign-in providers**. A provider says who someone is and nothing else: an identity is the provider and
  the subject it names (`sub`, or the stable id field), an account is found by that pair alone, and nothing a provider
  sends (groups, roles, an email address) changes a permission or finds an existing account. The round trip is the
  authorization code flow with PKCE (S256); `state` and `nonce` are random, kept hashed in Core's memory for ten
  minutes, good once, and tied by a cookie to the browser that started (a callback address made by someone else signs
  nobody in); each provider has its own callback path, and an `iss` in the answer must be that provider's (RFC 9207).
  An ID token is taken only with an asymmetric signature by a key from the provider's JWKS (never `none`, never an
  HMAC, never a key the token brings), for this client (`aud`, `azp`), current (`exp`, `iat`, `nbf`, 60 s of skew, at
  most 10 minutes old) and with this flow's nonce; the keys are cached and fetched again for an unknown `kid` at most
  once a minute. Every provider address is https (plain http only on this machine), checked with `guardHost` and
  connected to at the checked address, no redirect followed. Access, refresh and ID tokens live for one request and
  are written nowhere. After a sign-in the browser goes to a path on Vigil only. Password sign-in is turned off only
  with a tested provider and the admin's own identity there, and comes back with `main.ts enable-password-sign-in` on
  Core's host. An invitation is accepted through a provider by its own token (the account gets the invitation's name);
  an account a provisioning connection made is linked by username or email only through the provider an admin marked
  as that directory, only while it has no way in, and never an admin's. The policy's `trust_provider_mfa` takes an
  OpenID Connect provider's `amr` for a second step. Tests: `sso.test.ts` (against the stand-in provider `fake-idp.ts`: replayed and foreign callbacks,
  each forged token, mix-up, open redirects, takeover by email, tokens in the data dir and the log, lockouts),
  `policy-sso.test.ts` (2), `sso-unit.test.ts` (5).
  Not checked: a real Authentik, Keycloak, Entra ID, Google or GitHub (the presets follow their documentation); a
  provider whose issuer differs per tenant (Entra's multi-tenant endpoint) is not supported.
- **First run**. A fresh install is never claimable by whoever opens it first. With no accounts and no
  `VIGIL_INIT_ADMIN_USERNAME`/`VIGIL_INIT_ADMIN_PASSWORD`, Core makes `admin` with 24 random bytes as its password,
  writes it to `<data>/initial-admin-password` (0600, written whole) and logs where it is, never the password; the
  sign-in page says where too. Signing in with it gives no session, only a 15-minute ticket to choose a new password
  (`/auth/initial-password`, not the same one, at least the minimum length); the file is then deleted. A sign-up on
  such an install is an ordinary one (not an admin). `VIGIL_INIT_ADMIN_*` take precedence; an install with people is
  never touched. Tests: `first-run-and-vault-key.test.ts` "first run: …". Until that password is changed the sign-in card fills in `admin`, starts in the password field and offers
  no sign-up, passkey or provider (there is one account and nothing else yet). `/auth/info` says `secure_cookie` when
  `VIGIL_PUBLIC_URL` is https, and the card warns before a sign-in over plain http from another machine, which a
  browser would not keep. Tests: `first-run-info.test.ts` (the flag
  and the cookie's Secure attribute follow the address).
- **Directory sign-in** (`ldap.ts`). LDAP and Active Directory accounts sign in on the usual form. The
  typed name goes into the user filter escaped per RFC 4515 (`*)(uid=*` reaches the directory as `\2a\29\28uid=\2a`);
  an empty password is refused before any connection (an empty simple bind is an anonymous one); the password is
  checked by a bind as the found DN on a connection of its own, after a search with Vigil's service account. A Vigil
  account of its own always signs in locally (the directory is never asked), so a broken directory never locks the
  admins out, and a directory name that clashes with one is refused rather than taking it over. TLS: ldaps, or
  StartTLS on ldap://; plain only with an explicit switch the page warns about; a CA certificate checks a private
  CA. The bind password is sealed with the vault key (resealed on a new key), never returned, revealed only to an
  admin who may see secrets, and recorded when it is. Mapped Vigil groups follow directory groups at each sign-in
  (after the second factor), unmapped ones are left alone; every 5 minutes (`VIGIL_LDAP_CHECK_INTERVAL_S`) a removed,
  disabled or no-longer-allowed directory user is marked and loses every session and API key; an unreachable
  directory refuses nobody. Tests: `ldap.test.ts` against an in-process LDAP server (`fake-ldap.ts`, ldapts's own BER
  and filter parser) with a CA made by openssl, and `ldap-unit.test.ts`. `ldap-attacks.test.ts`: nobody found, several found and a wrong password make the same directory calls (a
  bind to a made-up DN) and say the same, and so does a person's bind refused for any other reason; the stored bind
  password goes to no new address, plain ldap:// or other CA unless typed again; the TLS handshake after StartTLS has
  the time to answer; at most 32 directory sign-ins wait at once; the check skips one person the directory will not
  answer about instead of stopping, and has no 2000-user cap; a session's terminal command ends with the session;
  directory users confirm two-step and passkey changes with their directory password (a bind); Include nested groups
  (AD in-chain rule). Tests: `ldap-attacks.test.ts`, each failing on the sources before the fix. The connection goes
  to the address `guardHost` checked (the name is resolved once), by ldap, StartTLS and ldaps, and TLS still checks
  the certificate against the name: `ldap-connect-address.test.ts` (a name only the guard's lookup
  answers reaches the stand-in directory; a certificate for another name is refused before any bind).
- **Workflows, with Vigil's own script runtime**. A workflow is
  steps in order (a call, on one target or every match of a name pattern; a script; a checkout on a server; a group
  that runs at once), `continue_on_error`, inputs with defaults (`${{ inputs.NAME }}` in a call), triggers (by hand,
  schedules, a signed push, events: a deploy that went well or failed, an alert opened, Core starting). A circle is
  refused at the save and again at the run, naming the workflows in it; an event never starts a workflow again through
  what its own run did (its run's `parent` chain). A script runs in `script-host.ts`, written fresh: the run's API key
  reaches it over stdin and stays in a closure (never the environment, the command line or a file), works only from
  Core's own address and only for that step, and is deleted after; the script runs as written (its line numbers are
  the editor's), how it ended comes back on fd 3 and is said in Core's words; what it prints and its error are masked
  (the key, every secret filled in). What starts a run (`trigger`) rides with the params object Core made
  (`workflow-trigger.ts`): a caller of the API cannot say a run came from a push. An admin's unattended runs call as
  the service user `Workflows` (not an admin, Operate on every type, editable; a refusal says who it ran as). Only
  admins save a workflow with a script step; a call needs Operate on its target, a checkout Attach on its server; a
  limited key runs a workflow with a script on a Manage key on all resources only, and any other only when every step is
  inside it. Tests: `workflows.test.ts` (10), `key-reach.test.ts`, `first-run-and-vault-key.test.ts` "workflows: …",
  `security.test.ts`, `watch.test.ts` "webhooks run workflows …".
- **A new vault key**. `RotateVaultKey` (an admin; once a secrets password is set, an admin whose session
  unlocked secrets; `vigil rotate-vault-key`; Secrets › Secrets password › New vault key, asked first) makes a new
  `keys/vault.key` and seals every sealed value again with it in one transaction: secret variables (global and scoped),
  resources' webhook secrets, notification channels' endpoints, a blueprint's YAML and plan, TOTP secrets, git and registry account
  tokens, the GitHub App's key and secrets, and volume backups' S3 keys. The database is then written again whole and
  its WAL emptied (secure_delete is on), so no blob sealed under the old key is left in either file. The old key is
  kept by its id (a hash of it, nothing about the key) in `keys/old/<id>.key`, and as `keys/vault.key.old` until the
  next start succeeds; a sealed value is opened with the current key, then each old one, so a backup made before the
  rotation opens once restored, as long as `keys/old/` is beside it. Delete an old key once no backup from before it is
  kept. A run records it with the key ids and counts, never a secret. A value that opens with no key Core has
  stays as it was and is named in the run. A key from `VIGIL_VAULT_KEY` is not rotated by Core (refused, nothing
  changes). Tests: `first-run-and-vault-key.test.ts` "RotateVaultKey: …".
- **A vault key that is gone** (a backup restored with only its backup key; `lost-keys.ts`). At start, a data key, the
  digest key or the CI receive key that no vault key here opens is replaced and the old one kept as it was sealed (kv
  `secret_keys_kept`), so values can be entered again; with the old key in `keys/old/` the old values open again. Never
  when a key file is unreadable or holds no key. What does not open is named in the restore's run, the log and
  Settings › Diagnostics. Tests: `restore-lost-vault-key.test.ts`.
- **Encrypted backups**. Every backup Vigil writes (Core's database copies, a volume's archive and its
  manifest) is encrypted with the backup key, an X25519 key pair kept in `keys/backup.key` and separate from the vault
  key, so a backup restores on a fresh Core given that key alone. Each backup has a random 32-byte file key; the data
  goes in 64 KiB AES-256-GCM chunks (key from HKDF-SHA256 of the file key and a per-file salt; nonce the chunk's
  counter and a last-chunk flag; the header's SHA-256 as additional data), and the file key is sealed to the backup
  key's public half (ephemeral X25519, HKDF-SHA256, AES-256-GCM) in a readable header that names the key's id. A
  changed, moved, dropped or added chunk, a file cut short or with bytes after its end, a header from another file, a
  wrong key and a key that is not here are refused in words. It streams both ways (never a whole file in memory). An
  agent backing a volume up gets the public half only; for a restore, a file list or a download Core unwraps that one
  backup's file key and sends it. Nothing decrypted is written to disk except into the target volume (a database
  backup's plain copy exists only while it is encrypted, 0600 in Core's own backups folder; a database restore writes
  the opened copy where it is staged, beside the live database). On by default; plain backups from
  before still restore. The key is shown once to an admin (with the secrets grant once a password is set); a new key
  keeps the old one in `keys/old/backup-<id>.key`; a key from another Core is added there. Tests:
  `packages/shared/test/backup-crypt.test.ts`; `packages/core/test/backups-encrypted.test.ts` (the database: encrypted
  by default, no `SQLite format 3` in the file, the key shown once and never in a run, rotation, a key gone and
  added back, a tampered backup refused; volumes: archive and manifest encrypted with no file name in the clear, the
  index holding no file list, a whole restore identical); `e2e/settings-backups.mjs`, `e2e/servers-volumes.mjs`. Core chooses a volume backup's file key and records the backup only when the header
  the agent answers with seals that key under the current backup key and names the backup asked for, so an agent
  cannot have Core unwrap a backup it did not make; a plain copy left by a database backup cut short is removed on
  start and before the next backup; a key file this database did not make is never shown; turning encryption off takes
  the secrets grant; retention deletes an encrypted S3 backup (the agent deletes both namings). Tests:
  `agent/internal/crypt/crypt_test.go`, `agent/internal/volumes/volumes_test.go` `agent/internal/tarx/tarx_test.go`, `agent/internal/s3/s3_test.go`, `packages/core/test/encrypted-backups-attacks.test.ts`.
- **Single files from a volume backup**. A backup's folders come from its encrypted manifest (or, for one
  made before, its archive read through). A restore of chosen paths checks the stored file's checksum and every entry
  as a whole restore does, then looks in the target volume with the helper: a link where a folder is gone through, or
  a file where a folder goes, is refused whatever is asked; a file or link already there is replaced only with
  `overwrite` (removed first, never written through); then only the chosen entries are written out again as a new
  tar, under the chosen folder when one is given, and extracted with `tar -x -k`. Paths are cleaned (`volumePath`: no
  `..`, `.`, empty part or absolute path) at Core and again at the agent. Tests: `backups-encrypted.test.ts` (a file
  at its place refused until `overwrite`, then replaced with its owner and mode; a folder back; two paths into a
  folder of another volume; `..`, absolute and dotted paths refused; a volume whose `app` is a link to `/`, and a
  folder that is a link, refused with nothing written; a plain backup's files listed from its archive; one file
  downloaded); `agent/internal/tarx/tarx_test.go` TestPick, FuzzPick; `e2e/settings-backups.mjs`, `e2e/servers-volumes.mjs`. A name with a
  line break is never handed to the helper's line-by-line scripts (it would read as a second path, at the volume's top,
  that Replace removed), and is left out with a word; a file list read from an archive holds a million entries at most
  and a name or pax extension 1 MiB at most (`encrypted-backups-attacks.test.ts`, agent and Core).
- **The secrets password.** An admin may set one (the Secrets page, section Secrets password; separate from sign-in passwords,
  at least `VIGIL_PASSWORD_MIN_LENGTH`, an scrypt hash). Once set, a secret is shown as typed only to an admin whose
  session (its cookie, bearer token or API key) proved it with `UnlockSecrets` in the last five minutes (a grant held
  in Core's memory, ended by `LockSecrets`, a change or a reset, and a restart): a secret variable's values, webhook
  secrets, notification channels' endpoints, a blueprint's YAML, `ExportAllResources`, `ExportResources` and `vigil export`
  (which asks for it, or reads `VIGIL_SECRETS_PASSWORD`). Without a grant an admin gets them as ******** as everyone
  else does, and a masked value saved back keeps the stored one. Non-admins never get a grant. Wrong passwords and
  recovery keys are slowed down as wrong sign-ins are (by account and by address), every attempt is recorded in Activity (never
  what was typed), and five wrong ones within 15 minutes raise a `SecretsPasswordFailures` alert. A recovery key, shown
  once when the password is set, resets it once and is replaced; `RotateSecretsRecoveryKey` makes a new one. What it
  guards is reading: a secret is never shown as typed, through the API, the UI, an export or a plain variable it was
  made into (making a secret plain needs a grant too), to an admin session without a grant. It does not
  guard using: an admin may still point a notification channel, an app or a workflow's script at `${{ secrets.A_SECRET }}` and have
  Core send it where they choose, because Core opens secrets itself to run what admins set up. So a stolen admin cookie
  or API key does not see secrets in the API, but whoever holds it is an admin and can still make Core use them;
  that is what the Activity and the failure alert are for. Nor does it guard against someone with Core's host: Core
  opens every secret with `keys/vault.key` without it. A grant ends when its holder stops being an admin.
  A backup restored keeps the install's secrets password. A masked export applied by a blueprint keeps every
  stored secret, and a blueprint's YAML shown masked cannot be saved back over the secrets it holds.
  Until one is set, admins see secrets without it and Settings recommends setting one.
  Tests: `security.test.ts` "on start …"; `secrets-as-variables.test.ts`; `secrets-sealed.test.ts` (every
  test); `sealed-secrets-attacks.test.ts` (every test).
- **Sandboxes.** The agent drives the `msb` CLI (no msb server exists). A sandbox's environment reaches msb in a 0600
  runtime file, never on its command line; logs, inspect and command output come back with every secret hidden. A
  sandbox of the same name that Vigil did not make is only replaced with Operate on its server, and a resource's delete
  only removes what it made. No secret is on msb's command line at all (a command that holds
  one goes in a 0600 script or on stdin; labels, ports, mounts, the workdir and the image refuse one); a one-off
  command runs as its executor wrote it; specifics come from the server a sandbox lives on; names are lower case; the
  logs a Logs-only reader gets hold the sandbox's own output, never a terminal's transcript (msb records `exec -t`
  sessions in the same log, measured on 0.7.11 and read in 0.7.16's sources); MSB_HOME is 0700 once the agent
  starts. Tests: `checks-and-sandboxes-attacks.test.ts`, `agent/internal/msb/msb_test.go`. Checked for real with msb 0.7.11 on an Apple Silicon Mac (deploy in about a second, run,
  logs, metrics, a terminal, stop, start, restart, destroy; a command that ends powering its sandbox off raised
  SandboxStopped), and msb 0.7.16's binary inside Vigil's Wolfi runtime (it runs; without `--device /dev/kvm` its doctor
  says so). Tests: `agent/internal/msb/msb_test.go`, `sandboxes.test.ts`, `e2e/sandbox-check.mjs`.
- **Upgrades.** Core reads the release channel and nothing else; it checks a release image's cosign signature itself
  (node:crypto: the sigstore bundle's DSSE envelope must verify with the release key and name the very digest pulled),
  so a host pulls only a digest whose signature was checked. A swap never runs the new image's code to decide whether
  it worked: the helper runs from the old image, and the new agent counts as up only once Core admitted it with the
  server's pinned key. Tests: `upgrades.test.ts` (signed, unsigned, another key, upgraded, rolled back, Write and keys),
  `upgrade-core.test.ts` (upgraded and rolled back with the database put back), and the local release's real
  signatures against `cosign.pub`. The image pulled must say the version chosen (a signed older
  release under a newer tag is refused before it runs), Core goes forward only, one agent upgrade per server at a time,
  the database copy never outlives the run, at most 16 signatures are read, and the default ghcr.io is asked over https
  at a public address only (`upgrades-unit.test.ts`, `upgrades.test.ts` "a signed older release …",
  `upgrade-core.test.ts` "never backwards …", `shared/test/upgrade.test.ts`). An agent refuses an
  upgrade image named by a tag, and starts the helper only on an image that is on the host under the digest, is the
  image for its kind and says the version asked for (`supply-chain.test.ts`). Core run by compose is told the image
  line to set before and after an upgrade, and an older Core started again raises `CoreDowngraded` once.
- **Core's own door.** Nothing a client sends in a WebSocket
  upgrade or as a socket frame stops Core. A request body is read while it
  streams and no further than its limit, with or without a `Content-Length` (256 KiB to sign in, 1 MiB for a one-off
  command, 16 MiB for an API call, 4 MiB for an MCP `initialize`). Only an API key or a bearer token stands in for the
  session cookie: any other `Authorization` header leaves the same-origin check on. Signing out closes the session's
  socket, with its log streams and terminals, within 5 s. A wrong sign-in takes the same time whether the username
  exists or not, and the twentieth from one address in ten minutes makes that address wait. A notification channel's HTTP request
  and a browser push go to the address the guard checked, the name resolved once. A username is never another
  account's id. Every call was made as a person with no grant, with an admin's ids and names in every param: nothing
  of the admin's came back. Not checked: a DNS answer changed mid-request by a real DNS server (the lookup count was).
  Tests: `http-api-attacks.test.ts` (8).
- **The CLI.** It never lets server text drive the terminal: control sequences are stripped, and each table cell is
  one line. Tests: `e2e/cli-check.mjs` 31/31; `security.test.ts` .
- **The audit log** (`audit.ts`): security events (sign-ins and failures, lock-outs, second factors, sessions, reveals
  and exports of secrets, changes to users, groups, permissions, roles, keys, security settings, the vault and
  backups) are written apart from Activity, each with the hash of the one before
  (`SHA-256(prev_hash ‖ canonical JSON)`), in a table the database refuses to UPDATE and refuses to DELETE from
  without a signed `pruned` anchor. Core signs the head with its Ed25519 identity every hour, when it stops, before
  retention deletes and after a restore; an anchor is also an event, so it reaches the sinks. `VerifyAuditChain`
  finds a changed event, a missing one, a cut-off end, a removed beginning and, against an anchor kept outside, a
  chain rewritten whole; an anchor from outside counts only under Core's own key (`audit.test.ts`, each tamper done
  with the triggers dropped, as someone with the file would). What it does not do: someone with the database and no
  copy outside can rewrite the chain and delete the anchors, and the database alone then verifies; the docs say to
  forward or export. Every `recordWrite` in Core is decided in `audit-map.ts` (mirrored, audited by its handler, or
  not a security event): the test reads the source and fails on one that is not. No value is written: `details`
  holds allow-listed fields only, every string is checked against every secret value Core knows, and a username with
  no account is kept as an HMAC (`audit-api.test.ts` walks set, change, scope, reveal, export, unlock and sign-in
  with eleven known values and finds none in the API's answer, the database file or the export). Two reads that hand
  out data or a credential are events too: a file read out of a volume (`volume.file_read`, the volume and the path)
  and a swarm's join token (`secret.revealed`, which token); neither holds what was read, and a refused read writes
  none (`read-audits-and-limits.test.ts`).
- **Audit sinks** (`audit-forward.ts`): syslog (RFC 5424 over TLS, octet counted) and a signed webhook, to the address
  `guardHost` checked, private and loopback allowed, link-local and cloud metadata refused when saved and when sent.
  The cursor moves only after a sink took the batch, so a sink that was down, across a restart of Core, gets every
  event from its cursor in order (`audit-sinks.test.ts`). The webhook's secret is sealed with the vault key and
  resealed by `RotateVaultKey`.
- **Sessions are rows** (`users.ts`): the cookie's token is signed and names a row; a token with no row, a revoked
  row, one idle for `VIGIL_SESSION_IDLE_S` or older than `VIGIL_JWT_TTL_S` is no session (the row is the only
  state). Ending a session closes its sockets and shells at
  once (a bus event, not the five-second re-read), ends the command it runs, and drops its reveal grant
  (`sessions.test.ts`, the limits with a clock the test moves). A socket's own check does not count as use, so a
  page that only listens does not keep a session from going idle (a page that asks Core for data on a timer does). An admin does not end an admin's or a super admin's sessions.
  The `audit.read` capability (a role's: the role Auditor) gives the audit log's reads, verify and export and nothing
  else; a limited API key reads none.

- **Blueprint files.** A blueprint's files are YAML only: one document per resource, secret value, user group or role (`kind`,
  `name`, `config`), read against the config schemas so a text field keeps its text as written (`1.10`, `0800`,
  `5e12345`), a boolean is only true or false, a value starting with `[[` or `*` and a duplicate key are named, and YAML
  1.2 is the only version. Every problem is a coded message at file:line:col in English and German; an error stops the
  whole plan, an unknown key is a warning in the app and an error in `vigil validate`. Commit-back edits each resource in
  the file that declares it, keeping comments and anchors, and never writes a secret (config secrets as ********, a
  secret's value left out; export leaves it out too). `PlanBlueprintFiles` needs View on the blueprint, applies nothing,
  and shows a reader no content of what they cannot read. Tests: `shared/test/sync-format.test.ts` (15),
  `core/test/sync-yaml.test.ts` (8, a multi-file git blueprint on `core/test/git-http.ts`), `core/test/sync-cli.test.ts` (4:
  validate, plan, apply, export, schema).

## How it is checked

- **Documentation examples** run through `npm run docs:check`. The check parses YAML and JSON, validates
  blueprint examples with the CLI's offline reader and renders the example alert body. Named YAML files
  on a page are checked together so references in the example fleet can resolve. The check never deploys them.
- **Unit and integration tests** run with `npm test`. The workspace glob includes Core, the SDK, the CLI, shared
  code and the web app. Use a disposable Docker daemon. To exercise the image upgrade and rollback tests, follow
  [Test a local upgrade](./site/prologue/contributing.md#test-a-local-upgrade) and specify `VIGIL_TEST_RELEASE_VERSION`.
  These tests count as skipped on a checkout without local release images.
- **Browser checks** use Chromium and WebKit. [The browser guide](../e2e/README.md) lists the commands.
  `e2e/route-sweep.mjs` covers routes and tabs. `e2e/release-check.mjs` exercises the production app in both engines.
  `e2e/table-refresh.mjs` checks that new readings preserve keyboard focus and open menus. `e2e/search.mjs` covers
  pinning and revisiting resources. Run these checks separately from the Node suite.
- **The shipped image** is built from a clean checkout. `e2e/image-check.mjs` exercises a fresh store. Core checks
  the store version before migrating data (`schema-newer.test.ts`). `schema-baseline.test.ts` checks that a fresh
  store is the 1.0 baseline alone.
- **Security regression tests** live in `packages/core/test/`: `security.test.ts`, `security-keys.test.ts` and the `*-attacks.test.ts` files. See [SECURITY.md](../SECURITY.md)
  for reporting instructions.
- **Design:** motion runs on Etro's tokens only (`scripts/motion-lint.mjs`, CI); the pages are checked by eye on
  frames in both themes (`e2e/route-sweep.mjs` and the area scripts).
- **Performance** — CI limits the compressed HTML, boot script, JavaScript and CSS for the entry, sign-in,
  signed-in shell, dashboard and resource lists. Each path includes its shared files once. Run
  `node scripts/bundle-budget.mjs --json` after a build for byte counts, individual chunks and the English
  text in the shell. The browser check (`e2e/perf-words-check.mjs`) looks for missing English and German words on each
  route and tab. Resource lookups follow writes and rollbacks, and server history includes
  the latest measurement even when sampled (`perf-cache.test.ts`); the build's choice of words per module is tested (`packages/web/test/i18n-words.test.ts`).
  First load (`e2e/perf-web.mjs`, Fast 3G, Chromium at 4× CPU and WebKit), Core's hot reads, rest and fan-out
  (`e2e/perf-core.mjs` on `e2e/perf-seed.mjs`'s store: 11 servers, 400 resources, 20,000 runs, 14 days of stats),
  an agent's Docker calls (`e2e/perf-agent.mjs`) and the web at rest and over a 10-minute session (`e2e/perf-rest.mjs`)
  are measured by scripts, not held by CI.

## Design choices, and what is not checked

- **The window and the look** (React on Etro's items: Etro's page shell, its theme and seven of its colour
  pairs, vivid; the night sky) are checked in a browser:
  `e2e/shell.mjs` (every place of `lib/places.ts`, the drawer under 840 px and the phone's bottom tabs, G keys,
  the command bar, the shortcut sheet, the theme and the language switched live with every word as a fresh load says
  it, the night sky and its Reduce-motion form),
  `e2e/colour-swap.mjs` (every press of a swatch plays its change, the page as it was in sight around the circle; its
  frame numbers are the machine's, said and never judged), each area's script in `e2e/` (a row growing into its
  page's header among its checks) and `e2e/route-sweep.mjs` (every route and tab drawn in both themes, the calls it
  made, what Core refused). Core's side of the colour (`SetUserAppearance`) by `appearance.test.ts`. The G-letter keys
  are a pure function tested in `packages/web/test/go-keys.test.ts`. The Dashboard's numbers are read from Core's own
  calls (no figure of its own); its look was judged from frames at 390, 1440 and 1920 px in both themes
  (`e2e/dashboard-home.mjs`), not by a check. Not checked: a colour change frame by frame on a slow machine (the
  numbers are printed, not held).
- **What a person typed is kept**: `e2e/kept-work.mjs` (Chromium and WebKit) edits one variable of an environment with
  comments and a key over several lines, pastes a key into every kind of value field, types on while a save is under
  way, compares a file added since the deploy, deletes the resource and ends the session under an open page (one nobody
  touches too: the sign-in comes and a revealed secret goes, while one's own sign-out never says it), loses log
  lines over a reconnect, ends a terminal's shell, and leaves Activity open over midnight. The rules under it are pure:
  `env-text.test.ts` (3,000 random texts, one variable changed: every other byte the same, the others read the same by
  compose's rules), `draft-state.test.ts`, `pasted.test.ts`, `schedule-count.test.ts` (against every run listed) and
  `activity.test.ts` in `packages/web/test`. A deploy with such an environment was run by hand against real compose.
- **A session that ends, and the way back**: `e2e/session-ends.mjs` (Chromium and WebKit, a stand-in identity provider and
  directory) ends the session under a dialog with something typed and signs in through the provider's own window, with a
  blocked window, a refusal, someone else at the provider, a directory password and (Chromium's virtual authenticator) a
  passkey; frees a second tab; offers the ways in there are now; and checks a refused code, recovery codes left on
  screen and a sign-out Core did not answer.
- **A slow answer to an earlier choice**: `e2e/settled-pages.mjs` holds an answer back while the choice changes (Export,
  Import, a revealed value, the security policy's review), and checks what a member sees of the channels, an invitation
  accepted elsewhere, Back in the secrets folders, and that long names and narrow rows fit in both languages at 390 and
  1440. The import page's connection and the directory's bind password follow the same rule without a check of their own.
- **Resource lists** page and sort in the browser over the whole live list; Core's limit, offset and sort serve API
  clients. How long sorting, paging and searching a large list take is not measured by a check.
- **Not run for real:**
  - an aws build machine against AWS (a fake EC2 only);
  - an agent from before key proofs against the new rotation (simulated in a test);
  - the fleet suite's build-cache prune, which would empty the shared test Docker's whole cache;
  - the GitHub App against the real GitHub (a fake GitHub with the same API, manifest form, install page and git over
    HTTP only);
  - Web Push through a real push service (Google's, Mozilla's, Apple's): the stand-in speaks the same protocol, and
    the encryption matches RFC 8291's vector; a notification pressed in a real browser (the worker's click handler is
    not driven headless);
  - an upgrade from the real release images on GHCR (the tests use stand-in images, built on the local release's, in
    the local registry; the tests check the selected local tag against the public key for that release);
  - sandboxes on Linux with KVM (the Mac's Hypervisor.framework was used), and msb 0.7.16 booting a microVM (its binary
    was run, without KVM).
