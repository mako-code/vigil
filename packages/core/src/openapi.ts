/**
 * An OpenAPI 3.1 document of every read, write and execute call in the registry, with each call's request schema
 * and what it needs. The schemas come from where the calls are defined:
 *
 *   - the handlers' own param types, read from Core's source (`read('GetTag', (p: { tag: string }) => …)`), with
 *     the interfaces they name (ListQuery, ExportOptions…) and Vigil's shared types (ResourceTarget, ResourceType…);
 *   - every resource type's generic calls (List<Plural>, Get<Type>, Create<Type>…) with its config's JSON Schema
 *     from the zod schemas in @vigil/shared;
 *   - every execution's target param and permission from EXECUTIONS;
 *   - what calls answer (the 200 response): every execution its run, every resource type's generic calls its
 *     resource or list rows, and declared or inferred handler results, as TypeScript types read from @vigil/shared and
 *     Core, each named type a component (`#/components/schemas/<Name>`).
 *
 * Built once and kept; if reading the source fails the document still lists every call (fail soft).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as shared from '@vigil/shared';
import {
  ALERT_TYPES,
  APPROVAL_CALLS,
  PROTECTION_CALLS,
  CONFIG_SCHEMAS,
  EXECUTIONS,
  KEY_ACCESS,
  PERMISSION_LEVELS,
  RESOURCE_PLURALS,
  RESOURCE_TYPES,
  SEVERITY_LEVELS,
  SPECIFIC_PERMISSIONS,
  TAG_COLORS,
  type ExecutionMeta,
  type ResourceType,
  resourceKey,
} from '@vigil/shared';
import { registry, type ApiDoc } from './api.ts';
import { core } from './core.ts';
import { RESULTS } from './openapi-results.ts';
import { INFERRED_RESULTS, LIST_INFO } from './api-inferred.ts';
import { log } from './log.ts';

export type Schema = Record<string, unknown>;
type Kind = 'read' | 'write' | 'execute';
interface CallInfo {
  params?: Schema;
  /** what the caller needs, in words; only where it is certain */
  permission?: string;
  /** where it is defined, for people reading the reference */
  source?: string;
}

const words = (t: string) => t.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
const keyOf = (type: ResourceType) => resourceKey(type);

// ------------------------------------------------------------------ a small reader of TypeScript types
type Tok = { k: 'id' | 'str' | 'num' | 'p'; v: string };

/** Tokens of TypeScript from `at`, comments skipped, until `max` tokens. */
function tokenize(src: string, at: number, max = 4000): Tok[] {
  const out: Tok[] = [];
  let i = at;
  while (i < src.length && out.length < max) {
    const c = src[i];
    if (/\s/.test(c)) i++;
    else if (c === '/' && src[i + 1] === '/') i = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i);
    else if (c === '/' && src[i + 1] === '*') i = src.indexOf('*/', i + 2) < 0 ? src.length : src.indexOf('*/', i + 2) + 2;
    else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      out.push({ k: 'str', v: src.slice(i + 1, j) });
      i = j + 1;
    } else if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, i + 80))!;
      out.push({ k: 'id', v: m[0] });
      i += m[0].length;
    } else if (/\d/.test(c)) {
      const m = /^\d+(\.\d+)?/.exec(src.slice(i, i + 40))!;
      out.push({ k: 'num', v: m[0] });
      i += m[0].length;
    } else if (c === '=' && src[i + 1] === '>') {
      out.push({ k: 'p', v: '=>' });
      i += 2;
    } else {
      out.push({ k: 'p', v: c });
      i++;
    }
  }
  return out;
}

