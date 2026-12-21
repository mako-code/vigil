/**
 * Encrypted backups: the one format every backup Vigil writes is kept in (Core's database copies, a
 * volume's archive and its manifest), streamed both ways, never held whole.
 *
 * The backup key is an X25519 key pair. Whoever writes a backup needs only its public half (an agent backing a volume
 * up never holds anything that opens a backup); whoever opens one needs the private half (Core), or the one backup's
 * file key Core unwraps for it (an agent restoring that backup, and nothing else).
 *
 *   file          = MAGIC (8 bytes, "VIGILBK1") | header length (u32, big-endian) | header (JSON, readable) | chunks
 *   header        = { v: 1, alg, kind, key_id, eph, wrap, salt, chunk }: key_id names the backup key that opens it
 *                   (readable, so Vigil knows which key to use without opening anything)
 *   file key      = 32 random bytes, one per backup (a volume's archive and its manifest share it)
 *   wrap          = AES-256-GCM(HKDF-SHA256(X25519(eph, recipient), eph_pub | recipient_pub, "vigil-backup wrap v1"), file key)
 *                   with a fresh ephemeral key pair per file, so the wrapping key is used once (a zero nonce is safe)
 *   payload key   = HKDF-SHA256(file key, salt, "vigil-backup payload v1"), salt 16 random bytes per file
 *   chunk         = AES-256-GCM(payload key, nonce = counter (11 bytes, big-endian) | last (1 byte), plaintext ≤ 64 KiB)
 *                   with the header's SHA-256 as additional data: every chunk is bound to its place, to whether it is
 *                   the last, and to the header it came with. A chunk changed, moved, dropped or added, a file cut
 *                   short or with bytes after its last chunk, or a header swapped is refused.
 *
 * The key file (keys/backup.key, keys/old/backup-<id>.key) is text: a comment line and `VIGIL-BACKUP-KEY-1:<private
 * key, base64url>`. The key id is a hash of the public key (it says nothing about the private one).
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  timingSafeEqual,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

const BACKUP_MAGIC = Buffer.from('VIGILBK1', 'latin1');
export const BACKUP_CHUNK = 64 * 1024;
const TAG = 16;
const HEADER_MAX = 16 * 1024;
const ALG = 'X25519-HKDF-SHA256/AES-256-GCM-STREAM-64K';
/** the file name ending an encrypted backup carries */
export const ENCRYPTED_EXT = '.vgb';

export type BackupKind = 'core-database' | 'volume-archive' | 'volume-manifest';

export interface BackupHeader {
  v: 1;
  alg: string;
  kind: BackupKind;
  key_id: string;
  /** the ephemeral public key (base64) */
  eph: string;
  /** the file key, wrapped (base64) */
  wrap: string;
  /** the payload key's salt (base64) */
  salt: string;
  chunk: number;
}

export interface BackupKey {
  /** a hash of the public key: names the key, says nothing about it */
  id: string;
  /** the public half (32 bytes raw) */
  public: Buffer;
  /** the private half (32 bytes raw) */
  private: Buffer;
}

class BackupCryptError extends Error {}

// ------------------------------------------------------------------ keys
const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');
const privObj = (raw: Buffer): KeyObject => createPrivateKey({ key: Buffer.concat([PKCS8_X25519, raw]), format: 'der', type: 'pkcs8' });
const pubObj = (raw: Buffer): KeyObject => createPublicKey({ key: Buffer.concat([SPKI_X25519, raw]), format: 'der', type: 'spki' });
const rawPublicOf = (priv: KeyObject): Buffer =>
  (createPublicKey(priv).export({ format: 'der', type: 'spki' }) as Buffer).subarray(SPKI_X25519.length);

/** A key's id from its public half: 16 hex digits. */
const backupKeyId = (pub: Buffer) => createHash('sha256').update('vigil-backup-key-id:').update(pub).digest('hex').slice(0, 16);
/** The id in groups of four, as the UI shows it (`3f2a 91c0 7b44 e2d1`). */
export const fingerprint = (id: string) => id.match(/.{1,4}/g)?.join(' ') ?? id;

export function newBackupKey(): BackupKey {
  const { privateKey } = generateKeyPairSync('x25519');
  const priv = (privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).subarray(PKCS8_X25519.length);
  return keyFromPrivate(Buffer.from(priv));
}

export function keyFromPrivate(priv: Buffer): BackupKey {
  if (priv.length !== 32) throw new BackupCryptError('A backup key is 32 bytes');
  const pub = rawPublicOf(privObj(priv));
  return { id: backupKeyId(pub), public: pub, private: priv };
}

