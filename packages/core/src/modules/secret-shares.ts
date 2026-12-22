/**
 * Share links: one value handed to someone once (secret-store.ts holds the policy).
 *
 *   CreateSecretShare   the value is encrypted with a fresh 256-bit key (AES-256-GCM). Core keeps only the
 *                       ciphertext; the key is in the link's fragment (`/share/<id>#<key>`), which a browser never
 *                       sends to a server. A client can encrypt a revealed stored version locally.
 *                       A stored source still requires Reveal and is recorded. For older clients that send only
 *                       `from`, Core encrypts the stored value and returns the fragment key once.
 *   GET /share/<id>     public. A browser gets the share page (one of Core's own pages: own-pages.ts); the page asks for the ciphertext with `Accept: application/json`, and that
 *                       request is the one view: the row is deleted by the same statement that reads it, so two
 *                       requests at once get one answer. A link preview (a chat app fetching the address) asks for a
 *                       page and burns nothing.
 *   RevokeSecretShare · ListSecretShares
 */
import { trimTrailing } from '@vigil/shared/trim';
import { createCipheriv, randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import type { ResourceTarget, User } from '@vigil/shared';
import { secretKey } from '@vigil/shared';
import { read, write } from '../api.ts';
import { audit } from '../secret-audit.ts';
import { core } from '../core.ts';
import { answerOwnPage, ownPageHeaders } from '../own-pages.ts';
import { isAdmin, maySeeSecret, requireSecret } from '../permissions.ts';
import {
  SECRET_VALUE_MAX,
  currentVersion,
  envOf,
  findEnv,
  onSecretChangeApplied,
  onSecretValueEnded,
  openVersion,
  secretById,
  secretOf,
  secretsPolicy,
  versionOf,
  type ValueEnded,
} from '../secret-store.ts';
import { secretNamesHidden } from '../key-scope.ts';
import { neverReveals } from '../secrets-lock.ts';
import { requireReveal } from './secrets-api.ts';
import { audit as auditEvent, auditRequest, cutText } from '../audit.ts';
import { onDeactivated } from '../lifecycle.ts';
import { authenticate, clientIp, requestFacts } from '../server.ts';
import { recordWrite } from '../updates.ts';
import { getUser, HttpError } from '../users.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
// Stored values are bounded in UTF-16 code units. Each can take up to three bytes in UTF-8.
function checkedCiphertext(value: unknown, stored: boolean): string {
  const maxBytes = (stored ? 3 * SECRET_VALUE_MAX : 64 * 1024) + 12 + 16;
  if (typeof value === 'string' && value.length <= Math.ceil((maxBytes * 4) / 3)) {
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.length >= 28 && bytes.toString('base64url') === value) return value;
  }
  throw new HttpError(400, { code: 'err.secrets.shareCiphertext' });
}
const ID = /^[A-Za-z0-9_-]{22}$/;
/**
 * How many links one person may have waiting at once. Making a link needs no permission but
 * a session, and each holds its ciphertext (up to about 260 KB) until it is opened, taken back or expires.
 */
const UNOPENED_MAX = 200;

interface ShareRow {
  id: string;
  ciphertext: string;
  created_by: string;
  created_at: number;
  expires_at: number;
  views_left: number;
  require_sign_in: number;
  source: string;
  /** the saved secret it was made from, its environment and the version shared ('' and 0: a value typed in, or a row from before these were kept) */
  secret_id: string;
  env_id: string;
  secret_version: number;
  /** set when its source ended it (`endSharesOf`): the row stays, emptied, until it would have expired, so its page and its maker can say why */
  ended_at: number | null;
  ended_reason: string;
}
/** Why a link ended before anyone opened it: what happened to the saved secret it was made from. */
type ShareEnded = 'secret_changed' | 'secret_rolled_back' | 'secret_removed' | 'environment_deleted';
const ENDED_BY: Record<ValueEnded['why'], ShareEnded> = {
  changed: 'secret_changed',
  rolled_back: 'secret_rolled_back',
  removed: 'secret_removed',
  environment_deleted: 'environment_deleted',
};

/**
 * A link made from a saved secret ends with the value it was made from. When that secret's
 * value in that environment is replaced, removed or rolled back, or the environment is deleted, every link made from
 * it that nobody opened yet is emptied in the same transaction (secret-store.ts tells us inside it): the ciphertext
 * goes, it can no longer be opened, and the row stays until it would have expired, saying why. A value someone found
 * in the wrong hands and rotated is then not still one click away. Links for a value typed into the share form name
 * no secret and are never touched.
 */
