/**
 * The runtime contract of every call: its params are checked against the JSON Schema the API reference gives it
 * (openapi.ts `callShapes`, read from the handler's own TypeScript type, the generic calls and EXECUTIONS), at the
 * dispatcher, before the handler runs. A value of the wrong type, a missing required one, or one outside its list is
 * a 400 that names the field (`err.api.paramType`, `paramWrongType`, `paramMissing`, `paramValue`). A number or a boolean written as text
 * ("50", "true") is taken as one, and a number where text is due as its text. Keys the schema does not name pass
 * through as they came: the handler decides about them. `null` for a key that may be left out is the same as leaving
 * it out.
 */
import { callShapes, type Schema } from './openapi.ts';
import { HttpError } from './users.ts';
import { log } from './log.ts';

type Expected = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object' | 'null';
type Fault =
  | { code: 'err.api.paramMissing' }
  | { code: 'err.api.paramType'; expected: Expected }
  | { code: 'err.api.paramWrongType' }
  | { code: 'err.api.paramValue'; allowed: string };
type Result = { ok: true; value: unknown } | { ok: false; field: string; fault: Fault };

/** a number written as text; no number is longer than this, and a longer text is not looked at */
const NUMBER = /^\s*-?(\d+(?:\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/;
const NUMBER_MAX = 64;
const readsAsNumber = (s: string) => s.length <= NUMBER_MAX && NUMBER.test(s);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** What a schema says of a value at all: nothing (no type, list or parts) is "anything". */
const says = (s: Schema) =>
  ['type', 'enum', 'const', 'anyOf', 'oneOf', 'allOf', 'properties', 'items', 'prefixItems', 'additionalProperties'].some((k) => k in s);

/** The value as `type`, when it is one or reads as one (text for a number or a boolean, a number for text). */
function asType(type: Expected, v: unknown): { ok: true; value: unknown } | { ok: false } {
  switch (type) {
    case 'string':
      if (typeof v === 'string') return { ok: true, value: v };
      if (typeof v === 'number' && Number.isFinite(v)) return { ok: true, value: String(v) };
      return { ok: false };
    case 'number':
    case 'integer': {
      const n = typeof v === 'number' ? v : typeof v === 'string' && readsAsNumber(v) ? Number(v) : NaN;
      return Number.isFinite(n) && (type === 'number' || Number.isInteger(n)) ? { ok: true, value: n } : { ok: false };
    }
    case 'boolean':
      if (typeof v === 'boolean') return { ok: true, value: v };
      if (v === 'true' || v === 'false') return { ok: true, value: v === 'true' };
      return { ok: false };
    case 'array':
      return Array.isArray(v) ? { ok: true, value: v } : { ok: false };
    case 'object':
      return isObject(v) ? { ok: true, value: v } : { ok: false };
    case 'null':
      return v === null ? { ok: true, value: v } : { ok: false };
  }
}

const join = (path: string, key: string | number) => (typeof key === 'number' ? `${path}[${key}]` : path ? `${path}.${key}` : key);
/** whether a schema takes null (a nullable union, or no word on it at all) */
const takesNull = (s: Schema): boolean =>
  !says(s) ||
  s.type === 'null' ||
  (Array.isArray(s.type) && s.type.includes('null')) ||
  ((s.anyOf ?? s.oneOf) as Schema[] | undefined)?.some(takesNull) === true;

function check(s: Schema | undefined, v: unknown, path: string): Result {
  if (!s || typeof s !== 'object' || !says(s)) return { ok: true, value: v };
  // a list of values, or one
  const list = 'const' in s ? [s.const] : Array.isArray(s.enum) ? (s.enum as unknown[]) : undefined;
  if (list) {
    const hit = list.find((x) => x === v || (typeof x === 'number' && typeof v === 'string' && readsAsNumber(v) && Number(v) === x));
    if (hit === undefined)
      return { ok: false, field: path, fault: { code: 'err.api.paramValue', allowed: list.map((x) => String(x)).join(', ') } };
    v = hit;
  }
  // one of several shapes: the first that takes the value; else what the one it could be says, else "the wrong type"
  const union = ((s.anyOf ?? s.oneOf) as Schema[] | undefined)?.filter((b) => !('not' in b && !says(b)));
  if (union?.length) {
    let first: Result | undefined;
    const typed = union.filter((b) => typeof b.type === 'string');
    for (const b of union) {
      const r = check(b, v, path);
      if (r.ok) {
        const { anyOf: _a, oneOf: _o, ...rest } = s;
        return check(rest, r.value, path);
      }
      first ??= r;
    }
    const could = typed.filter((b) => asType(b.type as Expected, v).ok);
    if (could.length === 1) return check(could[0], v, path);
    const types = new Set(typed.map((b) => b.type));
    if (typed.length === union.length && types.size > 1) return { ok: false, field: path, fault: { code: 'err.api.paramWrongType' } };
    return first!;
  }
  for (const part of (s.allOf as Schema[] | undefined) ?? []) {
    const r = check(part, v, path);
    if (!r.ok) return r;
    v = r.value;
  }
  const types = (Array.isArray(s.type) ? s.type : typeof s.type === 'string' ? [s.type] : []) as Expected[];
  if (types.length) {
    const as = types.map((t) => [t, asType(t, v)] as const).find(([, r]) => r.ok);
    if (!as)
      return {
        ok: false,
        field: path,
        fault: types.length === 1 ? { code: 'err.api.paramType', expected: types[0]! } : { code: 'err.api.paramWrongType' },
      };
    v = (as[1] as { value: unknown }).value;
  }
  if (Array.isArray(v)) {
    const prefix = (s.prefixItems as Schema[] | undefined) ?? [];
    const items = s.items as Schema | undefined;
    let out: unknown[] | undefined;
    for (const [i, x] of v.entries()) {
      const r = check(prefix[i] ?? items, x, join(path, i));
      if (!r.ok) return r;
      if (r.value !== x) (out ??= [...v])[i] = r.value;
    }
    return { ok: true, value: out ?? v };
  }
  if (isObject(v) && (s.properties || s.required || isObject(s.additionalProperties))) {
    const props = (s.properties ?? {}) as Record<string, Schema>;
    const required = new Set((s.required as string[] | undefined) ?? []);
    const extra = isObject(s.additionalProperties) ? (s.additionalProperties as Schema) : undefined;
    let out: Record<string, unknown> | undefined;
    for (const k of required) {
      if (v[k] === undefined || (v[k] === null && !takesNull(props[k] ?? {})))
        return { ok: false, field: join(path, k), fault: { code: 'err.api.paramMissing' } };
    }
    for (const [k, x] of Object.entries(v)) {
      const ps = Object.hasOwn(props, k) ? props[k] : extra;
      if (!ps || x === undefined || (x === null && !required.has(k) && !takesNull(ps))) continue;
      const r = check(ps, x, join(path, k));
      if (!r.ok) return r;
      if (r.value !== x) (out ??= { ...v })[k] = r.value;
    }
    return { ok: true, value: out ?? v };
  }
  return { ok: true, value: v };
}

/** The refusal a fault is, in Core's words (both languages select on the codes it passes). */
function refusal(field: string, fault: Fault): HttpError {
  const { code, ...params } = fault;
  return new HttpError(400, { code, params: { field, ...params } });
}

/**
 * A call's params as its schema reads them (numbers and booleans written as text taken as such), or the 400 that says
 * which field is wrong and how. A call nothing describes (registered after the reference was read) passes as it came.
 */
export function checkParams(name: string, params: Record<string, unknown>): Record<string, unknown> {
  const schema = callShapes().get(name)?.params;
  const r = check(schema, params, '');
  if (r.ok) return r.value as Record<string, unknown>;
  // under VIGIL_LOG_LEVEL=debug: which call a script got wrong, and where
  log.debug("Refused a call's params", { call: name, field: r.field, code: r.fault.code });
  throw refusal(r.field, r.fault);
}

/** What a schema says is wrong with params (`field: code`), or nothing: for checks over call sites (api-params.test.ts). */
export function paramsFault(schema: Schema | undefined, params: unknown): string | undefined {
  const r = check(schema, params, '');
  return r.ok
    ? undefined
    : `${r.field}: ${r.fault.code}${'expected' in r.fault ? ` (${r.fault.expected})` : 'allowed' in r.fault ? ` (${r.fault.allowed})` : ''}`;
}
