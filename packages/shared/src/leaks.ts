/**
 * Leak scanning on save: does a compose file or an env text hold a credential written out? Pure, so Core runs it on
 * every save of an app and the tests run it over a table.
 *
 *   - about forty patterns of credentials that carry their own mark (a provider's prefix, a PEM header, a JWT's three
 *     parts, a password inside an address);
 *   - Shannon entropy over 4.0 bits a character on the value of a `KEY=value` line whose key contains PASS, SECRET,
 *     TOKEN or KEY;
 *   - never a `${{ secrets.NAME }}` reference (nor a compose `${VAR}`): the scan reads the text as written, before anything is
 *     filled in, so a secret's value is never there to find.
 *
 * `scanLeaks` returns matches WITH their values (to make one a secret); `maskLeak` is what may leave Core: the field,
 * the line, and at most the first four characters with the length.
 */
import { trimTrailing } from './trim.ts';
import { secretRef } from './text.ts';

/** What a finding is, for the words the UI says ("looks like a … "). */
export type LeakKind = 'credential' | 'private_key' | 'jwt' | 'dsn_password' | 'entropy';

/** A finding as it leaves Core: where, what, and a masked excerpt. Never the value. */
export interface LeakFinding {
  /** the config field it is in (`file_contents`, `environment`) */
  field: string;
  /** 1-based */
  line: number;
  /** 1-based, where the value starts on its line */
  col: number;
  /** how many characters the value has */
  length: number;
  /** the rule's id (`github-token`, `dsn-password`, `entropy`) */
  rule: string;
  kind: LeakKind;
  /** whose credential it looks like (a name: GitHub, Stripe), when the rule knows */
  provider?: string;
  /** at most the first four characters of the value, then … */
  excerpt: string;
  /** a name for the secret it could become */
  suggested_name: string;
  /** whether "Make it a secret" can replace it in place (not a multi-line key, nothing compose reads specially) */
  can_fix: boolean;
}

/** A finding inside Core, with the value and where it sits in the whole text. */
export interface LeakMatch extends LeakFinding {
  value: string;
  /** offsets in the text scanned */
  start: number;
  end: number;
}

export interface LeakScanOptions {
  /** the entropy check on `KEY=value` lines (on unless false) */
  entropy?: boolean;
  /** `compose` also reads YAML's `KEY: value`; `env` reads `KEY=value` only */
  kind?: 'compose' | 'env';
}

interface Rule {
  id: string;
  kind: LeakKind;
  provider?: string;
  /** global; the secret is capture group 1 when there is one, the whole match otherwise */
  re: RegExp;
  /** the secret's name when its line gives none */
  name: string;
}

/** not in the middle of a longer word */
const B = '(?<![A-Za-z0-9_-])';
const E = '(?![A-Za-z0-9_-])';
const rule = (id: string, provider: string, name: string, body: string, kind: LeakKind = 'credential'): Rule => ({
  id,
  kind,
  provider,
  name,
  re: new RegExp(`${B}(?:${body})${E}`, 'g'),
});

/**
 * The patterns, most specific first (a span one rule took is not given to a later one). Every quantifier is bounded
 * and no two neighbours can match the same character twice over, so a line is read in time linear in its length.
 */
