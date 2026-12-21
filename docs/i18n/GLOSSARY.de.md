# Vigil auf Deutsch: Glossar v2

Vigil's German is localized, not translated: written for the screen by a native writer's standard, from the meaning,
never word for word from the English. This page is binding for every German message (`packages/web/src/i18n/de`,
`packages/shared/src/i18n/core/de.ts`). A term that is not here is decided once, added here, and used everywhere.

`node scripts/i18n-check.mjs` (a CI step) holds the catalogs to this page: it renders every message that takes a type,
kind, level or state for every member in both languages, checks each article against the gender in **Nomen** below
(the table lives in code in `packages/shared/src/i18n/nouns.ts`), and fails on the patterns under **Never**. What it
found when it came in is listed in `scripts/i18n/baseline.txt`, which may only shrink.

## The first rule: domain words stay English, everyday words are German

- **DevOps and Vigil concepts stay English**, as German nouns with one fixed article (die App, der Container, das
  Image). If German developers say the English word in a standup, it stays English. Never coin a German word for one
  (no „Flotte“, „Bereitstellung“, „Melder“). When unsure: English.
- **The words every German app uses are German**: Einstellungen, Suche, Profil, Darstellung, Sprache,
  Benachrichtigungen, Anmelden, Konto, Benutzer, Gruppe, Rolle, Berechtigung, Hilfe, Speichern, Abbrechen, Löschen.
- Domain verbs use the forms German developers use („deployen“, „pullen“, „pushen“), otherwise plain German
  („neu starten“, „stoppen“, „bauen“). Everything around them is ordinary, idiomatic German.

## Voice

- **du**, lower case (du, dein, dich, dir). Never „Sie“. Imperatives in the du form: „Wähle einen Server“.
- **Buttons are verbs** in the infinitive („App deployen“, „Speichern“), never imperative („Deploye eine App“) and
  never noun phrases. **Headings and labels are nouns** („Letzte Runs“, „Inhalt“, „Ziel“), never clauses („Was sie
  ausführt“, „Wohin die Backups gehen“) and never a third-person verb („Pullt“, „Dauerte“).
- **A refusal states the rule** with *muss*, *darf* or *kann*: „Das Passwort muss mindestens 8 Zeichen haben.“,
  „Nur Admins dürfen die GitHub-App einrichten.“ Never as a fact („Passwörter haben mindestens 8 Zeichen“).
- **Never start a sentence, a label, a heading or a line after a colon with „Sie“/„Ihr(e)“** for a thing or a person:
  it reads as the formal you. Name it („Die App läuft nicht“) or drop the subject in a label („Läuft nicht“). Singular
  “they” for a person is „die Person“ with a singular verb.
- Plain and short, numbers over adjectives („3 laufen, 1 fehlerhaft“). No stock phrases („Hoppla!“, „Leider …“),
  no exclamation marks, no puns on the name (no „Eine neue Wache“). A full sentence after a colon starts with a
  capital. No English semicolons: a full stop or a colon.
- Gender-neutral without asterisks or colons: „wer Zugriff hat“, „Personen“, „Admins“.
- An empty state says what fills it: „Nach dem ersten Deploy siehst du hier …“, never „Deploye, und …“.

## Sätze mit Platzhaltern

German changes the article, the adjective ending and the verb with the noun and the number. A sentence glued from
pieces cannot: „Der neue App“, „Kein App mit dieser ID“, „1 laufen nicht“, „Deployen rm-ticker“. So:

