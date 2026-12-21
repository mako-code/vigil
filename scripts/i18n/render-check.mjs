/**
 * What German needs from a message that is built from parts (docs/i18n/GLOSSARY.de.md › Sätze mit Platzhaltern), as
 * functions scripts/i18n-check.mjs runs on the catalogs and packages/web/test/i18n-render.test.ts runs on planted
 * messages:
 *
 * - `selectProblems`: every select on a known code (a resource type, a permission or alert level, a container state, a
 *   swarm object …) is rendered for every member in both languages. It fails on a member that falls to `other`, a
 *   branch in one language only, a `{` or `}` left in the text, the code itself shown as a word, and a German article
 *   that does not fit the noun's gender (`articleProblems`).
 * - `otherGuessProblems`: a German `other` branch that puts an article or adjective before a word handed in
 *   (`other {Der neue {word}}`) guesses a gender.
 * - `opQuoteProblems`: an op or stage name in a German sentence is quoted („„{opWords}“ fehlgeschlagen“).
 * - `kindWordSites`: code that hands a type's word into a message (`t('x', { word: kindWord(type) })`) instead of the
 *   type itself.
 * - `bannedMatches`: the words and patterns the glossary's Never list names, per key; scripts/i18n/baseline.txt holds
 *   the matches found when the check came in, and may only shrink.
 */
import { compile, formatMessage } from '../../packages/shared/src/i18n/message.ts';
import { RESOURCE_TYPES, PERMISSION_LEVELS, SEVERITY_LEVELS } from '../../packages/shared/src/common.ts';
import { NOUNS_DE } from '../../packages/shared/src/i18n/nouns.ts';
import { IMPORT_LIST_KINDS } from '../../packages/shared/src/import.ts';

/**
 * The codes a select chooses between. A select is on a domain when it names two of its members (one, for a select on
 * one of its `params`) and no more other names than members (or three members at least), or when OVERRIDES says so;
 * then each select on it has a branch for every member. `same`: codes that are also the word in that language, so
 * seeing them in the text is right (English lower-case codes are its words: `running`).
 */
