/** Core's messages send people to places by the names the app has for them. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CORE_DE } from '../../shared/src/i18n/core/de.ts';
import { CORE_EN } from '../../shared/src/i18n/core/en.ts';

type Catalog = Record<string, string>;
const area = async (locale: string, name: string) => ((await import(`../src/i18n/${locale}/${name}.ts`)) as { default: Catalog }).default;

for (const [locale, core, settings] of [
  ['en', CORE_EN as Catalog, 'Settings'],
  ['de', CORE_DE as Catalog, 'Einstellungen'],
] as const)
  test(`messages name the GitHub App's page and the super admin handover as the app does (${locale})`, async () => {
    const page = `${settings} › ${(await area(locale, 'settings'))['settings.githubApp']}`;
    const all = Object.entries({ ...core, ...(await area(locale, 'secsync')) }).filter(([, v]) => v.includes(`${settings} › GitHub`));
    assert.ok(all.length >= 5);
    for (const [key, text] of all) assert.ok(text.includes(page), `${key}: ${text}`);
    const handOver = (await area(locale, 'security'))['security.handOverSuperAdmin']!;
    assert.ok(core['err.lifecycle.theSuperAdminStays']!.includes(`(${handOver})`));
  });
