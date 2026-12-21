/**
 * Where a source file shows a person English that is not a message: shared by the check (scripts/i18n-check.mjs) and
 * the extractor (scripts/i18n/extract.mjs).
 *
 * A site is
 * - a JSX text node with a word in it;
 * - a string (or template) given to a JSX attribute people read: title, aria-label, placeholder, label, and the
 *   props of Vigil's components that hold words (ATTRS);
 * - a string in a JSX expression, directly or as a branch of `a ? 'x' : 'y'`, `a || 'x'`, `a ?? 'x'`;
 * - a string given to an object's property that holds words (toast titles, menu items, tabs: PROPS);
 * - a string given to a call that shows it (CALLS: the argument positions).
 *
 * What is not language is let through: no letter in it, a single token that is code (`--fg-2`, `a.b`, `#id`), the
 * product name, units Intl writes. `// i18n-ignore` lets a site through on purpose: on its statement (above it, or after
 * its last line) or on the site's own line (ignored()).
 */
import ts from '@typescript/typescript6';

const ATTRS = new Set([
  'title',
  'aria-label',
  'aria-description',
  'aria-roledescription',
  'aria-valuetext',
  'placeholder',
  'alt',
  'label',
  'reading',
  'hint',
  'eyebrow',
  'empty',
  'help',
  'description',
  'heading',
  'subtitle',
  'supporting',
  'caption',
  'confirm',
  'note',
  'tip',
  'sub',
  'none',
  'word',
  'words',
  'verb',
  'lead',
  'summary',
  'headline',
  'action',
  'actionLabel',
  'cancelLabel',
  'confirmLabel',
  'okLabel',
  'doneLabel',
  'emptyText',
  'nothing',
  'body',
  'message',
  'detail',
  'why',
  'question',
  'say',
  'said',
  'unit',
  'suffix',
  'prefix',
  'trailingText',
  'leadingText',
  'supportingText',
  'headlineText',
  'overline',
  'legend',
  'tooltip',
  'name-label',
  'text',
  'busyLabel',
  'doneText',
  'busyText',
  'kicker',
  'title-text',
  'explain',
  'blurb',
  'saying',
  'later',
  'then',
  'emptyLabel',
  'search-label',
  'searchPlaceholder',
  'noun',
  'nouns',
  'working',
  'done',
  'reason',
  'tagline',
  'running',
  'stopping',
  'saveLabel',
  'savingLabel',
  'savedLabel',
  'aria-placeholder',
  'ariaLabel',
  'nextLabel',
  'backLabel',
  'skipLabel',
  'aLabel',
  'bLabel',
  'memLine',
  'cpuLine',
  'idle',
  'finishLabel',
  'countLabel',
  'endLabel',
  'clearLabel',
  'emptyLabel',
  'moreLabel',
  'what',
  'doing',
  'facts',
  'fact',
  'count',
  'meta',
  'line',
  'extra',
  'trailing',
  'beside',
  'side',
]);
const PROPS = new Set([
  'title',
  'body',
  'label',
  'hint',
  'sub',
  'help',
  'description',
  'placeholder',
  'reading',
  'empty',
  'note',
  'text',
  'word',
  'words',
  'heading',
  'caption',
  'tip',
  'confirm',
  'verb',
  'lead',
  'message',
  'detail',
  'why',
  'summary',
  'eyebrow',
  'aria-label',
  'ariaLabel',
  'question',
  'said',
  'say',
  'headline',
  'supporting',
  'name_label',
  'tooltip',
  'explain',
  'blurb',
  'confirmLabel',
  'cancelLabel',
  'actionLabel',
  'busy',
  'done',
  'doing',
  'legend',
  'noun',
  'nouns',
  'reason',
  'unitLabel',
  'emptyText',
  'saying',
  'subtitle',
  'alt',
  'then',
  'later',
  'tagline',
  'lines',
  'kicker',
  'none',
  'nothing',
  'longLabel',
  'shortLabel',
  'short',
  'long',
  'plural',
  'singular',
  'facts',
  'line',
]);
/** callee name → argument positions that are shown */
export const CALLS = {
  toast: [0],
  say: [0],
  setErr: [0],
  setError: [0],
  fail: [0],
  setDetail: [0],
  setNote: [0],
  setMessage: [0],
  announce: [0],
  ask: [0, 1],
  need: [0, 1],
  field: [0, 2],
  looks: [0],
  tabLink: [1],
  setStatus: [0],
  setHint: [0],
  setSaid: [0],
  confirmFirst: [0, 1],
  warn: [0],
  notice: [0],
  explain: [0],
};

