/**
 * Settings that are secrets may come from a file, the way container platforms mount them (/run/secrets/…):
 * VIGIL_X_FILE names a file whose contents, trimmed, are VIGIL_X's value. Setting both is an error naming the variable;
 * a file that cannot be read (missing, not a plain file, over 1 MiB) is an error naming the file. No value is ever put
 * in an error or a log line.
 */
import { readFileSync, statSync } from 'node:fs';

const MAX_SECRET_FILE = 1024 * 1024;
const set = (v: string | undefined) => v !== undefined && v !== '';

function readSecretFile(variable: string, file: string): string {
  let size: number;
  try {
    const st = statSync(file);
    if (!st.isFile()) throw Object.assign(new Error('not a file'), { code: 'not a plain file' });
    size = st.size;
  } catch (e) {
    throw new Error(`${variable} names ${file}, which cannot be read (${(e as NodeJS.ErrnoException).code ?? 'unreadable'})`);
  }
  if (size > MAX_SECRET_FILE) throw new Error(`${variable} names ${file}, which is larger than 1 MiB: it is not a secret`);
  try {
    return readFileSync(file, 'utf8').trim();
  } catch (e) {
    throw new Error(`${variable} names ${file}, which cannot be read (${(e as NodeJS.ErrnoException).code ?? 'unreadable'})`);
  }
}

/** `name` from the environment, or from the file `name_FILE` names. */
export function envOrFile(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const file = env[`${name}_FILE`];
  if (!set(file)) return env[name];
  if (set(env[name])) throw new Error(`${name} and ${name}_FILE are both set: set only one of them`);
  return readSecretFile(`${name}_FILE`, file!);
}

/**
 * Every `<prefix><NAME>` of an environment by NAME, and `<prefix><NAME>_FILE` read from its file (VIGIL_SECRET_DB_FILE
 * is the secret DB). Names must match `valid` when given; empty values are left out unless `keepEmpty`.
 */
export function prefixedWithFiles(
  prefix: string,
  env: NodeJS.ProcessEnv = process.env,
  o: { valid?: RegExp; keepEmpty?: boolean } = {},
): Record<string, string> {
  const out: Record<string, string> = {};
  const valid = o.valid;
  for (const [k, v] of Object.entries(env)) {
    if (!k.startsWith(prefix) || v === undefined || (v === '' && !o.keepEmpty)) continue;
    const fromFile = k.endsWith('_FILE') && k.length > prefix.length + 5;
    const base = fromFile ? k.slice(0, -5) : k;
    const name = base.slice(prefix.length);
    if (valid && !valid.test(name)) continue;
    // the file form is read once, under its own key; a plain value with a file beside it is the file form's error
    if (!fromFile && set(env[`${k}_FILE`])) continue;
    const value = fromFile ? envOrFile(base, env)! : v;
    if (value || o.keepEmpty) out[name] = value;
  }
  return out;
}
