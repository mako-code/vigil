/**
 * `vigil import <source> --from <address>`: a setup from another tool, as Settings › Import brings it (the importer may
 * name the tools it imports from).
 *
 *   vigil import komodo --from https://komodo.lan --source-key K-…   the secret from VIGIL_IMPORT_SECRET, or asked for
 *                                                                 without echo (never an argument)
 *   vigil import portainer --from https://portainer.lan:9443         the access token from VIGIL_IMPORT_KEY, or asked
 *   vigil import arcane --from http://arcane.lan:3552                  for without echo (never an argument)
 *   vigil import folder --server edge-1 --folder /opt/stacks          compose folders on a server Vigil reaches (Dockge's,
 *                                                                 or any tool's): read by Vigil's agent there, no key
 *     VIGIL_IMPORT_TOKENS='{"GitAccount:…":"…"}'   the passwords the tool never returns, by row (asked for otherwise)
 *     --env production        where the values go as secrets (default: base)
 *     --skip Stack:<id>,…     rows left out; --only Stack:<id>,… only these
 *     --fingerprint AA:BB:…   trust a certificate that does not check (its fingerprint, as `vigil import` showed it)
 *     --allow-http            send the key over plain http to another host (refused until you say so)
 *     --hand-over             after the import, tell the tool to stop managing what came over
 *     --dry-run               the preview only: nothing is imported
 *     --yes                   do not ask before importing
 *
 * The preview is printed first (names and counts only, never a value), then asked about.
 *
 * The key's id may be an argument (`--source-key`, or VIGIL_IMPORT_KEY to keep it out of the shell's history): it
 * opens nothing without its secret, which is never one. What the tool names is printed without control characters
 *: a name cannot move the cursor or recolour the terminal.
 */
import {
  IMPORT_GROUPS,
  IMPORT_KEY_PAIR,
  IMPORT_SOURCE_REACH,
  IMPORT_SOURCES,
  IMPORT_SOURCES_READY,
  type ImportPreview,
  type ImportRow,
  type ImportSource,
  type ImportWarning,
} from '@vigil/shared';

export interface ImportCli {
  api<T = any>(name: string, params?: object): Promise<T>;
  /** an execution's run followed to its end, its log printed; resolves with the run */
  follow(run: { id: string }, title: string): Promise<{ success?: boolean } | undefined>;
  die(msg: string, code?: number): never;
  readHidden(prompt: string): Promise<string>;
  ask(question: string): Promise<boolean>;
  flags: Record<string, string | boolean>;
  json: boolean;
  dim: (s: string) => string;
  amber: (s: string) => string;
  bold: (s: string) => string;
}

/** what another tool named, as a terminal may print it: no control character, no mark that turns the text around */
// eslint-disable-next-line no-control-regex
const plain = (v: unknown) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');

/** a warning in a few words: its code and its params (the UI words them; the CLI stays plain) */
const warningWords = (w: ImportWarning) => {
  const words = w.code.replace(/([A-Z])/g, ' $1').toLowerCase();
  const params = Object.entries(w.params ?? {})
    .map(([k, v]) => `${k} ${plain(v)}`)
    .join(', ');
  return params ? `${words} (${params})` : words;
};

/** The preview as lines: a group, then each row: what it is, what it becomes, the choice, its warnings. Pure. */
function previewLines(
  p: ImportPreview,
  choiceOf: (r: ImportRow) => string,
  o: { dim: (s: string) => string; amber: (s: string) => string; bold: (s: string) => string },
): string[] {
  const out: string[] = [];
  out.push(
    `${o.bold(`${p.source}${p.version ? ` ${plain(p.version)}` : ''}`)} at ${plain(p.address)}: ${p.rows.length} found${p.admin ? '' : o.amber(' (not an admin key: secret values and accounts are left out)')}`,
  );
  for (const n of p.notes) out.push(o.amber(`! ${warningWords(n)}`));
  for (const g of IMPORT_GROUPS) {
    const rows = p.rows.filter((r) => r.group === g);
    if (!rows.length) continue;
    out.push('', o.bold(g));
    for (const r of rows) {
      const c = r.done ? 'imported before' : choiceOf(r);
      out.push(
        `  ${c === 'skip' ? o.dim('skip  ') : c === 'merge' ? 'merge ' : c === 'imported before' ? o.dim('done  ') : 'import'}  ${r.kind} ${plain(r.name)} → ${r.target === 'none' ? 'nothing' : `${r.target} ${plain(r.target_name)}`}  ${o.dim(plain(r.id))}`,
      );
      for (const w of r.warnings) if (w.code !== 'alreadyImported') out.push(`          ${o.amber(`! ${warningWords(w)}`)}`);
    }
  }
  return out;
}