export const LEAK_RULES: readonly Rule[] = [
  { id: 'private-key', kind: 'private_key', name: 'PRIVATE_KEY', re: /-----BEGIN (?:[A-Z0-9]{1,20} ){0,3}PRIVATE KEY(?: BLOCK)?-----/g },
  rule('aws-access-key-id', 'AWS', 'AWS_ACCESS_KEY_ID', '(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}'),
  {
    id: 'aws-secret-access-key',
    kind: 'credential',
    provider: 'AWS',
    name: 'AWS_SECRET_ACCESS_KEY',
    re: /aws_?secret_?(?:access_?)?key["']?\s{0,4}[=:]\s{0,4}["']?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/gi,
  },
  rule('github-fine-grained-token', 'GitHub', 'GITHUB_TOKEN', 'github_pat_[A-Za-z0-9_]{60,120}'),
  rule('github-token', 'GitHub', 'GITHUB_TOKEN', 'gh[pousr]_[A-Za-z0-9]{36,255}'),
  rule('gitlab-token', 'GitLab', 'GITLAB_TOKEN', 'gl(?:pat|dt|rt|ptt|cbt|soat|ft|imt|agent)-[A-Za-z0-9_-]{20,255}'),
  rule('slack-token', 'Slack', 'SLACK_TOKEN', 'xox[abeoprs]-[A-Za-z0-9-]{10,255}'),
  rule('slack-app-token', 'Slack', 'SLACK_APP_TOKEN', 'xapp-[0-9]-[A-Za-z0-9-]{10,255}'),
  {
    id: 'slack-webhook',
    kind: 'credential',
    provider: 'Slack',
    name: 'SLACK_WEBHOOK_URL',
    re: /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/]{20,200}/g,
  },
  rule('stripe-secret-key', 'Stripe', 'STRIPE_SECRET_KEY', '[sr]k_live_[A-Za-z0-9]{20,255}'),
  rule('stripe-webhook-secret', 'Stripe', 'STRIPE_WEBHOOK_SECRET', 'whsec_[A-Za-z0-9]{32,255}'),
  rule('google-api-key', 'Google', 'GOOGLE_API_KEY', 'AIza[0-9A-Za-z_-]{35}'),
  rule('google-oauth-secret', 'Google', 'GOOGLE_CLIENT_SECRET', 'GOCSPX-[A-Za-z0-9_-]{28}'),
  rule('npm-token', 'npm', 'NPM_TOKEN', 'npm_[A-Za-z0-9]{36}'),
  rule('pypi-token', 'PyPI', 'PYPI_TOKEN', 'pypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,1000}'),
  rule('sendgrid-key', 'SendGrid', 'SENDGRID_API_KEY', 'SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}'),
  rule('twilio-key', 'Twilio', 'TWILIO_API_KEY', 'SK[0-9a-f]{32}'),
  rule('mailgun-key', 'Mailgun', 'MAILGUN_API_KEY', 'key-[0-9a-f]{32}'),
  rule('mailchimp-key', 'Mailchimp', 'MAILCHIMP_API_KEY', '[0-9a-f]{32}-us[0-9]{1,2}'),
  rule('anthropic-key', 'Anthropic', 'ANTHROPIC_API_KEY', 'sk-ant-[A-Za-z0-9_-]{20,255}'),
  rule(
    'openai-key',
    'OpenAI',
    'OPENAI_API_KEY',
    'sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,255}|sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}',
  ),
  rule('huggingface-token', 'Hugging Face', 'HF_TOKEN', 'hf_[A-Za-z0-9]{34}'),
  rule('digitalocean-token', 'DigitalOcean', 'DIGITALOCEAN_TOKEN', 'do[por]_v1_[a-f0-9]{64}'),
  rule('docker-hub-token', 'Docker Hub', 'DOCKERHUB_TOKEN', 'dckr_pat_[A-Za-z0-9_-]{27}'),
  rule('vault-token', 'HashiCorp Vault', 'VAULT_TOKEN', 'hv[sb]\\.[A-Za-z0-9_-]{24,255}'),
  rule('terraform-token', 'Terraform Cloud', 'TERRAFORM_TOKEN', '[A-Za-z0-9]{14}\\.atlasv1\\.[A-Za-z0-9_-]{60,255}'),
  rule('shopify-token', 'Shopify', 'SHOPIFY_TOKEN', 'shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}'),
  rule('telegram-bot-token', 'Telegram', 'TELEGRAM_BOT_TOKEN', '[0-9]{8,10}:AA[A-Za-z0-9_-]{33}'),
  {
    id: 'discord-webhook',
    kind: 'credential',
    provider: 'Discord',
    name: 'DISCORD_WEBHOOK_URL',
    re: /https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/[0-9]{15,22}\/[A-Za-z0-9_-]{40,100}/g,
  },
  rule('age-secret-key', 'age', 'AGE_SECRET_KEY', 'AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}'),
  rule('square-token', 'Square', 'SQUARE_TOKEN', 'sq0(?:atp|csp)-[A-Za-z0-9_-]{22,43}'),
  rule('new-relic-key', 'New Relic', 'NEW_RELIC_API_KEY', 'NRAK-[A-Z0-9]{27}'),
  rule('grafana-token', 'Grafana', 'GRAFANA_TOKEN', 'glsa_[A-Za-z0-9]{32}_[a-f0-9]{8}|glc_[A-Za-z0-9+/]{32,400}={0,2}'),
  rule('sentry-token', 'Sentry', 'SENTRY_AUTH_TOKEN', 'sntry[su]_[A-Za-z0-9+/=_-]{40,400}'),
  rule('linear-key', 'Linear', 'LINEAR_API_KEY', 'lin_api_[A-Za-z0-9]{40}'),
  rule('postman-key', 'Postman', 'POSTMAN_API_KEY', 'PMAK-[a-f0-9]{24}-[a-f0-9]{34}'),
  rule('databricks-token', 'Databricks', 'DATABRICKS_TOKEN', 'dapi[a-f0-9]{32}'),
  rule('doppler-token', 'Doppler', 'DOPPLER_TOKEN', 'dp\\.(?:pt|st|ct|sa|scim|audit)\\.[A-Za-z0-9]{40,44}'),
  rule('planetscale-token', 'PlanetScale', 'PLANETSCALE_TOKEN', 'pscale_(?:tkn|pw|oauth)_[A-Za-z0-9_.-]{32,64}'),
  rule('cloudflare-origin-key', 'Cloudflare', 'CLOUDFLARE_ORIGIN_CA_KEY', 'v1\\.0-[a-f0-9]{24}-[a-f0-9]{146}'),
  rule('flyio-token', 'Fly.io', 'FLY_API_TOKEN', 'fo1_[A-Za-z0-9_-]{43}'),
  { id: 'azure-storage-key', kind: 'credential', provider: 'Azure', name: 'AZURE_STORAGE_KEY', re: /AccountKey=([A-Za-z0-9+/]{86}==)/g },
  {
    id: 'jwt',
    kind: 'jwt',
    name: 'JWT',
    re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,2000}\.eyJ[A-Za-z0-9_-]{10,4000}\.[A-Za-z0-9_-]{10,1000}(?![A-Za-z0-9_-])/g,
  },
  // scheme://user:password@host: the password is the finding
  {
    id: 'dsn-password',
    kind: 'dsn_password',
    name: 'PASSWORD',
    re: /(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]{1,30}:\/\/[^\s:@/'"`]{0,128}:([^\s@/'"`]{3,256})@(?=[^\s@/'"`])/g,
  },
];

/** How many patterns there are (the docs say the number). */
export const LEAK_RULE_COUNT = LEAK_RULES.length;

/** Shannon entropy of a text, in bits a character. */
export function shannonEntropy(s: string): number {
  if (!s) return 0;
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  const n = [...s].length;
  let h = 0;
  for (const c of counts.values()) {
    const p = c / n;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Over this many bits a character, a value under a secret-sounding key is flagged. */
export const ENTROPY_THRESHOLD = 4.0;
const SECRET_KEY = /PASS|SECRET|TOKEN|KEY/i;
/** keys that sound secret and are not: a public key, the name or path of a key */
const NOT_SECRET_KEY = /PUBLIC|PUB_?KEY|_(?:FILE|PATH|DIR|NAME|ID|URL|URI|HOST|ALGORITHM|ALG|TYPE|TTL|LENGTH|SIZE)$/i;

const REF = /\$\{\{\s*secrets\s*(?:\.\s*[A-Za-z_][A-Za-z0-9_]*|\[\s*(['"])\/?[A-Za-z0-9_.\/-]{1,200}\1\s*\])\s*\}\}/g;
/** something filled in later, not a value written out: a secret reference, a compose ${VAR} or $VAR, a template's {{ x }} */
const filledInLater = (v: string) => v.includes('${') || /^\$[A-Za-z_]/.test(v) || v.includes('{{') || /^<[^>]*>$/.test(v);
/** a password nobody would call a secret: a placeholder in an example */
const PLACEHOLDER =
  /^(?:x{3,}|\*{3,}|\.{3,}|-{3,}|password|passwd|pass|secret|changeme|change[-_]me|example|redacted|user|test|todo|none|null|your[-_a-z]*)$/i;

const MAX_TEXT = 512 * 1024;
const MAX_LINE = 16 * 1024;
const MAX_FINDINGS = 50;

/**
 * An unquoted value without the comment after it (` # …`): cut at the first `#` that follows a blank. Read once from
 * the left (as a pattern, `\s+#.*$` read a run of blanks again from each of its characters, and a save of
 * long lines of blanks held Core for seconds).
 */
function cutComment(value: string): string {
  for (let i = 1; i < value.length; i++) {
    if (value.charCodeAt(i) !== 35) continue;
    let j = i;
    while (j > 0 && /\s/.test(value[j - 1])) j--;
    if (j < i) return value.slice(0, j);
  }
  return value;
}

/** `KEY=value` (env) or, in a compose file, `KEY: value` and `- KEY=value`: the key, and where the value sits. */
function keyValue(line: string, kind: 'compose' | 'env'): { key: string; value: string; at: number } | undefined {
  const m = (
    kind === 'compose'
      ? /^(\s*(?:-\s+)?["']?)([A-Za-z_][A-Za-z0-9_.-]{0,127})(["']?\s*[:=]\s*)(.*)$/
      : /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.-]{0,127})(\s*=\s*)(.*)$/
  ).exec(line);
  if (!m) return undefined;
  let value = m[4];
  let at = m[1].length + m[2].length + m[3].length;
  // a comment after an unquoted value is not part of it
  const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
  if (quote) {
    const close = value.indexOf(quote, 1);
    if (close < 0) return undefined;
    value = value.slice(1, close);
    at += 1;
  } else {
    value = cutComment(value).trimEnd();
    // a list item's own closing quote (`- "KEY=value"`)
    if (kind === 'compose' && /["']$/.test(m[1]) && /["']$/.test(value)) value = value.slice(0, -1);
  }
  return { key: m[2], value, at };
}

const upperSnake = (s: string) => trimTrailing(s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+/, ''), '_').toUpperCase();
/** A name the variable store takes (letters, digits, _ . -, not starting with a digit). */
export const leakSecretName = (s: string): string => {
  const n = upperSnake(s).slice(0, 64);
  return /^[A-Z_]/.test(n) ? n : n ? `_${n}` : 'SECRET';
};

/** At most the first four characters, and never more than a quarter of the value. */
export function maskLeakValue(value: string): string {
  return `${value.slice(0, Math.min(4, Math.floor(value.length / 4)))}…`;
}

/** Values compose or an env file would read specially are not replaced in place: the person moves those by hand. */
const fixable = (v: string) => v.length > 0 && !/[\s$'"`\\]/.test(v);

/**
 * Every credential written out in `text`, most specific rule first, in the order they stand. `field` is carried into
 * each finding. The matches hold the values: only `maskLeak` of them may leave Core.
 */
export function scanLeaks(text: string, field: string, o: LeakScanOptions = {}): LeakMatch[] {
  const kind = o.kind ?? 'env';
  const out: LeakMatch[] = [];
  if (typeof text !== 'string' || !text) return out;
  const body = text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text;
  let offset = 0;
  let n = 0;
  for (const raw of body.split('\n')) {
    n++;
    const lineStart = offset;
    offset += raw.length + 1;
    if (out.length >= MAX_FINDINGS) break;
    const line = raw.length > MAX_LINE ? raw.slice(0, MAX_LINE) : raw;
    if (line.length < 8) continue;
    // a commented-out line is still text someone saved: it is read like any other
    const refs: [number, number][] = [...line.matchAll(REF)].map((m) => [m.index, m.index + m[0].length]);
    const taken: [number, number][] = [];
    const free = (a: number, b: number) => !refs.some(([x, y]) => a < y && b > x) && !taken.some(([x, y]) => a < y && b > x);
    const kv = keyValue(line, kind);
    const add = (r: Pick<Rule, 'id' | 'kind' | 'provider' | 'name'>, a: number, value: string) => {
      const b = a + value.length;
      if (!free(a, b)) return;
      taken.push([a, b]);
      // the line's own key names the secret when the value is all of it
      const whole = kv && a >= kv.at && b <= kv.at + kv.value.length;
      let name = r.name;
      if (whole && r.kind === 'dsn_password' && !/\s/.test(kv.value))
        name = `${upperSnake(kv.key).replace(/_(?:URL|URI|DSN|ADDRESS|ADDR|CONNECTION|CONN|STRING)$/, '') || 'DATABASE'}_PASSWORD`;
      else if (whole && r.kind !== 'dsn_password' && value.length === kv.value.length) name = kv.key;
      else if (r.kind === 'dsn_password')
        name = `${upperSnake(
          line
            .slice(0, a)
            .split(/\s/)
            .at(-1)!
            .match(/([A-Za-z][A-Za-z0-9+.-]{1,30}):\/\//)?.[1] ?? 'DATABASE',
        )}_PASSWORD`;
      out.push({
        field,
        line: n,
        col: a + 1,
        length: value.length,
        rule: r.id,
        kind: r.kind,
        ...(r.provider ? { provider: r.provider } : {}),
        excerpt: maskLeakValue(value),
        suggested_name: leakSecretName(name),
        can_fix: r.kind !== 'private_key' && fixable(value),
        value,
        start: lineStart + a,
        end: lineStart + b,
      });
    };
    for (const r of LEAK_RULES) {
      r.re.lastIndex = 0;
      for (const m of line.matchAll(r.re)) {
        const value = m[1] ?? m[0];
        if (filledInLater(value)) continue;
        if (r.kind === 'dsn_password') {
          if (PLACEHOLDER.test(value)) continue;
          // the password starts after the user's colon
          add(r, m.index + m[0].indexOf(':', m[0].indexOf('://') + 3) + 1, value);
        } else add(r, m.index + (m[1] === undefined ? 0 : m[0].lastIndexOf(m[1])), value);
      }
    }
    if (o.entropy === false || !kv) continue;
    const v = kv.value;
    if (v.length < 16 || v.length > 512 || /\s/.test(v)) continue;
    if (!SECRET_KEY.test(kv.key) || NOT_SECRET_KEY.test(kv.key)) continue;
    if (filledInLater(v) || /^(?:\/|\.\/|\.\.\/|~\/)/.test(v) || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(v)) continue;
    if (shannonEntropy(v) <= ENTROPY_THRESHOLD) continue;
    add({ id: 'entropy', kind: 'entropy', name: kv.key }, kv.at, v);
  }
  return out.slice(0, MAX_FINDINGS);
}

/** A match as it may leave Core: no value, no offsets. */
export function maskLeak(m: LeakMatch): LeakFinding {
  const { value: _value, start: _start, end: _end, ...rest } = m;
  return rest;
}

/** The text with one match replaced by a reference to the secret it became. */
export function replaceLeak(text: string, m: Pick<LeakMatch, 'start' | 'end'>, name: string): string {
  return `${text.slice(0, m.start)}${secretRef(name)}${text.slice(m.end)}`;
}
