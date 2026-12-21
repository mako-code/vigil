#!/usr/bin/env node
/**
 * The names of runs and changes (`op.<Name>`): every execution's label (EXECUTIONS) and every write's name in words,
 * written into packages/web/src/i18n/en/op.ts (kept keys keep their words). Run after adding an execution or a write;
 * then give the German (show.mjs op --missing, put.mjs op).
 */
import fs from 'node:fs';
import path from 'node:path';
import { EXECUTIONS } from '../../packages/shared/src/executions.ts';
import { operations } from './operations.mjs';
const ROOT = path.resolve(import.meta.dirname, '../..');
const words = (op) => {
  const w = op.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2');
  const keep = { api: 'API', aws: 'AWS', toml: 'TOML', ssh: 'SSH', github: 'GitHub', ldap: 'LDAP' };
  return (w.charAt(0) + w.slice(1).toLowerCase()).replace(/\b(api|aws|toml|ssh|github|ldap)\b/g, (m) => keep[m] ?? m);
};
const { writes } = await operations();
const f = path.join(ROOT, 'packages/web/src/i18n/en/op.ts');
const had = fs.existsSync(f)
  ? new Map([...fs.readFileSync(f, 'utf8').matchAll(/^\s*'([^']+)': (".*"),$/gm)].map((m) => [m[1], JSON.parse(m[2])]))
  : new Map();
const cat = new Map(had);
for (const [k, m] of Object.entries(EXECUTIONS)) if (!cat.has(`op.${k}`)) cat.set(`op.${k}`, m.label);
for (const k of writes) if (!cat.has(`op.${k}`)) cat.set(`op.${k}`, words(k));
// Short names on resource pages are optional, curated labels. Missing ones use the full name.
const lines = [...cat].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `  '${k}': ${JSON.stringify(v)},`);
fs.writeFileSync(
  f,
  `/** op: the names of runs and changes, by the execution's or write's API name (scripts/i18n/ops.mjs). i18n-dynamic: op. */\nexport default {\n${lines.join('\n')}\n};\n`,
);
console.log(`op: ${cat.size} names`);
