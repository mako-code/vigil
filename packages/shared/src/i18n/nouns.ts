/**
 * What a sentence needs to know about each resource type's noun, in each language (docs/i18n/GLOSSARY.de.md › Nomen):
 * the German gender, singular, genitive and plural forms; the English word and its article. A message never puts a
 * type word under an article of its own: it selects on the type code with one branch per type, each the whole phrase
 * (`scripts/i18n/select.mjs` writes such a select from this table). `scripts/i18n-check.mjs` renders every type select
 * for every type and checks each German article against the gender here.
 */
import { RESOURCE_TYPES, type ResourceType } from '../common.ts';

type Gender = 'm' | 'f' | 'n';
type Case = 'nom' | 'acc' | 'dat' | 'gen';

export interface NounDe {
  g: Gender;
  /** in a sentence: „Kanal“ */
  sg: string;
  /** standing alone (a title, the New button): „Benachrichtigungskanal“ */
  name: string;
  /** genitive singular: „des Servers“, „der App“ */
  gen: string;
  pl: string;
  /** dative plural: „den Servern“, „den Apps“ */
  datPl: string;
}
export interface NounEn {
  sg: string;
  name: string;
  pl: string;
  /** "an" before it */
  an?: boolean;
}

const de = (g: Gender, sg: string, pl: string, o: Partial<NounDe> = {}): NounDe => ({
  g,
  sg,
  name: sg,
  gen: g === 'f' ? sg : `${sg}s`,
  pl,
  datPl: /[ns]$/.test(pl) ? pl : `${pl}n`,
  ...o,
});

/** the resource types' German nouns */
export const TYPE_NOUNS_DE: Record<ResourceType, NounDe> = {
  Server: de('m', 'Server', 'Server'),
  Swarm: de('m', 'Swarm', 'Swarms'),
  App: de('f', 'App', 'Apps'),
  Build: de('m', 'Build', 'Builds'),
  Workflow: de('m', 'Workflow', 'Workflows'),
  Blueprint: de('n', 'Blueprint', 'Blueprints'),
  NotificationChannel: de('m', 'Kanal', 'Kanäle', { name: 'Benachrichtigungskanal' }),
  Sandbox: de('f', 'Sandbox', 'Sandboxes'),
};

/** the resource types' English nouns */
export const TYPE_NOUNS_EN: Record<ResourceType, NounEn> = {
  Server: { sg: 'server', name: 'Server', pl: 'servers' },
  Swarm: { sg: 'swarm', name: 'Swarm', pl: 'swarms' },
  App: { sg: 'app', name: 'App', pl: 'apps', an: true },
  Build: { sg: 'build', name: 'Build', pl: 'builds' },
  Workflow: { sg: 'workflow', name: 'Workflow', pl: 'workflows' },
  Blueprint: { sg: 'blueprint', name: 'Blueprint', pl: 'blueprints' },
  NotificationChannel: { sg: 'notification channel', name: 'Notification channel', pl: 'notification channels' },
  Sandbox: { sg: 'sandbox', name: 'Sandbox', pl: 'sandboxes' },
};

/**
 * Other nouns a German sentence puts an article before (glossary › Nomen), for the article check: the resource
 * types' and the Docker and Vigil words people read most.
 */
export const NOUNS_DE: Record<string, NounDe> = {
  ...Object.fromEntries(RESOURCE_TYPES.map((t) => [t, TYPE_NOUNS_DE[t]])),
  Benachrichtigungskanal: de('m', 'Benachrichtigungskanal', 'Benachrichtigungskanäle'),
  Container: de('m', 'Container', 'Container'),
  Image: de('n', 'Image', 'Images'),
  Volume: de('n', 'Volume', 'Volumes'),
  Netzwerk: de('n', 'Netzwerk', 'Netzwerke'),
  Stack: de('m', 'Stack', 'Stacks'),
  Service: de('m', 'Service', 'Services'),
  Task: de('m', 'Task', 'Tasks'),
  Node: de('m', 'Node', 'Nodes'),
  Config: de('f', 'Config', 'Configs'),
  Secret: de('n', 'Secret', 'Secrets'),
  Agent: de('m', 'Agent', 'Agents', { gen: 'Agents' }),
  Alert: de('m', 'Alert', 'Alerts'),
  Run: de('m', 'Run', 'Runs'),
  Deploy: de('m', 'Deploy', 'Deploys'),
  Schedule: de('m', 'Schedule', 'Schedules'),
  Webhook: de('m', 'Webhook', 'Webhooks'),
  Backup: de('n', 'Backup', 'Backups'),
  Template: de('n', 'Template', 'Templates'),
  Token: de('n', 'Token', 'Tokens'),
  'API-Key': de('m', 'API-Key', 'API-Keys'),
  Registry: de('f', 'Registry', 'Registrys'),
  Repository: de('n', 'Repository', 'Repositorys'),
  Repo: de('n', 'Repo', 'Repos'),
  Event: de('n', 'Event', 'Events'),
  Log: de('n', 'Log', 'Logs'),
  Terminal: de('n', 'Terminal', 'Terminals'),
  Dashboard: de('n', 'Dashboard', 'Dashboards'),
  Disk: de('f', 'Disk', 'Disks'),
  Update: de('n', 'Update', 'Updates'),
  Upgrade: de('n', 'Upgrade', 'Upgrades'),
};

