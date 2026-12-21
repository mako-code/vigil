// The words come with the code that says them (i18n/t.ts says how they are used).
//
// Every module of the web app (and of @vigil/shared) that names message keys gets, on its first line, an import of a
// small module holding the English of exactly those keys (`\0vigil-words:<hash>`, which hands them to `addWords`). The
// bundler then puts each message where the code that says it is: the window's and the dashboard's in the first
// download, a page's in its chunk. A module names a key with a string that is the whole key ('apps.deploy'), and a
// set of keys with the start of one built at run time (`stage.${…}`, 'state.' + …) or an `i18n-dynamic: op.` comment
// (scripts/i18n-check.mjs requires one where a key is built from parts): every key that starts so comes with it.
// Naming one too many costs a little download; one too few is caught at run time (t() fetches the key's whole area
// and says the word again once it is here).
import { readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

const SRC = fileURLToPath(new URL('./src', import.meta.url));
const EN = join(SRC, 'i18n/en');
const T = join(SRC, 'i18n/t.ts');
const CORE = fileURLToPath(new URL('../shared/src/i18n/core/en.ts', import.meta.url));
const PREFIX = 'vigil-words:';

/** every English message, by key (the area files, read again when one changes) */
async function readCatalog() {
  const { CORE_EN } = await import(`${pathToFileURL(CORE).href}?t=${Date.now()}`);
  const all = { ...CORE_EN };
  for (const f of readdirSync(EN).filter((f) => f.endsWith('.ts') && f !== 'index.ts')) {
    Object.assign(all, (await import(`${pathToFileURL(join(EN, f)).href}?t=${Date.now()}`)).default);
  }
  return all;
}

/** the keys a module's code names (see above) */
export function keysNamed(code, catalog, keys = Object.keys(catalog)) {
  const areas = new Set(keys.map((k) => k.slice(0, k.indexOf('.'))));
  const out = new Set();
  const starting = (p) => {
    for (const k of keys) if (k.startsWith(p)) out.add(k);
  };
  // a whole key in quotes, or the start of one (a quote, then area.… up to where the literal stops being a key)
  for (const m of code.matchAll(/(['"`])([a-z][\w-]*)\.([\w.-]*)(['"`$]?)/g)) {
    if (!m[4] || !areas.has(m[2])) continue;
    const text = `${m[2]}.${m[3]}`;
    if (m[4] === m[1] && text in catalog) out.add(text);
    else starting(text);
  }
  for (const m of code.matchAll(/i18n-dynamic:\s*([\w.,\s-]+)/g))
    for (const p of m[1].split(/[\s,]+/)) if (p.includes('.') && areas.has(p.split('.')[0])) starting(p);
  return out;
}

export function i18nAreas() {
  let catalog = null;
  let keys = [];
  const modules = new Map();
  return {
    name: 'vigil-i18n-words',
    enforce: 'pre',
    async buildStart() {
      catalog = await readCatalog();
      keys = Object.keys(catalog);
    },
    async watchChange(id) {
      if (id === CORE || id.startsWith(EN)) {
        catalog = await readCatalog();
        keys = Object.keys(catalog);
      }
    },
    resolveId(id) {
      return id.startsWith(PREFIX) ? `\0${id}` : undefined;
    },
    load(id) {
      if (!id.startsWith(`\0${PREFIX}`)) return undefined;
      const words = modules.get(id.slice(PREFIX.length + 1)) ?? [];
      const out = Object.fromEntries(words.filter((k) => k in catalog).map((k) => [k, catalog[k]]));
      return `import { addWords } from ${JSON.stringify(T)};\naddWords(${JSON.stringify(out)});\n`;
    },
    transform(code, id) {
      const file = id.split('?')[0];
      if (
        !/\/(?:packages\/(?:web|shared)|node_modules\/@vigil\/shared)\/src\/.*\.(tsx?|mjs|js)$/.test(file) ||
        /\/i18n\/(en|de|core)\/|\/web\/src\/i18n\/t\.ts$/.test(file)
      )
        return undefined;
      const used = [...keysNamed(code, catalog, keys)].sort();
      if (!used.length) return undefined;
      const hash = createHash('sha256').update(used.join('\n')).digest('hex').slice(0, 16);
      modules.set(hash, used);
      this.addWatchFile?.(CORE);
      for (const f of readdirSync(EN)) this.addWatchFile?.(join(EN, f));
      // on the first line, so every line keeps its number
      return { code: `import '${PREFIX}${hash}';${code}`, map: null };
    },
  };
}
