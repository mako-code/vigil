// What the pages say about an account's two-step sign-in has words of its own for every answer Core can give (shared
// `twoStepStatus`): the "Two-step sign-in" card on Your account › Sign-in (what the second step is, what the policy
// asks, what is missing), the users list's and a user's page's title for what someone has, and the chip that says
// two-step is due. Each is a select on a code the page builds from the status ("totp_passkey", "device_bound"): a
// combination with no branch of its own would fall to the catch-all and say less than is known.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECOND_STEPS, TWO_STEP_COUNTS, twoStepStatus, type SecondStep } from '@vigil/shared';
import { formatMessage } from '@vigil/shared/i18n/message';
import enProfile from '../src/i18n/en/profile.ts';
import deProfile from '../src/i18n/de/profile.ts';
import enSettings from '../src/i18n/en/settings.ts';
import deSettings from '../src/i18n/de/settings.ts';
import enSecurity from '../src/i18n/en/security.ts';
import deSecurity from '../src/i18n/de/security.ts';

/** every non-empty set of second steps, as the code the pages build (`status.asks.join('_')`) */
const SETS: SecondStep[][] = [];
for (let bits = 1; bits < 1 << SECOND_STEPS.length; bits++) SETS.push(SECOND_STEPS.filter((_, i) => bits & (1 << i)));
const COMBOS = SETS.map((set) => set.join('_'));

const WORDS: Record<SecondStep, Record<'en' | 'de', RegExp>> = {
  totp: { en: /authenticator app/, de: /Authenticator-App/ },
  passkey: { en: /passkey/, de: /Passkey/ },
  security_key: { en: /security key/, de: /Sicherheitsschlüssel/ },
};

for (const [lang, profile, settings, security] of [
  ['en', enProfile, enSettings, enSecurity],
  ['de', deProfile, deSettings, deSecurity],
] as const) {
  test(`${lang}: the card and the users list name every second step an account has, in every combination`, () => {
    assert.equal(COMBOS.length, 7);
    for (const [key, src] of [
      ['profile.secondStepIs', profile['profile.secondStepIs']],
      ['settings.twoStepWith', settings['settings.twoStepWith']],
    ] as const) {
      const param = key === 'profile.secondStepIs' ? 'asks' : 'has';
      const fallback = formatMessage(src, { [param]: 'nothing-known' }, lang);
      const said = new Set<string>();
      for (const set of SETS) {
        const combo = set.join('_');
        const out = formatMessage(src, { [param]: combo }, lang);
        assert.notEqual(out, fallback, `${key} ${combo}: has no branch of its own`);
        for (const step of SECOND_STEPS) {
          assert.equal(WORDS[step][lang].test(out), set.includes(step), `${key} ${combo}: names ${step} only when it is there ("${out}")`);
        }
        said.add(out);
      }
      assert.equal(said.size, COMBOS.length, `${key}: every combination reads differently`);
    }
  });

  test(`${lang}: what the policy asks, what is missing and when it is due have words for each choice of what counts`, () => {
    for (const [key, src, values] of [
      ['profile.policyAsks', profile['profile.policyAsks'], {}],
      ['profile.policyMissing', profile['profile.policyMissing'], { at: '2026-12-24 09:00' }],
      ['security.twoStepDueBy', security['security.twoStepDueBy'], { at: '2026-12-24 09:00' }],
    ] as const) {
      const said = new Set(TWO_STEP_COUNTS.map((counts) => formatMessage(src, { ...values, counts }, lang)));
      assert.equal(said.size, TWO_STEP_COUNTS.length, `${key}: each choice reads differently`);
      for (const out of said) assert.doesNotMatch(out, /\{|\}/, `${key}: a placeholder is left in "${out}"`);
      if ('at' in values) for (const out of said) assert.match(out, /2026-12-24 09:00/, `${key}: says by when`);
    }
  });
}

test('the card’s code for what a sign-in asks is one the words know, for every account the rule can describe', () => {
  const key = { kind: 'security_key', device_type: 'singleDevice' };
  const synced = { kind: 'passkey', device_type: 'multiDevice' };
  for (const totp_enabled of [false, true]) {
    for (const passkeys of [[], [synced], [key], [synced, key]]) {
      for (const counts of TWO_STEP_COUNTS) {
        for (const covered of [false, true]) {
          const s = twoStepStatus({ totp_enabled, passkeys }, counts, covered);
          if (s.asks.length) assert.ok(COMBOS.includes(s.asks.join('_')), s.asks.join('_'));
          if (s.has.length) assert.ok(COMBOS.includes(s.has.join('_')), s.has.join('_'));
          // on is "a sign-in asks for something": never off while the account has a second step
          assert.equal(s.asks.length > 0, s.has.length > 0);
        }
      }
    }
  }
});
