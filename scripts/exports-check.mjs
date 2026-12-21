#!/usr/bin/env node
/**
 * No export that no other file imports, and no file nothing imports (knip, knip.json; a step of ci.yml), in shared, Core,
 * the CLI and the web. Fails on unused files and exports, unresolved imports and undeclared packages.
 *   node scripts/exports-check.mjs
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const KINDS = { exports: 'export', types: 'type', files: 'file' };

let out;
try {
  out = execFileSync('npx', ['knip', '--reporter', 'json'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
} catch (e) {
  // knip exits 1 when it finds anything: its report is still on stdout
  if (!e.stdout) throw e;
  out = e.stdout;
}
const problems = [];
for (const issue of JSON.parse(out).issues) {
  for (const [key, list] of Object.entries(issue)) {
    if (!Array.isArray(list) || !list.length) continue;
    for (const item of list) {
      if (KINDS[key])
        problems.push(
          `unused ${KINDS[key]} ${issue.file} ${key === 'files' ? '' : item.name}: import it, or take it away`.replace('  ', ' '),
        );
      else problems.push(`knip: ${key} ${issue.file} ${item.name ?? ''}`.trim());
    }
  }
}
for (const p of problems) console.error(`exports-check: ${p}`);
if (problems.length) process.exit(1);
console.log('exports-check: no unused exports or files, unresolved imports or undeclared packages');