interface EndedLink {
  id: string;
  created_by: string;
  source: string;
  secret_id: string;
  env_id: string;
  why: ShareEnded;
}
/** ended inside a change's transaction, not yet said in the audit log (`noteEndedShares` says them once it is through) */
const justEnded: EndedLink[] = [];
function endSharesOf(e: ValueEnded) {
  const why = ENDED_BY[e.why];
  const rows = e.secret_id
    ? core.db.all<Omit<EndedLink, 'why'>>(
        `UPDATE secret_shares SET ciphertext = '', views_left = 0, ended_at = ?, ended_reason = ?
         WHERE secret_id = ? AND env_id = ? AND ended_at IS NULL RETURNING id, created_by, source, secret_id, env_id`,
        e.at,
        why,
        e.secret_id,
        e.env_id,
      )
    : core.db.all<Omit<EndedLink, 'why'>>(
        `UPDATE secret_shares SET ciphertext = '', views_left = 0, ended_at = ?, ended_reason = ?
         WHERE env_id = ? AND secret_id != '' AND ended_at IS NULL RETURNING id, created_by, source, secret_id, env_id`,
        e.at,
        why,
        e.env_id,
      );
  for (const r of rows) justEnded.push({ ...r, why });
}
const ENDED_WORDS: Record<ShareEnded, string> = {
  secret_changed: 'its value was changed',
  secret_rolled_back: 'its value was rolled back',
  secret_removed: 'its value was removed',
  environment_deleted: 'its environment was deleted',
};
/**
 * The links a change just ended, said in the audit log: one event for each secret, with how many ended and why,
 * never a value. `by` is whoever made the change. Called once the change is through (after its transaction).
 */
export function noteEndedShares(by: User | null | undefined) {
  const ended = justEnded.splice(0);
  const of = new Map<string, EndedLink[]>();
  for (const l of ended) of.set(`${l.secret_id}\u0000${l.env_id}`, [...(of.get(`${l.secret_id}\u0000${l.env_id}`) ?? []), l]);
  for (const links of of.values()) {
    const first = links[0]!;
    const n = links.length;
    audit({
      type: 'secret.changed',
      actor: by ?? undefined,
      summary: `${n} share ${n === 1 ? 'link' : 'links'} made from ${first.source} ${n === 1 ? 'was' : 'were'} taken back before anyone opened ${n === 1 ? 'it' : 'them'}: ${ENDED_WORDS[first.why]}`,
      target: { type: 'Secret', id: first.secret_id, name: first.source },
      data: {
        kind: 'share_links_ended',
        reason: first.why,
        count: n,
        names: [first.source],
        ...(n === 1 ? { share_id: first.id } : {}),
      },
    });
  }
}

/**
 * Expired links go (asked before every read and list, and once a minute), and so do links whose maker's account is gone:
 * Vigil 1.1.3 and older left them when it deleted the account.
 */
function sweep() {
  core.db.run('DELETE FROM secret_shares WHERE expires_at <= ? OR created_by NOT IN (SELECT id FROM users)', Date.now());
}

/**
 * The one view. The DELETE that removes the row is what returns it: there is no moment between reading a share and
 * burning it, so however many requests arrive together, one gets the ciphertext and the rest get nothing.
 */
function takeShare(id: string): ShareRow | undefined {
  return core.db.get<ShareRow>('DELETE FROM secret_shares WHERE id = ? AND expires_at > ? AND views_left > 0 RETURNING *', id, Date.now());
}

// ------------------------------------------------------------------ rate limit (public route)
// informational: this is flood protection, not a count of wrong tries, so it is in memory and not in
// lockout.ts (CLAUDE.md names it beside the webhook route's): every request for a view counts, whatever it asks for
// and before its id is read, and an id is 128 random bits, so there is nothing here to guess. A database write per
// request, on a route anyone may call, would be the flood. Anything guessable added to this route (a passphrase, a
// short code) is counted with lockout.ts instead
const hits = new Map<string, { n: number; from: number }>();
const WINDOW = 60_000;
const PER_WINDOW = 30;
function limited(ip: string): boolean {
  const now = Date.now();
  if (hits.size > 10_000) for (const [k, h] of hits) if (now - h.from > WINDOW) hits.delete(k);
  const h = hits.get(ip);
  if (!h || now - h.from > WINDOW) {
    hits.set(ip, { n: 1, from: now });
    return false;
  }
  h.n++;
  return h.n > PER_WINDOW;
}

