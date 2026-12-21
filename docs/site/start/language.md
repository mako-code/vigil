---
title: Language
---

# Language

Vigil speaks English and German. You choose the language you read it in; your alerts can go out in another.

## Choose your language

Open your account (your name at the foot of the sidebar) and pick **Language: English**, **Deutsch** or
**Browser**. The same choice is on **Your account › Appearance › Language** (the account menu's **Appearance…**).

- The switch is instant: every word on the page changes on the next frame, with nothing reloaded and nothing you typed
  lost.
- Vigil fetches only the words it shows: each page brings its own, and German is fetched only by someone who reads
  Vigil in German, in parts, as they open the pages that use them. On a slow connection, the first switch to German
  waits a moment for the words of the page you are on.
- Your choice is kept with your account, so every browser you sign in to speaks it. On a browser where you have not
  signed in yet (the sign-in page), Vigil follows that browser's own languages.
- **Browser** follows the languages your browser asks for: German if it lists German first (`de`, `de-AT`, `de-CH`
  …), English if it lists English first. A browser that asks for neither gets Core's default language (below).

Numbers, sizes, dates and times follow the language too: `1,234.5` and `2.4 MB` in English, `1.234,5` and `2,4 MB` in
German; German dates are `23.11.2026, 18:40` with a 24-hour clock; relative times read `5 minutes ago` or
`vor 5 Minuten`.

You can also set it from a script with the API:

```sh
curl -X POST https://vigil.example.com/api/v1/SetUserLanguage \
  -H 'X-Api-Key: K-…' -H 'X-Api-Secret: S-…' \
  -H 'content-type: application/json' -d '{"language": "de"}'
```

`"language": null` goes back to following the browser.

## Core's default language

An admin sets it on **Settings › Core › Default language** (or `SetDefaultLanguage`); until then it is
`VIGIL_DEFAULT_LANGUAGE`, else English. It is used for two things:

- the language of alerts from a notification channel whose own **Language** is left at **Core's default**;
- the language the web app speaks to a browser whose languages Vigil does not speak (French, say).

## Alerts in a language of their own

Each notification channel has a **Language** in its settings: **Core's default**, **English** or **Deutsch**. Its alerts are written
in it: the title and the body of each alert, its level (`Critical` is `Kritisch`), and the link back
(`Open in Vigil` is `In Vigil öffnen`). That covers email, Slack, Discord, Microsoft Teams, Google Chat, Telegram,
Matrix, ntfy, Gotify, Pushover, browser notifications and the human words in a Custom webhook's JSON (`title`,
`message`). The fields a program reads in a Custom webhook (`type`, `level`, `resolved`, `target`) are codes and stay
the same in every language.

Example: a team in Vienna sends to a Slack channel in German and to an on-call phone in English. Make two notification channels,
set the Slack one to **Deutsch** and the ntfy one to **English**.

## Alerts on the web app's pages {#alerts-on-pages}

On the dashboard, the alerts list, an alert opened under its row, the bell's list and a resource's Overview, an alert
reads in **your** language, whatever language Core or its notification channels speak: a German reader sees „web auf shop schlägt
fehl“ where an English one sees `web on shop is failing`, for the same alert. Switching your language rewords the
alerts already on the page at once. The same goes for the words Vigil writes into an alert or a run itself: an uptime
check's error (`Connection refused` reads `Verbindung abgelehnt`), Docker's common failures said plainly (`Port 8080
is already in use on local` reads `Port 8080 ist auf local schon belegt`), a workflow's failed step, and the line
that says why a run failed when Core refused a step.

What someone else wrote stays as written: a Custom alert's message is the words of whoever sent it, and an error from
Docker, compose, git or a registry is shown as it came (`did not find expected key`).

Through the API, `ListAlerts` and `GetAlert` give each alert's `title` and `body` in English and its `words` in every
language Vigil speaks:

```json
{ "type": "CheckFailing", "title": "web on shop is failing",
  "words": { "en": { "title": "web on shop is failing", "body": "Connection refused. 3 failed probes in a row." },
             "de": { "title": "web auf shop schlägt fehl", "body": "Verbindung abgelehnt. 3 fehlgeschlagene Prüfungen in Folge." } } }
```

A run's failed step that Core refused keeps that refusal's `code` and `params` beside its English, as a refused call
does.

## What is translated, and what is not

| Translated | Stays as it is |
|---|---|
| Every page, menu, form, hint and empty state of the web app | Logs: Docker's, compose's, git's and the agent's output, run logs and container logs |
| The names of runs and their steps (`Deploy app`, `Pull images`) | Names you give things: apps, servers, tags, a workflow's steps |
| Core's refusals and errors shown in the web app (`A tag needs a name`) | Error text passed on from Docker, git, a registry or a git host |
| Alerts sent out, in each channel's language; alerts on the web app's pages, in yours | The API's own descriptions on the API reference page, and the MCP tools' text (AI clients read English) |
| Numbers, sizes, dates, times and durations | The `vigil` CLI, which speaks English |
| Schedules in words (`Every day at 03:00` reads `Jeden Tag um 03:00`) | Schedules as you write them: in English (`every day at 03:00`) or cron |
| The action templates' names and descriptions (`Nightly backup` is `Nächtliches Backup`) | App templates from a template source: their names and descriptions come from that source |
| What Core writes into what it makes itself, as long as it is as Core wrote it (the local server's description, the system workflows' descriptions and steps) | Docker's own text shown as it came: a diagnostics warning, a registry's answer |
| Docker's container states and status line (`Up 2 hours` reads `Läuft seit 2 Stunden`) | |

Through the API, a refused call answers in English in `error`, the same for every client. It also gives a stable
`code` and its `params`, which the web app shows in your language:

```json
{ "error": "i18n-twice exists", "code": "err.usersAdmin.nameExists", "params": { "name": "i18n-twice" } }
```

A script can rely on `code` instead of the English sentence. A refusal that names a kind of resource gives its type
as a code (`"params": { "type": "App", "name": "web" }` for `err.resources.typeNamedExists`), and the web app says it
with the right German article: „Es gibt schon eine App namens web“.

## The German

Vigil's German is written to read as a German team would write it: `du`, plain and short, and the terms German
developers use at work kept as they are, each with one article (die App, der Container, das Image, das Volume, der
Build, das Blueprint, der Run, der Alert …). Everyday words are German (Einstellungen, Konto, Berechtigung). A few
words you will meet:

| In English | In German |
|---|---|
| Notification channel | Benachrichtigungskanal as a name; Kanal in a sentence („2 Kanäle“) |
| Approval | Freigabe (only an approval; a permission is a Berechtigung) |
| Two-factor sign-in | 2FA |
| Network | Netzwerk |

Every sentence that names a kind of resource is written for each kind, so its article and case fit: „Die neue App“,
„Das neue Blueprint“, „Kein Kanal mit dieser ID“. A count agrees with its verb: „1 läuft“, „2 laufen“. The rules it
follows are in the repository, `docs/i18n/GLOSSARY.de.md`.
