/**
 * Deploy safety, part C: a secret is hidden in the forms it travels in (URL-encoded, JSON-escaped, base64 and base64url
 * at every alignment, as inside a Basic-auth header), and short values cause no false positives.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { redact, redactionForms } from '../src/text.ts';

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const b64url = (s: string) => b64(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

test('C: a secret inside a Basic-auth header is hidden at every alignment, in base64 and base64url', () => {
  const secret = 'S3cr3t+Pa/ss?w0rd';
  for (const user of ['a', 'ab', 'abc', 'admin', 'deploy-bot']) {
    const header = `Authorization: Basic ${b64(`${user}:${secret}`)}`;
    const out = redact(header, [secret]);
    assert.notEqual(out, header, `${user}: the header was not touched`);
    assert.match(out, /«secret»/);
    // what is left decodes to the user and at most two bytes of the secret at each end
    const left = out.slice('Authorization: Basic '.length).split('«secret»').join('');
    assert.ok(left.length <= 12 + Math.ceil(user.length / 3) * 4, `${user}: too much left: ${out}`);
    for (let i = 0; i + 6 <= secret.length; i++)
      assert.ok(
        !atob(left.replace(/[^A-Za-z0-9+/]/g, '').slice(0, Math.floor(left.length / 4) * 4) || '').includes(secret.slice(i, i + 6)),
        `${user}: ${secret.slice(i, i + 6)} still readable`,
      );
    const url = `token=${b64url(`${user}:${secret}`)}`;
    assert.match(redact(url, [secret]), /«secret»/, `${user}: base64url`);
  }
  // the whole value encoded on its own
  assert.equal(redact(`X-Token: ${b64(secret)}`, [secret]), 'X-Token: «secret»');
});

test('C: a secret in a URL and in a JSON string is hidden', () => {
  const secret = 'p@ss w/rd&"quote"\\back';
  const url = `https://deploy:${encodeURIComponent(secret)}@git.example.com/repo.git?token=${encodeURIComponent(secret).replace(/%20/g, '+')}`;
  const outUrl = redact(url, [secret]);
  assert.ok(!outUrl.includes(encodeURIComponent(secret)), outUrl);
  assert.ok(!outUrl.includes('ss%20w%2Frd'), outUrl);
  assert.equal(outUrl, 'https://deploy:«secret»@git.example.com/repo.git?token=«secret»');
  // lower-case escapes, as some clients write them
  const lower = encodeURIComponent(secret).replace(/%[0-9A-F]{2}/g, (x) => x.toLowerCase());
  assert.equal(redact(`u=${lower}`, [secret]), 'u=«secret»');
  const json = JSON.stringify({ user: 'deploy', password: secret, nested: { again: secret } });
  const outJson = redact(json, [secret]);
  assert.equal(outJson, '{"user":"deploy","password":"«secret»","nested":{"again":"«secret»"}}');
  // and as it is
  assert.equal(redact(`echo ${secret}`, [secret]), 'echo «secret»');
});

test('C: short values cause no false positives', () => {
  // under 3 characters: never redacted (the floor kept from before)
  assert.equal(redact('ab abab', ['ab']), 'ab abab');
  // 3 characters: as it is only; its base64 (4 characters) never is
  assert.equal(redact('a2V5 key', ['key']), 'a2V5 «secret»');
  // no encoded piece shorter than 8 characters is matched
  for (const s of ['abcdefg', 'pass1', 'x7Q', 'hunter2']) {
    const forms = redactionForms([s]).filter((f) => f !== s);
    assert.ok(
      forms.every((f) => f.length >= 8 || f.includes(s.slice(0, 3))),
      `${s}: ${forms.join(' ')}`,
    );
  }
  // base64 blobs that do not hold a secret are left alone, whatever few characters they share with its encodings
  for (const s of ['bcdefg', 'pass1', 'hunter2']) {
    for (const text of ['totally unrelated content, kept as it is', 'bcdef passw hunt 2', 'aGVsbG8gd29ybGQ=']) {
      const blob = b64(text);
      assert.equal(redact(blob, [s]), blob, `${s} in ${text}`);
    }
  }
  // ordinary text around a short secret's encodings stays as it was
  assert.equal(redact('The YWJj quick fox', ['abc']), 'The YWJj quick fox');
});

test('each line of a multi-line secret is hidden alone, whatever prefix it carries', () => {
  const key = '{\n  "type": "service_account",\n  "private_key_id": "fix13b0123456789abcdef",\n  "x": 1\n}';
  const out = redact('Step 3: "private_key_id": "fix13b0123456789abcdef",\n#7 0.21   "private_key_id": "fix13b0123456789abcdef",', [key]);
  assert.ok(!out.includes('fix13b0123456789abcdef'), out);
  // a line under 8 characters is not hidden alone ("x": 1 and the braces would hide ordinary text)
  assert.equal(redact('"x": 1 {', [key]), '"x": 1 {');
  // a one-line secret is as before
  assert.deepEqual(redactionForms(['fix13b-one-line-secret']).includes('fix13b-one-line-secret'), true);
});

test('hex, \\u-escaped JSON and base64 wrapped at 76 or 64 columns are hidden', () => {
  // hex: xxd -p and hexdump (contiguous), od -tx1 (pairs), either case
  const s = 'fix13b-hex-secret-value';
  const hex = Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, '0'));
  for (const h of [hex.join(''), hex.join('').toUpperCase(), hex.join(' '), hex.join(' ').toUpperCase()]) {
    assert.equal(redact(`dump: ${h} end`, [s]), 'dump: «secret» end', h);
  }
  // \u escapes: Python's ensure_ascii, Go's HTML-safe JSON (Docker's), both, in either case
  const pw = 'fix13b-pässwörd&<x>';
  for (const text of [
    '{"pw": "fix13b-p\\u00e4ssw\\u00f6rd&<x>"}',
    '{"pw":"fix13b-pässwörd\\u0026\\u003cx\\u003e"}',
    '{"pw":"fix13b-p\\u00E4ssw\\u00F6rd\\u0026\\u003Cx\\u003E"}',
  ]) {
    assert.ok(!redact(text, [pw]).includes('fix13b'), `${text} → ${redact(text, [pw])}`);
  }
  // base64 wrapped at 76 (base64, MIME) and 64 (PEM, openssl) columns, the value at the start of the blob or inside it
  const long = `fix13b-${'k'.repeat(30)}-wrapped-secret-of-67-bytes-xy`;
  assert.equal(new TextEncoder().encode(long).length, 67);
  const wrap = (b: string, w: number) => b.match(new RegExp(`.{1,${w}}`, 'g'))!.join('\n');
  for (const blob of [long, `user:${long}`, `{"auth":"${long}"}`]) {
    for (const w of [76, 64]) {
      const text = wrap(b64(blob), w);
      const out = redact(text, [long]);
      // every line that holds 12 bytes or more of the value is hidden
      for (const line of out.split('\n')) assert.ok(line.length < 20 || line.includes('«secret»'), `${blob} at ${w}: ${out}`);
    }
  }
  // short values still have no such forms
  assert.ok(!redactionForms(['abc12']).some((f) => /^[0-9a-f]+$/.test(f) && f.length >= 10));
});

test('C: it runs in the browser too: no Buffer in the shared text helpers', () => {
  const src = readFileSync(new URL('../src/text.ts', import.meta.url), 'utf8');
  assert.ok(!/\bBuffer\.(from|alloc|concat)/.test(src));
});
