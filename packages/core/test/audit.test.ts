/**
 * The audit log's chain (audit.ts), in this process against a store of its own: what an honest Core writes verifies,
 * and what someone with the database file could do to it is caught. Each tamper test first takes the triggers away,
 * as someone with the file can: the triggers stop a mistake in Core, the chain and the signed anchors catch the rest.
 *
 * Also here: what may be written (allow-listed details, no known secret value, the typed username), and the rule that
 * every `recordWrite` in Core is decided: mirrored, audited by its handler, or not a security event.
 */
import { fileURLToPath } from 'node:url';
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AUDIT_ACTIONS,
  AUDIT_ACTIONS_IN_USE,
  AUDIT_ACTIONS_RESERVED,
  auditAnchorText,
  auditCanonical,
  isAuditAction,
  type AuditAnchor,
  type AuditEvent,
} from '@vigil/shared';
import { importPub } from '@vigil/shared/node/keys';
import { core, initCore } from '../src/core.ts';
import {
  anchorSigned,
  audit,
  auditCheckpoint,
  auditGenesis,
  auditHash,
  auditSummary,
  auditNoteRestore,
  auditReanchor,
  exportAuditText,
  listAuditAnchors,
  listAuditEvents,
  pruneAudit,
  setAuditScrubber,
  typedUsername,
  verifyAuditChain,
} from '../src/audit.ts';
import { AUDIT_DIRECT, AUDIT_EXECUTIONS, AUDIT_MIRROR, NOT_SECURITY } from '../src/audit-map.ts';
import { syslogFrame, syslogMessage, SD_ID } from '../src/audit-forward.ts';
import { recordWrite } from '../src/updates.ts';
import { SYSTEM_USER } from '../src/users.ts';
import { RESTORE_PENDING } from '../src/db.ts';
import { generateIdentity } from '@vigil/shared/node/keys';
import { setIdentity } from '../src/core.ts';

let dir = '';
const fresh = () => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(join(tmpdir(), 'vigil-aud-chain-'));
  initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1' });
};
before(fresh);
after(() => rmSync(dir, { recursive: true, force: true }));

const all = (): AuditEvent[] => listAuditEvents({ limit: 500 }).events.reverse();
const sql = (q: string) => core.db.sql.exec(q);
/** what someone with the database file does first: the triggers are part of the file */
const dropTriggers = () =>
  sql(
    'DROP TRIGGER IF EXISTS audit_no_update; DROP TRIGGER IF EXISTS audit_no_delete; DROP TRIGGER IF EXISTS audit_anchor_no_update; DROP TRIGGER IF EXISTS audit_anchor_no_delete;',
  );
const fill = (n: number, action: 'auth.sign_out' | 'auth.sign_in.failed' = 'auth.sign_out') => {
  for (let i = 0; i < n; i++) audit({ action, actor: null, details: { count: i } });
};

test("append and verify: every event carries the hash of the one before, from the install's genesis", () => {
  fill(5);
  const rows = all();
  assert.equal(rows.length, 5);
  assert.deepEqual(
    rows.map((r) => r.seq),
    [1, 2, 3, 4, 5],
  );
  assert.equal(rows[0].prev_hash, auditGenesis());
  assert.equal(
    auditGenesis(),
    createHash('sha256')
      .update(`vigil-audit:${core.db.kvGet<string>('audit_genesis')}`)
      .digest('hex'),
  );
  // the hash, worked out here from the documented rule, not with Core's function
  for (let i = 0; i < rows.length; i++) {
    const { hash, ...rest } = rows[i];
    assert.equal(
      hash,
      createHash('sha256')
        .update(rest.prev_hash + auditCanonical(rest), 'utf8')
        .digest('hex'),
      `event ${rest.seq}`,
    );
    if (i) assert.equal(rest.prev_hash, rows[i - 1].hash);
  }
  // the canonical form sorts keys at every depth: the order a row was built in does not change its hash
  const { hash: _h, ...e } = rows[0];
  assert.equal(auditCanonical(Object.fromEntries(Object.entries(e).reverse()) as never), auditCanonical(e));
  const v = verifyAuditChain();
  assert.deepEqual({ ok: v.ok, checked: v.checked, first: v.first_seq, head: v.head_seq }, { ok: true, checked: 5, first: 1, head: 5 });
});