// ------------------------------------------------------------------ the recipient's page
/**
 * The page a link opens is one of Core's own pages (own-pages.ts: built from the web app's source, served under a
 * policy of its own), with one thing added to that policy: it asks Core, and Core alone, for the one view. A Core
 * without the built web app answers 503 in plain words and spends nothing.
 */
const NOT_BUILT =
  'This Vigil cannot show share links yet: its web app is not built. The link has not been used. Ask whoever runs this Vigil, then open the link again.';

/** The page, or (no built web app) the plain refusal: under the page's policy either way, and nothing is spent. */
function answerPage(c: Context) {
  const policy = { 'connect-src': "'self'" };
  const page = answerOwnPage(c, 'share.html', { policy });
  if (page) return page;
  ownPageHeaders(c, policy);
  return c.text(NOT_BUILT, 503);
}

export function shareRoutes() {
  const app = new Hono();
  app.get('/:id', (c) => auditRequest(requestFacts(c), () => open(c)));
  return app;
}

/** A share link asked for: the page, or (asked as JSON) its one view. */
function open(c: Context) {
  {
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Robots-Tag', 'noindex, nofollow');
    const id = c.req.param('id') ?? '';
    // a page for whatever asks for one (a browser, a chat app's link preview): nothing is read, nothing burns
    if (c.req.method !== 'GET' || !(c.req.header('accept') ?? '').trim().toLowerCase().startsWith('application/json')) return answerPage(c);
    const ip = clientIp(c);
    if (limited(ip)) return c.json({ error: 'Too many requests' }, 429);
    if (!ID.test(id)) return c.json({ error: 'This link is used up or has expired' }, 404);
    sweep();
    const policy = secretsPolicy();
    if (!policy.sharing.enabled) return c.json({ error: 'This link is used up or has expired' }, 404);
    const row = core.db.get<{ require_sign_in: number; ended_at: number | null }>(
      'SELECT require_sign_in, ended_at FROM secret_shares WHERE id = ?',
      id,
    );
    const user = row?.require_sign_in || policy.sharing.require_sign_in ? authenticate(c) : null;
    // signing in is asked for before anything is burnt (or said)
    if (row && (row.require_sign_in || policy.sharing.require_sign_in) && !user) return c.json({ error: 'Sign in first' }, 401);
    // the saved secret it was made from changed or is gone, so the link was taken back: the page says so
    // (the row holds no ciphertext any more, and never says what happened to the secret)
    if (row?.ended_at) return c.json({ error: 'This link was taken back', ended: 'taken_back' }, 410);
    const taken = takeShare(id);
    if (!taken) return c.json({ error: 'This link is used up or has expired' }, 404);
    // (who opened it is whoever is signed in, or nobody; the address and the browser come from the request)
    audit({
      type: 'secret.share_viewed',
      actor: user ?? null,
      summary: `A share link made by ${getUser(taken.created_by)?.username ?? 'someone no longer here'} was opened${user ? ` by ${user.username}` : ''}${taken.source ? ` (${taken.source})` : ''}; it is used up`,
      target: { type: 'SecretShare', id: taken.id, name: taken.source },
      data: { operation: 'OpenSecretShare', share_id: taken.id, by: getUser(taken.created_by)?.username ?? '' },
    });
    return c.json({ ciphertext: taken.ciphertext });
  }
}

export function startShareCleanup() {
  setInterval(() => {
    try {
      sweep();
    } catch {
      // swept again in a minute
    }
  }, 60_000).unref();
}

/**
 * Whose links a caller reaches: their own, everyone's for an admin. Made from a saved secret, one names it: a key
 * that is not told which secrets exist does not get it, whoever made it.
 */
function mayReachShare(s: ShareRow, user: User): boolean {
  if (!isAdmin(user) && s.created_by !== user.id) return false;
  if (!s.secret_id || !secretNamesHidden(user)) return true;
  const env = findEnv(s.env_id);
  const secret = secretById(s.secret_id);
  return !!env && !!secret && maySeeSecret(user, env, secretKey(secret.path, secret.name), secret.is_secret);
}

