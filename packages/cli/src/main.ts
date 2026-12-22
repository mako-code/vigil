#!/usr/bin/env node
/**
 * vigil: Vigil from a terminal.
 *
 *   vigil login [url]                       sign in; an API key is made and kept in the profile (Manage, unless the
 *                                           scope flags below say less)
 *   vigil login --oidc [url]                in CI: sign in with the job's own identity (GitHub Actions, GitLab CI), no
 *                                           stored secret; the credential lasts 15 minutes and reaches what a CI trust
 *                                           rule grants (--rule <name> when more than one takes the job)
 *   vigil key make|ls|revoke [name|key]     your API keys: make one (its secret printed once; scope: --access
 *                                           view|operate|manage, default manage, --resources App:web,Server:edge,
 *                                           --tags prod,web, --expires 30d or a date; never widened afterwards), list
 *                                           them (access, where, end, last used), or revoke one
 *   vigil ls [type]                         resources and their state (apps by default)
 *                                           accepts channel, channels or NotificationChannel for notification channels
 *   vigil get <type> <name>                 a resource as JSON
 *   vigil run <Execution> [target] [k=v…]   run any execution and wait for it, following its logs; one that asks you to
 *                                           confirm it is you (RestoreCoreDatabase) takes --code <a code from your
 *                                           authenticator>, or --password-stdin (your password on standard input, asked
 *                                           for without echo at a terminal)
 *   vigil workflow ls                       the workflows: state, steps, next scheduled run
 *   vigil workflow run <name> [k=v…]        run a workflow with inputs (over its defaults) and follow it; --pattern
 *                                           <names> runs every workflow whose name matches instead
 *   vigil workflow cancel <name> [--run id] stop its runs (or the one with that id)
 *   vigil workflow schedules [name]         every workflow schedule (or one workflow's), soonest first
 *   vigil app ls                            the apps and their state
 *   vigil app deploy <app>                  deploy and wait for the result; --image <ref> (an image app: a tag, digest
 *                                           or reference of its own repository), --images web=<ref>,api=<ref> (an
 *                                           app's services), --commit <sha> (an app's exact commit), --if-changed
 *                                           (only what changed since its last deploy); --values NAME,OTHER=env:VAR
 *                                           (with --oidc: values for this deploy, read from the environment and sealed
 *                                           to Vigil's key); --wait-approval 30m (a protected app: wait that long for
 *                                           someone to approve the request, then follow the run)
 *   vigil app rollback <app>                deploy an earlier release again: --to previous (the default: the last
 *                                           successful deploy before the current one that ran something else) or
 *                                           --to <history id>
 *   vigil app promote <target> --from <source>  deploy exactly what the source last deployed successfully (an image
 *                                           app's image by its digest; an app's commit and CI images) to the target,
 *                                           through the target's own scan gate and Verify
 *   vigil app logs <app> [-f]               its services' logs (-f follows)
 *   vigil app start|stop|restart|pull|destroy <app>   that, and wait for it
 *   vigil app adopt <server> --project <p> | --container <c> [--name n]   what already runs there as an app (a
 *                                           container's first deploy recreates it under compose)
 *   vigil ssh <server> [command]            a shell on the server; with a command and no TTY (a pipe, --no-tty), its output and exit status;
 *                                           options after the command's first word are the command's own (this CLI's go before it)
 *   vigil exec <server> <container> [shell] a shell in a container
 *   vigil attach <server> <container>      attach to a container's main process (Ctrl-P Ctrl-Q detaches)
 *   vigil activity [-n 20]                  recent runs and changes
 *   vigil export                            every resource as blueprint YAML (--split <dir>: a file per resource under it);
 *                                           once a secrets password is set, it is asked for (or VIGIL_SECRETS_PASSWORD)
 *                                           to write secrets as they are (--masked: never)
 *   vigil validate [paths…]                 check blueprint files on this machine, no Core needed: syntax, the schema,
 *                                           references between the files (folders walked; default vigil/ or .);
 *                                           exits 1 on errors
 *   vigil plan [paths…] --blueprint <name>  what applying these files to a blueprint would change, asked of Core; applies
 *                                           nothing; exits 0 for no changes, 2 for changes, 1 on errors
 *   vigil apply --blueprint <name> [--ref <commit>]   apply the blueprint (at a commit of its branch) and follow it (--no-wait to not
 *                                           wait); exits 1 when it fails
 *   vigil schema                            the JSON Schema of blueprint files, as bundled in this CLI (editors read it)
 *   vigil import komodo --from <address> --source-key <key>  a setup from another tool (admins): what it has is shown first
 *                                           (names only) and asked about; the secret from VIGIL_IMPORT_SECRET or asked
 *                                           for without echo; --env E (where values go as secrets), --skip/--only
 *                                           <row ids>, --fingerprint (a certificate you confirmed), --allow-http (send
 *                                           the key over plain http to another host), --hand-over (the tool stops
 *                                           managing what came over), --dry-run, --yes; the key's id may also come
 *                                           from VIGIL_IMPORT_KEY
 *   vigil import portainer|arcane --from <address>   the same from Portainer or Arcane: the key from VIGIL_IMPORT_KEY or
 *                                           asked for without echo; the passwords they never return (git and registry
 *                                           accounts) from VIGIL_IMPORT_TOKENS ({"<row id>": "…"}) or asked for
 *   vigil import folder --server <server> --folder <path>   compose folders on a server Vigil reaches (Dockge's
 *                                           /opt/stacks, or any tool's): read by Vigil's agent there, each folder an
 *                                           app with its files in place
 *   vigil secrets list [--env E] [--path /folder]   the secrets of a folder: where each has a value (never a value;
 *                                           `--recursive`: its subfolders too)
 *   vigil secrets get NAME [--env E]        one value, and nothing else, on stdout (for `$(…)`); it is recorded
 *   vigil secrets set NAME [--env E]        set a value: read from stdin, or asked for without echo; never an
 *                                           argument (`--path /folder`: where). A new name is a secret, or a plain
 *                                           value with `--plain`; any other stays what it is (`--secret`: make it one)
 *   vigil secrets export --env E [-o file]  a folder's values as dotenv, json or yaml (`--format`); `-o` writes a
 *                                           file only you can read (mode 0600); recorded with every name (`--no-inherit`: this
 *                                           folder's names only, not the ones of the folders above)
 *   vigil secrets import FILE --env E       set many values from a .env, json or yaml file: one change, shown
 *                                           first (names only) and asked about (`--yes`: do not ask); `--plain` and
 *                                           `--secret` as for set
 *   vigil secrets run --env E -- <command…> run a command with the folder's values in its environment only; what it
 *                                           prints is passed on with those values masked (`--no-inherit` as for export)
 *   vigil secrets share NAME --env E        a link that shows the value once (`--hours`, at most the policy's 24;
 *                                           `--sign-in`: only to someone signed in to Vigil)
 *   vigil secrets history NAME              its versions: who, when, a digest (no value)
 *   vigil secrets rollback NAME --to N      its value of version N again, written as a new version
 *   vigil approvals [list]                  approval requests that wait (--status …|all, --mine, --decidable)
 *   vigil approvals show ID                 one request: who asked, what exactly will happen (a diff; never a value)
 *   vigil approvals approve|reject ID       decide a request someone else made (--comment "…")
 *   vigil approvals withdraw ID             take back a request of your own
 *   vigil approvals policy APP | --env E    a target's approval policy; `policy set` (--groups a,b --required N
 *                                           --covers deploy,destroy,config --expires HOURS) and `policy remove`: admins;
 *                                           a change that weakens the protection waits for someone else's approval
 *   vigil approvals break-glass             open break-glass windows (`history`, `end [ID]`); one is started in Vigil
 *   vigil unlock-secrets                    prove the secrets password: this key sees secrets for a few minutes
 *   vigil lock-secrets                      end that now
 *   vigil rotate-vault-key                  a new vault key, every sealed value sealed again (admins; asks first unless
 *                                           --yes; the secrets password once one is set)
 *   vigil backup-files <server> <backup> [folder]   a volume backup's files, a folder at a time (its id from
 *                                           ListVolumeBackups; opened by Core with the backup key)
 *   vigil restore-files <server> <backup> <path…>   files and folders of a volume backup back into the volume
 *                                           (`--into` a folder of the volume puts them under it, `--target` another
 *                                           volume; a file already there is replaced only with `--yes`)
 *   vigil decrypt-backup <file> --key-file <key> [-o out]   open an encrypted backup (.vgb) on this machine, no
 *                                           Core needed: Core's database back to a .db, a volume's to its .tar.gz
 *   vigil read|write <Name> [json | k=v…]   any API call
 *   vigil mcp                               Vigil's MCP server on stdin/stdout, for AI clients that run a command
 *                                           (Claude Desktop, editors): relays to Core's /mcp with this profile's key
 *   vigil profiles                          the profiles kept in ~/.config/vigil/config.json
 *   vigil reset-password <username>         on Core's host: a new password, printed once (--admin, --stdin,
 *                                           --revoke-keys, --clear-admin-networks: empties the admin networks of the
 *                                           security policy, --data-dir; runs Core's own command against its data
 *                                           dir, no network)
 *   vigil reset-two-step <username>         on Core's host: removes that account's authenticator app, passkeys,
 *                                           security keys and recovery codes and ends its sessions, for someone
 *                                           locked out of their second step (--data-dir; Core's own command, no
 *                                           network; the password stays: reset-password is the command for that)
 *   vigil enable-password-sign-in           on Core's host: turns password sign-in back on when a sign-in provider
 *                                           locks everyone out (--data-dir; Core's own command, no network)
 *   vigil version                           this CLI's version (also --version)
 *
 * Global: --profile <name> (or VIGIL_PROFILE), --url, --key, --secret (or VIGIL_URL, VIGIL_API_KEY, VIGIL_API_SECRET),
 *   --output text|json|github (github by default inside GitHub Actions); --json is --output json.
 *   --oidc (or VIGIL_OIDC=1) with --url: any command signs in with the CI job's own identity instead of a key
 *   (--rule <name> or VIGIL_OIDC_RULE; --audience or VIGIL_OIDC_AUDIENCE when it is not the URL).
 *   Prefer VIGIL_API_SECRET to --secret: other people on this machine can read a command line (ps).
 *   vigil login refuses a plain http URL other than this machine's unless you pass --insecure; so does --oidc on
 *   any command (--insecure, or VIGIL_INSECURE=1).
 * Runs (run, deploy, rollback, promote, restore-files) wait for the result: --no-wait prints the run's id at once,
 *   --timeout 10m stops waiting (the run carries on). Exit status: 0 it succeeded, 1 it failed or was refused, 2 it is
 *   still running when --timeout ends, a scan held it up until someone deploys it anyway, or the app is protected and
 *   the call now waits for approval (the request's id is printed; with --wait-approval: still waiting when that ended).
 */
