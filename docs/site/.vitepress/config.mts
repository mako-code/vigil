import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitepress';
import { responsiveTables } from './tables.mts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const version: string = JSON.parse(readFileSync(`${root}package.json`, 'utf8')).version;

/** The sidebar: one topic per page, in the order a new person reads them (start, deploy, secrets, fleet, automate,
 * CI/CD, watch, secure, AI, run Vigil itself, the references, then the release notes and contributing). */
export const sidebar = [
  {
    text: 'Getting started',
    items: [
      { text: 'Installation', link: '/start/installation' },
      { text: 'First steps', link: '/start/first-steps' },
      { text: 'Concepts', link: '/start/concepts' },
      { text: 'Configuration', link: '/start/configuration' },
      { text: 'Language', link: '/start/language' },
      { text: 'Installing Vigil as an app', link: '/start/app' },
    ],
  },
  {
    text: 'Deploying',
    items: [
      { text: 'Apps', link: '/deploying/apps' },
      { text: 'Verify and roll back', link: '/deploying/deploy-safety' },
      { text: 'Auto update and newer tags', link: '/deploying/auto-updates' },
      { text: 'Webhooks', link: '/deploying/webhooks' },
      { text: 'The GitHub App', link: '/deploying/github-app' },
      { text: 'Builds', link: '/deploying/builds' },
      { text: 'Sandboxes', link: '/deploying/sandboxes' },
      { text: 'Templates', link: '/deploying/templates' },
    ],
  },
  {
    text: 'Secrets',
    items: [
      { text: 'Secrets', link: '/secrets/' },
      { text: 'The Secrets page', link: '/secrets/in-the-app' },
      { text: 'Environments and folders', link: '/secrets/environments-and-folders' },
      { text: 'Using secrets', link: '/secrets/using-secrets' },
      { text: 'Access', link: '/secrets/access' },
      { text: 'History', link: '/secrets/history' },
      { text: 'Protected environments', link: '/secrets/approvals' },
      { text: 'Sharing a secret once', link: '/secrets/sharing' },
      { text: 'Pushing secrets to GitHub', link: '/secrets/github-sync' },
      { text: 'Generated values and rotation', link: '/secrets/rotation' },
      { text: 'The CLI', link: '/secrets/cli' },
      { text: 'Encryption', link: '/secrets/encryption' },
      { text: 'Vault key and secrets password', link: '/security/secrets' },
    ],
  },
  {
    text: 'Fleet',
    items: [
      { text: 'Servers and agents', link: '/fleet/servers' },
      { text: 'Connecting a server', link: '/fleet/connecting' },
      { text: 'Containers, images and networks', link: '/fleet/docker' },
      { text: 'Volumes and their backups', link: '/fleet/volumes' },
      { text: 'Swarm', link: '/fleet/swarm' },
      { text: 'Terminals', link: '/fleet/terminals' },
    ],
  },
  {
    text: 'Automation',
    items: [
      { text: 'Workflows', link: '/automation/workflows' },
      { text: 'Blueprints', link: '/automation/blueprints' },
    ],
  },
  {
    text: 'CI/CD',
    items: [
      { text: 'Overview', link: '/cicd/' },
      { text: 'GitHub Actions', link: '/cicd/github-actions' },
      { text: 'GitLab CI', link: '/cicd/gitlab-ci' },
      { text: 'CI trust', link: '/cicd/ci-trust' },
      { text: 'Any shell', link: '/cicd/shell' },
      { text: 'Rollback and promote', link: '/cicd/rollback-promote' },
      { text: 'Preview apps', link: '/cicd/preview-apps' },
    ],
  },
  {
    text: 'Observability',
    items: [
      { text: 'Alerts and notification channels', link: '/observability/alerts' },
      { text: 'Uptime and certificate checks', link: '/observability/checks' },
      { text: 'Maintenance windows', link: '/observability/maintenance' },
      { text: 'Activity', link: '/observability/activity' },
      { text: 'Metrics', link: '/observability/metrics' },
      { text: 'Logs', link: '/observability/logs' },
    ],
  },
  {
    text: 'Security',
    items: [
      { text: 'Users, groups and roles', link: '/security/users' },
      { text: 'Permissions', link: '/security/permissions' },
      { text: 'Sign-in providers', link: '/security/sso' },
      { text: 'Directory sign-in (LDAP)', link: '/security/ldap' },
      { text: 'Provisioning (SCIM)', link: '/security/scim' },
      { text: 'Two-step sign-in and passkeys', link: '/security/two-step' },
      { text: 'Sessions', link: '/security/sessions' },
      { text: 'Security policy', link: '/security/policies' },
      { text: 'Approvals and break-glass', link: '/security/approvals' },
      { text: 'API keys and service users', link: '/security/api-keys' },
      { text: 'Audit log', link: '/security/audit-log' },
      { text: 'Vulnerability scans', link: '/security/scans' },
      { text: 'Leak scanning', link: '/security/leak-scanning' },
      { text: 'Hardening', link: '/security/hardening' },
    ],
  },
  {
    text: 'AI and MCP',
    items: [
      { text: 'The MCP server', link: '/ai/mcp' },
      { text: 'MCP tools', link: '/ai/mcp-tools' },
    ],
  },
  {
    text: 'Operations',
    items: [
      { text: 'Backups and restore', link: '/operations/backups' },
      { text: 'Import from another tool', link: '/operations/import' },
      { text: 'Upgrading Vigil', link: '/operations/upgrading' },
      { text: 'A private release channel', link: '/operations/private-release-channel' },
      { text: 'Troubleshooting', link: '/operations/troubleshooting' },
    ],
  },
  {
    text: 'Reference',
    items: [
      { text: 'CLI', link: '/reference/cli' },
      { text: 'API', link: '/reference/api/' },
      { text: 'API: deploying', link: '/reference/api/deploying' },
      { text: 'API: fleet', link: '/reference/api/fleet' },
      { text: 'API: automation', link: '/reference/api/automation' },
      { text: 'API: security', link: '/reference/api/security' },
      { text: 'API: observability', link: '/reference/api/observability' },
      { text: 'API: system', link: '/reference/api/system' },
      { text: 'Resource configuration', link: '/reference/resources' },
      { text: 'Compatibility', link: '/reference/compatibility' },
    ],
  },
  {
    text: 'Prologue',
    items: [
      { text: 'Release notes', link: '/prologue/release-notes' },
      { text: 'Upgrade guide', link: '/prologue/upgrade' },
      { text: 'Contribution guide', link: '/prologue/contributing' },
    ],
  },
];

