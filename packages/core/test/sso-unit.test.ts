/** Sign-in providers, the pure parts: where a sign-in may land, which addresses a provider may have, userinfo fields. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeNext, slug } from '../src/sign-in.ts';
import { providerUrl, providerRequest } from '../src/sso-http.ts';
import { at, pkceChallenge, ALGS } from '../src/sso-protocol.ts';
import { providerOfMethod, signInMethod } from '@vigil/shared';

test('safeNext: a path on Vigil, and nothing else', () => {
  for (const ok of ['/', '/apps', '/apps/abc?tab=logs#x', '/settings/users?show=waiting']) assert.equal(safeNext(ok), ok);
  for (const bad of [
    '//evil.example.com',
    '/\\evil.example.com',
    'https://evil.example.com',
    'evil.example.com',
    '',
    undefined,
    42,
    '/a\nb',
    '/a\\b',
    '/auth/logout',
    '/auth',
    '/api/v1/DeleteUser',
    '/api/v1/X',
    '/api/v1/GetUser',
    '/listener/x',
    'javascript:alert(1)',
    `/${'a'.repeat(2000)}`,
    '/\t/evil.example.com',
    '\\/evil.example.com',
  ]) {
    assert.equal(safeNext(bad), '/', JSON.stringify(bad));
  }
  // an encoded path stays a path on this site
  assert.equal(safeNext('/a/..%2f..%2fauth'), '/a/..%2f..%2fauth');
  assert.equal(safeNext('/a/../auth/logout'), '/', 'dots are resolved before the auth routes are refused');
});

test('provider addresses: https, or plain http on this machine only; no login, no fragment', () => {
  for (const ok of [
    'https://id.example.com/realms/main',
    'https://10.0.0.5/o',
    'http://127.0.0.1:9000/x',
    'http://localhost:8080',
    'http://[::1]:5556/',
  ])
    assert.doesNotThrow(() => providerUrl(ok, 'x'), ok);
  for (const bad of [
    'http://id.example.com',
    'http://10.0.0.5',
    'http://127.0.0.1.example.com',
    'http://localhost.example.com',
    'ftp://id.example.com',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://u:p@id.example.com',
    'https://id.example.com/#x',
    '',
    'not a url',
    undefined,
    {},
  ]) {
    assert.throws(() => providerUrl(bad, 'The issuer'), /The issuer/, JSON.stringify(bad));
  }
});

test('a provider on a link-local or metadata address is never connected to; a private one is allowed past the guard', async () => {
  await assert.rejects(providerRequest('https://169.254.169.254/latest/meta-data', { what: 'x' }), /does not connect to/);
  await assert.rejects(providerRequest('https://[fe80::1]/x', { what: 'x' }), /does not connect to/);
  await assert.rejects(providerRequest('https://metadata.google.internal/x', { what: 'x' }), /does not connect to/);
  await assert.rejects(providerRequest('https://0.0.0.0/x', { what: 'x' }), /does not connect to/);
  // loopback: reached (nothing listens: an unreachable provider, not a refused address)
  await assert.rejects(providerRequest('http://127.0.0.1:1/x', { what: 'x' }), (e: any) => e.kind === 'unreachable');
});

test('userinfo fields by path: own properties only', () => {
  const o = { id: 7, data: { user: { id: 'u1' } }, list: [1] };
  assert.equal(at(o, 'id'), 7);
  assert.equal(at(o, 'data.user.id'), 'u1');
  for (const p of ['nope', 'data.nope.id', 'list.0', 'toString', '__proto__', 'constructor.name', 'data.__proto__'])
    assert.equal(at(o, p), undefined, p);
});

test('PKCE is S256 (RFC 7636 appendix B); the algorithms an ID token may use are asymmetric; methods and ids', () => {
  assert.equal(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  assert.ok(!ALGS.some((a) => a.startsWith('HS') || a === 'none'));
  assert.equal(signInMethod({ kind: 'oidc', id: 'authentik' }), 'oidc:authentik');
  assert.deepEqual(providerOfMethod('oauth2:gh'), { kind: 'oauth2', id: 'gh' });
  for (const m of ['password', 'oidc', 'oidc:', 'oidc:Bad Id', 'saml:x', '']) assert.equal(providerOfMethod(m), undefined, m);
  assert.equal(slug('Entra ID'), 'entra-id');
  assert.equal(slug('  Ünïcode & Co. '), 'unicode-co');
});