import { fileURLToPath } from 'node:url';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { askLine } from './ask.ts';
import WebSocket from 'ws';
import { randomBytes } from 'node:crypto';
import { decodeApiResponse } from '@vigil/client';
import type { Reads } from '@vigil/shared/api-calls';
import {
  EXECUTIONS,
  RESOURCE_TYPES,
  RESOURCE_PLURALS,
  resourceKey,
  VERSION,
  previousRelease,
  promotionOf,
  type DeployHistoryEntry,
  type ExecutionMeta,
  type Run,
} from '@vigil/shared';
import { displayWidth } from './width.ts';
import { exitAfterOutput } from './output.ts';
import { followRun } from './follow.ts';
import { durationWords, exitCodeOf, githubOutputs, parseDuration, summaryMarkdown, type RunResult, type RunStatus } from './ci.ts';
import { exchange, jobToken, NO_SOURCE, oidcSource, parseValues, sealValues, type CiCredential } from './oidc.ts';

// set by the bundle (packages/cli/build.mjs): the command table and the version, as the source has none to read then
declare const __CLI_HELP__: string | undefined;
declare const __CLI_VERSION__: string | undefined;

const CONFIG = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'vigil', 'config.json');
/** `token`: a CI job's 15-minute credential (vigil login --oidc, or --oidc on the command), in place of a key */
type Profile = { url: string; key: string; secret: string; user?: string; token?: string; token_expires?: number; rule?: string };
type Config = { default?: string; profiles: Record<string, Profile> };

const argv = process.argv.slice(2);
const flags: Record<string, string | boolean> = {};
const args: string[] = [];
/** every option some command takes: one that none does is a slip of the hand, never passed over in silence */
const KNOWN_FLAGS = new Set(
  `access address admin allow-http audience blueprint clear-admin-networks code comment commit container covers data-dir decidable
  dry-run env expires fingerprint folder follow format from groups hand-over help hours if-changed image images insecure into json key
  key-file markdown-file masked mine name no-inherit no-tty no-wait oidc only output password-stdin path pattern plain profile
  project quiet recursive ref required resources revoke-keys rule run secret server sign-in skip source-key split status stdin tags
  target timeout to url values version wait wait-approval yes`.split(/\s+/),
);
/** `vigil secrets set NAME --secret`: with nothing after it, it says what the value is; with a word, it is the API key's secret */
let asSecret = false;
const unknownFlags: string[] = [];
/** what follows a bare `--`: a command of the person's own (`vigil secrets run -- npm start`), never read as flags */
let command: string[] = [];
/**
 * `vigil ssh <server> <command>`: past the command's first word every argument is the command's (`rm -f x`, `tail -n 5`),
 * as with ssh. Not when the command came as one quoted text ("df -h"), and never a last --no-tty, which is this CLI's.
 */
const inRemoteCommand = (i: number) =>
  args[0] === 'ssh' && args.length > 2 && !/\s/.test(args[2]!) && !(i === argv.length - 1 && argv[i] === '--no-tty');
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (inRemoteCommand(i)) {
    args.push(a);
    continue;
  }
  if (a === '--') {
    command = argv.slice(i + 1);
    break;
  }
  if (a.startsWith('--')) {
    const at = a.indexOf('=');
    const k = at < 0 ? a.slice(2) : a.slice(2, at);
    const v = at < 0 ? undefined : a.slice(at + 1);
    if (!KNOWN_FLAGS.has(k)) unknownFlags.push(k);
    if (v !== undefined) flags[k] = v;
    else if (k === 'secret' && args[0] === 'secrets' && (argv[i + 1] === undefined || argv[i + 1]!.startsWith('-'))) asSecret = true;
    else if (
      [
        'wait',
        'no-wait',
        'version',
        'follow',
        'help',
        'json',
        'quiet',
        'admin',
        'stdin',
        'revoke-keys',
        'clear-admin-networks',
        'no-tty',
        'masked',
        'yes',
        'insecure',
        'plain',
        'no-inherit',
        'recursive',
        'sign-in',
        'if-changed',
        'oidc',
        'dry-run',
        'hand-over',
        'allow-http',
        'password-stdin',
      ].includes(k)
    )
      flags[k] = true;
    else flags[k] = argv[++i] ?? '';
  } else if (a === '-f') flags.follow = true;
  else if (a === '-o') flags.o = argv[++i] ?? '';
  else if (a === '-n') flags.n = argv[++i] ?? '20';
  else if (a === '-h') flags.help = true;
  else if (/^-[a-z]$/i.test(a)) unknownFlags.push(a);
  else args.push(a);
}

const tty = process.stdout.isTTY;
/** the strings this CLI coloured itself: the only ones a table cell keeps sequences in */
const painted = new Set<string>();
const paint = (open: string, close: string) => (s: string) => {
  if (!tty) return s;
  const out = `\x1b[${open}m${s}\x1b[${close}m`;
  painted.add(out);
  return out;
};
const c = {
  dim: paint('2', '22'),
  bold: paint('1', '22'),
  red: paint('31', '39'),
  amber: paint('33', '39'),
};

function readConfig(): Config {
  try {
    return JSON.parse(readFileSync(CONFIG, 'utf8'));
  } catch {
    return { profiles: {} };
  }
}
function saveConfig(cfg: Config) {
  mkdirSync(join(CONFIG, '..'), { recursive: true });
  writeFileSync(CONFIG, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try {
    chmodSync(CONFIG, 0o600);
  } catch {}
}
/** the CI job's credential this process signed in with (--oidc), kept in memory only */
let oidc: (CiCredential & { url: string }) | undefined;
const wantsOidc = () => !!flags.oidc || /^(1|true|yes)$/i.test(process.env.VIGIL_OIDC ?? '');
const oidcRule = () => (typeof flags.rule === 'string' && flags.rule) || process.env.VIGIL_OIDC_RULE || undefined;
const oidcAudience = (url: string) => (typeof flags.audience === 'string' && flags.audience) || process.env.VIGIL_OIDC_AUDIENCE || url;
/**
 * Sign in with the job's identity: its OIDC token for a credential. `again`: a new one when the one held is about to
 * end (GitHub issues a new token on request; GitLab's one token was used up, so there the credential cannot be renewed).
 */
async function signInWithOidc(url: string, o: { again?: boolean } = {}): Promise<CiCredential & { url: string }> {
  if (oidc && !o.again) return oidc;
  // before the token is asked for at all, on every command (not only `login --oidc`): over plain http the
  // job's token, and the credential it buys, cross the network for anyone on the way to use
  if (
    /^http:\/\//i.test(url) &&
    !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url) &&
    !flags.insecure &&
    !/^(1|true|yes)$/i.test(process.env.VIGIL_INSECURE ?? '')
  ) {
    die(
      `${url} is plain http: the job's token would cross the network unencrypted. Use https, or pass --insecure (VIGIL_INSECURE=1) if this network is yours.`,
    );
  }
  if (!oidcSource()) die(NO_SOURCE);
  if (o.again && oidcSource() !== 'github')
    die("The job's credential ended after 15 minutes, and GitLab issues the job one token: run this in a new job, or split the wait.", 2);
  try {
    oidc = { ...(await exchange(url, await jobToken(oidcAudience(url)), oidcRule())), url };
  } catch (e) {
    die(`Signing in with the job's identity did not work: ${(e as Error).message}`);
  }
  return oidc;
}
/** Before a call: a credential that ends within half a minute is renewed (where the CI system can issue a new token). */
async function fresh(p: Profile): Promise<Profile> {
  if (!oidc || p.token !== oidc.token || oidc.expires_at - Date.now() > 30_000) return p;
  const next = await signInWithOidc(p.url, { again: true });
  p.token = next.token;
  return p;
}
const authHeaders = (p: Profile): Record<string, string> =>
  p.token ? { authorization: `Bearer ${p.token}` } : { 'x-api-key': p.key, 'x-api-secret': p.secret };

function profile(): Profile {
  const cfg = readConfig();
  const name = (flags.profile as string) || process.env.VIGIL_PROFILE || cfg.default || 'default';
  const p = cfg.profiles[name] ?? ({} as Profile);
  const url = (flags.url as string) || process.env.VIGIL_URL || p.url;
  // signed in with the job's identity for this command (main() did, before anything asked): never a key beside it
  if (oidc) return { url: oidc.url, key: '', secret: '', token: oidc.token, rule: oidc.rule };
  // a credential kept by `vigil login --oidc`, while it lasts
  if (p.token && !flags.key && !process.env.VIGIL_API_KEY) {
    if ((p.token_expires ?? 0) <= Date.now())
      die('The CI credential in this profile has ended (it lasts 15 minutes). Run vigil login --oidc again.');
    return { url: (url ?? '').replace(/\/+$/, ''), key: '', secret: '', token: p.token, rule: p.rule };
  }
  const key = (flags.key as string) || process.env.VIGIL_API_KEY || p.key;
  const secret = (flags.secret as string) || process.env.VIGIL_API_SECRET || p.secret;
  if (!url || !key || !secret) die(`Not signed in${cfg.profiles[name] ? '' : ` (no profile "${name}")`}. Run: vigil login <url>`);
  return { url: url.replace(/\/+$/, ''), key, secret };
}

const printError = (msg: string) => console.error(c.red(clean(msg)));

function die(msg: string, code = 1): never {
  printError(msg);
  process.exit(code);
}

/** Everything on standard input, when it is a pipe or a file. */
async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/** A line typed without echo (a keystroke at a time from a terminal, or a whole line at once when piped). */
function readHidden(prompt: string, out: NodeJS.WriteStream = process.stderr): Promise<string> {
  out.write(prompt);
  return new Promise<string>((res) => {
    let s = '';
    const done = () => {
      process.stdin.off('data', on);
      process.stdin.off('end', done);
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
      process.stdin.pause();
      // a pipe left open by whoever started the CLI (a script, a test) must not keep it running once it is done:
      // nothing reads stdin now, so it no longer holds the process (the next prompt takes it again)
      (process.stdin as unknown as { unref?: () => void }).unref?.();
      out.write('\n');
      res(s);
    };
    const on = (d: Buffer) => {
      for (const ch of d.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return done();
        else if (ch === '\u0003') process.exit(130);
        else if (ch === '\u007f') s = s.slice(0, -1);
        else s += ch;
      }
    };
    // nobody is there to type (a CI step, a closed stdin): what came so far is the answer
    if (process.stdin.readableEnded) return done();
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    (process.stdin as unknown as { ref?: () => void }).ref?.();
    process.stdin.on('end', done);
    process.stdin.on('data', on);
    process.stdin.resume();
  });
}

/**
 * Once an admin set a secrets password, secrets show as typed only after this key proves it (UnlockSecrets: a grant
 * of a few minutes for this API key). The password comes from VIGIL_SECRETS_PASSWORD, else it is asked for (not
 * echoed). Returns false when none is set, or this account is no admin (the export then has secrets masked).
 */
async function unlockSecrets(o: { required: boolean }): Promise<boolean> {
  const st = await api<{ password_set: boolean; sees_secrets: boolean; unlocked?: boolean; expires_at?: number }>('GetSecretsStatus');
  if (st.sees_secrets) return true;
  if (!st.password_set) {
    if (o.required) die('No secrets password is set: there is nothing to unlock (admins see secrets without one).');
    return false;
  }
  let password = process.env.VIGIL_SECRETS_PASSWORD ?? '';
  if (!password) {
    if (!process.stdin.isTTY && !o.required) {
      process.stderr.write(c.amber('Secrets are masked: set VIGIL_SECRETS_PASSWORD to export them as they are.\n'));
      return false;
    }
    password = await readHidden('Secrets password: ');
    if (!password) die('No secrets password given (VIGIL_SECRETS_PASSWORD, or typed when asked).');
  }
  const r = await api<{ expires_at: number }>('UnlockSecrets', { password });
  process.stderr.write(c.dim(`Secrets unlocked for this key until ${new Date(r.expires_at).toLocaleTimeString()}.\n`));
  return true;
}

