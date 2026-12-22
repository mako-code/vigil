/**
 * `vigil secrets …`: Vigil's own secrets from a terminal.
 *
 * A value never comes in on the command line (it would stay in the shell's history and show in `ps`): `set` reads it
 * from stdin or asks for it without echo. `run` hands values to the child's environment only, and what the child
 * prints goes through a redactor of those values. `export -o` writes a file only its owner can read.
 */
import { encryptShare } from '@vigil/shared/share-link';
import { spawn } from 'node:child_process';
import { closeSync, fchmodSync, openSync, readFileSync, writeSync } from 'node:fs';
import { askLine } from './ask.ts';
import { redactionForms, secretForms } from '@vigil/shared';

export interface SecretsCli {
  /** an API call that answers its status instead of ending the CLI */
  call<T = any>(
    name: string,
    params?: object,
  ): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; error: string; code?: string }>;
  die(msg: string, code?: number): never;
  readHidden(prompt: string): Promise<string>;
  /** UnlockSecrets with VIGIL_SECRETS_PASSWORD or a prompt */
  unlock(): Promise<boolean>;
  table(rows: string[][]): void;
  flags: Record<string, string | boolean>;
  /** `--as-secret`: what is set is a secret, also under a name that is plain */
  asSecret: boolean;
  /** `--output json`: the answer as JSON */
  json: boolean;
  /** what follows `--` */
  command: string[];
  dim(s: string): string;
  amber(s: string): string;
}

const USAGE = `Usage:
  vigil secrets list [--env E] [--path /folder] [--recursive]
  vigil secrets get NAME [--env E] [--path /folder]
  vigil secrets set NAME [--env E] [--path /folder] [--plain | --as-secret]      (the value from stdin, or asked for)
  vigil secrets export --env E [--path /folder] [--format dotenv|json|yaml] [--no-inherit] [-o file]
  vigil secrets import FILE --env E [--path /folder] [--format dotenv|json|yaml] [--plain | --as-secret] [--yes]
  vigil secrets run --env E [--path /folder] [--no-inherit] -- <command…>
  vigil secrets share NAME --env E [--path /folder] [--hours 24] [--sign-in]
  vigil secrets history NAME [--env E] [--path /folder]
  vigil secrets rollback NAME --to N [--env E] [--path /folder]`;

/** What is said of names that were plain values and are secrets from now on. */
const wasPlain = (names: string[], later: boolean) => {
  const one = names.length === 1;
  return `${names.join(', ')} ${one ? 'was a plain value' : 'were plain values'}, shown to everyone who may read ${one ? 'it' : 'them'}. ${one ? 'It' : 'They'} ${later ? 'will be' : one ? 'is' : 'are'} ${one ? 'a secret' : 'secrets'} ${later ? 'with this change' : 'now'}, earlier versions too. If one of those was meant to be secret, replace it: it could be read until now.`;
};

/** What is said of names that hold a plain value and go on doing so (`keys`, as Core names them). */
const staysPlain = (keys: string[], how: string) => {
  const one = keys.length === 1;
  return `${keys.join(', ')} ${one ? 'is a plain value and stays one' : 'are plain values and stay plain'}: everyone who may see the name${one ? '' : 's'} reads ${one ? 'it' : 'them'}. To make ${one ? 'it a secret' : 'them secrets'}, earlier versions too: ${how}`;
};

/** Everything on stdin, when it is a pipe or a file. */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * A stream's text with every value masked, whatever way it is cut into chunks: the end of what was read is held back
 * while it could still be the start of a value, and let go with the next chunk (or when the stream ends).
 */
export function redactor(values: string[], write: (s: string) => void): { push(chunk: string): void; end(): void } {
  // as it is, as compose and YAML print it back, URL-encoded, JSON-escaped and in base64: the longest first
  const forms = [...new Set([...redactionForms(values.filter((v) => v.length >= 3).flatMap(secretForms))])].sort(
    (a, b) => b.length - a.length,
  );
  const mask = (s: string) => forms.reduce((acc, f) => acc.split(f).join('********'), s);
  let held = '';
  return {
    push(chunk) {
      const text = mask(held + chunk);
      // the longest tail that is the start of a value not yet whole
      let keep = 0;
      for (const f of forms) {
        for (let n = Math.min(f.length - 1, text.length); n > keep; n--) {
          if (f.startsWith(text.slice(text.length - n))) {
            keep = n;
            break;
          }
        }
      }
      held = text.slice(text.length - keep);
      if (text.length > keep) write(text.slice(0, text.length - keep));
    },
    end() {
      if (held) write(mask(held));
      held = '';
    },
  };
}

