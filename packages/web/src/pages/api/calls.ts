/** Core’s OpenAPI operations, search filters and copyable TypeScript examples. */
import type { Components, Reply, Schema } from './schema.ts';

export type Kind = 'read' | 'write' | 'execute';
/** the kinds in the order the page lists them (and the arrow keys go through them) */
export const KINDS: readonly Kind[] = ['read', 'write', 'execute'];

export interface Call {
  kind: Kind;
  name: string;
  /** `read/GetTag`: the address's `call`, and the row's key */
  key: string;
  search: string;
  /** what it does (English: the API's own words), or '' when it has none beyond its name */
  summary: string;
  permission?: string;
  source?: string;
  schema: Schema;
  responses?: Record<string, Reply>;
  components: Components;
  documented: boolean;
}
export interface Doc {
  info: { title: string; version: string };
  components?: Components;
  paths: Record<
    string,
    {
      post: {
        tags: string[];
        summary?: string;
        'x-permission'?: string;
        'x-source'?: string;
        responses?: Record<string, Reply>;
        requestBody: { content: { 'application/json': { schema: Schema } } };
      };
    }
  >;
}

/** Every call of the document, by name. */
export function callsOf(doc: Doc): Call[] {
  return Object.entries(doc.paths)
    .map(([path, v]) => {
      const name = path.slice('/api/v1/'.length);
      const kind = v.post.tags[0] as Kind;
      const schema = v.post.requestBody.content['application/json'].schema;
      const summary = v.post.summary && v.post.summary !== name ? v.post.summary : '';
      const permission = v.post['x-permission'];
      return {
        kind,
        name,
        key: `${kind}/${name}`,
        search: [name, summary, permission, ...Object.keys(schema.properties ?? {})].join(' ').toLowerCase(),
        summary,
        permission,
        source: v.post['x-source'],
        schema,
        responses: v.post.responses,
        components: doc.components ?? {},
        documented: schema.description !== 'Not documented yet',
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The calls a search and a kind leave: every word of `q` in the name, what it does, its permission or a param. */
export function findCalls<T extends Call>(calls: T[], q: string, kind: Kind | null): T[] {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  return calls.filter((c) => {
    if (kind && c.kind !== kind) return false;
    if (!terms.length) return true;
    return terms.every((it) => c.search.includes(it));
  });
}

/** The params to start from: every required one, with an empty value of its type. */
export function example(s: Schema | undefined, depth = 0): unknown {
  if (!s) return {};
  if (s.const !== undefined) return s.const;
  if (s.enum) return s.enum[0];
  const options = s.anyOf ?? s.oneOf;
  if (options) return example(options[0], depth);
  if (s.type === 'array') return [];
  if (s.properties || s.type === 'object') {
    const out: Record<string, unknown> = {};
    if (depth > 3) return out;
    for (const k of s.required ?? []) out[k] = example(s.properties?.[k], depth + 1);
    return out;
  }
  if (s.type === 'number' || s.type === 'integer') return 0;
  if (s.type === 'boolean') return false;
  return '';
}

export function typescriptOf(c: Pick<Call, 'name' | 'kind' | 'schema'>, origin: string): string {
  return [
    `import { VigilClient } from './vigil-client.ts';`,
    ``,
    `const vigil = new VigilClient({ url: '${origin}', key: 'K-…', secret: 'S-…' });`,
    c.kind === 'execute'
      ? `const update = await vigil.executeAndWait('${c.name}', ${JSON.stringify(example(c.schema))});` // i18n-ignore: code
      : `const result = await vigil.${c.kind}('${c.name}', ${JSON.stringify(example(c.schema))});`,
  ].join('\n');
}