export default defineConfig({
  title: 'Vigil',
  titleTemplate: ':title · Vigil docs',
  description: 'Vigil: deploy, run and watch Docker across many servers.',
  lang: 'en',
  base: '/docs/',
  cleanUrls: true,
  lastUpdated: false,
  srcExclude: ['README.md', 'scripts/**', 'node_modules/**', '**/_*.md'],
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: '/docs/brand/icon.svg' }]],
  // the built site makes no request off Core: no web fonts, no analytics, local search
  metaChunk: true,
  vite: {
    resolve: { preserveSymlinks: process.execArgv.includes('--preserve-symlinks') },
    server: { fs: { allow: [root] } },
  },
  markdown: {
    theme: { light: 'github-light', dark: 'github-dark' },
    // inline code is text: `${{ secrets.NAME }}` is a secret reference, never a Vue expression (code blocks are v-pre already)
    config: (md) => {
      responsiveTables(md);
      // GitHub reads repository-relative pictures. The built docs follow the site's own theme switch.
      md.core.ruler.before('block', 'vigil-screenshots', (state) => {
        state.src = state.src.replace(
          /<picture>\s*<source media="\(prefers-color-scheme: dark\)" srcset="\.\.\/public\/shots\/([\w-]+)-dark\.jpg">\s*<img src="\.\.\/public\/shots\/\1-light\.jpg" alt="([^"]+)">\s*<\/picture>/g,
          (_, name, alt) => `![${alt}](/shots/${name}-light.jpg){.shot-light}\n![${alt}](/shots/${name}-dark.jpg){.shot-dark}`,
        );
      });
      const code = md.renderer.rules.code_inline!;
      md.renderer.rules.code_inline = (...a) => code(...a).replace(/^<code/, '<code v-pre');
    },
  },
  themeConfig: {
    // the wordmark says the name, so no title beside it
    logo: { light: '/brand/wordmark-light.svg', dark: '/brand/wordmark-dark.svg', alt: 'Vigil' },
    siteTitle: false,
    nav: [
      {
        text: 'Guide',
        link: '/start/installation',
        activeMatch: '^/(start|deploying|secrets|cicd|fleet|automation|security|observability|ai|operations|prologue)/',
      },
      { text: 'CLI', link: '/reference/cli', activeMatch: '^/reference/cli' },
      { text: 'API', link: '/reference/api/', activeMatch: '^/reference/api' },
      {
        text: `v${version}`,
        items: [
          { text: 'Release notes', link: '/prologue/release-notes' },
          { text: 'Upgrade guide', link: '/prologue/upgrade' },
        ],
      },
    ],
    sidebar,
    outline: { level: [2, 3], label: 'On this page' },
    docFooter: { prev: 'Previous', next: 'Next' },
    search: { provider: 'local' },
    editLink: undefined,
    socialLinks: [],
    darkModeSwitchLabel: 'Theme',
    lightModeSwitchTitle: 'Switch to light',
    darkModeSwitchTitle: 'Switch to dark',
    sidebarMenuLabel: 'Pages',
    returnToTopLabel: 'Back to the top',
    externalLinkIcon: true,
    footer: { message: `Vigil ${version}. These pages ship with Vigil and are served by Core at /docs.` },
    notFound: { title: 'No page here', quote: 'The address may be from an older version of these docs.', linkText: 'Back to the start' },
  },
});
