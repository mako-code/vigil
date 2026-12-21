// The untranslated-text check (scripts/i18n-check.mjs) catches what it is for: a planted English literal in each place
// a person reads it, a key in one language only, values that differ, an invalid message, an unused key; and lets
// through what is not language (code, a lone name, `// i18n-ignore`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from '@typescript/typescript6';
import { literalSites, catalogProblems } from '../../../scripts/i18n/check-lib.mjs';
import { straySites, parseAllow } from '../../../scripts/i18n/stray.mjs';

const planted = (code: string) => literalSites([{ name: 'planted.tsx', code }]);
/** stray English (scripts/i18n/stray.mjs): what the JSX-site scan does not see */
const stray = (code: string, opts: Record<string, unknown> = {}) =>
  straySites('planted.tsx', code, opts).map((s: { text: string }) => s.text);
/** stray, typed: a one-file program, so a string a code-typed place takes is let through */
function strayTyped(code: string) {
  const name = '/planted.tsx';
  const host = ts.createCompilerHost({});
  const read = host.readFile.bind(host);
  host.readFile = (f) => (f === name ? code : read(f));
  host.fileExists = (
    (orig) => (f: string) =>
      f === name || orig(f)
  )(host.fileExists.bind(host));
  const getSf = host.getSourceFile.bind(host);
  host.getSourceFile = (f, lang, ...rest) =>
    f === name ? ts.createSourceFile(f, code, lang, true, ts.ScriptKind.TSX) : getSf(f, lang, ...rest);
  const program = ts.createProgram({
    rootNames: [name],
    options: { jsx: ts.JsxEmit.Preserve, strict: true, noEmit: true, types: [] },
    host,
  });
  return straySites('planted.tsx', code, { checker: program.getTypeChecker(), typedSrc: program.getSourceFile(name) }).map(
    (s: { text: string }) => s.text,
  );
}

test('a planted English literal is caught wherever a person reads it', () => {
  assert.equal(planted(`export const A = () => <p>Deploy the app</p>;`).length, 1, 'JSX text');
  assert.equal(planted(`export const A = () => <input placeholder="Find an app" />;`).length, 1, 'placeholder');
  assert.equal(planted(`export const A = () => <button title="Close it" aria-label="Close" />;`).length, 2, 'title, aria-label');
  assert.equal(planted(`export const A = (p: any) => <Chip label={p.on ? 'Running now' : 'Stopped for good'} />;`).length, 2, 'branches');
  assert.equal(planted('export const A = (n: number) => <Row facts={`${n} running`} />;').length, 1, 'a template with a word');
  assert.equal(planted(`toast({ title: 'Could not save it' });`).length, 1, 'a toast');
  assert.equal(planted(`const rows = (on: boolean) => [[t('x.y'), on ? 'Yes' : 'No']];`).length, 2, 'a value beside its label');
});

test('what is not language is let through', () => {
  assert.equal(
    planted(`export const A = () => <div class="fl-row tabular" data-k="x">{t('x.y')}</div>;`).length,
    0,
    'classes and messages',
  );
  assert.equal(planted(`export const A = () => <Glyph name="v-app" />;`).length, 0, 'an icon name');
  assert.equal(planted(`const ok = (s: string) => s === 'Running' || s === 'Unknown';`).length, 0, 'a comparison');
  assert.equal(
    planted(`export const A = () => <code>docker compose up -d</code>;\n`).length,
    1,
    'code in JSX is still text: ignore it by hand',
  );
  assert.equal(planted(`// i18n-ignore\nexport const A = () => <p>docker compose up -d</p>;`).length, 0, 'i18n-ignore');
  // the mark holds a statement however it is laid out: above it, or after its last line
  assert.equal(
    planted(`// i18n-ignore\nexport const A = (on: boolean) =>\n  on\n    ? <p>docker compose up -d</p>\n    : null;`).length,
    0,
    'i18n-ignore above a statement over lines',
  );
  assert.equal(planted(`toast({\n  title: 'Could not save it',\n}); // i18n-ignore`).length, 0, 'i18n-ignore after a statement over lines');
  assert.equal(
    planted(`// i18n-ignore\nconst a = 1;\ntoast({\n  title: 'Could not save it',\n});`).length,
    1,
    'the mark holds one statement, not the next',
  );
  assert.equal(planted(`export const A = () => <p>Vigil</p>;`).length, 0, 'the product name');
});

