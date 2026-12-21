/**
 * The JSON Schema (draft 7) of a sync file's documents, served at /schema/vigil.json and bundled in the CLI: editors
 * read it from the first line export writes (`# yaml-language-server: $schema=<core>/schema/vigil.json`) for
 * completion, hover help and red underlines. Made from the same zod schemas Core checks configs with, in the files' own
 * words (`server`, not `server_id`; a build's version as "1.2.3"; a deployment's image as its reference), the config's
 * shape chosen by `kind`, every map closed (`additionalProperties: false`: a typo shows), with enums, defaults and each
 * field's words from the reference docs (FIELD_DOCS, generated from docs/site/scripts/fields.mjs). It holds no data.
 */
import { RESOURCE_TYPES, SPECIFIC_PERMISSIONS, type ResourceType } from './common.ts';
import { FIELD_DOCS } from './field-docs.ts';
import { configJsonSchema, DOC_KINDS, ROLE_SCHEMA, WRITTEN_NAME } from './sync-format.ts';

/** a role's config, closed */
const roleConfigSchema = (): Schema => close(clone(ROLE_SCHEMA.properties.config), undefined);

type Schema = Record<string, any>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const words = (type: string | undefined, key: string): string | undefined =>
  (type ? FIELD_DOCS[`${type}.${key}`] : undefined) ?? FIELD_DOCS[key];

/** every object with properties closed, each property described (its type's words first) */
function close(s: Schema, type: string | undefined, depth = 0): Schema {
  if (!s || typeof s !== 'object') return s;
  for (const k of ['anyOf', 'oneOf', 'allOf']) if (Array.isArray(s[k])) s[k] = s[k].map((x: Schema) => close(x, type, depth));
  if (s.items && typeof s.items === 'object') s.items = close(s.items, type, depth + 1);
  if (s.properties) {
    for (const [k, p] of Object.entries(s.properties as Record<string, Schema>)) {
      s.properties[k] = close(p, type, depth + 1);
      const w = words(type, k);
      if (w && !s.properties[k].description) s.properties[k].description = w;
    }
    if (s.additionalProperties === undefined) s.additionalProperties = false;
  }
  return s;
}

const ENV_MAP: Schema = {
  type: 'object',
  additionalProperties: { type: ['string', 'number', 'boolean', 'null'] },
  description: 'KEY: value pairs (the same as KEY=value lines)',
};
const VERSION: Schema = { type: 'string', pattern: '^v?\\d+(\\.\\d+){0,2}$', description: 'A version, as 1.2.3 (0.0.0: the latest)' };

/** A type's config in the files' words. */
function fileConfigSchema(type: ResourceType): Schema {
  const s = clone(configJsonSchema(type));
  delete s.$schema;
  const props: Schema = s.properties ?? {};
  for (const [k, word] of Object.entries(WRITTEN_NAME)) {
    if (props[k]) {
      props[word] = props[k];
      delete props[k];
    }
  }
  if (type === 'Server') delete props.local;
  if (type === 'Build' && props.version) props.version = VERSION;
  if (type === 'App') {
    const svc = props.service?.properties as Schema | undefined;
    if (svc?.build_id) {
      const { build_id, build_version, ...rest } = svc;
      props.service.properties = { ...rest, build: { ...build_id, description: 'The build, by name' }, build_version: VERSION };
    }
    // the shorthand: an image app written as its image alone
    props.image = {
      type: 'string',
      description: 'An image app of this image (ghcr.io/acme/api:1.4.2): the same as service.image with source image',
    };
  }
  // the shorthand: environment as a map
  if (props.environment?.type === 'string')
    props.environment = {
      anyOf: [props.environment, ENV_MAP],
      default: props.environment.default,
      description: words(type, 'environment'),
    };
  delete s.required;
  return close(s, type);
}

