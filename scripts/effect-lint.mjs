#!/usr/bin/env node
/**
 * React calls what an effect's function returns as its cleanup. An arrow with an expression body returns that
 * expression: `useEffect(() => el.scrollTo({ top: 0 }), [])` hands React whatever scrollTo answers (a Promise in some
 * engines), and React then calls it on unmount ("destroy is not a function"), which unmounts the whole app. This fails
 * on an expression-bodied useEffect, useLayoutEffect or useInsertionEffect callback in Vigil's own code: write the body
 * in braces, or return a function (`() => () => clearTimeout(t)` is a cleanup and allowed).
 *
 * src/etro is Etro's (it changes only through scripts/etro.mjs) and is not checked here.
 *   node scripts/effect-lint.mjs            the web app's source
 *   node scripts/effect-lint.mjs <file>…    just these files (paths from the repo root)
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from '@typescript/typescript6';

const root = join(import.meta.dirname, '..');
const src = join(root, 'packages/web/src');
const EFFECTS = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect']);

const walk = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return relative(root, p) === 'packages/web/src/etro' ? [] : walk(p);
    return /\.tsx?$/.test(n) ? [p] : [];
  });
const args = process.argv.slice(2);
const files = args.length ? args.map((a) => join(root, a)) : walk(src);

const findings = [];
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
      const fn = node.arguments[0];
      if (EFFECTS.has(name) && fn && ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) {
        // a cleanup returned directly is what an effect may return
        let body = fn.body;
        while (ts.isParenthesizedExpression(body)) body = body.expression;
        if (!ts.isArrowFunction(body) && !ts.isFunctionExpression(body)) {
          const { line } = sf.getLineAndCharacterOfPosition(fn.getStart());
          findings.push(
            `${relative(root, file)}:${line + 1}: ${name} with an expression body returns it as its cleanup: put the body in braces`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}
if (findings.length) {
  for (const f of findings) console.error(f);
  console.error(`effect-lint: ${findings.length} effect(s) return a value that is not a cleanup`);
  process.exit(1);
}
console.log(`effect-lint: ${files.length} files, every effect returns nothing or a cleanup`);
