// English left on a German page, as a check a page's own e2e runs (the logic of e2e/i18n-leaks.mjs, which reads every
// route, made into a module a script can call on the page it has open). What is English: a word on the lists below in
// a line that is not German. Not a leak: the words German uses as the glossary gives them (docs/i18n/GLOSSARY.de.md ›
// Nomen: the German word and its plural, such as Secret, Secrets, Alert, Run),
// e2e/i18n-allow.txt, the names people gave things (`names`), environment variable names, and what is not language
// (pre, code, editors, logs, kbd, anything set in monospace, [translate=no], [lang=en], fields' own values).
//   const leaks = await germanLeaks(page, { names: ['dash-web', 'admin'] });   // [{ line, words }]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');

// words that are English and not German (German homographs are left out: in, an, so, man, will, die, war, was, hat,
// also, bald, fast, kind, rot, list, art, last, start, still, see, gift, arm, rate, hell, bad, alt, top, alle, oft)
const ENGLISH = new Set(
  // function words
  (
    'a the and of to for with from by on at is are were not no yet this that these those its it their there here when where which who what whose ' +
    'into onto about over under after before until while only just already again now then than since ago every each any some more most less ' +
    'you your yours our we they them he she him her my me if or but because how why been being does did done has have had cannot can may must ' +
    'should would could shall up down out off one two three four five six seven eight nine ten ' +
    // the UI's common words
    'running stopped failed failing deployed deploying building built pulled pushed created removed added changed saved deleted ' +
    'never none none yes open opens close closed show shows hide new old next first latest between seconds minutes hours days weeks months ' +
    'make made makes take takes taken give gives given keep keeps kept see seen read reads write writes stop stops started ' +
    'settings search save cancel delete remove add edit copy copied paste value key time date error errors warning warnings user users group groups ' +
    'password enabled disabled loading reading everything nothing something anything always today yesterday tomorrow back step page pages row rows ' +
    'result results secret change changes create update updated updates waiting pending unknown healthy unhealthy available ready empty ' +
    'more less all show hide clear clears move moves drag press hold pick picked choose chosen select selected unselect ' +
    'resources branch under permission permissions nothing'
  )
    .split(/\s+/)
    .filter(Boolean),
);
// German words that tell a German line (a German line may carry an English term or a name)
const GERMAN = new Set(
  (
    'der die das den dem des ein eine einen einem einer eines und oder nicht kein keine keinen ist sind war wird werden ' +
    'wurde mit von für auf aus bei nach über unter vor zu zum zur im am vom ins es er sie wir du dich dein deine sein seine ihr ihre noch schon ' +
    'nur jetzt hier dort wenn wie was wer wo dann auch alle jeder jede jedes mehr weniger seit bis gerade läuft laufen gibt hat haben kann können ' +
    'soll muss darf ohne gegen durch zwischen zuletzt neu neue neuen neuer neues heute gestern sekunden minuten stunden tage zeigen öffnen ' +
    'schließen speichern abbrechen löschen entfernen hinzufügen bearbeiten suche einstellungen weitere andere anderen'
  )
    .split(/\s+/)
    .filter(Boolean),
);

const glossary = readFileSync(join(ROOT, 'docs/i18n/GLOSSARY.de.md'), 'utf8');
const kept = new Set();
// the Nomen table: | English | Deutsch | Genus | Plural | Note |; its German word and plural are German as written
// („1 Secret in 2 Umgebungen“), whatever English they share
const nouns = glossary.split('\n## Nomen')[1]?.split('\n## ')[0] ?? '';
for (const line of nouns.split('\n')) {
  const cells = line.split('|').map((c) => c.trim());
  if (cells.length < 6 || cells[1] === 'English' || /^-+$/.test(cells[1])) continue;
  for (const w of `${cells[2]} ${cells[4]}`.toLowerCase().match(/[a-zäöüß]+/g) ?? []) kept.add(w);
}
const allowLines = readFileSync(join(ROOT, 'e2e/i18n-allow.txt'), 'utf8')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'));
const allowRe = allowLines.filter((l) => /^\/.*\/$/.test(l)).map((l) => new RegExp(l.slice(1, -1), 'giu'));
const allowWords = new Set(allowLines.filter((l) => !/^\/.*\/$/.test(l)).map((l) => l.toLowerCase()));

/** the English words in a line ([] when it is German, a name, or kept) */
export function englishIn(line, names = []) {
  let s = ` ${line} `;
  for (const n of [...names].filter((x) => x.length > 1).sort((a, b) => b.length - a.length)) if (s.includes(n)) s = s.split(n).join(' ');
  for (const re of allowRe) s = s.replace(re, ' ');
  // an environment variable's name (DB_PASSWORD) is code, wherever a line names one
  s = s.replace(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g, ' ');
  const words = s.toLowerCase().match(/[a-zäöüß]+(?:['’][a-z]+)?/g) ?? [];
  // a lone letter (an avatar's initial) is no word: "a" counts only beside other words
  const en = words.filter(
    (w) => ENGLISH.has(w.replace(/['’].*$/, '')) && !kept.has(w) && !allowWords.has(w) && (w !== 'a' || words.length > 1),
  );
  const de = words.filter((w) => GERMAN.has(w) || /[äöüß]/.test(w));
  if (!en.length) return [];
  // a German line with an English word among German ones is German (an English term in it is the glossary's)
  if (de.length && de.length >= en.length) return [];
  return en;
}

/** the words a person reads on the page now: its text, titles, labels and placeholders (not code, logs or mono) */
export const pageWords = (page) =>
  page.evaluate(() => {
    const mono = new Map();
    const isMono = (el) => {
      if (!mono.has(el)) mono.set(el, /mono/i.test(getComputedStyle(el).fontFamily));
      return mono.get(el);
    };
    const skip = (el) =>
      !!el.closest(
        // Keep the "Built with Etro" brand credit verbatim
        'pre, code, .cm-editor, .xterm, [data-stream], kbd, samp, [translate="no"], [lang="en"], .mono, .ui-mono, input, textarea, [data-slot="built-with-etro"]',
      ) || isMono(el);
    const seen = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement;
      if (!el || skip(el) || !el.getClientRects().length) continue;
      const s = n.textContent.replace(/\s+/g, ' ').trim();
      if (s) seen.push(s);
    }
    for (const el of document.querySelectorAll('[title], [aria-label], [placeholder], [aria-description]')) {
      if (el.matches('input, textarea') ? isMono(el) : skip(el)) continue;
      for (const a of ['title', 'aria-label', 'placeholder', 'aria-description']) {
        const v = el.getAttribute(a);
        if (v) seen.push(v.replace(/\s+/g, ' ').trim());
      }
    }
    return seen;
  });

/** English on the German page open now: each line with its English words */
export async function germanLeaks(page, { names = [] } = {}) {
  const out = [];
  for (const line of new Set(await pageWords(page))) {
    const words = englishIn(line, names);
    if (words.length) out.push({ line, words });
  }
  return out;
}