async function request(name: string, params: object, url: string, headers: Record<string, string>, signal?: AbortSignal) {
  const response = await fetch(`${url}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(params),
    signal,
  });
  const reply = await decodeApiResponse(response);
  return { ...reply, status: response.status };
}

async function api<T = any>(
  name: string,
  params: object = {},
  p = profile(),
  o: { held?: 'return'; signal?: AbortSignal } = {},
): Promise<T> {
  p = await fresh(p);
  const reply = await request(name, params, p.url, authHeaders(p), o.signal).catch((e) => {
    o.signal?.throwIfAborted();
    die(`Cannot reach ${p.url}: ${e.message}`);
  });
  o.signal?.throwIfAborted();
  if (!reply.ok) {
    printError(`${name}: ${reply.error}`);
    return exitAfterOutput(1);
  }
  if (reply.approval && o.held !== 'return') return waitsForApproval(reply.approval, p);
  return reply.data as T;
}

/**
 * `--wait-approval <time>`: a call on a protected app made a request instead of a run. Wait until someone decides it:
 * approved, the run it started (to follow like any run); rejected, withdrawn, expired or changed since, the job fails
 * with the request's link; still waiting when the time ends, exit status 2 (the request stays, and whoever approves
 * it later starts the run). A GitHub Environment's own reviewers do not count here: Vigil's approval is Vigil's.
 */
async function awaitApproval(
  held: { approval_request: { id: string; status: string }; message?: string },
  ms: number,
  p: Profile,
): Promise<{ run_id: string | null; kind: string }> {
  const id = held.approval_request.id;
  const url = `${p.url}/approvals/${id}`;
  logLine(c.amber(`■ ${clean(held.message ?? 'This waits for approval.')}`));
  logLine(`Waiting up to ${durationWords(ms)} for someone to approve it: ${url}`);
  if (outputMode() === 'github') console.log(`::notice title=Vigil::Waiting for approval in Vigil: ${url.replace(/[\r\n%]/g, ' ')}`);
  const until = Date.now() + ms;
  for (;;) {
    const r = await api<any>('GetApprovalRequest', { id }, p);
    if (r.status === 'approved') {
      logLine(
        `Approved${
          Array.isArray(r.decisions) && r.decisions.length
            ? ` by ${r.decisions
                .filter((d: any) => d.decision === 'approve')
                .map((d: any) => clean(d.username))
                .join(', ')}`
            : ''
        }.`,
      );
      return { run_id: r.run_id ?? null, kind: String(r.kind ?? '') };
    }
    if (r.status !== 'pending') {
      const words: Record<string, string> = {
        rejected: 'was rejected',
        withdrawn: 'was withdrawn',
        expired: 'expired before anyone decided it',
        stale: 'can no longer be approved: what it asked about changed since',
      };
      const msg = `The approval request ${words[r.status] ?? `is ${clean(r.status)}`}: nothing was deployed. ${url}`;
      if (outputMode() === 'github') console.log(`::error title=Vigil::${msg.replace(/[\r\n%]/g, ' ')}`);
      if (onGitHub && process.env.GITHUB_OUTPUT) {
        try {
          appendFileSync(process.env.GITHUB_OUTPUT, `status=${r.status}\napproval-request=${id}\nurl=${url}\n`);
        } catch {}
      }
      die(msg);
    }
    if (Date.now() >= until) {
      logLine(
        c.amber(`… Still waiting for approval after ${durationWords(ms)}. The request stays: whoever approves it starts the deploy.`),
      );
      return waitsForApproval(held, p);
    }
    await new Promise((res) => setTimeout(res, Math.min(5000, Math.max(250, until - Date.now()))));
  }
}

/**
 * A call on a protected app started nothing: its request waits for someone else to approve it. The request's id is
 * printed (and given to GitHub Actions as outputs); the exit status is 2, as for anything that is held up.
 */
function waitsForApproval(held: { approval_request: { id: string; status: string }; message?: string }, p: Profile): Promise<never> {
  const id = held.approval_request.id;
  const url = `${p.url}/approvals/${id}`;
  const mode = outputMode();
  if (mode === 'json')
    console.log(JSON.stringify({ status: 'waits_for_approval', approval_request: id, message: held.message ?? '', url }, null, 2));
  else {
    logLine(c.amber(`■ ${clean(held.message ?? 'This waits for approval.')}`));
    logLine(`Someone else approves it: vigil approvals approve ${id}`);
    logLine(c.dim(url));
    if (mode === 'github')
      console.log(`::warning title=Vigil::${clean(held.message ?? 'This waits for approval').replace(/[\r\n%]/g, ' ')}`);
  }
  if (onGitHub && process.env.GITHUB_OUTPUT) {
    try {
      appendFileSync(process.env.GITHUB_OUTPUT, `status=waits_for_approval\napproval-request=${id}\nurl=${url}\n`);
    } catch {}
  }
  return exitAfterOutput(2);
}

function typeOf(input = 'app') {
  const name = input.toLowerCase();
  const type = RESOURCE_TYPES.find((type) => {
    const key = resourceKey(type);
    return name === key || name === key + 's' || name === type.toLowerCase() || name === RESOURCE_PLURALS[type].toLowerCase();
  });
  return type ?? die(`Unknown type ${input}. Choose from ${RESOURCE_TYPES.map(resourceKey).join(', ')}.`);
}

function table(rows: string[][]) {
  // every cell may carry server text (a name, an operator): cleaned to one line, keeping only the colours this CLI
  // added (a line break in a cell would forge a row)
  rows = rows.map((r) => r.map(cleanCell));
  // padded by the columns a cell takes on screen (a CJK name takes two a character), not by its length
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => displayWidth(r[i] ?? ''))));
  for (const [i, r] of rows.entries()) {
    const line = r.map((x, j) => x + ' '.repeat(Math.max(0, w[j] - displayWidth(x)))).join('  ');
    console.log(i === 0 ? c.dim(line) : line);
  }
}

/**
 * Text that came from a server (a build's output, a container's logs): terminal control sequences removed, so a repo
 * or an image cannot drive the terminal of whoever reads it. Tabs and line ends stay. Interactive streams
 * (exec, attach, ssh) are a terminal on purpose and are not passed through this.
 */
function clean(t: unknown) {
  return String(t ?? '')
    .replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b[@-_]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f\x80-\x9f]/g, '');
}
/** a table cell: one line of clean text; a string this CLI coloured itself (its text cleaned before) is kept as it is */
const cleanCell = (t: unknown) => {
  const s = String(t ?? '');
  if (painted.has(s)) return s;
  return clean(s).replace(/[\t\r\n]+/g, ' ');
};

const stateWord = (raw: string) => {
  const s = clean(raw).replace(/[\t\r\n]+/g, ' ');
  return ['Failed', 'NotOk', 'Dead'].includes(s)
    ? c.red(s)
    : ['Unhealthy', 'Pending'].includes(s)
      ? c.amber(s)
      : ['Down', 'Stopped', 'Unknown', 'NotDeployed', 'Disabled'].includes(s)
        ? c.dim(s)
        : s;
};

// ------------------------------------------------------------------ output and waiting
const OUTPUTS = ['text', 'json', 'github'] as const;
type Output = (typeof OUTPUTS)[number];
const onGitHub = process.env.GITHUB_ACTIONS === 'true';
function outputMode(): Output {
  const o = String(flags.json ? 'json' : (flags.output ?? (onGitHub ? 'github' : 'text')));
  if (!(OUTPUTS as readonly string[]).includes(o)) die('--output is text, json or github');
  return o as Output;
}
const asJson = () => outputMode() === 'json';

/** where a run's log goes: stdout, or stderr when stdout carries the JSON result */
const logOut = () => (asJson() ? process.stderr : process.stdout);
let atLineStart = true;
const logWrite = (s: string) => {
  if (!s) return;
  logOut().write(s);
  atLineStart = s.endsWith('\n');
};
const logLine = (s: string) => logWrite(`${atLineStart ? '' : '\n'}${s}\n`);

/**
 * A run's log inside GitHub Actions: what a build or a container prints could hold a workflow command (`::add-mask::`,
 * `::error::`, `::set-output::`) that the runner would obey. It is printed between `::stop-commands::<token>` and
 * `::<token>::` (a token of our own, never printed by anything else), so the runner reads none of it.
 */
function guardLog<T>(title: string, f: () => Promise<T>): Promise<T> {
  if (!onGitHub) return f();
  const token = randomBytes(16).toString('hex');
  const group = outputMode() === 'github';
  if (group) logLine(`::group::${clean(title).replace(/[\r\n]/g, ' ')}`);
  logLine(`::stop-commands::${token}`);
  return f().finally(() => {
    logLine(`::${token}::`);
    if (group) logLine('::endgroup::');
  });
}

/** The wait ended before the run did, as with --timeout. */
class GoesOn extends Error {}
/** how long a wait goes on while Vigil does not answer (it restarts, a proxy in front of it does) */
const OUT_OF_REACH_MS = 2 * 60_000;
/**
 * A run while it is waited for. Vigil out of reach for a moment says nothing of the run, so it is asked again; so does a
 * CI job's credential that ended and cannot be renewed: the run goes on in Vigil (exit status 2).
 */
async function readRun(id: string, p: Profile, signal: AbortSignal): Promise<Run> {
  for (let since = 0; ; await new Promise((r) => setTimeout(r, 2000))) {
    signal.throwIfAborted();
    await fresh(p);
    const reply = await request('GetRun', { id }, p.url, authHeaders(p), signal).catch((e: Error) => {
      signal.throwIfAborted();
      return { ok: false as const, status: 0, error: `Cannot reach ${p.url}: ${e.message}` };
    });
    if (reply.ok) return reply.data as Run;
    if (reply.status === 401 && p.token) {
      printError("The job's credential ended after 15 minutes, and the run is not over: it goes on in Vigil");
      throw new GoesOn();
    }
    if (![0, 429, 502, 503, 504].includes(reply.status)) {
      printError(`GetRun: ${reply.error}`);
      return exitAfterOutput(1);
    }
    if (!since) {
      since = Date.now();
      logLine(c.amber(`Vigil does not answer (${clean(reply.error)}): asking again`));
    } else if (Date.now() - since > OUT_OF_REACH_MS) {
      printError(clean(reply.error));
      throw new GoesOn();
    }
  }
}

function waitRun(id: string, o: { deadline?: number }, p = profile()) {
  // CI job tokens are HTTP-only. Other clients can follow live until the connection closes.
  const socket = p.token
    ? undefined
    : new WebSocket(`${p.url.replace(/^http/, 'ws')}/ws`, {
        headers: { 'x-api-key': p.key, 'x-api-secret': p.secret },
        handshakeTimeout: 5000,
      });
  return followRun(id, {
    socket,
    deadline: o.deadline,
    read: (signal) => readRun(id, p, signal),
    stage: (name, command) => logLine(c.bold(`▸ ${clean(name)}`) + (command ? c.dim(`  ${clean(command)}`) : '')),
    write: (text) => logWrite(c.dim(clean(text))),
  }).catch((e): { u?: undefined; timedOut: true } => {
    if (e instanceof GoesOn) return { timedOut: true };
    throw e;
  });
}

/** The run's result stands even if its app was removed or cannot be read any more. */
async function targetFacts(t: Target, p: Profile): Promise<{ app_url?: string; image?: string }> {
  try {
    const reply = await request('GetApp', { app: t.id }, p.url, authHeaders(p), AbortSignal.timeout(2000));
    if (!reply.ok) return {};
    const { config } = reply.data as Reads['GetApp']['result'];
    const app_url = config.links?.find((link) => /^https?:\/\//.test(link));
    return { app_url, image: config.source === 'image' ? config.service?.image || undefined : undefined };
  } catch {
    return {};
  }
}

type Target = { type: 'App'; id: string; name: string; image?: boolean };

/**
 * A run Core started: wait for it unless --no-wait, then say how it ended in the output asked for (a line, JSON, or
 * GitHub's outputs and job summary) and exit with its status (0 success, 1 failure, 2 timeout or held up).
 */
async function settle(started: { id: string }, o: { title: string; target?: Target; operation?: string }): Promise<void> {
  const p = profile();
  const url = `${p.url}/activity/${started.id}`;
  const timeout = flags.timeout !== undefined ? parseDuration(String(flags.timeout)) : undefined;
  if (flags.timeout !== undefined && timeout === undefined) die('--timeout takes seconds (90), or 90s, 10m, 1h');
  const base = {
    run_id: started.id,
    operation: o.operation ?? o.title,
    target: o.target ? { type: o.target.type, name: o.target.name } : { type: 'System', name: '' },
    url,
  };
  let result: RunResult;
  if (flags['no-wait']) result = { ...base, status: 'started', success: true };
  else {
    const t0 = Date.now();
    const { u, timedOut } = await guardLog(o.title, () =>
      waitRun(started.id, { deadline: timeout !== undefined ? t0 + timeout : undefined }, p),
    );
    if (timedOut || !u) result = { ...base, status: 'timeout', success: false, duration_ms: Date.now() - t0 };
    else {
      const other = (() => {
        try {
          return JSON.parse(u.other_data ?? '{}');
        } catch {
          return {};
        }
      })();
      const failed = u.logs.find((l) => !l.success);
      const status: RunStatus = u.success ? 'success' : other.scan_blocked ? 'held' : 'failure';
      result = {
        ...base,
        operation: o.operation ?? u.operation ?? base.operation,
        status,
        success: !!u.success,
        duration_ms: (u.end_ts ?? Date.now()) - u.start_ts,
        ...(u.commit_hash ? { commit: u.commit_hash } : {}),
        ...(other.ref ? { ref: other.ref } : {}),
        ...(other.images ? { images: other.images } : {}),
        ...(failed && !u.success ? { failed_at: clean(failed.stage) } : {}),
      };
    }
    if (o.target && !timedOut) Object.assign(result, await targetFacts(o.target, p));
  }
  report(result);
  process.exitCode = exitCodeOf(result.status);
}

/** How a run ended: a line for a person, the JSON result, GitHub's outputs and job summary. */
function report(r: RunResult) {
  const mode = outputMode();
  if (mode === 'json') console.log(JSON.stringify(r, null, 2));
  else if (r.status === 'started') console.log(r.run_id);
  else {
    const what = `${clean(r.operation)}${r.target.name ? ` ${clean(r.target.name)}` : ''}`;
    const line =
      r.status === 'success'
        ? c.bold(`✓ ${what} finished in ${durationWords(r.duration_ms)}`)
        : r.status === 'timeout'
          ? c.amber(`… ${what} is still running after ${durationWords(r.duration_ms)}: it carries on in Vigil`)
          : r.status === 'held'
            ? c.amber(`■ ${what} was held up by the vulnerability policy: someone with Manage can deploy it anyway`)
            : c.red(`✗ ${what} failed${r.failed_at ? ` at ${r.failed_at}` : ''}`);
    logLine(line);
    logLine(c.dim(r.url));
    // GitHub reads these as annotations on the run (our own words: what Vigil sent is in the guarded log above)
    if (mode === 'github' && r.status === 'failure')
      console.log(`::error title=Vigil::${clean(`${what} failed${r.failed_at ? ` at ${r.failed_at}` : ''}`).replace(/[\r\n%]/g, ' ')}`);
    if (mode === 'github' && (r.status === 'timeout' || r.status === 'held'))
      console.log(
        `::warning title=Vigil::${clean(r.status === 'timeout' ? `${what} is still running` : `${what} was held up by the vulnerability policy`).replace(/[\r\n%]/g, ' ')}`,
      );
  }
  if (onGitHub && process.env.GITHUB_OUTPUT) {
    try {
      appendFileSync(process.env.GITHUB_OUTPUT, githubOutputs(r));
    } catch {}
  }
  if (onGitHub && process.env.GITHUB_STEP_SUMMARY && r.status !== 'started') {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryMarkdown(r));
    } catch {}
  }
}

/** An app, by name or id, as the app commands name it. */
async function findTarget(name: string): Promise<Target> {
  // a template is an app too: left out of lists, never of what is asked for by name
  const apps = await api<any[]>('ListApps', { query: { templates: 'Include' } });
  const s = apps.find((x) => x.name === name || x.id === name);
  if (s) return { type: 'App', id: s.id, name: s.name, image: s.info?.source === 'image' };
  die(`No app named ${name}`);
}

/** `--images web=ghcr.io/acme/web:1.4,api=…` (commas or new lines between them) as a map. */
function imagesFlag(): Record<string, string> | undefined {
  if (flags.images === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const part of String(flags.images)
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean)) {
    const at = part.indexOf('=');
    if (at <= 0) die(`--images takes service=image pairs, e.g. --images web=ghcr.io/acme/web:1.4 (got ${part})`);
    out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return Object.keys(out).length ? out : undefined;
}

/** A deploy history, newest first. */
const historyOf = (t: Target) => api<DeployHistoryEntry[]>('ListAppDeployHistory', { app: t.id, limit: 100 });
const entryWords = (e: DeployHistoryEntry) =>
  `the deploy of ${new Date(e.ts).toISOString().slice(0, 16).replace('T', ' ')} UTC (${e.image ? e.image : e.commit ? `commit ${e.commit.slice(0, 12)}` : e.id})`;

/** `vigil ls [type]`: resources of a type (apps by default) and their state. */
async function listResources(type?: string) {
  const plural = RESOURCE_PLURALS[typeOf(type)];
  const items = await api<any[]>(`List${plural}`, {});
  if (asJson()) return console.log(JSON.stringify(items, null, 2));
  if (!items.length) return console.log(c.dim(`No ${plural.toLowerCase()}.`));
  table([
    ['NAME', 'STATE', 'DETAIL', 'UPDATED'],
    ...items.map((r) => [
      clean(r.name),
      stateWord(clean(r.state)),
      clean(r.info.server_name ?? r.info.repo ?? r.info.image ?? r.info.address ?? ''),
      new Date(r.updated_at).toLocaleString(),
    ]),
  ]);
}

/** `vigil app <verb> …`: what an app does, by name. */
async function appCommand(verb: string, args: string[]): Promise<void> {
  const lifecycle: Record<string, [string, string]> = {
    start: ['StartApp', 'Start'],
    stop: ['StopApp', 'Stop'],
    restart: ['RestartApp', 'Restart'],
    pull: ['PullApp', 'Pull'],
    destroy: ['DestroyApp', 'Destroy'],
  };
  if (lifecycle[verb]) {
    const t = await findTarget(args[0] ?? die(`Usage: vigil app ${verb} <app>`));
    const [name, word] = lifecycle[verb]!;
    const u = await api(name, { app: t.id });
    return settle(u, { title: `${word} ${t.name}`, target: t, operation: word });
  }
  switch (verb) {
    case 'ls':
    case 'list':
      return listResources('app');
    case 'adopt': {
      const server = args[0] ?? die('Usage: vigil app adopt <server> --project <name> | --container <name> [--name <app>]');
      const project = typeof flags.project === 'string' ? flags.project : undefined;
      const container = typeof flags.container === 'string' ? flags.container : undefined;
      if (!project === !container) die('Name one: --project <compose project> or --container <container>');
      const a = await api<any>('AdoptApp', {
        server,
        ...(project ? { project } : { container }),
        ...(typeof flags.name === 'string' ? { name: flags.name } : {}),
      });
      logLine(
        container
          ? `Adopted ${container} as the app ${a.name}. Its first deploy recreates it under compose: vigil app deploy ${a.name}`
          : `Adopted the compose project ${project} as the app ${a.name}.`,
      );
      return;
    }
    case 'deploy': {
      const name = args[0] ?? die('Usage: vigil app deploy <app> [--image <ref>] [--images svc=<ref>,…] [--commit <sha>] [--if-changed]');
      const t = await findTarget(name);
      const images = imagesFlag();
      const image = typeof flags.image === 'string' && flags.image ? flags.image : undefined;
      const commit = typeof flags.commit === 'string' && flags.commit ? flags.commit : undefined;
      if (!t.image && image) die(`${t.name} runs a compose file: give each service's image, e.g. --images web=${image}`);
      if (t.image && (images || commit)) die(`${t.name} runs one image (--image), and has no commit`);
      const waitApproval = flags['wait-approval'] !== undefined ? parseDuration(String(flags['wait-approval'])) : undefined;
      if (flags['wait-approval'] !== undefined && waitApproval === undefined) die('--wait-approval takes seconds (90), or 90s, 10m, 1h');
      // values for this deploy: read from the environment, sealed to Vigil's key for this run, never an argument
      const sealed = async () => {
        if (typeof flags.values !== 'string' || !flags.values) return undefined;
        const p = profile();
        if (!p.token) die("--values hands a deploy values from a CI job: sign in with the job's identity (--oidc)");
        let given: { name: string; value: string }[];
        try {
          given = parseValues(flags.values);
        } catch (e) {
          die((e as Error).message);
        }
        const me = await api<any>('GetCiCredential', {}, p);
        if (!me.receive_key) die(`The CI trust rule ${clean(me.rule)} takes no values`);
        return sealValues(given, me.receive_key, me.run_id, me.audience);
      };
      const call = async () => {
        const values = await sealed();
        return api<any>(
          'DeployApp',
          {
            app: t.id,
            ...(commit ? { commit } : {}),
            ...(images ? { images } : {}),
            ...(image ? { image } : {}),
            ...(flags['if-changed'] ? { only_if_changed: true } : {}),
            ...(values ? { values } : {}),
          },
          profile(),
          waitApproval !== undefined ? { held: 'return' } : {},
        );
      };
      let u = await call();
      // a protected app (or values kept in a protected environment): wait for the decision, then follow the run
      for (let i = 0; i < 2 && u?.approval_request?.id; i++) {
        const done = await awaitApproval(u, waitApproval!, profile());
        if (done.run_id) u = { id: done.run_id };
        // the values' own approval started nothing: with them kept now, the deploy is asked for again
        else u = await call();
      }
      if (u?.approval_request?.id) return waitsForApproval(u, profile());
      return settle(u, { title: `Deploy ${t.name}`, target: t, operation: 'Deploy' });
    }
    case 'rollback': {
      const name = args[0] ?? die('Usage: vigil app rollback <app> [--to previous|<history id>]');
      const t = await findTarget(name);
      const history = await historyOf(t);
      const to = typeof flags.to === 'string' && flags.to ? flags.to : 'previous';
      const e = to === 'previous' ? previousRelease(history) : history.find((x) => x.id === to);
      if (!e)
        die(
          to === 'previous'
            ? `${t.name} has no earlier successful deploy that ran something else: nothing to roll back to`
            : `${t.name}'s deploy history has no entry ${to} (vigil read ListAppDeployHistory lists them)`,
        );
      logLine(`Rolling ${t.name} back to ${entryWords(e)}.`);
      const u = await api('RollbackApp', { app: t.id, history_id: e.id });
      return settle(u, { title: `Roll back ${t.name}`, target: t, operation: 'Roll back' });
    }
    case 'promote': {
      const name = args[0];
      const fromName = typeof flags.from === 'string' ? flags.from : '';
      if (!name || !fromName) die('Usage: vigil app promote <target> --from <source>');
      const t = await findTarget(name);
      const src = await findTarget(fromName);
      if (!!src.image !== !!t.image)
        die(`${src.name} and ${t.name} are not alike (one runs one image, the other a compose file): promote between apps of one kind`);
      if (src.id === t.id) die('The source and the target are the same');
      const last = (await historyOf(src))[0];
      const what = promotionOf(last);
      if (!last || !what) die(`${src.name} has not deployed successfully yet: there is nothing to promote`);
      let u: { id: string };
      if (t.image) {
        if (!what.image) die(`${src.name}'s last deploy names no image: deploy ${t.name} itself instead`);
        logLine(`Promoting ${what.image} from ${src.name} to ${t.name}.`);
        u = await api('DeployApp', { app: t.id, image: what.image });
      } else {
        if (!what.commit && !what.images)
          die(`${src.name}'s last deploy has no commit and no images a CI gave it: deploy ${t.name} itself instead`);
        // a commit means the same repository: one app's commit is no other repository's
        const [a, b] = await Promise.all([api<any>('GetApp', { app: src.id }), api<any>('GetApp', { app: t.id })]);
        const repoOf = (s: any) => s.config?.repo || '';
        if (what.commit && repoOf(a) !== repoOf(b))
          die(
            `${src.name} and ${t.name} deploy from different repositories (${repoOf(a) || 'none'}, ${repoOf(b) || 'none'}): a commit of one is not the other's`,
          );
        logLine(
          `Promoting ${[what.commit ? `commit ${what.commit.slice(0, 12)}` : '', ...Object.entries(what.images ?? {}).map(([k, v]) => `${k}=${v}`)].filter(Boolean).join(', ')} from ${src.name} to ${t.name}.`,
        );
        u = await api('DeployApp', {
          app: t.id,
          ...(what.commit ? { commit: what.commit } : {}),
          ...(what.images ? { images: what.images } : {}),
        });
      }
      return settle(u, { title: `Promote ${src.name} to ${t.name}`, target: t, operation: 'Promote' });
    }
    case 'logs': {
      const name = args[0] ?? die('Usage: vigil app logs <app> [-f]');
      const s = await findTarget(name);
      if (!flags.follow) {
        const lines = await api<any[]>('GetAppLog', { app: s.id, tail: Number(flags.n ?? 200) });
        for (const l of lines) console.log(`${l.source ? c.dim(`${clean(l.source)} | `) : ''}${clean(l.text)}`);
        return;
      }
      const services = await api<any[]>('ListAppServices', { app: s.id });
      return followContainers(s, services);
    }
    default:
      die(`Unknown app command ${verb}. One of: ls, deploy, rollback, promote, logs, start, stop, restart, pull, destroy, adopt`);
  }
}