1. **A type or kind is a `select` with a branch for every member**, each branch the whole phrase with its article and
   case. The resource types are Server, Swarm, App, Build, Workflow, Blueprint, NotificationChannel, Sandbox (System
   too where Core can be the target). No `other` that a member reaches, and no `other` that guesses a gender: `other`
   is only for a code Vigil does not know yet and has no article (`other {{type}}`). English lists every member too.

   ```
   'app.noNounWithThatId': "{type, select, Server {Kein Server} Swarm {Kein Swarm} App {Keine App}
     Build {Kein Build} Workflow {Kein Workflow} Blueprint {Kein Blueprint} NotificationChannel {Kein Kanal}
     Sandbox {Keine Sandbox} other {{type}}} mit dieser ID"
   ```

   `node scripts/i18n/select.mjs de "{Kein} {N} mit dieser ID"` writes that select from the nouns below (`{der}`,
   `{den}`, `{dem}`, `{des}`, `{ein}`, `{einen}`, `{kein}`, `{dieser}`, `{der neue}` … in their masculine form, `{N}`,
   `{N:gen}`, `{N:pl}`, `{N:pl:dat}`; English: `{a}`, `{N}`, `{N:pl}`).
2. **Code passes the code, never a word.** `t('x', { type })`, never `t('x', { word: kindWord(type) })`; Core passes
   `deploying`, `start`, `api`, never the English word. Both languages `select` on the code.