export async function importCommand(args: string[], cli: ImportCli) {
  // `folder` is how a person says it; the source is `folders`
  const source = (args[0] === 'folder' ? 'folders' : args[0]) as ImportSource;
  if (!source || !(IMPORT_SOURCES as readonly string[]).includes(source))
    cli.die(`Usage: vigil import <komodo|portainer|arcane> --from <address>, or vigil import folder --server <server> --folder <path>`);
  if (!IMPORT_SOURCES_READY.includes(source)) cli.die(`Importing from ${source} is not in this version of Vigil yet`);
  let params: Record<string, unknown>;
  if (IMPORT_SOURCE_REACH[source] === 'folder') {
    const server = String(cli.flags.server ?? '');
    const folder = String(cli.flags.folder ?? cli.flags.path ?? '');
    if (!server || server === 'true' || !folder || folder === 'true')
      cli.die('Give the server the folder is on (--server) and the folder (--folder /opt/stacks)');
    params = { source, server, folder };
  } else {
    const address = String(cli.flags.from ?? cli.flags.address ?? '');
    if (!address || address === 'true') cli.die("Give the tool's address (--from)");
    if (IMPORT_KEY_PAIR.includes(source)) {
      const key = String(cli.flags['source-key'] ?? process.env.VIGIL_IMPORT_KEY ?? '');
      if (!key || key === 'true') cli.die("Give the tool's API key (--source-key, or VIGIL_IMPORT_KEY)");
      // the secret is never an argument (other people on this machine read command lines)
      const secret = process.env.VIGIL_IMPORT_SECRET || (await cli.readHidden(`${source} API secret: `));
      if (!secret) cli.die('No secret given');
      params = { source, address, key, secret };
    } else {
      // one key that is the secret itself: never an argument
      const key = process.env.VIGIL_IMPORT_KEY || (await cli.readHidden(`${source} API key: `));
      if (!key) cli.die('No key given (VIGIL_IMPORT_KEY, or typed when asked)');
      params = { source, address, key };
    }
    if (typeof cli.flags.fingerprint === 'string') params.fingerprint = cli.flags.fingerprint;
    if (cli.flags['allow-http']) params.plain_http = true;
  }
  let p: ImportPreview;
  try {
    p = await cli.api<ImportPreview>('ConnectImportSource', params);
  } catch (e) {
    const err = e as { code?: string; params?: Record<string, unknown>; message: string };
    if (err.code === 'err.import.certificate')
      cli.die(`${err.message}\nIf it is, run again with --fingerprint ${String(err.params?.fingerprint ?? '')}`);
    if (err.code === 'err.import.plainHttp')
      cli.die(`${err.message}\nIf plain http is what you want, run again with --allow-http (and make a new key in the tool afterwards)`);
    cli.die(err.message);
  }
  const list = (f: unknown) =>
    new Set(
      typeof f === 'string'
        ? f
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [],
    );
  const skip = list(cli.flags.skip);
  const only = list(cli.flags.only);
  const choices: Record<string, { choice: string }> = {};
  for (const r of p.rows) {
    if (r.done) continue;
    if (skip.has(r.id) || (only.size && !only.has(r.id))) choices[r.id] = { choice: 'skip' };
    else if (only.has(r.id) && r.choice === 'skip' && r.choices.includes('import')) choices[r.id] = { choice: 'import' };
  }
  const choiceOf = (r: ImportRow) => choices[r.id]?.choice ?? r.choice;
  const chosen = p.rows.filter((r) => !r.done && choiceOf(r) !== 'skip').length;
  try {
    if (cli.json && cli.flags['dry-run']) {
      process.stdout.write(`${JSON.stringify(p, null, 2)}\n`);
      return;
    }
    for (const l of previewLines(p, choiceOf, cli)) process.stderr.write(`${l}\n`);
    process.stderr.write(
      `\n${chosen} to import into ${String(cli.flags.env ?? 'base')}. Nothing is deployed and no container is touched.\n`,
    );
    if (cli.flags['dry-run'] || !chosen) return;
    if (!cli.flags.yes && !(await cli.ask('Import? [y/N] '))) return;
    // the passwords the tool never returns: from VIGIL_IMPORT_TOKENS (by row), else asked for without echo
    const tokens: Record<string, string> = {};
    let given: Record<string, unknown> = {};
    try {
      given = process.env.VIGIL_IMPORT_TOKENS ? JSON.parse(process.env.VIGIL_IMPORT_TOKENS) : {};
    } catch {
      cli.die('VIGIL_IMPORT_TOKENS is not JSON ({"<row>": "<password>"})');
    }
    for (const r of p.rows.filter((x) => x.ask_token && !x.done && choiceOf(x) !== 'skip')) {
      const t =
        typeof given[r.id] === 'string'
          ? (given[r.id] as string)
          : cli.flags.yes
            ? ''
            : await cli.readHidden(`Password or token for ${plain(r.name)} (empty: leave it out): `);
      if (t) tokens[r.id] = t;
    }
    const run = await cli.api<{ id: string }>('RunImport', {
      session: p.session,
      environment: String(cli.flags.env ?? 'base'),
      choices,
      tokens,
    });
    const done = await cli.follow(run, `Import from ${source}`);
    if (!done?.success) cli.die('The import did not finish well: what came over stays, and importing again tries the rest', 1);
    if (cli.flags['hand-over']) {
      const h = await cli.api<{ id: string }>('HandOverImport', { session: p.session });
      await cli.follow(h, `Hand over from ${source}`);
    }
    const after = await cli.api<ImportPreview & { servers?: { name: string; connected: boolean }[] }>('GetImportPreview', {
      session: p.session,
    });
    const waiting = (after.servers ?? []).filter((s) => !s.connected);
    if (waiting.length)
      process.stderr.write(
        `\nServers waiting for Vigil's agent: ${waiting.map((s) => plain(s.name)).join(', ')}. Install it from each server's page (Servers › Connect a server shows the command), connecting as that name.\n`,
      );
    if (p.hand_over === 'checklist')
      process.stderr.write(
        cli.dim(
          `\nNothing acts on these folders but a person: leave each folder where it is (the app reads its files there), and stop deploying, stopping or deleting these stacks in the old tool (a delete there runs compose down).\n`,
        ),
      );
    else if (!cli.flags['hand-over'])
      process.stderr.write(
        cli.dim(`\nThe tool still manages what came over: run again with --hand-over, or hand it over in Settings › Import.\n`),
      );
  } finally {
    await cli.api('EndImport', { session: p.session }).catch(() => undefined);
  }
}