/**
 * Every container of an app followed on one socket, each line after its service's name (a replica's container name when
 * the service runs several). Ends when they all have; a socket that fails or closes before that is an error.
 */
async function followContainers(app: Target, services: any[], p = profile()) {
  const followed = new Map<string, string>(); // container → what its lines are headed with
  for (const svc of services) {
    const containers = [svc.container, ...(svc.additional_containers ?? [])].filter(Boolean);
    for (const x of containers) followed.set(x.name, containers.length > 1 ? x.name : svc.service);
  }
  if (!followed.size) die(`${app.name} has no containers to follow. Deploy it first: vigil app deploy ${app.name}`);
  const ws = new WebSocket(`${p.url.replace(/^http/, 'ws')}/ws`, { headers: authHeaders(p) });
  const open = new Set(followed.keys());
  let failed = false;
  await new Promise<void>((resolve) => {
    const lost = (why: string) => {
      if (open.size) {
        failed = true;
        console.error(c.red(`Cannot follow the logs: ${clean(why)}`));
      }
      resolve();
    };
    ws.on('error', (e) => lost(e.message));
    ws.on('close', (code, reason) => lost(String(reason) || `Core closed the connection (${code})`));
    ws.on('open', () => {
      for (const container of followed.keys())
        ws.send(
          JSON.stringify({
            t: 'stream',
            id: container,
            kind: 'container_logs',
            params: { app: app.id, container, tail: Number(flags.n ?? 50) },
          }),
        );
    });
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      const from = followed.get(m.id);
      if (from === undefined) return;
      if (m.t === 'data') console.log(`${c.dim(`${clean(from)} | `)}${clean(m.d.text)}`);
      if (m.t !== 'end') return;
      if (m.error) {
        failed = true;
        console.error(c.red(`${clean(from)}: ${clean(m.error)}`));
      }
      open.delete(m.id);
      if (!open.size) resolve();
    });
  });
  ws.terminate();
  return exitAfterOutput(failed ? 1 : 0);
}

