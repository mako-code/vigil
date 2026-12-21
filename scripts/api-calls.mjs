// Every read, write and execution Core registers, with its params and result, as TypeScript.
// Written to packages/shared/src/api-calls.ts from the same document the API
// reference is (packages/core/src/openapi.ts, read from the handlers' own types). packages/web/src/lib/api.ts types
// read/write/execute against it, so a call name that Core does not register, or a param of the wrong type, fails the
// typecheck.
//
//   node scripts/api-calls.mjs           write it again (after a call is added, renamed or retyped)
//   node scripts/api-calls.mjs --check   fail when the file is not what Core's registry gives (a CI step)
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { coreRegistry } from './core-registry.mts';
import { join } from 'node:path';
import { inferredResults } from './api-results.mts';
import { RESULTS } from '../packages/core/src/openapi-results.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

const IDENT = /^[A-Za-z_$][\w$]*$/;
const key = (k) => (IDENT.test(k) ? k : JSON.stringify(k));
const comment = (text, pad) => {
  const t = String(text).replace(/\*\//g, '* /').trim();
  return t.includes('\n')
    ? `${pad}/**\n${t
        .split('\n')
        .map((l) => `${pad} * ${l}`.trimEnd())
        .join('\n')}\n${pad} */\n`
    : `${pad}/** ${t} */\n`;
};
const literal = (v) =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null ? JSON.stringify(v) : 'unknown';
const says = (s) =>
  ['type', 'enum', 'const', 'anyOf', 'oneOf', 'allOf', 'properties', 'items', 'prefixItems', 'additionalProperties', '$ref', 'not'].some(
    (k) => k in s,
  );

function grouped(s, mode, pad) {
  const result = ts(s, mode, pad);
  return s && (s.anyOf || s.oneOf || s.allOf || s.enum || Array.isArray(s.type)) ? `(${result})` : result;
}

/**
 * A JSON Schema as a TypeScript type. `params`: what a caller sends, where an optional key may also be null (Core takes
 * null as left out, params.ts); else what Core answers.
 */
function ts(s, mode, pad = '') {
  if (!s || typeof s !== 'object' || !says(s)) return 'unknown';
  if (s.not && !Object.keys(s.not).length) return 'never';
  if (s.$ref) return s.$ref.replace('#/components/schemas/', '');
  if ('const' in s) return literal(s.const);
  if (Array.isArray(s.enum)) return s.enum.map(literal).join(' | ') || 'never';
  const union = s.anyOf ?? s.oneOf;
  if (Array.isArray(union)) {
    const parts = [...new Set(union.map((b) => ts(b, mode, pad)))];
    const own = { ...s };
    delete own.anyOf;
    delete own.oneOf;
    const u = parts.join(' | ');
    return says(own) ? `(${u}) & ${grouped(own, mode, pad)}` : u;
  }
  if (Array.isArray(s.allOf)) {
    const own = { ...s };
    delete own.allOf;
    const parts = s.allOf.map((b) => grouped(b, mode, pad));
    if (says(own)) parts.push(grouped(own, mode, pad));
    return parts.join(' & ');
  }
  const types = Array.isArray(s.type)
    ? s.type
    : s.type
      ? [s.type]
      : s.properties || s.additionalProperties
        ? ['object']
        : s.items || s.prefixItems
          ? ['array']
          : [];
  if (!types.length) return 'unknown';
  return types.map((t) => one(t, s, mode, pad)).join(' | ');
}

function one(t, s, mode, pad) {
  switch (t) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      if (Array.isArray(s.prefixItems)) return `[${s.prefixItems.map((b) => ts(b, mode, pad)).join(', ')}]`;
      return `${grouped(s.items, mode, pad)}[]`;
    }
    case 'object': {
      const props = s.properties ?? {};
      const required = new Set(s.required ?? []);
      const extra = s.additionalProperties;
      const inner = `${pad}  `;
      const lines = Object.entries(props).map(([k, v]) => {
        const optional = !required.has(k);
        let type = ts(v, mode, inner);
        if (optional && mode === 'params' && type !== 'unknown' && !/\bnull\b/.test(type)) type = `${type} | null`;
        return `${v?.description ? comment(v.description, inner) : ''}${inner}${key(k)}${optional ? '?' : ''}: ${type};`;
      });
      if (extra && typeof extra === 'object' && says(extra))
        lines.push(`${inner}[key: string]: ${Object.keys(props).length ? 'unknown' : ts(extra, mode, inner)};`);
      else if (!Object.keys(props).length) return 'Record<string, unknown>';
      return `{\n${lines.join('\n')}\n${pad}}`;
    }
    default:
      return 'unknown';
  }
}

function render(doc) {
  const kinds = { read: [], write: [], execute: [] };
  for (const [path, item] of Object.entries(doc.paths)) {
    const op = item.post;
    const name = path.slice('/api/v1/'.length);
    const params = op.requestBody?.content?.['application/json']?.schema;
    const result = op.responses?.['200']?.content?.['application/json']?.schema;
    if (!result || !Object.keys(result).length) throw new Error(name + ' needs a response schema in the API reference.');
    kinds[op.tags[0]].push({ name, summary: op.summary !== name ? op.summary : undefined, params, result });
  }
  const call = (c) => {
    const empty = c.params?.properties && !Object.keys(c.params.properties).length && !c.params.additionalProperties;
    const p = empty ? 'Record<string, never>' : ts(c.params, 'params', '    ');
    const lines = [
      `${c.summary ? comment(c.summary, '  ') : ''}  ${key(c.name)}: {`,
      `    params: ${p === 'unknown' ? 'Record<string, unknown>' : p};`,
    ];
    const result = ts(c.result, 'result', '    ');
    if (/^(unknown|any)(\[\])*$/.test(result)) throw new Error(c.name + ' has an unresolved response type.');
    lines.push(`    result: ${result};`);
    lines.push('  };');
    return lines.join('\n');
  };
  const block = (title, list) =>
    [`export interface ${title} {`, ...list.sort((a, b) => a.name.localeCompare(b.name)).map(call), '}'].join('\n');
  const components = Object.entries(doc.components?.schemas ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([n, s]) => `${s.description ? comment(s.description, '') : ''}type ${n} = ${ts({ ...s, title: undefined }, 'result')};`);
  return [
    "// GENERATED by scripts/api-calls.mjs from Core's registry (the API reference's schemas, packages/core/src/openapi.ts):",
    '// `node scripts/api-calls.mjs` writes it again. Do not edit.',
    '//',
    '// Every registered call, grouped by kind, with its parameters and HTTP 200 result.',
    '/* eslint-disable */',
    '',
    block('Reads', kinds.read),
    '',
    block('Writes', kinds.write),
    '',
    block('Executions', kinds.execute),
    '',
    '// ------------------------------------------------------------------ the named types results refer to',
    ...components,
    '',
  ].join('\n');
}

function update(file, text) {
  const path = join(root, file);
  if (!process.argv.includes('--check')) {
    writeFileSync(path, text);
    console.log(`wrote ${file}`);
    return;
  }
  let now = '';
  try {
    now = readFileSync(path, 'utf8');
  } catch {
    // missing: not current
  }
  if (now !== text) {
    console.error(`${file} is stale. Run npm run api:calls and commit the updated files.`);
    process.exit(1);
  }
  console.log(`${file} is current`);
}
update('packages/core/src/api-inferred.ts', inferredResults(root, RESULTS));
update('packages/shared/src/api-calls.ts', render((await coreRegistry({ withDocument: true })).document));
