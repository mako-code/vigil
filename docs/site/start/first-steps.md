---
title: First steps
---

# First steps

You have Core running. This page walks you from an empty Vigil to an app running on your server, alerts going to your phone, and a second server joining the fleet. Each step links to the page that covers it in full.

Screenshots use a demonstration server. The version in the footer and the names of apps and servers may differ from yours.

## Sign in

Open Vigil in a browser. On a fresh Core the sign-in page asks you to sign in as `admin` with the password Core wrote, and shows the command that reads it: Core created the account `admin` and wrote its password to `initial-admin-password` in its data directory. Sign in as `admin` with it, and Vigil asks you to choose your own before anything else (**Choose your password**, then **Save and sign in**); the file is deleted then. A wrong password is said in a note above **Sign in**, and you can try again at once. Your password needs at least 8 characters and must not hold your username.

```sh
docker compose exec vigil cat /var/lib/vigil/initial-admin-password
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/sign-in-dark.jpg">
  <img src="../public/shots/sign-in-light.jpg" alt="Sign in with a password or passkey, with Can’t sign in? below the sign-in methods">
</picture>

If you forget your password, open **Can’t sign in?** to see your sign-in options and how to [recover access](/security/users#locked-out).

Above the form is your Core's name, or your own logo and name when you set [`VIGIL_LOGO_URL` and `VIGIL_TITLE`](/start/configuration). At the foot of the page is the version Core runs, for example `v1.1.5`.

`admin` is a **super admin**, the only kind of account that can make other admins. Nobody can sign themselves up: the sign-in page has no sign-up form until an admin turns on **Sign-ups** in **Settings › Security policy**. People come in by an invitation, a [sign-in provider](/security/sso) or [provisioning](/security/scim); see [Users, groups and roles](/security/users).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../public/shots/dashboard-dark.jpg">
  <img src="../public/shots/dashboard-light.jpg" alt="The Dashboard on a fresh install with two milestones and optional setup">
</picture>

The Dashboard shows the **Getting started** steps you can complete with your permissions.

1. **Connect your first server**. A connected Docker host, including the built-in agent when available, is enough. If your server is offline, **Check connection** opens its settings. You can also choose **Draft an app** to start writing a Compose file before connecting a host. At **Server and name**, **Connect a server** opens a new tab so you can keep your draft open. Choose a server to save the app.
2. **Deploy your first app**. When you have a single saved app, **Open app** takes you back to it. Setup finishes after a successful deployment. Saving an app alone leaves this step open.

**Optional setup** offers [Import from another tool](/operations/import) before your first app, additional servers, alert channels, GitHub and team access. Select **Hide** to skip these suggestions on this browser. You can still reach them from the sidebar and Settings.

::: tip Turn on two-step sign-in now
Your admin account can do anything to every server Vigil reaches. Open the account menu (your name at the foot of the sidebar) → **Your account**, then **Sign-in**, and under **Two-step sign-in** (or **Passkeys**) add an authenticator app or a passkey. See [Two-step sign-in and passkeys](/security/two-step).
:::

## Deploy your first app

An **app** is a compose project Vigil deploys and watches: a compose file, or one image Vigil writes the compose for. Press **Deploy an app** on the Dashboard (or the **+** at the top of the sidebar). The flow has five steps on one page. **Continue** folds a step into a line that says what you chose (with **Change** to open it again) and opens the next:

1. **Source.** Where the compose file is: **GitHub**, **Any git host** by its address, **A folder on the server**, **A template**, or **Write a compose file**. **From an image** sets up one container in a form instead, and **Import from another tool** (admins) opens [Settings › Import](/operations/import).
2. **The source itself** (named after it: **Repository**, **Folder**, **Template** or **Compose file**). The repository with its branch and compose file, the template, the folder, or the compose file you write. Beside the steps, **The new app** shows what will be made as you go.
3. **Server and name.** The server it runs on (your Core's own host is called `local`) and the app's **Name**, which is also its compose project.
4. **Environment variables.** The variables its compose file asks for, written to `.env` beside it. A value can be `${{ secrets.NAME }}` to use a value from [Secrets](/secrets/).
5. **Review.** What happens next, and **Deploy now**. Then **Create and deploy** (**Create app** with **Deploy now** off). Pressed with something still missing, it opens the step that wants it instead.

Try it with **Write a compose file**. The editor starts with an example; replace it with this file, and name the app `whoami`:

```yaml
services:
  whoami:
    image: traefik/whoami:v1.11
    ports:
      - "8081:80"