test('the database refuses an UPDATE of an event, a DELETE no pruned anchor covers, and any change to an anchor', () => {
  assert.throws(() => core.db.run("UPDATE audit_events SET actor_name = 'someone else' WHERE seq = 2"), /append-only/);
  assert.throws(() => core.db.run("UPDATE audit_events SET details = '{}' WHERE seq = 2"), /append-only/);
  assert.throws(() => core.db.run('DELETE FROM audit_events WHERE seq = 3'), /deleted only by retention/);
  assert.throws(() => core.db.run('DELETE FROM audit_events'), /deleted only by retention/);
  const a = auditCheckpoint();
  assert.ok(a);
  assert.throws(() => core.db.run("UPDATE audit_anchors SET hash = 'x'"), /append-only/);
  assert.throws(() => core.db.run('DELETE FROM audit_anchors'), /append-only/);
  assert.equal(all().find((e) => e.seq === 2)?.actor_name, '');
  assert.ok(verifyAuditChain().ok);
});

test('a changed event is found (hash), with the triggers gone', () => {
  fresh();
  fill(6);
  dropTriggers();
  core.db.run("UPDATE audit_events SET outcome = 'success', action = 'auth.sign_in.succeeded' WHERE seq = 4");
  const v = verifyAuditChain();
  assert.deepEqual({ ok: v.ok, at: v.broken_at, why: v.reason }, { ok: false, at: 4, why: 'hash' });
  // changed and its own hash made to fit: the next event no longer follows it
  const row = all().find((e) => e.seq === 4)!;
  const { hash: _h, ...rest } = row;
  core.db.run('UPDATE audit_events SET hash = ? WHERE seq = 4', auditHash(rest));
  const v2 = verifyAuditChain();
  assert.deepEqual({ ok: v2.ok, at: v2.broken_at, why: v2.reason }, { ok: false, at: 5, why: 'link' });
});

test('an event deleted from the middle is found (gap), and one deleted from the start (no pruned anchor)', () => {
  fresh();
  fill(6);
  dropTriggers();
  core.db.run('DELETE FROM audit_events WHERE seq = 3');
  const v = verifyAuditChain();
  assert.deepEqual({ ok: v.ok, at: v.broken_at, why: v.reason }, { ok: false, at: 3, why: 'gap' });
  fresh();
  fill(6);
  dropTriggers();
  core.db.run('DELETE FROM audit_events WHERE seq <= 2');
  const v2 = verifyAuditChain();
  assert.deepEqual({ ok: v2.ok, at: v2.broken_at, why: v2.reason }, { ok: false, at: 3, why: 'start' });
});

test('events cut off the end are found against the signed checkpoint (truncated)', () => {
  fresh();
  fill(6);
  assert.equal(auditCheckpoint()?.seq, 6);
  dropTriggers();
  // the last three events and the anchor's own event go; the anchor row is left (it cannot be signed again)
  core.db.run('DELETE FROM audit_events WHERE seq > 3');
  const v = verifyAuditChain();
  assert.deepEqual({ ok: v.ok, at: v.broken_at, why: v.reason }, { ok: false, at: 6, why: 'truncated' });
});

/** Every event rewritten to say `actor_name`, each hash made to fit the one before: a chain that verifies by itself. */
function rewriteFromGenesis() {
  dropTriggers();
  const rows = all();
  let prev = auditGenesis();
  for (const r of rows) {
    const { hash: _h, ...rest } = { ...r, actor_name: 'nobody', prev_hash: prev };
    const hash = auditHash(rest);
    core.db.run('UPDATE audit_events SET actor_name = ?, prev_hash = ?, hash = ? WHERE seq = ?', 'nobody', prev, hash, r.seq);
    prev = hash;
  }
}