test('stray English is caught where it reaches the screen by another road', () => {
  // a words helper's plain return, the English reaching the screen without a t()
  assert.deepEqual(
    stray(`export function encryptionWords(b: { e?: boolean }) { if (!b.e) return t('x.no'); return 'encrypted'; }`),
    ['encrypted'],
    'a returned string',
  );
  assert.deepEqual(stray(`const stateWords = (on: boolean) => (on ? 'on' : 'off');`), ['on', 'off'], 'a ternary');
  assert.deepEqual(stray('const line = (ago: string) => `built ${ago}`;'), ['built ${}'], 'a template literal');
  assert.deepEqual(
    stray(`const CERTS = ['any certificate', 'a valid certificate'];`),
    ['any certificate', 'a valid certificate'],
    'an array',
  );
  assert.deepEqual(stray(`const row = { id: 'x', figure: 'a valid certificate' };`), ['a valid certificate'], 'an object field');
  assert.deepEqual(
    stray(`const rows = (n: number) => [[t('x.y'), n], [n > 1 ? 'Mounts' : 'Mount', n]];`),
    ['Mounts', 'Mount'],
    'a [label, value] row',
  );
  assert.deepEqual(
    stray(`export const A = (p: { n: number }) => <Seg facts={p.n ? String(p.n) : 'none'} />;`),
    ['none'],
    'a lone word as facts',
  );
  assert.deepEqual(
    stray(`const live = (s: string) => (s === 'open' ? t('x.live') : 'Reconnecting…');`),
    ['Reconnecting…'],
    'a word with an ellipsis',
  );
  // an argument whose parameter is named for words: runOn(btn, name, params, working, done)
  assert.deepEqual(
    strayTyped(
      `function runOn(btn: unknown, name: string, params: object, working: string, done: string) {}\nrunOn(null, 'DeployApp', {}, 'Deploying', 'Deployed');`,
    ),
    ['Deploying', 'Deployed'],
    'words given to a working/done parameter',
  );
});

test('what is code is let through by the stray check', () => {
  const none = (code: string, why: string) => assert.deepEqual(stray(code), [], why);
  none(`import { x } from 'some module here';`, 'an import');
  none(`const ok = (s: string) => s === 'Running now' || s !== 'Stopped for good';`, 'a comparison');
  none(`function f(s: string) { switch (s) { case 'Not running': return 1; } }`, 'a case');
  none(`const on = (s: string) => ['Running late', 'Unhealthy'].includes(s);`, '.includes on a list');
  none(`const RUNNING = ['Running', 'Unhealthy'];`, 'a constant set of lone words');
  none(`const m = { 'Hello there': 1 }; m['Hello there'];`, 'object keys and element access');
  none(`function f() { throw new Error('Could not read it'); }`, 'a thrown error');
  none(`console.warn('Something went wrong here');`, 'a log');
  none(`el.addEventListener('vigil changed', () => {}); el.classList.add('is open');`, 'an event name, a class');
  none(`const a = { class: 'btn outline', style: 'margin: 0 auto', transform: 'none', 'data-key': 'a b' };`, 'CSS and data');
  none(`el.animate([{ transform: 'translateY(4px) scale(0.9)' }, { opacity: 1 }]);`, 'a keyframe');
  none(
    `export const A = () => <div class="fl-row tabular" role="list" data-k="x y">{t('x.y')}</div>;`,
    'attributes that hold codes, a message',
  );
  none('const size = (n: number) => `${n} GiB`;', 'a number and a unit');
  none(`const label = (k: string) => t('parts.band' + k, { on: k ? 'yes' : 'no' });`, "a message's select value");
  none(`const go = () => fetch('/api/v1/ListApps'); read('ListApps', { query: 'Include all' });`, 'API calls and paths');
  none(`const c = { keywords: ['new', 'create', 'add'] };`, 'search keywords');
  none(`const x = 'see this'; // i18n-ignore`, 'i18n-ignore');
  none(`const x = [\n  'see this',\n  'and that',\n]; // i18n-ignore`, 'i18n-ignore after a statement over lines');
  none(`const phase = (f: boolean) => (f ? 'failed' : 'done');`, 'a lone word nobody shows (a phase)');
  // a place typed as a union of literals takes codes, not words
  assert.deepEqual(
    strayTyped(`type Tone = 'quiet now' | 'loud';\nconst f = (x: Tone) => x;\nf('quiet now');`),
    [],
    'a literal-typed argument',
  );
  // the allow-list: <file>\t<text>\t<reason>, a reason required
  const allow = parseAllow('# c\nplanted.tsx\t"a valid certificate"\tthe reason\n');
  assert.deepEqual(stray(`const row = { id: 'x', figure: 'a valid certificate' };`, { allow }), [], 'allowed with a reason');
  assert.throws(() => parseAllow('planted.tsx\t"Not yet"\t\n'), /needs/);
});

test('catalogs: a key in one language only, other values, an invalid message, an unused key, the English word for word', () => {
  const en = {
    'a.one': 'One {n}',
    'a.two': 'Two',
    'a.three': 'Three things here',
    'a.bad': 'Broken {',
    'a.same': 'Deploy the app',
    'a.unused': 'Nobody',
  };
  const de = {
    'a.one': 'Eins {m}',
    'a.three': 'Drei Dinge hier',
    'a.extra': 'Extra',
    'a.bad': 'Kaputt',
    'a.same': 'Deploy the app',
    'a.unused': 'Niemand',
  };
  const used = new Set(['a.one', 'a.two', 'a.three', 'a.bad', 'a.same', 'a.extra']);
  const out = catalogProblems({ en, de, used }).join('\n');
  assert.match(out, /a\.two: missing in de/);
  assert.match(out, /a\.extra: in de but not in en/);
  assert.match(out, /a\.one: values differ/);
  assert.match(out, /a\.bad: en is not a valid message/);
  assert.match(out, /a\.unused: unused/);
  assert.match(out, /a\.same: de is the English word for word/);
  assert.doesNotMatch(out, /a\.three/);
  // allowed on purpose (scripts/i18n/same.txt)
  assert.doesNotMatch(catalogProblems({ en, de, used, same: new Set(['a.same']) }).join('\n'), /a\.same/);
});