```

Vigil writes the file into the app's folder on the server, pulls the image, runs `docker compose up -d`, and then **verifies** the deploy: it watches what started for up to 20 seconds and fails the deploy if a service restarts, exits with an error or turns unhealthy. A service without a health check passes once it has run 5 seconds without a restart, so give one that starts slowly a [health check](/deploying/deploy-safety). You follow it live in the run's log. When it is done, `http://<host>:8081` answers, and the app's page opens: its services, its latest log lines, **How to reach it** (`<host>:8081`), its load and its recent runs.

Everything you just did is also an API call and a CLI command:

::: code-group

```sh [CLI]
vigil login https://vigil.example.com    # once: saves an API key for this machine
vigil app deploy whoami
```

```sh [API]
curl -X POST https://vigil.example.com/api/v1/DeployApp \
  -H "X-Api-Key: $VIGIL_API_KEY" -H "X-Api-Secret: $VIGIL_API_SECRET" \
  -H 'content-type: application/json' \
  -d '{"app": "whoami"}'
```

:::

Read [Apps](/deploying/apps) for every source, the environment, and how updates and rollbacks work.

## Connect another server

Open **Servers** and press **Connect a server**. Give the server a name and keep **The agent connects to Vigil** (the recommended way); Vigil makes an onboarding key and shows the one command to run on that host, **In Docker** or **Without Docker**. Run it there; within a few seconds the server appears in your fleet with its CPU, memory and containers. Its agent dials Core, so the host needs no open port.

[Connecting a server](/fleet/connecting) explains both ways an agent can connect and how their keys work.

## Send alerts somewhere

Vigil raises **alerts** on its own: a server that cannot be reached, a disk filling up, a deploy that failed, a container that stopped. A **notification channel** sends them somewhere. Open **Alerts › Channels** and press **New notification channel**, choose where (Slack, Discord, ntfy, email and more), paste its address, and press **Send a test**.

[Alerts and notification channels](/observability/alerts) lists every alert type and every channel.

## Connect GitHub

To deploy private repositories and have pushes deploy by themselves, an admin creates Vigil's own **GitHub App** in **Settings › GitHub App**, then installs it on an account. Its repositories then show up in Deploy an app at once, with no tokens to paste and no webhooks to set up. See [The GitHub App](/deploying/github-app).

On another git host, add a token in **Settings › Git and registry accounts** and a webhook per repository; see [Webhooks](/deploying/webhooks).

## Add people

In **Settings › Users**, press **Invite** to send someone a link that lets them choose their own password, or **New user** to give them one yourself. They start with no access at all: grant it per resource, per type of resource, through a group or with a role. See [Users, groups and roles](/security/users) and [Permissions](/security/permissions).

## Where things are

The **sidebar** on the left lists the places you use, with how many things each holds (a count shows in amber when something there needs a look, such as an app that is failing, a server that cannot be reached or an open alert). **Dashboard** comes first; the other places stand in their groups:

| Group | Places |
|---|---|
| **Apps** | Apps, Builds, Sandboxes |
| **Fleet** | Servers, Containers, Swarms, Terminals |
| **Automate** | Workflows (its **Schedules** tab holds the schedules), Blueprints |
| **Security** | Secrets, Approvals, Audit log (admins and auditors) |
| **Watch** | Activity (its **Docker events** tab holds the events), Alerts (its **Channels** tab, where alerts are sent) |

The links stay in the same order while Vigil updates their counts. Open **Apps › Sandboxes** to check which servers are ready, **Fleet › Swarms** to add your first swarm or **Security › Approvals** to see earlier decisions even when nothing is waiting. On a phone, tap **More** to open the full menu.