export function registerSecretShares() {
  // a link ends with its maker's account, as the invitations they sent do. Until it is opened a
  // link is something the person still hands out; deactivating them takes back every one nobody opened yet.
  // a link made from a saved secret ends with that value (told inside the change's transaction), and
  // the audit log says so once the change is through, by whoever made it. A change that is rolled back ended nothing.
  onSecretValueEnded(endSharesOf);
  core.db.onRollback(() => void (justEnded.length = 0));
  onSecretChangeApplied((_change, by) => noteEndedShares(by));
  onDeactivated((u, by, how) => {
    // (the rows of links that ended already hold nothing: they go without a word)
    core.db.run('DELETE FROM secret_shares WHERE created_by = ? AND ended_at IS NOT NULL', u.id);
    const taken = core.db.run('DELETE FROM secret_shares WHERE created_by = ?', u.id).changes as number;
    if (!taken) return;
    auditEvent({
      action: 'secret.changed',
      actor: by,
      target: { type: 'User', id: u.id, name: u.username },
      details: {
        operation: how === 'deleted' ? 'DeleteUser' : 'DeactivateUser',
        count: taken,
        summary: `${taken} share ${taken === 1 ? 'link' : 'links'} ${u.username} made ${taken === 1 ? 'was' : 'were'} taken back before anyone opened ${taken === 1 ? 'it' : 'them'}: the account was ${how}`,
      },
    });
  });
  write(
    'CreateSecretShare',
    (
      p: {
        from?: { path?: string; name?: string; id?: string; env?: string; version?: number };
        ciphertext?: string;
        hours?: number;
        require_sign_in?: boolean;
        note?: string;
      },
      ctx,
    ) => {
      const policy = secretsPolicy();
      if (!policy.sharing.enabled) throw new HttpError(403, { code: 'err.secrets.sharingIsOff' });
      if (ctx.user.key_scope && ctx.user.key_scope.access !== 'Manage') throw new HttpError(403, { code: 'err.secrets.sharingNeedsFull' });
      const hours = p.hours === undefined ? Math.min(24, policy.sharing.max_hours) : Number(p.hours);
      if (!Number.isFinite(hours) || hours <= 0 || hours > policy.sharing.max_hours)
        throw new HttpError(400, { code: 'err.secrets.shareHours', params: { max: policy.sharing.max_hours } });
      sweep();
      const waiting =
        core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM secret_shares WHERE created_by = ? AND ended_at IS NULL', ctx.user.id)?.n ??
        0;
      if (waiting >= UNOPENED_MAX) throw new HttpError(429, { code: 'err.secrets.shareTooMany', params: { max: UNOPENED_MAX } });
      const id = randomBytes(16).toString('base64url');
      let ciphertext: string;
      let key: string | undefined;
      let source = '';
      /** the saved secret the link is made from: it ends with that value (`endSharesOf`) */
      let from: { secret_id: string; env_id: string; version: number } | undefined;
      if (p.from) {
        // sharing a stored secret is reading it: the same permission, the same unlock, and it is recorded
        const s = secretOf(p.from);
        const env = envOf(p.from.env);
        const k = secretKey(s.path, s.name);
        if (neverReveals(ctx.user)) throw new HttpError(403, { code: 'err.secrets.neverHere' });
        if (s.is_secret) requireReveal(ctx.user, env, k);
        else requireSecret(ctx.user, env, k, 'View');
        const v =
          p.ciphertext === undefined && p.from.version !== undefined
            ? versionOf(s.id, env.id, Number(p.from.version))
            : currentVersion(s.id, env.id);
        if (!v || v.removed) throw new HttpError(404, { code: 'err.secrets.noValueThere', params: { key: k, env: env.name } });
        if (p.ciphertext !== undefined) {
          if (p.from.version !== v.version) throw new HttpError(409, { code: 'err.secrets.shareStale', params: { key: k } });
          ciphertext = checkedCiphertext(p.ciphertext, true);
        } else {
          const raw = randomBytes(32);
          const iv = randomBytes(12);
          const c = createCipheriv('aes-256-gcm', raw, iv);
          const body = Buffer.concat([c.update(openVersion(v), 'utf8'), c.final()]);
          ciphertext = Buffer.concat([iv, body, c.getAuthTag()]).toString('base64url');
          key = raw.toString('base64url');
          raw.fill(0);
        }
        source = `${k} in ${env.name}`;
        from = { secret_id: s.id, env_id: env.id, version: v.version };
      } else {
        // a value typed in: whoever holds it encrypted it (AES-256-GCM: 12 bytes of nonce, the ciphertext, the tag)
        ciphertext = checkedCiphertext(p.ciphertext, false);
        source = String(p.note ?? '')
          .replace(/[\u0000-\u001f\u007f]/g, ' ')
          .trim();
        source = cutText(source, 80);
      }
      const now = Date.now();
      const expires_at = now + Math.round(hours * 3600_000);
      const require_sign_in = !!p.require_sign_in || policy.sharing.require_sign_in;
      core.db.run(
        'INSERT INTO secret_shares (id, ciphertext, created_by, created_at, expires_at, views_left, require_sign_in, source, secret_id, env_id, secret_version) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)',
        id,
        ciphertext,
        ctx.user.id,
        now,
        expires_at,
        require_sign_in ? 1 : 0,
        source,
        from?.secret_id ?? '',
        from?.env_id ?? '',
        from?.version ?? 0,
      );
      const summary = `${ctx.user.username} made a share link for ${p.from ? source : 'a value typed in'}: one view, until ${new Date(expires_at).toISOString()}${require_sign_in ? ', for someone signed in' : ''}`;
      const done = recordWrite('CreateSecretShare', SYS, ctx.user, summary);
      audit({
        type: 'secret.shared',
        actor: ctx.user,
        summary,
        run_id: done.id,
        target: { type: 'SecretShare', id, name: source },
        data: { operation: 'CreateSecretShare', share_id: id, expires: expires_at, ...(p.from ? { count: 1, names: [source] } : {}) },
      });
      const path = `/share/${id}`;
      return {
        id,
        path,
        expires_at,
        require_sign_in,
        ...(key ? { key, url: `${trimTrailing(core.config.public_url, '/')}${path}#${key}` } : {}),
      };
    },
    {
      summary:
        "A link that shows one value once. `from: { path, name, env }` shares a stored secret (needs Reveal, recorded; Core encrypts it if no ciphertext is supplied). For client-side encryption send `ciphertext` and, for a stored value, its current `from.version`. Encrypt locally with AES-256-GCM (base64url of nonce, ciphertext and tag), and put your key after # in the link yourself. Core keeps only the ciphertext. `hours` up to the policy's longest (24).",
      params: { from: '{ path, name, env }?', ciphertext: 'string?', hours: 'number?', require_sign_in: 'boolean?' },
    },
  );
  read(
    'ListSecretShares',
    (_p, ctx) => {
      sweep();
      return core.db
        .all<ShareRow>('SELECT * FROM secret_shares ORDER BY created_at DESC')
        .filter((s) => mayReachShare(s, ctx.user))
        .map((s) => ({
          id: s.id,
          created_by: getUser(s.created_by)?.username ?? '(gone)',
          created_at: s.created_at,
          expires_at: s.expires_at,
          require_sign_in: !!s.require_sign_in,
          source: s.source,
          // made from a saved secret: it ends when that value changes
          from_secret: !!s.secret_id,
          // taken back because the saved secret it was made from changed or is gone: it can no longer be opened
          ...(s.ended_at ? { ended_at: s.ended_at, ended_reason: s.ended_reason as ShareEnded } : {}),
        }));
    },
    {
      summary:
        "The share links not yet opened: yours, or everyone's for an admin. Never a value or a key. A link made from a saved secret is taken back when that secret's value changes, is rolled back or is removed, or its environment is deleted: it stays listed, with `ended_at` and `ended_reason`, until it would have expired.",
    },
  );
  write(
    'RevokeSecretShare',
    (p: { id?: string }, ctx) => {
      // (a link its secret's change already took back is no link to take back)
      const s = core.db.get<ShareRow>('SELECT * FROM secret_shares WHERE id = ? AND ended_at IS NULL', String(p.id ?? ''));
      if (!s || !mayReachShare(s, ctx.user)) throw new HttpError(404, { code: 'err.secrets.noShare' });
      core.db.run('DELETE FROM secret_shares WHERE id = ?', s.id);
      recordWrite('RevokeSecretShare', SYS, ctx.user, `Took back a share link${s.source ? ` (${s.source})` : ''} before it was opened`);
      return { ok: true };
    },
    { summary: 'Take back a share link that was not opened yet.', params: { id: 'string' } },
  );
}
