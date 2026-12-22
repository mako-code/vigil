# Vigil — how this codebase works

Vigil is a Docker deployment and management platform (the night watch over a fleet). `docs/FEATURES.md` is the
inventory of every execution, read, write, alert type and config field, with its status and test;
`node scripts/features.mjs` checks §1–§3 against this checkout's registry and fails on a registered call the tables lack
(`--add-missing` adds rows). The API names are stable. `docs/EVIDENCE.md` says what Vigil
does and how each claim is checked.

## Documentation changes with the code

The user documentation in `docs/site/` (Markdown, built into the docs site Core serves at `/docs`) covers the whole
application and is part of every change, never a follow-up:

- **Every change that a person could notice updates the docs in the same commit or branch**: a feature added, changed
  or removed; a setting, default, env var, permission, limit, error message, UI flow or page name; an API call, CLI
  command or MCP tool. Removed things leave the docs too (and get a line in the Release notes / Upgrade guide when
  they change behaviour for an existing install).
- **Generated references are regenerated, never hand-edited**: `npm run docs:gen` (API from the registry, CLI from its
  command table, config from `resources.ts` and the env, MCP tools), then `npm run docs:check` must pass (broken links,
  any registered call missing from the API reference). A branch is not done until it passes.
- Write as the docs do: plain words, second person, sentence case, a real example for every concept, the names the UI
  uses, no other product named as a comparison (one Vigil works with is named where it is used, such as GitHub or
  Tailscale; so are the importer's sources and the AI clients, below). Verify every claim against the code. Screenshots in the docs are retaken when the page
  they show changes.
- `docs/FEATURES.md` and `docs/EVIDENCE.md` (the internal inventory and evidence) stay current too; the user
  docs are in addition to them, not instead.

## Layout

| Path | What |
|---|---|
| `packages/shared` | the contract: zod config schemas (`resources.ts`), entities, the Core↔Agent protocol (`protocol.ts`), RPC, text helpers (interpolation, env, patterns), schedules (English/cron, maintenance windows), `EXECUTIONS` (every execution's meta). Node-only helpers in `src/node/` (keys, handshake). |
| `packages/core` | Core: SQLite store (`db.ts`), auth (`users.ts`, `auth-routes.ts`), permissions (`permissions.ts`), updates (`updates.ts`), resources (`resources.ts`), agent connections (`agents.ts`), monitor (`monitor.ts`), the API registry (`api.ts`), the HTTP/WS server (`server.ts`, `ws.ts`). Feature modules in `src/modules/*.ts`, registered in `modules/index.ts`. |
| `packages/web` | the UI: React 19 + Vite + Tailwind 4 on Etro's items (`src/etro`, installed as source by `scripts/etro.mjs` from Etro's registry, `etro.json` names them; the Etro Attribution License 1.0, not MIT). `docs/DESIGN_SYSTEM.md` is the system. The window `src/shell` (the Horizon logo `shell/VigilMark.tsx`), the page anatomy `src/components/page.tsx`, the router and its route table (`lib/router.tsx`, `src/routes.tsx`: `page(…)` makes each page a chunk), live socket (`lib/live.ts`), store on signals (`lib/store.ts`, `lib/signal.ts`), pages in `src/pages`, shared pieces in `src/components`, the night sky `components/sky`, Vigil's icons for its concepts `lib/icons.ts`, theme and colour pair `src/theme.ts`, Vigil's few styles `src/styles`. Core's own pages, outside the app (what a share link opens, the GitHub App hand-over), are documents and a build of their own (`share.html`, `github-app.html`, `src/own`, `vite.own.config.ts` → `dist/own-pages`; `npm run build -w web` makes them after the app): Etro's items and Vigil's words with none of the app's code, served by Core under a tighter policy (`own-pages.ts`). Core writes no HTML by hand: a new page of its own is a new document there. A new Etro item on one is named in `src/own/own.css` too. |
| `packages/cli` | the `vigil` CLI. |
| `packages/client` | `@vigil/client`: the TypeScript API client and the response decoder the CLI and the web app use. |
| `agent/` | the agent, one per server, in Go (module `github.com/mako-code/vigil/agent`, `cmd/vigil-agent`): protocol 4 as `docs/AGENT_PROTOCOL.md` writes it down. Docker over the Engine API (`internal/dockerx`), compose/buildx/git/msb through their CLIs (`internal/proc`), swarm, PTY terminals, host stats, volume backups and S3, microsandbox sandboxes (`internal/msb`). `internal/agent/handlers*.go` answer every method (`internal/protocol/methods.go`). Runs standalone (the image, or the one file) or as Core's own agent: Core starts it as a child on a private socket (`packages/core/src/local-agent.ts`). Replayed against golden vectors the TypeScript side makes (`scripts/agent-vectors.mts` → `agent/testdata/vectors.json`). `npm run agent:go` builds it to `agent/bin/vigil-agent` (`npm test` does first); `cd agent && go test ./... && go vet ./...`. |
| `e2e/` | end-to-end checks and screenshot scripts (Playwright Chromium + WebKit), run by hand; `e2e/README.md` says what each checks. |

## Running

```sh
# a sandboxed Docker for dev/tests (never touch the host's own containers in tests)
docker run -d --privileged --name vigil-dev-dind -p 127.0.0.1:23750:2375 -e DOCKER_TLS_CERTDIR= docker:29-dind --tls=false
# the e2e scripts sign in as admin / vigil-admin-pw: make that account at first boot (VIGIL_INIT_ADMIN_* skips the
# password policy, which refuses a password holding the username when a person chooses it)
DOCKER_HOST=tcp://127.0.0.1:23750 VIGIL_DATA_DIR=/tmp/vigil-dev VIGIL_PORT=8460 VIGIL_INIT_ADMIN_USERNAME=admin VIGIL_INIT_ADMIN_PASSWORD=vigil-admin-pw node packages/core/src/main.ts
npm run build -w web           # Core serves packages/web/dist
cd packages/web && npx vite    # dev server on :5480, proxies the API to $VIGIL_CORE (default :8460)
npx tsc -p packages/core && (cd packages/web && npx tsc --noEmit -p .) && (cd agent && go vet ./...)
node --test packages/*/test/*.test.ts   # npm test (builds the Go agent first)
node e2e/shell.mjs http://localhost:8460                    # the window: places, keys, command bar, drawer, theme and language live
node e2e/route-sweep.mjs http://localhost:8460                   # every route and tab in both themes: drawn, calls, refusals, console errors (seeds rs-)
node e2e/look.mjs http://localhost:8460 /tmp/look en dark 1920 /apps /servers   # frames of any page in a language, theme and width
node e2e/motion-seed.mjs http://localhost:8460 rm-                # apps, workflows and a channel to look at (--clean removes it)
node e2e/i18n-seed.mjs http://localhost:8460 admin vigil-admin-pw ral-   # alerts and failed runs for i18n-leaks (--down)
node e2e/i18n-leaks.mjs http://localhost:8460 /tmp/leaks.md      # English on German pages
node docs/site/scripts/app-shots.mjs http://localhost:8460       # the docs' screenshots → docs/site/public/shots (seed: motion-seed doc-)
node scripts/motion-lint.mjs                                     # motion on Etro's tokens only (npm run lint:motion)
node scripts/etro.mjs --check                                    # src/etro is what Etro's registry gives (add <item> installs one)
npm run lint:css               # fails on a CSS class selector no code names (scripts/css-unused.mjs)
npm run lint:exports           # fails on an export no other file imports (knip, knip.json)
npm run format                 # Prettier (.prettierrc.json; .prettierignore says what it skips and why; it also skips what a checkout's own .git/info/exclude names); format:check is a CI step
npm run ci                     # ci.yml's jobs on this machine, on a clean worktree of HEAD (--job checks|suite|go|images, --ref <rev>) → .reports/ci/<sha>.md
npm run release:local -- 1.0.1-local   # release.yml's images to a local registry in the dind, signed and verified (key: ~/.vigil-release/cosign)
npm run release:local -- 1.0.1 --registry host   # the same to this machine's own registry (vigil-registry, localhost:5000), a release channel a Vigil here can read
npm run registry:local -- status         # that registry: start|status|stop|delete <version> (docs/site/operations/private-release-channel.md)
node scripts/notices.mjs       # THIRD_PARTY_NOTICES.md from the lockfile, go.mod and the Dockerfile (--check: is it current)
```

**Stopping processes**: never `pkill`, `killall` or `kill $(lsof …)`/`pgrep` by a pattern, a name or a port (on macOS
everything after `pkill`'s first pattern is another pattern, so a flag such as `-U 501` matches any command line holding
it, and other people's programs die). Keep the PID of what you start (`node … & echo $! > /tmp/<yours>.pid`) and stop
only that PID, after checking its command line and cwd are yours. Never stop a process you did not start.

CI runs on GitHub (`.github/workflows/ci.yml`, pull requests and pushes to `main`; `release.yml` on a pushed tag). `npm run ci`
(scripts/ci-local.mjs) runs CI against the dind above. The native AMD64 and ARM64 Compose gates and Cosign installer run only on disposable GitHub hosts. When ci.yml changes,
change the runner's step table with it (`npm run ci -- --check`, also a step of ci.yml, fails until they agree).

**Commits**: small and single-purpose, `type(scope): subject`, a plain-English body that says what changed for a person
using Vigil. No AI attribution of any kind: no `Co-Authored-By` trailer for a model, no session links, no "Generated
with" footer, in commits, pull requests or issues.

**Licences**: Vigil is MIT (`LICENSE`). Etro's files in `packages/web/src/etro` are under the Etro Attribution License 1.0
(`packages/web/src/etro/LICENSE`): they keep their notice, and the app keeps its "Built with Etro" credit (the account menu,
the sign-in page, Settings › Core). A new or moved dependency, a moved pin in the
Dockerfile, or an Etro item added, regenerates `THIRD_PARTY_NOTICES.md` (`node scripts/notices.mjs`) in the same change.

TypeScript runs natively in Node 26 (type stripping): **only erasable syntax** — no enums, no parameter
properties (`constructor(private x)`), no namespaces; imports use `.ts` extensions. One React copy (19.3.1: the web
app's, and the root `overrides` pin the docs site's search to it); never add another.

## Core conventions

- A call is registered with `read(name, fn)`, `write(name, fn)`, `execute(name, fn, {target?})` from `api.ts`, in a
  module's `registerX()` function. Names are stable API names. Every write records a run in Activity (`recordWrite`, updates.ts); every
  execution gets one automatically, its `Run` as `ctx.update`: stream agent output into it with
  `const mark = ctx.update.mark(); const r = await agent(id).call(m, p, { onEvent: ctx.update.onStream, timeout: 0, signal: ctx.signal }); ctx.update.settle(mark, r.logs)`.
  The web's calls are typed from the registry: `npm run api:calls` writes `packages/shared/src/api-calls.ts` (CI
  checks it is current), so `read`/`write`/`execute` in `lib/api.ts` fail the typecheck on a name Core does not
  register or a param of the wrong type. A handler the reference cannot read (one registered in a loop, or a named
  function) states its params with `type` in its registration.
- Permissions: None/View/Operate/Manage plus specific Terminal/Attach/Inspect/Logs/Processes; no level
  implies a specific; apps inherit specifics from their server or swarm, a sandbox from the server it runs on. Check with
  `require_(user, target, level, specific?)`. Executions are checked by `startExecution` from `EXECUTIONS` meta.
- Secrets never leave Core interpolated: store and return pre-interpolation text; redact resolved output with the
  `Interpolator`'s `redactList()`. Tokens of git/registry accounts are never sent to the browser.
- A resource type's live state and list facts come from `defineResourceType(type, { state, listInfo, ... })`.
- Tests that need Docker use the dind at `tcp://127.0.0.1:23750` and their own compose project names. A test's Core
  listens on a free port (`startCore({})`, helpers.ts `testPort`), never a fixed one; names on the shared dind that two
  runs could both make carry the run's tag (`RUN` from `test/dind.ts`), and a file sweeps only its own prefix. Swarm
  apps in tests use `verify_s: SWARM_VERIFY_S` (dind.ts).
- The GitHub App (`modules/github-app.ts`): its key and secrets are sealed with `vault.ts` (`seal`/`open`) and never
  returned. A GitSource with no account whose repository an installation covers carries a `github_app` mark
  (`secrets.ts` gitSource); `RpcPeer.prepare` swaps it for an installation token as the spec leaves Core. Never put a
  token in a URL or a log: `addLogScrubber` (updates.ts) takes them out of every run. Pushes and releases from the
  app go through `webhooks.ts` `runHook` with a `GitEvent`, the same path as every signed webhook. Its tests run
  against `packages/core/test/fake-github.ts` (set `VIGIL_GITHUB_URL` and `VIGIL_GITHUB_API_URL`); never the real GitHub.
- Sandboxes (`modules/sandboxes.ts`, `shared/src/sandbox.ts`): msb's JSON is parsed by pure, tested functions in
  `agent/internal/msb/parse.go`; tests use the stand-in `packages/core/test/fake-msb.ts` (`VIGIL_MSB_BIN`, `VIGIL_MSB_HYPERVISOR=assume`),
  never a real msb. On a real host, touch only sandboxes your test made (name them `vigil-test-*`).
- An execution that needs more than Operate on its target says so in its `EXECUTIONS` meta (`level: 'Manage'`);
  `startExecution` checks it before the run starts. Any address Core or an agent fetches goes through `guardHost`
  (Core's `probe.ts`, the agent's `internal/probe` `GuardHost`); `{ publicOnly: true }` also refuses private and loopback addresses (for someone else's URLs).
- Tests never pull from Docker Hub (anonymous pulls are rate limited): every Hub image the suite runs is listed in
  `packages/core/test/images.ts` (`IMAGES`; `NAMED_ONLY` for one a test only names), which `npm test` pulls into the
  dind first when missing (`pretest`); the suite runs with `VIGIL_PULL_POLICY=missing`, so a deploy uses the dind's
  copy. A new Hub image in a test goes on that list (`images.test.ts` fails otherwise); a test that needs one there
  calls `ensure(image)` from it, never `docker pull`, and never removes one. A test about pulling itself pushes to a
  registry of its own on the dind (registry:2 on a port the dind picks or `runPort`) and sets the policy it tests
  (`VIGIL_PULL_POLICY` in the env of the Core or agent it starts: `env: { VIGIL_PULL_POLICY: 'always' }` on `startCore`). A test that makes a
  network removes it (`compose down` for its projects, `network rm` for its own): `scripts/dind-networks.mjs` stops the
  suite job when the dind holds more than 25.
- The audit log (`audit.ts`) is the security record, apart from Activity: `audit({ action, actor, target, details })` with
  a name from `packages/shared/src/audit.ts` (`AUDIT_ACTIONS`; a `reserved` name is taken by the feature that will write
  it, never a new one beside it) and `details` from `AUDIT_DETAIL_FIELDS` only: names and counts, never a value. Every
  `recordWrite` is decided in `audit-map.ts` (`AUDIT_MIRROR`, `AUDIT_DIRECT` or `NOT_SECURITY`; `audit.test.ts` fails
  otherwise). A session is a row (`users.ts`): end one with `revokeSession`/`revokeSessionsOf`, never by a flag on the user.
- The security policy (`policy.ts`, one record; Settings › Security policy) is read with `securityPolicy()` where a
  decision is made, never copied: a save applies at once. A request's user comes from `userFromSession(token, { ip })`
  or `userFromApiKey(key, secret, ip)`: always pass the address (`clientIp(c)`; without one an admin is outside the
  policy's admin networks, and a key outside its own). A session that may only enrol a second factor is nobody unless
  the route says `restricted: true` (who-am-I, enrolling, signing out: nothing else). Wrong tries are counted with
  `lockout.ts` (`throttle`, `failed`, `passed`; in the database), never in a Map (the two exceptions are the per-address
  limit on unsigned webhook requests in `webhooks.ts` and the per-address limit on requests for a share link's one
  view in `modules/secret-shares.ts`, counted before the id is read, an id being 128 random bits: flood protection,
  where a database write per try would be the flood). A new password goes through
  `checkNewPassword(pw, { username })`.
- Turning an account off is `deactivateUser` (`lifecycle.ts`), whoever asks (an admin, SCIM): never `enabled = false`
  by hand. What must end with a person registers with `onDeactivated`. The super admin and the last enabled admin stay
  (`mustStay`). Roles are bound, never copied (`roles.ts`: `bindRole`; `personPermission` reads them at every check); a
  capability is asked with `hasCapability(user, 'audit.read')`. SCIM (`scim.ts`) provisions users only: nothing from a
  provider changes a group, a role or a permission.
- Tests need no network: git comes from `packages/core/test/git-http.ts` (a plain-http git host on loopback; never
  `execFileSync` git against it from the same process, it deadlocks), GitHub from `fake-github.ts` or a stand-in on
  `VIGIL_GITHUB_API_URL`. The dind is shared: a test of something that acts on a whole server (autoheal, scheduled
  scans) sets `VIGIL_CARE_ONLY=<its prefix>` so it only sees its own containers.

## UI conventions (the bar: a precise console in Etro's look, in its colour pair over the night sky — small purposeful motion, never loose)

**`docs/DESIGN_SYSTEM.md` is the system**: where each page lives, how it is laid out, and what draws it. The
short form:

- **Etro is the engine and the grammar.** React 19, Vite and Tailwind 4 on Etro's items, installed as source in
  `packages/web/src/etro` by `node scripts/etro.mjs add <item>` (`etro.json` lists them and names Etro's public registry; `--check` reads it over the network). Never
  edit a file under `src/etro`: a reinstall writes it again. Import items from `@/etro/ui/<item>`; an item that says
  English on its own is translated by `EtroLocaleProvider`. A `Button` or trigger that
  draws a link (`render={<A … />}`) says `nativeButton={false}` (Base UI warns otherwise). **Tokens only**: Tailwind on
  Etro's tokens (`bg-background`, `text-muted-foreground`, `border-border`, `text-ui`, `text-meta`, `text-title`,
  `rounded-md`, `--mark`, `--signal`), no hex, no raw colour, no raw duration or curve. Inter for words, Mona Sans for
  display, JetBrains Mono for what a machine reads; icons from `@/etro/ui/icons`, Vigil's concepts in `lib/icons.ts`.
- **Colour**: Etro's theme, light or dark (`theme.ts`, `vigil:theme`), and its colour pair (`--mark` chosen, `--signal`
  at work): seven vivid pairs, Current by default (`theme.ts` `PAIRS`, kept under `vigil:palette` and on the account),
  drawn more saturated by night (`styles/vivid-dark.css`). The pair is used sparingly: the view's one filled button,
  the current place, a chosen row or tab, focus, the first chart series. **A state shows its mark and its word**
  (`StateMark`): running and done green (Etro's healthy), work under way in `--signal`, amber wants the person, red
  failed; never colour a state yourself.
- **The window** (`src/shell`, Etro's `PageShell`): a sidebar with the Horizon logo (`shell/VigilMark.tsx`), search ⌘K
  and "Deploy an app", every place of `lib/places.ts` in its group with its count: Dashboard · Apps (Apps, Builds,
  Sandboxes) · Fleet (Servers, Containers, Swarms, Terminals) · Automate (Workflows, Blueprints) · Security (Secrets,
  Approvals, Audit log) · Watch (Activity, Alerts); Settings and the account at its foot (the account menu: theme,
  colour pair, language, Your account, shortcuts, the API reference, the docs, sign out, Etro's credit); inside
  Settings, Settings' own navigation instead. The top bar: crumbs (`shell/Crumbs.tsx`), the connection, Activity,
  alerts, the theme; the break-glass band under it while yours is open. The night sky (`components/sky`) in the
  pane's upper right. Under 840 px the sidebar is a drawer; on a phone, bottom tabs (Dashboard, Apps, Servers, Alerts,
  More). Keys: ⌘K the command bar (`shell/Omnibar.tsx`), G then a letter a place (`lib/go-keys.ts`), Shift+/ the
  shortcut sheet, ⌘⇧L the theme.
- **A page** (`components/page.tsx`): `Page kind` (`list`, `resource`, `flow`, `read`), the header first
  (`ResourceHeader` for a resource, `ListHeader` otherwise; it names the page for the tab, the crumbs and the top bar),
  tabs from `?tab=` (`useTab`, `setQuery`), then `Section` cards; `Columns` puts the work beside what it is (one under
  the other under 1080 px); an Overview leads with open alerts, five or six groups at most. Lists are
  `pages/ResourceList.tsx` (Etro's `DataTable` in a card, a filter bar, `BulkBar`, a row a real link that grows into
  its page); creation flows are `components/NewFlow.tsx` (`FlowPage`: the list's width, the steps beside "The new …",
  the last button names the outcome and is never disabled). **Every resource page gets** its header (morph target,
  `type`, state, chips, facts line, one filled button at most, then More), tabs, an Overview in `Columns`, a Settings
  tab from `ConfigForm` (one save bar, ⌘S, read-only for View) and a Runs tab (`RunBrowser`).
- **The morph target must never be replaced.** Draw `ResourceHeader` at once from the store's row (`useResource`'s
  `item`), with `morphKey` the id the list's row carries in `data-morph-key`; never inside something that waits for the
  full record. What loads goes below it.
- **Motion** is Etro's: its items move on their own, on its tokens (`--etro-dur-*`, `--etro-spring-*`), with their
  Reduce-motion forms. Vigil adds only a page's arrival (`data-page-part` 0, 1, 2), a tab body's rise (`TabBody`) and
  the row-to-header morph (a view transition, `lib/router.tsx`), all in `styles/motion.css`, each with its Reduce-motion
  form. Nothing moves at rest but a loader, a run's working mark and the night sky; never animate a log line or a live
  table's refresh. `scripts/motion-lint.mjs` (CI) fails on a duration or curve written out and on keyframes outside
  `styles/motion.css`.
- **Every word is a message, in English and German** (`docs/i18n/GLOSSARY.de.md`, glossary v2, is binding for the
  German: localized, not translated; DevOps and Vigil concepts stay English with the one article it gives each, never a
  coined German word such as "Flotte"; the everyday words every German app has, such as Einstellungen, are German; du,
  short, buttons are verbs, headings nouns, a refusal states its rule with muss/darf/kann). No literal a person reads in
  the source: `t('area.key', { n })` from `../i18n` (ICU: plurals, select; `<Msg k values>` when parts are elements),
  numbers, sizes, dates and durations through `fmt()`/`lib/format` (Intl; never `toFixed` or `toLocaleString` for what
  is shown), a resource type's name standing alone through `lib/kinds` (`kindName`, `kindNames`, `kindCount`), a run's
  or step's name through `opWords`/`stageWords`. **A sentence is never glued from parts** (glossary › Sätze mit
  Platzhaltern): a message that says a type takes the type code and selects on it, one branch per type with its
  article and case (`t('app.noNounWithThatId', { type })`, never `{ word: kindWord(type) }`;
  `node scripts/i18n/select.mjs de "{Kein} {N} mit dieser ID"` writes the select from the nouns in
  `@vigil/shared/i18n/nouns`); a count that takes a verb is a `plural` and the message takes the number, never a
  finished count; no verb or article in a key of its own; an op or stage name in a German sentence is quoted
  („„{opWords}“ fehlgeschlagen“). Core passes codes, never English words. New English goes into
  `packages/web/src/i18n/en/<area>.ts` (or `node scripts/i18n/add.mjs`), its German into `de/<area>.ts`
  (`show.mjs <area> --missing`, `put.mjs`; `both.mjs` does both at once), both in the same change; Core's refusals
  throw `new HttpError(400, { code: 'err.…', params })` with the English in `packages/shared/src/i18n/core/en.ts` and
  the German in `de.ts`; an alert's words are `alert.*` there. `node scripts/i18n-check.mjs` (a CI step) fails on a
  literal, a key in one language only, other values, an unused key, German that is the English word for word
  (allow-listed on purpose in `scripts/i18n/same.txt`), a select on a type, level, state or other code that is not
  whole in both languages when rendered for every member, a German article that does not fit its noun, an unquoted op
  name, a type's word handed in from code, and a match of the glossary's Never list that `scripts/i18n/baseline.txt`
  does not hold (the baseline only shrinks: fix a message, then `node scripts/i18n-check.mjs --shrink`;
  `packages/web/test/i18n-render.test.ts` shows each rule failing on a planted message); `node e2e/i18n-leaks.mjs
  <core>` reads every page in German for English left on it. Logs, names people give things, the API's descriptions,
  MCP text and the CLI stay English; so do the product's name and Etro's "Built with Etro" credit.
- **Copy**: sentence case, plain words, numbers over adjectives ("3 running, 1 failing"). Vigil's own words: no stock
  phrases ("needs you", "all quiet"), no raw API/enum names, never another product's name in the UI. Two exceptions,
  because a person has to pick by name: the importer names the tools it imports from (Portainer, Komodo, Arcane,
  Dockge…), in its UI, CLI and docs page; Settings › AI clients names the clients it writes a configuration for
  (Claude Code, Claude Desktop), and its docs page does too. Nowhere else.
- **Who may act**: an action the person may not take is hidden, never drawn disabled (`ExecButton` hides itself from
  Core's `EXECUTIONS` meta; `useLacksExecute`, `useCanChange` in `lib/access.ts`); one unavailable just now stays, with
  its reason: `<Why why={…}>` (`components/why.tsx`: `aria-disabled`, focusable, the reason on hover, focus and to a
  screen reader; never the native `disabled` for it). Stop and delete ask first (`useAsk`, `components/AskFirst.tsx`),
  with buttons that say what happens.
- **Effects**: an effect's arrow has a body in braces or returns a cleanup, never an expression (React calls what it
  returns: `scripts/effect-lint.mjs`, part of `npm run typecheck -w web`). A failed read is never "nothing there"
  (`useRead` gives `fault`; `FaultNotice`).
- The system's files (`src/etro`, `src/styles`, `theme.ts`, `public/boot.js`, `src/shell`, `components/page.tsx`,
  `components/sky`, `ConfigForm`, `run.tsx`, `AskFirst.tsx`, `StateMark.tsx`, `why.tsx`, `lib/router.tsx`,
  `lib/icons.ts`) change only as a system change (docs/DESIGN_SYSTEM.md › The system's files).
- Check visually: the area's script in `e2e/` (`e2e/README.md` lists them by area) (English and German, light and dark, 390, 1440 and 1920, no
  console error), `node e2e/look.mjs <base> <out> <lang> <theme> <width> <path…>` for any page, and
  `node e2e/route-sweep.mjs <base>` for every route; look at every frame. Look at 1920 too: Vigil is used on large
  displays.