test('catalogs: a key a prefix keeps is unused when no code builds its rest', () => {
  const en = { 'stage.Compose up': 'Compose up', 'stage.Compose build': 'Compose build', 'op.DeployApp': 'Deploy app' };
  const de = { 'stage.Compose up': 'Compose up', 'stage.Compose build': 'Compose build', 'op.DeployApp': 'App deployen' };
  const codeSays = new Set(['Compose up', 'DeployApp']);
  const out = catalogProblems({
    en,
    de,
    used: new Set(),
    dynamic: ['stage.', 'op.'],
    built: (_prefix: string, rest: string) => codeSays.has(rest),
    same: new Set(['stage.Compose up', 'stage.Compose build']),
  }).join('\n');
  assert.match(out, /stage\.Compose build: unused \(built from stage\., but no code has "Compose build"\)/);
  assert.doesNotMatch(out, /Compose up|op\.DeployApp/);
  // without a prefix the key is unused as before; without `built` every key a prefix keeps stays
  assert.match(
    catalogProblems({ en, de, used: new Set(), same: new Set(['stage.Compose up', 'stage.Compose build']) }).join('\n'),
    /op\.DeployApp: unused \(no source names it\)/,
  );
  assert.equal(
    catalogProblems({ en, de, used: new Set(), dynamic: ['stage.', 'op.'], same: new Set(['stage.Compose up', 'stage.Compose build']) })
      .length,
    0,
  );
});

// live 4: what the check missed on a German page
test('a part of a line joined from an array is shown (live 4: "encrypted", "Warning")', () => {
  assert.deepEqual(
    strayTyped(
      `export const A = (b: any) => <span>{[b.size, b.encryption ? 'encrypted' : t('x.y'), b.where].filter(Boolean).join(' · ')}</span>;`,
    ),
    ['encrypted'],
  );
  assert.deepEqual(
    strayTyped(
      `export const A = (a: any) => <span>{[a.level === 'Critical' ? 'Critical' : a.level === 'Warning' ? 'Warning' : '', a.name].filter(Boolean).join(' · ')}</span>;`,
    ),
    ['Critical', 'Warning'],
  );
  assert.deepEqual(strayTyped(`export const A = (a: any) => <span>{[\`code \${a.c}\`, a.why].join(', ')}</span>;`), ['code ${}']);
});

test("a parameter's default a message shows as a plain placeholder is words (live 4: how = 'now')", () => {
  const code = `declare const t: (k: string, v?: object) => string;\nexport const net = (rx: number, how = 'now') => t('server.net', { rx, how });\nexport const pick = (on: boolean, how = 'now') => t('server.pick', { how });`;
  const messages = { 'server.net': 'Network in {rx} {how}', 'server.pick': '{how, select, now {Now} other {Later}}' };
  const name = '/planted.tsx';
  const host = ts.createCompilerHost({});
  const read = host.readFile.bind(host);
  host.readFile = (f) => (f === name ? code : read(f));
  host.fileExists = (
    (orig) => (f: string) =>
      f === name || orig(f)
  )(host.fileExists.bind(host));
  const getSf = host.getSourceFile.bind(host);
  host.getSourceFile = (f, lang, ...rest) =>
    f === name ? ts.createSourceFile(f, code, lang, true, ts.ScriptKind.TSX) : getSf(f, lang, ...rest);
  const program = ts.createProgram({
    rootNames: [name],
    options: { jsx: ts.JsxEmit.Preserve, strict: true, noEmit: true, types: [] },
    host,
  });
  const found = straySites('planted.tsx', code, { checker: program.getTypeChecker(), typedSrc: program.getSourceFile(name), messages }).map(
    (s: { text: string; line: number }) => `${s.line}:${s.text}`,
  );
  assert.deepEqual(found, ['2:now'], 'the plain placeholder only; a select case is a code');
});

test('a word from data made plural with an English suffix (live 4: `${it}s`, "Sandboxs")', () => {
  assert.deepEqual(
    strayTyped(`declare const types: string[];\nexport const o = types.map((it) => ({ value: it, label: it, group: \`\${it}s\` }));`),
    ['${}s'],
  );
  assert.deepEqual(strayTyped(`declare const kind: string;\nexport const g = kind + 's';`), ["+ 's'"]);
  assert.deepEqual(strayTyped(`export const secs = (n: number) => \`\${n}s\`;`), [], 'a number and s is seconds');
});
