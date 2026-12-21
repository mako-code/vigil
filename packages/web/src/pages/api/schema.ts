/** The schema vocabulary used by Core's OpenAPI document. */
export interface Schema {
  $ref?: string;
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  prefixItems?: Schema[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  description?: string;
  title?: string;
  additionalProperties?: Schema | boolean;
  default?: unknown;
}
export interface Reply {
  $ref?: string;
  description?: string;
  content?: { 'application/json'?: { schema: Schema } };
}
export interface Components {
  schemas?: Record<string, Schema>;
  responses?: Record<string, Reply>;
}
export type Field = { key: string; schema: Schema; required?: boolean };

const nameOf = (ref: string) => ref.slice(ref.lastIndexOf('/') + 1);
const variants = (s: Schema) => s.anyOf ?? s.oneOf;
export function replies(responses: Record<string, Reply> | undefined, components: Components) {
  return Object.entries(responses ?? {}).flatMap(([status, value]) => {
    const reply = value.$ref ? components.responses?.[nameOf(value.$ref)] : value;
    const schema = reply?.content?.['application/json']?.schema;
    return schema ? [{ status, description: reply?.description, schema }] : [];
  });
}

export function typeOf(s: Schema): string {
  if (s.$ref) return nameOf(s.$ref);
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) return s.enum.length > 3 ? `enum (${s.enum.length})` : s.enum.map((v) => JSON.stringify(v)).join(' | ');
  const union = variants(s);
  if (union) return [...new Set(union.map(typeOf))].join(' | ');
  if (s.allOf) return 'object';
  if (s.prefixItems) return `[${s.prefixItems.map(typeOf).join(', ')}]`;
  if (s.type === 'array') {
    const item = typeOf(s.items ?? {});
    return (item.includes(' | ') || item.includes(' & ') ? `(${item})` : item) + '[]';
  }
  if (Array.isArray(s.type)) return s.type.join(' | ');
  if (s.title) return s.title;
  if (typeof s.additionalProperties === 'object' && !s.properties) return `{ [key]: ${typeOf(s.additionalProperties)} }`;
  return s.type ?? (s.properties ? 'object' : 'unknown');
}

/** Resolve one level. A child can point back to its parent, so leave its contents for when that row opens. */
export function fieldsOf(schema: Schema, components: Components, seen = new Set<Schema>()): Field[] {
  if (seen.has(schema)) return [];
  const nested = (s: Schema) => fieldsOf(s, components, new Set(seen).add(schema));
  if (schema.$ref) {
    const target = components.schemas?.[nameOf(schema.$ref)];
    return target ? nested(target) : [];
  }
  if (schema.items) return nested(schema.items);
  if (schema.prefixItems) return schema.prefixItems.map((item, index) => ({ key: `[${index}]`, schema: item }));
  if (schema.allOf) {
    const fields = new Map<string, Field>();
    for (const field of schema.allOf.flatMap(nested)) {
      const previous = fields.get(field.key);
      if (!previous || field.required) fields.set(field.key, field);
    }
    return [...fields.values()];
  }
  const union = variants(schema);
  if (union) {
    const alternatives = union.filter((v) => v.type !== 'null');
    if (alternatives.length === 1) return nested(alternatives[0]);
    if (alternatives.every((v) => !v.$ref && !v.properties && !v.allOf && !v.items)) return [];
    return alternatives.map((v, index) => {
      const tag = Object.entries(v.properties ?? {}).find(([, s]) => s.const !== undefined);
      return { key: tag ? `${tag[0]} = ${typeOf(tag[1])}` : v.$ref ? nameOf(v.$ref) : `#${index + 1}`, schema: v };
    });
  }
  const fields: Field[] = Object.entries(schema.properties ?? {}).map(([key, s]) => ({
    key,
    schema: s,
    required: schema.required?.includes(key) ?? false,
  }));
  if (schema.additionalProperties) {
    fields.push({ key: '[key]', schema: schema.additionalProperties === true ? {} : schema.additionalProperties });
  }
  return fields;
}

/** Named enums and longer lists are shown in full on expansion. */
export function valuesOf(schema: Schema, components: Components) {
  const seen = new Set<Schema>();
  let node: Schema | undefined = schema;
  while (node && !seen.has(node)) {
    seen.add(node);
    if (node.enum) return node.enum.length > 3 || schema !== node ? node.enum : [];
    node = node.$ref ? components.schemas?.[nameOf(node.$ref)] : node.items;
  }
  return [];
}