class TypeReader {
  private i = 0;
  private toks: Tok[];
  private named: Map<string, string>;
  private depth: number;
  /** results: a named type as a $ref to its component (undefined: read it as params are) */
  private components?: Components;
  constructor(toks: Tok[], named: Map<string, string>, depth = 0, components?: Components) {
    this.toks = toks;
    this.named = named;
    this.depth = depth;
    this.components = components;
  }
  private peek(o = 0) {
    return this.toks[this.i + o];
  }
  private eat(v: string) {
    if (this.peek()?.v === v) {
      this.i++;
      return true;
    }
    return false;
  }
  type(): Schema {
    this.eat('|');
    const parts = [this.intersection()];
    while (this.eat('|')) parts.push(this.intersection());
    if (parts.length === 1) return parts[0];
    const consts = parts.map((p) => p.const);
    if (consts.every((c) => c !== undefined)) return { enum: consts };
    return { anyOf: parts };
  }
  private resolve(schema: Schema) {
    if (typeof schema.$ref !== 'string') return schema;
    return this.components?.schemas[schema.$ref.replace('#/components/schemas/', '')] ?? schema;
  }
  private intersection(): Schema {
    let left = this.postfix();
    while (this.eat('&')) {
      const right = this.postfix();
      const a = this.resolve(left);
      const b = this.resolve(right);
      // An allOf with a closed object would reject the additional fields of the derived type.
      const closed = a.additionalProperties === false || b.additionalProperties === false;
      if (a.type === 'object' && b.type === 'object' && (closed || (!left.$ref && !right.$ref))) {
        const required = new Set([...((a.required as string[]) ?? []), ...((b.required as string[]) ?? [])]);
        left = {
          type: 'object',
          properties: { ...(a.properties as object), ...(b.properties as object) },
          ...(required.size ? { required: [...required] } : {}),
          ...(closed ? { additionalProperties: false } : {}),
        };
      } else left = { allOf: [left, right] };
    }
    return left;
  }
  private postfix(): Schema {
    let t = this.primary();
    while (this.peek()?.v === '[') {
      if (this.peek(1)?.v === ']') {
        this.i += 2;
        t = { type: 'array', items: t };
      } else if (this.peek(1)?.k === 'str' && this.peek(2)?.v === ']') {
        // an indexed access, T['status']: that property's type, when T reads as an object (else nothing is said)
        const key = this.peek(1)!.v;
        this.i += 3;
        const props = (this.resolve(t).properties ?? {}) as Record<string, Schema>;
        t = Object.hasOwn(props, key) ? props[key]! : {};
      } else {
        // T[number], T[K]…: not followed
        let d = 0;
        do {
          const v = this.peek()?.v;
          if (v === '[') d++;
          if (v === ']') d--;
          this.i++;
        } while (this.peek() && d > 0);
        t = {};
      }
    }
    return t;
  }
  private args(): Schema[] {
    const out: Schema[] = [];
    if (!this.eat('<')) return out;
    do out.push(this.type());
    while (this.eat(','));
    this.eat('>');
    return out;
  }
  private primary(): Schema {
    const t = this.peek();
    if (!t) return {};
    if (t.v === '{') return this.object();
    if (t.v === '(') {
      this.i++;
      const inner = this.type();
      this.eat(')');
      return inner;
    }
    if (t.v === '[') {
      // a tuple
      this.i++;
      const items: Schema[] = [];
      while (this.peek() && this.peek()!.v !== ']') {
        items.push(this.type());
        this.eat(',');
      }
      this.eat(']');
      return { type: 'array', prefixItems: items };
    }
    this.i++;
    if (t.k === 'str') return { type: 'string', const: t.v };
    if (t.k === 'num') return { type: 'number', const: Number(t.v) };
    if (t.k !== 'id') return {};
    // a qualified name (z.infer…) is not followed
    while (this.peek()?.v === '.' && this.peek(1)?.k === 'id') this.i += 2;
    const a = this.args();
    // in a result, a target is what Core answers (its id), not what a caller may give (an id or a name)
    if (this.components && t.v === 'ResourceTarget') {
      const r = this.components.ref(t.v);
      if (r) return r;
    }
    switch (t.v) {
      case 'string':
        return { type: 'string' };
      case 'number':
        return { type: 'number' };
      case 'boolean':
        return { type: 'boolean' };
      case 'true':
      case 'false':
        return { type: 'boolean', const: t.v === 'true' };
      case 'null':
        return { type: 'null' };
      case 'unknown':
      case 'any':
      case 'object':
        return {};
      case 'undefined':
      case 'never':
      case 'void':
        return { not: {} };
      case 'Array':
      case 'ReadonlyArray':
        return { type: 'array', items: a[0] ?? {} };
      case 'Record':
        return { type: 'object', additionalProperties: a[1] ?? {} };
      case 'Omit':
      case 'Pick': {
        const base = this.resolve(a[0] ?? {});
        const selected = this.resolve(a[1] ?? {});
        const keys = new Set(Array.isArray(selected.enum) ? selected.enum : [selected.const]);
        const keep = (k: string) => keys.has(k) === (t.v === 'Pick');
        const properties = Object.fromEntries(Object.entries(base.properties ?? {}).filter(([k]) => keep(k)));
        const required = ((base.required as string[]) ?? []).filter(keep);
        return { type: 'object', properties, ...(required.length ? { required } : {}) };
      }
      case 'Partial': {
        // every key optional (one level, as TypeScript's own)
        const { required: _required, title: _title, ...rest } = this.resolve(a[0] ?? {});
        return rest;
      }
      case 'Readonly':
      case 'Required':
        return a[0] ?? {};
      case 'ResourceType':
        return { enum: [...RESOURCE_TYPES] };
      case 'Resource': {
        const kinds = a[0]?.enum ?? [a[0]?.const];
        if (!this.components || !Array.isArray(kinds)) return {};
        const choices = kinds.filter((k) => RESOURCE_TYPES.includes(k)).map((k) => this.components!.ref(k)!);
        return choices.length > 1 ? { anyOf: choices } : (choices[0] ?? {});
      }
      case 'ResourceTarget':
        return {
          type: 'object',
          properties: { type: { enum: [...RESOURCE_TYPES, 'System'] }, id: { type: 'string', description: 'id or name' } },
          required: ['type', 'id'],
        };
      case 'TagColor':
        return { enum: [...TAG_COLORS] };
      case 'PermissionLevel':
        return { enum: [...PERMISSION_LEVELS] };
      case 'ExecutionName':
        return { enum: Object.keys(EXECUTIONS) };
      case 'SpecificPermission':
        return { enum: [...SPECIFIC_PERMISSIONS] };
      case 'SeverityLevel':
        return { enum: [...SEVERITY_LEVELS] };
      case 'AlertType':
        return { enum: [...ALERT_TYPES] };
      case 'KeyAccess':
        return { enum: [...KEY_ACCESS] };
      case 'TargetType':
        return { enum: [...RESOURCE_TYPES, 'System'] };
    }
    const r = this.components?.ref(t.v);
    if (r) return r;
    const body = this.named.get(t.v);
    if (body && this.depth < 4) {
      try {
        return { ...new TypeReader(tokenize(body, 0), this.named, this.depth + 1, this.components).type(), title: t.v };
      } catch {
        // a type the reader cannot follow is described by its name
      }
    }
    return { description: t.v };
  }
  private object(): Schema {
    this.eat('{');
    const properties: Record<string, Schema> = {};
    const required: string[] = [];
    let extra: Schema | undefined;
    while (this.peek() && this.peek()!.v !== '}') {
      this.eat('readonly');
      const k = this.peek()!;
      if (k.v === '[') {
        // an index signature: [k: string]: T
        while (this.peek() && this.peek()!.v !== ']') this.i++;
        this.eat(']');
        this.eat(':');
        extra = this.type();
      } else if (k.k === 'id' || k.k === 'str' || k.k === 'num') {
        this.i++;
        const optional = this.eat('?');
        if (this.peek()?.v === '(') {
          // a method: skip it
          let d = 0;
          while (this.peek()) {
            const v = this.peek()!.v;
            this.i++;
            if (v === '(' || v === '{') d++;
            if (v === ')' || v === '}') d--;
            if (d === 0 && (this.peek()?.v === ';' || this.peek()?.v === ',' || this.peek()?.v === '}')) break;
          }
        } else if (this.eat(':')) {
          properties[k.v] = this.type();
          if (!optional) required.push(k.v);
        }
      } else {
        this.i++;
      }
      if (!this.eat(';')) this.eat(',');
    }
    this.eat('}');
    return { type: 'object', properties, ...(required.length ? { required } : {}), ...(extra ? { additionalProperties: extra } : {}) };
  }
}

