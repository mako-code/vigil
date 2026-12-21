/**
 * Stray English: a string literal anywhere in the web app's UI code that reads as language but is not one of the sites
 * scan.mjs knows (a JSX text, a worded attribute or property, a shown call). It catches English that reaches the
 * screen by another road: a helper's `return 'encrypted'`, a ternary `on ? 'on' : 'off'` kept in a variable, a
 * template `${n} items`, an array of labels, an object field `{ label: 'Running' }` of no known kind.
 *
 * A string reads as language (`reads`) when, with `${…}` taken out, it has two letters together and
 * - it has a space, two words with letters, and is not code (no `=`, braces or brackets, a call, a CSS value, a
 *   selector, a path, a command line, a class list, a number and a unit), or
 * - it is one word: an English word a person reads (WORDS) or a capitalised word (`'Running'`) that is not a term the
 *   glossary keeps in English (KEPT: the same word in German, check-lib's SAME_WORDS).
 * A lone word is reported only where it is shown (`shownLone`): a JSX child or attribute, a worded field (`facts`,
 * `figure`, `label` …) or a field of a `…_WORDS` table, the label or value of a [label, value] row, what a words
 * function (`encryptionWords`, `roleWord`, `…Label`) returns, or an argument whose parameter is named for words
 * (`runOn(btn, name, params, working, done)`, found with the type checker). Elsewhere a lone word is a code (a phase,
 * a tab, a state the API gives). A word ending in `…` ("Connecting…") is always words.
 *
 * What is let through, and why (each one a class of string that is code, not words):
 *  1. imports, exports, types (`'a' | 'b'`), `declare`;
 *  2. a message key and its call: `t('…')`, `tk(…)`, `Msg k`, any `'area.key'`-shaped token;
 *  3. CSS: `class`/`className`/`classList` values and `classList.add/toggle/remove`, `style` values and
 *     `style.setProperty`, a variable or property whose name says class/cls/style/css/font/shape/easing/transition/
 *     animation, strings that are CSS values (units, `var(`, `calc(`, `px`, `ms`) or space-separated class lists;
 *  4. `data-*` attributes, `data-key`, `dataset`, ids, `querySelector`/`closest`/`matches` selectors;
 *  5. URLs and paths (`/…`, `http…`, `?tab=`), API call names (PascalCase `ListApps`, `/api/v1/…`), `fetch`, `read`,
 *     `write`, `execute`, `call`, `rpc` arguments;
 *  6. event names: `addEventListener`, `dispatchEvent`, `new CustomEvent`, `on(…)`, storage keys (`localStorage`);
 *  7. token-valued props and fields: `type`, `role`, `variant`, `size`, `icon`, `name`, `kind`, `tone`, `state`,
 *     `mode`, `align`, `side`, `method`, `key`, `id`, `value` … (CODE_KEY);
 *  8. comparisons against API values: `===`/`!==`/`==`/`!=`, `case 'X':`, `.includes('X')`, `['A','B'].includes(x)`,
 *     `new Set([...])`, `.has('X')`, `.startsWith`/`.endsWith`/`.indexOf`/`.split`/`.replace`/`.test`;
 *  9. object keys, element access (`m['Running']`), a `Record` of codes;
 * 10. developer text: `throw`, `new Error`, `super(…)` of an error, `console.*`, `assert`;
 * 11. what scan.mjs already reports (one report per site) and what `// i18n-ignore` marks (scan.mjs ignored());
 * 12. an explicit allow-list, scripts/i18n/stray-allow.txt: `<file>\t<text>\t<reason>` (the text as the report quotes
 *     it; scripts/i18n-check.mjs fails on a line the check no longer needs);
 * 13. a string the type checker says goes where a code goes: a union of string literals (`Tone`, a state), a
 *     template literal type (typedAsCode);
 * 14. a value of a message: a lone word given to `t('…', { x: on ? 'yes' : 'no' })` is an ICU select's case;
 * 15. a constant set of lone words (`const RUNNING = ['Running', 'Unhealthy']`, `new Set([...])`): values to test against;
 * 16. search keywords (`keywords: ['new', 'create']`), matched against what a person types, never shown.
 *
 * Test files are not scanned (the check reads packages/web/src only).
 */
import ts from '@typescript/typescript6';
import { scan, isLanguage, ignored, ALLOW } from './scan.mjs';
import { SAME_WORDS } from './check-lib.mjs';

