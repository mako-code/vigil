/**
 * The checks behind scripts/i18n-check.mjs, as functions a test can call on its own inputs.
 */
import { scan } from './scan.mjs';
import { compile, placeholders } from '../../packages/shared/src/i18n/message.ts';

/** English a person would read that is not a message: one line per site */
export function literalSites(files /* [{ name, code }] */) {
  const out = [];
  for (const f of files) {
    for (const s of scan(f.name, f.code).sites)
      out.push(
        `${f.name}:${s.line} ${s.kind}${s.name ? ` ${s.name}` : ''}: ${JSON.stringify(s.text.replace(/\s+/g, ' ').trim()).slice(0, 100)}`,
      );
  }
  return out;
}

/**
 * Two catalogs of one set of messages: every key in both, the same values used in both (names of values, plural
 * and select arguments, tags), each message valid; a key no source names is unused (`dynamic`: prefixes a source
 * builds keys from at run time, `// i18n-dynamic: state.`), and so is one under such a prefix whose rest the code
 * cannot build (`built(prefix, rest)` says whether it can).
 */
export function catalogProblems({ en, de, used, dynamic = [], built = () => true, label = '', same = new Set() }) {
  const out = [];
  const p = label ? `${label}: ` : '';
  for (const k of Object.keys(en)) {
    if (!(k in de)) out.push(`${p}${k}: missing in de`);
  }
  for (const k of Object.keys(de)) {
    if (!(k in en)) out.push(`${p}${k}: in de but not in en`);
  }
  for (const [k, v] of Object.entries(en)) {
    let pe;
    try {
      compile(v);
      pe = placeholders(v);
    } catch (e) {
      out.push(`${p}${k}: en is not a valid message: ${e.message}`);
      continue;
    }
    if (!(k in de)) continue;
    try {
      compile(de[k]);
      const pd = placeholders(de[k]);
      if (pe.join() !== pd.join()) out.push(`${p}${k}: values differ: en {${pe.join(', ')}} de {${pd.join(', ')}}`);
    } catch (e) {
      out.push(`${p}${k}: de is not a valid message: ${e.message}`);
    }
    if (de[k] === v && /\p{L}{3,}/u.test(v) && !SAME.test(v) && !same.has(k))
      out.push(
        `${p}${k}: de is the English word for word ("${v.slice(0, 60)}"): translate it, or add it to SAME if it is the same in German`,
      );
  }
  if (used) {
    for (const k of Object.keys(en)) {
      if (used.has(k)) continue;
      const d = dynamic.filter((x) => k.startsWith(x)).sort((a, b) => b.length - a.length)[0];
      if (d === undefined) out.push(`${p}${k}: unused (no source names it)`);
      else if (!built(d, k.slice(d.length))) out.push(`${p}${k}: unused (built from ${d}, but no code has "${k.slice(d.length)}")`);
    }
  }
  return out;
}

/**
 * Words that are the same in German as in English (names, the terms German developers use as they are, symbols).
 * A message that is only these, with values and punctuation, may stay the same.
 */