/** an interactive stream (terminal, exec, attach) in raw mode */
async function interactive(kind: 'terminal' | 'container_exec' | 'container_attach', params: Record<string, unknown>, p = profile()) {
  const ws = new WebSocket(`${p.url.replace(/^http/, 'ws')}/ws`, { headers: { 'x-api-key': p.key, 'x-api-secret': p.secret } });
  const id = 'cli';
  const size = () => ({ cols: process.stdout.columns || 120, rows: process.stdout.rows || 32 });
  let exitCode = 0;
  await new Promise<void>((resolve) => {
    ws.on('open', () => {
      ws.send(JSON.stringify({ t: 'stream', id, kind, params: { ...params, ...size() } }));
      if (process.stdin.isTTY) process.stdin.setRawMode(true);
      process.stdin.resume();
      // attached, Ctrl-C and exit go to the container's main process: Ctrl-P Ctrl-Q (Docker's own keys) detaches
      // here, and leaves it running
      let held = '';
      const send = (data: string) => data && ws.send(JSON.stringify({ t: 'input', id, d: { data } }));
      process.stdin.on('data', (d) => {
        let data = held + d.toString('utf8');
        held = '';
        if (kind === 'container_attach') {
          const at = data.indexOf('\x10\x11');
          if (at >= 0) {
            send(data.slice(0, at));
            process.stderr.write('\r\nDetached. The container carries on.\r\n');
            resolve();
            return;
          }
          if (data.endsWith('\x10')) {
            held = '\x10';
            data = data.slice(0, -1);
          }
        }
        send(data);
      });
      process.stdout.on('resize', () => ws.send(JSON.stringify({ t: 'input', id, d: { resize: size() } })));
    });
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.t === 'data' && m.id === id && typeof m.d?.data === 'string') process.stdout.write(m.d.data);
      if (m.t === 'end' && m.id === id) {
        if (m.error) console.error(c.red(`\r\n${clean(m.error)}`));
        // the session's own exit status is the CLI's
        if (typeof m.r?.exit_code === 'number') exitCode = m.r.exit_code;
        else if (m.error) exitCode = 1;
        resolve();
      }
    });
    ws.on('error', (e) => {
      console.error(c.red(`Cannot open it: ${clean(e.message)}`));
      exitCode = 1;
      resolve();
    });
    ws.on('close', () => resolve());
  });
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  ws.close();
  return exitAfterOutput(exitCode);
}

/**
 * One command on a server with no TTY (stdin is a pipe or a file, or --no-tty): run whole by its shell ("a; b"
 * runs both), stdout to stdout and stderr to stderr as they come, and its exit status as the CLI's.
 */
