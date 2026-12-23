# End-to-end checks

Browser and command-line checks of the running app, in Playwright's Chromium and WebKit. You run them by hand; CI runs
none of them. Install the browsers once:

```sh
npx playwright-core install chromium webkit
```

## Run the release checks

Start the [disposable Docker daemon](../docs/site/prologue/contributing.md#running-it) first. Use Node 26 or later, Go and the
dependencies from `npm ci`. The release checks below each start a temporary Core on loopback. Set
`VIGIL_TEST_DOCKER_HOST` to select another disposable test daemon. The default is `tcp://127.0.0.1:23750`. The
installed-app and documentation checks can run without Docker or Go.

```sh
npm run test:browser
npm run test:docs
npm run test:routes -- --out e2e/.artifacts/desktop
npm run test:routes -- --webkit --mobile --width 375 --height 812 --locale de-DE --out e2e/.artifacts/phone
```

- **Browser workflows.** `test:browser` builds the web app and Go agent, then runs `release-check.mjs` (navigation,
  forms, recovery, live updates and keyboard controls in Chromium and WebKit), one-time sharing, Tailscale and
  `kept-work.mjs` (nothing typed, pasted or read is lost) in both engines on separate test instances, and the
  installed-app check in Chromium. The Tailscale check uses a configured
  sidecar address without connecting to a tailnet.
- **Installed app only.** `npm run test:pwa` (`pwa-local.mjs`) builds a temporary copy for offline startup, two
  upgrades and a local test notification. It skips Docker and Go. The temporary copy is removed even if a check fails.
- **Documentation.** `test:docs` (`docs-check.mjs`) checks links and examples, builds the site and opens every page in
  Chromium and WebKit. It checks that tables fit the text column and that rows remain readable at phone width.
- **Route coverage.** `test:routes` (`route-sweep.mjs`) builds the web app and Go agent, prepares the Docker images and
  seeds a temporary store. It uses real Docker and a stand-in for the optional sandbox runtime. Four workers open the
  pages and tabs in both themes. Use `--workers 1` to run sequentially or `--only /apps,/servers/:id` to narrow the
  route list. Add `--menus` to open enabled menu and listbox buttons in the page with Enter, check their horizontal
  bounds and dismiss them with Escape in each theme. The report records each trigger and the number of visible choices.
  The command removes its fixtures when the checks finish, including on an assertion failure.
- **Reports.** Open `report.md` in the output directory for links to each screenshot. `report.json` includes the
  affected selectors, request names and the original views of requests cancelled while navigating. A missing page,
  tab or screenshot, an unexpected refusal, a console error, a wrong theme or language, an unnamed table, text cut off
  with nothing to say so, horizontal page overflow or a flagged accessibility rule fails the command. The automated
  accessibility checks use axe-core's WCAG A and AA rules through 2.2. Also verify the actual focus order, wording and
  layouts when you change an interaction.

For a shorter interaction check after a build, run `node e2e/release-check.mjs`. For sharing or Tailscale alone,
run `node e2e/secret-share-check.mjs` or `node e2e/tailscale-check.mjs`. Both default to Chromium. Pass `--webkit` or
`--both` to change engines. Set `SHOTS` to a directory to save screenshots. Sharing runs without Docker or Go.

## Use an existing development Core

The other scripts take a running Core unless their headers say otherwise. Use a disposable data folder and
a test Docker daemon. These scripts can create and delete resources. Most use the fixture account below.
In one terminal, start Core with that account on first boot.

```sh
DOCKER_HOST=tcp://127.0.0.1:23750 VIGIL_DATA_DIR=/tmp/vigil-dev VIGIL_BIND=127.0.0.1 VIGIL_PORT=8460 \
  VIGIL_INIT_ADMIN_USERNAME=admin VIGIL_INIT_ADMIN_PASSWORD=vigil-admin-pw node packages/core/src/main.ts
```

Use the same Docker daemon in both terminals. The editor, server and CI sync fixtures honor `DOCKER_HOST`
when `VIGIL_TEST_DOCKER_HOST` is unset. The CLI, dashboard and fleet fixtures use the test daemon directly.
The idle-agent benchmark needs its TCP address on loopback. It creates a separate server for each run.

In another terminal, pass the Core URL to a script. `route-sweep.mjs` accepts `--no-seed` to revisit existing fixtures,
`--axe` for accessibility checks and `--strict` to fail on issues in the report. With an existing Core you control when
to remove its sample data. Use the same nonempty prefix for creation and cleanup.

```sh
node e2e/route-sweep.mjs http://127.0.0.1:8460 e2e/.artifacts/review --prefix review- --strict --axe
node e2e/route-sweep.mjs http://127.0.0.1:8460 --prefix review- --clean
```

Each script's header says what it needs, how to start its Core and where its frames go (most under `e2e/.artifacts/`).

## The window and every page

| Script | What it checks |
|---|---|
| `shell.mjs` | the window: the places, the Built with Etro credit, G keys, the command bar (a page that is a tab of a place found by its name), the shortcut sheet, the account popover, the drawer under 840 px, the theme and the language switched live (every word and count as a fresh load says it, once both windows have settled; every count a whole number, never below 0), the night sky and its Reduce-motion form, no console errors (`node e2e/shell.mjs <base> [<out dir>] [en\|de]`) |
| `kept-work.mjs` | `node e2e/kept-work.mjs --both` checks that nothing typed, pasted or read is lost: environments and files edited while saves run, keys pasted whole and hidden, YAML exports that read back, a resource deleted or a session ended under an open page, gaps in a log, a terminal opened again, days in Activity. Needs no Docker. |
| `session-ends.mjs` | `node e2e/session-ends.mjs --both` ends the session under an open page and signs in again: through a stand-in provider in its own window (blocked and refused too), a directory, a passkey, another tab. Also a refused two-step code, recovery codes left on screen, a sign-out Core did not answer. Needs no Docker. |
| `settled-pages.mjs` | `node e2e/settled-pages.mjs --both` holds slow answers back while a choice changes (secrets export and import, a revealed value, the security policy's review), and checks what a member sees of the channels, an invitation accepted elsewhere, Back in the secrets folders, long names and narrow rows. Needs no Docker. |
| `release-recovery.mjs` | `node e2e/release-recovery.mjs --both` signs in to a fresh Core, deploys to the sandboxed Docker, checks logs, exercises a failed revision and automatic recovery, then rolls back a corrected deployment from Runs. |
| `release-check.mjs` | Both engines check sign-in and branding, stable navigation and badges, pins and shortcuts, live runs and slow reads, audit and alert history, table focus, form recovery, mobile layout, settings, templates and the downloadable API client. Its parts are the modules listed under [Helpers](#helpers). |
| `view-loading.mjs` | `release-check.mjs` interrupts a startup script, stylesheet, API page and Settings menu. Each can reload at its original address. Missing illustrations leave navigation and the page usable. |
| `phone-layout.mjs` | On a fresh Core, checks first paint, setup actions, empty lists, the German server description, keyboard focus and the retry label. Run `node e2e/phone-layout.mjs <core> [out dir] [chromium\|webkit]` against the test admin. The check sets the account language back to English. |
| `route-sweep.mjs` | Every route in `packages/web/src/routes.tsx` and every tab in the first page tab list. Writes a report and a screenshot per view and theme (seed: `route-sweep-seed.mjs`). |
| `csp-sockets.mjs` | The Content-Security-Policy's `connect-src 'self'` in real browsers: in Chromium and WebKit, over http and behind a TLS proxy the script starts itself, the page opens its live socket to its own origin with frames both ways, a terminal on a server prints what was typed into it, and the console holds no error. Start Core with `VIGIL_ALLOWED_ORIGINS=https://127.0.0.1:18443` for the TLS half (`--no-tls` leaves it out). |
| `security-keys.mjs` | Security keys beside passkeys with Chromium's virtual authenticator (no hardware): a U2F key added with **Add a security key**, used as the second step after the password and as a proof in place of the password; a CTAP2 key added with **Add a passkey**, signing in on its own; the security policy's three choices of what counts (who passes, who gets the setup screen and what it offers, what the policy page says before a save); the same choice held at sign-in for someone with an authenticator app, a security key and a synced passkey (the page asks for the code or for the key, Core refuses a right code where the key is asked and leaves a synced passkey out of what it offers the browser, a recovery code signs in once, the policy page says how many people will need their key); break-glass for that person as an admin: the password and the key together where the policy asks for the key (no code field, a right code and a recovery code refused), the password with a code or a touch under any second step. Core on `http://localhost:<port>` with `VIGIL_PUBLIC_URL` the same; it makes and removes its own four people, group and policy. |
| `look.mjs` | frames of any pages in a language, a theme and a width, with their console errors and failed requests (`node e2e/look.mjs <base> <out dir> <lang> <theme> <width> <path>…`); a name ending in `.jpg` writes a docs screenshot |
| `colour-swap.mjs` | the colour pair changed from the account menu's swatches, a beat apart and quickly, at the widths and themes given (default 1440 and 2560, dark and light; `--dpr 2` a Retina screen): every press plays its change (on a dev server too), the previous view stays in sight around the circle mid-way, a press while a change plays leaves the menu open; it says each change's wait, worst frame gap and late frames, from the page's frames and Etro's transition marks, and puts the account's colour back after (`node e2e/colour-swap.mjs <base> [<widths>] [<themes>] [--dpr <n>] [--trace <dir>]`) |
| `scene-check.mjs` | every page's header wears its place's scene (`components/Scene.tsx`): the right one, aria-hidden, played once and at rest; the header drawn before the scenes' chunk comes and nothing in it moved when it did; under Reduce motion it lands at once; no console error. `--shots <dir>` takes each header mid-way through its play and at rest, light and dark, at `--widths` (390, 1440 and 2560) (`node e2e/scene-check.mjs <core> [--shots <dir>] [--lang de]`) |
| `load-film.mjs` | a fresh load of each page it is given, filmed frame by frame (default: the Dashboard, Apps, Servers, the first running app's page, Settings › Users and Activity; seed: `motion-seed.mjs`): when the window, the page's header and its data are first drawn, and how many frames showed the window with the page's pane still empty; warm (the service worker and cache hold the app) unless `--cold`, `--waterfall` says what each load waited for, `--json <file>` keeps runs to compare two builds (`node e2e/load-film.mjs <core> [--runs 5] [--cold] [--frames <dir>] [--pages /,/apps]`) |
| `sign-in-shots.mjs` | the sign-in page in every state it has, in English and German, light and dark, at 390, 1440 and 2560 (`--states`, `--widths`, `--themes`, `--langs` narrow it): plain, with providers and a passkey, sign-up, a fresh install's first account and first password, the second step (code, a refused code, a recovery code, a passkey), a new password, an invitation (with a password, through a provider only, over), an account that waits, the one provider it goes to by itself, providers alone, no way in, a provider's refusal, a refusal, the lock after too many tries, the button at work and its welcome, a logo and title of Core's own, the two-step setup a policy asks for, two other colour pairs and Reduce motion. What Core cannot show by itself is stubbed in the browser, never a wrong password sent to it (its lockout is shared); then signs in for real through the page and the window opens, no console errors (`node e2e/sign-in-shots.mjs <base> [<out dir>]`) |
| `float-check.mjs` | text or a control far from what it belongs to, on the pages you name (`node e2e/float-check.mjs <base> <path…>`) |

## By area

Each drives its pages' functions against a Core of your own, in English and German, light and dark, at 390, 1440 and
1920 unless its header says otherwise, with no console error and no failed request; what it makes carries its prefix
and is removed again. The header of each says how to start its Core.

| Script | What it checks |
|---|---|
| `dashboard.mjs` | the Dashboard (`dashboard-home.mjs`, seeded `dash-*` and a fresh Core's first look), Your account (`dashboard-account.mjs`: the name, the password, two-step codes, passkeys, linked identities, API keys, theme, sky, colour and language, a Sign-in section's address, sessions) and the API reference (`dashboard-api.mjs`), one after the other (`VIGIL_DATA_DIR=<core's data folder> node e2e/dashboard.mjs <core> <empty core> [<out dir>]`) |
| `apps.mjs` | the Apps list and an app's page: the row's morph, every tab, Deploy turning Running over the socket, Stop asking first (`node e2e/apps.mjs <base> <app name>`) |
| `app-moved.mjs` | an app moved to another server: the card that says where its old copy still runs, in both languages, themes and three widths, and Take it down there (`node e2e/app-moved.mjs <base> [out dir]`) |
| `flows.mjs` | the flows area: runs `flows-apps.mjs`, `flows-builds.mjs` and `flows-sandboxes.mjs` one after the other against one Core (with the stand-in msb), each with its frames in a folder of its own; fails when any of them fails (`node e2e/flows.mjs <core> [<out dir>]`) |
| `creation-previews.mjs` | `node e2e/creation-previews.mjs --both` checks saved rollback triggers, deployment choices with signed test pushes and exact image tags using loopback Git and GitHub fixtures. |
| `operational-status.mjs` | `node e2e/operational-status.mjs --both` checks effective protection, failed reads, recovery, Dashboard scope and alert paging. |
| `operational-coverage.mjs` | `node e2e/operational-coverage.mjs --both` checks missing and quiet servers, service links before and after inventory arrives, and controls WebSocket frames for interrupted logs and Docker events. |
| `access-decisions.mjs` | `node e2e/access-decisions.mjs --both` checks access reviews, command results, approvals and recovery guidance. Build the docs first for the signed-out link. |
| `onboarding.mjs` | `node e2e/onboarding.mjs --both` checks setup, host eligibility, saving an app offline, reconnection and first deployment. Uses the disposable Docker daemon and `traefik/whoami:v1.11`. |
| `run-live.mjs` | `node e2e/run-live.mjs --both` opens a run's page as it starts, midway and across a broken connection: every line once. A run that Core's stop cut off shows no step still running. Uses a temporary Core without an agent. |
| `activity-search.mjs` | `node e2e/activity-search.mjs --both` searches beyond the most recent 60 records on desktop and phone, including tied timestamps, retry, filters, reload and translated operations. Uses a temporary Core without an agent. |
| `app-creation.mjs` | `node e2e/app-creation.mjs --both` starts a temporary Core on the test Docker server. Checks keyboard source changes, draft confirmation, invalid variables, storage and retry in Compose and image forms, then a restricted member’s review. No deployment. |
| `new-secret.mjs` | `node e2e/new-secret.mjs --both` uses a temporary Core without an agent. Checks narrow layouts, mixed save outcomes, selective retry and discarding a draft in English and German. |
| `two-step-empty.mjs` | `node e2e/two-step-empty.mjs --both` uses a temporary Core without an agent. Submits the second step with no code and a short one: each is said under the field and never sent to Core |
| `flows-apps.mjs` | Deploy an app: every source of `/apps/new` and the image form; an app written here, one from a template, one from a git repository on loopback and one from an image created and deployed, each deploy followed to done before the app's page opens; the summary's rows open their steps, a taken name reopens its step, a refusal in Core's words, leaving asks first once something was entered (`--docs` retakes its docs screenshots) |
| `flows-builds.mjs` | Builds: the list and its link to Settings › Build machines, New build from a repository on a git host of its own (loopback) to its first build and page, Build pressed on the page with the state following over the socket, every tab, a Settings save, a refused commit in Core's words |
| `flows-sandboxes.mjs` | Sandboxes (the stand-in msb): the list, New sandbox to its page, a command in Run with its output, the logs, the terminal typed into, Stop (asks first), Start and Restart, Inspect, a setting saved, a View-only person, every tab |
| `fleet-seed.mjs` | what the fleet checks open, every name `fleet-` (or the prefix given): two compose apps, a container no app owns, a swarm with a stack of two services, a config and a secret, a kept terminal session; `--down` removes it, the db app's named volume and the prefix's networks and volumes on the dind too |
| `fleet.mjs` | the Containers list's filter, search and row morph, a container's five tabs, a command typed in its shell, Stop asking first and the state turning over the socket, a service's Shell tab, Terminals (New terminal into a container, its one-line page, typing, Close session asking first); then `fleet-swarm.mjs` |
| `fleet-swarm.mjs` | the Swarms list and a swarm's page: the row's morph, the seven tabs, a node's menu and inspect, the services grouped by stack with a service's tasks and logs, the join command, a maintenance window added and discarded, a `fleet-sw-*` config made, rotated and removed |
| `servers.mjs` | the Servers list and a server's page (`local`): the header's facts and Clean up (asked first, never confirmed on the shared Docker), the Overview, every tab, a Settings save; `--all` then runs `servers-docker.mjs` (Images and Networks), `servers-volumes.mjs` (a volume's files, backups and restores, backup rules, S3) and `servers-new.mjs` (Connect a server, outbound and inbound) |
| `automate-seed.mjs`, `automate.mjs` | Workflows and their Schedules tab, a workflow's Run, Run with inputs, the Steps editor, Triggers, Settings, New workflow; Blueprints, New blueprint, a change's diff, the export sheet (`--docs` retakes their docs screenshots) |
| `security-approvals.mjs` | Approvals: the requests and their views, approve, reject and withdraw in two windows at once, who may act, protected apps and environments, break-glass started (Start says what it still waits for) and ended; for an admin with a password and an authenticator app, the dialog asks for both together, Core refuses the password alone, and the two together start it |
| `security-audit.mjs` | the audit log: the filters, an event's sheet, the exports, new events while you read, forwarding to a webhook of its own, retention, Verify chain, someone who may not read it and an auditor who may |
| `security-secrets.mjs` | the Secrets matrix, reveal, New secret, Import, Export, Move, Delete, New environment, the Syncs tab for admins, someone who may only use secrets (names, never a value; Core refuses them a reveal); `--throwaway` (on `ci-sync-seed.mjs`'s own Core) the secrets password and the Syncs tab against a fake GitHub |
| `security-secret-pages.mjs` | a secret's page (reveal, Set value, a server's own value, Share, Rotate now, History's compare and roll back, Settings, Move) and an environment's page (snapshots, Changes, Access, Settings, Rotate data key), a protected change approved by a second admin |
| `tailscale-check.mjs` | On a fresh Core, checks the private agent command and the Compose draft in both languages. Uses a configured sidecar address without joining a tailnet. Set `SHOTS` to an output folder to capture the dialogs. |
| `secret-share-check.mjs` | the sender's side (browser encryption for one-view messages and saved secrets, unused and revoked links, expiry limits) and the recipient's page with what it is held to: the key in no request, console line, storage, history state or title and gone from the address once the link is spent; no request to another host; nothing asked of Core until the button, then once; a value drawn as text; no policy violation; an installed app's service worker out of the way; every state (ready, shown with Copy and Clear value, used, taken back, a key missing, no Web Crypto, sign in first, no answer, too many tries). Starts a temporary Core on a free loopback port after the web build. Pass a port to select one. |
| `account-keys-seed.mjs` | a passkey and a security key on the admin account, made with Chromium's virtual authenticator, for the docs' screenshot of **Your account › Sign-in** (`--state <file>` keeps the session that can still sign in; `--clean` removes them) |
| `share-shots.mjs` | the share link's page in every state, in English and German, light and dark, at 320, 390, 1440 and 2560 (`--states`, `--widths`, `--themes`, `--langs` narrow it; `--webkit` for the other engine): ready, opening, shown (one line, several lines, copied), cleared, used, taken back, undecryptable, sign in first, too many tries, no answer, a key missing or wrong, no Web Crypto, JavaScript off. Core's real page; what Core would answer to the one view is stubbed in the browser, so no link is made or spent. With JavaScript off the notice is drawn in the light theme whatever the system's, since the theme is put on by a script. Fails on a console error, a request to another host, a policy violation or a page wider than its window (`node e2e/share-shots.mjs <base> [<out dir>]`) |
| `hand-over-shots.mjs` | the GitHub App hand-over (the page that posts the app's manifest to GitHub after **Create the GitHub App**) in English and German, light and dark, at 320, 390, 1440 and 2560, and with JavaScript off. Needs a Core with no GitHub App and the fixture account. GitHub is never reached: the form's request is read and stopped in the browser. Checks one post, to the address Core named, with the manifest Core made, no policy violation and no other host (`node e2e/hand-over-shots.mjs <base> [<out dir>]`) |
| `watch-seed.mjs`, `watch.mjs` | Activity (runs and changes, Docker events), a run's page, Alerts (open, history, channels), New channel and a channel's page (each part in `e2e/watch/`); seed with `VIGIL_WATCH_HOOK=http://127.0.0.1:18487/hook`, the receiver `watch.mjs` answers on while it runs, and with the seed's default prefix (`watch-`): the pages are checked by those names |
| `settings-people.mjs` | Settings' people and sign-in pages (Users, Groups and roles, Sign-in, Security policy, CI trust and the rest, each part in `e2e/settings-people/`; the super admin handover's dialog is opened and read for what it asks, the role is not handed on) against a Core started with `VIGIL_CI_AUDIENCE` (or `VIGIL_PUBLIC_URL`) set: with neither, Core saves no CI trust rule and the CI trust part fails (`node e2e/settings-people.mjs <core> [<out dir>] [<part>…]`) |
| `settings.mjs` | Settings' other pages against a Core (start it with `VIGIL_TEMPLATE_SOURCE_ALLOW=127.0.0.1:8493`): every route of the area in both languages and themes at 390, 1440 and 1920, then Git and registry accounts, Tags, Template sources (a stand-in served on loopback) and AI clients through their main flows, the language switched live, what someone who is not an admin sees, and every call the pages are for. `SETTINGS_SWEEP=0` leaves out the sweep, `SETTINGS_SHOTS=0` the frames |
| `settings-github.mjs` | Settings › GitHub App against a fake GitHub: entered by hand and removed, the manifest and install round trips, Refresh, what a push runs, deliveries arriving live, the public and cannot-reach notices, the language live, not an admin, Core not answering |
| `settings-core.mjs` | Settings › Core and Settings › Diagnostics against a Core with a stand-in release channel, an agent of its own and a server nothing answers (its header says how to start that Core): Check now, Upgrade agents and Upgrade Core asked first, the channel's failure, the default language, pre-releases, unsigned images asked first, the upkeep asked first, Check again, a dropped agent, someone who is not an admin |
| `settings-import.mjs` | Settings › Import against a Core: a stand-in source (Komodo, Portainer, Arcane) or compose folders, picked, connected, previewed with a choice changed, imported, handed over, the agent's command and the YAML (`SHOTS=1` frames each step) |
| `settings-backups.mjs` | Settings › Backups against a Core with a fresh data folder: back up now, a backup opened, Restore asked first and taken back, the key shown once, encryption off and on, a key added; `--s3` starts a stand-in S3 |
| `settings-machines.mjs` | Settings › Build machines and Onboarding keys: a machine added, tried, changed and removed; a key made and shown once with its command, turned off and on, used by an agent, deleted |

## Words and calls

| Script | What it checks |
|---|---|
| `i18n-leaks.mjs` | English left on German pages, on every route and tab (seed: `i18n-seed.mjs`; allowed tokens: `i18n-allow.txt`) |
| `perf-words-check.mjs` | no page asks for a word its download does not carry, in English and German, on a first load and from inside the app |
| `call-sweep.mjs` | the calls Core would refuse: every route and tab, the header's actions and their menus pressed, changes stubbed and checked against Core's params schema (seed: `motion-seed.mjs`, `i18n-seed.mjs`) |

## Features

| Script | What it checks |
|---|---|
| `cli-check.mjs` | the real `vigil` CLI against a real Core: profiles, lists, executions and more |
| `identity-flow.mjs` | signing in for real: a passkey and two-step codes set up on Your account, then the passkey alone, and the password with the passkey as the second step, on a virtual authenticator (Core on `http://localhost:<port>`) |
| `editor-check.mjs` | the code editor loads only the language each page shows (and the merge view and completions only where used), saves with ⌘S, searches, completes Vigil's client, marks `${{ secrets.… }}`, shows a volume's file read-only and a blueprint's change as a diff |
| `leaks-check.mjs` | leak findings on an app's Compose and Environment tabs, Turn it into a secret, and someone who may not create secrets |
| `pwa-check.mjs` via `npm run test:pwa` | Vigil as an installable app: the manifest, the service worker, offline, the update prompt, a push |
| `sandbox-check.mjs` | sandboxes against a server that runs microsandbox for real (KVM or Apple Silicon), or the stand-in msb |
| `upgrades-check.mjs` | Settings › Core, the servers list and a server's Agent upgrade, then an agent upgraded through the dialog (see [Upgrades](#upgrades); `UPGRADE=0` with a stand-in channel checks the pages only) |
| `image-check.mjs`, `podman-check.mjs` | the shipped image on Docker, and on Podman (see [The image](#the-image) and [Podman](#podman)) |
| `approvals-shots.mjs`, `ldap-shots.mjs`, `sso-shots.mjs` | frames of approvals, directory sign-in and sign-in providers, each seeded against stand-ins. `approvals-shots.mjs`: the requests, a request and its approve dialog, a protected app's and environment's Protection, break-glass's dialog and its band over a page, in `LANG_UI` en or de, at 390 to 2560 (`--down` removes its `apv-` seed). `ldap-shots.mjs`: Directory sign-in set up against `packages/core/test/fake-ldap.ts`, Test, alice signing in on the form into the mapped groups, her Sign-in tab with no Unlink, a wrong password; exits 1 on a failed check. `sso-shots.mjs`: Settings › Sign-in empty and with providers, their dialogs, Users' Waiting for approval, Your account's providers, the sign-in page with providers, on a fresh Core |

## Performance

`perf-seed.mjs` fills a store (11 servers, about 400 resources, 20,000 runs, 14 days of stats), then `perf-core.mjs`
measures Core's hot reads, rest and fan-out on it, `perf-agent.mjs` an agent's Docker calls at rest, `perf-web.mjs` the
first load on Fast 3G in Chromium and WebKit, and `perf-rest.mjs` the web app at rest and over a long session. They
print numbers; CI holds only the download budget (`scripts/bundle-budget.mjs`). The seed's agents outlive it (`perf-core`
connects to them): `node e2e/perf-seed.mjs stop` stops them afterwards, each by the pid it wrote.

## Seeds

| File | What it makes |
|---|---|
| `motion-seed.mjs` | apps, workflows with runs and a notification channel to look at (prefix `rm-`; `--clean` removes it); also the docs' screenshots' seed (`doc-`) |
| `i18n-seed.mjs` | alerts and failed runs for `i18n-leaks.mjs` (prefix `ral-`; `--down` removes it) |
| `secrets-seed.mjs` | secret environments, folders, values, two apps that use them and a member with Use only (prefix `secui-`) |
| `people-seed.mjs` | on top of `secrets-seed.mjs`: a server that is away, more apps, a blueprint from a git host on loopback, five people, two groups, the security policy, two audit sinks and sessions from other browsers (prefix `people-`) |
| `ci-sync-seed.mjs` | a fake GitHub and a Core of its own that trusts it: CI trust rules and a secret sync in every state |
| `route-sweep-seed.mjs` | what the route sweep opens behind every `:id` of the route table (prefix `rs-`) |
| `automate-seed.mjs`, `fleet-seed.mjs`, `watch-seed.mjs` | what `automate.mjs`, `fleet.mjs` and `watch.mjs` open |
| `account-keys-seed.mjs` | a passkey and a security key on the admin account (see above) |

## Helpers

| File | What |
|---|---|
| `api.mjs` | a small client for the API (`vigil(base, user, password)`) |
| `first-admin.mjs` | signs in as a fresh Core's first admin |
| `sign-in-form.mjs` | signing in through the sign-in page by its hooks (`signInPage`, `sendSignIn`; the window is `WINDOW`) |
| `stub-changes.mjs` | answers every write and execution in the browser, so a script leaves the Core as it was |
| `seeded-routes.mjs` | every page of the app with ids read from a seeded Core, for `call-sweep.mjs`, `i18n-leaks.mjs`, `perf-words-check.mjs` and `float-check.mjs` |
| `leak-words.mjs` | English left on a German page, as a check a page's own script calls |
| `route-fixture.mjs`, `route-traffic.mjs`, `route-menus.mjs`, `route-clip.mjs` | the route sweep's parts: its temporary Core and seed, the requests each view made, the page's menus opened and closed, and text a page cuts off with nothing to say so |
| `browser-core.mjs` | a fresh Core per browser engine, for the checks that change instance-wide settings |
| `preview-docker.mjs` | the Docker host a fixture uses against an existing Core (`VIGIL_TEST_DOCKER_HOST`, else `DOCKER_HOST`) |
| `activity-status.mjs`, `alert-destinations.mjs`, `alert-history.mjs`, `api-reference.mjs`, `audit-refresh.mjs`, `edit-forms.mjs`, `failed-reads.mjs`, `form-access.mjs`, `header-tabs.mjs`, `search.mjs`, `secret-environments.mjs`, `selection.mjs`, `server-load.mjs`, `settings-grants.mjs`, `shortcuts.mjs`, `sidebar-width.mjs`, `table-refresh.mjs`, `template-choice.mjs`, `view-loading.mjs`, `view-only.mjs` | the parts of `release-check.mjs`, one area each |
| `reach-standin.mjs` | a local stand-in for Diagnostics' reach probe |
| `suite-env.sh`, `vite-static.config.mjs` | a fresh Core and a Vite without hot reload for one suite (`suite-env.sh` needs zsh) |

## Upgrades

`upgrades-check.mjs` needs a release channel with a newer agent than the server's:

1. Make two signed releases into the local registry: `npm run release:local -- 1.0.1-local`, then `-- 1.0.2-local`
   ([Contributing › Releasing](../docs/site/prologue/contributing.md#releasing)).
2. Run the older agent on the sandboxed Docker:
   `docker -H tcp://127.0.0.1:23750 run -d --name e2es-agent-older -p 9588:8461 -v /var/run/docker.sock:/var/run/docker.sock -v e2es-agent-keys:/etc/vigil -e VIGIL_TRUST_FIRST_CORE=1 localhost:9389/vigil-agent:1.0.1-local`
3. Start a Core from the checkout with `VIGIL_UPDATE_REGISTRY=<the sandboxed Docker's address>:9389` and
   `VIGIL_UPDATE_PULL_REGISTRY=localhost:9389`, add the server (`ws://<that address>:9588`) and press **Check now**.
4. `node e2e/upgrades-check.mjs <core> e2e/.artifacts/upgrades <server name>` (`UPGRADE=0` skips the real upgrade).

## The image

`image-check.mjs` runs inside the Core image, against the Docker it manages:

```sh
docker -H tcp://127.0.0.1:23750 build --target core -t e2es-vigil-core:test .
docker -H tcp://127.0.0.1:23750 run -d --name e2es-vigil -v /var/run/docker.sock:/var/run/docker.sock \
  -v /var/lib/vigil-e2es:/var/lib/vigil-e2es -e VIGIL_DATA_DIR=/var/lib/vigil-e2es \
  -v /proc:/host/proc:ro -e VIGIL_PROC_DIR=/host/proc \
  -e VIGIL_INIT_ADMIN_USERNAME=admin -e VIGIL_INIT_ADMIN_PASSWORD=image-test-pw e2es-vigil-core:test
docker -H tcp://127.0.0.1:23750 cp e2e/image-check.mjs e2es-vigil:/tmp/image-check.mjs
docker -H tcp://127.0.0.1:23750 exec e2es-vigil node /tmp/image-check.mjs
```

## Podman

`podman-box/` builds a Podman host (Ubuntu 24.04, podman, the Docker CLI with compose, no Docker daemon) that runs
nested in the sandboxed Docker:

```sh
git archive --format=tar HEAD > e2e/podman-box/src.tar
docker -H tcp://127.0.0.1:23750 build -t e2es-podman-box:1 e2e/podman-box && rm e2e/podman-box/src.tar
docker -H tcp://127.0.0.1:23750 run -d --privileged --name e2es-podman -e VIGIL_DATA_DIR=/var/lib/vigil \
  -e VIGIL_INIT_ADMIN_USERNAME=admin -e VIGIL_INIT_ADMIN_PASSWORD=image-test-pw e2es-podman-box:1
docker -H tcp://127.0.0.1:23750 cp e2e/image-check.mjs e2es-podman:/tmp/
docker -H tcp://127.0.0.1:23750 cp e2e/podman-check.mjs e2es-podman:/tmp/
docker -H tcp://127.0.0.1:23750 exec e2es-podman node /tmp/image-check.mjs
docker -H tcp://127.0.0.1:23750 exec e2es-podman node /tmp/podman-check.mjs
```

Its `start.sh` hands cgroup v2's controllers down to the subtree, as `docker:dind` does; without that, a compose app's
container fails with "the requested cgroup controller 'pids' is not available". Remove what you made afterwards:
everything is named `e2es-…`.