export const SAME_WORDS = [
  'Vigil',
  'Dashboard',
  'Deploy',
  'App',
  'Apps',
  'Stack',
  'Stacks',
  'Container',
  'Image',
  'Images',
  'Volume',
  'Volumes',
  'Build',
  'Builds',
  'Builder',
  'Builders',
  'Repo',
  'Repos',
  'Webhook',
  'Webhooks',
  'Sandbox',
  'Sandboxes',
  'Server',
  'Agent',
  'Swarm',
  'Swarms',
  'Commit',
  'Branch',
  'Tag',
  'Tags',
  'Pull',
  'Push',
  'Token',
  'Tokens',
  'Compose',
  'Docker',
  'GitHub',
  'Git',
  'API',
  'URL',
  'CPU',
  'RAM',
  'TOML',
  'YAML',
  'JSON',
  'SSH',
  'LDAP',
  'OIDC',
  'TLS',
  'AWS',
  'S3',
  'CLI',
  'MCP',
  'ID',
  'IP',
  'DNS',
  'HTTP',
  'HTTPS',
  'TCP',
  'UDP',
  'Cron',
  'Core',
  'Admin',
  'Admins',
  'Status',
  'Name',
  'Port',
  'Ports',
  'Logs',
  'Log',
  'Terminal',
  'Terminals',
  'Shell',
  'Service',
  'Services',
  'Node',
  'Nodes',
  'Task',
  'Tasks',
  'Secret',
  'Secrets',
  'Label',
  'Labels',
  'Hostname',
  'Host',
  'Hosts',
  'Runtime',
  'Registry',
  'Prune',
  'Inspect',
  'Attach',
  'NotificationChannel',
  'NotificationChannels',
  'Slack',
  'Discord',
  'Teams',
  'Ntfy',
  'Pushover',
  'Gotify',
  'Telegram',
  'Webhook',
  'E-Mail',
  'Passkey',
  'Passkeys',
  'Provider',
  'Variable',
  'Variablen',
  'Sync',
  'Syncs',
  'Dockerfile',
  'Digest',
  'SHA',
  'Linux',
  'macOS',
  'Windows',
  'OK',
  'Info',
  'Details',
  'Reset',
  'Backup',
  'Backups',
  'Restore',
  'Admin',
  'Lavendel',
  'Mono',
  'Debug',
  'Warnung',
  'Template',
  'Templates',
  'Workflow',
  'System',
  'Uptime',
  'Online',
  'Offline',
  'Login',
  'Proxy',
  'Cache',
  'Release',
  'Releases',
  'Changelog',
  'Tag',
  'Monitoring',
  'Kernel',
  'Microsandbox',
  'Overlay',
  'Bridge',
  'Ingress',
  'Manager',
  'Worker',
  'Workers',
  'Replica',
  'Replicas',
  'Global',
  'Mode',
  'Exec',
  'Entrypoint',
  'Command',
  'Env',
  'Prod',
  'Staging',
  'Main',
  'Grafana',
  'Prometheus',
  'Traefik',
  'Caddy',
  'Nginx',
  'Postgres',
  'Redis',
  'MySQL',
  'MariaDB',
  'Alpine',
  'Ubuntu',
  'Debian',
  'Hub',
  'Quay',
  'GHCR',
  'ECR',
  'Fleet',
  'Automate',
  'Watch',
  'Alert',
  'Alerts',
  'Workflow',
  'Workflows',
  'Run',
  'Runs',
  'Schedule',
  'Schedules',
  'Update',
  'Updates',
  'Events',
  'Event',
  'Diagnostics',
  'TypeScript',
  'Code',
  'Homeserver',
  'Matrix',
  'Chat',
  'Version',
  'Stage',
  'Stages',
  'Execution',
  'Executions',
  'Healthcheck',
  'Uptime-Check',
  'Vault',
  'Key',
  'Keys',
  'Topic',
  'Ntfy',
  'ntfy',
  'Pushover',
  'Gotify',
  'Forgejo',
  'Gitea',
  'GitLab',
  'Bitbucket',
  'Inspect',
  'Attach',
  'Logs',
  'Processes',
  'Terminal',
  'Prune',
  'Manager',
  'Worker',
  'Leader',
  'Drain',
  'Replica',
  'Replicas',
  'Swarm',
  'Templates',
  'Template',
  'Release',
  'Notes',
  'Google',
  'Microsoft',
  'Entra',
  'Okta',
  'Keycloak',
  'Authentik',
  'Authelia',
  'Zitadel',
  'Active',
  'Directory',
  'OpenID',
  'Connect',
  'TOTP',
  'WebAuthn',
];
const SAME = new RegExp(`^(?:[\\s\\p{P}\\p{S}\\p{N}]|\\{[^}]*\\}|<\\/?\\w+>|${SAME_WORDS.join('|')}|[A-Z0-9]{2,}s?)*$`, 'u');