const TYPE_WORDS = ['Server', 'Swarm', 'App', 'Build', 'Workflow', 'Blueprint', 'Sandbox', 'System'];
const LEVELS = PERMISSION_LEVELS.filter((l) => l !== 'None');
const DOMAINS = {
  type: { members: [...RESOURCE_TYPES], params: ['type', 'kind', 'targetType', 'target_type'], same: { en: TYPE_WORDS, de: TYPE_WORDS } },
  place: { members: ['Server', 'Swarm'], params: [], same: { en: TYPE_WORDS, de: TYPE_WORDS } },
  permission: { members: LEVELS, params: ['level', 'access'], same: { en: LEVELS, de: [] } },
  alertLevel: { members: [...SEVERITY_LEVELS], params: [], same: { en: [...SEVERITY_LEVELS], de: ['Ok'] } },
  severity: { members: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'], params: ['severity'], same: { en: [], de: [] } },
  severityLower: { members: ['critical', 'high', 'medium', 'low'], params: [], same: { en: [], de: [] } },
  containerState: {
    members: ['running', 'paused', 'exited', 'created', 'restarting', 'removing', 'dead'],
    params: ['state'],
    same: { en: [], de: [] },
  },
  swarmItem: { members: ['config', 'secret'], params: ['word', 'kind'], same: { en: [], de: [] } },
  swarmObject: { members: ['node', 'service', 'task', 'stack', 'config', 'secret'], params: [], same: { en: [], de: [] } },
  deployKind: { members: ['app', 'build', 'workflow', 'blueprint'], params: [], same: { en: [], de: [] } },
  deployFrom: { members: ['app', 'blueprint'], params: [], same: { en: [], de: [] } },
  importList: { members: [...IMPORT_LIST_KINDS], params: [], same: { en: IMPORT_LIST_KINDS.filter((k) => k !== 'repos'), de: [] } },
};

/** a select whose domain is narrower than the members it names suggest: `key#param` → domain */
const OVERRIDES = {
  // a place an app runs on: Core passes Server or Swarm (resources.ts keyPlace, sync-format.ts scope targets)
  'err.resources.keyCannotAttach#type': 'place',
  'err.resources.keyReachesNotPlace#type': 'place',
  'err.resources.keyWhoLastSavedNoReach#type': 'place',
  'err.sync.noScopeTarget#kind': 'place',
  'secretuse.hostSectionLine#kind': 'place',
  // a severity a scan holds a deploy at: CRITICAL or HIGH (scan-policy.ts)
  'parts.sevFindingsVHoldUp#sev': 'severity2',
  // where a deploy's GitHub App trigger comes from: an app's or a blueprint's (DeploySafety.tsx describeIn)
  'parts.trigSentence#from': 'deployFrom',
  // a list an importer read only the start of: Core passes one of IMPORT_LIST_KINDS (shared/src/import.ts)
  'importer.warn.truncated#kind': 'importList',
};
const NARROW = { severity2: { members: ['CRITICAL', 'HIGH'], params: [], same: { en: [], de: [] } } };

/** every select in a message: param → the branch names (without `other`) of each select on it */
function selectsOf(src) {
  const out = new Map();
  const walk = (nodes) => {
    for (const n of nodes) {
      if (typeof n === 'string' || n.k === 'hash' || n.k === 'arg') continue;
      if (n.k === 'tag') walk(n.body);
      else {
        if (n.k === 'select') {
          const all = out.get(n.name) ?? [];
          all.push(new Set(Object.keys(n.cases).filter((c) => c !== 'other')));
          out.set(n.name, all);
        }
        for (const c of Object.values(n.cases)) walk(c);
      }
    }
  };
  walk(compile(src));
  return out;
}

/** the plural params of a message, and its plain values */
function argsOf(src) {
  const plurals = new Set();
  const args = new Set();
  const walk = (nodes) => {
    for (const n of nodes) {
      if (typeof n === 'string' || n.k === 'hash') continue;
      if (n.k === 'arg') args.add(n.name);
      else if (n.k === 'tag') walk(n.body);
      else {
        if (n.k === 'plural') plurals.add(n.name);
        for (const c of Object.values(n.cases)) walk(c);
      }
    }
  };
  walk(compile(src));
  return { plurals, args };
}

function domainOf(key, param, names) {
  const o = OVERRIDES[`${key}#${param}`];
  if (o) return { name: o, ...(DOMAINS[o] ?? NARROW[o]) };
  let best;
  for (const [name, d] of Object.entries(DOMAINS)) {
    if (name === 'place') continue;
    const hit = d.members.filter((m) => names.has(m)).length;
    const need = d.params.includes(param) ? 1 : 2;
    if (hit < 3 && names.size - hit > hit) continue;
    if (hit >= need && (!best || hit > best.hit || (hit === best.hit && d.members.length < best.members.length)))
      best = { name, hit, ...d };
  }
  return best;
}

const ARTICLE_WORDS = {
  m: { bad: ['die', 'das', 'eine', 'einer', 'keine', 'keiner', 'diese', 'seine', 'jede'], weakBad: ['die', 'das'] },
  f: {
    bad: [
      'den',
      'dem',
      'des',
      'das',
      'ein',
      'einen',
      'einem',
      'eines',
      'kein',
      'keinen',
      'keinem',
      'keines',
      'diesen',
      'diesem',
      'dieses',
      'sein',
      'seinen',
      'seinem',
      'jeden',
      'jedem',
      'jedes',
    ],
    weakBad: ['der', 'den', 'das'],
  },
  n: {
    bad: [
      'der',
      'den',
      'die',
      'eine',
      'einer',
      'einen',
      'keine',
      'keiner',
      'keinen',
      'dieser',
      'diesen',
      'diese',
      'seine',
      'seinen',
      'jeder',
      'jede',
      'jeden',
    ],
    weakBad: ['der', 'die', 'den'],
  },
};
const SAME_PLURAL_SKIP = ['die', 'der', 'den', 'keine', 'keiner', 'diese', 'dieser', 'diesen', 'seine', 'jede'];
/** an article in both cases: `der|Der` (the check is case-sensitive, so a noun is never read as an adjective) */
const either = (xs) => xs.flatMap((a) => [a, a.charAt(0).toUpperCase() + a.slice(1)]).join('|');
/** an adjective between article and noun: lower case, ending -e/-en/-em/-er/-es, and not an article or a possessive */
const ADJ = `(?:(?!(?:der|die|das|den|dem|des|eine?[mnrs]?|keine?[mnrs]?|meine?[mnrs]?|deine?[mnrs]?|seine?[mnrs]?|ihre?[mnrs]?|unsere?[mnrs]?|eure?[mnrs]?|jede[mnrs]?|diese[mnrs]?)\\s)\\p{Ll}{2,}e[mnrs]?\\s+)`;
/** not right after a definite article: „Der eine Service“ (eine is an adjective there) */
const NOT_AFTER_ARTICLE = `(?<!\\b(?:${either(['der', 'die', 'das', 'den', 'dem', 'des'])})\\s)`;
const nounRes = Object.values(NOUNS_DE)
  .filter((n, i, all) => all.findIndex((x) => x.sg === n.sg) === i)
  .map((n) => {
    const plural = n.pl === n.sg;
    const bad = ARTICLE_WORDS[n.g].bad.filter((a) => !(plural && SAME_PLURAL_SKIP.includes(a)));
    const weakBad = ARTICLE_WORDS[n.g].weakBad.filter((a) => !(plural && SAME_PLURAL_SKIP.includes(a)));
    // an article right before the noun, or one with an adjective between (`kein neuer App`)
    const direct = new RegExp(`(?<!,\\s)${NOT_AFTER_ARTICLE}\\b(${either(bad)})\\s+${ADJ}?${n.sg}(?![\\p{L}-])`, 'gu');
    // der/die/das and an adjective in -e: the nominative, which only fits the noun's own article (`der neue App`)
    const weak = new RegExp(
      `\\b(${either(weakBad)})\\s+(?!(?:eine|keine|meine|deine|seine|ihre|unsere|eure|jede|diese)\\s)\\p{Ll}{2,}e\\s+${n.sg}(?![\\p{L}-])`,
      'gu',
    );
    return { n, direct, weak };
  });

/** German articles that do not fit their noun's gender: „Kein App“, „der neue Blueprint“, „einem Swarm-App“ */
function articleProblems(text) {
  const out = [];
  for (const { n, direct, weak } of nounRes) {
    for (const m of text.matchAll(direct)) out.push(`„${m[0]}“ (${n.sg} is ${{ m: 'der', f: 'die', n: 'das' }[n.g]})`);
    for (const m of text.matchAll(weak))
      if (!out.some((o) => o.startsWith(`„${m[0]}`))) out.push(`„${m[0]}“ (${n.sg} is ${{ m: 'der', f: 'die', n: 'das' }[n.g]})`);
  }
  // a singular article before a plural: „des Benachrichtigungskanäle“, „eines Kanäle“
  for (const { n } of nounRes) {
    if (n.pl === n.sg) continue;
    // the genitive of a loanword is its plural („des Swarms“): a genitive article before it is right
    const arts = [
      'einem',
      'keinem',
      'diesem',
      'ein',
      'einen',
      'kein',
      'keinen',
      ...(n.gen === n.pl ? [] : ['des', 'eines', 'keines', 'dieses']),
    ];
    const re = new RegExp(`${NOT_AFTER_ARTICLE}\\b(${either(arts)})\\s+${ADJ}?${n.pl}(?![\\p{L}-])`, 'gu');
    for (const m of text.matchAll(re)) out.push(`„${m[0]}“ (a singular article before the plural ${n.pl})`);
  }
  // a compound takes the last part's gender: „einem Swarm-App“
  for (const m of text.matchAll(
    /\b([Dd]en|[Dd]em|[Dd]es|[Ee]in|[Ee]inen|[Ee]inem|[Ee]ines|[Kk]ein|[Kk]einen|[Kk]einem)\s+\p{L}+-App(?![\p{L}-])/gu,
  ))
    out.push(`„${m[0]}“ (App is die)`);
  return out;
}

const sample = (name, plurals, n) => (plurals.has(name) ? n : `‹${name}›`);
function render(src, values, lang) {
  return formatMessage(src, values, lang);
}
/** what a member's own code looks like when it shows through: the code as a whole word */
const shows = (text, code) => new RegExp(`(?<![\\p{L}‹])${code}(?![\\p{L}›])`, 'u').test(text);

/**
 * Selects on a known code, rendered for every member in both languages (see the top of this file). `en`, `de`:
 * key → message. One line per problem.
 */
export function selectProblems({ en, de, label = '' }) {
  const out = [];
  const p = label ? `${label}: ` : '';
  for (const [k, ev] of Object.entries(en)) {
    const dv = de[k];
    if (dv === undefined) continue;
    let se, sd;
    try {
      se = selectsOf(ev);
      sd = selectsOf(dv);
    } catch {
      continue; // an invalid message is reported by catalogProblems
    }
    for (const param of new Set([...se.keys(), ...sd.keys()])) {
      const union = (xs) => new Set((xs ?? []).flatMap((x) => [...x]));
      const a = union(se.get(param));
      const b = union(sd.get(param));
      for (const x of a) if (!b.has(x)) out.push(`${p}${k}: {${param}} has a branch ${x} in en and not in de`);
      for (const x of b) if (!a.has(x)) out.push(`${p}${k}: {${param}} has a branch ${x} in de and not in en`);
      const d = domainOf(k, param, new Set([...a, ...b]));
      if (!d) continue;
      for (const [lang, src, each] of [
        ['en', ev, se.get(param) ?? []],
        ['de', dv, sd.get(param) ?? []],
      ]) {
        const missing = [...new Set(each.flatMap((names) => d.members.filter((m) => !names.has(m))))];
        if (missing.length)
          out.push(`${p}${k}: {${param}} (${d.name}) in ${lang} has no branch for ${missing.join(', ')}: each falls to other`);
        const { plurals, args } = argsOf(src);
        for (const m of d.members) {
          for (const n of plurals.size ? [1, 2] : [1]) {
            const values = {};
            for (const x of [...args, ...plurals]) values[x] = sample(x, plurals, n);
            values[param] = m;
            let text;
            try {
              text = render(src, values, lang);
            } catch (e) {
              out.push(`${p}${k} (${lang}, ${param}=${m}): does not render: ${e.message}`);
              continue;
            }
            if (/[{}]/.test(text)) out.push(`${p}${k} (${lang}, ${param}=${m}): a brace is left in „${text}“`);
            if (!d.same[lang].includes(m) && shows(text.replace(/‹[^›]*›/g, ''), m) && !(lang === 'en' && m === m.toLowerCase()))
              out.push(`${p}${k} (${lang}, ${param}=${m}): the code ${m} is shown as a word: „${text}“`);
            if (lang === 'de') for (const x of articleProblems(text)) out.push(`${p}${k} (de, ${param}=${m}): ${x} in „${text}“`);
          }
        }
      }
    }
  }
  return [...new Set(out)];
}

const DETERMINER =
  'der|die|das|den|dem|des|ein|eine|einen|einem|einer|eines|kein|keine|keinen|keinem|keiner|keines|dieser|diese|dieses|diesen|diesem|sein|seine|seinen|seinem|ihr|ihre|ihren|ihrem|jeder|jede|jedes|jeden|jedem|neuer|neue|neues|neuen|ersten|erste|erster|erstes';
const OTHER_GUESS = new RegExp(`\\bother\\s*\\{\\s*(?:\\p{L}+\\s+)?(?:${DETERMINER})\\s+\\{\\w+\\}`, 'iu');
/** German `other` branches that put an article before a word handed in (they guess its gender) */
export function otherGuessProblems(de, label = '') {
  const p = label ? `${label}: ` : '';
  return Object.entries(de)
    .filter(([, v]) => OTHER_GUESS.test(v))
    .map(
      ([k, v]) =>
        `${p}${k}: an other branch guesses the gender of a word handed in („${OTHER_GUESS.exec(v)[0]}“): name every member with its own article`,
    );
}

const OP_PARAMS = ['opWords', 'stage'];
/** German sentences with an op or stage name that is not quoted */
export function opQuoteProblems(de, label = '') {
  const p = label ? `${label}: ` : '';
  const out = [];
  for (const [k, v] of Object.entries(de)) {
    for (const name of OP_PARAMS) {
      // quoted, or a label: the name first before a colon (`{stage}: …`), or last after a dot (`web · {opWords}`)
      const label = new RegExp(`^\\{${name}\\}:|· \\{${name}\\}$`, 'u');
      const re = new RegExp(`(.?)\\{${name}\\}(.?)`, 'gu');
      for (const m of v.matchAll(re))
        if (!(m[1] === '„' && m[2] === '“') && !label.test(v))
          out.push(`${p}${k}: {${name}} is not quoted („{${name}}“): an op's name is a label, never a sentence's subject`);
    }
  }
  return [...new Set(out)];
}

const KIND_FN = /\b(kindWord|kindWords|kindName|kindNames|kindA|kindCount)\(/;
/** code that hands a type's word into a message: `t('x', { word: kindWord(type) })` (each call's own values) */
export function kindWordSites(files /* [{ name, code }] */) {
  const out = [];
  for (const f of files) {
    f.code.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/\bt\(\s*'([\w.]+)'\s*,\s*\{/g)) {
        const rest = line.slice(m.index + m[0].length);
        const end = rest.indexOf('})');
        const fn = KIND_FN.exec(end === -1 ? rest : rest.slice(0, end));
        if (fn) out.push(`${f.name}:${i + 1} ${m[1]}: hands ${fn[1]}() into a message: pass the type and select on it`);
      }
    });
  }
  return out;
}