test('a chain rewritten whole from its genesis is found against a signed anchor: the stored one, or one exported before', () => {
  fresh();
  fill(8);
  const exported = auditCheckpoint()!;
  assert.equal(exported.seq, 8);
  // the export holds the anchor (this is the copy kept outside)
  const jsonl = exportAuditText({ from: 0, to: Date.now() + 1000, format: 'jsonl' });
  const kept = jsonl.text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .filter((l) => l.anchor)
    .map((l) => l.anchor as AuditAnchor);
  assert.ok(kept.some((a) => a.seq === 8 && a.hash === exported.hash));

  rewriteFromGenesis();
  // 1. the anchor still in the database names another hash for event 8
  const v = verifyAuditChain();
  assert.deepEqual({ ok: v.ok, at: v.broken_at, why: v.reason }, { ok: false, at: 8, why: 'anchor' });
  // 2. the anchors deleted too: the database alone now verifies (this is why a copy outside matters) …
  core.db.run('DELETE FROM audit_anchors');
  assert.equal(verifyAuditChain().ok, true);
  // … and the exported anchor catches it
  const v2 = verifyAuditChain({ anchors: kept });
  assert.deepEqual({ ok: v2.ok, at: v2.broken_at, why: v2.reason }, { ok: false, at: 8, why: 'anchor' });
  // 3. an anchor the attacker signs for the rewritten chain with a key of their own is not Core's
  const mine = generateKeyPairSync('ed25519');
  const head = all().find((e) => e.seq === 8)!;
  const forged = { kind: 'checkpoint' as const, seq: 8, ts: Date.now(), hash: head.hash };
  const forgedAnchor: AuditAnchor = {
    ...forged,
    signature: sign(null, Buffer.from(auditAnchorText(forged)), mine.privateKey).toString('base64'),
    key: mine.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  };
  const v3 = verifyAuditChain({ anchors: [forgedAnchor] });
  assert.deepEqual(
    { ok: v3.ok, why: v3.reason },
    { ok: false, why: 'signature' },
    "an anchor from outside is checked against Core's key, never the key it names",
  );
  // stored in the database under their own key, it verifies as a signature but counts as another key's
  core.db.run(
    'INSERT INTO audit_anchors (seq, ts, hash, kind, signature, pub) VALUES (?, ?, ?, ?, ?, ?)',
    forged.seq,
    forged.ts,
    forged.hash,
    'checkpoint',
    forgedAnchor.signature,
    forgedAnchor.key,
  );
  const v4 = verifyAuditChain();
  assert.equal(v4.anchors_other_key, 1, "an anchor signed by a key that is not Core's is told apart");
});

test("an anchor is signed with Core's Ed25519 identity: its public key verifies it, another does not, a changed anchor does not", () => {
  fresh();
  fill(3);
  const a = auditCheckpoint()!;
  assert.equal(a.key, core.identity.pub);
  const text = Buffer.from(auditAnchorText(a));
  assert.equal(verify(null, text, importPub(core.identity.pub), Buffer.from(a.signature, 'base64')), true);
  assert.equal(verify(null, text, generateKeyPairSync('ed25519').publicKey, Buffer.from(a.signature, 'base64')), false);
  assert.equal(anchorSigned(a), true);
  assert.equal(anchorSigned({ ...a, seq: a.seq + 1 }), false);
  assert.equal(anchorSigned({ ...a, hash: 'f'.repeat(64) }), false);
  assert.equal(anchorSigned({ ...a, kind: 'pruned' }), false);
  // the anchor travels as an event too (so a sink gets it in order), and a checkpoint with nothing new is not written
  const said = all().at(-1)!;
  assert.equal(said.action, 'audit.chain.anchored');
  assert.deepEqual(
    { seq: said.details.seq, hash: said.details.hash, signature: said.details.signature },
    { seq: a.seq, hash: a.hash, signature: a.signature },
  );
  assert.equal(auditCheckpoint(), undefined);
  fill(1);
  assert.equal(auditCheckpoint()?.seq, 5);
  // Core's key changes: the head is signed again by the new one, and the chain still verifies
  setIdentity(generateIdentity());
  auditReanchor();
  const newest = listAuditAnchors().at(-1)!;
  assert.equal(newest.key, core.identity.pub);
  const v = verifyAuditChain();
  assert.equal(v.ok, true);
  assert.ok(v.anchors_other_key >= 1, 'anchors of the key before are counted apart');
});