/** English words a person reads when they stand alone (a state, a value, a unit, a verb on a button) */
export const WORDS = new Set(
  `
encrypted unencrypted running stopped paused failed failing succeeded success done pending queued waiting starting stopping
restarting removing removed created creating updated updating deploying deployed building built pulling pulled pushed
healthy unhealthy unknown online offline enabled disabled active inactive idle busy ready ok none never always nothing
empty open closed yes no on off true false all any some other default custom auto manual automatic
error errors warning warnings info critical ok fine good bad high low medium
day days hour hours minute minutes second seconds week weeks month months year years ago now today yesterday tomorrow
item items file files line lines entry entries change changes run runs time times more less left total free used
save cancel close delete remove add edit new create update deploy start stop restart pause unpause resume retry back
next previous done finish skip continue confirm apply reset clear search filter sort refresh reload copy copied
show hide more less expand collapse open view details settings overview loading saving saved reading waiting
unlimited forever latest current private public shared local remote required optional recommended
everyone nobody someone yours mine
`
    .split(/\s+/)
    .filter(Boolean),
);

/** a capitalised lone word that is a type, a term kept in English or the product: never reported alone */
const KEPT = new Set([
  // the glossary's terms kept in English (docs/i18n/GLOSSARY.de.md), the same word in German (check-lib's SAME_WORDS)
  ...SAME_WORDS,
  'Network',
  'Networks',
  'Rollback',
  'Rollbacks',
  'Leader',
  'Vigil',
  'Docker',
  'GitHub',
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
  'Secret',
  'Config',
  'Variable',
  'User',
  'UserGroup',
  'Logs',
  'Terminal',
  'Attach',
  'Inspect',
  'Processes',
  'Core',
  'Agent',
  'Night',
  'Linux',
  'Windows',
  'Escape',
  'Enter',
  'Tab',
  'Backspace',
  'Delete',
  'Home',
  'End',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'PageUp',
  'PageDown',
  'Shift',
  'Control',
  'Alt',
  'Meta',
]);

/** keys (props, fields, variables, parameters) whose value is a code, never words */
const CODE_KEY =
  /^(?:has|keywords|class|className|classList|cls|style|css|font|shape|easing|ease|transition|animation|anim|href|src|id|key|keys|ref|kind|tone|type|types|icon|glyph|sym|path|to|url|value|values|pattern|cmd|command|image|query|regex|re|d|method|name|names|role|variant|size|align|side|mode|state|states|status|scheme|lang|locale|target|rel|tab|tabs|exec|op|ops|area|morphKey|draw|for|accept|autocomplete|inputmode|enterkeyhint|dir|placement|position|level|levels|format|unit|units|color|colour|event|events|field|fields|column|columns|col|sort|order|by|param|params|prefix|suffix|sep|separator|delimiter|selector|sel|attr|attribute|prop|storageKey|storage|cache|channel|topic|host|hostname|origin|scope|view|layout|axis|fit|cursor|display|overflow|weight|width|height|from|until|template|tpl|mime|encoding|charset|algo|alg|hash|digest|ext|extension|tag|tags|label_key|labelKey|msgKey|code|codes|err_code|reason_code|which|where|how|kindName|resourceType|rtype|elem|el|tagName|element|node|flag|flags|option|opt|stage|step|via|source|sink|policy|strategy|arch|platform|os|driver|engine|provider|backend|transport|protocol|proto)$/i;
/** CSS properties (a keyframe, a style object) */
const CSS_KEY =
  /^(?:transform|opacity|filter|clipPath|clip-path|visibility|pointerEvents|pointer-events|transformOrigin|transform-origin|background|backgroundColor|color|border\w*|outline\w*|boxShadow|box-shadow|margin\w*|padding\w*|inset|top|left|right|bottom|zIndex|z-index|gridTemplate\w*|gap|flex\w*|justify\w*|alignItems|textAlign|whiteSpace|fontFamily|fontWeight|fontSize|lineHeight|letterSpacing|textTransform|contain|willChange|offset|composite|fill|stroke|rotate|scale|translate|maxWidth|minWidth|maxHeight|minHeight|easing|duration|delay|iterations|direction|family)$/;

/** a variable or property name that says it holds code */
const CODE_NAME =
  /(?:class|cls|style|css|font|easing|transition|animation|selector|Sel$|Key$|key$|Keys$|Id$|Ids$|^id|Url$|url$|Path$|path$|Href$|href$|Icon$|icon$|Event$|event$|Kind$|Type$|Name$|Mode$|State$|Status$|Token$|token$|Pattern$|Re$|Regex$|Attr$|Prop$|Query$|Method$|Op$|Code$|code$|Tag$|Storage)/;

