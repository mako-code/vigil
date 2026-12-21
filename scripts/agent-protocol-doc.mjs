#!/usr/bin/env node
// The method table of docs/AGENT_PROTOCOL.md, from the code: every call the agent answers (the vectors' list, which is
// the Go agent's own table: agent/internal/protocol/methods.go), its params and result as AgentMethods types them
// (packages/shared/src/protocol.ts, sandbox.ts, volume-backup.ts), and whether it works with Docker off.
//
//   node scripts/agent-protocol-doc.mjs           write the table into docs/AGENT_PROTOCOL.md
//   node scripts/agent-protocol-doc.mjs --check   fail when the table is not what the code says now
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const DOC = 'docs/AGENT_PROTOCOL.md';
const BEGIN = '<!-- methods:begin (scripts/agent-protocol-doc.mjs) -->';
const END = '<!-- methods:end -->';

/** `'name': { p: …; r: … };` members of an interface body, with their p and r types as written. */
function methodTypes(src) {
  const out = new Map();
  const re = /^\s+'([a-z_.]+)': \{/gm;
  for (let m; (m = re.exec(src));) {
    let i = m.index + m[0].length;
    let depth = 1;
    const start = i;
    while (i < src.length && depth > 0) {
      const c = src[i];
      if (c === '{' || c === '(' || c === '[' || c === '<') depth++;
      else if (c === '}' || c === ')' || c === ']' || (c === '>' && src[i - 1] !== '=')) depth--;
      i++;
    }
    const body = src
      .slice(start, i - 1)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\s+/g, ' ')
      // an object type laid out over lines ends its last member with `;`: the same type as `{ a: A; b: B }`
      .replace(/; \}/g, ' }')
      .trim();
    // split at the top-level `; r:`
    let d = 0;
    let cut = -1;
    for (let j = 0; j < body.length; j++) {
      const c = body[j];
      if ('{([<'.includes(c)) d++;
      else if ('})]'.includes(c) || (c === '>' && body[j - 1] !== '=')) d--;
      else if (d === 0 && body.startsWith('; r:', j)) {
        cut = j;
        break;
      }
    }
    if (cut < 0) continue;
    const p = body
      .slice(0, cut)
      .replace(/^p:\s*/, '')
      .trim();
    const r = body
      .slice(cut + 4)
      .replace(/;\s*$/, '')
      .trim();
    out.set(m[1], { p, r });
  }
  return out;
}

const cell = (t) => '`' + t.replaceAll('|', '\\|') + '`';

export function table() {
  const vectors = JSON.parse(read('agent/testdata/vectors.json'));
  const methods = vectors.methods;
  const kept = new Set(vectors.docker_off.kept);
  const types = new Map([
    ...methodTypes(read('packages/shared/src/protocol.ts')),
    ...methodTypes(read('packages/shared/src/sandbox.ts')),
    ...methodTypes(read('packages/shared/src/volume-backup.ts')),
  ]);
  const missing = methods.filter((method) => !types.has(method));
  const obsolete = [...types.keys()].filter((method) => !methods.includes(method));
  if (missing.length || obsolete.length)
    throw new Error(
      `AgentMethods differs from the Go agent. Missing: ${missing.join(', ') || 'none'}. Obsolete: ${obsolete.join(', ') || 'none'}.`,
    );
  const rows = methods.map((m) => {
    const t = types.get(m);
    const off = kept.has(m) ? 'works' : '`docker_off`';
    const shape = `${cell(t.p)} | ${cell(t.r)}`;
    return `| \`${m}\` | ${off} | ${shape} |`;
  });
  return [
    BEGIN,
    '',
    `${methods.length} calls. With Docker off the agent answers every call the "Docker off" column marks \`docker_off\` with that refusal; anything else is \`unknown_method\`.`,
    '',
    '| Call | Docker off | Params (`p`) | Result (`r`) |',
    '|---|---|---|---|',
    ...rows,
    '',
    END,
  ].join('\n');
}

if (import.meta.main) {
  const doc = read(DOC);
  const a = doc.indexOf(BEGIN);
  const b = doc.indexOf(END);
  if (a < 0 || b < 0) {
    console.error(`${DOC}: no ${BEGIN} … ${END} markers`);
    process.exit(1);
  }
  const next = doc.slice(0, a) + table() + doc.slice(b + END.length);
  if (process.argv.includes('--check')) {
    if (next !== doc) {
      console.error(`${DOC}: the method table is not what the code says now: run node scripts/agent-protocol-doc.mjs`);
      process.exit(1);
    }
    console.log('agent protocol doc: the method table is current');
  } else {
    writeFileSync(join(ROOT, DOC), next);
    console.log(`agent protocol doc: ${DOC} written`);
  }
}