const str = (description?: string): Schema => ({ type: 'string', ...(description ? { description } : {}) });
const strings = (description?: string): Schema => ({ type: 'array', items: { type: 'string' }, ...(description ? { description } : {}) });
const HEAD: Schema = {
  name: { type: 'string', minLength: 1, description: 'Its name: other documents and the app know it by this' },
  description: str('Words about it, shown on its page'),
  template: { type: 'boolean', description: 'A template: a starting point for new ones, never deployed itself' },
  tags: strings('Tag names; new ones are made'),
  deploy: { type: 'boolean', description: 'Deploy it after the blueprint creates or changes it (apps)' },
  after: strings('Apps or deployments this blueprint deploys before it'),
};
const LEVEL: Schema = { enum: ['None', 'View', 'Operate', 'Manage'] };
const GRANT: Schema = {
  anyOf: [
    LEVEL,
    {
      type: 'object',
      properties: { level: LEVEL, specific: { type: 'array', items: { enum: [...SPECIFIC_PERMISSIONS] } } },
      additionalProperties: false,
    },
  ],
};
const X_KEYS = { '^x-': { description: 'Your own key, ignored (for anchors: x-base: &base …)' } };

function kindDoc(kind: string, properties: Schema, required: string[] = ['kind', 'name']): Schema {
  return {
    if: { properties: { kind: { const: kind } }, required: ['kind'] },
    then: {
      type: 'object',
      required,
      properties: { kind: { const: kind }, $schema: { type: 'string' }, ...properties },
      patternProperties: X_KEYS,
      additionalProperties: false,
    },
  };
}

let cached: Schema | null = null;
/** The whole schema: a document is one of the kinds, its shape chosen by `kind`. */
export function vigilSchema(): Schema {
  if (cached) return cached;
  const kinds = [
    ...RESOURCE_TYPES.map((t) =>
      kindDoc(t, { ...HEAD, config: { ...fileConfigSchema(t), description: `The ${t}'s settings; a setting left out takes its default` } }),
    ),
    kindDoc('Secret', {
      name: {
        type: 'string',
        pattern: '^[A-Za-z_][A-Za-z0-9_.-]*$',
        description: "Its name, as ${{ secrets.NAME }} uses it (in a folder: ${{ secrets['/folder/NAME'] }})",
      },
      path: str('Its folder (/ unless said): /shop/payments'),
      env: str("An environment's slug: its value there; left out, the base value"),
      target: {
        type: 'string',
        pattern: '^(server|swarm):.+$',
        description: 'server:<name> or swarm:<name>: its value on that server or swarm only (a base value)',
      },
      value: str('Its value; left out, the value Vigil holds is kept (write secrets in Vigil, never here)'),
      description: str('Words about it'),
      is_secret: {
        type: 'boolean',
        default: true,
        description: 'A secret (the default): sealed at rest, shown as ******** and never written into files. false: a plain value',
      },
    }),
    kindDoc('UserGroup', {
      name: { type: 'string', minLength: 1 },
      everyone: { type: 'boolean', description: 'Every user is in it' },
      users: strings('Usernames'),
      all: {
        type: 'object',
        description: 'A grant on every resource of a type',
        properties: Object.fromEntries([...RESOURCE_TYPES, 'System'].map((t) => [t, GRANT])),
        additionalProperties: false,
      },
      permissions: {
        type: 'array',
        items: {
          type: 'object',
          required: ['target', 'level'],
          properties: {
            target: {
              type: 'object',
              required: ['type', 'id'],
              properties: { type: { enum: [...RESOURCE_TYPES] }, id: { type: 'string', description: 'A name, or a \\regex\\ over names' } },
              additionalProperties: false,
            },
            level: LEVEL,
            specific: { type: 'array', items: { enum: [...SPECIFIC_PERMISSIONS] } },
          },
          additionalProperties: false,
        },
      },
    }),
    kindDoc('Role', {
      name: { type: 'string', minLength: 1, maxLength: 64 },
      config: { ...roleConfigSchema(), description: 'Its grants, capabilities and who holds it (bindings: users and groups)' },
    }),
  ];
  cached = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    title: 'Vigil blueprint file',
    description:
      'One document per resource, variable or user group: kind, name and its settings. Several documents to a file are separated by ---.',
    type: 'object',
    required: ['kind', 'name'],
    properties: { kind: { enum: [...DOC_KINDS], description: 'What this document declares' }, name: { type: 'string', minLength: 1 } },
    allOf: kinds,
  };
  return cached;
}