const LETTERS = /\p{L}{2,}/u;
const CODEY =
  /^(?:[-\w]+(?:[.:/#@][-\w]*)+|--[\w-]+|[a-z]+(?:[A-Z][a-z0-9]*)+|[A-Z0-9_]{2,}|[a-z0-9]+(?:-[a-z0-9]+)+|[a-z_]+(?:_[a-z0-9]+)+|https?:\S+|\S+\.(?:ts|tsx|js|css|svg|png|json|yml|yaml|toml|md))$/;
/** words that are not language: the product, and kinds of things named as their code name */
export const ALLOW = new Set([
  'Vigil',
  'Docker',
  'GitHub',
  'OK',
  'ID',
  'URL',
  'API',
  'CPU',
  'RAM',
  'TOML',
  'YAML',
  'JSON',
  'SSH',
  'LDAP',
  'OIDC',
  'TLS',
  'AWS',
  'CLI',
  'MCP',
  'PTY',
  'IP',
  'DNS',
  'HTTP',
  'HTTPS',
  'TCP',
  'UDP',
  'sha256',
  'cron',
  'msb',
  'git',
  'docker',
  'compose',
  'ldap://',
  'ldaps://',
]);

/** is this text language a person reads (not code, not empty, not a lone allowed name) */
export function isLanguage(text) {
  const s = text.replace(/\s+/g, ' ').trim();
  if (!s || !LETTERS.test(s)) return false;
  if (ALLOW.has(s)) return false;
  if (!/\s/.test(s) && CODEY.test(s)) return false;
  // a lone lowercase token: a code word (a CSS class, a key, an icon name) unless it is in the JSX text itself
  return true;
}

const linesOf = new WeakMap();
const HOLDS_STATEMENTS = (n) => ts.isSourceFile(n) || ts.isBlock(n) || ts.isModuleBlock(n) || ts.isCaseClause(n) || ts.isDefaultClause(n);
const IN_JSX = (n) => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n) || ts.isJsxExpression(n);
/**
 * Whether `// i18n-ignore` lets a site through: the mark on the first line, the line above or the last line of the site
 * or of anything that holds it, up to its statement (inside JSX: up to the element's child that holds it). A statement
 * laid out over several lines, by Prettier or by hand, keeps the mark its one line had, above it or after its end.
 */
export function ignored(src, node) {
  let lines = linesOf.get(src);
  if (!lines) linesOf.set(src, (lines = src.text.split('\n')));
  const marked = (l) => /i18n-ignore/.test(lines[l] ?? '');
  const lineAt = (pos) => src.getLineAndCharacterOfPosition(pos).line;
  for (let n = node; n && !ts.isSourceFile(n); n = n.parent) {
    const first = lineAt(n.getStart(src));
    if (marked(first) || marked(first - 1) || marked(lineAt(n.end))) return true;
    if (n.parent && (HOLDS_STATEMENTS(n.parent) || (IN_JSX(n) && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))))) break;
  }
  return false;
}

const isText = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n);
const textOf = (n) => (ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map((s) => '${}' + s.literal.text).join('') : n.text);

/** a lone lowercase word in an attribute is usually a code word (`kind="icon"`); in text, it is language */
function wordy(text, strict) {
  if (!isLanguage(text)) return false;
  const s = text.trim();
  if (strict && !/\s/.test(s) && !/^[A-Z]/.test(s)) return false;
  return true;
}