export async function secretsCommand(rest: string[], cli: SecretsCli): Promise<void> {
  const { flags, die } = cli;
  const [sub, name] = rest;
  const env = typeof flags.env === 'string' ? flags.env : 'base';
  const path = typeof flags.path === 'string' ? flags.path : '/';
  const at = { path, name, env };
  /**
   * A call that reads a value: asked again once after the secrets password, only when Core says that is what was
   * missing (err.secrets.unlockFirst). A key told it reads only inside its reveal paths is not asked for a password
   * that cannot help it.
   */
  const reading = async <T>(call: string, params: object): Promise<T> => {
    let r = await cli.call<T>(call, params);
    if (!r.ok && r.status === 403 && r.code === 'err.secrets.unlockFirst' && (await cli.unlock())) r = await cli.call<T>(call, params);
    if (!r.ok) return die(`${call}: ${r.error}`);
    return r.data;
  };
  const must = async <T>(call: string, params: object): Promise<T> => {
    const r = await cli.call<T>(call, params);
    if (!r.ok) return die(`${call}: ${r.error}`);
    return r.data;
  };
  const needName = () => name ?? die(USAGE);
  // whether a name is a secret is said only when the person says it: left out, a new name is one and any other stays what it is
  if (flags.plain && cli.asSecret) die('Say either --plain or --as-secret, not both.');
  const kind = flags.plain ? { is_secret: false } : cli.asSecret ? { is_secret: true } : {};
  const where = `--env ${env}${path === '/' ? '' : ` --path ${path}`}`;

  switch (sub) {
    case 'list':
    case 'ls': {
      const r = await must<{ folders: { path: string; secrets: number }[]; secrets: any[] }>('ListStoredSecrets', {
        ...(flags.env ? { env } : {}),
        path,
        ...(flags.recursive ? { recursive: true } : {}),
      });
      if (cli.json) return void console.log(JSON.stringify(r, null, 2));
      cli.table([
        ['NAME', 'KIND', 'ENVIRONMENTS', 'USED BY', 'CHANGED'],
        ...r.folders.map((f) => [`${f.path}/`, 'folder', '', '', `${f.secrets} inside`]),
        ...r.secrets.map((s) => [
          s.key,
          s.is_secret ? 'secret' : 'plain',
          Object.keys(s.values).join(', ') || '(none)',
          String(s.uses),
          new Date(s.updated_at).toLocaleString(),
        ]),
      ]);
      return;
    }
    case 'get': {
      needName();
      const r = await reading<{ value: string }>('RevealSecret', at);
      // only the value, for $(…): a line end only when a person is looking
      process.stdout.write(process.stdout.isTTY ? `${r.value}\n` : r.value);
      return;
    }
    case 'set': {
      needName();
      if (rest.length > 2)
        die(
          'The value is never given on the command line (it would stay in your shell history and show in ps). Pipe it in, or run this and type it:\n  printf %s "$VALUE" | vigil secrets set NAME --env E',
        );
      let value: string;
      if (process.stdin.isTTY) {
        value = await cli.readHidden(`Value of ${name} in ${env} (not shown): `);
        if (!value) die('Nothing was typed: nothing was set.');
      } else {
        // one line end at the end is the pipe's, not the value's
        value = (await readStdin()).replace(/\r?\n$/, '');
      }
      const r = await must<{
        status: string;
        change_id: string | null;
        change?: { approval_id?: string | null; items?: { made_secret?: boolean }[] };
        plain?: string[];
      }>('SetSecrets', {
        env,
        changes: [{ path, name, value, ...kind }],
        source: 'cli',
      });
      if (cli.json) return void console.log(JSON.stringify(r, null, 2));
      console.log(
        r.status === 'pending'
          ? cli.amber(
              `${name}: the change waits (${env} is protected) until someone else approves it${r.change?.approval_id ? `: vigil approvals show ${r.change.approval_id}` : ''}. Change ${r.change_id}.`,
            )
          : r.status === 'unchanged'
            ? `${name} already has that value in ${env}.`
            : `Set ${name} in ${env}.`,
      );
      if (r.change?.items?.some((i) => i.made_secret)) console.log(cli.amber(wasPlain([name!], r.status === 'pending')));
      if (r.plain?.length) process.stderr.write(`${staysPlain(r.plain, `vigil secrets set ${name} --as-secret ${where}`)}\n`);
      return;
    }
    case 'export': {
      const format = typeof flags.format === 'string' ? flags.format : 'dotenv';
      const r = await reading<{ text: string; count: number; skipped: string[] }>('ExportSecrets', {
        env,
        path,
        format,
        ...(flags['no-inherit'] ? { inherit: false } : {}),
      });
      if (typeof flags.o === 'string' && flags.o) {
        // made for its owner alone, and made so again when the file was there with wider permissions
        const fd = openSync(flags.o, 'w', 0o600);
        try {
          fchmodSync(fd, 0o600);
          writeSync(fd, r.text);
        } finally {
          closeSync(fd);
        }
        process.stderr.write(`Wrote ${r.count} value${r.count === 1 ? '' : 's'} to ${flags.o} (readable by you alone).\n`);
      } else process.stdout.write(r.text);
      return;
    }
    case 'import': {
      const file = name ?? die(USAGE);
      let text: string;
      try {
        text = file === '-' ? await readStdin() : readFileSync(file, 'utf8');
      } catch (e) {
        return die(`The file cannot be read: ${(e as Error).message}`);
      }
      const format =
        typeof flags.format === 'string' ? flags.format : /\.json$/i.test(file) ? 'json' : /\.ya?ml$/i.test(file) ? 'yaml' : 'dotenv';
      const params = { env, path, text, format, ...kind, source: 'cli' };
      const preview = await must<{
        changes: { name: string; key: string; kind: string; made_secret?: boolean }[];
        plain?: string[];
        unread?: number[];
      }>('ImportSecrets', { ...params, dry_run: true });
      const todo = preview.changes.filter((c) => c.kind !== 'same');
      // names and what happens to each, never a value
      cli.table([
        ['NAME', 'IN ' + env.toUpperCase()],
        ...preview.changes.map((c) => [
          c.name,
          c.made_secret ? `${c.kind}, plain until now` : preview.plain?.includes(c.key) ? `${c.kind}, stays plain` : c.kind,
        ]),
      ]);
      const made = preview.changes.filter((c) => c.made_secret).map((c) => c.name);
      if (made.length) process.stderr.write(`${wasPlain(made, true)}\n`);
      if (preview.plain?.length)
        process.stderr.write(`${staysPlain(preview.plain, `vigil secrets import ${file} --as-secret ${where}`)}\n`);
      // (by number: a line that cannot be read may hold part of a value)
      if (preview.unread?.length)
        process.stderr.write(
          `Not read, and not imported (no NAME=value): line${preview.unread.length === 1 ? '' : 's'} ${preview.unread.join(', ')}\n`,
        );
      if (!todo.length) return void console.log('Nothing to change.');
      if (!flags.yes) {
        if (!process.stdin.isTTY || file === '-') die('An import asks first: run it in a terminal, or pass --yes.');
        const a = await askLine(
          `Set ${todo.length} value${todo.length === 1 ? '' : 's'} in ${env}${path === '/' ? '' : ` under ${path}`}? [y/N] `,
        );
        if (!/^y(es)?$/i.test(a)) die('Nothing was set.');
      }
      const r = await must<{ status: string; change_id: string | null; change?: { approval_id?: string | null } }>('ImportSecrets', params);
      console.log(
        r.status === 'pending'
          ? cli.amber(
              `The change waits (${env} is protected) until someone else approves it${r.change?.approval_id ? `: vigil approvals show ${r.change.approval_id}` : ''}. Change ${r.change_id}.`,
            )
          : `Set ${todo.length} value${todo.length === 1 ? '' : 's'} in ${env}.`,
      );
      return;
    }
    case 'run': {
      if (!cli.command.length) die(`${USAGE}\n\nGive the command after --, for example: vigil secrets run --env production -- npm start`);
      const r = await reading<{ values: Record<string, string>; secret: string[] }>('ExportSecrets', {
        env,
        path,
        format: 'json',
        ...(flags['no-inherit'] ? { inherit: false } : {}),
      });
      // the values go into the child's environment, and nowhere else: not its arguments, not this process's output
      const child = spawn(cli.command[0], cli.command.slice(1), {
        env: { ...process.env, ...r.values },
        stdio: ['inherit', 'pipe', 'pipe'],
      });
      const secrets = r.secret.map((n) => r.values[n]).filter(Boolean);
      const out = redactor(secrets, (s) => process.stdout.write(s));
      const err = redactor(secrets, (s) => process.stderr.write(s));
      child.stdout.setEncoding('utf8').on('data', (d: string) => out.push(d));
      child.stderr.setEncoding('utf8').on('data', (d: string) => err.push(d));
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => child.kill(sig));
      const code = await new Promise<number>((res) => {
        child.on('error', (e) => {
          process.stderr.write(`${cli.command[0]}: ${e.message}\n`);
          res(127);
        });
        child.on('close', (c, signal) => res(c ?? (signal ? 128 : 1)));
      });
      out.end();
      err.end();
      process.exitCode = code;
      return;
    }
    case 'share': {
      needName();
      const hours = flags.hours !== undefined ? Number(flags.hours) : undefined;
      const { public_url } = await must<{ public_url: string }>('GetCoreInfo', {});
      const { value, version } = await reading<{ value: string; version: number }>('RevealSecret', at);
      const { ciphertext, fragment } = await encryptShare(value);
      const link = await reading<{ path: string; expires_at: number; key?: string }>('CreateSecretShare', {
        from: { ...at, version },
        ciphertext,
        ...(hours !== undefined ? { hours } : {}),
        ...(flags['sign-in'] ? { require_sign_in: true } : {}),
      });
      if (link.key) die('This Core uses server-side encryption for stored secrets. Upgrade Core to create a client-encrypted link.');
      const r = { ...link, key: fragment, url: public_url.replace(/\/+$/, '') + link.path + '#' + fragment };
      if (cli.json) return void console.log(JSON.stringify(r, null, 2));
      // The fragment is added only here, after the last request.
      console.log(r.url);
      process.stderr.write(
        cli.dim(
          `One view, until ${new Date(r.expires_at).toLocaleString()}. Core keeps only the encrypted value: the key is the part after # and is not shown again.\n`,
        ),
      );
      return;
    }
    case 'history': {
      needName();
      const list = await must<any[]>('ListSecretVersions', { path, name, ...(flags.env ? { env } : {}) });
      if (cli.json) return void console.log(JSON.stringify(list, null, 2));
      cli.table([
        ['ENVIRONMENT', 'VERSION', 'WHEN', 'BY', 'DIGEST', ''],
        ...list.map((v) => [
          v.target_name ? `${v.env} (${v.target_name})` : v.env,
          String(v.version),
          new Date(v.created_at).toLocaleString(),
          v.created_by,
          v.removed ? '(removed)' : v.digest,
          v.current ? 'current' : '',
        ]),
      ]);
      return;
    }
    case 'rollback': {
      needName();
      const to = Number(flags.to);
      if (!Number.isInteger(to) || to < 1)
        die(`${USAGE}\n\n--to is the version number to go back to (vigil secrets history ${name} lists them).`);
      const r = await must<{ status: string; change_id: string | null; change?: { approval_id?: string | null } }>('RollbackSecret', {
        ...at,
        to_version: to,
      });
      if (cli.json) return void console.log(JSON.stringify(r, null, 2));
      console.log(
        r.status === 'pending'
          ? cli.amber(
              `The rollback waits (${env} is protected) until someone else approves it${r.change?.approval_id ? `: vigil approvals show ${r.change.approval_id}` : ''}. Change ${r.change_id}.`,
            )
          : r.status === 'unchanged'
            ? `${name} already has the value of version ${to}.`
            : `${name} in ${env} has the value of version ${to} again, as a new version.`,
      );
      return;
    }
    default:
      die(USAGE);
  }
}