test('retention: a signed pruned anchor first, then the delete; verification starts from it, and fails without it', () => {
  fresh();
  const day = 86_400_000;
  const t0 = Date.UTC(2026, 0, 1);
  mock.timers.enable({ apis: ['Date'], now: t0 });
  try {
    fill(4);
    mock.timers.setTime(t0 + 400 * day);
    fill(3);
    assert.equal(core.config.keep_audit_for_days, 365);
    assert.equal(pruneAudit(), 4);
    const rows = all();
    assert.deepEqual(
      rows.map((r) => r.seq),
      [5, 6, 7, 8],
    );
    assert.equal(rows.at(-1)!.action, 'audit.retention.pruned');
    const pruned = listAuditAnchors().filter((a) => a.kind === 'pruned');
    assert.equal(pruned.length, 1);
    assert.equal(pruned[0].seq, 4);
    assert.equal(pruned[0].hash, rows[0].prev_hash);
    assert.ok(anchorSigned(pruned[0]));
    const v = verifyAuditChain();
    assert.deepEqual({ ok: v.ok, first: v.first_seq, checked: v.checked }, { ok: true, first: 5, checked: 4 });
    // nothing more to prune; kept for ever when the setting is 0
    assert.equal(pruneAudit(), 0);
    core.db.kvSet('audit_settings', { keep_days: 0 });
    mock.timers.setTime(t0 + 4000 * day);
    assert.equal(pruneAudit(), 0);
    core.db.kvSet('audit_settings', { keep_days: 365 });
    // a sink that has not taken an event keeps it from being pruned
    core.db.run("INSERT INTO audit_sinks (id, name, kind, config, cursor, created_at) VALUES ('s1', 's1', 'webhook', '{}', 6, 0)");
    assert.equal(pruneAudit(), 2);
    assert.deepEqual(
      all()
        .map((r) => r.seq)
        .slice(0, 2),
      [7, 8],
    );
    assert.ok(verifyAuditChain().ok);
    // an event put back under the pruned mark is found
    dropTriggers();
    const back = { ...all()[0], seq: 6, id: 'put-back' };
    core.db.run(
      'INSERT INTO audit_events (seq, id, ts, action, outcome, actor_type, details, prev_hash, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      6,
      back.id,
      back.ts,
      back.action,
      back.outcome,
      back.actor_type,
      '{}',
      back.prev_hash,
      back.hash,
    );
    assert.equal(verifyAuditChain().ok, false);
    core.db.run("DELETE FROM audit_events WHERE id = 'put-back'");
    assert.ok(verifyAuditChain().ok);
    // the pruned anchors gone: the chain's beginning is unexplained
    core.db.run("DELETE FROM audit_anchors WHERE kind = 'pruned'");
    const v2 = verifyAuditChain();
    assert.deepEqual({ ok: v2.ok, why: v2.reason }, { ok: false, why: 'start' });
  } finally {
    mock.timers.reset();
  }
});

test('a restored database gets a signed restored anchor and an audit.chain.restored event, and verifies', async () => {
  fresh();
  fill(4);
  // a backup taken now, then more happens, then the backup is staged as RestoreCoreDatabase stages it
  const backup = join(dir, 'backup.db');
  await core.db.backup(backup);
  fill(3);
  assert.equal(all().length, 7);
  core.db.sql.close();
  copyFileSync(backup, join(dir, RESTORE_PENDING));
  writeFileSync(
    join(dir, 'restore-pending.json'),
    JSON.stringify({ file: 'vigil-backup.db', staged_at: Date.now(), staged_by: 'admin', staged_by_id: 'u1' }),
  );
  initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1' });
  assert.equal(core.db.restored?.file, 'vigil-backup.db');
  auditNoteRestore();
  const rows = all();
  // the three events after the backup are gone from this database; the chain says where it came back
  assert.deepEqual(
    rows.map((r) => r.action),
    ['auth.sign_out', 'auth.sign_out', 'auth.sign_out', 'auth.sign_out', 'audit.chain.restored'],
  );
  const a = listAuditAnchors().find((x) => x.kind === 'restored')!;
  assert.deepEqual({ seq: a.seq, hash: a.hash }, { seq: 4, hash: rows[3].hash });
  assert.ok(anchorSigned(a));
  assert.equal(rows[4].details.restored_file, 'vigil-backup.db');
  assert.equal(rows[4].actor_name, 'admin');
  assert.ok(verifyAuditChain().ok);
});