/** The text of a `{ … }` starting at `open` (braces balanced, strings and comments skipped). */
function braced(src: string, open: number): string {
  let d = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i += src[i] === '\\' ? 2 : 1);
    } else if (c === '/' && src[i + 1] === '/') i = src.indexOf('\n', i);
    // (a block comment's apostrophe, "Core's", is no string)
    else if (c === '/' && src[i + 1] === '*') i = src.indexOf('*/', i + 2) < 0 ? -1 : src.indexOf('*/', i + 2) + 1;
    else if (c === '{') d++;
    else if (c === '}' && --d === 0) return src.slice(open, i + 1);
    if (i < 0) break;
  }
  return '';
}

/** Core's source files, read once. */
let read_: { file: string; text: string }[] | null = null;
function sources(): { file: string; text: string }[] {
  if (read_) return read_;
  const root = fileURLToPath(new URL('.', import.meta.url));
  const out: { file: string; text: string }[] = [];
  for (const dir of ['', 'modules']) {
    for (const f of readdirSync(join(root, dir)).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))) {
      out.push({ file: join(dir, f), text: readFileSync(join(root, dir, f), 'utf8') });
    }
  }
  return (read_ = out);
}

/**
 * Each call's params and permission, read from the source where it is registered; the types its params name are
 * Core's and @vigil/shared's (resultTypes: interfaces with what they extend, and aliases such as a union of words).
 */
