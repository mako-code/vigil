#!/usr/bin/env node
/**
 * Gives Core's refusals a stable code: `node scripts/i18n/core-errors.mjs <file…>`.
 *
 * `throw new HttpError(400, \`Passwords are at least ${n} characters\`)` becomes
 * `throw new HttpError(400, { code: 'err.users.passwordsAreAtLeastN', params: { n } })`, and the English goes into
 * packages/shared/src/i18n/core/en.ts as an ICU message ("Passwords are at least {n} characters"). Core still answers
 * the English in `error` (API clients, the CLI, MCP read that); the UI shows `code` + `params` in the person's
 * language. A branch (`a ? 'x' : 'y'`) codes each side; a message that is not written out here (an error passed on)
 * is left as it is.
 */
import ts from '@typescript/typescript6';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const CAT = path.join(ROOT, 'packages/shared/src/i18n/core/en.ts');
const catalog = new Map();
for (const m of fs.readFileSync(CAT, 'utf8').matchAll(/^\s*'([^']+)': (".*"),$/gm)) catalog.set(m[1], JSON.parse(m[2]));
const byText = new Map([...catalog].map(([k, v]) => [v, k]));

const esc = (s) =>
  s
    .replace(/''/g, "''''")
    .replace(/([{}])/g, "'$1'")
    .replace(/<(?=\/?[A-Za-z][A-Za-z0-9]*>)/g, "'<'");
function slug(text) {
  const w = text
    .replace(/\{(\w+)[^}]*\}/g, ' $1 ')
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 6);
  return (
    w
      .map((x, i) => (i ? x[0].toUpperCase() + x.slice(1).toLowerCase() : x.toLowerCase()))
      .join('')
      .replace(/^[^a-z]+/, '') || 'error'
  );
}
function nameFor(e) {
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) return nameFor(e.expression);
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e))
    return e.name.text === 'length' ? `${nameFor(e.expression)}Count` : e.name.text === 'message' ? 'error' : e.name.text;
  if (ts.isElementAccessExpression(e)) return nameFor(e.expression);
  if (ts.isCallExpression(e)) {
    const c = e.expression;
    const n = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : 'v';
    if (['String', 'Number', 'join', 'toString', 'trim', 'slice', 'toFixed', 'round', 'ceil', 'floor'].includes(n))
      return ts.isPropertyAccessExpression(c) ? nameFor(c.expression) : e.arguments[0] ? nameFor(e.arguments[0]) : 'v';
    return n;
  }
  if (ts.isBinaryExpression(e))
    return [ts.SyntaxKind.MinusToken, ts.SyntaxKind.PlusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken].includes(
      e.operatorToken.kind,
    )
      ? 'n'
      : nameFor(e.left);
  return 'v';
}

let made = 0;
const left = [];
for (const file of process.argv.slice(2)) {
  const abs = path.resolve(file);
  const code = fs.readFileSync(abs, 'utf8');
  const src = ts.createSourceFile(abs, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const area = path.basename(abs, '.ts').replace(/[^A-Za-z0-9]+(.)/g, (_, c) => c.toUpperCase());
  const edits = [];
  const coded = (n) => {
    const names = new Map();
    const add = (e) => {
      const text = e.getText(src);
      const base = nameFor(e).replace(/[^A-Za-z0-9_]/g, '') || 'v';
      for (let i = 1; ; i++) {
        const k = i === 1 ? base : `${base}${i}`;
        if (!names.has(k)) return (names.set(k, text), k);
        if (names.get(k) === text) return k;
      }
    };
    let msg;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) msg = esc(n.text);
    else {
      msg = esc(n.head.text);
      for (const s of n.templateSpans) msg += `{${add(s.expression)}}${esc(s.literal.text)}`;
    }
    let key = byText.get(msg);
    if (!key) {
      const base = `err.${area}.${slug(msg)}`;
      key = base;
      for (let i = 2; catalog.has(key); i++) key = `${base}${i}`;
      catalog.set(key, msg);
      byText.set(msg, key);
    }
    made++;
    const params = names.size ? `, params: { ${[...names].map(([k, x]) => (k === x ? k : `${k}: ${x}`)).join(', ')} }` : '';
    return `{ code: '${key}'${params} }`;
  };
  const isText = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n);
  const visit = (n) => {
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'HttpError' && n.arguments?.length >= 2) {
      const m = n.arguments[1];
      const arm = (x) => (ts.isParenthesizedExpression(x) ? arm(x.expression) : x);
      if (isText(m)) edits.push({ s: m.getStart(src), e: m.getEnd(), t: coded(m) });
      else if (ts.isConditionalExpression(m) && isText(arm(m.whenTrue)) && isText(arm(m.whenFalse))) {
        edits.push({ s: arm(m.whenFalse).getStart(src), e: arm(m.whenFalse).getEnd(), t: coded(arm(m.whenFalse)) });
        edits.push({ s: arm(m.whenTrue).getStart(src), e: arm(m.whenTrue).getEnd(), t: coded(arm(m.whenTrue)) });
      } else
        left.push(
          `${path.relative(ROOT, abs)}:${src.getLineAndCharacterOfPosition(m.getStart(src)).line + 1} ${m.getText(src).replace(/\s+/g, ' ').slice(0, 110)}`,
        );
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  if (!edits.length) continue;
  let out = code;
  for (const e of edits.sort((a, b) => b.s - a.s)) out = out.slice(0, e.s) + e.t + out.slice(e.e);
  fs.writeFileSync(abs, out);
}
const lines = [...catalog].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `  '${k}': ${JSON.stringify(v)},`);
fs.writeFileSync(
  CAT,
  `/** Core's messages a person reads (refusals, alerts, run titles), English: the source. Keys are stable codes\n * (scripts/i18n/core-errors.mjs adds refusals); the UI shows them in the person's language, Core answers the English. */\nexport const CORE_EN = {\n${lines.join('\n')}\n};\n`,
);
console.log(`${made} coded, ${catalog.size} keys; left as they are:\n${left.join('\n')}`);
