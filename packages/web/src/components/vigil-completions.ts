/**
 * Completions for an action's client: `vigil.` offers its methods; inside `vigil.read(`, `vigil.write(` and
 * `vigil.execute(` it offers every call of that kind by name (from Core's /openapi.json, so it is always the
 * registry as it runs), and inside the params object the params the call is known to take. Params come from
 * what Core documents (openapi), the execution's target key (EXECUTIONS), and the shapes every resource type
 * shares (Create/Update/Copy/Rename/Delete); nothing is guessed beyond that.
 */
import type { Completion, CompletionContext, CompletionResult, CompletionSource } from '@codemirror/autocomplete';
import { pickedCompletion } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { EXECUTIONS, RESOURCE_TYPES, resourceKey } from '@vigil/shared';
import { t } from '../i18n';

type Kind = 'read' | 'write' | 'execute';
interface Param {
  name: string;
  doc?: string;
}
interface Call {
  name: string;
  kind: Kind;
  summary?: string;
  params: Param[];
}

const METHODS: { name: string; sig: string; info: string }[] = [
  {
    name: 'read',
    sig: "read('Name', params)",
    get info() {
      return t('parts.anyReadListsGetsInspects');
    },
  },
  {
    name: 'write',
    sig: "write('Name', params)",
    get info() {
      return t('parts.anyWriteCreateUpdateDelete');
    },
  },
  {
    name: 'execute',
    sig: "execute('Name', params)",
    get info() {
      return t('parts.startsAnExecutionAndAnswers');
    },
  },
  {
    name: 'executeAndWait',
    sig: "executeAndWait('Name', params)",
    get info() {
      return t('parts.startsAnExecutionAndWaits');
    },
  },
  {
    name: 'waitForRun',
    sig: 'waitForRun(id)',
    get info() {
      return t('parts.waitsForAnyUpdateTo');
    },
  },
];

/** the param that names a resource of each type (GetApp takes `app`) */
const keyOf = (type: string) => resourceKey(type);

/** what an app's executions take beyond the app (read from Core's handlers) */
const APP_EXTRA: Record<string, Param[]> = {
  DeployApp: [
    {
      name: 'services',
      get doc() {
        return t('parts.onlyTheseServices');
      },
    },
  ],
  PullApp: [{ name: 'services' }],
  StartApp: [{ name: 'services' }],
  RestartApp: [{ name: 'services' }],
  StopApp: [
    { name: 'services' },
    {
      name: 'timeout_s',
      get doc() {
        return t('parts.secondsBeforeAKill');
      },
    },
  ],
  DestroyApp: [
    { name: 'services' },
    { name: 'remove_orphans' },
    { name: 'left_on' },
    {
      name: 'timeout_s',
      get doc() {
        return t('parts.secondsBeforeAKill');
      },
    },
  ],
  RunAppService: [
    {
      name: 'service',
      get doc() {
        return t('parts.theServiceToRun');
      },
    },
    {
      name: 'command',
      get doc() {
        return t('parts.insteadOfItsOwn');
      },
    },
    {
      name: 'detach',
      get doc() {
        return t('parts.inTheBackground2');
      },
    },
  ],
  RollbackApp: [
    {
      name: 'history_id',
      get doc() {
        return t('parts.aDeployFromListappdeployhistory');
      },
    },
  ],
};

function knownParams(kind: Kind, name: string, documented: Param[]): Param[] {
  const out: Param[] = [...documented];
  const add = (p: Param) => !out.some((x) => x.name === p.name) && out.push(p);
  if (kind === 'execute') {
    const meta = (EXECUTIONS as Record<string, { key?: string; target: string; batch?: boolean }>)[name];
    if (meta?.key) add({ name: meta.key, doc: t('parts.theTolowercaseIdOrName', { type: meta.target }) });
    for (const p of APP_EXTRA[name] ?? []) add(p);
  }
  const type = RESOURCE_TYPES.find(
    (it) =>
      name === `Create${it}` ||
      name === `Update${it}` ||
      name === `Copy${it}` ||
      name === `Rename${it}` ||
      name === `Delete${it}` ||
      name === `Get${it}Busy`,
  );
  if (type) {
    if (name.startsWith('Create')) for (const p of ['name', 'config', 'description', 'tags']) add({ name: p });
    else if (name.startsWith('Update')) ['id', 'config'].forEach((p) => add({ name: p }));
    else if (name.startsWith('Copy') || name.startsWith('Rename')) ['id', 'name'].forEach((p) => add({ name: p }));
    else if (name.startsWith('Delete')) add({ name: 'id' });
    else
      add({
        name: keyOf(type),
        get doc() {
          return t('parts.idOrName');
        },
      });
  }
  return out;
}