/** calls whose string arguments are code */
const CODE_CALLS =
  /^(?:super|t|tk|tm|msg|log|warn|error|info|debug|trace|assert|querySelector|querySelectorAll|closest|matches|matchMedia|getElementById|getElementsByClassName|createElement|createElementNS|setAttribute|getAttribute|removeAttribute|hasAttribute|toggleAttribute|startsWith|endsWith|includes|indexOf|lastIndexOf|has|get|set|delete|test|exec|match|matchAll|replace|replaceAll|split|join|search|padStart|padEnd|addEventListener|removeEventListener|dispatchEvent|on|off|once|emit|setProperty|getPropertyValue|removeProperty|go|nav|navigate|setQuery|setParam|setSearchParams|param|read|write|execute|call|rpc|fetch|api|request|post|put|getItem|setItem|removeItem|add|remove|toggle|contains|animate|keyframes|require_|ensure|kindName|kindWord|opWords|stageWords|fmt|Symbol|RegExp|Number|parseInt|parseFloat|BigInt|Date|encodeURIComponent|decodeURIComponent|atob|btoa|structuredClone|sessionStorage|localStorage|postMessage|subscribe|unsubscribe|watch|share|magicMove|useListMotion|handOver|viewSwap|setScheme|scrollIntoView|focus|blur|select|setSelectionRange|execCommand|open|sym|glyph|Glyph|Sym|icon|morph|scrollerOf|slot|batch|untrack|on_|useParams|useSearchParams|useNavigate|useLocation|tabFrom|railTo|plural|clamp|Intl|DateTimeFormat|NumberFormat|RelativeTimeFormat|ListFormat|PluralRules|toLocaleString|toLocaleDateString|toLocaleTimeString|localeCompare|getComputedStyle|requestAnimationFrame|setTimeout|setInterval|importKey|generateKey|digest|sign|verify|encode|decode|TextEncoder|TextDecoder|Blob|File|URL|URLSearchParams|Response|Request|Headers|WebSocket|EventSource|Worker|BroadcastChannel|channel|attach|detach|connect|send|listen|bind|unbind|clipboard|writeText|readText|download|upload|mimeOf|lower|upper|toLowerCase|toUpperCase|cssVar|token|tok|spring|ease|duration|motion|cn|cva|clsx|twMerge|moved|route|page|useTab|useRead)$/;