async function runPlain(server: string, command: string, p = profile()): Promise<never> {
  const r = await fetch(`${p.url}/terminal/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': p.key, 'x-api-secret': p.secret },
    body: JSON.stringify({ target: { type: 'Server', params: { server } }, command, tty: false }),
  }).catch((e) => die(`Cannot reach ${p.url}: ${e.message}`));
  if (!r.ok || !r.body) {
    const text = await r.text().catch(() => '');
    let why = r.statusText;
    try {
      why = JSON.parse(text).error ?? why;
    } catch {}
    die(`ssh: ${why}`);
  }
  const dec = new TextDecoder();
  let buf = '';
  let code: number | undefined;
  const handle = (raw: string) => {
    if (!raw.trim()) return;
    const m = JSON.parse(raw) as { data?: string; stderr?: boolean; exit_code?: number; error?: string };
    if (typeof m.data === 'string') (m.stderr ? process.stderr : process.stdout).write(m.data);
    if (typeof m.exit_code === 'number') code = m.exit_code;
    if (m.error) {
      console.error(c.red(clean(m.error)));
      code = 255;
    }
  };
  for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      handle(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  }
  handle(buf);
  // the connection ended without an exit status (Core went away): as ssh does, 255
  return exitAfterOutput(code ?? 255);
}

/** Parameters that are text whatever they look like: a commit of digits, the version 1.10, the tag 1e5. */
const ALWAYS_TEXT = /(?:^|_)(?:commit|sha|version|tag|image|branch)$/i;
/**
 * A value typed as name=value: JSON where it is a list, an object, quoted text, true, false, null or a number that reads
 * the same written back; anything else is the text as typed (1.10 is no 1.1, and 12e4567 no number at all).
 */
function typed(name: string, text: string): unknown {
  if (ALWAYS_TEXT.test(name) && !/^\s*[[{"]/.test(text)) return text;
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'number' && String(v) !== text ? text : v;
  } catch {
    return text;
  }
}
const params = (rest: string[]) => {
  const o: Record<string, unknown> = {};
  for (const kv of rest) {
    const at = kv.indexOf('=');
    if (at < 0) continue;
    const k = kv.slice(0, at);
    o[k] = typed(k, kv.slice(at + 1));
  }
  return o;
};

const HELP =
  typeof __CLI_HELP__ === 'string'
    ? __CLI_HELP__
    : readFileSync(new URL(import.meta.url), 'utf8')
        .split('*/')[0]!
        .replace(/^#!.*\n\/\*\*\n?/, '')
        .replace(/^ \* ?/gm, '');

/** a key's scope from the flags: --access view|operate|manage, --resources Type:name,…, --tags a,b, --expires 30d|date */
function keyScopeFlags(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (flags.access) {
    const a = String(flags.access).toLowerCase();
    const access = ({ view: 'View', operate: 'Operate', manage: 'Manage' } as Record<string, string>)[a];
    if (!access) die('--access is view, operate or manage');
    out.access = access;
  }
  if (flags.resources) {
    out.resources = String(flags.resources)
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => {
        const at = x.indexOf(':');
        if (at <= 0) die(`--resources takes Type:name, e.g. App:web (got ${x})`);
        return { type: typeOf(x.slice(0, at)), id: x.slice(at + 1) };
      });
  }
  if (flags.tags)
    out.tags = String(flags.tags)
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
  if (flags.expires) {
    const e = String(flags.expires);
    const days = e.match(/^(\d+)d$/);
    const at = days ? Date.now() + Number(days[1]) * 86_400_000 : Date.parse(e);
    if (!Number.isFinite(at)) die('--expires takes a number of days (30d) or a date (2027-01-31)');
    out.expires = at;
  }
  return out;
}
const ACCESS_WORD: Record<string, string> = { View: 'View only', Operate: 'View and operate', Manage: 'Manage' };
const whereWords = (w: any) => {
  const n = w?.resources?.length ?? 0;
  const t = w?.tags?.length ?? 0;
  return !n && !t
    ? 'all resources'
    : [n ? `${n} resource${n === 1 ? '' : 's'}` : '', t ? `${t} tag${t === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
};

/** The API as this profile's Core describes it (/openapi.json); undefined when it cannot be asked now. */
const apiDoc = (): Promise<any> =>
  fetch(`${profile().url}/openapi.json`, { signal: AbortSignal.timeout(10_000) })
    .then((r) => (r.ok ? r.json() : undefined))
    .catch(() => undefined);

/**
 * The params a call takes, as this profile's Core describes them (/openapi.json). Undefined when it does not say: one that
 * cannot be asked now, a call it does not know, or one that takes any name. The call itself then says what is wrong.
 */
async function paramsOf(name: string): Promise<string[] | undefined> {
  type Shape = {
    $ref?: string;
    properties?: Record<string, unknown>;
    additionalProperties?: unknown;
    anyOf?: unknown;
    oneOf?: unknown;
    allOf?: unknown;
  };
  const doc = await apiDoc();
  let shape: Shape | undefined = doc?.paths?.[`/api/v1/${name}`]?.post?.requestBody?.content?.['application/json']?.schema;
  while (shape?.$ref)
    shape = shape.$ref
      .split('/')
      .slice(1)
      .reduce((o: any, k) => o?.[k], doc);
  if (!shape?.properties || shape.additionalProperties || shape.anyOf || shape.oneOf || shape.allOf) return undefined;
  return Object.keys(shape.properties);
}

/** The word at most two letters off, for a slip of the hand; none when nothing is that near. */
function closest(word: string, words: string[]): string | undefined {
  const off = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, n) => n);
    for (let y = 1; y <= a.length; y++) {
      const next = [y];
      for (let x = 1; x <= b.length; x++) next[x] = Math.min(next[x - 1]! + 1, row[x]! + 1, row[x - 1]! + (a[y - 1] === b[x - 1] ? 0 : 1));
      row = next;
    }
    return row[b.length]!;
  };
  const best = words.map((w) => ({ w, n: off(word, w) })).sort((a, b) => a.n - b.n)[0];
  return best && best.n <= Math.min(2, word.length - 1) ? best.w : undefined;
}