/** attributes whose one lowercase word is still a word (elsewhere one lowercase word is usually an icon or a code) */
const ALWAYS_WORDS = new Set([
  'title',
  'aria-label',
  'ariaLabel',
  'placeholder',
  'alt',
  'label',
  'aria-description',
  'nextLabel',
  'backLabel',
  'cancelLabel',
  'skipLabel',
  'finishLabel',
]);
/** properties that hold code, never words */
const CODE_PROP =
  /^(--[\w-]+|'--[\w-]+'|class|\w*[cC]lassName|style|href|src|id|key|kind|tone|type|icon|path|to|url|value|pattern|cmd|command|image|query|regex|re|css|d|method|name)$/;
/** attributes that hold code, never words */
const CODE_ATTR =
  /^(class|\w*[cC]lassName|htmlFor|classList|style|href|src|id|key|ref|kind|tone|type|name|icon|for|role|d|viewBox|fill|stroke|lang|method|accept|autocomplete|inputmode|pattern|mode|variant|size|align|data-[\w-]+|morphKey|draw|shape|state|status|what|target|rel|tab|value|params|exec|path|to|scheme|width|height|x|y|cx|cy|r|points|transform)$/;
/** a list of Tailwind classes ("inline-flex h-6 items-center gap-1.5"): code, wherever it is kept */
const classes = (s) => {
  const words = s.trim().split(/\s+/);
  return words.length > 1 && words.every((w) => /^[!-]?[a-z0-9:/[\]().%_#*&>~=,'@-]+$/.test(w)) && words.some((w) => /[-:]/.test(w));
};
/** a string that reads as a sentence or a phrase in an attribute of no known kind ("Reading the runs…") */
const prose = (s) => !classes(s) && isLanguage(s) && (/^\p{Lu}\p{Ll}+[ ,’']/u.test(s.trim()) || /…$/.test(s.trim()));

/** a lone word that is always a word a person reads (a value in a row of facts) */
const UI_WORDS = new Set(['None', 'Yes', 'No', 'Off', 'On', 'Open', 'Closed', 'Nothing', 'Never', 'Empty']);
/** an English function word between spaces: a template with one is a phrase ("added ${ago}", "${n} failed") */
const PROSE_WORD =
  /(?:^|\s)(?:on|in|at|by|of|to|for|with|since|from|and|or|the|ago|left|running|failed|added|used|ended|made|deployed|took|is|are|was|not|no|until|after|before|every|last|next|only|more|waiting|selected|changed|stopped|paused|open|missing|taken|kept|none|its|their|this|that|still|already|again|yet|now|here|there|when|it|if|as|each|what|how|where|then|than|also|own|which|back|out|up|down|all|so)(?:\s|$|[.,:;])/i;
/** a counted English noun beside a value ("${n} characters") */
const COUNT_WORD =
  /(?:^|\s)(?:characters|times|minutes|hours|seconds|days|weeks|files|lines|items|entries|servers|apps|containers|images|volumes|services|replicas|nodes|tasks|keys|people|users|groups|changes|runs|errors|alerts|copies|backups|versions|builds|deploys|cores|threads|processes|ports|networks|secrets|variables|bytes|more|less|left|total)(?:\s|$|[.,:;)])/i;
/** a string that reads as words a person reads: a phrase starting with a capital, or three words or more */
const sentence = (s) => {
  const x = s.replace(/\$\{\}/g, '1').trim();
  if (/^\s*[\w."\[\]-]+ = |^\s*(?:const|let|await|import|export) /.test(x)) return false; // TOML, code
  if (UI_WORDS.has(x)) return 'lone';
  if (classes(x)) return false;
  if (/\$\{\}/.test(s) && /\s/.test(x) && COUNT_WORD.test(x)) return true;
  if (!isLanguage(x) || /^[\w-]+$/.test(x)) return false;
  if (/[<>{}]|\S=\S|\b(?:var|calc|rgba?|url|minmax|repeat|translate\w*|scale)\(|\d(?:px|fr|rem|em|ms|vh|vw)\b|^--|^\.|^#|^\//.test(x))
    return false;
  if (UI_WORDS.has(x)) return true;
  if (/\s/.test(x) && PROSE_WORD.test(x)) return true;
  return (
    /^\p{Lu}\p{Ll}+\s+\S/u.test(x) ||
    (/^\p{Lu}\p{Ll}+[.…:]?$/u.test(x) && false) ||
    (x.split(/\s+/).length >= 3 && /^[\p{L}\d]/u.test(x) && !/^[a-z]+(?:[-_][a-z]+)*(?:\s+[a-z]+(?:[-_][a-z]+)*)*$/.test(x)) ||
    (/\s/.test(x) && /[.…?]$/.test(x))
  );
};
const DEV_CALLS =
  /^(log|warn|error|info|debug|assert|querySelector|querySelectorAll|closest|matches|matchMedia|setAttribute|getAttribute|removeAttribute|startsWith|endsWith|includes|test|replace|split|join|t|tk|addEventListener|removeEventListener|setProperty|getPropertyValue|go|setQuery|read|write|execute|fetch|cn|cva|clsx|twMerge|moved|route|page)$/;
/** resource types and kinds named as their code (the same word in German): never a lone heading to translate */
const TYPE_NAMES = new Set([
  'Server',
  'Swarm',
  'App',
  'Build',
  'Builder',
  'Repo',
  'Workflow',
  'Blueprint',
  'NotificationChannel',
  'Sandbox',
  'System',
  'Update',
  'Container',
  'Image',
  'Volume',
  'Network',
  'Service',
  'Node',
  'Task',
]);
/** a `what` that is a code (a permission a Lacks names, the HookRow for the kept-English Deploy, the product) */
const WHAT_CODES = new Set(['Logs', 'Terminal', 'Attach', 'Inspect', 'Processes', 'Deploy', 'Core']);
/** an array (or a row of one) that also holds messages: its words are headings or labels people read */
function amongMessages(arr) {
  const has = (a) => /\bt\('/.test(a.getText());
  if (has(arr)) return true;
  const up = arr.parent;
  return (
    !!up &&
    ts.isArrayLiteralExpression(up) &&
    up.elements.some((e) => e !== arr && ts.isArrayLiteralExpression(e) && /^\[\s*t\('/.test(e.getText()))
  );
}
/** a lone word shown as a value: a branch of a choice, or the value of a [label, value] row of facts */
function displayed(top) {
  const p = top.parent;
  if (!p) return false;
  if (top !== top.getSourceFile() && (ts.isConditionalExpression(top) || ts.isBinaryExpression(top))) {
    const q = p;
    if (ts.isArrayLiteralExpression(q) && q.elements.length === 2 && q.elements[1] === top) return true;
    if (ts.isJsxExpression(q) || ts.isTemplateSpan(q)) return true;
    if (ts.isPropertyAssignment(q) && /^(now|value|line|sub|facts|detail|supporting)$/.test(q.name.getText())) return true;
    if (ts.isArrowFunction(q) || ts.isReturnStatement(q)) return false;
  }
  return ts.isArrayLiteralExpression(p) && p.elements.length === 2 && p.elements[1] === top && /^t\(/.test(p.elements[0].getText());
}
/** developer text: a comparison, a case, a key, a thrown or logged error */
export function devOnly(n) {
  const p = n.parent;
  if (!p) return false;
  if (
    ts.isBinaryExpression(p) &&
    [
      ts.SyntaxKind.EqualsEqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsToken,
      ts.SyntaxKind.ExclamationEqualsToken,
    ].includes(p.operatorToken.kind)
  )
    return true;
  if (
    ts.isCaseClause(p) ||
    ts.isElementAccessExpression(p) ||
    ((ts.isGetAccessor(p) || ts.isMethodDeclaration(p)) && p.name === n) ||
    (ts.isPropertyAssignment(p) && p.name === n) ||
    ts.isLiteralTypeNode(p)
  )
    return true;
  if (ts.isThrowStatement(p) || ts.isNewExpression(p)) return true;
  return false;
}

/** the expression a string sits in, climbing through branches (?:, ||, ??, &&, parens) */
function climb(n) {
  let p = n;
  while (
    p.parent &&
    ((ts.isConditionalExpression(p.parent) && p.parent.condition !== p) ||
      ts.isParenthesizedExpression(p.parent) ||
      (ts.isBinaryExpression(p.parent) &&
        [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(
          p.parent.operatorToken.kind,
        ) &&
        p.parent.right === p))
  )
    p = p.parent;
  return p;
}

const calleeName = (call) => {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return '';
};

/**
 * Every site in a source file. Each: { kind: 'text'|'attr'|'expr'|'prop'|'call', node, text, line, name }.
 */
export function scan(fileName, code) {
  const src = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const out = [];
  if (/^\/\/ i18n-ignore-file/m.test(code)) return { src, sites: out };
  const add = (kind, node, text, name = '') => {
    if (ignored(src, node)) return;
    out.push({ kind, node, text, name, line: src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1 });
  };
  const visit = (n) => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isTypeNode(n)) return;
    if (ts.isJsxText(n)) {
      if (isLanguage(n.text)) add('text', n, n.text);
      return;
    }
    if (isText(n)) {
      const text = textOf(n);
      const p = n.parent;
      // a JSX attribute's value
      if (ts.isJsxAttribute(p)) {
        const an = p.name.getText(src);
        if (
          !(an === 'what' && WHAT_CODES.has(text)) && ATTRS.has(an)
            ? wordy(text, !ALWAYS_WORDS.has(an))
            : !CODE_ATTR.test(an) && (prose(text) || sentence(text))
        )
          add('attr', n, text, an);
        if (!out.length || out[out.length - 1].node !== n) ts.forEachChild(n, visit);
        return;
      }
      const top = climb(n);
      const tp = top.parent;
      if (tp && ts.isJsxExpression(tp)) {
        const holder = tp.parent;
        if (ts.isJsxAttribute(holder)) {
          const an = holder.name.getText(src);
          if (
            !(an === 'what' && WHAT_CODES.has(text)) && ATTRS.has(an)
              ? wordy(text, !ALWAYS_WORDS.has(an))
              : !CODE_ATTR.test(an) && (prose(text) || sentence(text))
          )
            add('attr', n, text, an);
        } else if (
          wordy(text, true) ||
          ((ts.isJsxElement(holder) || ts.isJsxFragment(holder)) && isLanguage(text) && /\s/.test(text.trim()))
        )
          add('expr', n, text);
        if (!out.length || out[out.length - 1].node !== n) ts.forEachChild(n, visit);
        return;
      }
      if (tp && ts.isPropertyAssignment(tp) && tp.initializer === top) {
        const key = tp.name.getText(src).replace(/^['"]|['"]$/g, '');
        if (
          PROPS.has(key)
            ? wordy(text, true)
            : sentence(text) === true &&
              (!CODE_PROP.test(key) ||
                (/\s/.test(text.trim()) && /^\p{Lu}/u.test(text.trim())) ||
                (key === 'value' && ts.isTemplateExpression(n) && PROSE_WORD.test(text.replace(/\$\{\}/g, '1'))))
        )
          add(PROPS.has(key) ? 'prop' : 'prose', n, text, key);
        if (!out.length || out[out.length - 1].node !== n) ts.forEachChild(n, visit);
        return;
      }
      if (tp && ts.isCallExpression(tp)) {
        const name = calleeName(tp);
        const pos = Object.hasOwn(CALLS, name) ? CALLS[name] : undefined;
        const i = tp.arguments.indexOf(top);
        if (pos && pos.includes(i) && wordy(text, true)) add('call', n, text, name);
        if (DEV_CALLS.test(name) || ts.isNewExpression(tp) || (pos && pos.includes(i))) return;
      }
      // anywhere else: a phrase or a sentence ("Back to the runs", "It may have been renamed.") is language
      const said = sentence(text);
      if (said === 'lone' ? displayed(top) : said && !devOnly(top)) add('prose', n, text);
      // a lone capitalised word among messages: a column heading or a row's label ("State" beside t('…'))
      else if (
        !said &&
        /^\p{Lu}\p{Ll}{1,}$/u.test(text) &&
        !ALLOW.has(text) &&
        !TYPE_NAMES.has(text) &&
        ts.isArrayLiteralExpression(n.parent) &&
        amongMessages(n.parent)
      )
        add('prose', n, text);
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return { src, sites: out };
}