const ARTICLES: Record<string, Record<Case, [string, string, string]>> = {
  // m, f, n
  def: { nom: ['der', 'die', 'das'], acc: ['den', 'die', 'das'], dat: ['dem', 'der', 'dem'], gen: ['des', 'der', 'des'] },
  ein: { nom: ['ein', 'eine', 'ein'], acc: ['einen', 'eine', 'ein'], dat: ['einem', 'einer', 'einem'], gen: ['eines', 'einer', 'eines'] },
  kein: {
    nom: ['kein', 'keine', 'kein'],
    acc: ['keinen', 'keine', 'kein'],
    dat: ['keinem', 'keiner', 'keinem'],
    gen: ['keines', 'keiner', 'keines'],
  },
  dies: {
    nom: ['dieser', 'diese', 'dieses'],
    acc: ['diesen', 'diese', 'dieses'],
    dat: ['diesem', 'dieser', 'diesem'],
    gen: ['dieses', 'dieser', 'dieses'],
  },
  sein: {
    nom: ['sein', 'seine', 'sein'],
    acc: ['seinen', 'seine', 'sein'],
    dat: ['seinem', 'seiner', 'seinem'],
    gen: ['seines', 'seiner', 'seines'],
  },
  jed: {
    nom: ['jeder', 'jede', 'jedes'],
    acc: ['jeden', 'jede', 'jedes'],
    dat: ['jedem', 'jeder', 'jedem'],
    gen: ['jedes', 'jeder', 'jedes'],
  },
};
/** an article by its masculine form, which names its case too: der nom, den acc, dem dat, des gen; ein, einen … */
const TOKENS: Record<string, [string, Case]> = {};
for (const [kind, cases] of Object.entries(ARTICLES))
  for (const [c, forms] of Object.entries(cases) as [Case, string[]][]) TOKENS[forms[0]!] ??= [kind, c];
// `dieses` is the genitive of dieser; `{dieses}` would be ambiguous with the neuter, so the genitive token is `{dieses:gen}`
TOKENS['dieses:gen'] = ['dies', 'gen'];
delete TOKENS.dieses;
const G = { m: 0, f: 1, n: 2 } as const;
/** an adjective's ending after an article of this kind, in this case and gender */
function ending(kind: string | undefined, c: Case, g: Gender): string {
  if (c === 'dat' || c === 'gen') return 'en';
  if (kind === 'def' || kind === 'dies' || kind === 'jed') return c === 'acc' && g === 'm' ? 'en' : 'e';
  // after ein, kein, sein (and with no article): the strong ending where the article has none
  if (c === 'acc' && g === 'm') return 'en';
  return g === 'm' ? 'er' : g === 'f' ? 'e' : 'es';
}
const cap = (s: string, like: string) => (/^\p{Lu}/u.test(like) ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * One type's phrase from a template, in German: `{der}`/`{den}`/`{dem}`/`{des}`, `{ein}`/`{einen}`…, `{kein}`…,
 * `{dieser}`/`{diesen}`/`{diesem}`/`{dieses:gen}`, `{sein}`…, `{jeder}`… (an article by its masculine form, capital
 * when written with one), `{adj:neu}` (the adjective with the ending of the article before it), `{N}` the noun,
 * `{N:name}` its name standing alone, `{N:gen}`, `{N:pl}`, `{N:pl:dat}`. Anything else is kept as written.
 */
export function phraseDe(template: string, n: NounDe): string {
  let last: [string | undefined, Case] = [undefined, 'nom'];
  return template.replace(/\{([^{}]+)\}/g, (all, tok: string) => {
    const lower = tok.charAt(0).toLowerCase() + tok.slice(1);
    const art = TOKENS[lower];
    if (art) {
      last = art;
      return cap(ARTICLES[art[0]]![art[1]][G[n.g]], tok);
    }
    const adj = /^adj:(\p{L}+)$/u.exec(lower);
    if (adj) return cap(adj[1] + ending(last[0], last[1], n.g), tok.slice(4));
    switch (tok) {
      case 'N':
        return n.sg;
      case 'N:name':
        return n.name;
      case 'N:gen':
        return n.gen;
      case 'N:pl':
        return n.pl;
      case 'N:pl:dat':
        return n.datPl;
    }
    return all;
  });
}

/** One type's phrase from a template, in English: `{a}`/`{A}` (a or an), `{N}`, `{N:name}`, `{N:pl}`, `{N:Pl}`. */
function phraseEn(template: string, n: NounEn): string {
  return template.replace(/\{([^{}]+)\}/g, (all, tok: string) => {
    switch (tok) {
      case 'a':
        return n.an ? 'an' : 'a';
      case 'A':
        return n.an ? 'An' : 'A';
      case 'N':
        return n.sg;
      case 'N:name':
        return n.name;
      case 'N:pl':
        return n.pl;
      case 'N:Pl':
        return n.pl.charAt(0).toUpperCase() + n.pl.slice(1);
    }
    return all;
  });
}

/** `{param, select, Server {…} … other {{param}}}`: the template said for every resource type */
export function typeSelect(lang: 'en' | 'de', template: string, param = 'type'): string {
  const branches = RESOURCE_TYPES.map(
    (t) => `${t} {${lang === 'de' ? phraseDe(template, TYPE_NOUNS_DE[t]) : phraseEn(template, TYPE_NOUNS_EN[t])}}`,
  );
  return `{${param}, select, ${branches.join(' ')} other {{${param}}}}`;
}