const KEY_LINE = /^VIGIL-BACKUP-KEY-1:([A-Za-z0-9_-]{43})\s*$/m;
/** The key file's text: a line saying what it is, then the key. */
export function backupKeyText(k: BackupKey, made = new Date()): string {
  return `# Vigil backup key ${fingerprint(k.id)}, made ${made.toISOString()}. Keep it apart from the backups it opens: without it they cannot be read.\nVIGIL-BACKUP-KEY-1:${k.private.toString('base64url')}\n`;
}
/** A key file's text read back, or null when it holds no backup key. */
export function parseBackupKey(text: string): BackupKey | null {
  const m = KEY_LINE.exec(String(text ?? ''));
  if (!m) return null;
  const raw = Buffer.from(m[1]!, 'base64url');
  return raw.length === 32 ? keyFromPrivate(raw) : null;
}

// ------------------------------------------------------------------ the header
function headerBytes(h: BackupHeader): Buffer {
  const json = Buffer.from(JSON.stringify(h), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(json.length);
  return Buffer.concat([BACKUP_MAGIC, len, json]);
}

const wrapKeyOf = (shared: Buffer, eph: Buffer, recipient: Buffer) =>
  Buffer.from(hkdfSync('sha256', shared, Buffer.concat([eph, recipient]), 'vigil-backup wrap v1', 32));
const payloadKeyOf = (fileKey: Buffer, salt: Buffer) => Buffer.from(hkdfSync('sha256', fileKey, salt, 'vigil-backup payload v1', 32));

/** A new header for one file: the file key wrapped to the recipient's public key. */
function makeHeader(recipient: { id: string; public: Buffer }, fileKey: Buffer, kind: BackupKind): BackupHeader {
  if (fileKey.length !== 32) throw new BackupCryptError('A file key is 32 bytes');
  if (recipient.public.length !== 32) throw new BackupCryptError('A backup key’s public half is 32 bytes');
  const eph = generateKeyPairSync('x25519');
  const ephPub = rawPublicOf(eph.privateKey);
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: pubObj(recipient.public) });
  const c = createCipheriv('aes-256-gcm', wrapKeyOf(shared, ephPub, recipient.public), Buffer.alloc(12));
  const wrap = Buffer.concat([c.update(fileKey), c.final(), c.getAuthTag()]);
  return {
    v: 1,
    alg: ALG,
    kind,
    key_id: recipient.id,
    eph: ephPub.toString('base64'),
    wrap: wrap.toString('base64'),
    salt: randomBytes(16).toString('base64'),
    chunk: BACKUP_CHUNK,
  };
}

/** The file key inside a header, with the backup key (one of `keys`, by id). Throws in words. */
export function unwrapFileKey(h: BackupHeader, keys: BackupKey | BackupKey[]): Buffer {
  const list = Array.isArray(keys) ? keys : [keys];
  const k = list.find((x) => x.id === h.key_id);
  if (!k)
    throw new BackupCryptError(
      `This backup was encrypted with the backup key ${fingerprint(h.key_id)}, which is not here. Add that key (Settings, Backups) to open it.`,
    );
  const eph = Buffer.from(h.eph, 'base64');
  const wrap = Buffer.from(h.wrap, 'base64');
  if (eph.length !== 32 || wrap.length !== 32 + TAG) throw new BackupCryptError('The backup’s header is damaged');
  const shared = diffieHellman({ privateKey: privObj(k.private), publicKey: pubObj(eph) });
  try {
    const d = createDecipheriv('aes-256-gcm', wrapKeyOf(shared, eph, k.public), Buffer.alloc(12));
    d.setAuthTag(wrap.subarray(32));
    return Buffer.concat([d.update(wrap.subarray(0, 32)), d.final()]);
  } catch {
    throw new BackupCryptError(
      `The backup key ${fingerprint(k.id)} does not open this backup (its header was changed, or it is not this key's)`,
    );
  }
}

/**
 * Whether a header (as kept, base64 JSON) is this backup key's and wraps exactly this file key. Core picks a
 * volume backup's file key and checks the header the agent answers with before it records it: a header copied from
 * another backup (another server's, in a shared bucket) wraps another key and is refused, so Core never unwraps for an
 * agent a backup that agent did not make.
 */
export function headerWraps(b64: string, key: BackupKey, fileKey: Buffer): boolean {
  try {
    const h = headerFromB64(b64);
    if (h.key_id !== key.id) return false;
    const got = unwrapFileKey(h, key);
    return got.length === fileKey.length && timingSafeEqual(got, fileKey);
  } catch {
    return false;
  }
}

