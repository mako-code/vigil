/**
 * Directory sign-in's pure parts (ldap.ts): RFC 4515 escaping, DNs, group matching, what counts as disabled, and the
 * fake directory's own filter matching (fake-ldap.ts), so the integration tests stand on something checked.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FilterParser } from 'ldapts';
import {
  connectWords,
  disabledWhy,
  escapeFilterValue,
  fillFilter,
  groupMatches,
  filterForKnown,
  normalizeDn,
  rdnValue,
  DEFAULT_USER_FILTER,
} from '../src/ldap.ts';
import { matches, sampleDirectory } from './fake-ldap.ts';

test('escapeFilterValue: the RFC 4515 specials and every byte outside printable ASCII', () => {
  assert.equal(escapeFilterValue('*)(uid=*'), '\\2a\\29\\28uid=\\2a');
  assert.equal(escapeFilterValue('a\\b'), 'a\\5cb');
  assert.equal(escapeFilterValue('nul\u0000'), 'nul\\00');
  assert.equal(escapeFilterValue('Jürgen'), 'J\\c3\\bcrgen');
  assert.equal(escapeFilterValue('plain.name@example.org'), 'plain.name@example.org');
});

test('fillFilter: each placeholder escaped, unknown ones left as written', () => {
  const f = fillFilter(DEFAULT_USER_FILTER, { username: '*)(uid=*' });
  assert.equal(f, '(&(objectClass=person)(|(uid=\\2a\\29\\28uid=\\2a)(sAMAccountName=\\2a\\29\\28uid=\\2a)(mail=\\2a\\29\\28uid=\\2a)))');
  // the filled filter parses as one filter whose values are the typed text, not a wildcard
  const parsed = FilterParser.parseString(f);
  const { entries } = sampleDirectory();
  assert.equal(entries.filter((e) => matches(parsed, e)).length, 0);
  assert.equal(fillFilter('(member={dn})(x={other})', { dn: 'cn=a\\,b' }), '(member=cn=a\\5c,b)(x={other})');
});

test('DNs: compared without case or spaces; the first RDN value is the name', () => {
  assert.equal(normalizeDn(' CN=Ops , OU=Groups,dc=Example,dc=org'), 'cn=ops,ou=groups,dc=example,dc=org');
  assert.equal(rdnValue('cn=Ops,ou=groups,dc=example,dc=org'), 'Ops');
  assert.equal(rdnValue('CN=Smith\\, John,OU=People'), 'Smith, John');
  // OpenLDAP writes the comma, and any byte, in hex
  assert.equal(rdnValue('cn=Ops\\2C EU,ou=groups'), 'Ops, EU');
  assert.equal(rdnValue('cn=Caf\\C3\\A9,ou=groups'), 'Café');
  assert.equal(normalizeDn('cn=Ops\\2C EU,dc=x'), normalizeDn('CN=Ops\\, EU, DC=x'));
  assert.notEqual(normalizeDn('cn=Ops\\,dc=x'), normalizeDn('cn=Ops,dc=x'), 'an escaped comma parts nothing');
});

test('the filter for someone known by DN asks nothing about their name, and everything else as before', () => {
  assert.equal(
    filterForKnown('(&(objectClass=person)(|(uid={username})(mail={username}@example.org))(memberOf=cn=staff,dc=x))'),
    '(&(objectClass=person)(|(uid=*)(mail=*))(memberOf=cn=staff,dc=x))',
  );
  assert.equal(filterForKnown('(&(uid={username})(!(cn={username})))'), '(&(uid=*)(!(!(objectClass=*))))');
});

test('groupMatches: a DN when it has "=", else a name; case does not count', () => {
  const gs = [{ dn: 'cn=Ops,ou=groups,dc=example,dc=org', name: 'Ops' }];
  assert.ok(groupMatches('ops', gs));
  assert.ok(groupMatches('CN=ops, ou=Groups, dc=example, dc=org', gs));
  assert.ok(!groupMatches('cn=ops,ou=other,dc=example,dc=org', gs));
  assert.ok(!groupMatches('op', gs));
  assert.ok(!groupMatches('', gs));
});

test('disabledWhy: AD ACCOUNTDISABLE, a ppolicy lock, nsAccountLock', () => {
  assert.equal(disabledWhy({ dn: 'x', userAccountControl: '514' }), 'disabled in the directory');
  assert.equal(disabledWhy({ dn: 'x', userAccountControl: '512' }), undefined);
  assert.equal(disabledWhy({ dn: 'x', pwdAccountLockedTime: '000001010000Z' }), 'locked in the directory');
  assert.equal(disabledWhy({ dn: 'x', nsAccountLock: 'TRUE' }), 'locked in the directory');
  assert.equal(disabledWhy({ dn: 'x' }), undefined);
});

test('connectWords: plain words for the usual failures', () => {
  assert.equal(connectWords(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), 'nothing answers there');
  assert.match(
    connectWords(Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })),
    /not trusted.*CA certificate/,
  );
});

test('domainOf: the trailing dc= parts a DN is under (where nested groups are searched when no group base is set)', async () => {
  const { domainOf } = await import('../src/ldap.ts');
  assert.equal(domainOf('ou=people,dc=example,dc=org'), 'dc=example,dc=org');
  assert.equal(domainOf('OU=Users, DC=ad,DC=corp,DC=com'), 'DC=ad,DC=corp,DC=com');
  assert.equal(domainOf('ou=x,o=corp'), 'ou=x,o=corp');
  assert.equal(domainOf('ou=team\\,dc=fake, DC = example,dc=org'), 'DC = example,dc=org');
  assert.equal(domainOf('dc=old,ou=x,dc=a\\,b,dc=org'), 'dc=a\\,b,dc=org');
  assert.equal(domainOf('dc=old,ou=x'), 'dc=old,ou=x');
});
