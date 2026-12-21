// The API tables of docs/FEATURES.md (§1 executions, §2 reads, §3 writes), checked against what Core registers:
//   node scripts/features.mjs                  this checkout's registry (Core's modules loaded here, on a scratch store)
//   node scripts/features.mjs <coreUrl>        a running Core's OpenAPI document instead
//   … --add-missing                            add a row for each registered call the tables lack
//   … --verify                                 run the suite and record real HTTP responses by API name
//   … --write                                  run --verify and refresh the status columns after the suite passes
import { exampleTest, observeSuite } from './api-evidence.mts';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { coreRegistry } from './core-registry.mts';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const urls = args.filter((arg) => /^https?:\/\//.test(arg));
const [url] = urls;
if (urls.length > 1 || args.some((a) => a !== url && !['--verify', '--write', '--add-missing'].includes(a)))
  throw new Error('Usage: node scripts/features.mjs [<core-url> | --verify | --write] [--add-missing]');
const update = process.argv.includes('--write');
const verify = update || process.argv.includes('--verify');
const add = process.argv.includes('--add-missing');
if (verify && url) throw new Error('Test coverage describes the local build. Omit the Core URL when using --verify or --write.');
let document;
const have = { execute: new Set(), read: new Set(), write: new Set() };
if (url) {
  const response = await fetch(new URL('/openapi.json', url));
  if (!response.ok) throw new Error(`OpenAPI request failed (${response.status})`);
  const doc = await response.json();
  // Core serves /api/v1/<name>. The operation tag distinguishes reads, writes and executions.
  for (const [path, { post }] of Object.entries(doc.paths)) {
    const kind = post?.tags?.[0];
    const name = post?.operationId;
    if (!Object.hasOwn(have, kind) || typeof name !== 'string' || !/^\w+$/.test(name) || have[kind].has(name)) {
      throw new Error(`Unexpected operation in Core's OpenAPI document at ${path}`);
    }
    have[kind].add(name);
  }
  const total = Object.values(have).reduce((n, calls) => n + calls.size, 0);
  if (!total || total !== doc.info?.['x-calls']?.total) throw new Error('Incomplete Core OpenAPI document');
} else {
  const local = await coreRegistry({ withDocument: verify });
  document = local.document;
  for (const [kind, names] of Object.entries(local.calls)) have[kind] = new Set(names);
}

const evidence = verify ? observeSuite(root, have, document) : undefined;

let md = readFileSync(join(root, 'docs/FEATURES.md'), 'utf8');
const sections = [
  ['execute', /## 1\. Executions[\s\S]*?(?=\n## 2)/],
  ['read', /## 2\. Read API[\s\S]*?(?=\n## 3)/],
  ['write', /## 3\. Write API[\s\S]*?(?=\n## 4)/],
];
// A page load can exercise dozens of unrelated calls. Among the observed tests, prefer one readers can search by name.
const testWords = new Map();
function mentions(file, name) {
  if (!testWords.has(file)) testWords.set(file, new Set(readFileSync(join(root, file), 'utf8').match(/\w+/g)));
  return testWords.get(file).has(name);
}
function row(name, notes = ' |') {
  const observation = evidence?.[name];
  const file = observation && exampleTest(observation, (file) => mentions(file, name));
  const link = file ? `[${file.split('/').pop()}](../${file})` : '';
  return `| \`${name}\` | ${observation?.status ?? 'unseen'} | ${link} |${notes}`;
}
function validExample(status, example) {
  if (status === 'unseen') return !example;
  if (status !== 'answered' && status !== 'requested') return false;
  const path = /^\[([\w.-]+\.test\.ts)\]\(\.\.\/(packages\/[\w-]+\/test\/\1)\)$/.exec(example)?.[2];
  return !!path && existsSync(join(root, path));
}

const summary = [];
let problems = 0;
for (const [kind, re] of sections) {
  const block = md.match(re)?.[0] ?? '';
  let done = 0;
  const observations = { answered: 0, requested: 0, unseen: 0 };
  const missing = [];
  const listed = new Set();
  let next = block.replace(/^\| `(\w+)` \| (\w+) \| ([^|]*)\|(.*)$/gm, (line, name, previous, example, rest) => {
    if (!update && !validExample(previous, example.trim())) {
      problems++;
      console.error(`Invalid observation or missing test link for ${name} in docs/FEATURES.md`);
    }
    if (listed.has(name)) {
      problems++;
      console.error(`Duplicate ${kind} in docs/FEATURES.md: ${name}`);
    }
    listed.add(name);
    if (!have[kind].has(name)) {
      missing.push(name);
      return line;
    }
    done++;
    if (!evidence) return line;
    const { status } = evidence[name];
    observations[status]++;
    return update ? row(name, rest) : line;
  });
  const absent = [...have[kind]].filter((n) => !listed.has(n)).sort();
  problems += missing.length;
  if (!add) problems += absent.length;
  if (absent.length && add) {
    for (const n of absent) if (evidence) observations[evidence[n].status]++;
    done += absent.length;
    const rows = next.split('\n');
    const at = (i) => /^\| `(\w+)` \|/.exec(rows[i])?.[1];
    if (kind === 'execute') {
      // executions are grouped by what they act on: new ones go after the last row
      const last = rows
        .map((_, i) => i)
        .filter((i) => at(i))
        .pop();
      rows.splice(last + 1, 0, ...absent.map((name) => row(name)));
    } else {
      // reads and writes are in name order
      for (const n of absent) {
        const i = rows.findIndex((_, j) => at(j) && at(j).localeCompare(n) > 0);
        rows.splice(
          i === -1
            ? rows
                .map((_, j) => j)
                .filter((j) => at(j))
                .pop() + 1
            : i,
          0,
          row(n),
        );
      }
    }
    next = rows.join('\n');
  }
  // the heading's count follows the table
  next = next.replace(/^(## \d\. [^(\n]+)\(\d+\)/, `$1(${(next.match(/^\| `\w+` \|/gm) ?? []).length})`);
  if (!update && !add && next !== block) {
    problems++;
    console.error(`Incorrect ${kind} count in docs/FEATURES.md`);
  }
  md = md.replace(block, () => next);
  summary.push(
    `${kind.padEnd(8)} ${done}/${have[kind].size} documented` +
      (evidence ? `, ${observations.answered} answered, ${observations.requested} only requested, ${observations.unseen} unseen` : '') +
      (missing.length ? `\n  in the doc, not registered: ${missing.join(', ')}` : '') +
      (absent.length ? `\n  ${add ? 'added' : 'registered, not in the doc'}: ${absent.join(', ')}` : ''),
  );
}
const extra = ['execute', 'read', 'write'].map((k) => `${k}: ${have[k].size}`).join(', ');
console.log(summary.join('\n'));
console.log(`Vigil registers ${extra}${url ? ` (${url})` : ' (this checkout)'}`);
if (problems) {
  console.error(`docs/FEATURES.md has ${problems} problems. Use --add-missing for new calls or --write to refresh observations.`);
  process.exit(1);
}
if (update || add) {
  writeFileSync(join(root, 'docs/FEATURES.md'), md);
  console.log('docs/FEATURES.md updated');
}