/** Read the header off the start of a file (its first bytes), or null when it does not start with the magic. */
export function readHeader(head: Buffer): { header: BackupHeader; length: number } | null {
  if (head.length < 12 || !head.subarray(0, 8).equals(BACKUP_MAGIC)) return null;
  const n = head.readUInt32BE(8);
  if (n > HEADER_MAX) throw new BackupCryptError('The backup’s header is damaged (too long)');
  if (head.length < 12 + n) throw new BackupCryptError('The backup’s header is cut short');
  let h: BackupHeader;
  try {
    h = JSON.parse(head.toString('utf8', 12, 12 + n)) as BackupHeader;
  } catch {
    throw new BackupCryptError('The backup’s header is damaged (not JSON)');
  }
  if (h?.v !== 1 || h.alg !== ALG || h.chunk !== BACKUP_CHUNK || !/^[0-9a-f]{16}$/.test(String(h.key_id)))
    throw new BackupCryptError('The backup was written in a form this Vigil does not read');
  return { header: h, length: 12 + n };
}
export const isEncrypted = (head: Buffer) => head.length >= 8 && head.subarray(0, 8).equals(BACKUP_MAGIC);

const nonce = (n: number, last: boolean) => {
  const b = Buffer.alloc(12);
  b.writeUIntBE(Math.floor(n / 2 ** 32), 3, 3);
  b.writeUInt32BE(n % 2 ** 32, 6);
  b[11] = last ? 1 : 0;
  return b;
};

// ------------------------------------------------------------------ streams
/**
 * Encrypts what passes: the header first, then 64 KiB chunks. A chunk goes out once the next byte is known to come (so
 * the last one is marked last); an empty input is one empty last chunk.
 */
export class EncryptStream extends Transform {
  readonly header: BackupHeader;
  private key: Buffer;
  private aad: Buffer;
  private pending: Buffer[] = [];
  private pendingLen = 0;
  private n = 0;
  private started = false;
  private head: Buffer;
  /** bytes of plaintext in */
  bytesIn = 0;

  constructor(recipient: { id: string; public: Buffer }, fileKey: Buffer, kind: BackupKind) {
    super();
    this.header = makeHeader(recipient, fileKey, kind);
    this.head = headerBytes(this.header);
    this.aad = createHash('sha256').update(this.head).digest();
    this.key = payloadKeyOf(fileKey, Buffer.from(this.header.salt, 'base64'));
  }
  /** the header's bytes as written (base64): what Core keeps to unwrap the file key later */
  headerB64() {
    return Buffer.from(JSON.stringify(this.header)).toString('base64');
  }
  private seal(plain: Buffer, last: boolean): Buffer {
    const c = createCipheriv('aes-256-gcm', this.key, nonce(this.n++, last));
    c.setAAD(this.aad);
    return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  }
  private start() {
    if (!this.started) {
      this.started = true;
      this.push(this.head);
    }
  }
  override _transform(chunk: Buffer, _e: BufferEncoding, cb: TransformCallback) {
    this.start();
    this.bytesIn += chunk.length;
    this.pending.push(chunk);
    this.pendingLen += chunk.length;
    if (this.pendingLen > BACKUP_CHUNK) {
      let all = Buffer.concat(this.pending);
      // keep at least one byte back: the last chunk is only known at the end
      while (all.length > BACKUP_CHUNK) {
        this.push(this.seal(all.subarray(0, BACKUP_CHUNK), false));
        all = all.subarray(BACKUP_CHUNK);
      }
      this.pending = [all];
      this.pendingLen = all.length;
    }
    cb();
  }
  override _flush(cb: TransformCallback) {
    this.start();
    this.push(this.seal(Buffer.concat(this.pending), true));
    this.pending = [];
    cb();
  }
}

/**
 * Decrypts a file in the format above. `open` gets the header and answers the file key (from the backup key, or the
 * one Core sent); a header other than `expect` (when given) is refused. Every chunk is checked before its bytes go on.
 */
export class DecryptStream extends Transform {
  header: BackupHeader | null = null;
  private open: (h: BackupHeader) => Buffer;
  private key: Buffer | null = null;
  private aad: Buffer | null = null;
  private buf: Buffer = Buffer.alloc(0);
  private n = 0;
  private done = false;
  private kind?: BackupKind;
  bytesOut = 0;