test('what may be written: registered names only, allow-listed details, no known secret value, a typed name only when an account has it', () => {
  fresh();
  assert.throws(() => audit({ action: 'made.up.name' as never }), /not a registered action/);
  setAuditScrubber(() => ['hunter2-secret-value', 'short']);
  const e = audit({
    action: 'secret.changed',
    actor: { ...SYSTEM_USER, id: 'u9', username: 'ada' },
    target: { type: 'Variable', id: 'DB_PASSWORD', name: 'DB_PASSWORD' },
    details: {
      operation: 'UpdateVariableValue',
      is_secret: true,
      summary: 'set to hunter2-secret-value',
      names: ['ok', 'has hunter2-secret-value in it'],
      value: 'hunter2-secret-value',
      password: 'x',
      nested: { a: 1 },
    } as never,
    user_agent: 'x'.repeat(1000),
  })!;
  assert.deepEqual(Object.keys(e.details).sort(), ['is_secret', 'names', 'operation', 'summary']);
  assert.equal(e.details.summary, '[hidden]');
  assert.deepEqual(e.details.names, ['ok', '[hidden]']);
  assert.equal(e.user_agent.length, 256);
  assert.ok(!JSON.stringify(all()).includes('hunter2-secret-value'));
  // a name that is a secret value is hidden too; a short value is not searched for (it would hide ordinary words)
  const named = audit({
    action: 'secret.changed',
    actor: null,
    target: { type: 'Variable', name: 'hunter2-secret-value' },
    details: { summary: 'a short word' },
  })!;
  assert.equal(named.target_name, '[hidden]');
  assert.equal(named.details.summary, 'a short word');
  setAuditScrubber(() => []);
  // the typed username
  assert.deepEqual(typedUsername('ada', true), { username: 'ada' });
  const unknown = typedUsername('Correct-Horse-Battery-Staple', false);
  assert.deepEqual(Object.keys(unknown), ['username_hash']);
  assert.match(unknown.username_hash as string, /^[0-9a-f]{32}$/);
  assert.equal(
    typedUsername('correct-horse-battery-staple', false).username_hash,
    unknown.username_hash,
    'the same name, whatever its case, hashes the same',
  );
  assert.notEqual(typedUsername('another', false).username_hash, unknown.username_hash);
  assert.deepEqual(typedUsername(undefined, false), {});
  assert.ok(verifyAuditChain().ok);
});

// ------------------------------------------------------------------ every write is decided
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
function sources(d = SRC): string[] {
  return readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : [],
  );
}

test('every recordWrite in Core is mirrored, audited by its handler, or listed as no security event', () => {
  const found = new Map<string, string>();
  const dynamic: string[] = [];
  for (const f of sources()) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/recordWrite\(\s*([^,]+),/g)) {
      const arg = m[1].trim();
      const lit = /^'([A-Za-z]+)'$/.exec(arg);
      if (lit) found.set(lit[1], f.slice(SRC.length));
      else if (!/^operation: string$/.test(arg)) dynamic.push(`${f.slice(SRC.length)}: ${arg}`);
    }
  }
  assert.ok(found.size > 80, `only ${found.size} recordWrite calls were found: the scan is broken`);
  const undecided = [...found].filter(([op]) => !AUDIT_MIRROR[op] && !AUDIT_DIRECT.has(op) && !NOT_SECURITY.has(op));
  assert.deepEqual(undecided, [], 'decide each in audit-map.ts: AUDIT_MIRROR, AUDIT_DIRECT or NOT_SECURITY');
  // the ones whose name is built: a resource's own writes (config, in Activity), a provider account's (mirrored by
  // name below), a terminal's command
  assert.deepEqual(dynamic.sort(), [
    'modules/provider-accounts.ts: `Create${kind}`',
    'modules/provider-accounts.ts: `Update${kind}`',
    'modules/resources-api.ts: `Copy${type}`',
    'modules/resources-api.ts: `Create${type}`',
    'modules/resources-api.ts: `Delete${type}`',
    'modules/resources-api.ts: `Rename${type}`',
    'modules/resources-api.ts: `Update${type}`',
    'modules/terminals.ts: operation',
  ]);
  for (const kind of ['GitAccount', 'RegistryAccount'])
    for (const verb of ['Create', 'Update']) assert.ok(AUDIT_MIRROR[`${verb}${kind}`], `${verb}${kind}`);
  // a terminal's command, by the API's call or the route of the same name (terminals.ts ranCommand): each decided
  const RAN = ['ExecuteTerminal', 'ExecuteContainerExec', 'ExecuteAppExec', 'ExecuteSandboxExec'];
  for (const op of RAN) assert.ok(NOT_SECURITY.has(op), op);
  // nothing is in two lists, and nothing mirrored or direct names a write that no longer exists
  for (const op of Object.keys(AUDIT_MIRROR)) assert.ok(!AUDIT_DIRECT.has(op) && !NOT_SECURITY.has(op), op);
  const known = (op: string) => found.has(op) || /^(Create|Update)(GitAccount|RegistryAccount)$/.test(op) || RAN.includes(op);
  assert.deepEqual(
    [...Object.keys(AUDIT_MIRROR), ...AUDIT_DIRECT, ...NOT_SECURITY].filter((op) => !known(op)),
    [],
  );
  // every action a write or an execution maps to is one Core may write today
  for (const a of [...Object.values(AUDIT_MIRROR), ...Object.values(AUDIT_EXECUTIONS)]) assert.ok(AUDIT_ACTIONS_IN_USE.includes(a), a);
});

