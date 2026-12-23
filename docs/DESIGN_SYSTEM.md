# Vigil's design system

Vigil is a console for a fleet of Docker hosts: people sit in it for hours and judge it by how precise it is. Its web
app (`packages/web`) is **React 19, Vite and Tailwind 4 on Etro's items**, in Etro's look, with Vigil's colour pair,
its Horizon logo and the night sky. This page is the system every page is built from: where each page lives, how it
is laid out, and the code that draws it.

The short form:

- **Etro is the engine and the grammar.** Its items are installed as source in `packages/web/src/etro` by
  `scripts/etro.mjs` (never edited by hand), and every page is built from them and from Vigil's few shared pieces in
  `src/components`. Etro's own look, with its colour pair drawn vivid.
- **Tokens only.** Tailwind on Etro's tokens (`bg-background`, `text-muted-foreground`, `border-border`, `text-ui`,
  `rounded-md`, `--mark`, `--etro-dur-*`): no hex, no raw colour, no raw duration or curve in a page.
- **A console's frame.** A sidebar with every place, the page under a top bar with where you are, the night sky in the
  pane's upper right. A page is its header, then sections as cards; lists are tables in cards; what belongs side by
  side does so.
- **The pair's colour is used sparingly**: the view's one filled button, the current place, a chosen row or tab, focus,
  the first chart series. A state shows its mark and its word, never colour alone.
- **Pages appear immediately.** Cards stay visible during navigation. Etro handles control motion and Vigil adds the row-to-header morph.
  Every motion has its Reduce-motion form.

## Who it is for

Three kinds of people use Vigil, by their roles and permission levels:

- **The operator**: a super admin or admin who runs Core and owns the fleet, often one person or a small team. Uses
  every page.
- **The developer**: a member with Operate on some apps, servers or sandboxes. Deploys, reads logs, opens a shell and
  sets variables, and sees only what their permissions allow.
- **The approver or auditor**: decides approval requests, reads the audit log and reviews who has access.

CI, the CLI and AI clients call the same API; they never use the interface, but their runs land in Activity and their
keys are managed in it. The jobs, most frequent and most urgent first:

| # | Job | Pages |
|---|---|---|
| 1 | See whether everything is OK and what wants me | Dashboard, Alerts, the top bar's alerts, Approvals |
| 2 | Find out why an app or container is failing, then fix it | App › Logs, Service, Container (Logs, Shell, Inspect, Processes), Docker events |
| 3 | Deploy or redeploy an app and watch it verify, or roll it back | Deploy an app, the app's header, Deploys, a run's page |
| 4 | Change an app's compose file, environment or secrets | App › Compose, Environment variables, Secrets |
| 5 | Look after servers: load, disk, cleanup, a shell, a new server | Servers, a server's tabs, Containers, Terminals, Connect a server |
| 6 | Set up automation and watch it run | Workflows, Blueprints, Builds, Sandboxes |
| 7 | Decide a request, check who did what | Approvals, Audit log, Activity |
| 8 | Administer Vigil: people, sign-in, policy, integrations, backups, upgrades | Settings, Your account |

Jobs 1 to 3 decide the layout: a change that makes them slower is wrong, even when it tidies up jobs 6 to 8.

## Etro's items (`src/etro`)

Items come from Etro's built registry as source, with what they build on, and `packages/web/etro.json` lists them:

```sh
node scripts/etro.mjs add <item> [<item>…]   # adds to etro.json and installs
npm install                                 # when the item brought a package
node scripts/etro.mjs --check               # every file under src/etro is what the registry gives
```