/**
 * The glossary's Never list as patterns, by language. Each is a heuristic: a match that is right in context stays in
 * the baseline with a reason after `#`.
 */
const BANNED = {
  de: {
    // a sentence, a label, a line after a colon or a select branch that starts with the formal-looking Sie/Ihr
    'sie-start': /(?:^|[.!?:]\s+|<\w+>)(?:Sie|Ihr|Ihre|Ihren|Ihrem|Ihrer|Ihres)\b/mu,
    nennt: /\b(?:nennt|Nenne)\b/u,
    'weg-hinein': /\bWeg hinein\b/iu,
    'leer-verb': /\bLeer\s+\p{Ll}+t\b/u,
    gelesen: /\b(?:wird|werden)\s+(?:\p{L}+\s+)?gelesen\b/iu,
    ding: /\bDinge?n?\b/u,
    verschwindet: /\bverschwinde[nt]\b/iu,
    gelungen: /\bgelungen\b/iu,
    'loest-sich': /\blöst\s+(?:sich|\p{L}+\s+sich)\b|\bsich\s+auf(?:löst|lösen)\b/iu,
    'zwei-schritte': /\bzwei Schritte/iu,
    platte: /\bPlatte\b/u,
    'api-schluessel': /\bAPI-Schlüssel/u,
    freigabelink: /\bFreigabelink/iu,
    'dieses-vigil': /\bdieses Vigil\b/iu,
    // a number handed in, then a finite verb that does not change with it („{n} laufen“): say it with a plural
    // a finite verb in a key of its own, for code to put after a count or a name (`volume.uses` „nutzen“)
    // (the whole message: a lower-case verb, or a pronoun and a verb; a button's infinitive starts with a capital)
    'verb-key':
      /^(?:(?:er|sie|es|Er|Sie|Es)\s+)?(?:laufen|läuft|warten|wartet|nutzen|nutzt|fehlen|fehlt|gehen|geht|brauchen|braucht|starten|startet)$/u,
    'count-verb':
      /(?<!\bvon\s)\{(?:n|t|count|running|alive|total|waiting|failed|held|stopped|\w*[cC]ount\d?|\w*_running)\}\s+(?:\p{L}+\s+)?(?:laufen|läuft|warten|wartet|sind|ist|haben|hat|fehlen|fehlt|werden|wird|können|kann|könnten|brauchen|braucht|nutzen|nutzt|gehen|geht|kommen|kommt|passen|passt|dürfen|darf|müssen|muss|stehen|steht|bleiben|bleibt)\b/u,
  },
  en: {
    made: /\bmade\b|^Make\b/u,
    'written-here': /\bWritten here\b/iu,
    // "away" for unreachable: "1 away", "is away", a state word standing alone
    away: /(?:\b(?:is|are|went|goes|go|#|\d+)|\}|^)\s*away\b/iu,
    // a setting or field that "takes" or "holds" something (it accepts, contains): name what it does
    'takes-holds': /\b(?:holds|takes)\b(?!\s+(?:a while|a moment|about|up to|longer|effect|place|over|\d|#|\{))/iu,
    // a label (a few words, no full stop) that says Every where it means All
    every: /^Every(?:\s+[^\s.:;!?]+){1,4}$/mu,
  },
};

/**
 * A message's words with its syntax taken out: each select or plural branch on a line of its own (so `^` is where a
 * branch starts), a value a mark (`Kein {word}` → `Kein ‹›`).
 */
const plainText = (v) =>
  v
    .replace(/\{\w+\}/g, '‹›')
    .replace(/\{\s*\w+\s*,\s*(?:select|plural)\s*,/g, '\n')
    .replace(/[\w=]+\s*\{/g, '\n')
    .replace(/\}/g, '\n');
/** the patterns that read the message as written (a value's name is what they look at) */
const RAW = new Set(['count-verb', 'verb-key']);

/** each key's matches in both languages: key → ['de:sie-start', 'en:made', …] */
export function bannedMatches({ en, de }) {
  const out = new Map();
  for (const [lang, cat] of [
    ['de', de],
    ['en', en],
  ]) {
    for (const [k, v] of Object.entries(cat)) {
      if (typeof v !== 'string') continue;
      const text = plainText(v);
      for (const [n, re] of Object.entries(BANNED[lang]))
        if (re.test(RAW.has(n) ? v : text)) out.set(k, [...(out.get(k) ?? []), `${lang}:${n}`]);
    }
  }
  return out;
}

/** German messages with an article that does not fit its noun (the whole catalog, every branch) */
export function catalogArticleProblems(de, label = '') {
  const p = label ? `${label}: ` : '';
  const out = [];
  for (const [k, v] of Object.entries(de)) for (const x of articleProblems(plainText(v))) out.push(`${p}${k}: ${x}`);
  return out;
}

/**
 * The baseline (scripts/i18n/baseline.txt): a line `# cap <n>`, then one line per key, `<key>⇥<lang>:<pattern> … [# why]`
 * (a tab after the key: a key may hold spaces, `stage.Compose up`). `cap` is the number of lines without a reason it may hold: --shrink lowers it, nothing raises it, so the
 * list only shrinks. A line with a reason is a match that is right in context.
 */
export function parseBaseline(text) {
  const lines = new Map();
  let cap = Infinity;
  for (const raw of text.split('\n')) {
    const c = /^#\s*cap\s+(\d+)/.exec(raw);
    if (c) {
      cap = Number(c[1]);
      continue;
    }
    if (!raw.trim() || raw.startsWith('#')) continue;
    const at = raw.indexOf(' # ');
    const body = at === -1 ? raw : raw.slice(0, at);
    const why = at === -1 ? undefined : raw.slice(at + 3).trim();
    const tab = body.indexOf('\t');
    if (tab === -1) continue;
    lines.set(body.slice(0, tab), {
      patterns: new Set(
        body
          .slice(tab + 1)
          .trim()
          .split(/\s+/),
      ),
      why,
    });
  }
  return { lines, cap };
}

/**
 * The matches against the baseline: one that is not in it is new (a failure); a baselined pattern that no longer
 * matches is stale (a failure until the line shrinks); more lines without a reason than the cap is a failure.
 * `text`: the baseline as --shrink writes it (stale patterns out, the cap at what is left).
 */
export function compareBaseline(matches /* Map<key, string[]> */, { lines, cap }, header = '') {
  const fresh = [];
  const stale = [];
  const kept = [];
  for (const [key, pats] of matches) {
    const b = lines.get(key);
    for (const x of pats) if (!b?.patterns.has(x)) fresh.push(`${key}: ${x}`);
  }
  for (const [key, b] of [...lines].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const now = new Set(matches.get(key) ?? []);
    const still = [...b.patterns].filter((x) => now.has(x));
    for (const x of b.patterns) if (!now.has(x)) stale.push(`${key}: ${x}`);
    if (still.length) kept.push({ key, line: `${key}\t${still.join(' ')}${b.why ? ` # ${b.why}` : ''}`, why: b.why });
  }
  const unexplained = [...lines.values()].filter((b) => !b.why).length;
  const over = unexplained > cap ? unexplained - cap : 0;
  const newCap = kept.filter((x) => !x.why).length;
  const text = `${header}# cap ${newCap}\n${kept.map((x) => `${x.line}\n`).join('')}`;
  return { fresh, stale, over, text, size: kept.length };
}