test('every mirrored write writes its event, with the run it belongs to', () => {
  fresh();
  const admin = { ...SYSTEM_USER, id: 'u-admin', username: 'root-admin', service_user: false };
  for (const [op, action] of Object.entries(AUDIT_MIRROR)) {
    const before = all().length;
    const u = recordWrite(op, { type: 'System', id: '' }, admin, `did ${op}`, {}, { target: { type: 'User', id: 'u2', name: 'bob' } });
    const e = all().slice(before);
    assert.equal(e.length, 1, op);
    assert.deepEqual(
      {
        action: e[0].action,
        update: e[0].run_id,
        actor: e[0].actor_name,
        actor_type: e[0].actor_type,
        target: e[0].target_name,
        op: e[0].details.operation,
        outcome: e[0].outcome,
      },
      { action, update: u.id, actor: 'root-admin', actor_type: 'user', target: 'bob', op, outcome: 'success' },
    );
  }
  // one that is not a security event writes none; Core's own writes are the system's
  const n = all().length;
  recordWrite('CreateNetwork', { type: 'System', id: '' }, admin, 'made a network');
  assert.equal(all().length, n);
  recordWrite('RotateServerKeys', { type: 'System', id: '' }, SYSTEM_USER, 'rotated');
  assert.equal(all().at(-1)!.actor_type, 'system');
  // made with an API key: the event says which key, by its public id
  recordWrite(
    'CreateRole',
    { type: 'System', id: '' },
    { ...admin, key_scope: { key: 'K-public-id', name: 'ci', access: 'Manage', where: {}, person_admin: true } },
    'made a role',
  );
  assert.deepEqual(
    { type: all().at(-1)!.actor_type, credential: all().at(-1)!.credential },
    { type: 'api_key', credential: 'K-public-id' },
  );
  assert.ok(verifyAuditChain().ok);
});

