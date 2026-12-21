/**
 * A fake GitHub for the GitHub App's tests and its e2e check, on 127.0.0.1, shaped like a GitHub Enterprise Server
 * (the web at its root, the API under /api/v3) so Core reaches it through VIGIL_GITHUB_URL and VIGIL_GITHUB_API_URL:
 *
 *   web   POST /settings/apps/new, POST /organizations/:org/settings/apps/new   (the manifest form; redirects back
 *         with a code), GET /apps/:slug/installations/new (installs on `installAs`, redirects to the setup URL)
 *   API   POST /app-manifests/:code/conversions, GET /app, GET /app/installations[/:id],
 *         POST /app/installations/:id/access_tokens, GET /installation/repositories, POST /repos/:o/:r/statuses/:sha
 *   git   smart HTTP over `git http-backend` at /:owner/:repo.git, only with a live installation token for that
 *         repository (Basic x-access-token:<token>)
 *
 *   OIDC  the Actions token service at /_services/token: GET /_services/token/.well-known/jwks (its signing keys),
 *         `mintOidc(claims)` (a job's ID token, signed as GitHub signs one), `rotateOidcKey()`, and
 *         GET /_actions/idtoken?audience=… (what a runner asks with ACTIONS_ID_TOKEN_REQUEST_URL and _TOKEN)
 *   API   GET /repos/:o/:r (its id and its owner's), and Actions secrets of a repository and of one of its
 *         environments: GET …/secrets/public-key, GET …/secrets, GET|PUT|DELETE …/secrets/:name. A value arrives as a
 *         sealed box to the repository's key; `secretValue()` opens it, as only GitHub can.
 *   API   GET /repos/:o/:r/git/matching-refs/(heads|tags) (each ref of the bare repository, with its object) and
 *         GET /repos/:o/:r/releases (the ones `release()` published, newest first), with a token that covers it and
 *         Contents: read: what Check for new commits reads
 *
 * Every JWT is checked like GitHub does (RS256 with the app's key, iss the app id, at most 10 minutes), and every
 * token it hands out is kept so a test can look for it where it must never be. Nothing here touches the real GitHub.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { createHmac, createPublicKey, generateKeyPairSync, randomBytes, randomInt, randomUUID, verify, type KeyObject } from 'node:crypto';
import { exportJWK, SignJWT, type JWK } from 'jose';
import { openSealedBox, sealedBoxKeyPair } from '@vigil/shared/node/sealed-box';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

export interface FakeApp {
  id: number;
  slug: string;
  name: string;
  owner: { login: string; type: 'User' | 'Organization' };
  pem: string;
  publicKey: string;
  webhook_secret: string;
  client_id: string;
  client_secret: string;
  manifest: any;
}
export interface FakeInstallation {
  id: number;
  app_id: number;
  account: string;
  type: 'User' | 'Organization';
  selection: 'all' | 'selected';
  repos: string[];
  suspended: boolean;
  permissions: Record<string, string>;
}
interface Token {
  token: string;
  installation: number;
  repos?: string[];
  permissions: Record<string, string>;
  expires: number;
}

const b64uJson = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
const alnum = (n: number) => {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: n }, () => abc[randomInt(abc.length)]).join('');
};

export class FakeGithub {
  server!: Server;
  base = '';
  api = '';
  host = '';
  root = mkdtempSync(join(tmpdir(), 'ghapp-fake-'));
  apps: FakeApp[] = [];
  codes = new Map<string, number>();
  installations: FakeInstallation[] = [];
  tokens: Token[] = [];
  /** how long new installation tokens live, in seconds */
  tokenTtl = 3600;
  tokenCalls = 0;
  /** every API request, as "METHOD /path" (under /api/v3) */
  apiCalls: string[] = [];
  jwtChecks = 0;
  /** JWTs refused, with why */
  jwtRefusals: string[] = [];
  statuses: { repo: string; sha: string; state: string; context: string; target_url: string; description: string }[] = [];
  /** who cloned or fetched, by token (never anonymous: unauthenticated git requests get 401) */
  gitAccess: { repo: string; token: string }[] = [];
  /** the account the next install from the web page goes to */
  installAs: { account: string; type: 'User' | 'Organization'; selection: 'all' | 'selected'; repos?: string[] } = {
    account: 'acme',
    type: 'Organization',
    selection: 'all',
  };
  private nextId = 4100;

  // ---------------------------------------------------------------- OIDC: the Actions token service
  /** the signing keys, the newest last; `mintOidc` signs with the newest unless told a kid */
  oidcKeys: { kid: string; privateKey: KeyObject; jwk: JWK }[] = [];
  /** how many times the keys were asked for */
  jwksCalls = 0;
  /** set: the keys' address answers a redirect to this address instead (a test of "never followed") */
  jwksRedirect = '';
  /** set: the keys' address answers this many bytes of padding (a test of the size limit) */
  jwksPadding = 0;
  /** what a runner's token request is answered with: the claims of the job that asks, by its runtime token */
  runners = new Map<string, Record<string, unknown>>();
  idTokenCalls: { audience: string }[] = [];
  private nextJti = 1;
  get issuer() {
    return `${this.base}/_services/token`;
  }
  async rotateOidcKey(kid = `key-${this.oidcKeys.length + 1}`, o: { keep?: boolean } = {}) {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
    if (!o.keep) this.oidcKeys = [];
    this.oidcKeys.push({ kid, privateKey, jwk });
    return jwk;
  }
  /** a repository's id and its owner's id: kept when it is renamed or moved, new when it is made again */
  repoIds = new Map<string, { id: number; owner_id: number }>();
  idsOf(full: string) {
    const k = full.toLowerCase();
    if (!this.repoIds.has(k))
      this.repoIds.set(k, {
        id: 700_000 + this.repoIds.size * 7 + 1,
        owner_id: 9_000 + [...full.split('/')[0]!].reduce((n, c) => n + c.charCodeAt(0), 0),
      });
    return this.repoIds.get(k)!;
  }
  /** The repository under another name (renamed, or moved to another owner): its id stays, its owner's when it only changed its name. */
  renameRepo(from: string, to: string) {
    const ids = this.idsOf(from);
    this.repoIds.delete(from.toLowerCase());
    this.repoIds.set(
      to.toLowerCase(),
      from.split('/')[0]!.toLowerCase() === to.split('/')[0]!.toLowerCase()
        ? ids
        : { id: ids.id, owner_id: this.idsOf(`${to.split('/')[0]}/x`).owner_id },
    );
  }
  /** The claims GitHub puts in a job's ID token, for a job of `repo`. */
  jobClaims(
    repo: string,
    o: { ref?: string; environment?: string; workflow?: string; event?: string; run_id?: string; actor?: string; sha?: string } = {},
  ): Record<string, unknown> {
    const ids = this.idsOf(repo);
    const ref = o.ref ?? 'refs/heads/main';
    return {
      sub: `repo:${repo}:${o.environment ? `environment:${o.environment}` : `ref:${ref}`}`,
      repository: repo,
      repository_id: String(ids.id),
      repository_owner: repo.split('/')[0],
      repository_owner_id: String(ids.owner_id),
      ref,
      ref_type: ref.startsWith('refs/tags/') ? 'tag' : 'branch',
      ...(o.environment ? { environment: o.environment } : {}),
      job_workflow_ref: `${repo}/.github/workflows/${o.workflow ?? 'deploy.yml'}@${ref}`,
      workflow: 'deploy',
      event_name: o.event ?? 'push',
      runner_environment: 'github-hosted',
      run_id: o.run_id ?? String(4000 + this.nextJti),
      run_attempt: '1',
      actor: o.actor ?? 'octocat',
      sha: o.sha ?? 'a'.repeat(40),
    };
  }
  /**
   * A job's ID token. `o` bends it for the tests: another issuer or audience, times of its own, a chosen jti, a kid,
   * another key to sign with, another algorithm.
   */
  async mintOidc(
    claims: Record<string, unknown>,
    o: {
      audience?: string | string[];
      issuer?: string;
      iat?: number;
      exp?: number;
      nbf?: number;
      jti?: string;
      kid?: string;
      key?: KeyObject;
      noJti?: boolean;
    } = {},
  ) {
    if (!this.oidcKeys.length) await this.rotateOidcKey();
    const k = this.oidcKeys.find((x) => x.kid === o.kid) ?? this.oidcKeys[this.oidcKeys.length - 1]!;
    const now = Math.floor(Date.now() / 1000);
    const jwt = new SignJWT({ ...claims, ...(o.noJti ? {} : { jti: o.jti ?? `jti-${this.nextJti++}-${randomBytes(6).toString('hex')}` }) })
      .setProtectedHeader({ alg: 'RS256', kid: o.kid ?? k.kid, typ: 'JWT' })
      .setIssuer(o.issuer ?? this.issuer)
      .setIssuedAt(o.iat ?? now)
      .setExpirationTime(o.exp ?? (o.iat ?? now) + 300);
    if (o.audience !== undefined) jwt.setAudience(o.audience);
    if (o.nbf !== undefined) jwt.setNotBefore(o.nbf);
    return jwt.sign(o.key ?? k.privateKey);
  }
  /** A runner for a job: what its environment holds to ask for ID tokens (ACTIONS_ID_TOKEN_REQUEST_URL and _TOKEN). */
  runner(claims: Record<string, unknown>) {
    const token = `rt_${alnum(40)}`;
    this.runners.set(token, claims);
    return { ACTIONS_ID_TOKEN_REQUEST_URL: `${this.base}/_actions/idtoken?api-version=2.0`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: token };
  }

  /** repositories anyone may read (GET /repos/:o/:r with no token) */
  publicRepos = new Set<string>();
  /** the environments that exist, as `owner/name#env` */
  environments = new Set<string>();
  addEnvironment(repo: string, env: string) {
    this.environments.add(this.scopeKey(repo, env));
  }

  // ---------------------------------------------------------------- Actions secrets
  /** each repository's (and each of its environments') key pair for sealed values: `owner/name` or `owner/name#env` */
  secretKeys = new Map<string, { key_id: string; publicKey: Uint8Array; privateKey: Uint8Array }>();
  /** what was put, still sealed: by `owner/name` or `owner/name#env`, then by name */
  secrets = new Map<string, Map<string, { encrypted_value: string; key_id: string; created_at: string; updated_at: string }>>();
  /** the clock the secrets' `updated_at` is read from (a test moves it to make a later change) */
  secretClock = () => Date.now();
  private scopeKey(repo: string, env?: string) {
    return `${repo.toLowerCase()}${env ? `#${env}` : ''}`;
  }
  private secretKeyOf(scope: string) {
    if (!this.secretKeys.has(scope)) this.secretKeys.set(scope, { key_id: `${3000 + this.secretKeys.size}`, ...sealedBoxKeyPair() });
    return this.secretKeys.get(scope)!;
  }
  /** A secret's value, opened with the repository's private key (what only GitHub can do); undefined when there is none. */
  secretValue(repo: string, name: string, env?: string): string | undefined {
    const scope = this.scopeKey(repo, env);
    const s = this.secrets.get(scope)?.get(name.toUpperCase());
    if (!s) return undefined;
    const k = this.secretKeyOf(scope);
    return new TextDecoder().decode(openSealedBox(new Uint8Array(Buffer.from(s.encrypted_value, 'base64')), k.publicKey, k.privateKey));
  }
  secretNames(repo: string, env?: string): string[] {
    return [...(this.secrets.get(this.scopeKey(repo, env))?.keys() ?? [])].sort();
  }
  /** Someone sets a secret on GitHub itself (not through Vigil): its value is sealed here as GitHub's own page does. */
  setSecretByHand(repo: string, name: string, env?: string) {
    const scope = this.scopeKey(repo, env);
    const at = new Date(this.secretClock()).toISOString();
    const m = this.secrets.get(scope) ?? new Map();
    this.secrets.set(scope, m);
    m.set(name.toUpperCase(), {
      encrypted_value: '',
      key_id: this.secretKeyOf(scope).key_id,
      created_at: m.get(name.toUpperCase())?.created_at ?? at,
      updated_at: at,
    });
  }

  async start(port = 0) {
    this.server = createServer((req, res) => void this.handle(req, res).catch((e) => this.json(res, 500, { message: String(e) })));
    await new Promise<void>((r) => this.server.listen(port, '127.0.0.1', r));
    const p = (this.server.address() as AddressInfo).port;
    this.base = `http://127.0.0.1:${p}`;
    this.api = `${this.base}/api/v3`;
    this.host = `127.0.0.1:${p}`;
    return this;
  }
  async stop() {
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
    rmSync(this.root, { recursive: true, force: true });
  }

  // ---------------------------------------------------------------- repositories
  private git(cwd: string, ...args: string[]) {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Fake',
        GIT_AUTHOR_EMAIL: 'fake@example.invalid',
        GIT_COMMITTER_NAME: 'Fake',
        GIT_COMMITTER_EMAIL: 'fake@example.invalid',
      },
    }).trim();
  }
  /** A bare repository owner/name with these files on main; answers the commit. */
  addRepo(full: string, files: Record<string, string>) {
    const bare = join(this.root, 'git', `${full}.git`);
    mkdirSync(dirname(bare), { recursive: true });
    execFileSync('git', ['init', '--bare', '-q', '-b', 'main', bare]);
    const work = join(this.root, 'work', full);
    mkdirSync(work, { recursive: true });
    this.git(work, 'init', '-q', '-b', 'main');
    this.git(work, 'remote', 'add', 'origin', bare);
    return this.commit(full, files, 'first');
  }
  /** A new commit on main with these files; answers its hash. */
  commit(full: string, files: Record<string, string>, message = 'change') {
    const work = join(this.root, 'work', full);
    for (const [p, c] of Object.entries(files)) {
      mkdirSync(dirname(join(work, p)), { recursive: true });
      writeFileSync(join(work, p), c);
    }
    this.git(work, 'add', '-A');
    this.git(work, 'commit', '-q', '-m', message);
    this.git(work, 'push', '-q', 'origin', 'main');
    return this.git(work, 'rev-parse', 'HEAD');
  }
  /** releases published on each repository (`release()`), newest last */
  releases = new Map<
    string,
    { id: number; tag_name: string; prerelease: boolean; draft: boolean; published_at: string; target_commitish: string }[]
  >();
  private nextRelease = 1;
  /** A release of a tag, published now (the tag is made on main's head first when it is not there); answers its id. */
  release(full: string, tag: string, o: { prerelease?: boolean; draft?: boolean } = {}) {
    const work = join(this.root, 'work', full);
    let commit: string;
    try {
      commit = this.git(work, 'rev-parse', `${tag}^{commit}`);
    } catch {
      commit = this.tag(full, tag);
    }
    const list = this.releases.get(full.toLowerCase()) ?? [];
    const id = this.nextRelease++;
    list.push({
      id,
      tag_name: tag,
      prerelease: !!o.prerelease,
      draft: !!o.draft,
      published_at: new Date().toISOString(),
      target_commitish: commit,
    });
    this.releases.set(full.toLowerCase(), list);
    return id;
  }
  /** A tag on a commit (main's head when none is given), pushed; answers the commit it names. */
  tag(full: string, name: string, commit?: string) {
    const work = join(this.root, 'work', full);
    this.git(work, 'tag', name, ...(commit ? [commit] : []));
    this.git(work, 'push', '-q', 'origin', `refs/tags/${name}`);
    return this.git(work, 'rev-parse', `${name}^{commit}`);
  }
  repoNames(): string[] {
    const out: string[] = [];
    try {
      const owners = execFileSync('ls', [join(this.root, 'git')], { encoding: 'utf8' })
        .split('\n')
        .filter(Boolean);
      for (const o of owners)
        for (const r of execFileSync('ls', [join(this.root, 'git', o)], { encoding: 'utf8' })
          .split('\n')
          .filter(Boolean))
          out.push(`${o}/${r.replace(/\.git$/, '')}`);
    } catch {}
    return out;
  }
  covered(i: FakeInstallation): string[] {
    return this.repoNames().filter(
      (r) =>
        r.split('/')[0].toLowerCase() === i.account.toLowerCase() &&
        (i.selection === 'all' || i.repos.some((x) => x.toLowerCase() === r.toLowerCase())),
    );
  }

  // ---------------------------------------------------------------- the app and its installations
  get app(): FakeApp | undefined {
    return this.apps[this.apps.length - 1];
  }
  makeApp(manifest: any, owner: { login: string; type: 'User' | 'Organization' }): FakeApp {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const name = String(manifest.name ?? 'app');
    const app: FakeApp = {
      id: this.nextId++,
      slug: name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, ''),
      name,
      owner,
      pem: privateKey.export({ type: 'pkcs1', format: 'pem' }).toString(),
      publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      webhook_secret: randomBytes(20).toString('hex'),
      client_id: `Iv1.${randomBytes(8).toString('hex')}`,
      client_secret: randomBytes(20).toString('hex'),
      manifest,
    };
    this.apps.push(app);
    return app;
  }
  install(o: { account: string; type?: 'User' | 'Organization'; selection?: 'all' | 'selected'; repos?: string[] }): FakeInstallation {
    const app = this.app!;
    const i: FakeInstallation = {
      id: this.nextId++ * 10,
      app_id: app.id,
      account: o.account,
      type: o.type ?? 'Organization',
      selection: o.selection ?? 'all',
      repos: o.repos ?? [],
      suspended: false,
      permissions: { ...(app.manifest?.default_permissions ?? { contents: 'read', metadata: 'read' }) },
    };
    this.installations.push(i);
    return i;
  }
  installationJson(i: FakeInstallation) {
    return {
      id: i.id,
      app_id: i.app_id,
      app_slug: this.app?.slug,
      account: { login: i.account, type: i.type, id: 9000 + i.id, avatar_url: `${this.base}/avatars/${i.account}.png` },
      repository_selection: i.selection,
      permissions: i.permissions,
      events: this.app?.manifest?.default_events ?? ['push'],
      suspended_at: i.suspended ? new Date().toISOString() : null,
      html_url: `${this.base}/organizations/${i.account}/settings/installations/${i.id}`,
    };
  }
  repoJson(full: string) {
    return {
      full_name: full,
      name: full.split('/')[1],
      owner: { login: full.split('/')[0] },
      description: `The ${full} repository`,
      private: true,
      default_branch: 'main',
      pushed_at: new Date().toISOString(),
      stargazers_count: 3,
      language: 'Dockerfile',
      html_url: `${this.base}/${full}`,
    };
  }

  // ---------------------------------------------------------------- deliveries to the app's webhook
  /** Signs a delivery with the app's webhook secret (or `secret`) and posts it to the hook URL the manifest gave. */
  async deliver(event: string, payload: object, o: { delivery?: string; secret?: string; url?: string; signature?: string } = {}) {
    const body = JSON.stringify(payload);
    const secret = o.secret ?? this.app!.webhook_secret;
    const signature = o.signature ?? `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    const url = o.url ?? this.app!.manifest?.hook_attributes?.url;
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        'x-github-delivery': o.delivery ?? randomUUID(),
        'x-hub-signature-256': signature,
      },
      body,
    });
    return { status: r.status, body: (await r.json().catch(() => null)) as any, sent: body };
  }
  pushPayload(i: FakeInstallation, full: string, after: string, branch = 'main') {
    return {
      ref: `refs/heads/${branch}`,
      before: '0'.repeat(39) + '1',
      after,
      created: false,
      deleted: false,
      repository: this.repoJson(full),
      installation: { id: i.id },
      pusher: { name: 'fake' },
      head_commit: { id: after, message: 'change' },
    };
  }
  tagPayload(i: FakeInstallation, full: string, after: string, tag: string) {
    return {
      ref: `refs/tags/${tag}`,
      before: '0'.repeat(40),
      after,
      created: true,
      deleted: false,
      base_ref: 'refs/heads/main',
      repository: this.repoJson(full),
      installation: { id: i.id },
      pusher: { name: 'fake' },
      head_commit: { id: after, message: 'tag' },
    };
  }
  releasePayload(i: FakeInstallation, full: string, tag: string, o: { action?: string; prerelease?: boolean; commitish?: string } = {}) {
    return {
      action: o.action ?? 'published',
      release: {
        id: 1,
        tag_name: tag,
        target_commitish: o.commitish ?? 'main',
        name: tag,
        draft: false,
        prerelease: !!o.prerelease,
        html_url: `${this.base}/${full}/releases/tag/${tag}`,
      },
      repository: this.repoJson(full),
      installation: { id: i.id },
    };
  }

  // ---------------------------------------------------------------- the server
  private json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }
  private redirect(res: ServerResponse, to: string) {
    res.writeHead(302, { location: to });
    res.end();
  }
  /** The app a JWT is for, checked as GitHub does; undefined (and why, in jwtRefusals) when it is not good. */
  private jwtApp(req: IncomingMessage): FakeApp | undefined {
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    const [h, b, s] = bearer.split('.');
    const no = (why: string) => (this.jwtRefusals.push(why), undefined);
    if (!h || !b || !s) return no('not a JWT');
    let head: any, body: any;
    try {
      head = b64uJson(h);
      body = b64uJson(b);
    } catch {
      return no('not JSON');
    }
    if (head.alg !== 'RS256') return no(`alg ${head.alg}`);
    const app = this.apps.find((a) => String(a.id) === String(body.iss));
    if (!app) return no(`no app ${body.iss}`);
    if (!verify('RSA-SHA256', Buffer.from(`${h}.${b}`), createPublicKey(app.publicKey), Buffer.from(s, 'base64url')))
      return no('bad signature');
    const now = Math.floor(Date.now() / 1000);
    if (!(body.exp > now) || body.iat > now + 1 || body.exp - body.iat > 600) return no(`times iat ${body.iat} exp ${body.exp} now ${now}`);
    this.jwtChecks++;
    return app;
  }
  private tokenOf(req: IncomingMessage): Token | undefined {
    const bearer = (req.headers.authorization ?? '').replace(/^(Bearer|token) /, '');
    const t = this.tokens.find((x) => x.token === bearer);
    return t && t.expires > Date.now() / 1000 ? t : undefined;
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', this.base);
    const path = url.pathname;
    // git smart HTTP: stream the body straight to git
    const gitPath = path.match(/^\/([\w.-]+)\/([\w.-]+)\.git(\/.*)$/);
    if (gitPath) return this.gitHttp(req, res, `${gitPath[1]}/${gitPath[2]}`, url);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const m = (re: RegExp) => path.match(re);
    let x: RegExpMatchArray | null;

    // ---- web: the manifest form and the install page
    if (req.method === 'POST' && (x = m(/^\/(?:organizations\/([\w-]+)\/)?settings\/apps\/new$/))) {
      const manifest = JSON.parse(new URLSearchParams(raw).get('manifest') ?? '{}');
      const app = this.makeApp(manifest, x[1] ? { login: x[1], type: 'Organization' } : { login: 'gina', type: 'User' });
      const code = randomBytes(10).toString('hex');
      this.codes.set(code, app.id);
      return this.redirect(res, `${manifest.redirect_url}?code=${code}&state=${encodeURIComponent(url.searchParams.get('state') ?? '')}`);
    }
    if (req.method === 'GET' && (x = m(/^\/apps\/([\w-]+)\/installations\/new$/))) {
      const app = this.apps.find((a) => a.slug === x![1]);
      if (!app) return this.json(res, 404, { message: 'Not Found' });
      const i = this.install(this.installAs);
      const state = url.searchParams.get('state');
      return this.redirect(
        res,
        `${app.manifest?.setup_url}?installation_id=${i.id}&setup_action=install${state ? `&state=${encodeURIComponent(state)}` : ''}`,
      );
    }
    // ---- the Actions token service: its keys, and a runner asking for a job's ID token
    if (req.method === 'GET' && path === '/_services/token/.well-known/jwks') {
      this.jwksCalls++;
      if (this.jwksRedirect) return this.redirect(res, this.jwksRedirect);
      return this.json(res, 200, {
        keys: this.oidcKeys.map((k) => k.jwk),
        ...(this.jwksPadding ? { padding: 'x'.repeat(this.jwksPadding) } : {}),
      });
    }
    if (req.method === 'GET' && path === '/_actions/idtoken') {
      const claims = this.runners.get((req.headers.authorization ?? '').replace(/^Bearer /i, ''));
      if (!claims) return this.json(res, 401, { message: 'Bad credentials' });
      const audience = url.searchParams.get('audience') ?? '';
      this.idTokenCalls.push({ audience });
      return this.json(res, 200, {
        value: await this.mintOidc(claims, { audience: audience || `${this.base}/${String(claims.repository_owner ?? '')}` }),
      });
    }
    if (!path.startsWith('/api/v3/')) return this.json(res, 404, { message: 'Not Found' });
    const api = path.slice('/api/v3'.length);
    this.apiCalls.push(`${req.method} ${api}`);
    const am = (re: RegExp) => api.match(re);

    if (req.method === 'GET' && api === '/search/repositories') {
      const q = (url.searchParams.get('q') ?? '').split(' in:')[0].toLowerCase();
      const items = [...this.publicRepos]
        .filter((name) => name.includes(q))
        .map((name) => ({ ...this.repoJson(name), private: false, pushed_at: null, description: null, language: null }));
      return this.json(res, 200, { items });
    }

    // an app's public page: anyone may read a public app's; a private one is not found without its owner's login
    if (req.method === 'GET' && (x = am(/^\/apps\/([\w-]+)$/))) {
      const app = this.apps.find((a) => a.slug === x![1]);
      if (!app || app.manifest?.public !== true) return this.json(res, 404, { message: 'Not Found' });
      return this.json(res, 200, {
        id: app.id,
        slug: app.slug,
        name: app.name,
        owner: app.owner,
        html_url: `${this.base}/apps/${app.slug}`,
      });
    }

    if (req.method === 'POST' && (x = am(/^\/app-manifests\/([\w-]+)\/conversions$/))) {
      const id = this.codes.get(x[1]);
      this.codes.delete(x[1]);
      const app = this.apps.find((a) => a.id === id);
      if (!app) return this.json(res, 404, { message: 'Not Found' });
      return this.json(res, 201, {
        id: app.id,
        slug: app.slug,
        name: app.name,
        owner: app.owner,
        html_url: `${this.base}/apps/${app.slug}`,
        client_id: app.client_id,
        client_secret: app.client_secret,
        webhook_secret: app.webhook_secret,
        pem: app.pem,
        permissions: app.manifest?.default_permissions ?? {},
        events: app.manifest?.default_events ?? [],
      });
    }
    if (api.startsWith('/app')) {
      const app = this.jwtApp(req);
      if (!app) return this.json(res, 401, { message: 'A JSON web token could not be decoded' });
      const mine = this.installations.filter((i) => i.app_id === app.id);
      if (req.method === 'GET' && api === '/app') {
        return this.json(res, 200, {
          id: app.id,
          slug: app.slug,
          name: app.name,
          owner: app.owner,
          html_url: `${this.base}/apps/${app.slug}`,
          client_id: app.client_id,
          permissions: app.manifest?.default_permissions ?? {},
          events: app.manifest?.default_events ?? [],
          installations_count: mine.length,
        });
      }
      if (req.method === 'GET' && api === '/app/installations')
        return this.json(
          res,
          200,
          mine.map((i) => this.installationJson(i)),
        );
      if (req.method === 'GET' && (x = am(/^\/app\/installations\/(\d+)$/))) {
        const i = mine.find((y) => y.id === Number(x![1]));
        return i ? this.json(res, 200, this.installationJson(i)) : this.json(res, 404, { message: 'Not Found' });
      }
      if (req.method === 'POST' && (x = am(/^\/app\/installations\/(\d+)\/access_tokens$/))) {
        this.tokenCalls++;
        const i = mine.find((y) => y.id === Number(x![1]));
        if (!i) return this.json(res, 404, { message: 'Not Found' });
        if (i.suspended) return this.json(res, 403, { message: 'This installation has been suspended' });
        const b = raw ? JSON.parse(raw) : {};
        const perms: Record<string, string> = b.permissions ?? i.permissions;
        for (const [k, v] of Object.entries(perms))
          if (!i.permissions[k] || (v === 'write' && i.permissions[k] !== 'write'))
            return this.json(res, 422, { message: `The permissions requested are not granted to this installation: ${k}` });
        const covered = this.covered(i);
        const repos = Array.isArray(b.repositories) ? b.repositories.map((n: string) => `${i.account}/${n}`) : undefined;
        if (repos?.some((r: string) => !covered.some((c) => c.toLowerCase() === r.toLowerCase())))
          return this.json(res, 422, {
            message: 'There is at least one repository that does not exist or is not accessible to the parent installation.',
          });
        const t: Token = {
          token: `ghs_${alnum(36)}`,
          installation: i.id,
          repos,
          permissions: perms,
          expires: Math.floor(Date.now() / 1000) + this.tokenTtl,
        };
        this.tokens.push(t);
        return this.json(res, 201, {
          token: t.token,
          expires_at: new Date(t.expires * 1000).toISOString(),
          permissions: perms,
          repository_selection: repos ? 'selected' : i.selection,
        });
      }
      return this.json(res, 404, { message: 'Not Found' });
    }
    const t = this.tokenOf(req);
    if (req.method === 'GET' && api === '/installation/repositories') {
      if (!t || !t.permissions.metadata) return this.json(res, 401, { message: 'Bad credentials' });
      const i = this.installations.find((y) => y.id === t.installation)!;
      const all = this.covered(i).filter((r) => !t.repos || t.repos.includes(r));
      const per = Number(url.searchParams.get('per_page') ?? 30);
      const page = Number(url.searchParams.get('page') ?? 1);
      return this.json(res, 200, {
        total_count: all.length,
        repository_selection: i.selection,
        repositories: all.slice((page - 1) * per, page * per).map((r) => this.repoJson(r)),
      });
    }
    // a repository's facts: its id and its owner's id (what a CI trust rule is matched by)
    if (req.method === 'GET' && (x = am(/^\/repos\/([\w.-]+)\/([\w.-]+)$/))) {
      const repo = `${x[1]}/${x[2]}`;
      const known = this.repoIds.has(repo.toLowerCase()) || this.repoNames().some((r) => r.toLowerCase() === repo.toLowerCase());
      // a private repository: only with a token that covers it; one marked public is anyone's to read
      const mine = t && t.permissions.metadata && (!t.repos || t.repos.some((r) => r.toLowerCase() === repo.toLowerCase()));
      if (!known || (!mine && !this.publicRepos.has(repo.toLowerCase()))) return this.json(res, 404, { message: 'Not Found' });
      const ids = this.idsOf(repo);
      return this.json(res, 200, { ...this.repoJson(repo), id: ids.id, owner: { login: repo.split('/')[0], id: ids.owner_id } });
    }
    // Actions secrets: a repository's (Secrets: write), or one of its environments' (Environments: write)
    if ((x = am(/^\/repos\/([\w.-]+)\/([\w.-]+)\/(?:actions|environments\/([^/]+))\/secrets(?:\/([\w.-]+))?$/))) {
      const repo = `${x[1]}/${x[2]}`;
      const env = x[3] ? decodeURIComponent(x[3]) : undefined;
      const name = x[4];
      const need = env ? 'environments' : 'secrets';
      const write = req.method === 'PUT' || req.method === 'DELETE';
      const covers = t && (!t.repos || t.repos.some((r) => r.toLowerCase() === repo.toLowerCase()));
      if (!t || !covers || !t.permissions[need] || (write && t.permissions[need] !== 'write'))
        return this.json(res, 403, { message: 'Resource not accessible by integration' });
      if (env && !this.environments.has(this.scopeKey(repo, env))) return this.json(res, 404, { message: 'Not Found' });
      const scope = this.scopeKey(repo, env);
      const store = this.secrets.get(scope) ?? new Map();
      this.secrets.set(scope, store);
      const out = (n: string) => ({ name: n, created_at: store.get(n)!.created_at, updated_at: store.get(n)!.updated_at });
      if (req.method === 'GET' && name === 'public-key') {
        const k = this.secretKeyOf(scope);
        return this.json(res, 200, { key_id: k.key_id, key: Buffer.from(k.publicKey).toString('base64') });
      }
      if (req.method === 'GET' && !name) {
        const names = [...store.keys()].sort();
        const per = Number(url.searchParams.get('per_page') ?? 30);
        const page = Number(url.searchParams.get('page') ?? 1);
        return this.json(res, 200, { total_count: names.length, secrets: names.slice((page - 1) * per, page * per).map(out) });
      }
      if (!name) return this.json(res, 404, { message: 'Not Found' });
      const N = name.toUpperCase();
      if (req.method === 'GET') return store.has(N) ? this.json(res, 200, out(N)) : this.json(res, 404, { message: 'Not Found' });
      if (req.method === 'PUT') {
        const b = JSON.parse(raw || '{}');
        if (!/^[A-Z_][A-Z0-9_]*$/i.test(name) || /^GITHUB_/i.test(name))
          return this.json(res, 422, {
            message: 'Secret names can only contain alphanumeric characters or underscores, and must not start with GITHUB_',
          });
        if (typeof b.encrypted_value !== 'string' || String(b.key_id) !== this.secretKeyOf(scope).key_id)
          return this.json(res, 422, { message: 'Invalid request: encrypted_value and key_id of the public key' });
        const had = store.get(N);
        const at = new Date(this.secretClock()).toISOString();
        store.set(N, { encrypted_value: b.encrypted_value, key_id: String(b.key_id), created_at: had?.created_at ?? at, updated_at: at });
        res.writeHead(had ? 204 : 201);
        return void res.end();
      }
      if (req.method === 'DELETE') {
        if (!store.delete(N)) return this.json(res, 404, { message: 'Not Found' });
        res.writeHead(204);
        return void res.end();
      }
      return this.json(res, 404, { message: 'Not Found' });
    }
    // a repository's refs and releases: only with a token that covers it and may read its contents
    if (req.method === 'GET' && (x = am(/^\/repos\/([\w.-]+)\/([\w.-]+)\/(git\/matching-refs\/(heads|tags)|releases)$/))) {
      const repo = `${x[1]}/${x[2]}`;
      const covers = t && t.permissions.contents && (!t.repos || t.repos.some((r) => r.toLowerCase() === repo.toLowerCase()));
      if (!t || !covers) return this.json(res, 404, { message: 'Not Found' });
      if (!this.repoNames().some((r) => r.toLowerCase() === repo.toLowerCase())) return this.json(res, 404, { message: 'Not Found' });
      if (x[3] === 'releases') return this.json(res, 200, [...(this.releases.get(repo.toLowerCase()) ?? [])].reverse());
      const bare = join(this.root, 'git', `${repo}.git`);
      const out = execFileSync('git', ['for-each-ref', '--format=%(refname) %(objectname) %(objecttype)', `refs/${x[4]}`], {
        cwd: bare,
        encoding: 'utf8',
      });
      return this.json(
        res,
        200,
        out
          .split('\n')
          .filter(Boolean)
          .map((l) => {
            const [ref, sha, type] = l.split(' ');
            return { ref, object: { sha, type } };
          }),
      );
    }
    if (req.method === 'POST' && (x = am(/^\/repos\/([\w.-]+)\/([\w.-]+)\/statuses\/([0-9a-f]{40})$/))) {
      const repo = `${x[1]}/${x[2]}`;
      if (!t || t.permissions.statuses !== 'write' || (t.repos && !t.repos.includes(repo)))
        return this.json(res, 403, { message: 'Resource not accessible by integration' });
      const b = JSON.parse(raw || '{}');
      this.statuses.push({ repo, sha: x[3], state: b.state, context: b.context, target_url: b.target_url, description: b.description });
      return this.json(res, 201, { id: this.statuses.length, state: b.state });
    }
    return this.json(res, 404, { message: 'Not Found' });
  }

  private gitHttp(req: IncomingMessage, res: ServerResponse, full: string, url: URL) {
    const basic = Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString();
    const [user, pass] = [basic.slice(0, basic.indexOf(':')), basic.slice(basic.indexOf(':') + 1)];
    const t = this.tokens.find((x) => x.token === pass && x.expires > Date.now() / 1000);
    const i = t && this.installations.find((y) => y.id === t.installation);
    const ok =
      user === 'x-access-token' &&
      t &&
      i &&
      !i.suspended &&
      t.permissions.contents &&
      this.covered(i).some((r) => r.toLowerCase() === full.toLowerCase()) &&
      (!t.repos || t.repos.some((r) => r.toLowerCase() === full.toLowerCase()));
    if (!ok) {
      req.resume();
      res.writeHead(401, { 'www-authenticate': 'Basic realm="fake github"' });
      return void res.end('Unauthorized');
    }
    this.gitAccess.push({ repo: full, token: t!.token });
    const child = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: join(this.root, 'git'),
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: 'x-access-token',
        REMOTE_ADDR: '127.0.0.1',
        REQUEST_METHOD: req.method ?? 'GET',
        PATH_INFO: decodeURIComponent(url.pathname),
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: String(req.headers['content-type'] ?? ''),
        HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''),
      },
    });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0);
    let started = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (started) return void res.write(chunk);
      head = Buffer.concat([head, chunk]);
      const crlf = head.indexOf('\r\n\r\n');
      const lf = head.indexOf('\n\n');
      const at = crlf >= 0 ? crlf : lf;
      if (at < 0) return;
      for (const line of head.subarray(0, at).toString().split(/\r?\n/)) {
        const k = line.indexOf(':');
        if (k < 0) continue;
        const name = line.slice(0, k).trim();
        const val = line.slice(k + 1).trim();
        if (name.toLowerCase() === 'status') res.statusCode = parseInt(val, 10);
        else res.setHeader(name, val);
      }
      started = true;
      res.write(head.subarray(at + (crlf >= 0 ? 4 : 2)));
    });
    child.stdout.on('end', () => res.end());
    child.on('error', () => res.end());
  }
}