`--check` reads the registry `etro.json` names (Etro's public one) and fails when a file under `src/etro` is not what
it gives, saying so when the registry has moved to a newer Etro. To bring in one change of Etro's without the rest of what Etro's main has moved
to (a fix on a branch of Etro's), build that branch's registry and name it for just the items the change touches, in
`etro.json`'s `from` (`"from": { "icon": "<that branch's apps/www/public/r>" }`): those items are installed and checked
from there, every other item from `registry`. Take an item out of `from` once `registry` gives the same file.

`packages/web/etro.json` names Etro's public registry (`https://etro.mako-code.dev/r`) and the Etro version the items were
installed at. To work from a checkout of Etro instead, build its registry and pass `--registry <its apps/www/public/r>`
or set `ETRO_REGISTRY`. The installer keeps Etro's licence (the Etro Attribution License 1.0, `src/etro/LICENSE`, not
MIT) and the notice at the top of each file, and applies Vigil’s per-account sidebar width logic in
`scripts/etro-sidebar.mjs`. Regenerate the notices with `node scripts/notices.mjs` after an update.
Etro’s component messages follow the active language through `EtroLocaleProvider`. Prefer an item’s own props
for labels and placeholders. Edit the installer for local adaptations. Reinstallation replaces generated files.

Import an item from `@/etro/ui/<item>` (`Button`, `Card`, `DataTable`, `Dialog`, `AlertDialog`, `DropdownMenu`,
`Popover`, `Tabs`, `Select`, `Combobox`, `Switch`, `Checkbox`, `Input`, `PasswordInput`, `NumberField`, `Tooltip`,
`toast`, `EmptyState`, `StatusMark`, `PageHeader`, `StepForm`, `BulkBar`, the charts…;
`etro.json` lists every one installed). Etro's components are built on Base UI (`@base-ui/react`): a `Button`
or a trigger given a link to draw (`render={<A href="…" />}`) says so with `nativeButton={false}`.

## Colour

Etro's theme (`src/etro/etro.css`) draws both themes; a person picks light, dark or the system's (`theme.ts`
`themeChoice`, kept under `vigil:theme`; `public/boot.js` puts the `dark` class on `<html>` before the first paint).

**The colour pair.** Etro colours a view with a pair: what is chosen (`--mark`, with `--mark-foreground`, `--mark-wash`,
`--mark-line`, `--mark-edge`) and what is at work (`--signal`). Vigil offers seven of Etro's vivid pairs, each clearly
apart from the others (`theme.ts` `PAIRS`: Current, Fuchsia, Crimson, Jade, Reef, Azure, Cobalt), Current, Etro's
lavender at full strength, by default. The dark theme draws them more saturated (`styles/vivid-dark.css`, written by
`scripts/etro-dark-chroma.mjs`). The pair is chosen in the account menu or on Your account › Appearance, kept under
`vigil:palette` and on the account (`SetUserAppearance`, the newer wins), and uses Etro's relay
so a second swatch selection can interrupt the first. Reduce motion uses a short cross-fade.

Etro's tokens already put `--mark` on focus rings, the tab indicator, a chosen row, the current place's tint and the
first chart series. Vigil adds (`styles/app.css`): the view's one filled button wears it (`Button variant="default"`,
a split button, a flow's Continue), and so does the current place's icon in the sidebar.

### The colour pairs in the dark theme

What `scripts/etro-dark-chroma.mjs` draws (`node scripts/etro-dark-chroma.mjs` prints this table; Etro's own values in
brackets). L is the choice's lightness, tried from 0.76 up to Etro's own in steps of 0.005; chroma is in OKLCH; "what
stops the chroma" is the check the next step fails (a contrast row within 0.02 of its floor counts as failing), or the
gamut's edge.

| Pair | L (Etro's) | Why that L | Mark C sRGB / P3 (Etro's) | Signal C sRGB / P3 (Etro's) | What stops the chroma |
| --- | --- | --- | --- | --- | --- |
| Current | 0.760 (0.8) | the most sRGB chroma of L 0.760 to 0.800 (at 0.76: 0.139; at Etro's: 0.116) | 0.139 / 0.139 (0.116) | 0.137 / 0.183 (0.107) | sRGB: mark on mark-wash 4.49:1; P3: mark on mark-wash 4.49:1 |
| Fuchsia | 0.770 (0.8) | fails below 0.765 (at 0.760: mark on mark-wash 4.41:1); the most sRGB chroma of L 0.765 to 0.800 (at 0.76: fails; at Etro's: 0.155) | 0.181 / 0.181 (0.126) | 0.103 / 0.113 (0.103) | sRGB: touches 5.6 apart under colour blindness; P3: touches 5.6 apart under colour blindness |
| Crimson | 0.820 (0.83) | fails below 0.820 (at 0.815: mark 4.5 from destructive-text); the most sRGB chroma of L 0.820 to 0.830 (at 0.76: fails; at Etro's: 0.097) | 0.100 / 0.135 (0.097) | 0.140 / 0.188 (0.107) | sRGB: mark 5.0 from destructive-text; P3: the gamut |
| Jade | 0.810 (0.81) | the most sRGB chroma of L 0.760 to 0.810 (at 0.76: 0.147; at Etro's: 0.157) | 0.157 / 0.214 (0.076) | 0.126 / 0.139 (0.107) | sRGB: the gamut; P3: the gamut |
| Reef | 0.800 (0.8) | the most sRGB chroma of L 0.760 to 0.800 (at 0.76: 0.127; at Etro's: 0.129) | 0.129 / 0.129 (0.126) | 0.140 / 0.154 (0.107) | sRGB: touches 5.6 apart under colour blindness; P3: touches 5.6 apart under colour blindness |
| Azure | 0.800 (0.8) | fails below 0.800 (at 0.795: touches 5.5 apart under colour blindness); the most sRGB chroma of L 0.800 to 0.800 (at 0.76: fails; at Etro's: 0.135) | 0.136 / 0.147 (0.126) | 0.169 / 0.184 (0.107) | sRGB: the gamut; P3: the gamut |
| Cobalt | 0.815 (0.82) | fails below 0.815 (at 0.810: mark 5.0 from info-text); the most sRGB chroma of L 0.815 to 0.820 (at 0.76: fails; at Etro's: 0.089) | 0.092 / 0.101 (0.089) | 0.117 / 0.127 (0.107) | sRGB: the gamut; P3: the gamut |

**Grounds and inks** are Etro's: `--background`, `--card`, `--popover`, `--muted`, `--sidebar`; `--foreground` for
words, `--muted-foreground` for the quieter ones (column heads, counts, times, a row's second line); `--border` for
lines. Etro's theme holds every word at WCAG AA in both themes.

**States** (`components/StateMark.tsx`, Etro's `StatusMark`): a state always shows its mark and its word (`state.*`).
Running, live and done are at rest, green (Etro's `healthy` and `success`); what is under way
works in the pair's `--signal`; amber (`--warning`, `--warning-text`) wants the person; red (`--destructive`,
`--destructive-text`) failed. Never colour a state yourself: `<StateMark state type />`, `stateWord`, `markOf`.

## Type

Inter for words (`font-sans`), Mona Sans for display figures and the wordmark (`font-display`), JetBrains Mono for what
a machine reads: image refs, hosts, commits, ports, paths, logs (`font-mono`). Etro's scale, as Tailwind utilities:

| utility | use |
|---|---|
| `text-display` | a large figure, the Dashboard's numbers |
| `text-heading` | a page's title (Etro's `PageHeader` sets it) |
| `text-title` | a card's or section's heading |
| `text-body` | running text |
| `text-ui` | the interface's words: rows, buttons, fields, facts |
| `text-meta` | the quietest words: column heads, counts, times, a row's second line, hints |

Sentence case everywhere; numbers in tabular figures (`tabular-nums`).

## Shape, space, density

Etro's ladder: a 4 px grid (`--spacing`), 32 px controls, 13 px interface text, groups at least twice as far apart as
their parts. Corners from Etro's radius scale (`rounded-sm` … `rounded-2xl`). Table rows 40 px where a name has a second
line, 32 px for single-line technical tables (images, networks, processes, Docker events, the audit log). Lists,
tables, logs and terminals use the pane's full width; forms and text keep a readable measure. Look at every page at
1920 px: Vigil is used on large displays.

**Nothing is cut off without saying so.** A text that does not fit its cell ends in an ellipsis and says itself whole
in its `title` (and in the row's page or record, for a touch screen); `truncate` only draws its ellipsis on a block
that holds the text in its own lines, never on a flex or grid box. A table that fits its card has its columns' widths
(`table-fixed`, as Docker events does). A table that cannot fit (the secrets matrix, a column per environment) scrolls
sideways inside its card, keeps its name column in place (`sticky left-…`, with a layer above the other headings), and
wears `ScrollCue` (`components/Table.tsx`: every `Table` has it, and a `DataTable` is wrapped in it): a fade and an
arrow at each edge that has columns beyond it, since a scrollbar shows only while scrolling. A strip that scrolls
sideways by design says so in the source (`data-scrolls-sideways`, the folders' columns). `e2e/route-clip.mjs` finds
what breaks this on every view the route sweep opens, and lists what it leaves alone and why.

## The window (`src/shell`)

`shell/Shell.tsx` draws Etro's `PageShell`: the sidebar docked beside the page on a desktop (its seam drags it wider or
narrower), a drawer under 840 px, and on a phone (under 640 px) bottom tabs as well. The page lives in a node of its own
that moves into whichever slot the shell draws, so it keeps its state when the window crosses a width.

- **The sidebar** (`shell/Sidebar.tsx`): Core's logo or Vigil's fallback (`shell/Brand.tsx` and `shell/VigilMark.tsx`, the Horizon mark, the wordmark "vigil"
  with one bar in `--mark` across both i's, outlined from Mona Sans by `scripts/brand`, so it needs no font) with Core's
  version; search (⌘K) and "Deploy an app"; every place of `lib/places.ts` in its group with its count (amber when
  something there wants the person): Dashboard · Apps (Apps, Builds, Sandboxes) · Fleet (Servers, Containers, Swarms,
  Terminals) · Automate (Workflows, Blueprints) · Security (Secrets, Approvals, Audit log) · Watch (Activity, Alerts).
  The signed-in person's role determines which links appear (Audit log for admins and auditors). Counts and warnings
  update in place. Empty lists keep their links, and Settings loads its navigation alongside the destination.
  Short screens use smaller gaps between groups to preserve tap target sizes. A group's name folds its places (kept in this browser, `vigil:nav-folded`), and the current place's tint
  glides from row to row. Settings and the account sit at its foot. Inside Settings the sidebar shows Settings' own
  navigation instead, with "Back to Vigil" at its top (`shell/SettingsNav.tsx`): one vertical nav at a time. The
  current settings page's row is scrolled into sight when the page changes (to the nearest edge).
- **The account menu** (`shell/Account.tsx`): who is signed in and their role; the theme, the colour pair (a swatch in
  each pair's colour) and the language; Your account, Appearance, Keyboard shortcuts, the API reference, the
  documentation; Sign out; Etro's credit at its foot.
- **The top bar** (Etro's `TopBar`): the sidebar's button, the crumbs (`shell/Crumbs.tsx`: group / place / the page's
  own name, the group left out where it has the place's name, as "Watch / Alerts / Channels / rs-hook"; where the page
  sits, never the path you took; the last crumb is not a link; they keep to one line, the earliest giving way whole),
  the page's title once its header has
  scrolled away, the connection (its dot and word), Activity (a working mark while anything runs; what came since you
  last looked) and the open alerts, their count beside the bell inside its own button (`shell/Popovers.tsx`), the theme (Etro's `ThemeToggle`, its wash from the control).
  While your own break-glass window is open its band sits under the bar, over every page (`BreakGlassBanner`).
- **The command bar** (`shell/Omnibar.tsx`, Etro's `CommandBar`, ⌘K or Ctrl+K): the current page's actions,
  pins, create shortcuts and recent destinations appear before you type. A resource's More menu lets you pin it
  for this account in this browser. Pins and recent resources use their current names and disappear when they
  leave the visible list. Typing searches places, resources, actions and Settings; a tab that holds a topic of its own
  (Schedules, Docker events, notification channels, secret syncs, Appearance) is found by its name and opens that tab.
  Actions read as verb phrases ("Deploy rs-web", "Restart rs-web"), and on a resource's page its actions come first.
  Keep navigation available at View. Offer actions only when the person's level and the resource's state allow them.
  The Enter hint follows the highlighted command and distinguishes opening, running and requesting approval.
  The first container lookup loads the fleet once per opening.
- **Keys** (`lib/go-keys.ts`, the sheet in `shell/Dialogs.tsx`): G then a letter goes to a place (D Dashboard, A Apps,
  S Servers, C Containers, W Workflows, B Blueprints, K Secrets, V Activity, L Alerts, comma Settings); Shift+/ the
  shortcut sheet; ⌘⇧L the theme; ⌘\ the sidebar; ⌘S or Ctrl+S saves a form; Esc closes the topmost layer. In a field a
  letter is a letter.
- **A phone** (`shell/PhoneTabs.tsx`): bottom tabs Dashboard, Apps, Servers, Alerts and More (the drawer with every
  place); the lit tab pressed again takes its page back to the top.
- **Leaving with a draft** asks once, "Leave without saving?" (`LeaveGuard`, `lib/drafts`), Keep editing the safe
  answer.
- **A session that ends** asks for the sign-in over the window (`components/SignInOver.tsx`, `App.tsx`): the page under
  it waits with its drafts for the same person. The shell is keyed by the person, so another one gets a window anew. A
  provider opens beside it (`lib/sign-in-window.ts`), never in its place; signing in again anywhere in the browser lets
  the same person's other windows go on.
- **A slow answer** belongs to the choice it was asked for (`lib/turn.ts` `useTurn`): where a choice can change while its
  answer is on the way, a late one is dropped, never shown, downloaded or written under another.
- **A resource someone else deleted** keeps its open page, to read only: `DeletedNotice` in the shell's notice slot says
  who deleted it, offers what was typed to copy, and the way back to its list.

### Settings

Settings configures Vigil for everyone; what is a person's own (Your account, Appearance) is in the account menu. Its
pages, in five groups: **Overview** (To look at first, then Latest changes); **People** (Users, Groups and roles);
**Sign-in and security** (Sign-in with Directory sign-in, Security policy, Vulnerability policy, CI trust);
**Integrations** (GitHub App, Git and registry accounts, AI clients, Template sources); **System** (Core, Backups,
Import, Build machines, Tags, Onboarding keys, Diagnostics). Under 840 px the Overview is also the navigation. A setting
has one home, and a page that uses it links there: the Builds list to Build machines, Connect a server to Onboarding
keys, Deploy an app's template step to Template sources, its "Import from another tool" to Import. The command bar finds
every Settings page by its name.

### The night sky (`components/sky`)

Vigil's artistic moment: a quiet star chart turning in the pane's upper right, under the pages, and centred behind the
sign-in page. Decoration only (`aria-hidden`, no pointer events), no colour of its own (every value a mix of Etro's
tokens, `sky.css`). It turns once in six minutes, its three depths lean a few px from the pointer, a few stars breathe;
it withdraws behind a dense page (logs, a terminal, an editor); its loops sleep while the tab is hidden. Under Reduce
motion it holds still at its hour. A person turns it off and on on Your account › Appearance or from the command bar
(`theme.ts` `sky`, kept under `vigil:sky` in this browser); its code is a chunk of its own, fetched only while it is on.

### The Dashboard (`pages/Dashboard.tsx`, `pages/dashboard/`)

The watch: one glance answers "is everything OK, what wants me, what changed". The header says the health in numbers
("7 apps, 5 running · 2 servers, 1 unreachable · 5 open alerts"), with Deploy an app the one filled button; then the
key figures in one row (each exception word opens the list filtered to it); then `Columns`: open alerts, what changed,
the apps that want a look and the servers in the main column, beside the requests you may decide, what is ready to
apply, Secrets and Security (for those who may read the audit log) and setup's last steps. A fresh install gets the
setup checklist instead of the figures. The chosen tags (`?tags=`) narrow every section.

## The page (`components/page.tsx`)

```tsx
export function ThingPage({ id }: { id: string }) {
  const r = useResource('Thing', id);
  const tab = useTab(['overview', 'settings', 'runs']);
  return (
    <Page kind="resource">
      <ResourceHeader morphKey={id} type="Thing" title={r.item?.name ?? id} state={r.item?.state}
        facts={…} actions={…} tabs={[{ id: 'overview', label: t('…') }, …]} tab={tab}
        onTabChange={(x) => setQuery({ tab: x === 'overview' ? null : x })} />
      <TabBody tab={tab}>
        {tab === 'overview' ? <Columns main={<Section title={t('…')}>…</Section>} side={…} /> : null}
        {tab === 'settings' ? <ConfigForm … /> : null}
        {tab === 'runs' ? <RunBrowser target={{ type: 'Thing', id }} /> : null}
      </TabBody>
    </Page>
  );
}
```

- **`Page kind`**: `list`, `resource`, `flow` (a creation flow) or `read` (one column of text). Working pages use the
  whole width of the window.
- **The header first.** `ResourceHeader` (a resource: Etro's `PageHeader` with its type's icon tile, the title, its
  state's mark and word, chips, the facts line, the actions, the tabs) or `ListHeader` (a list or another page). The
  type's icon sits on the name's first line when a long name wraps; chips that draw nothing leave no gap before the
  facts. The chips and the facts share one meta line as two groups that each stay whole: the facts sit beside the
  chips when all of them fit there, else they take a line of their own, so one fact is never left alone under the
  chips; a facts group wider than its line wraps between its facts (a facts group that is a row of facts, a `flex` or
  `inline-flex` span, lends them to it). A fact that only repeats another (the swarm's answering manager when one
  server manages it) is left out, so a header keeps its siblings' height. Each
  names the page from its `title` (the browser tab, the crumbs and the top bar say it; `titleText` when the title is not
  plain text); a page without either calls `useTitle(name)` (`lib/title.ts`). A name comes from the data, never from
  the DOM.
- **The morph target is never replaced.** `ResourceHeader` carries `morphKey`, the id the list's row carries in
  `data-morph-key`: draw it at once from the store's row (`r.item`), never inside something that waits for the full
  record, or the row's flight has nowhere to land. What loads goes below it.
- **Actions**: one filled button at most (`variant="default"`), the rest `outline` or `ghost`, then More (⋯, a
  `DropdownMenu`), Delete and the other destructive items at its end, apart from the rest. A header's quieter actions
  fold into More on a narrow window, with their words.
- **Tabs** come from `?tab=` (`useTab`), written with `setQuery`; the first tab has none. Seven at most (a server that
  runs sandboxes has eight: its Sandboxes tab has no other home): Overview, the thing's own, Runs, Settings, one task per
  tab named in one or two words. A tab that does not apply is not drawn, never drawn disabled.
  On a phone the row scrolls sideways and fades toward the side with more.
- **Sections** are `Section` cards (a heading, a line, its actions, its body; `flush` for a table or a log). A
  flush body's last part takes the card's bottom corners, so a table or list drawn to the edge never paints over
  the card's rounded border. A section's actions sit beside its heading while the heading keeps half the header (at least 11rem); past that they
  take a row of their own under the heading and its line (a phone, German words, wide buttons), so a title is never
  squeezed to a word a line. In their row they wrap under each other when even that is too narrow: they are never
  wider than the card, which would push the whole pane sideways. A count or a quiet word in the actions sits on the
  title's line. A quiet action (a ghost button, or a link drawn as one) hangs its own padding outside the header's
  text edges (`data-card-actions`, `styles/app.css`): wrapped under the title, its words start where the title's do;
  beside it, they end at the header's edge. A `Section` with no body (no child that draws: a list of nulls is none) is
  its header alone: no rule under it, no empty body; a part that is not the body (a dialog it opens) is rendered
  outside the `Section`. Its head is `CardHead` (`components/page.tsx`), Etro's card header with a rule under it that
  runs edge to edge: **every horizontal rule inside a card runs edge to edge** (the head's rule, a table's rows, a form
  section's rows, a list's dividers), so one card never mixes an inset rule with full-width ones; a page's own card
  head (the API reference's call groups) is a `CardHead` too. A section's line keeps a readable measure (80ch) and
  breaks pretty (`text-pretty`): a long line wraps, and no line ends on one orphaned word. A flush body's first part gives up its own top rule (`border-t`) to the head's, so two rules never lie 1px
  apart. A flush body starts its words at the card's text inset (px-5, where the title starts): its table's first and
  last cells, a stacked table's rows and a self-padded filter bar strip take it from `styles/app.css` (`data-flush`),
  never per page; a page's own rows or blocks in a flush body pad `px-5`.
  `Columns` puts the work beside what it is (a main column and a side column, one under the other under 1080 px); an
  Overview leads with open alerts when there are any, five or six groups at most. `Facts` sets label beside value.
  `Mono` (`components/app-parts.tsx`) is a value in mono at its line's size (no size of its own, so one inside a mono
  line never compounds); a path, an address or a fingerprint breaks after `/` or `:` and at spaces (never inside a host name or after a hyphen when it fits), inside
  a part only when that part alone is wider than the line, and a copyable one's wrapped lines start at the text's
  edge. A code token in a sentence (`${{ secrets.NAME }}`, `RUN --mount=…`, a command) is a `Token` (the message's
  `<code>` tag): it moves to the next line whole and wraps inside itself only when it alone is wider than the line. A `Notice`'s icon sits on its words' first line
  (Etro's alert), however many lines they run to.
- **A grid that holds a page's or a tab's parts** names its one column `grid-cols-[minmax(0,1fr)]`: WebKit sizes an
  implicit column to its widest part's min-content even when each part says `min-w-0`, and a filter bar or a long
  name then pushes a phone's page sideways. A name in a header or a cell that is cut with `truncate` sits in a box
  that says `max-w-full`, or it is never cut and runs past its room instead.
- **Settings** is `ConfigForm` (`components/ConfigForm.tsx`): fields from the resource's config, one save bar (it floats
  at the page's foot, and the page keeps room for it), the draft kept across reads, ⌘S or Ctrl+S, read-only values for
  View. A section either has one save bar or holds switch rows that apply at once and say so in their row, never both.
  The save bar rests after the form it saves until the first edit, then docks at the scroll pane's foot (the shell's
  draft host) while there is a draft: it is never made sticky by a page. What was sent becomes the draft's base
  (`lib/draft-state`, through `saving()` in `lib/drafts`): words typed while a save is under way stay a draft with Save
  offered, and only a value someone else saved is a conflict ("Take the saved version", "Keep my version"). `hold` on
  the bar says why Save waits (a row with no name), as the field itself does. A `FormSection`'s head is a `Section`'s
  (`CardHead`: the same offsets, the same edge-to-edge rule); the hairlines between its rows run edge to edge too, as
  a table's rows do. A form section whose body draws nothing just now (a closed `Collapsible`'s content, which Etro
  unmounts) is its head alone, unruled (`data-form-body`, `styles/app.css`): the page passes nothing for it. A `FormRow` puts its label in the left third and its control in the right two. The label hyphenates in
  German alone (`:lang(de)`, a long compound); help text breaks at spaces in every language, a hyphen inside a name, a
  command or a placeholder would read as another one, and a token too long for the column breaks without one. Every
  control in the column stops at one cap, `max-w-2xl`, whatever the row's layout (a field, a select, a code editor, a
  block of fields; a page's own control needs no cap of its own), a narrower one (a switch) before it; `stack` gives
  each of its parts a line of its own, as wide as the cap. A `dependent` row steps its label in beside a rule while its control stays
  in the column with the others; stacked, under 700 px of card, the whole row steps in.
- **Runs** is `RunBrowser` (`components/RunBrowser.tsx`): the target's runs, a run's log opening under its row; a run
  that ends stays where it is.
- **Lists** (`pages/ResourceList.tsx`): one card with its bar (the search, the state filters with counts, other
  filters, the order and the view), Etro's `DataTable` (the name with its icon tile and its source in mono under it, the
  state, the facts in tabular figures, a row's actions under the pointer), `BulkBar` when rows are chosen, then what the
  list comes to under the card. A row opens the thing's page through a real link in its name, with
  `go(href, { from: row })` on an element that carries `data-morph-key`. An empty list says so with its ways to start
  (`components/ListStart.tsx`); a filter that matches nothing says what matched nothing, with Show all.
- **Creation flows** (`components/NewFlow.tsx`): `FlowPage` as wide as the list it comes from; the steps in the main
  column (`FlowSteps`, Etro's `StepForm`: finished steps fold into a line you can change) beside "The new …"
  (`Summary`, held in view while the steps scroll). The last step's button names the outcome ("Create and deploy") and
  is never disabled: pressed with something missing, it opens that step and says what is missing there. Leaving asks
  first once something was entered. A one-field create stays a dialog.
- **A secret or a value** is typed in `ValueField` (`components/ValueField.tsx`), alone or in a `KeyValueEditor` row: one
  line, dots with an eye at its end for a secret, and a pasted key or certificate arrives with its lines, still hidden
  ("4 lines, hidden"). An `Input type="password"` is for what is one line by nature: a password, a token.
- **Logs** (`components/LiveLogs.tsx`, Vigil's own log well on Etro's tokens) take the pane's full width and height, with one toolbar row: Live or
  Paused, the search with its options, a View popover for the levels, line count, clock, wrap and the other display
  switches, then Download. Scrolling up pauses following, and a Follow pill brings you back to the end.
- **Terminals** (`components/Terminal.tsx`: xterm.js on Etro's tokens, a real PTY) have a one-line header (the name, the connection, the shell, Reconnect, Close
  session) and take the rest of the height; a Shell or Terminal tab on a container, service or sandbox holds the same.
- **A workflow's steps** are an ordered list, dragged by the grip or moved with Alt+↑ and Alt+↓ (Etro's `reorder-list`),
  with groups that run at once: a workflow is steps in order, never a node graph.
- **Loading, empty, error.** The header never waits. Show nothing for the first second; then a skeleton for a page or
  a table (rows that keep its columns), a spinner for one section; past ten seconds, progress, which for a run is its
  log. An empty list says what it is and offers the one action that starts it. A failed read is never shown as
  "nothing there" (`useRead` gives `fault`; `FaultNotice` says it with Try again, and the rest of the page keeps
  working). A field's error goes under its field, and what the person typed stays. An error that needs action never
  goes on a timer, and a change the person can see needs no toast: a save bar says Saved itself.
- **Live state.** Vigil is live over one socket, and the top bar shows the connection. When it drops, every value stays
  on screen with when it was last updated. Values change in place and nothing shifts the layout. A timeline (Activity,
  Docker events, the audit log) never moves under the reader: new rows wait behind "3 new" while you are scrolled away
  from the top, and a list never re-sorts under the pointer. A state that changes is said once in a polite live region.
- **A phone** (390 px) is for checking state, reading an alert, restarting, approving and reading logs. Resource lists
  become two-line rows (the name, the state, one fact); technical tables may scroll sideways with the first column
  held; filters move into a sheet; editors keep working but get no layout of their own. Every page reflows at 320 px,
  and every target is at least 24 px.

## Vigil's shared pieces (`src/components`, `src/lib`)

| Need | From |
| --- | --- |
| Talking to Core | `lib/api.ts`: `read`, `write`, `execute` by name, typed from `packages/shared/src/api-calls.ts` |
| What the app knows, live | `lib/store.ts` (signals over the socket, `lib/live.ts`): `useValue(store.x)`, `useList('App')`, `useUser()`, `useBusy(type, id)` |
| One resource, kept current | `useResource('App', id)` (`lib/resource.ts`): `item` (the list row, there at once), `full`, `fault`, `busy`, `save(config)` |
| A read that can fail | `useRead(() => read('X', p), [deps])` (`lib/reads.ts`): `value`, `loading`, `fault`, `refetch` |
| The address | `lib/router.tsx`: `go(href, { from })`, `<A href>`, `setQuery`, `useQuery`, `useTab`; the route table `src/routes.tsx` (`page(…)` makes each page a chunk of its own) |
| Starting a run | `components/run.tsx`: `<ExecButton name params label variant>` (not drawn for someone who may not run it; its edge laps while the run works and seals done or failed; a failure's toast stays until it is read or the same run goes through, with **Open logs** when the app's container kept stopping), `useRunOn()`, `waitForRun(id)` |
| Asking first | `components/AskFirst.tsx`: `const { ask, Asking } = useAsk()` (Etro's `AlertDialog`, grown from what was pressed) |
| Unavailable just now, and why | `components/why.tsx`: `<Why why={reason}>` around the control |
| A state | `components/StateMark.tsx` |
| Icons | `@/etro/ui/icons`; Vigil's concepts → icon in `lib/icons.ts` (`TYPE_ICON`, `PLACE_ICON`): use it, add to it |
| Logs, terminals, editors | `components/LiveLogs.tsx` (a virtual list with Etro's controls; its lines never animate), `components/Terminal.tsx` (xterm.js), `components/CodeEditor.tsx` (CodeMirror; each language a chunk of its own, loaded when an editor shows it) |

## Motion

Neat, small, quick, never loose. **Etro's items move on their own** (a dialog or a menu grows from what opened it, a
tab's indicator glides, a toast arrives, the theme washes from its switch, a pair changes from its swatch), on Etro's
tokens (`--etro-dur-*`, `--etro-spring-*`, `--etro-travel-*`), whose reduced forms are Etro's too (under
`prefers-reduced-motion` and `data-paradigm="reduced"`). Vigil adds only these, in `src/styles/motion.css`:

| interaction | motion |
|---|---|
| a row or card → its page | the element with `data-morph-key` grows into the page's header (`ResourceHeader morphKey`): a view transition named `vigil-morph` on the present spring (`lib/router.tsx` `show`); the rest of the window changes at once |
| any page change | the page's header and its first sections (`data-page-part` 0, 1, 2) rise a few px and fade in, a beat apart (`.page-arriving`) |
| a tab change | the tab's body rises in (`TabBody`, `[data-tab-body]`) |

Nothing moves at rest except a loader, a run's working mark and the night sky. Never animate a log line, a live
table's refresh or an action started from the keyboard. `scripts/motion-lint.mjs` (a CI step) fails on a duration or a
curve written out instead of a token, an `el.animate()` with a figure for its timing, and a `@keyframes` outside
`styles/motion.css`.

## Who may act

An action the person may not take is **hidden, never drawn disabled**: a header's buttons, a row's own actions, a
menu's items, Change, Try it. More (⋯) holds only what they may do, and is not drawn when that is nothing. A person
with View sees the thing whole: its Overview, its facts, its runs, its settings as values. An empty list for someone
who may not create shows its sentence without the button.

An action **unavailable just now** (Restart while it is not running, Deploy while a deploy runs, Save with nothing to
save, Start break-glass before its reason) stays, and says why: `<Why why={…}>` (`components/why.tsx`) marks it
`aria-disabled` (Base UI's `focusableWhenDisabled`, which also blocks its action), says the reason on hover and on
keyboard focus (Etro's tooltip) and to a screen reader (`aria-describedby`). Never the native `disabled` attribute for
it: a disabled control cannot be focused, so its reason could not be reached.

The shared pieces carry it, so a page passes what it knows: `ExecButton` hides itself for someone who lacks the
execution's level (Operate, or `level: 'Manage'` in its `EXECUTIONS` meta); `useLacksExecute()` and `useCanChange()`
(`lib/access.ts`) answer for a menu item or any other control; `components/ResourceMenu.tsx`'s items say what they
need. Who may run what comes from Core's `EXECUTIONS` meta, never a list in the page. Stop and delete ask first
(`useAsk`), with buttons that say what happens ("Stop rs-web", "Keep it running"), neither focused when it opens. A
refusal from Core is said in Core's words beside the action that caused it.

What asks first is decided with care: asking too often trains people to click through, so a new confirmation is named
in its commit. When an action loses data or reaches other things (an app deleted with its volumes, a server deleted,
unused images removed, a new vault key, a backup restored over a volume), its question says what goes, in counts:
"Removes 7 images, 489 MB". A bulk action asks once with the count, then reports each item's result (`BulkBar` counts
only what Core confirms).

## Copy

Sentence case. Plain words, numbers over adjectives ("3 running, 1 failing"; "6 in all, 3 running, 1 stopped"). Say
what a thing is and what happened to it in Vigil's own words; no stock phrases ("needs you", "all quiet"); never a raw
API or enum name ("NotOk" is "Unreachable"). Never another product's name in the UI, except where a person has to pick
by name: the importer names the tools it imports from (Portainer, Komodo, Arcane, Dockge…), and Settings › AI clients
names the clients it writes a configuration for. Eyebrows say what and where ("App on local"); a button says what it
does ("Redeploy", "Open app", "Deploy an app"). Counts take their plural through a message (`t('count.process', { n })`),
never `n + 's'`. A write is said where it was made (its save bar, its control); a run shows in the top bar's Activity.

**What went wrong is said where it is made.** Core writes an alert's words itself (`core/src/alert-words.ts`, so the
alert's page, the Dashboard and every notification read the same), Docker's common failures as a person says them, the
raw text kept as the alert's technical detail. The UI shows Core's words as they come.

## Words in English and German

Every word a person reads is a message, in both languages (`docs/i18n/GLOSSARY.de.md` is binding for the German; the
root `CLAUDE.md` › Every word is a message has the rules in full). In the web app: `t('area.key', values)` from
`src/i18n` (ICU plurals and selects), `tk(key)` for a key built at run time, `<Msg k values>` when parts of a sentence
are elements (a link, a code span); numbers, sizes, dates and durations through `fmt()` and `lib/format.ts` (`ago`,
`bytes`, `duration`, `opWords`, `stageWords`); a resource type's name through `lib/kinds.ts`. The catalogs are
`src/i18n/en/<area>.ts` and `de/<area>.ts`, and an area's words come with the code that says them (`i18n-areas.mjs`).
Nothing in the layout is keyed by the words it shows: a data attribute names it. What is not language stays as it is
and says so: code, commands, paths and ids in mono; Docker's own text as it came, with `lang="en"`.

## Checking a page

A page, and a change to one, is checked against these:

1. `npm run typecheck -w web`: `tsc --noEmit`, then `scripts/effect-lint.mjs`, which fails on a `useEffect` (or
   `useLayoutEffect`) whose arrow has an expression body. React calls whatever an effect returns as its cleanup:
   `useEffect(() => el.scrollTo({ top: 0 }), [])` hands it a Promise in some engines, and the unmount then throws and
   takes the whole app down. Put the body in braces, or return a function.
2. `npm run build -w web` (Core serves `packages/web/dist`) and `node scripts/bundle-budget.mjs` (the first download,
   every chunk's size, and the download of each of Core's own pages).
3. The page against a real Core, with no console errors and no failed requests: Core with
   `DOCKER_HOST=tcp://127.0.0.1:23750` on a port of your own, the web built, then the page in Playwright
   (`playwright-core` is in the repository), signed in as admin. Every tab, every dialog, every action, both themes,
   English and German, and the language switched live on the page. The area's script in `e2e/` does this for
   its pages at 390, 1440 and 1920 (`e2e/README.md` lists them); `e2e/shell.mjs` for the window;
   `node e2e/look.mjs <core> <out> <lang> <theme> <width> <path>…` for frames of any page. Look at the frames,
   at 1920 too.
4. Its API calls: `node scripts/call-inventory.mjs` lists the calls each route can make, read from the source.
   `node e2e/route-sweep.mjs <core>` opens every route and the tabs of each in both themes and says what each drew,
   which calls it made, what Core refused and any console error.
5. `node scripts/i18n-check.mjs` passes (`src/etro` is not scanned: each component ships its own bilingual messages;
   Tailwind classes in `className`, `cn(…)` and `cva(…)` are code), and `node e2e/i18n-leaks.mjs <core>` finds no
   English on a German page.
6. `npm run lint:css`, `npm run lint:motion` and `npm run lint:exports` (`scripts/exports-check.mjs`, knip: an export
   nothing imports goes) pass.

## The system's files

`src/etro` (Etro's, through `scripts/etro.mjs` only), `src/styles/*` (`app.css`, `motion.css`, `vivid-dark.css`),
`src/theme.ts`, `public/boot.js`, `src/shell/*`, `src/components/page.tsx`, `components/sky/*`, `ConfigForm.tsx`,
`run.tsx`, `AskFirst.tsx`, `StateMark.tsx`, `why.tsx`, `lib/router.tsx`, `lib/icons.ts`. They change only as a system
change: say what changes and why in the commit, and update this page with it.