function fromSource(files: { file: string; text: string }[], named: Map<string, string>): Map<string, CallInfo> {
  const out = new Map<string, CallInfo>();
  // an execution registered for one or many targets (many/manyOrOne, api.ts) is an execution too
  const reg = /\b(read|write|execute|many|manyOrOne)\(\s*'([A-Za-z0-9]+)'\s*,\s*(?:async\s*)?\(([^)]*?)(?:\)|$)/dg;
  for (const { file, text } of files) {
    for (const m of text.matchAll(reg)) {
      const [, how, name] = m;
      const kind = how === 'many' || how === 'manyOrOne' ? 'execute' : how;
      const head = m[3] ?? '';
      const start = m.indices![3]![0];
      const info: CallInfo = { source: `packages/core/src/${file}` };
      const pm = /^\s*(_?p\w*)\s*(:)?/.exec(head);
      if (!head.trim() || pm?.[1].startsWith('_')) {
        // (), (_p, ctx), (_p: unknown, ctx): the call takes nothing
        info.params = { type: 'object', properties: {} };
      } else if (pm?.[2]) {
        try {
          info.params = new TypeReader(tokenize(text, start + head.indexOf(':') + 1, 3000), named).type();
        } catch {
          // a handler type the reader cannot follow: the call is listed without it
        }
        // one target or several: the handler is called once per target with its key, but the caller may name them
        // with the plural or a pattern instead (EXECUTIONS' many), so the key is not required of the caller
        const key = how === 'many' || how === 'manyOrOne' ? (EXECUTIONS as Record<string, ExecutionMeta>)[name]?.key : undefined;
        if (key && Array.isArray(info.params?.required)) {
          const required = (info.params.required as string[]).filter((k) => k !== key);
          if (required.length) info.params.required = required;
          else delete info.params.required;
        }
      }
      // the handler's own checks, up to the next registration
      const body = text.slice(m.index!, m.index! + 1200);
      // (a registration of any kind ends it: a quoted name, a template-literal one, or a loop over names)
      const next = body
        .slice(m[0].length)
        .search(/\n\s*(read|write|execute|many|manyOrOne)\(\s*['`]|\n\s*(for|export|function|const|let)\b|\n\}/);
      const own = next >= 0 ? body.slice(0, m[0].length + next) : body;
      // an untyped (p, ctx) handed to serverFor(p…) takes the server (it reads p.server)
      if (!info.params && /\bserverFor\(\s*p\b/.test(own))
        info.params = {
          type: 'object',
          properties: { server: { type: 'string', description: 'the server: id or name' } },
          required: ['server'],
        };
      // its first statement is the admin check
      if (/=>\s*\{\s*requireAdmin\(ctx\.user\)/.test(own)) info.permission = 'Admin';
      // secret environments: admins, or a role's capability (roles.ts)
      else if (/=>\s*\{\s*requireEnvironmentManager\(ctx\.user\)/.test(own))
        info.permission = 'Admin, or the capability secrets.environments.manage';
      else {
        const r = /require_\(\s*ctx\.user\s*,\s*\{\s*type:\s*'(\w+)'[^)]*?'(Read|Execute|Write)'(?:\s*,\s*'(\w+)')?/.exec(own);
        if (r) info.permission = `${r[2]} on the ${words(r[1])}${r[3] ? ` with ${r[3]}` : ''}`;
      }
      out.set(`${kind}:${name}`, info);
    }
  }
  return out;
}

/** A resource type's config as JSON Schema (from its zod schema), everything optional for updates. */
function configSchema(type: ResourceType, partial: boolean): Schema {
  try {
    // zod (v4) schemas write their own JSON Schema; an update sends only what changes
    type Zod = { partial?: () => Zod; toJSONSchema: (o: object) => Schema };
    const s = (CONFIG_SCHEMAS as unknown as Record<string, Zod>)[type];
    const j = (partial && s.partial ? s.partial() : s).toJSONSchema({ io: 'input', unrepresentable: 'any' });
    delete j.$schema;
    // a change is merged into what is stored before the whole config is checked (resources.ts): a part of a nested
    // setting is a change too
    return partial ? optionalDeep(j) : j;
  } catch {
    return { type: 'object' };
  }
}

/** A schema with no key required at any depth. */
function optionalDeep(x: unknown): Schema {
  if (Array.isArray(x)) return x.map(optionalDeep) as unknown as Schema;
  if (!x || typeof x !== 'object') return x as Schema;
  return Object.fromEntries(
    Object.entries(x)
      .filter(([k]) => k !== 'required')
      .map(([k, v]) => [k, optionalDeep(v)]),
  );
}

const LIST_QUERY: Schema = {
  type: 'object',
  properties: {
    query: {
      type: 'object',
      properties: {
        tags: { type: 'array', items: { type: 'string' } },
        tag_behavior: { enum: ['All', 'Any'] },
        names: { type: 'array', items: { type: 'string' } },
        templates: { enum: ['Include', 'Exclude', 'Only'] },
        search: { type: 'string' },
      },
    },
    limit: { type: 'number' },
    offset: { type: 'number' },
    sort: { type: 'string' },
    sort_desc: { type: 'boolean' },
  },
};

/** The generic calls of every resource type. */
function generic(): Map<string, CallInfo> {
  const out = new Map<string, CallInfo>();
  const id = { type: 'string', description: 'id or name' };
  const obj = (properties: Record<string, Schema>, required: string[] = []) => ({
    type: 'object',
    properties,
    ...(required.length ? { required } : {}),
  });
  for (const type of RESOURCE_TYPES) {
    const plural = RESOURCE_PLURALS[type];
    const w = words(type);
    const src = 'packages/core/src/modules/resources-api.ts';
    out.set(`read:List${plural}`, { params: LIST_QUERY, permission: `Signed in; lists the ${words(plural)} you can read`, source: src });
    out.set(`read:List${plural}WithConfig`, {
      params: LIST_QUERY,
      permission: `Signed in; lists the ${words(plural)} you can read`,
      source: src,
    });
    out.set(`read:Get${type}`, { params: obj({ [keyOf(type)]: id }, [keyOf(type)]), permission: `View on the ${w}`, source: src });
    out.set(`read:Get${type}Busy`, { params: obj({ [keyOf(type)]: id }, [keyOf(type)]), permission: `View on the ${w}`, source: src });
    out.set(`read:Count${plural}`, { params: obj({}), permission: `Signed in; counts the ${words(plural)} you can read`, source: src });
    const meta = { description: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, template: { type: 'boolean' } };
    out.set(`write:Create${type}`, {
      params: obj({ name: { type: 'string' }, config: configSchema(type, true), ...meta, from_template: id }, ['name']),
      permission: `Allowed to create ${words(plural)}`,
      source: src,
    });
    out.set(`write:Copy${type}`, {
      params: obj({ [keyOf(type)]: id, name: { type: 'string' } }, [keyOf(type), 'name']),
      permission: `View on the ${w} and allowed to create ${words(plural)}`,
      source: src,
    });
    out.set(`write:Update${type}`, {
      params: obj({ [keyOf(type)]: id, config: configSchema(type, true) }, [keyOf(type), 'config']),
      permission: `Manage on the ${w}`,
      source: src,
    });
    out.set(`write:Rename${type}`, {
      params: obj({ [keyOf(type)]: id, name: { type: 'string' } }, [keyOf(type), 'name']),
      permission: `Manage on the ${w}`,
      source: src,
    });
    out.set(`write:Delete${type}`, { params: obj({ [keyOf(type)]: id }, [keyOf(type)]), permission: `Manage on the ${w}`, source: src });
  }
  return out;
}

/** Calls made in a loop in provider-accounts.ts (git and registry accounts), and the ones sharing a handler there. */
function accounts(): Map<string, CallInfo> {
  const out = new Map<string, CallInfo>();
  const src = 'packages/core/src/modules/provider-accounts.ts';
  const str = { type: 'string' };
  const target = {
    type: 'object',
    description: "add the accounts on this server's agent",
    properties: { type: { enum: ['Server'] }, id: { type: 'string', description: 'id or name' } },
    required: ['type', 'id'],
  };
  for (const kind of ['GitAccount', 'RegistryAccount']) {
    const account = {
      type: 'object',
      properties: {
        domain: str,
        username: str,
        token: { type: 'string', writeOnly: true },
        ...(kind === 'GitAccount' ? { https: { type: 'boolean' } } : {}),
      },
    };
    out.set(`read:List${kind}s`, {
      params: { type: 'object', properties: { domain: str } },
      permission: 'Signed in (tokens are never returned)',
      source: src,
    });
    out.set(`read:Get${kind}`, {
      params: { type: 'object', properties: { id: str }, required: ['id'] },
      permission: 'Signed in (tokens are never returned)',
      source: src,
    });
    out.set(`write:Create${kind}`, {
      params: { type: 'object', properties: { account: { ...account, required: ['domain', 'username'] } }, required: ['account'] },
      permission: 'Admin',
      source: src,
    });
    out.set(`write:Update${kind}`, {
      params: { type: 'object', properties: { id: str, account }, required: ['id', 'account'] },
      permission: 'Admin',
      source: src,
    });
    out.set(`write:Delete${kind}`, {
      params: { type: 'object', properties: { id: str }, required: ['id'] },
      permission: 'Admin',
      source: src,
    });
  }
  for (const n of ['ListRegistryAccountsFromConfig']) {
    out.set(`read:${n}`, {
      params: { type: 'object', properties: { target } },
      permission: 'Signed in; View on the target when one is given',
      source: src,
    });
  }
  return out;
}

/** An execution's target param and what it needs, from EXECUTIONS; `ownTarget`: its registration finds its target itself (the key may be left out). */
function execution(name: string, ownTarget = false): CallInfo | undefined {
  const m = (EXECUTIONS as Record<string, ExecutionMeta>)[name];
  if (!m) return undefined;
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  if (m.key && m.many) {
    // one by its key, or several: a list of them, or a name pattern
    properties[m.key] = { type: 'string', description: `the ${words(String(m.target))}: id or name` };
    properties[`${m.key}s`] = {
      type: 'array',
      items: { type: 'string' },
      description: `several ${words(String(m.target))}s, by id or name: each runs on its own`,
    };
    properties.pattern = {
      type: 'string',
      description: `instead of ${m.key}: names, wildcards (*) or /regex/, comma separated: which ${words(String(m.target))}s`,
    };
  } else if (m.key) {
    properties[m.key] = { type: 'string', description: `the ${words(String(m.target))}: id or name` };
    if (!ownTarget) required.push(m.key);
  }
  if (m.container) {
    properties.container = { type: 'string', description: 'the container name' };
    required.push('container');
  }
  // a System execution that is not admin-only says no more here: its handler's own checks decide
  const permission = m.admin ? 'Admin' : m.target === 'System' ? undefined : `${m.level ?? 'Operate'} on the ${words(String(m.target))}`;
  return { params: { type: 'object', properties, ...(required.length ? { required } : {}) }, permission };
}

function merge(a: Schema | undefined, b: Schema | undefined): Schema | undefined {
  if (!a) return b;
  if (!b) return a;
  if (a.type === 'object' && b.type === 'object') {
    const required = [...new Set([...((a.required as string[]) ?? []), ...((b.required as string[]) ?? [])])];
    return {
      type: 'object',
      properties: { ...(a.properties as object), ...(b.properties as object) },
      ...(required.length ? { required } : {}),
    };
  }
  return b;
}

// ------------------------------------------------------------------ results
/** The shared package's source files (@vigil/shared's src), read once; none when they cannot be found (fail soft). */
function sharedSources(): { file: string; text: string }[] {
  let dir: string;
  try {
    dir = dirname(fileURLToPath(import.meta.resolve('@vigil/shared')));
  } catch {
    dir = fileURLToPath(new URL('../../shared/src/', import.meta.url));
  }
  try {
    // (api-calls.ts is written from this reference, scripts/api-calls.mjs: read back, its old types would win over the source's)
    return readdirSync(dir)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts') && f !== 'api-calls.ts')
      .map((f) => ({ file: f, text: readFileSync(join(dir, f), 'utf8') }));
  } catch {
    return [];
  }
}

/** The text after `=` of a type alias, up to its `;` at depth 0 (an alias that is not an object: a union, a Record…). */
function aliasBody(src: string, at: number): string {
  let d = 0;
  for (let i = at; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i += src[i] === '\\' ? 2 : 1);
    } else if (c === '(' || c === '{' || c === '[' || c === '<') d++;
    else if (c === ')' || c === '}' || c === ']' || (c === '>' && src[i - 1] !== '=')) d--;
    else if ((c === ';' || c === '\n') && d === 0 && (c === ';' || !/^\s*[|&]/.test(src.slice(i + 1, i + 40)))) return src.slice(at, i);
  }
  return src.slice(at);
}

/**
 * Every named type of @vigil/shared and Core, for reading results: interfaces (with what they extend, as an
 * intersection) and type aliases. The shared package's come first: its entities are the API's words.
 */
function resultTypes(core: { text: string }[]): Map<string, string> {
  const named = new Map<string, string>();
  named.set('Coded', '{ code: string; params?: Record<string, unknown> }');
  const exports: Record<string, unknown> = shared;
  for (const { text } of [...sharedSources(), ...core]) {
    for (const m of text.matchAll(/(?:^|\n)\s*(?:export\s+)?interface\s+(\w+)(?:<[^>{]*>)?(?:\s+extends\s+([^{]+))?\s*\{/g)) {
      const body = braced(text, m.index! + m[0].length - 1);
      const base = (m[2] ?? '')
        .split(/,(?![^<>]*>)/)
        .map((x) => x.trim())
        .filter(Boolean);
      if (body && !named.has(m[1])) named.set(m[1], [...base, body].join(' & '));
    }
    for (const m of text.matchAll(/(?:^|\n)\s*(?:export\s+)?type\s+(\w+)(?:<[^>=]*>)?\s*=\s*/g)) {
      if (named.has(m[1])) continue;
      const at = m.index! + m[0].length;
      const body = aliasBody(text, at);
      if (!body) continue;
      const member = /^\(typeof (\w+)\)\[number\]$/.exec(body.trim());
      if (member) {
        const values = exports[member[1]];
        if (Array.isArray(values) && values.length && values.every((v) => typeof v === 'string')) {
          named.set(m[1], values.map((v) => JSON.stringify(v)).join(' | '));
        }
      } else if (!/\btypeof\b|z\.(infer|input|output)\b/.test(body)) named.set(m[1], body.trim());
    }
  }
  return named;
}

/** Named types written once, under #/components/schemas, and referred to by $ref. */
class Components {
  readonly schemas: Record<string, Schema> = {};
  private named: Map<string, string>;
  constructor(named: Map<string, string>) {
    this.named = named;
  }
  /** `{ $ref }` for a named type, writing its component the first time; undefined for a name with no definition. */
  ref = (name: string): Schema | undefined => {
    const $ref = { $ref: `#/components/schemas/${name}` };
    if (name in this.schemas) return $ref;
    // a zod schema in @vigil/shared (ResourceTarget, Version, PermissionLevelAndSpecifics…) writes its own
    const z = (shared as unknown as Record<string, { toJSONSchema?: (o: object) => Schema }>)[`${name}Schema`];
    if (z?.toJSONSchema && !this.named.has(name)) {
      try {
        const j = z.toJSONSchema({ io: 'output', unrepresentable: 'any' });
        delete j.$schema;
        this.schemas[name] = { ...j, title: name };
        return $ref;
      } catch {
        // a zod schema that writes no JSON Schema is read from its TypeScript type
      }
    }
    const body = this.named.get(name);
    if (!body) return undefined;
    // a placeholder first: a type that names itself refers to its own component
    this.schemas[name] = {};
    try {
      this.schemas[name] = { ...this.read(body), title: name };
    } catch {
      this.schemas[name] = { title: name };
    }
    return $ref;
  };
  /** A TypeScript type's text as JSON Schema, its named types as $refs. */
  read(type: string): Schema {
    return new TypeReader(tokenize(type, 0), this.named, 0, this).type();
  }
  /** Read an object inline while preserving references to its field types. */
  inline(name: string): Schema {
    const body = this.named.get(name);
    if (!body) return {};
    try {
      return this.read(body);
    } catch {
      return {};
    }
  }
  fields(name: string): Record<string, Schema> {
    return (this.inline(name).properties ?? {}) as Record<string, Schema>;
  }
  /** a component written here, not read from a type */
  put(name: string, schema: Schema): Schema {
    this.schemas[name] = { ...schema, title: name };
    return { $ref: `#/components/schemas/${name}` };
  }
  /** Indexed access, Partial and Omit can read a component without referencing it from the document. */
  reachable(paths: object): Record<string, Schema> {
    const names = new Set<string>();
    const visit = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      if ('$ref' in value && typeof value.$ref === 'string') {
        const name = value.$ref.replace('#/components/schemas/', '');
        if (Object.hasOwn(this.schemas, name) && !names.has(name)) {
          names.add(name);
          visit(this.schemas[name]);
        }
      }
      for (const child of Object.values(value)) visit(child);
    };
    visit(paths);
    return Object.fromEntries([...names].sort((a, b) => a.localeCompare(b)).map((name) => [name, this.schemas[name]]));
  }
}

/** Every resource type's result components (<Type>, <Type>ListItem, <Type>Config), and its generic calls' results. */
function genericResults(c: Components): Map<string, Schema> {
  const out = new Map<string, Schema>();
  const lists: Record<string, Schema> = {};
  const str = { type: 'string' };
  const num = { type: 'number' };
  // a type's states and info, from the StateOf and InfoOf maps of @vigil/shared's entities
  const states = c.fields('StateOf');
  const infos = c.fields('InfoOf');
  for (const type of RESOURCE_TYPES) {
    const plural = RESOURCE_PLURALS[type];
    let config: Schema = { type: 'object' };
    try {
      type Zod = { toJSONSchema: (o: object) => Schema };
      config = (CONFIG_SCHEMAS as unknown as Record<string, Zod>)[type].toJSONSchema({ io: 'output', unrepresentable: 'any' });
      delete config.$schema;
    } catch {
      // a config schema that writes no JSON Schema is an object
    }
    const state = states[type] ?? str;
    const subject = type === 'App' ? 'An app' : `A ${words(type)}`;
    const resource = c.put(type, {
      type: 'object',
      description: `${subject} with its configuration, saved state and permissions`,
      properties: {
        id: str,
        type: { const: type },
        name: str,
        description: str,
        template: { type: 'boolean' },
        tags: { type: 'array', items: str, description: 'tag ids' },
        config: c.put(`${type}Config`, config),
        info: infos[type] ?? { type: 'object' },
        base_permission: c.ref('PermissionLevelAndSpecifics') ?? { type: 'object' },
        created_at: num,
        updated_at: num,
      },
      required: ['id', 'type', 'name', 'description', 'template', 'tags', 'config', 'info', 'base_permission', 'created_at', 'updated_at'],
    });
    const destination = type === 'Server' || type === 'Swarm';
    const item = c.put(`${type}ListItem`, {
      type: 'object',
      description: `${subject} in a list, with its current state and summary`,
      properties: {
        id: str,
        type: { const: type },
        name: str,
        description: str,
        template: { type: 'boolean' },
        tags: { type: 'array', items: str },
        state,
        permission_level: {
          type: 'string',
          enum: PERMISSION_LEVELS.filter((level) => level !== 'None'),
          description: 'Your level on this resource.',
        },
        ...(type === 'Server' ? { can_terminal: { type: 'boolean', description: 'Whether you may open a terminal here.' } } : {}),
        ...(destination ? { can_attach: { type: 'boolean', description: 'Whether you may attach a workload here.' } } : {}),
        info: c.put(`${type}ListInfo`, c.read(LIST_INFO[type])),
        updated_at: num,
      },
      required: [
        'id',
        'type',
        'name',
        'description',
        'template',
        'tags',
        'state',
        'info',
        'updated_at',
        'permission_level',
        ...(type === 'Server' ? ['can_terminal'] : []),
        ...(destination ? ['can_attach'] : []),
      ],
    });
    const appFields =
      type === 'App'
        ? {
            leaks: { type: 'array', items: c.ref('LeakFinding') },
            leaks_fixable: { type: 'boolean' },
          }
        : {};
    const withWarnings = {
      allOf: [
        resource,
        {
          type: 'object',
          properties: {
            ...appFields,
            warnings: {
              type: 'array',
              items: str,
              description: "what was saved but will not work yet (an app's compose text that does not read)",
            },
          },
        },
      ],
    };
    lists[type] = { type: 'array', items: item };
    out.set(`read:List${plural}`, lists[type]);
    out.set(`read:List${plural}WithConfig`, { type: 'array', items: resource });
    out.set(`read:Get${type}`, {
      allOf: [
        resource,
        {
          type: 'object',
          properties: { state, permission: c.ref('PermissionLevelAndSpecifics') ?? { type: 'object' }, ...appFields },
          required: ['state', 'permission', ...Object.keys(appFields)],
        },
      ],
    });
    out.set(`read:Get${type}Busy`, {
      type: 'object',
      description: 'what runs on it now, by word (deploying, building…)',
      additionalProperties: { type: 'boolean' },
    });
    out.set(`read:Count${plural}`, {
      type: 'object',
      description: 'how many you can read, in all and by state',
      properties: { total: num },
      required: ['total'],
      additionalProperties: num,
    });
    out.set(`write:Create${type}`, withWarnings);
    out.set(`write:Update${type}`, withWarnings);
    for (const verb of ['Copy', 'Rename', 'Delete']) out.set(`write:${verb}${type}`, resource);
  }
  out.set('read:ListAllResources', { type: 'object', properties: lists, required: Object.keys(lists) });
  return out;
}

/** What every call takes and needs, by name: read once, for the reference and for the dispatcher's check (params.ts). */
interface CallShape {
  kind: Kind;
  /** its params' JSON Schema; none for a call nothing describes */
  params?: Schema;
  /** whether the schema comes from code (the handler's type, the generic calls, EXECUTIONS), not only from words */
  typed: boolean;
  permission?: string;
}
/** a registration's word on a param that only says its type ('string?', "'a' | 'b'", '{ type, id }'): the schema says it */
const TYPE_NOTE = /^((string|number|boolean|object)(\[\])?\??(\s|$)|['"[{]|Record<)|\?$/;
let shapes: Map<string, CallShape> | null = null;
let named: Map<string, string> | null = null;
const namedTypes = () => (named ??= resultTypes(sources()));

export function callShapes(): Map<string, CallShape> {
  if (shapes) return shapes;
  const { reads, writes, executes } = registry();
  let parsed = new Map<string, CallInfo>();
  try {
    parsed = fromSource(sources(), namedTypes());
  } catch (e) {
    log.error("The API reference could not read the handlers' params; it lists the calls without them", e);
  }
  const gen = generic();
  for (const [k, v] of accounts()) gen.set(k, v);
  const out = new Map<string, CallShape>();
  const add = (kind: Kind, name: string, doc: ApiDoc) => {
    const key = `${kind}:${name}`;
    const src = parsed.get(key);
    const g = gen.get(key);
    const ex = kind === 'execute' ? execution(name, !!executes.get(name)?.target) : undefined;
    // the handler's own type first, else the type its registration names; the generic shape or the execution's target
    // param fill what it leaves out
    let params = g?.params ?? merge(ex?.params, src?.params ?? (doc.type ? named_(doc.type) : undefined));
    const typed = !!params?.type;
    // the words on each param go with its schema
    const hint = doc.params ?? {};
    if (params?.type === 'object')
      params = {
        ...params,
        properties: { ...Object.fromEntries(Object.keys(hint).map((k) => [k, {}])), ...(params.properties as object) },
      };
    else if (!params && doc.params) params = { type: 'object', properties: {} };
    if (params?.properties)
      params.properties = Object.fromEntries(
        Object.entries(params.properties as Record<string, Schema>).map(([k, v]) => [
          k,
          hint[k] && !v.description && !TYPE_NOTE.test(hint[k]) ? { ...v, description: hint[k] } : v,
        ]),
      );
    out.set(name, { kind, params, typed, permission: ex?.permission ?? g?.permission ?? src?.permission });
  };
  const named_ = (type: string): Schema | undefined => {
    try {
      return new TypeReader(tokenize(type, 0), namedTypes()).type();
    } catch {
      return undefined;
    }
  };
  for (const [n, r] of reads) add('read', n, r.doc);
  for (const [n, r] of writes) add('write', n, r.doc);
  for (const [n, r] of executes) add('execute', n, r.doc);
  return (shapes = out);
}

let cached: Record<string, unknown> | null = null;

export function openapi() {
  if (cached) return cached;
  const { reads, writes, executes } = registry();
  const calls = callShapes();
  // what calls answer: the components their types name, every execution's Update, every resource type's generic calls,
  // and the calls openapi-results.ts names
  let comps = new Components(new Map());
  let results = new Map<string, Schema>();
  try {
    comps = new Components(namedTypes());
    results = genericResults(comps);
  } catch (e) {
    log.error("The API reference could not read the calls' results; it lists the calls without them", e);
  }
  const resultOf = (kind: Kind, name: string): Schema | undefined => {
    if (kind === 'execute') return comps.ref('Run');
    const g = results.get(`${kind}:${name}`);
    if (g) return g;
    const t = RESULTS[name] ?? INFERRED_RESULTS[name];
    if (!t) return undefined;
    try {
      return comps.read(t);
    } catch {
      return undefined;
    }
  };
  const canWait = new Set([...Object.keys(APPROVAL_CALLS), ...PROTECTION_CALLS]);
  const refusal = comps.read('{ error: string; code?: string; params?: Record<string, unknown> }');
  const response = (description: string, schema: Schema = refusal) => ({ description, content: { 'application/json': { schema } } });
  const responses = {
    ApprovalHeld: response(
      'Waiting for approval. No operation has started. Fetch the request with GetApprovalRequest.',
      comps.inline('ApprovalHeld'),
    ),
    InvalidParams: response('Invalid parameters'),
    Unauthenticated: response('Sign in to continue'),
    Forbidden: response('Permission denied'),
    NotFound: response('Resource not found'),
    Refusal: response('Core could not complete the request'),
  };
  const paths: Record<string, unknown> = {};
  let typed = 0;
  let withResult = 0;
  const add = (kind: Kind, name: string, summary?: string) => {
    const { params, permission } = calls.get(name) ?? { params: undefined, permission: undefined };
    if (params) typed++;
    const result = resultOf(kind, name);
    if (result) withResult++;
    paths[`/api/v1/${name}`] = {
      post: {
        operationId: name,
        tags: [kind],
        summary: summary ?? name,
        ...(permission ? { 'x-permission': permission } : {}),
        // the document is public (no sign-in); which source file registers a call is not its business
        requestBody: { content: { 'application/json': { schema: params ?? { type: 'object', description: 'Not documented yet' } } } },
        responses: {
          '200': {
            description: kind === 'execute' ? 'The run has started. Follow it with GetRun or the /ws socket.' : 'OK',
            ...(result ? { content: { 'application/json': { schema: result } } } : {}),
          },
          ...(canWait.has(name) ? { '202': { $ref: '#/components/responses/ApprovalHeld' } } : {}),
          '400': { $ref: '#/components/responses/InvalidParams' },
          '401': { $ref: '#/components/responses/Unauthenticated' },
          '403': { $ref: '#/components/responses/Forbidden' },
          '404': { $ref: '#/components/responses/NotFound' },
          default: { $ref: '#/components/responses/Refusal' },
        },
        security: [{ apiKey: [], apiSecret: [] }, { session: [] }],
      },
    };
  };
  for (const [n, r] of reads) add('read', n, r.doc.summary);
  for (const [n, r] of writes) add('write', n, r.doc.summary);
  for (const [n, r] of executes) add('execute', n, r.doc.summary);
  const total = reads.size + writes.size + executes.size;
  cached = {
    openapi: '3.1.0',
    info: {
      title: `${core.config.title} API`,
      version: core.config.version,
      description:
        'Every call is a POST with a JSON body of its params. Authenticate with X-Api-Key and X-Api-Secret, or a session. Follow a run with GetRun or the /ws socket. HTTP 202 means the operation is waiting for approval.',
      'x-calls': { total, with_params: typed, with_result: withResult },
    },
    servers: [{ url: core.config.public_url }],
    components: {
      schemas: comps.reachable({ paths, responses }),
      responses,
      securitySchemes: {
        apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
        apiSecret: { type: 'apiKey', in: 'header', name: 'X-Api-Secret' },
        session: { type: 'apiKey', in: 'cookie', name: 'vigil_session' },
      },
    },
    paths,
  };
  return cached;
}