const LETTERS = /\p{L}{2,}/u;
/** a key a message catalog uses: `area.key` */
const MSG_KEY = /^[a-z][\w-]*\.[\w.-]+$/;
/** code that has spaces: CSS values and class lists, selectors, commands, code, SVG paths, a format */
function codeWithSpaces(s) {
  if (/[=<>{}[\]|;\\]|=>|&&|\w\(/.test(s)) return true; // code, a call, a selector with brackets, a formula
  if (/\b(?:var|calc|rgba?|hsla?|url|minmax|repeat|translate\w*|scale\w*|rotate\w*|cubic-bezier|linear|steps|clamp|min|max|env)\(/.test(s))
    return true;
  if (/\d(?:px|fr|rem|em|ms|s|vh|vw|dvh|deg|%)\b|\b\d+(?:\.\d+)?\s+\d/.test(s)) return true; // CSS values, SVG numbers
  if (/^[Mm]\s*-?\d/.test(s)) return true; // an SVG path
  if (/^(?:[.#:]|\[|>|~|\+|\*)|\s[>~+]\s|^\w+\[/.test(s)) return true; // a selector
  if (/^(?:docker|git|npm|npx|node|vigil|curl|ssh|sudo|cd|ls|cat|echo|kubectl|msb|apt|apk|systemctl)\s/.test(s)) return true; // a command line
  if (/^\/|^https?:|^\w+:\/\//.test(s)) return true; // a path or URL
  if (
    /^(?:solid|dashed|dotted|none|auto|inherit|initial|unset|normal|bold|italic|flex|grid|block|inline|absolute|relative|fixed|sticky|center|start|end|left|right|top|bottom|row|column|wrap|nowrap|hidden|visible|scroll|pointer|transparent|currentColor|ease|ease-in|ease-out|ease-in-out|both|forwards|backwards|infinite|alternate)(?:\s|$)/.test(
      s,
    ) &&
    s.split(/\s+/).every((w) => /^[a-z-]+$|^\d/.test(w))
  )
    return true; // CSS keywords
  const words = s.split(/\s+/);
  // a class list or a list of tokens: every word lowercase with a dash, an underscore or a digit, or a code token
  if (
    words.every((w) => /^[a-z0-9]+(?:[-_:][a-z0-9]+)+$|^[a-z]+\d+$|^ui-|^pl-|^fl-|^v-|^--/.test(w) || /^[a-z]+(?:[A-Z][a-z0-9]*)+$/.test(w))
  )
    return true;
  // all-lowercase words that are not English (a class list of plain words: "tabular mono")
  if (words.every((w) => /^[a-z][a-z0-9-]*$/.test(w)) && !words.some((w) => WORDS.has(w) || FUNCTION_WORDS.has(w))) return true;
  return false;
}
const FUNCTION_WORDS = new Set(
  'a an the of to in on at by for with from and or not no is are was be been it its this that these those as if when than then into onto over under per via each every some any all one two'.split(
    ' ',
  ),
);

/** does this string read as words a person would read */
export function reads(raw) {
  const s = raw
    .replace(/\$\{\}/g, '1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!LETTERS.test(s)) return false;
  if (ALLOW.has(s) || MSG_KEY.test(s)) return false;
  // a number and a unit symbol (`${n} GiB`, `4 GiB`, `${ms} ms`): Intl writes the number, the unit is the same in German
  if (/^[\d\s.,·×/+-]*(?:B|kB|KB|MB|GB|TB|KiB|MiB|GiB|TiB|ms|s|µs|ns|min|h|d|CPU|CPUs|vCPU|%|°C|px|dp)$/.test(s)) return false;
  if (/\s/.test(s)) return !codeWithSpaces(s) && isLanguage(s) && (/\p{L}.*\s.*\p{L}/u.test(s) || /\d\s\p{L}{2,}|\p{L}{2,}\s\d/u.test(s));
  // one word
  const w = s.replace(/[.…:!?,]+$/, '');
  if (/^\p{Lu}\p{Ll}+$/u.test(w)) return !KEPT.has(w);
  if (/^\p{Ll}+$/u.test(w)) return WORDS.has(w);
  return false;
}

const isText = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateExpression(n);
const textOf = (n) => (ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map((s) => '${}' + s.literal.text).join('') : n.text);
const nameOf = (n) =>
  n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isPrivateIdentifier(n))
    ? n.text
    : n && ts.isComputedPropertyName(n)
      ? ''
      : (n?.getText?.() ?? '');
const calleeName = (call) => {
  const e = call.expression;
  if (e.kind === ts.SyntaxKind.SuperKeyword) return 'super';
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  if (ts.isElementAccessExpression(e)) return '';
  return '';
};
const CMP = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.InKeyword,
  ts.SyntaxKind.InstanceOfKeyword,
]);
const BRANCH = new Set([
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

/**
 * Live 4: an array made into one line of words, `[a, b].filter(Boolean).join(' · ')` (its parts are shown): the
 * `.join` call, or null. `.filter`, `.slice` and `.concat` on the way pass the parts on.
 */
function joinedLine(arr) {
  let x = arr;
  for (let i = 0; i < 6; i++) {
    const pa = x.parent;
    if (!pa || !ts.isPropertyAccessExpression(pa) || pa.expression !== x) return null;
    const call = pa.parent;
    if (!call || !ts.isCallExpression(call) || call.expression !== pa) return null;
    if (pa.name.text === 'join') return call;
    if (!/^(?:filter|slice|concat)$/.test(pa.name.text)) return null;
    x = call;
  }
  return null;
}

/**
 * Live 4: a parameter whose value goes into a message as a plain `{placeholder}` (not an ICU select's case): its
 * default is shown (`how = 'now'` given as `t('…', { how })`). `messages` is the English catalog.
 */
function paramShownByMessage(param, src, messages) {
  if (!messages || !ts.isIdentifier(param.name)) return false;
  const name = param.name.text;
  let f = param.parent;
  if (!f || !ts.isFunctionLike(f) || !f.body) return false;
  let shown = false;
  const visit = (n) => {
    if (shown) return;
    if (
      ts.isCallExpression(n) &&
      /^(?:t|tk)$/.test(calleeName(n)) &&
      n.arguments.length > 1 &&
      ts.isStringLiteralLike(n.arguments[0]) &&
      ts.isObjectLiteralExpression(n.arguments[1])
    ) {
      const msg = messages[n.arguments[0].text];
      for (const pr of n.arguments[1].properties) {
        const given = ts.isShorthandPropertyAssignment(pr)
          ? pr.name.text
          : ts.isPropertyAssignment(pr) && ts.isIdentifier(pr.initializer)
            ? pr.initializer.text
            : '';
        const key = nameOf(pr.name);
        if (given === name && typeof msg === 'string' && new RegExp(`\\{${key}\\}`).test(msg)) shown = true;
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(f.body);
  return shown;
}

/** the reason a string at `n` is code, or '' when nothing says so */
function codeContext(n, src) {
  let c = n;
  // climb through what passes a value on unchanged: branches, parens, `as`, `!`, arrays and spreads, `+`, templates
  for (let i = 0; i < 12 && c.parent; i++) {
    const p = c.parent;
    if (
      ts.isImportDeclaration(p) ||
      ts.isExportDeclaration(p) ||
      ts.isImportTypeNode?.(p) ||
      ts.isExternalModuleReference(p) ||
      ts.isModuleDeclaration(p)
    )
      return 'import';
    if (ts.isLiteralTypeNode(p) || ts.isTypeNode(p)) return 'type';
    if (ts.isBinaryExpression(p) && CMP.has(p.operatorToken.kind)) return 'comparison';
    if (ts.isCaseClause(p)) return 'case';
    if (ts.isElementAccessExpression(p) && p.argumentExpression === c) return 'element access';
    if (
      (ts.isPropertyAssignment(p) ||
        ts.isPropertyDeclaration(p) ||
        ts.isMethodDeclaration(p) ||
        ts.isGetAccessor(p) ||
        ts.isPropertySignature(p) ||
        ts.isEnumMember(p)) &&
      p.name === c
    )
      return 'object key';
    if (ts.isThrowStatement(p)) return 'thrown';
    if (ts.isNewExpression(p)) {
      const e = p.expression.getText(src);
      if (/^(?:Set|Map)$/.test(e) && p.parent && ts.isVariableDeclaration(p.parent) && /^[A-Z][A-Z0-9_]+$/.test(nameOf(p.parent.name)))
        return `constant set ${nameOf(p.parent.name)}`;
      if (
        /^(?:Error|TypeError|RangeError|Set|Map|WeakMap|WeakSet|CustomEvent|Event|KeyboardEvent|MouseEvent|RegExp|URL|URLSearchParams|Intl\.\w+|Blob|File|Worker|BroadcastChannel|EventSource|WebSocket|Request|Response|Headers|HttpError|DOMException|ResizeObserver|IntersectionObserver|MutationObserver|Date|Image|Audio)$/.test(
          e,
        )
      )
        return `new ${e}`;
    }
    if (ts.isCallExpression(p) && p.expression !== c) {
      const name = calleeName(p);
      const full = p.expression.getText(src);
      if (
        CODE_CALLS.test(name) ||
        /^(?:console|Object|Array|JSON|Math|Reflect|document|window|navigator|history|location|localStorage|sessionStorage|performance|crypto|CSS|el|node|root|host)\./.test(
          full,
        ) ||
        /\.(?:style|dataset|classList|searchParams|params)\./.test(full)
      )
        return `call ${name || full}`;
      // a call that receives the string as data: as long as the callee is not one that shows it, keep climbing only
      // when the callee passes it through (a wrapper like `String(x)`); otherwise it is the callee's business
      if (/^(?:String|trim|slice|lower|upper|cap|capitalize)$/.test(name)) {
        c = p;
        continue;
      }
      return '';
    }
    if (ts.isPropertyAccessExpression(p) && p.expression === c) {
      const m = p.name.text;
      // live 4: an array of parts made into one line (`[…].filter(Boolean).join(' · ')`): its words are shown
      const line = ts.isArrayLiteralExpression(c) ? joinedLine(c) : null;
      if (line) {
        c = line;
        continue;
      }
      // `['A','B'].includes(x)`, `'a b'.split(' ')`
      if (
        /^(?:includes|indexOf|has|some|every|find|split|map|filter|forEach|replace|startsWith|endsWith|match|test|at|concat|join|charAt|length)$/.test(
          m,
        )
      )
        return `.${m}`;
      return '';
    }
    if (ts.isConditionalExpression(p) && p.condition === c) return 'condition';
    if (
      ts.isConditionalExpression(p) ||
      ts.isParenthesizedExpression(p) ||
      ts.isAsExpression(p) ||
      ts.isSatisfiesExpression(p) ||
      ts.isNonNullExpression(p) ||
      ts.isTypeAssertionExpression(p) ||
      ts.isSpreadElement(p) ||
      ts.isArrayLiteralExpression(p) ||
      ts.isTemplateSpan(p) ||
      ts.isTemplateExpression(p) ||
      (ts.isBinaryExpression(p) && BRANCH.has(p.operatorToken.kind))
    ) {
      c = p;
      continue;
    }
    if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = p.left.getText(src);
      if (
        /(?:\.|^)(?:className|id|textContent|innerHTML|cssText|href|src|type|name|value|key|dataset\.\w+|style\.\w+|cursor|lang|dir|title)$/.test(
          left,
        ) &&
        !/(?:\.|^)(?:textContent|title)$/.test(left)
      )
        return `assigned to ${left}`;
      const last = left.split('.').pop();
      if (CODE_KEY.test(last) || CODE_NAME.test(last)) return `assigned to ${left}`;
      return '';
    }
    if (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) {
      const key = nameOf(p.name);
      // a value given to a message: a lone word there is an ICU select's case (`{ ci: on ? 'yes' : 'no' }`)
      const obj = p.parent;
      const holder = obj?.parent;
      if (
        !/\s/.test(textOf(n).trim()) &&
        holder &&
        ((ts.isCallExpression(holder) && /^(?:t|tk|tm)$/.test(calleeName(holder))) ||
          (ts.isJsxExpression(holder) && ts.isJsxAttribute(holder.parent) && holder.parent.name.getText(src) === 'values'))
      )
        return `select value ${key}`;
      if (
        CODE_KEY.test(key) ||
        CSS_KEY.test(key) ||
        CODE_NAME.test(key) ||
        /^(?:--|data-|aria-(?:hidden|live|current|expanded|selected|pressed|checked|controls|haspopup|orientation|sort|autocomplete|modal|level|busy|owns|activedescendant))/.test(
          key,
        )
      )
        return `field ${key}`;
      return '';
    }
    if (ts.isParameter(p) && p.initializer === c && paramShownByMessage(p, src, codeContext.messages)) return '';
    if (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p)) {
      const v = nameOf(p.name);
      // a constant set of lone words (`const RUNNING = ['Running', 'Unhealthy']`): values to test data against
      if (
        /^[A-Z][A-Z0-9_]+$/.test(v) &&
        c !== n &&
        !/\s/.test(textOf(n).trim()) &&
        (ts.isArrayLiteralExpression(c) || ts.isNewExpression(c))
      )
        return `constant set ${v}`;
      if (
        CODE_KEY.test(v) ||
        CODE_NAME.test(v) ||
        (/^[A-Z][A-Z0-9_]+$/.test(v) &&
          /(?:KEY|ID|CLASS|SEL|URL|PATH|EVENT|ICON|KIND|TYPE|NAME|MODE|PREFIX|RE|PATTERN|CSS|STYLE|EASE|SPRING|CODES?)S?$|^(?:KEY|ID|CLASS|SEL|URL|PATH|EVENT|ICON|KIND|TYPE|NAME|MODE|PREFIX|RE|PATTERN|CSS|STYLE|EASE|SPRING|CODES?)/.test(
            v,
          ))
      )
        return `variable ${v}`;
      return '';
    }
    if (ts.isJsxAttribute(p) || (ts.isJsxExpression(p) && p.parent && ts.isJsxAttribute(p.parent))) {
      const a = ts.isJsxAttribute(p) ? p : p.parent;
      const an = a.name.getText(src);
      if (
        /^(?:class|className|htmlFor|classList|style|href|src|id|key|ref|kind|tone|type|name|icon|for|role|d|viewBox|fill|stroke|lang|method|accept|autocomplete|inputmode|enterkeyhint|pattern|mode|variant|size|align|side|morphKey|draw|shape|state|status|target|rel|tab|value|params|exec|path|to|scheme|width|height|x|y|cx|cy|r|points|transform|placement|dir|level|tag|as|sym|glyph|area|op|reading-key|data-[\w-]+|aria-(?:hidden|live|current|expanded|selected|pressed|checked|controls|haspopup|orientation|sort|autocomplete|modal|level|busy|owns|activedescendant|keyshortcuts))$/.test(
          an,
        ) ||
        CODE_NAME.test(an)
      )
        return `attribute ${an}`;
      return '';
    }
    if (ts.isJsxExpression(p) || ts.isReturnStatement(p) || ts.isArrowFunction(p) || ts.isExpressionStatement(p)) return '';
    return '';
  }
  return '';
}

/**
 * (13 above) a string whose type says it is a code: where it goes expects a union of string literals (`Tone`, `'ok' | 'bad'`,
 *     an API state), or a template literal type. Words go where a `string` (or JSX) goes; a code goes where only
 *     some strings may.
 */
function typedAsCode(checker, n) {
  let c = n;
  // the type the outermost expression the string flows into is expected to have
  for (let i = 0; i < 8 && c.parent; i++) {
    const p = c.parent;
    if (
      (ts.isConditionalExpression(p) && p.condition !== c) ||
      ts.isParenthesizedExpression(p) ||
      (ts.isBinaryExpression(p) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind))
    )
      c = p;
    else break;
  }
  const isCode = (t) => {
    if (!t) return false;
    if (t.flags & (ts.TypeFlags.StringLiteral | ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping)) return true;
    if (t.isUnion()) {
      // a setter's `T | ((prev: T) => T)`: its function form says nothing
      const parts = t.types.filter(
        (x) =>
          !(
            x.flags &
            (ts.TypeFlags.Undefined |
              ts.TypeFlags.Null |
              ts.TypeFlags.Void |
              ts.TypeFlags.BooleanLiteral |
              ts.TypeFlags.NumberLiteral |
              ts.TypeFlags.Number)
          ) && !x.getCallSignatures().length,
      );
      return (
        parts.length > 0 &&
        parts.every((x) => x.flags & (ts.TypeFlags.StringLiteral | ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping))
      );
    }
    return false;
  };
  if (isCode(checker.getContextualType(c))) return true;
  // a `const x = 'a'` with no annotation: the declared names' uses say it (x is compared, keyed, passed as a code):
  // left to the context rules
  return false;
}

/** functions whose result is words: a lone lowercase word they return is shown (`encryptionWords` → 'encrypted') */
const WORDY_FN =
  /(?:Words?|Word|Label|Labels|Text|Line|Lines|Facts|Fact|Said|Say|Title|Hint|Summary|Phrase|Sentence|Caption|Note|Why|Reading|Status[A-Z]?\w*Text|words?|label|text|line|facts|said|title|hint|summary|phrase|caption|note|why)$/;
const SHOWN_KEY =
  /^(?:title|body|label|hint|sub|help|description|placeholder|reading|empty|note|text|word|words|heading|caption|tip|confirm|message|detail|why|summary|eyebrow|question|said|say|headline|supporting|tooltip|explain|blurb|legend|noun|reason|emptyText|saying|subtitle|alt|then|later|tagline|lines|kicker|nothing|short|long|facts|fact|line|figure|now|value|working|done|busy|doing|overline|trailing|beside|meta|extra|aria-label|ariaLabel)$/;
/**
 * A lone lowercase word is shown only where it reaches the screen: a JSX child or a worded attribute, a worded field,
 * the value of a [label, value] row, a template that is shown, or what a words function (WORDY_FN) returns. Elsewhere a
 * lone lowercase word is almost always a code (a key, a phase, a tab, a CSS keyword).
 */
function shownLone(n, src, checker) {
  let c = n;
  for (let i = 0; i < 10 && c.parent; i++) {
    const p = c.parent;
    if (
      (ts.isConditionalExpression(p) && p.condition !== c) ||
      ts.isParenthesizedExpression(p) ||
      ts.isAsExpression(p) ||
      ts.isNonNullExpression(p) ||
      (ts.isBinaryExpression(p) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind))
    ) {
      c = p;
      continue;
    }
    if (ts.isTemplateSpan(p)) {
      c = p.parent;
      continue;
    }
    if (ts.isJsxExpression(p)) return ts.isJsxElement(p.parent) || ts.isJsxFragment(p.parent) || ts.isJsxAttribute(p.parent);
    if (ts.isPropertyAssignment(p)) {
      if (SHOWN_KEY.test(nameOf(p.name)) || WORDY_FN.test(nameOf(p.name)) || nameOf(p.name) === 'group') return true;
      // a field of a table of words (`const TIME_WORDS = { absolute: 'Clock' }`)
      const holder = p.parent?.parent;
      return (
        !!holder &&
        ts.isVariableDeclaration(holder) &&
        (/(?:WORDS|LABELS|TITLES|HEADINGS)$/.test(nameOf(holder.name)) || WORDY_FN.test(nameOf(holder.name)))
      );
    }
    if (ts.isCallExpression(p) && p.expression !== c && checker) {
      // the parameter it is given to: `runOn(btn, 'Deploy', {…}, 'Deploying', 'Deployed')` → working, done
      const sig = checker.getResolvedSignature(p);
      const i = p.arguments.indexOf(c);
      const param = sig?.parameters[Math.min(i, (sig?.parameters.length ?? 1) - 1)];
      return !!param && (SHOWN_KEY.test(param.name) || WORDY_FN.test(param.name));
    }
    if (ts.isParameter(p) && p.initializer === c) return paramShownByMessage(p, src, codeContext.messages);
    if (ts.isArrayLiteralExpression(p)) {
      // live 4: parts of one line of words (`[…].filter(Boolean).join(' · ')`): shown where the line is
      const line = joinedLine(p);
      if (line) {
        c = line;
        continue;
      }
      // a [label, value] row of facts (either half), in a list of rows or beside a message
      if (
        p.elements.length === 2 &&
        (ts.isArrayLiteralExpression(p.parent) ||
          ts.isSpreadElement(p.parent) ||
          p.elements.some((e) => e !== c && /^t\(/.test(e.getText(src))))
      )
        return true;
      c = p;
      continue;
    }
    if (ts.isVariableDeclaration(p))
      return /(?:WORDS|LABELS|TITLES|HEADINGS|NAMES_SHOWN)$/.test(nameOf(p.name)) || WORDY_FN.test(nameOf(p.name));
    if (ts.isReturnStatement(p) || (ts.isArrowFunction(p) && p.body === c)) {
      let f = p;
      while (f && !ts.isFunctionLike(f)) f = f.parent;
      if (!f) return false;
      const nm = f.name
        ? nameOf(f.name)
        : f.parent && ts.isVariableDeclaration(f.parent)
          ? nameOf(f.parent.name)
          : f.parent && ts.isPropertyAssignment(f.parent)
            ? nameOf(f.parent.name)
            : '';
      return WORDY_FN.test(nm) || SHOWN_KEY.test(nm);
    }
    return false;
  }
  return false;
}

/** a word made plural with an English suffix: `${x}s` (x a string) or `x + 's'`; its text as reported, or '' */
function pluralSuffix(n, checker) {
  const isStr = (e) => {
    if (!checker) return !ts.isNumericLiteral(e);
    const t = checker.getTypeAtLocation(e);
    return (
      !!(t.flags & (ts.TypeFlags.String | ts.TypeFlags.StringLiteral)) ||
      (t.isUnion() && t.types.every((x) => x.flags & (ts.TypeFlags.String | ts.TypeFlags.StringLiteral)))
    );
  };
  if (ts.isTemplateExpression(n)) {
    for (const sp of n.templateSpans)
      if (/^(?:s|es)(?:$|[\s.,:;)])/.test(sp.literal.text) && n.templateSpans.length === 1 && !n.head.text && isStr(sp.expression))
        return textOf(n);
    return '';
  }
  if (
    ts.isBinaryExpression(n) &&
    n.operatorToken.kind === ts.SyntaxKind.PlusToken &&
    ts.isStringLiteral(n.right) &&
    /^(?:s|es)$/.test(n.right.text) &&
    isStr(n.left)
  )
    return `+ '${n.right.text}'`;
  return '';
}

/** allow-list lines `<file>\t<text>\t<reason>` (a `#` line is a comment) → a set of `file\ttext` */
export function parseAllow(text) {
  const out = new Map();
  for (const l of text.split('\n')) {
    if (!l.trim() || l.startsWith('#')) continue;
    const [file, str, reason] = l.split('\t');
    if (!file || str === undefined || !reason?.trim()) throw new Error(`stray-allow.txt: "${l}" needs <file>\\t<text>\\t<reason>`);
    out.set(`${file}\t${str}`, reason.trim());
  }
  return out;
}

/**
 * Every stray site in a file: { kind: 'stray', node, text, line }. `known` are the nodes scan.mjs already reports.
 */
export function straySites(fileName, code, { allow = new Map(), checker = null, typedSrc = null, messages = null } = {}) {
  codeContext.messages = messages;
  const { src: plain, sites: plainSites } = scan(fileName, code);
  // with a type checker, walk the program's own source file (its nodes carry types) and match scan's sites by position
  const src = typedSrc ?? plain;
  const sites = typedSrc ? plainSites.map((s) => ({ ...s, pos: s.node.getStart(plain) })) : plainSites;
  const known = new Set(sites.map((s) => (typedSrc ? s.pos : s.node)));
  const out = [];
  if (/^\/\/ i18n-ignore-file/m.test(code)) return out;
  const visit = (n) => {
    if (
      ts.isImportDeclaration(n) ||
      ts.isExportDeclaration(n) ||
      ts.isTypeNode(n) ||
      ts.isTypeAliasDeclaration(n) ||
      ts.isInterfaceDeclaration(n)
    )
      return;
    // live 4: a word from data made plural in English (`${type}s`, `name + 's'`): a plural is a message's (kindNames,
    // ICU plural), never an English suffix. Only a string (with types: not a number, `${n}s` is seconds)
    const plural = pluralSuffix(n, checker);
    if (plural && !codeContext(n, src) && !(checker && typedAsCode(checker, n))) {
      const line = src.getLineAndCharacterOfPosition(n.getStart(src)).line;
      const shown = JSON.stringify(plural);
      if (!ignored(src, n) && !allow.has(`${fileName}\t${shown}`)) out.push({ kind: 'stray', node: n, text: plural, line: line + 1 });
    }
    if (isText(n) && !known.has(typedSrc ? n.getStart(src) : n)) {
      const text = textOf(n);
      const lone = !/\s/.test(text.replace(/\$\{\}/g, '').trim());
      // a lone word (`'encrypted'`, `'Running'`, `'Scan'`) is reported only where it is shown (shownLone)
      const mustShow = lone && !/…$/.test(text.trim());
      if (reads(text) && (!mustShow || shownLone(n, src, checker)) && !codeContext(n, src) && !(checker && typedAsCode(checker, n))) {
        const line = src.getLineAndCharacterOfPosition(n.getStart(src)).line;
        const shown = JSON.stringify(text.replace(/\s+/g, ' ').trim());
        if (!ignored(src, n) && !allow.has(`${fileName}\t${shown}`)) out.push({ kind: 'stray', node: n, text, line: line + 1 });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}
