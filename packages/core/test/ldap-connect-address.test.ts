/**
 * Directory sign-in connects to the address the address guard checked: the name is resolved once, and TLS still
 * checks the certificate against the name. Checked in this process, with no network: the directory is the stand-in
 * (fake-ldap.ts) on loopback, and names resolve through the guard's own lookup, replaced here.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initCore } from '../src/core.ts';
import { saveSettings, storedSettings, testDirectory, type LdapSettings } from '../src/ldap.ts';
import { probeDns } from '../src/probe.ts';
import { BASE, fakeLdap, sampleDirectory } from './fake-ldap.ts';

const BIND_DN = `cn=vigil,ou=services,${BASE}`;
const BIND_PW = 'service-bind-pw-2209';
/** a name no resolver knows: only the guard's lookup (below) answers for it */
const NAME = 'directory.sol-unit.test';

let dir = '';
const cert = (name: string) => {
  const f = (n: string) => join(dir, `${name}.${n}`);
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      f('key'),
      '-out',
      f('pem'),
      '-days',
      '2',
      '-subj',
      `/CN=${name}`,
      '-addext',
      `subjectAltName=DNS:${name}`,
    ],
    { stdio: 'ignore' },
  );
  return { key: readFileSync(f('key'), 'utf8'), cert: readFileSync(f('pem'), 'utf8') };
};
const realLookup = probeDns.lookup;
let lookups: string[] = [];

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'vigil-sol-unit-'));
  initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1' });
  probeDns.lookup = (async (host: string) => {
    lookups.push(host);
    return [{ address: '127.0.0.1', family: 4 }];
  }) as typeof probeDns.lookup;
});
after(() => {
  probeDns.lookup = realLookup;
  rmSync(dir, { recursive: true, force: true });
});

/** the directory's settings for one address, as an admin saved them (the bind password sealed) */
function settings(over: Partial<LdapSettings>): LdapSettings {
  saveSettings({ ...storedSettings(), bind_dn: BIND_DN, user_base: `ou=people,${BASE}`, timeout_s: 3, ...over }, BIND_PW);
  return storedSettings();
}
const directory = () => {
  const d = sampleDirectory();
  d.entries.push({ dn: BIND_DN, attrs: { objectClass: ['person'], cn: ['vigil'] } });
  d.passwords[BIND_DN] = BIND_PW;
  return d;
};

test('the directory is connected to at the address the guard checked, by ldap, StartTLS and ldaps, and TLS still checks the name', async () => {
  const right = cert(NAME);
  for (const mode of ['plain', 'starttls', 'ldaps'] as const) {
    const d = await fakeLdap({ ...directory(), tls: right, mode });
    try {
      lookups = [];
      const url = `${mode === 'ldaps' ? 'ldaps' : 'ldap'}://${NAME}:${d.port}`;
      const r = await testDirectory(settings({ urls: [url], insecure: mode === 'plain', ca_cert: mode === 'plain' ? '' : right.cert }), '');
      const said = r.steps.map((s) => s.line).join('\n');
      // the name is not in DNS: only a connection to the address the guard answered (127.0.0.1) reaches the directory
      assert.equal(r.ok, true, `${mode}: ${said}`);
      assert.match(said, new RegExp(`Connected to ${url.replaceAll('.', '\\.')}`));
      assert.deepEqual(lookups, [NAME], `${mode}: the name is resolved once, by the guard`);
      assert.deepEqual(
        d.log.binds.map((b) => [b.dn, b.ok, b.tls]),
        [[BIND_DN, true, mode !== 'plain']],
      );
    } finally {
      await d.close();
    }
  }
  // the certificate is checked against the name in the address, not against the address connected to
  const other = cert('other.sol-unit.test');
  for (const mode of ['starttls', 'ldaps'] as const) {
    const d = await fakeLdap({ ...directory(), tls: other, mode });
    try {
      const url = `${mode === 'ldaps' ? 'ldaps' : 'ldap'}://${NAME}:${d.port}`;
      const r = await testDirectory(settings({ urls: [url], insecure: false, ca_cert: other.cert }), '');
      const said = r.steps.map((s) => s.line).join('\n');
      assert.equal(r.ok, false, `${mode}: ${said}`);
      assert.match(said, /ERR_TLS_CERT_ALTNAME_INVALID/, `${mode}: ${said}`);
      assert.deepEqual(d.log.binds, [], `${mode}: nothing is bound over a connection that did not check`);
    } finally {
      await d.close();
    }
  }
});

test('a directory whose name answers a link-local address is sent nothing', async () => {
  const d = await fakeLdap({ ...directory() });
  probeDns.lookup = (async () => [{ address: '169.254.169.254', family: 4 }]) as typeof probeDns.lookup;
  try {
    const r = await testDirectory(settings({ urls: [`ldap://${NAME}:${d.port}`], insecure: true, ca_cert: '' }), '');
    assert.equal(r.ok, false);
    assert.match(r.steps.map((s) => s.line).join('\n'), /link-local address/);
    assert.deepEqual(d.log.binds, []);
  } finally {
    await d.close();
  }
});