test('the registry: every name has a group, reserved names are told apart, and the names the design fixed are there', () => {
  for (const name of [
    'auth.sign_in.succeeded',
    'auth.sign_in.failed',
    'auth.second_factor.failed',
    'auth.locked',
    'auth.sign_out',
    'session.created',
    'session.revoked',
    'session.expired_idle',
    'secret.revealed',
    'secret.exported',
    'secret.changed',
    'secret.rolled_back',
    'secret.shared',
    'secret.share_viewed',
    'secret.rotated',
    'variable.changed',
    'secrets.unlocked',
    'secrets.unlock_failed',
    'secrets.locked',
    'vault.rotated',
    'audit.exported',
    'audit.chain.verified',
    'user.admin_changed',
    'permission.changed',
    'api_key.created',
    'api_key.deleted',
  ]) {
    assert.ok(AUDIT_ACTIONS_IN_USE.includes(name as never), name);
  }
  // taken by approvals and break-glass (approvals.ts)
  for (const name of [
    'approval.requested',
    'approval.approved',
    'approval.rejected',
    'approval.expired',
    'approval.withdrawn',
    'approval.stale',
    'approval.bypassed',
    'break_glass.started',
    'break_glass.ended',
  ])
    assert.ok(AUDIT_ACTIONS_IN_USE.includes(name as never), name);
  // taken by CI trust and secret syncs (ci-trust.ts, secret-sync.ts)
  for (const name of ['oidc_trust.exchange.succeeded', 'oidc_trust.exchange.denied', 'oidc_trust.used', 'secret_sync.pushed'])
    assert.ok(AUDIT_ACTIONS_IN_USE.includes(name as never), name);
  for (const name of ['api_key.used_from_new_ip', 'backup.downloaded']) {
    assert.ok(AUDIT_ACTIONS_RESERVED.includes(name as never), `${name} is reserved for the feature that will write it`);
  }
  // taken by the features that write them now (the security policy, the account lifecycle, SCIM): no longer reserved
  for (const name of [
    'user.invited',
    'user.invitation_accepted',
    'user.transferred',
    'api_key.refused_network',
    'auth.unlocked',
    'policy.changed',
    'role.bound',
    'role.unbound',
    'scim.user.deactivated',
    'scim.token.created',
    'scim.request.denied',
  ]) {
    assert.ok(AUDIT_ACTIONS_IN_USE.includes(name as never), name);
  }
  assert.ok(!AUDIT_ACTIONS_RESERVED.some((n) => n.startsWith('scim.')));
  for (const name of Object.keys(AUDIT_ACTIONS)) assert.match(name, /^[a-z_]+(\.[a-z_]+){1,2}$/);
  assert.equal(isAuditAction('toString'), false);
  // no source file writes an audit action that is not in the registry
  for (const f of sources()) {
    for (const m of readFileSync(f, 'utf8').matchAll(/action: '([a-z_]+(?:\.[a-z_]+)+)'/g))
      assert.ok(isAuditAction(m[1]), `${f.slice(SRC.length)} writes ${m[1]}`);
  }
});