**Settings** and your account sit at the sidebar's foot. When you open **Settings**, its pages replace the main menu as soon as the new page is ready. Where alerts are sent, the notification channels, is on **Alerts › Channels**. Press a group's name, such as **Automate**, to fold its places away when you rarely use them; press it again to bring them back. This browser remembers what you folded.

At the top of the sidebar, **Search…** opens the command palette (also <kbd>⌘K</kbd> on a Mac, <kbd>Ctrl K</kbd> elsewhere). The **+** opens **Deploy an app**. You see it as soon as you sign in if you’re an admin or you can create apps and have **Attach** on a server or swarm. Before you type, the palette offers what you can create (**Deploy an app…**, **Connect a server…**, **Import from another tool…**) and the pages you opened last; as you type it finds every place, every resource you can see, and what you can do with them. On a short window the list of places scrolls and the page you are on scrolls into sight; its edge fades where there are more.

The page you are on fills the panel beside the sidebar. Its top bar says where you are, as crumbs: on a server's page, `Fleet / Servers / local`, where **Servers** takes you back to the list; on an app's page `Apps / shop`, and on one of its services `Apps / shop / web` (the group is left out where it has the place's own name). At the other end of the top bar are the connection to Core (**Live** while it is up, **Reconnecting…** when it drops; as a page loads it says **Connecting…** only when that takes more than a moment; in a narrow window it shows only while Core is connecting or reconnecting), **Activity**, open alerts, and a switch between dark and light.

**Activity** shows a turning mark while a run is in progress, then shows its result for six seconds.
The number beside the mark counts new activity since your last look. Open the menu to see what’s running
and choose a run to read its steps and output. You can also find older runs under **All activity**.

Drag the divider to resize the sidebar. Double-click it to return to the default width. Use the sidebar
button at the top left to hide or show it. Vigil remembers both choices for your account in this browser.

In a window narrower than 840 pixels, the sidebar becomes a drawer. Open it with the menu button.

### The Dashboard {#dashboard}

The Dashboard answers three questions at a glance: is everything OK, what changed, and what needs a look. Its first line says it in numbers, for example "12 apps, 11 running, 1 failing · 3 servers, all reachable · no open alerts" (with no tag filter, the same open alerts the bell and sidebar count), and, when approval requests wait for you to decide them, how many ("1 waits for your decision"). Under it:

- **Key figures**, in one row: your apps, servers and containers with how many run, and the runs of the last 24 hours with how many failed and how long a run usually takes. **Sandboxes** joins them when you have any. A figure's name opens its list, and a word that says something is wrong opens the list narrowed to it: "1 unhealthy" opens **Apps** on its unhealthy or failed apps, "1 unreachable" opens **Servers** on the unreachable ones, "2 failed" opens the failed runs in **Activity**. On a phone the figures are a two by two of the number and what is wrong, so the open alerts start on the first screen.
- **Open alerts** first, when there are any ("3 critical, 1 warning"), and beside them **Waiting for your decision**, the approval requests you may decide. An alert has **Dismiss** where you may manage what it is about (never on a request's own alert, which closes with the request), and its own action where it has one: **Apply blueprint** for a blueprint's changes (unless its last apply failed), **Update** for a newer image. Five show; **Show 3 more** shows the rest.
- **What changed**, newest first: deploys, image updates, blueprints applied, builds and workflow runs (a workflow's run and the deploys it started are one line), and changes to secrets (which names, in which environment, by whom, and **waits for approval** while a change waits in a protected environment). Each line says how it went in words, such as "Done in 12 s", "Failed after 3 s", or the step under way and how long it has run. Alike changes fold into one line that opens to show each: the same secret changed in **Base** and in `staging` is "Changed RS_TOKEN" with **Show the 2 changes**, and a schedule's repeated deploy is one line too. **Failed** and **Secrets** narrow the list. While your pointer or your keyboard focus is in the card, or you have scrolled past its top, new changes wait behind **Show 1 new** instead of moving the list under you. Runs that only look (a check, a scan, a test send) are left out; **All activity** has everything.
- **Apps**, the ones that want a look first, and **Servers**, the unreachable first and then the busiest, with their CPU, memory and disk as meters that turn amber past the server's warning level and red past critical. Point at an unreachable server's state to read why ("Nothing answers at 10.0.0.5:8461 · Last answered 3 hours ago"). A row opens its page.
- Beside them: **Ready to apply** (a newer image, a blueprint with changes waiting, new commits in an app's repository, when no alert says so already), with **Update**, **Apply blueprint** or **Deploy** in place; **Secrets** (apps that run with a value that changed since their deploy, changes waiting to be applied, secrets no app uses); **Security**, for admins and auditors only: the last 24 hours of sign-ins, failed sign-ins, locked accounts, refused requests and the latest changes to who may do what, each row opening the [audit log](/security/audit-log) on what it says; and **Optional setup**, suggestions you can skip with **Hide**.

In a window narrower than 1080 pixels the Dashboard is one column, with what wants you first: open alerts, the requests you may decide, what is ready to apply.

Select one or more tags to see resources that carry **all** of them. The Apps, Servers and Sandboxes figures and their exception links keep the tags when you open a list. **All apps** and **All servers** open the full lists. A server that hosts a matching app but lacks a selected tag appears separately below **Servers**. It does not contribute to the selected count. Use **Clear filters** to see it in the server table.

Containers, runs in the last 24 hours, approval requests, security and secrets cover the fleet. The bell always includes every open alert you can view. The Dashboard filters resource alerts and recent changes by tag and keeps alerts about Core itself visible.

The Dashboard shows figures once you have saved an app. The checklist stays visible until the first successful deployment.

### Keyboard shortcuts {#keyboard}

Press <kbd>?</kbd> or choose **Keyboard shortcuts** in your account menu. To open a page,
press <kbd>G</kbd> and then its key within a second and a half. These shortcuts leave you alone while you type in a field, editor or terminal.

Choose **Customize** to change the second key. Use a letter from A to Z, a digit or a comma.
Clear a field to turn off that shortcut. Choose **Save** to apply your changes across tabs for this
account in this browser. To start over, choose **Use defaults** and **Save**.

These are the default shortcuts. The sheet lists only pages available to you.

| Keys | Goes to |
|---|---|
| <kbd>G</kbd> <kbd>D</kbd> | Dashboard |
| <kbd>G</kbd> <kbd>A</kbd> | Apps |
| <kbd>G</kbd> <kbd>U</kbd> | Builds |
| <kbd>G</kbd> <kbd>X</kbd> | Sandboxes |
| <kbd>G</kbd> <kbd>S</kbd> | Servers |
| <kbd>G</kbd> <kbd>C</kbd> | Containers |
| <kbd>G</kbd> <kbd>M</kbd> | Swarms |
| <kbd>G</kbd> <kbd>T</kbd> | Terminals |
| <kbd>G</kbd> <kbd>W</kbd> | Workflows |
| <kbd>G</kbd> <kbd>B</kbd> | Blueprints |
| <kbd>G</kbd> <kbd>K</kbd> | Secrets |
| <kbd>G</kbd> <kbd>P</kbd> | Approvals |
| <kbd>G</kbd> <kbd>I</kbd> | Audit log |
| <kbd>G</kbd> <kbd>V</kbd> | Activity |
| <kbd>G</kbd> <kbd>L</kbd> | Alerts |
| <kbd>G</kbd> <kbd>,</kbd> | Settings |

<kbd>⌘</kbd> <kbd>K</kbd> (<kbd>Ctrl</kbd> <kbd>K</kbd>) searches, <kbd>⌘</kbd> <kbd>S</kbd> (<kbd>Ctrl</kbd> <kbd>S</kbd>) saves the changes waiting in the save bar, and <kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>L</kbd> switches between dark and light. While you type in a field, <kbd>G</kbd> is just a letter.

### Lists

Every list, such as **Apps**, is a table in a card. Its bar has a search, the states with how many are in each (**All 3**, **Running 2**, **Stopped 1**), a server and a tag to narrow it to (when you have more than one server, or use tags), and a switch between rows and cards. Press a column's heading to sort by it. A row opens the thing's page; its **⋯** button, shown while the pointer is over the row, has the row's actions. Tick several rows and a bar appears above the table with what you can do to all of them at once, such as **Deploy** or **Add tags…**. **Apps** also has **Check for updates**, which looks for newer images for every one of them.

A list shows as many columns as fit its window. In a narrower window the less useful ones, such as when an app last changed or its tags, step aside so nothing is cut off; widen the window and they come back.

### Tags

A tag is a name and a colour you put on apps, servers, workflows and the rest to group them: `production`, `staging`, `edge`. Add one to many things at once from a list's bulk bar (**Add tags…**), or to one thing from its page's **⋯** menu (**Tags and description…**). **Settings › Tags** lists every tag with where it is used ("2 apps, 1 server"). Press a tag's dot to change its colour, or its row to open it: rename it in place, pick its colour, see what it is on, and (for admins) which onboarding keys give it to new servers. **Show its apps** opens the list filtered to it; **Delete** asks first, then takes the tag off everything that has it. Below the list, **Tagged, by kind** says how much of each kind carries a tag, and **Latest changes to tags** who made, recoloured, renamed or deleted one and when: each change is a run in **Activity** too.

### A thing's page

An app's, server's or workflow's page starts with its header: its icon, name and state, its facts ("Server local · Source Compose file · Deployed 57 minutes ago by admin") and its actions, with the main one filled (**Redeploy**, **Run**); on a page under 840 pixels wide the actions stand on a row under the header. At the header's end, every page carries a small drawing of what its place does: a compose file's services landing on a server for Apps, a rack lighting up for Servers, a key going into a vault for Secrets, and so on for each place and each group of Settings. It plays once as the page opens and again when you point at it, then keeps still; when your device asks for reduced motion it is drawn at once. A place with nothing in it yet shows its drawing larger in its empty state, and the header leaves its own out. Under it are its tabs, **Overview** first and **Settings** last; tabs that do not fit fold into **N more**. The Overview puts the work in a wide column (an app's services and latest log lines) and what the thing is beside it (its load, its details, its recent runs); in a narrow window the two stand one under the other.

Inside **Settings**, the sidebar shows Settings' own pages in place of the places, with **Back to Vigil** at its top (it returns to the page you came from): **Overview**, then **People** (**Users**, **Groups and roles**), **Sign-in and security** (**Sign-in**, which also holds **Directory sign-in**, **Security policy**, **Vulnerability policy**, **CI trust**), **Integrations** (**GitHub App**, **Git and registry accounts**, **AI clients**, **Template sources**) and **System** (**Core**, **Backups**, **Import**, **Build machines**, **Tags**, **Onboarding keys**, **Diagnostics**). Someone who is not an admin sees **Overview**, **Vulnerability policy**, **Git and registry accounts**, **AI clients**, **Core**, **Tags** and **Diagnostics**. Each page says how things stand beside its name ("3" users, "Off"). Secret syncs are on **Secrets › Syncs**. **Settings** itself opens on **Overview**: what wants a look (no secrets password, unsigned images allowed, an update check that fails, a newer Core, servers that are unreachable), people waiting to be let in, and the latest changes to settings. In a narrow window the drawer holds the list. **Your account** (your password, sign-in, two-step sign-in, passkeys, sessions, API keys and **Appearance**) and the **API reference** open from the menu under your name at the sidebar's foot.

A list page (**Apps**, **Containers**, **Workflows › Schedules**, **Activity**, **Activity › Docker events**, the **Audit log**) is one card: its search and its filters across its top, the order and the choice between rows and cards at the top right, how many it shows at its foot.

A setting's name and hint stand on the left, its control on the right, one under the other down the card. A setting saves the moment you change it. A form whose fields are checked together, such as **Settings › Security policy** or **Directory sign-in** (and a resource's **Settings** tab), keeps your changes until you press **Save** in the bar at its foot: the bar says **No changes** until you change something, then how many changes wait, with **Discard**; when Core refuses a save, the bar says **Not saved** and why. A change that weakens security, such as allowing unsigned images, turning password sign-in off, allowing plain LDAP or setting the vulnerability policy to hold nothing up, asks you to confirm first, and is written to the [audit log](/security/audit-log).

A Settings tab on a phone puts each setting's name and hint on top and its field under them, at the full width; a switch stays at the end of its row.

### When something does not work {#failures}

When Vigil cannot load part of a page, it says so in that place: **Not found**, **You don't have access to this**, **This could not be loaded** or **Core is unreachable**, with Core's reason and **Try again**. A list that could not be read never shows as empty: an app's **Runs** tab, for example, says the runs could not be loaded instead of "None yet". Anything else on the page that could not be loaded is said once at its top, such as "2 parts of this page could not be loaded", with **Try again** and **Dismiss**. A link to an app, a container or a secret that no longer exists opens a page that says so, with the way back to its list.

Changes in a **Settings** tab, a Compose file or another editor wait in the bar at the foot of the page until you press **Save** or <kbd>⌘</kbd> <kbd>S</kbd> (<kbd>Ctrl</kbd> <kbd>S</kbd>). If Core refuses a change, nothing is saved: a message gives Core's reason, and the bar keeps your changes and says "Not saved: …" until you try again. For an app whose files come from a Git repository, <kbd>⌘</kbd> <kbd>S</kbd> asks for the commit message, as **Commit** does.

Press <kbd>⌘</kbd> <kbd>K</kbd> (or <kbd>Ctrl</kbd> <kbd>K</kbd>) anywhere to search apps, servers, containers and commands.
After two characters, Search asks Core for the containers you can see. Refine the query to filter that list or reopen Search for a fresh list.

Start a search with `>` to show actions. With **View**, you can open a resource. Deploying an app, building an image or running a workflow requires **Operate** or **Manage**. Check the hint beside **Enter** as you move through the results. It tells you whether you will open a page, run an action or request approval for a protected deploy.

**Pin a resource you use often.** Open **More** on an app, server or other resource and choose **Pin to Search**.
The next time you open Search, **Pinned** shows up above **Create**. Press Enter to open the highlighted resource.
Choose **Unpin from Search** in the same menu to remove it. Pins are local to your account in this browser.
A renamed resource keeps its pin. A resource you can no longer view disappears from Search.

These docs are in Vigil too: your account menu → **Documentation**, or `/docs` on your Core.

## Make it yours {#appearance}

Open your account (your name at the foot of the sidebar) for the quick choices:

- **Theme**: **Light**, **Dark** or **System**, which follows your device.
- **Colour**: the colour pair you wear. A pair is two colours: one for what you chose (the current place, a chosen row or tab, focus, and a page's one filled button) and one for what is at work (a run in progress, live data). There are seven: **Current** (the default), **Fuchsia**, **Crimson**, **Jade**, **Reef**, **Azure** and **Cobalt**. Each keeps every word readable in both themes and in high contrast, and stays clear of the amber, red and green Vigil keeps for warnings, failures and success.
- **Language**: **English**, **Deutsch**, or **Browser**, which follows your browser's languages.

The same menu has **Your account**, **Appearance…** (the **Appearance** tab of your account: the language, the theme and the colour again, the night sky behind the pages and the sign-in page (in the window's corner, or centred behind the whole page with **Where the sky lies**), which keeps still when your device asks for reduced motion, **Translucent surfaces** (the cards and the top bar frosted like glass over the sky, solid again when your device asks for less transparency), and [installing Vigil as an app](/start/app); search finds **Hide the night sky** and **Show the night sky** too), **Keyboard shortcuts**, the **API reference**, **Documentation** and **Sign out**. **Settings**, which sets Vigil up for everyone, stays at the foot of the sidebar.

Your colour pair is kept on your account, so it follows you to every browser you sign in to. The theme, the night sky and translucent surfaces stay with each browser: dark on the laptop at night, light on the desk by day.
