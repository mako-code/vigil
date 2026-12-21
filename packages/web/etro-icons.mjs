// Etro's icons, one module each.
//
// Etro writes its icons by category (src/etro/ui/icons-navigation.tsx holds 82 of them, icons.tsx re-exports every
// category), and the bundler never splits a module between chunks: a category the window draws one icon of brought
// every icon of it any page draws into the first download. This plugin hands the bundler each category as what it
// is, a list of re-exports, and each icon as a module of its own (the category file's `?etro-icon=<name>`, its
// imports and its one `export const`), all free of side effects. An icon then goes where the code that draws it is:
// the window's in the first download, a page's in its chunk. The files under src/etro stay as Etro writes them.
//
// It also writes etro-icons.json beside the build: the icons in the first download, and the icons the window's own
// code names. scripts/bundle-budget.mjs fails when the first holds one the second does not.
import { readFileSync } from 'node:fs';

const CATEGORY = /\/src\/etro\/ui\/icons-[a-z]+\.tsx$/;
const BARREL = /\/src\/etro\/ui\/icons\.tsx$/;
const QUERY = '?etro-icon=';

/** a category file as its head (the notice and the imports) and its icons, each `export const` with its comment */
const parsed = new Map();
function parse(file) {
  const hit = parsed.get(file);
  if (hit) return hit;
  const lines = readFileSync(file, 'utf8').split('\n');
  const starts = [];
  lines.forEach((l, i) => {
    if (/^export const \w+ = /.test(l)) {
      // with the comment right above it
      let s = i;
      while (s > 0 && /^(\/\*\*| \*|\s\*\/)/.test(lines[s - 1])) s--;
      starts.push({ name: l.match(/^export const (\w+)/)[1], at: s });
    }
  });
  if (!starts.length) throw new Error(`etro-icons: no icons in ${file}`);
  const head = lines.slice(0, starts[0].at).filter((l) => !/^\/\/ -{8,}/.test(l));
  const icons = new Map();
  starts.forEach((s, k) => {
    const end = k + 1 < starts.length ? starts[k + 1].at : lines.length;
    icons.set(
      s.name,
      lines
        .slice(s.at, end)
        .filter((l) => !/^\/\/ -{8,}/.test(l))
        .join('\n'),
    );
  });
  const out = { head: head.join('\n'), icons };
  parsed.set(file, out);
  return out;
}

/** the names a module's code imports or re-exports from Etro's icon modules */
function iconNamesIn(code) {
  const out = new Set();
  for (const m of code.matchAll(/(?:import|export)\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    if (!/etro\/ui\/icons(-[a-z]+)?(\.tsx)?$/.test(m[2])) continue;
    for (const part of m[1].split(',')) {
      const name = part
        .trim()
        .split(/\s+as\s+/)[0]
        ?.replace(/^type\s+/, '');
      if (name) out.add(name);
    }
  }
  return out;
}

export function etroIcons({ entry }) {
  const clean = (id) => id.split('?')[0];
  return {
    name: 'vigil:etro-icons',
    enforce: 'pre',
    load(id) {
      const file = clean(id);
      const at = id.indexOf(QUERY);
      if (at >= 0 && CATEGORY.test(file)) {
        const { head, icons } = parse(file);
        const name = id.slice(at + QUERY.length);
        const code = icons.get(name);
        if (code === undefined) throw new Error(`etro-icons: ${name} is not in ${file}`);
        // an export made of others of its file (a family's map, `statusIcons`) imports them from their own modules
        // (a name as a value: not in a comment or a string, not an object's key, not after a dot)
        const bare = code
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/.*$/gm, '')
          .replace(/"(?:[^"\\]|\\.)*"/g, '""');
        const others = [...icons.keys()].filter((n) => n !== name && new RegExp(`(?<![.\\w])${n}\\b(?!\\s*:)`).test(bare));
        const imports = others.map((n) => `import { ${n} } from ${JSON.stringify(file + QUERY + n)};`).join('\n');
        if (imports) return { code: `${head}\n${imports}\n${code}\n`, moduleSideEffects: false };
        return { code: `${head}\n${code}\n`, moduleSideEffects: false };
      }
      if (CATEGORY.test(file) && id === file) {
        const { icons } = parse(file);
        const code = [...icons.keys()].map((n) => `export { ${n} } from ${JSON.stringify(file + QUERY + n)};`).join('\n');
        return { code, moduleSideEffects: false };
      }
      if (BARREL.test(file) && id === file) return { code: readFileSync(file, 'utf8'), moduleSideEffects: false };
      return null;
    },
    generateBundle(_, bundle) {
      // the first download: the entry chunk and what it imports, all the way down
      const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
      const byName = new Map(chunks.map((c) => [c.fileName, c]));
      const first = new Set();
      const todo = chunks.filter((c) => c.isEntry).map((c) => c.fileName);
      for (let f = todo.pop(); f !== undefined; f = todo.pop()) {
        if (first.has(f)) continue;
        first.add(f);
        todo.push(...(byName.get(f)?.imports ?? []));
      }
      const shipped = new Set();
      for (const f of first)
        for (const id of Object.keys(byName.get(f)?.modules ?? {})) {
          const at = id.indexOf(QUERY);
          if (at >= 0 && (byName.get(f).modules[id].renderedLength ?? 1) > 0) shipped.add(id.slice(at + QUERY.length));
        }
      // the icons the window's own code names: every module the entry imports statically, all the way down, but
      // Etro's icon modules themselves
      const drawn = new Set();
      const seen = new Set();
      const walk = [entry];
      for (let id = walk.pop(); id !== undefined; id = walk.pop()) {
        if (seen.has(id)) continue;
        seen.add(id);
        const info = this.getModuleInfo(id);
        if (!info) continue;
        if (!CATEGORY.test(clean(id)) && !BARREL.test(clean(id)) && info.code) for (const n of iconNamesIn(info.code)) drawn.add(n);
        walk.push(...info.importedIds);
      }
      this.emitFile({
        type: 'asset',
        fileName: 'etro-icons.json',
        source: JSON.stringify({ first: [...shipped].sort(), window: [...drawn].sort() }, null, 1),
      });
    },
  };
}

/** what an id is among Etro's icon modules, for the bundler's chunk groups (vite.config.ts): one icon, or a re-export */
export function iconOf(id) {
  const file = id.split('?')[0];
  const at = id.indexOf(QUERY);
  if (at >= 0 && CATEGORY.test(file)) return { kind: 'icon', name: id.slice(at + QUERY.length) };
  if (CATEGORY.test(file) || BARREL.test(file)) return { kind: 'barrel' };
  return null;
}