test('an export holds the events and the anchors that cover them; a CSV cell is never a formula', () => {
  fresh();
  audit({
    action: 'auth.sign_in.failed',
    outcome: 'failure',
    actor: null,
    target: { type: 'User', name: "=cmd|' /C calc'!A0" },
    details: { summary: '+1+1', method: '@SUM(1)' },
  });
  fill(2);
  auditCheckpoint();
  const j = exportAuditText({ from: 0, to: Date.now() + 1000, format: 'jsonl' });
  const lines = j.text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    { header: lines[0].vigil_audit_export, events: lines[0].events, key: lines[0].core_public_key },
    { header: 1, events: 4, key: core.identity.pub },
  );
  assert.deepEqual(
    lines.slice(1, 5).map((l) => l.seq),
    [1, 2, 3, 4],
  );
  assert.equal(lines.filter((l) => l.anchor).length, 1);
  assert.equal(j.anchors, 1);
  // every exported event still hashes to what it says
  for (const e of lines.slice(1, 5)) {
    const { hash, ...rest } = e as AuditEvent;
    assert.equal(auditHash(rest), hash);
  }
  const c = exportAuditText({ from: 0, to: Date.now() + 1000, format: 'csv' });
  const rows = c.text.trim().split('\n');
  assert.equal(rows.length, 1 + 4 + 1);
  assert.match(rows[0], /^record,seq,ts,time,action,/);
  assert.match(rows[1], /"'=cmd\|/);
  assert.doesNotMatch(c.text, /(^|,)"[=+@-]/m);
  assert.match(rows.at(-1)!, /^"anchor","3",/);
});

test('syslog: RFC 5424 with structured data and the JSON as the message, framed by octet count (RFC 5425)', () => {
  fresh();
  const e = audit({
    action: 'auth.sign_in.failed',
    outcome: 'failure',
    actor: null,
    target: { type: 'User', id: 'u1', name: 'ada "the" ]\\ lovelace' },
    details: { method: 'password', summary: 'ünïcödé' },
    ip: '10.0.0.7',
  })!;
  const msg = syslogMessage(e, 'core.example');
  const m = /^<(\d+)>1 (\S+) (\S+) (\S+) (\d+) (\S+) (\[.*?[^\\]\]) (\{.*\})$/.exec(msg);
  assert.ok(m, msg);
  // facility 13 (log audit), severity 4 (warning) for a failure
  assert.equal(Number(m[1]), 13 * 8 + 4);
  assert.equal(new Date(m[2]).getTime(), e.ts);
  assert.deepEqual([m[3], m[4], m[6]], ['core.example', 'vigil', 'auth.sign_in.failed']);
  assert.ok(m[7].startsWith(`[${SD_ID} seq="${e.seq}" action="auth.sign_in.failed" outcome="failure"`));
  assert.ok(m[7].includes('target="ada \\"the\\" \\]\\\\ lovelace"'), m[7]);
  assert.deepEqual(JSON.parse(m[8]), e);
  assert.equal(Number(/^<(\d+)>/.exec(syslogMessage({ ...e, outcome: 'success' }))![1]), 13 * 8 + 6);
  assert.equal(Number(/^<(\d+)>/.exec(syslogMessage({ ...e, outcome: 'denied' }))![1]), 13 * 8 + 5);
  // the frame counts bytes, not characters
  const frame = syslogFrame(msg);
  const len = Number(frame.slice(0, frame.indexOf(' ')));
  assert.equal(len, Buffer.byteLength(msg, 'utf8'));
  assert.ok(len > msg.length);
});

test('the last day includes its boundary, distinct people and the latest access changes beyond a page of unrelated events', (t) => {
  fresh();
  const day = 86_400_000;
  const now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: now - day - 1 });
  const signIn = (id: string) => audit({ action: 'auth.sign_in.succeeded', actor: { type: 'user', id } });
  signIn('yesterday');
  t.mock.timers.tick(1);
  signIn('first');
  t.mock.timers.tick(day);
  signIn('first');
  signIn('second');
  audit({ action: 'auth.sign_in.failed', outcome: 'failure' });
  audit({ action: 'auth.second_factor.failed', outcome: 'failure' });
  audit({ action: 'auth.locked' });
  audit({ action: 'permission.changed' });
  audit({ action: 'user.disabled' });
  audit({ action: 'role.created' });
  audit({ action: 'oidc_trust.exchange.denied', outcome: 'denied' });
  audit({ action: 'permission.changed' });
  for (let i = 0; i < 501; i++) audit({ action: 'session.revoked' });
  const { changes, ...summary } = auditSummary();
  assert.deepEqual(summary, { from: now - day, to: now, sign_ins: 3, people: 2, failed: 2, locked: 1, refused: 1 });
  assert.deepEqual(
    changes.map((c) => c.group),
    ['permission', 'role', 'user'],
  );
  assert.deepEqual(Object.keys(changes[0]!).sort(), ['action', 'actor_id', 'actor_name', 'group', 'id', 'ts']);
});

test('a name cut through an emoji is stored as it is hashed; what 1.1.3 stored with half of one is told from a changed event', () => {
  fresh();
  for (const n of [198, 199, 200])
    audit({ action: 'api_key.created', actor: null, target: { type: 'ApiKey', id: 'k', name: `${'n'.repeat(n)}🔑 and on` } });
  audit({
    action: 'api_key.created',
    actor: null,
    target: { type: 'ApiKey', id: 'k', name: 'half \ud83d' },
    details: { key_name: 'half \ud83d' },
  });
  assert.deepEqual([verifyAuditChain().ok, verifyAuditChain().cut], [true, undefined]);
  assert.equal(all()[1]!.target_name, 'n'.repeat(199), 'the half is left out');
  // as 1.1.3 wrote one: hashed with the half, which SQLite keeps as U+FFFD
  dropTriggers();
  const last = all().at(-1)!;
  const { hash: _h, ...rest } = last;
  const was = { ...rest, target_name: `${'n'.repeat(199)}\ud83d` };
  core.db.run('UPDATE audit_events SET target_name = ?, hash = ? WHERE seq = ?', was.target_name, auditHash(was), last.seq);
  assert.ok(all().at(-1)!.target_name.endsWith('\ufffd'));
  fill(2);
  const v = verifyAuditChain();
  assert.deepEqual([v.ok, v.checked, v.cut, v.cut_at], [true, 6, 1, [4]], 'said, and verified past it');
  // the same row with anything else changed is a changed event
  core.db.run("UPDATE audit_events SET outcome = 'denied' WHERE seq = 4");
  const t = verifyAuditChain();
  assert.deepEqual([t.ok, t.broken_at, t.reason], [false, 4, 'hash']);
});