3. **A count that takes a verb is a `plural`** on the number that owns the verb: `{n, plural, one {# läuft} other
   {# laufen}}`, „{running, plural, one {# von {t} läuft} other {# von {t} laufen}}“. A count is never handed in as a
   finished piece („3 Runs“): the message takes `n` and says the noun itself.
4. **No verb, article or ending in a key of its own** (`volume.use`/`volume.uses`, „{v}s“). One message per sentence.
5. **An op or stage name inside a sentence is quoted** and never the subject: „„Deployen“ fehlgeschlagen“, „„Neu
   starten“ für web ließ sich nicht starten“. In a row the name comes first: „web · Deployen“.

## Nomen

One row per concept: the German word, its article and plural (`packages/shared/src/i18n/nouns.ts` holds the same nouns
for the check and the select generator, and a test fails when the two disagree; dative plural adds -n,
genitive singular of der/das adds -s, as German does).

| English | Deutsch | Genus | Plural | Note |
|---|---|---|---|---|
| App | App | die | Apps | |
| Server | Server | der | Server | |
| Swarm | Swarm | der | Swarms | |
| Build | Build | der | Builds | the verb is „bauen“ |
| Workflow | Workflow | der | Workflows | |
| Blueprint | Blueprint | das | Blueprints | |
| Notification channel (in a sentence, a count, search) | Kanal | der | Kanäle | |
| Notification channel (a name standing alone) | Benachrichtigungskanal | der | Benachrichtigungskanäle | page title, New button |
| Sandbox | Sandbox | die | Sandboxes | |
| Container | Container | der | Container | |
| Image | Image | das | Images | |
| Volume | Volume | das | Volumes | |
| Network (Docker's, and the chart) | Netzwerk | das | Netzwerke | never „Network“ |
| Deploy (one deploy, the noun) | Deploy | der | Deploys | „nach dem Deploy“; not „das Deployment“ |
| Stack | Stack | der | Stacks | |
| Service | Service | der | Services | |
| Task | Task | der | Tasks | |
| Node | Node | der | Nodes | |
| Config (swarm) | Config | die | Configs | |
| Secret | Secret | das | Secrets | |
| Agent | Agent | der | Agents | |
| Alert | Alert | der | Alerts | |
| Run | Run | der | Runs | never „Lauf“ |
| Stage (of a run) | Stage | die | Stages | its names are nouns: Pull, Build, Push, Start, Scan |
| Step (of a workflow) | Schritt | der | Schritte | |
| Schedule | Schedule | der | Schedules | never „Zeitplan“ |
| Trigger | Trigger | der | Trigger | |
| Webhook | Webhook | der | Webhooks | |
| Backup | Backup | das | Backups | |
| Restore | Wiederherstellung | die | Wiederherstellungen | verb „wiederherstellen“ |
| Rollback | Rollback | der | Rollbacks | verb „zurückrollen“ |
| Snapshot | Snapshot | der | Snapshots | |
| Template | Template | das | Templates | never „Vorlage“ |
| Tag | Tag | der | Tags | never alone where it reads as a day: „Image-Tag“, „Alle Tags“ |
| Token | Token | das | Tokens | |
| API key | API-Key | der | API-Keys | never bare „Key“ |
| Onboarding key | Onboarding-Key | der | Onboarding-Keys | |
| Key (cryptographic) | Schlüssel | der | Schlüssel | SSH-Schlüssel, Backup-Schlüssel, öffentlicher Schlüssel |
| Passkey | Passkey | der | Passkeys | |
| Registry | Registry | die | Registrys | |
| Repository | Repository | das | Repositorys | |
| Repo (where space is short) | Repo | das | Repos | |
| Commit | Commit | der | Commits | |
| Branch | Branch | der | Branches | |
| Release | Release | das | Releases | |
| Healthcheck | Healthcheck | der | Healthchecks | |
| Event | Event | das | Events | |
| Execution | Execution | die | Executions | |
| Log | Log | das | Logs | |
| Terminal | Terminal | das | Terminals | |
| Dashboard | Dashboard | das | Dashboards | |
| Disk (a sandbox's) | Disk | die | Disks | never „Platte“; space used is „Speicherplatz“ |
| Port | Port | der | Ports | |
| Host | Host | der | Hosts | |
| Label | Label | das | Labels | |
| Provider | Provider | der | Provider | never „Anbieter“ |
| Directory (LDAP) | Directory | das | Directorys | never „Verzeichnis“ |
| Environment (secrets) | Umgebung | die | Umgebungen | never „Environment“ |
| Approval | Freigabe | die | Freigaben | means only this |
| Grant, permission | Berechtigung | die | Berechtigungen | „Berechtigung für …“ |
| Update (the noun) | Update | das | Updates | the verb is „aktualisieren“ |
| Upgrade | Upgrade | das | Upgrades | the verb is „upgraden“ |
| Level (an alert's) | Level | das | Level | |
| Session | Sitzung | die | Sitzungen | |
| Group | Gruppe | die | Gruppen | |
| Role | Rolle | die | Rollen | |
| Account | Konto | das | Konten | |
| User | Benutzer | der | Benutzer | „Person“ in sentences |
| Policy | Richtlinie | die | Richtlinien | |
| Place (the sidebar's) | Bereich | der | Bereiche | never „Ort“ |

Without a plural: die Fleet, die Aktivität (Activity), die Uptime, der Vault, die Compose-Datei, das Dockerfile.

## Everyday German

| English | Deutsch |
|---|---|
| Settings | Einstellungen |
| Overview (a tab) | Übersicht |
| Appearance, Theme: dark / light / system | Darstellung, Modus: Dunkel / Hell / System |
| Sign in / sign out | Anmelden / Abmelden |
| Permissions: None, View, Operate, Manage | Berechtigungen: Keine, Ansehen, Bedienen, Verwalten |
| Specifics (Terminal, Attach, Inspect, Logs, Processes) | Sonderrechte (their names stay English) |
| Keyboard shortcuts | Tastenkürzel |
| Maintenance window | Wartungsfenster |
| Sidebar groups Automate, Watch | Automatisierung, Monitoring |
| Reads / Writes (API calls) | Lesezugriffe / Schreibzugriffe |

## Verbs

| English | Button | In a sentence | Never |
|---|---|---|---|
| Deploy / Redeploy | Deployen / Neu deployen | „wird deployt“, „deployt“ | Bereitstellen |
| Create | Erstellen | „erstellt“, toast „{name} erstellt“ | anlegen (except Konto, Benutzer), „ist gemacht“ |
| Generate (a value, a code, a key) | Erzeugen | „erzeugt“ | generieren |
| Delete / “goes (for good)” | Löschen | „wird (endgültig) gelöscht“ | verschwindet |
| Remove (from a list) | Entfernen | „wird entfernt“ | |
| Destroy (take an app down) | Abbauen | „wird abgebaut“ | |
| Start / Stop / Restart | Starten / Stoppen / Neu starten | „gestoppt“, „startet neu“ | beenden (for Stop) |
| Pause / Unpause | Pausieren / Fortsetzen | | |
| Pull / Push / Build | Pullen / Pushen / Bauen | „wird gepullt“, „wird gebaut“ | |
| Restore / Roll back / Revert | Wiederherstellen / Zurückrollen / Rückgängig machen | | „der Restore“ |
| Rotate / Renew | Erneuern | „wird erneuert“ | rotieren |
| Apply (a blueprint) | Anwenden | „wird angewendet“ (never „wendet an bei …“) | |
| Approve / Reject / Withdraw | Freigeben / Ablehnen / Zurückziehen | | |
| Let a waiting account in / re-enable | Freischalten / Reaktivieren | | freigeben |
| Deactivate (an account) | Deaktivieren | „deaktiviert“ | |
| Turn on / off (a setting) | Einschalten / Ausschalten | chip „An“ / „Aus“, „ist eingeschaltet“ | aktiviert, abgeschaltet |
| Pin (a key) | Pinnen | „gepinnt“ | festhalten, festlegen |
| Dial (agent and Core) | – | „verbindet sich mit …“ | anwählen |
| Share (a one-view link) | Teilen | „Link zum Teilen“ | Freigabelink |
| Inspect | Details | the permission keeps „Inspect“ | |
| Reveal (a secret) | Anzeigen | | aufdecken |
| Dismiss / Resolve (an alert) | Alert schließen | „ist behoben“, „wird automatisch geschlossen“ | löst sich (auf), erholt sich |
| Reload / Read again | Neu laden | | Neu lesen |

## States

Labels standing next to their mark, capitalised: Läuft, Gestoppt, Fehlgeschlagen, Fertig, OK, Wartet, In der
Warteschlange, Ausstehend, Wird deployt, Wird gebaut, Startet neu, Pausiert, Erstellt, Beendet, Tot, Gesund, Nicht
gesund, Unbekannt, Nicht erreichbar, Antwortet nicht, Ausgeschaltet, Teilweise, Behoben (an alert), Synchron (in
sync). A count reads as German does: „3 laufen, 1 fehlerhaft“, „1 App läuft“, „keine Container“.

## Decided once

| English | Deutsch | Why |
|---|---|---|
| Approval / grant / share link / published port | Freigabe / Berechtigung / Link zum Teilen / veröffentlicht | it is the sidebar's Approvals, so it means only that |
| Two-factor sign-in | 2FA („2FA-Code“, „2FA einrichten“); „Zwei-Faktor-Authentifizierung (2FA)“ once where it is set up | „Anmeldung in zwei Schritten“ shortens into „Zwei Schritte an“, which says nothing |
| Notification channel | „Kanal/Kanäle“ in sentences, counts, search; „Benachrichtigungskanal“ only standing alone | the 22-letter word wraps cards and is easily declined wrong |
| Loading | „… wird geladen…“, „Stand: {ago}“, „Neu laden“ | „wird gelesen“ is not what German software says; „gelesen“ only where files are read |
| Network | das Netzwerk | German Docker users say Netzwerk |
| Restore | die Wiederherstellung | „der Restore“ is not said in German UIs |
| Disk | die Disk; „Speicherplatz“ for space | „Platte“ is dated |
| API key | der API-Key; a cryptographic key is a „Schlüssel“ | „Key“ alone could mean five things |
| Recovery key, backup key, vault key, server key, agent key | Wiederherstellungsschlüssel, Backup-Schlüssel, Vault-Schlüssel, Server-Schlüssel, Agent-Schlüssel | cryptographic keys, so „Schlüssel“ everywhere; never „Recovery-Key“ or „Backup-Key“ |
| A count of keys | „3 API-Keys“, „3 Onboarding-Keys“, „3 Schlüssel“ (cryptographic only) | a count names its kind of key: `count.apiKey`, `count.onboardingKey`, `count.key` |
| Create | erstellen; „anlegen“ only for Konto and Benutzer | the verb of the German UIs people know, and of Docker's state „Erstellt“ |
| Run | der Run, die Runs | the tab's name and the word of CI tools; „Lauf“ reads as sport |
| Deploy | „deployen“ (verb), der Deploy (noun) | one noun throughout, the one the UI's buttons already say |
| A refusal | muss / darf / kann | a rule stated as a fact reads as a description, not the rule you broke |
| Resolved (alert) | Behoben; „wird automatisch geschlossen“ | a problem does not „sich auflösen“ like sugar |
| Sidebar groups, places | Automatisierung, Monitoring; Bereiche | headings are nouns; „Automate“ and „Watch“ are English verbs |
| this Vigil | diese Vigil-Instanz | „dieses Vigil“ is not German |
| typical, usually | „Typische Dauer: {duration}“; „in der Regel“ | „Antwortet typisch in“ is not grammatical |
| Vigil's English verbs: names, takes, holds, believes, way in, thing, came over, keep, by hand | verwendet, akzeptiert, enthält, vertraut, Anmeldemethode, Element (or name it), importiert, aufbewahren, manuell | the house verbs read as baby talk in German |
| In CI trust, In sync | CI-Trust, Synchron | |
| Compounds with an English part | hyphen: GitHub-App, Docker-Image, Compose-Datei, Image-Tag, SSH-Schlüssel | German joins a compound with a hyphen where one part is English |

## Never

`node scripts/i18n-check.mjs` fails on these. The first list fails at once; the second fails in a key that
`scripts/i18n/baseline.txt` does not hold (the pattern names are in brackets).

- **Always**: a select on a type, level, state or other code with a member that falls to `other`, a branch in one
  language only, a `{` or `}` left in the rendered text, or the code itself shown as a word; an `other` that puts an
  article before a word handed in; a German article that does not fit its noun („Kein App“, „Der neue Blueprint“,
  „einem Swarm-App“, „des Benachrichtigungskanäle“); `{opWords}` or `{stage}` unquoted in a German sentence; code that
  hands `kindWord()` and its kin into a message.
- **German**: a sentence, label, branch or line after a colon that starts with „Sie“/„Ihr(e)“ (`sie-start`); „nennt“
  (`nennt`); „Weg hinein“ (`weg-hinein`); „Leer sendet“ and every „Leer …t“ (`leer-verb`: write „Leer: …“); „wird/werden
  gelesen“ (`gelesen`); „Ding(e)“ (`ding`); „verschwindet“ (`verschwindet`); „gelungen“ (`gelungen`); „löst sich (auf)“
  (`loest-sich`); „zwei Schritte“ (`zwei-schritte`); „Platte“ (`platte`); „API-Schlüssel“ (`api-schluessel`);
  „Freigabelink“ (`freigabelink`); „dieses Vigil“ (`dieses-vigil`); a number handed in before a verb that does not
  change with it („{n} laufen“, `count-verb`); a key that is only a verb for code to glue on („nutzen“, `verb-key`).
- **English** (Vigil-speak, fixed in both languages): „made“ for created (`made`); „Written here“ (`written-here`);
  „away“ for unreachable (`away`); „takes“/„holds“ for what a setting accepts or contains (`takes-holds`); a short label
  that starts with „Every“ where the UI means All (`every`).

The baseline is the German writers' worklist: one line per key, its matches by language (`apps.itRuns⇥de:sie-start
de:verb-key`). Fix the message, then `node scripts/i18n-check.mjs --shrink` takes out what no longer matches. A new
match fails, and so does a line that no longer matches until it is taken out. A match that is right in context stays
with a reason after ` # `; the cap at the top counts the lines without one, and only --shrink changes it, downward.

## Typography

- Nouns capitalised; sentence case otherwise. Quotes „so“, nested ‚so‘. Ellipsis … straight after the word
  („Runs werden geladen…“). Dash – with spaces for an aside.
- A number and its unit keep together with a no-break space („2 GB“, „5 %“, „z. B.“); the formatters (`fmt()`) write
  numbers, sizes, durations, dates („23.11.2026, 18:40“) and lists („A, B und C“). A message never writes its own
  decimal point.