let catalog: Promise<Record<Kind, Call[]>> | null = null;
/** Every call Core registers, read once from /openapi.json. */
function loadCatalog(): Promise<Record<Kind, Call[]>> {
  catalog ??= fetch('/openapi.json', { credentials: 'same-origin' })
    .then((r) => r.json())
    .then(
      (doc: {
        paths: Record<
          string,
          {
            post: {
              summary?: string;
              tags?: string[];
              requestBody?: { content?: { 'application/json'?: { schema?: { properties?: Record<string, { description?: string }> } } } };
            };
          }
        >;
      }) => {
        const out: Record<Kind, Call[]> = { read: [], write: [], execute: [] };
        for (const [path, op] of Object.entries(doc.paths ?? {})) {
          // one route for every call (/api/v1/<Name>): its kind is a tag, not part of the path
          const name = path.split('/').pop();
          const kind = op.post.tags?.find((x): x is Kind => x === 'read' || x === 'write' || x === 'execute');
          if (!kind || !name) continue;
          const props = op.post.requestBody?.content?.['application/json']?.schema?.properties ?? {};
          const documented = Object.entries(props).map(([k, v]) => ({ name: k, doc: v.description }));
          out[kind].push({
            name,
            kind,
            summary: op.post.summary && op.post.summary !== name ? op.post.summary : undefined,
            params: knownParams(kind, name, documented),
          });
        }
        for (const k of Object.keys(out) as Kind[]) out[k].sort((a, b) => a.name.localeCompare(b.name));
        return out;
      },
    )
    .catch(() => {
      catalog = null;
      return { read: [], write: [], execute: [] };
    });
  return catalog;
}

const infoOf = (c: Call) => () => {
  const el = document.createElement('div');
  el.className = 'cm-vigil-info';
  const head = document.createElement('b');
  head.textContent = c.name;
  el.append(head);
  const exec = c.kind === 'execute' ? (EXECUTIONS as Record<string, { label: string; target: string }>)[c.name] : undefined;
  const line = c.summary ?? (exec ? `${exec.label} (${exec.target})` : undefined);
  if (line) {
    const p = document.createElement('p');
    p.textContent = line;
    el.append(p);
  }
  if (c.params.length) {
    const ul = document.createElement('ul');
    for (const x of c.params) {
      const li = document.createElement('li');
      const code = document.createElement('code');
      code.textContent = x.name;
      li.append(code);
      if (x.doc) li.append(` ${x.doc}`);
      ul.append(li);
    }
    el.append(ul);
  }
  return el;
};

/** Put `text` in for [from, to) and the caret `caret` characters into it. */
const put = (text: string, caret: number) => (view: EditorView, completion: Completion, from: number, to: number) =>
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + caret },
    annotations: pickedCompletion.of(completion),
    userEvent: 'input.complete',
  });

const CALL = /\bvigil\.(read|write|execute|executeAndWait)\(\s*(['"`]?)(\w*)$/;
const PARAMS = /\bvigil\.(read|write|execute|executeAndWait)\(\s*(['"`])(\w+)\2\s*,\s*\{([^{}]*)$/;

export const vigilCompletions: CompletionSource = async (ctx: CompletionContext): Promise<CompletionResult | null> => {
  // vigil.<method>
  const member = ctx.matchBefore(/\bvigil\.\w*$/);
  if (member) {
    return {
      from: member.from + 'vigil.'.length,
      options: METHODS.map((m) => ({
        label: m.name,
        type: 'method',
        detail: m.sig.slice(m.name.length),
        info: m.info,
        boost: m.name === 'executeAndWait' ? -1 : 0,
      })),
      validFor: /^\w*$/,
    };
  }
  const line = ctx.state.doc.lineAt(ctx.pos);
  const before = line.text.slice(0, ctx.pos - line.from);
  const after = line.text.slice(ctx.pos - line.from);

  // the call's name
  const call = CALL.exec(before);
  if (call) {
    const kind: Kind = call[1] === 'executeAndWait' ? 'execute' : (call[1] as Kind);
    const quote = call[2];
    const word = call[3];
    if (!quote && !word && !ctx.explicit) return null;
    const calls = (await loadCatalog())[kind];
    if (ctx.aborted) return null;
    const closed = quote && after.startsWith(quote);
    // the call is closed too, unless a ) already stands after the caret
    const paren = /^\s*\)/.test(after) ? '' : ')';
    return {
      from: ctx.pos - word.length,
      options: calls.map((c) => {
        const first = c.params[0];
        const q = quote || "'";
        // the caret lands in the first param's value (or after the call when nothing is known)
        const head = closed ? c.name : `${quote ? '' : q}${c.name}${q}, ${first ? `{ ${first.name}: '` : '{}'}`;
        const tail = closed ? '' : `${first ? "' }" : ''}${paren}`;
        const text = head + tail;
        const caret = closed ? c.name.length + 1 : first ? head.length : text.length;
        const exec = c.kind === 'execute' ? (EXECUTIONS as Record<string, { label: string; target: string }>)[c.name] : undefined;
        return {
          label: c.name,
          type: kind === 'read' ? 'property' : kind === 'write' ? 'variable' : 'function',
          detail: exec ? exec.target : undefined,
          info: infoOf(c),
          apply: put(text, caret),
        };
      }),
      validFor: /^\w*$/,
    };
  }

  // a param of a known call
  const from = Math.max(0, ctx.pos - 4000);
  const params = PARAMS.exec(ctx.state.sliceDoc(from, ctx.pos));
  if (params) {
    const body = params[4];
    const at = /(?:^|,)\s*(\w*)$/.exec(body);
    if (!at) return null;
    const kind: Kind = params[1] === 'executeAndWait' ? 'execute' : (params[1] as Kind);
    const c = (await loadCatalog())[kind].find((x) => x.name === params[3]);
    if (!c?.params.length || ctx.aborted) return null;
    const used = new Set([...body.matchAll(/(\w+)\s*:/g)].map((m) => m[1]));
    return {
      from: ctx.pos - at[1]!.length,
      options: c.params
        .filter((x) => !used.has(x.name))
        .map((x) => ({ label: x.name, type: 'property', detail: x.doc, apply: `${x.name}: ` })),
      validFor: /^\w*$/,
    };
  }
  return null;
};