  constructor(open: (h: BackupHeader) => Buffer, o: { kind?: BackupKind } = {}) {
    super();
    this.open = open;
    this.kind = o.kind;
  }
  private chunk(c: Buffer, last: boolean) {
    const d = createDecipheriv('aes-256-gcm', this.key!, nonce(this.n++, last));
    d.setAAD(this.aad!);
    d.setAuthTag(c.subarray(c.length - TAG));
    let out: Buffer;
    try {
      out = Buffer.concat([d.update(c.subarray(0, c.length - TAG)), d.final()]);
    } catch {
      throw new BackupCryptError(`The backup is damaged or was changed: chunk ${this.n} does not pass its check`);
    }
    this.bytesOut += out.length;
    if (out.length) this.push(out);
  }
  private consume(): void {
    if (!this.header) {
      if (this.buf.length < 12) return;
      if (!this.buf.subarray(0, 8).equals(BACKUP_MAGIC)) throw new BackupCryptError('That is not an encrypted Vigil backup');
      const n = this.buf.readUInt32BE(8);
      if (n > HEADER_MAX) throw new BackupCryptError('The backup’s header is damaged (too long)');
      if (this.buf.length < 12 + n) return;
      const r = readHeader(this.buf.subarray(0, 12 + n))!;
      if (this.kind && r.header.kind !== this.kind)
        throw new BackupCryptError(`That is not ${this.kind.replace('-', ' ')} (it is a ${r.header.kind.replace('-', ' ')})`);
      const fileKey = this.open(r.header);
      this.header = r.header;
      this.aad = createHash('sha256').update(this.buf.subarray(0, r.length)).digest();
      this.key = payloadKeyOf(fileKey, Buffer.from(r.header.salt, 'base64'));
      this.buf = this.buf.subarray(r.length);
    }
    const full = BACKUP_CHUNK + TAG;
    if (this.done && this.buf.length) throw new BackupCryptError('The backup has bytes after its end: it was changed');
    // a full chunk is not the last while more bytes follow it
    while (this.buf.length > full) {
      this.chunk(this.buf.subarray(0, full), false);
      this.buf = this.buf.subarray(full);
    }
  }
  override _transform(c: Buffer, _e: BufferEncoding, cb: TransformCallback) {
    try {
      this.buf = this.buf.length ? Buffer.concat([this.buf, c]) : c;
      this.consume();
      cb();
    } catch (e) {
      cb(e as Error);
    }
  }
  override _flush(cb: TransformCallback) {
    try {
      this.consume();
      if (!this.header) throw new BackupCryptError('The backup is cut short (no header)');
      if (this.buf.length < TAG) throw new BackupCryptError('The backup is cut short: its last chunk is missing');
      this.chunk(this.buf, true);
      this.buf = Buffer.alloc(0);
      this.done = true;
      cb();
    } catch (e) {
      cb(e as Error);
    }
  }
}

/** The opener for a DecryptStream with backup keys at hand (Core). */
export const withKeys = (keys: BackupKey[]) => (h: BackupHeader) => unwrapFileKey(h, keys);
/** The opener with one file key at hand (an agent restoring what Core unwrapped for it). */
export const withFileKey = (fileKey: Buffer, keyId?: string) => (h: BackupHeader) => {
  if (keyId && h.key_id !== keyId)
    throw new BackupCryptError(`This backup's key (${fingerprint(h.key_id)}) is not the one recorded for it (${fingerprint(keyId)})`);
  return fileKey;
};

/** A header Core kept (base64 JSON, as EncryptStream.headerB64), read back. */
export function headerFromB64(b64: string): BackupHeader {
  const h = JSON.parse(Buffer.from(String(b64 ?? ''), 'base64').toString('utf8')) as BackupHeader;
  if (h?.v !== 1 || h.alg !== ALG) throw new BackupCryptError('The recorded header is not one this Vigil reads');
  return h;
}

/** Whole-buffer forms, for small things (a manifest) and tests. */
export function encryptBuffer(
  recipient: { id: string; public: Buffer },
  fileKey: Buffer,
  kind: BackupKind,
  plain: Buffer,
): Promise<Buffer> {
  return collect(new EncryptStream(recipient, fileKey, kind), plain);
}
export function decryptBuffer(open: (h: BackupHeader) => Buffer, data: Buffer, kind?: BackupKind): Promise<Buffer> {
  return collect(new DecryptStream(open, { kind }), data);
}
function collect(t: Transform, input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const out: Buffer[] = [];
    t.on('data', (d: Buffer) => out.push(d));
    t.on('error', reject);
    t.on('end', () => resolve(Buffer.concat(out)));
    t.end(input);
  });
}