async function main() {
  if (unknownFlags.length && !flags.help) {
    const [bad] = unknownFlags as [string];
    const near = closest(bad.replace(/^-/, ''), [...KNOWN_FLAGS]);
    die(
      `Unknown option ${bad.startsWith('-') ? bad : `--${bad}`}.${near ? ` Did you mean --${near}?` : ''} vigil --help lists them. Nothing was done.`,
    );
  }
  const [cmd, ...rest] = args;
  if (flags.version || cmd === 'version') return console.log(typeof __CLI_VERSION__ === 'string' ? __CLI_VERSION__ : VERSION);
  if (!cmd || flags.help) return console.log(HELP);
  // --oidc (or VIGIL_OIDC=1): this command signs in with the CI job's own identity, kept in memory for its length
  if (
    wantsOidc() &&
    cmd !== 'login' &&
    !['validate', 'schema', 'profiles', 'decrypt-backup', 'reset-password', 'reset-two-step', 'enable-password-sign-in'].includes(cmd)
  ) {
    const url =
      ((flags.url as string) || process.env.VIGIL_URL || '').replace(/\/+$/, '') || die("--oidc needs Vigil's address: --url or VIGIL_URL");
    await signInWithOidc(url);
  }
  switch (cmd) {
    case 'login': {
      const url = (rest[0] ?? (flags.url as string) ?? process.env.VIGIL_URL ?? '').replace(/\/+$/, '') || die('Usage: vigil login <url>');
      if (!/^https?:\/\/[^/]/i.test(url))
        die(`${url} is no address: write it with https:// (or http:// on this machine), as in https://${url.replace(/^.*?:\/\//, '')}`);
      // in CI: the job's own identity for a credential that lasts 15 minutes, kept in the profile (a file only you read)
      if (flags.oidc) {
        const cred = await signInWithOidc(url);
        const cfg = readConfig();
        const name = (flags.profile as string) || 'default';
        cfg.profiles[name] = { url, key: '', secret: '', token: cred.token, token_expires: cred.expires_at, rule: cred.rule, user: 'CI' };
        cfg.default ??= name;
        saveConfig(cfg);
        console.log(
          `Signed in with the job's identity under the CI trust rule ${c.bold(clean(cred.rule))}: ${cred.access === 'View' ? 'View' : 'View and operate'} on ${cred.apps.length ? cred.apps.map(clean).join(', ') : 'no app yet'}, until ${new Date(cred.expires_at).toLocaleTimeString()}. Profile "${name}" saved to ${CONFIG}.`,
        );
        return;
      }
      // a password over plain http is readable by anyone on the way, except to this machine itself
      if (/^http:\/\//i.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url) && !flags.insecure) {
        die(
          `${url} is plain http: your password would cross the network unencrypted. Use https, or pass --insecure if this network is yours.`,
        );
      }
      // asked before anything is typed: an address nobody answers at is said now, not after a password
      const reach = (path: string, init?: RequestInit) =>
        fetch(`${url}${path}`, init).catch((e: Error & { cause?: Error }) => die(`Cannot reach ${url}: ${e.cause?.message || e.message}`));
      await reach('/health');
      // with an API key (the way for accounts with a second factor): check it and save it, no password asked
      if (flags.key || flags.secret) {
        if (!flags.key || !flags.secret) die('Give both --key and --secret');
        const kp = { url, key: String(flags.key), secret: String(flags.secret) };
        const me = await reach('/auth/me', { headers: { 'x-api-key': kp.key, 'x-api-secret': kp.secret } })
          .then((x) => x.json() as Promise<any>)
          .catch(() => null);
        if (!me?.user) die('That key and secret were not accepted');
        const cfg = readConfig();
        const name = (flags.profile as string) || 'default';
        cfg.profiles[name] = { ...kp, user: me.user.username };
        cfg.default ??= name;
        saveConfig(cfg);
        console.log(`Signed in as ${c.bold(me.user.username)} with an API key. Profile "${name}" saved to ${CONFIG}.`);
        return;
      }
      const username = await askLine('Username: ', process.stdout);
      const password = username ? await readHidden('Password: ', process.stdout) : '';
      if (!username || !password)
        die(
          `No ${username ? 'password' : 'username'} given. Where nobody can type (a script, a CI step), sign in with --key and --secret, or --oidc.`,
        );
      const r = await reach('/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const body: any = await r.json();
      if (!r.ok) die(body.error ?? 'Sign-in failed');
      if (body.second_factor)
        die(
          'This account uses a second factor: make an API key in Vigil (the account menu › Your account › API keys) and run vigil login with --key and --secret.',
        );
      const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
      const k = await reach('/api/v1/CreateApiKey', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ name: `vigil CLI on ${process.env.HOSTNAME ?? 'this machine'}`, ...keyScopeFlags() }),
      }).then((x) => x.json() as Promise<any>);
      if (!k?.key) die(k?.error ?? 'The key was not made');
      const cfg = readConfig();
      const name = (flags.profile as string) || 'default';
      cfg.profiles[name] = { url, key: k.key, secret: k.secret, user: username };
      cfg.default ??= name;
      saveConfig(cfg);
      console.log(`Signed in as ${c.bold(username)}. Profile "${name}" saved to ${CONFIG}.`);
      return;
    }
    case 'key':
    case 'keys': {
      const sub = rest[0] ?? 'ls';
      if (sub === 'make' || sub === 'new') {
        const name =
          rest[1] ??
          die('Usage: vigil key make <name> [--access view|operate|manage] [--resources Type:name,…] [--tags a,b] [--expires 30d]');
        const k = await api<any>('CreateApiKey', { name, ...keyScopeFlags() });
        if (asJson()) return console.log(JSON.stringify(k, null, 2));
        console.log(`Made ${c.bold(name)}: ${ACCESS_WORD[k.access] ?? k.access} on ${whereWords(k.where)}.`);
        console.log(`Key     ${k.key}\nSecret  ${k.secret}\n${c.dim('The secret is shown only now.')}`);
        return;
      }
      if (sub === 'revoke' || sub === 'rm') {
        await api('DeleteApiKey', { key: rest[1] ?? die('Usage: vigil key revoke <key>') });
        return console.log('Revoked.');
      }
      const keys = await api<any[]>('ListApiKeys', {});
      if (asJson()) return console.log(JSON.stringify(keys, null, 2));
      if (!keys.length) return console.log(c.dim('No keys.'));
      table([
        ['NAME', 'KEY', 'ACCESS', 'WHERE', 'ENDS', 'USED'],
        ...keys.map((k) => [
          clean(k.name),
          k.key,
          ACCESS_WORD[k.access] ?? k.access,
          whereWords(k.where),
          k.expires ? new Date(k.expires).toLocaleDateString() : 'never',
          k.last_used_at ? new Date(k.last_used_at).toLocaleString() : 'never',
        ]),
      ]);
      return;
    }
    case 'profiles': {
      const cfg = readConfig();
      table([
        ['', 'PROFILE', 'URL', 'USER'],
        ...Object.entries(cfg.profiles).map(([n, p]) => [cfg.default === n ? '*' : '', n, p.url, p.user ?? '']),
      ]);
      return;
    }
    case 'ls':
    case 'list':
      return listResources(rest[0]);
    case 'get': {
      const t = typeOf(rest[0]);
      const name = rest[1] ?? die('Usage: vigil get <type> <name>');
      return console.log(JSON.stringify(await api(`Get${t}`, { [resourceKey(t)]: name }), null, 2));
    }
    case 'run':
    case 'x': {
      const name = rest[0] ?? die('Usage: vigil run <Execution> [target] [key=value…]');
      const p = params(rest.slice(1));
      const target = rest[1] && !rest[1].includes('=') ? rest[1] : undefined;
      const stray = rest.slice(target ? 2 : 1).find((x) => !x.includes('='));
      if (stray !== undefined) die(`"${stray}" is no parameter: write it as name=value. Nothing was run.`);
      if (!Object.hasOwn(EXECUTIONS, name)) {
        // a read or a write would be done, and then waited for as the run it is not
        const kind = (await apiDoc())?.paths?.[`/api/v1/${name}`]?.post?.tags?.[0];
        if (kind === 'read' || kind === 'write') die(`${name} is a ${kind}, not an execution: vigil ${kind} ${name} … Nothing was run.`);
        if (kind !== 'execute') die(`Unknown execution ${name}. See /api in Vigil for the list. Nothing was run.`);
      }
      // Core passes over a param it does not know, so a slip of the hand would run the rest without it
      const takes = Object.keys(p).length ? await paramsOf(name) : undefined;
      const slip = takes && Object.keys(p).find((k) => !takes.includes(k));
      if (takes && slip !== undefined) {
        const near = closest(slip, takes);
        die(`${name} takes no "${slip}".${near ? ` Did you mean ${near}?` : ''} It takes ${takes.join(', ')}. Nothing was run.`);
      }
      if (target) {
        // the param that names the target is the execution's own (Core reads the same list): RunBuild takes a build,
        // RotateServerKeys a server
        const meta = (EXECUTIONS as Record<string, ExecutionMeta>)[name];
        if (!meta) die(`Unknown execution ${name}. See /api in Vigil for the list.`);
        if (!meta.key) die(`${name} takes no target`);
        p[meta.key] = target;
      }
      // an execution that asks whoever runs it to confirm it is them (EXECUTIONS `proof`): the proof goes with the call.
      // A code is safe to type on the command line (it is good once, for half a minute); a password is not (shell
      // history, the process list), so it is read from standard input and never taken as an argument here
      if ((EXECUTIONS as Record<string, ExecutionMeta>)[name]?.proof) {
        if (p.password !== undefined)
          die(`Give the password on standard input (--password-stdin), never as password=… on the command line`);
        if (typeof flags.code === 'string' && flags.code) p.code = flags.code;
        else if (flags['password-stdin'])
          p.password = process.stdin.isTTY ? await readHidden('Your password: ') : (await readAllStdin()).replace(/\r?\n$/, '');
        else if (p.code === undefined)
          die(
            `${name} asks you to confirm it is you. Add --code <a code from your authenticator>, or --password-stdin (your password on standard input).`,
          );
      }
      const u = await api(name, p);
      return settle(u, { title: target ? `${name} ${target}` : name, operation: name });
    }
    case 'workflow':
    case 'workflows':
    case 'wf': {
      const sub = rest[0] ?? 'ls';
      if (sub === 'ls' || sub === 'list') {
        const items = await api<any[]>('ListWorkflows', {});
        if (asJson()) return console.log(JSON.stringify(items, null, 2));
        if (!items.length) return console.log(c.dim('No workflows.'));
        table([
          ['NAME', 'STATE', 'STEPS', 'NEXT RUN'],
          ...items.map((r) => [
            clean(r.name),
            stateWord(clean(r.state)),
            String(r.info.steps ?? 0),
            r.info.next_run ? new Date(r.info.next_run).toLocaleString() : '-',
          ]),
        ]);
        return;
      }
      if (sub === 'run') {
        const pattern = typeof flags.pattern === 'string' && flags.pattern ? flags.pattern : undefined;
        const name = pattern ? undefined : (rest[1] ?? die('Usage: vigil workflow run <name> [input=value…] (or --pattern <names>)'));
        const given = rest.slice(pattern ? 1 : 2);
        const stray = given.find((x) => !x.includes('='));
        if (stray !== undefined) die(`"${stray}" is no input: write it as name=value. Nothing was run.`);
        const inputs = params(given);
        const u = await api('RunWorkflow', {
          ...(pattern ? { pattern } : { workflow: name }),
          ...(Object.keys(inputs).length ? { inputs } : {}),
        });
        return settle(u, { title: pattern ? `Run workflows ${pattern}` : `Run ${name}`, operation: 'RunWorkflow' });
      }
      if (sub === 'cancel') {
        const name = rest[1] ?? die('Usage: vigil workflow cancel <name> [--run <id>]');
        const run = typeof flags.run === 'string' && flags.run ? flags.run : undefined;
        const u = await api('CancelWorkflowRun', { workflow: name, ...(run ? { run } : {}) });
        return settle(u, { title: `Cancel ${name}`, operation: 'CancelWorkflowRun' });
      }
      if (sub === 'schedules') {
        const items = await api<any[]>('ListSchedules', rest[1] ? { workflow: rest[1] } : {});
        if (asJson()) return console.log(JSON.stringify(items, null, 2));
        if (!items.length) return console.log(c.dim('No schedules.'));
        table([
          ['WORKFLOW', 'SCHEDULE', 'ZONE', 'NEXT RUN'],
          ...items.map((x) => [
            clean(x.name),
            clean(x.enabled ? x.schedule : `${x.schedule} (paused)`),
            clean(x.timezone),
            x.next_run ? new Date(x.next_run).toLocaleString() : '-',
          ]),
        ]);
        return;
      }
      return die(`Unknown: vigil workflow ${sub}. One of: ls, run, cancel, schedules`);
    }
    case 'app':
    case 'apps': {
      const [verb = 'ls', ...args] = rest;
      return appCommand(verb, args);
    }
    case 'ssh': {
      const server = rest[0] ?? die('Usage: vigil ssh <server> [command]');
      const remote = [...rest.slice(1), ...command].join(' ');
      // a command from a script or a pipe runs with no TTY (and so does one with --no-tty)
      if (remote.trim() && (!process.stdin.isTTY || flags['no-tty'])) return runPlain(server, remote);
      const terminal = `cli-${process.pid}`;
      await api('CreateTerminal', {
        server,
        name: terminal,
        target: { type: 'Server', params: { server } },
        command: remote || undefined,
        recreate: 'Always',
      });
      return interactive('terminal', { server, terminal });
    }
    case 'exec': {
      const [server, container, shell] = rest;
      if (!server || !container) die('Usage: vigil exec <server> <container> [shell]');
      return interactive('container_exec', { server, container, shell: shell ?? 'sh' });
    }
    case 'attach': {
      const [server, container] = rest;
      if (!server || !container) die('Usage: vigil attach <server> <container>');
      if (process.stdin.isTTY) process.stderr.write(c.dim(`Attached to ${container}. Ctrl-P Ctrl-Q detaches.\r\n`));
      return interactive('container_attach', { server, container });
    }
    case 'activity': {
      const list = await api<any[]>('ListActivity', { limit: Number(flags.n ?? 20) });
      if (asJson()) return console.log(JSON.stringify(list, null, 2));
      table([
        ['WHEN', 'OPERATION', 'TARGET', 'BY', 'RESULT'],
        ...list.map((u) => [
          new Date(u.start_ts).toLocaleString(),
          u.operation,
          u.target_name ?? u.target.type,
          u.operator_name ?? u.operator,
          u.status !== 'Complete' ? 'running' : u.success ? 'ok' : c.red('failed'),
        ]),
      ]);
      return;
    }
    case 'export': {
      // with secrets as they are when this key may see them (--masked: never ask)
      if (!flags.masked) await unlockSecrets({ required: false });
      const split = typeof flags.split === 'string' && flags.split ? flags.split : '';
      const r = await api<{ yaml: string; files?: { path: string; contents: string }[] }>('ExportAllResources', {
        include_secrets: true,
        manage_user_groups: true,
        layout: split ? 'files' : 'one',
      });
      if (!split) return process.stdout.write(r.yaml);
      const { resolve: resolvePath, dirname, sep } = await import('node:path');
      const base = resolvePath(split);
      for (const f of r.files ?? []) {
        // a path from Core lands inside the folder asked for, never beside it
        const out = resolvePath(base, f.path);
        if (!out.startsWith(base + sep)) die(`${f.path} is outside ${split}`);
        // an export holds what the key may read (plain values, an environment written out in a compose
        // file): the files are this user's alone, as `vigil secrets export -o` writes its own
        mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
        writeFileSync(out, f.contents, { mode: 0o600 });
        chmodSync(out, 0o600);
      }
      console.error(`Wrote ${(r.files ?? []).length} files under ${split}`);
      return;
    }
    case 'validate': {
      const { collectFiles, githubAnnotation, validate } = await import('./sync.ts');
      const { problemText } = await import('@vigil/shared/sync-format');
      const { files, walked, missing } = collectFiles(rest.length ? rest : [existsSync('vigil') ? 'vigil' : '.']);
      for (const m of missing) die(`${m}: no such file or folder`);
      const r = validate(files, walked);
      const errors = r.problems.filter((p) => p.level === 'error').length;
      if (asJson())
        console.log(
          JSON.stringify(
            { files: r.files, declares: r.declares, problems: r.problems.map((p) => ({ ...p, text: problemText(p) })) },
            null,
            2,
          ),
        );
      else if (outputMode() === 'github') for (const p of r.problems) console.log(githubAnnotation(p));
      else
        for (const p of r.problems) console.log(`${p.level === 'error' ? c.red('error') : c.amber('warning')}  ${clean(problemText(p))}`);
      if (!asJson())
        console.error(
          errors
            ? c.red(`${errors} error${errors === 1 ? '' : 's'} in ${r.files} file${r.files === 1 ? '' : 's'}`)
            : `${r.files} file${r.files === 1 ? '' : 's'}, ${r.declares} declared, no errors`,
        );
      process.exitCode = errors ? 1 : 0;
      return;
    }
    case 'plan': {
      const sync =
        typeof flags.blueprint === 'string' && flags.blueprint ? flags.blueprint : die('Usage: vigil plan [paths…] --blueprint <name>');
      const { collectFiles, githubAnnotation, planMarkdown, planText } = await import('./sync.ts');
      const { files, missing } = collectFiles(rest.length ? rest : [existsSync('vigil') ? 'vigil' : '.']);
      for (const m of missing) die(`${m}: no such file or folder`);
      const r = await api<import('./sync.ts').PlanAnswer>('PlanBlueprintFiles', { blueprint: sync, files });
      if (asJson()) console.log(JSON.stringify(r, null, 2));
      else if (outputMode() === 'github') {
        for (const p of r.problems) console.log(githubAnnotation(p));
        // the job summary: the plan as Markdown
        if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${planMarkdown(r)}\n`, { flag: 'a' });
      } else console.log(clean(planText(r)));
      if (typeof flags['markdown-file'] === 'string' && flags['markdown-file']) writeFileSync(flags['markdown-file'], planMarkdown(r));
      process.exitCode = !r.ok ? 1 : r.changes ? 2 : 0;
      return;
    }
    case 'apply': {
      const sync =
        typeof flags.blueprint === 'string' && flags.blueprint
          ? flags.blueprint
          : die('Usage: vigil apply --blueprint <name> [--ref <commit>]');
      const ref = typeof flags.ref === 'string' && flags.ref ? flags.ref : '';
      if (ref && !/^[0-9a-f]{7,64}$/i.test(ref)) die('--ref takes a commit hash (7 to 64 hex digits)');
      const u = await api('ApplyBlueprint', { blueprint: sync, ...(ref ? { ref: { kind: 'commit', name: ref } } : {}) });
      return settle(u, { title: `Blueprint ${sync}${ref ? ` at ${ref.slice(0, 8)}` : ''}`, operation: 'ApplyBlueprint' });
    }
    case 'schema': {
      const { vigilSchema } = await import('@vigil/shared/vigil-schema');
      return console.log(JSON.stringify(vigilSchema(), null, 2));
    }
    case 'approvals':
    case 'approval': {
      const { approvalsCommand } = await import('./approvals.ts');
      await approvalsCommand(rest, {
        api,
        die,
        table,
        flags,
        json: asJson(),
        dim: c.dim,
        amber: c.amber,
        bold: c.bold,
        url: profile().url,
      });
      return;
    }
    case 'import': {
      const { importCommand } = await import('./importer.ts');
      const p = await fresh(profile());
      await importCommand(rest, {
        // a refusal keeps its code and params (a certificate's fingerprint), so the command can say what to do
        api: async <T>(name: string, params = {}) => {
          const reply = await request(name, params, p.url, authHeaders(p));
          if (!reply.ok) throw Object.assign(new Error(reply.error), { code: reply.code, params: reply.params });
          return reply.data as T;
        },
        follow: async (run, title) => (await guardLog(title, () => waitRun(run.id, {}, p))).u,
        die,
        readHidden,
        // no terminal to answer (stdin closed): no
        ask: async (q) => /^y(es)?$/i.test(await askLine(q)),
        flags,
        json: asJson(),
        dim: c.dim,
        amber: c.amber,
        bold: c.bold,
      });
      return;
    }
    case 'secrets':
    case 'secret': {
      const { secretsCommand } = await import('./secrets.ts');
      const p = profile();
      await secretsCommand(rest, {
        call: async <T>(name: string, body = {}) => {
          const reply = await request(name, body, p.url, { 'x-api-key': p.key, 'x-api-secret': p.secret }).catch((e) =>
            die(`Cannot reach ${p.url}: ${e.message}`),
          );
          return reply.ok ? { ok: true, status: reply.status, data: reply.data as T } : reply;
        },
        die,
        readHidden,
        unlock: () => unlockSecrets({ required: true }),
        table,
        flags,
        asSecret,
        json: asJson(),
        command,
        dim: c.dim,
        amber: c.amber,
      });
      return;
    }
    case 'unlock-secrets': {
      await unlockSecrets({ required: true });
      return;
    }
    case 'rotate-vault-key': {
      // the same proof as seeing secrets, once a secrets password is set
      const st = await api<{ password_set: boolean }>('GetSecretsStatus');
      if (st.password_set) await unlockSecrets({ required: true });
      const k = await api<{ key_id: string; from_env: boolean; old_key_ids: string[] }>('GetVaultKeyStatus');
      if (k.from_env) die('The vault key comes from VIGIL_VAULT_KEY: Core cannot rotate it (see the README, Vault key).');
      if (!flags.yes) {
        if (!process.stdin.isTTY) die('Rotating the vault key asks first: run it in a terminal, or pass --yes.');
        process.stderr.write(
          `Core makes a new vault key and seals every secret again with it. The key ${k.key_id} is kept in keys/old/ for backups made before now.\n`,
        );
        if ((await askLine('Rotate the vault key? Type "rotate": ')) !== 'rotate') die('Not rotated.');
      }
      const r = await api<{ key_id: string; old_key_id: string; resealed: number; unopened: number; run_id: string }>('RotateVaultKey', {});
      if (asJson()) return console.log(JSON.stringify(r, null, 2));
      console.log(`New vault key ${r.key_id}: ${r.resealed} value${r.resealed === 1 ? '' : 's'} sealed again with it.`);
      if (r.unopened)
        console.log(
          c.amber(
            `${r.unopened} did not open with any key Core has and stayed as they were: enter them again (the run ${r.run_id} names them).`,
          ),
        );
      console.log(
        `Backups made before now need the old key ${r.old_key_id}: it stays in keys/old/${r.old_key_id}.key on Core's host. Back up keys/ with the database.`,
      );
      return;
    }
    case 'lock-secrets': {
      await api('LockSecrets', {});
      console.log('Secrets are masked again for this key.');
      return;
    }
    case 'backup-files': {
      const [server, backup, folder = ''] = rest;
      if (!server || !backup) die('Usage: vigil backup-files <server> <backup> [folder]');
      const r = await api<{ entries: { name: string; kind: string; size: number; count?: number }[]; total: number; encrypted: boolean }>(
        'ListVolumeBackupFiles',
        { server, backup, path: folder },
      );
      if (asJson()) return console.log(JSON.stringify(r, null, 2));
      if (!r.entries.length) return console.log(c.dim(`Nothing in ${folder || 'the top'} of this backup.`));
      table([
        ['NAME', 'KIND', 'SIZE'],
        ...r.entries.map((e) => [
          clean(e.kind === 'dir' ? `${e.name}/` : e.name),
          e.kind,
          e.kind === 'dir' ? `${e.count ?? 0} inside` : e.kind === 'file' ? `${e.size}` : '',
        ]),
      ]);
      return console.log(c.dim(`${r.total} entries in the backup${r.encrypted ? ' (encrypted)' : ''}`));
    }
    case 'restore-files': {
      const [server, backup, ...paths] = rest;
      if (!server || !backup || !paths.length)
        die('Usage: vigil restore-files <server> <backup> <path…> [--into <folder>] [--target <volume>] [--yes]');
      const into = typeof flags.into === 'string' ? flags.into : '';
      const target = typeof flags.target === 'string' ? flags.target : undefined;
      const plan = await api<{
        files: number;
        dirs: number;
        bytes: number;
        existing: string[];
        existing_count: number;
        links_in_the_way: string[];
      }>('PlanVolumeBackupFiles', { server, backup, paths, into, target });
      if (plan.links_in_the_way.length)
        die(
          `${plan.links_in_the_way.slice(0, 5).join(', ')} in the volume ${plan.links_in_the_way.length === 1 ? 'is a link or not a folder' : 'are links or not folders'}: nothing is restored through them. Use --into <a new folder>.`,
        );
      if (plan.existing_count && !flags.yes)
        die(
          `${plan.existing_count} ${plan.existing_count === 1 ? 'file is' : 'files are'} already there (${plan.existing.slice(0, 5).join(', ')}${plan.existing_count > 5 ? ', …' : ''}). Pass --yes to replace ${plan.existing_count === 1 ? 'it' : 'them'}, or --into <folder> to restore beside ${plan.existing_count === 1 ? 'it' : 'them'}.`,
        );
      const u = await api('RestoreVolumeFiles', { server, backup, paths, into, target, overwrite: !!flags.yes });
      return settle(u, { title: `Restore files on ${server}`, operation: 'RestoreVolumeFiles' });
    }
    case 'decrypt-backup': {
      // on this machine, with the key file: no Core, no network
      const file = rest[0] ?? die('Usage: vigil decrypt-backup <file.vgb> --key-file <key file> [-o out]');
      const keyFile =
        typeof flags['key-file'] === 'string' && flags['key-file']
          ? flags['key-file']
          : die(
              'Name the backup key file: --key-file vigil-backup-key-….txt (Settings, Backups gives it once; Core keeps it in keys/backup.key and keys/old/)',
            );
      const { DecryptStream, parseBackupKey, withKeys } = await import('@vigil/shared/node/backup-crypt');
      const keyText = (() => {
        try {
          return readFileSync(keyFile, 'utf8');
        } catch (e) {
          return die(`The key file cannot be read: ${(e as Error).message}`);
        }
      })();
      const key = parseBackupKey(keyText) ?? die(`${keyFile} is not a Vigil backup key`);
      const out = typeof flags.o === 'string' && flags.o ? flags.o : '';
      if (!out && process.stdout.isTTY) die('Say where to write it (-o vigil.db, or -o data.tar.gz), or send it to a pipe');
      const { createReadStream, createWriteStream, renameSync, rmSync } = await import('node:fs');
      const { pipeline } = await import('node:stream/promises');
      const tmp = out ? `${out}.part` : '';
      try {
        await pipeline(
          createReadStream(file),
          new DecryptStream(withKeys([key])),
          out ? createWriteStream(tmp, { mode: 0o600, flags: 'wx' }) : process.stdout,
        );
        if (out) renameSync(tmp, out);
      } catch (e) {
        if (tmp) rmSync(tmp, { force: true });
        die((e as Error).message);
      }
      if (out) process.stderr.write(`Wrote ${out}\n`);
      return;
    }
    case 'read':
    case 'write': {
      const name = rest[0] ?? die(`Usage: vigil ${cmd} <Name> [json]`);
      const stray = rest.slice(2).find((x) => !/^\w+=/.test(x));
      let body: object;
      if (rest[1] === undefined || /^\w+=/.test(rest[1])) body = params(rest.slice(1));
      else
        try {
          body = JSON.parse(rest[1]) as object;
        } catch (e) {
          die(`The parameters are not JSON (${(e as Error).message}). Write them as '{"app": "web"}' or as app=web. Nothing was sent.`);
        }
      if (stray !== undefined) die(`"${stray}" is no parameter: write it as name=value. Nothing was sent.`);
      return console.log(JSON.stringify(await api(name, body), null, 2));
    }
    case 'mcp': {
      const { mcpProxy } = await import('./mcp.ts');
      await mcpProxy(profile());
      return;
    }
    case 'reset-password': {
      // Core's own command, on this host, against the data dir: it needs Core installed here (the repository or the image)
      const main = fileURLToPath(new URL('../../core/src/main.ts', import.meta.url));
      if (!existsSync(main))
        die('Core is not installed beside this CLI. Run it where Core runs: node packages/core/src/main.ts reset-password <username>');
      const pass = [
        ...rest,
        ...(flags.admin ? ['--admin'] : []),
        ...(flags.stdin ? ['--stdin'] : []),
        ...(flags['revoke-keys'] ? ['--revoke-keys'] : []),
        ...(flags['clear-admin-networks'] ? ['--clear-admin-networks'] : []),
        ...(typeof flags['data-dir'] === 'string' ? ['--data-dir', flags['data-dir']] : []),
      ];
      const { spawnSync } = await import('node:child_process');
      const r = spawnSync(process.execPath, [main, 'reset-password', ...pass], { stdio: 'inherit' });
      process.exitCode = r.status ?? 1;
      return;
    }
    case 'reset-two-step': {
      // Core's own command, on this host, against the data dir (as reset-password)
      const main = fileURLToPath(new URL('../../core/src/main.ts', import.meta.url));
      if (!existsSync(main))
        die('Core is not installed beside this CLI. Run it where Core runs: node packages/core/src/main.ts reset-two-step <username>');
      const { spawnSync } = await import('node:child_process');
      const r = spawnSync(
        process.execPath,
        [main, 'reset-two-step', ...rest, ...(typeof flags['data-dir'] === 'string' ? ['--data-dir', flags['data-dir']] : [])],
        { stdio: 'inherit' },
      );
      process.exitCode = r.status ?? 1;
      return;
    }
    case 'enable-password-sign-in': {
      // Core's own command, on this host, against the data dir (as reset-password)
      const main = fileURLToPath(new URL('../../core/src/main.ts', import.meta.url));
      if (!existsSync(main))
        die('Core is not installed beside this CLI. Run it where Core runs: node packages/core/src/main.ts enable-password-sign-in');
      const { spawnSync } = await import('node:child_process');
      const r = spawnSync(
        process.execPath,
        [main, 'enable-password-sign-in', ...(typeof flags['data-dir'] === 'string' ? ['--data-dir', flags['data-dir']] : [])],
        { stdio: 'inherit' },
      );
      process.exitCode = r.status ?? 1;
      return;
    }
    default:
      die(`Unknown command ${cmd}. vigil --help lists them.`);
  }
}

await main();
