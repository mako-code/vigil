// Confirm what the creation forms promise against real loopback Git & GitHub and a disposable Core.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { checkInBrowsers } from './browser-core.mjs';
import { gitHost } from '../packages/core/test/git-http.ts';
import { FakeGithub } from '../packages/core/test/fake-github.ts';

const address = 'acme/api';
const compose = 'services:\n  app:\n    image: busybox:1.37\n    command: true\n';
const host = await gitHost();
const dockerfile = 'FROM scratch\nCOPY Dockerfile /sample\n';
host.repo('check/build', { main: { Dockerfile: dockerfile, 'web/Dockerfile': dockerfile } });
const repo = 'http://127.0.0.1:' + host.port + '/check/build.git';
const fake = await new FakeGithub().start();
fake.addRepo(address, { 'compose.yaml': compose });
const options = { env: { VIGIL_GITHUB_URL: fake.base, VIGIL_GITHUB_API_URL: fake.api } };
try {
  await checkInBrowsers(options, async ({ browser, core, shots }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' });
    const [name, value] = core.cookie.split('=');
    await context.addCookies([{ name, value, url: core.url }]);
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on('pageerror', (err) => errors.push(page.url() + ' ' + err.message));
    const pane = page.locator('[data-page-slot]');
    const step = pane.locator('[data-slot=step-form-step][aria-current=step]');
    const next = () => step.locator('[data-slot=step-form-continue]').click();
    const proceed = async (label) => {
      await next();
      await step.locator('[data-slot=step-form-head]').filter({ hasText: label }).waitFor();
    };
    const summary = pane.locator('[data-slot=flow-summary]');
    const shot = async (label) => {
      if (!shots) return;
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ animations: 'disabled', path: join(shots, label + '.png') });
    };
    const only = process.argv.find((arg) => ['--build', '--app', '--workflow'].includes(arg));
    if (!only || only === '--build') {
      for (const [kind, latest, version, commit] of [
        ['latest', true, false, false],
        ['version', false, true, false],
        ['commit', false, false, true],
        ['fallback', false, false, false],
      ]) {
        const build = 'image-' + kind;
        await page.goto(core.url + '/builds/new');
        const search = pane.getByPlaceholder(/paste an address/i).first();
        await search.fill(repo);
        await search.press('Enter');
        await pane.locator('[data-slot=flow-choice][data-value="Dockerfile"]').waitFor({ timeout: 30000 });
        await step.getByRole('textbox', { name: 'Name' }).fill(build);
        await proceed('Runs on');
        await proceed('Image');
        await step.getByText('Versions', { exact: true }).click();
        const toggle = async (name, on) => {
          const box = step.getByRole('checkbox', { name });
          if ((await box.isChecked()) !== on) await box.click();
        };
        await toggle(/The latest tag/, latest);
        await toggle(/Version tags/, version);
        await toggle(/Commit tag/, commit);
        const preview = (await summary.innerText()).replace(/\s+/g, ' ');
        const refs = Array.from(preview.matchAll(/ -t (\S+)/g), (m) => m[1]);
        assert.ok(refs.length);
        if (kind === 'fallback') assert.match(await step.innerText(), /No tags selected/);
        else assert.ok(preview.includes('Tags ' + refs.map((ref) => ref.split(':')[1]).join(', ')), preview);
        await step.getByRole('switch', { name: /Build it now/ }).click();
        await shot('tags-' + kind);
        await next();
        await page.waitForURL(/\/builds\/[0-9a-f]{24}/);
        await pane.locator('[data-page-part="0"]').getByRole('tab').first().waitFor();
        const saved = await core.read('GetBuild', { build });
        assert.deepEqual([saved.config.tag_latest, saved.config.tag_version, saved.config.tag_commit], [latest, version, commit]);
        if (commit) await core.write('ReadBuildSource', { build });
        const actual = await core.read('GetBuildImages', { build });
        console.log(kind, refs, actual.next_tags);
        assert.deepEqual(refs, actual.next_tags);
      }
    }
    if (!only || only === '--app') {
      const { manifest } = await core.write('StartGithubAppManifest', { name: 'Vigil', org: 'acme' });
      const gh = fake.makeApp(manifest, { login: 'acme', type: 'Organization' });
      const installation = fake.install({ account: 'acme', selection: 'selected', repos: [address] });
      await core.write('RegisterGithubApp', {
        app_id: gh.id,
        private_key: gh.pem,
        webhook_secret: gh.webhook_secret,
        server_url: fake.base,
      });
      const inspected = await core.read('InspectGitRepo', { repo: address, provider: fake.host });
      assert.equal(inspected.via, 'app');
      const deployRequests = [];
      page.on('request', (req) => {
        if (req.url().endsWith('/DeployApp')) deployRequests.push(req.url());
      });
      for (const on of [true, false]) {
        const app = on ? 'on-push' : 'push-off';
        await page.goto(core.url + '/apps/new?from=git&repo=' + encodeURIComponent(address) + '&provider=' + encodeURIComponent(fake.host));
        await step.getByRole('combobox', { name: 'Branch' }).waitFor();
        await proceed('Server and name');
        await step.getByLabel('Name', { exact: true }).first().fill(app);
        await proceed('Environment');
        await proceed('Review');
        const first = step.getByRole('switch', { name: /^Deploy now/ });
        assert.ok(await first.isChecked());
        await first.click();

        const push = step.getByRole('switch', { name: /Deploy on pushes to main/ });
        assert.ok(await push.isChecked());
        if (!on) await push.click();
        assert.equal(await first.isChecked(), false);
        const review = (await summary.innerText()).replace(/\s+/g, ' ');
        assert.match(review, /No deployment on creation/);
        assert.match(review, on ? /Deploy on pushes to main/ : /Ignore pushes to main/);
        assert.doesNotMatch(review, /Waits for you/);
        await shot(app);
        await next();
        await page.waitForURL(/\/apps\/(?!new)[^/]+/);
        await pane.locator('[data-page-part="0"]').getByRole('tab').first().waitFor();
        const saved = await core.read('GetApp', { app });
        assert.equal(saved.config.deploy_on.github_app, on);
        assert.ok(saved.config.rollback_on_failure);
        assert.equal(saved.config.branch, 'main');
        await core.write('SetApprovalPolicy', { target: { type: 'App', id: saved.id }, approver_groups: [], required: 1 });
      }
      assert.deepEqual(deployRequests, []);
      const sha = fake.commit(address, { 'compose.yaml': compose + '\n# test push ' + browser.browserType().name() + '\n' });
      const delivery = await fake.deliver('push', fake.pushPayload(installation, address, sha), { url: core.url + '/listener/github-app' });
      assert.equal(delivery.status, 202);
      const hits = delivery.body.triggered;
      console.log(
        'GitHub delivery',
        hits.map((x) => [x.name, x.operation, x.say?.code, x.error]),
      );
      assert.deepEqual(
        hits.filter((x) => x.operation === 'DeployApp').map((x) => x.name),
        ['on-push'],
      );
      assert.equal(hits.find((x) => x.name === 'push-off')?.say?.code, 'hook.ownWebhookOnly');
      const other = await fake.deliver('push', fake.pushPayload(installation, address, sha, 'feature'), {
        url: core.url + '/listener/github-app',
      });
      assert.equal(other.status, 202);
      assert.equal(other.body.triggered.length, 2);
      assert.ok(other.body.triggered.every((x) => x.ignored));
    }
    if (!only || only === '--workflow') {
      const template = (await core.read('ListWorkflowTemplates')).find((t) => t.id === 'on-failed-deploy');
      assert.deepEqual(template.config.events, [{ on: 'deploy_failed', type: '', names: '', alert_types: [], enabled: true }]);
      for (const [workflow, enabled, names] of [
        ['rollback-default', true, ''],
        ['rollback-scope', true, 'shop-*, web'],
        ['rollback-off', false, ''],
      ]) {
        await page.goto(core.url + '/workflows/new?template=on-failed-deploy');
        await step.getByText('When a deploy fails', { exact: true }).first().waitFor();
        await proceed('When it runs');
        const rollback = step.getByRole('switch', { name: 'Roll back failed app deployments' });
        assert.ok(await rollback.isChecked());
        assert.match(await step.innerText(), /all apps/);
        if (names) await step.getByRole('textbox', { name: /Names to match/ }).fill(names);
        if (!enabled) await rollback.press('Space');
        const state = !enabled
          ? 'Automatic rollback off'
          : names
            ? 'Automatic rollback for apps matching ' + names
            : 'Automatic rollback for all apps';
        assert.ok((await summary.innerText()).includes(state));
        await shot(workflow);
        await proceed('Name');
        await step.getByRole('textbox').first().fill(workflow);
        assert.ok((await step.innerText()).includes(state));
        await step.getByRole('button', { name: enabled ? 'Create and enable rollback' : 'Create with rollback off' }).click();
        await page.waitForURL(/\/workflows\/[0-9a-f]{24}/);
        await pane.locator('[data-page-part="0"]').getByRole('tab').first().waitFor();
        const saved = await core.read('GetWorkflow', { workflow });
        assert.deepEqual(saved.config.events, [{ ...template.config.events[0], enabled, names }]);
        console.log('ok', workflow, 'saved with the shown scope and state');
      }
    }
    await core.write('SetUserLanguage', { language: 'de' });
    await page.setViewportSize({ width: 320, height: 820 });
    if (!only || only === '--app') {
      await page.goto(core.url + '/apps/new?from=git&repo=' + encodeURIComponent(address) + '&provider=' + encodeURIComponent(fake.host));
      await step.getByRole('combobox', { name: 'Branch' }).waitFor();
      await proceed('Server und Name');
      await step.getByLabel('Name', { exact: true }).first().fill('phone-check');
      await proceed('Umgebungsvariablen');
      await proceed('Prüfen');
      await step.getByRole('switch', { name: /^Jetzt deployen/ }).click();
      const push = step.getByRole('switch', { name: /Bei Pushes auf main deployen/ });
      assert.ok(await push.isChecked());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await shot('push-de-phone');
    }
    await page.goto(core.url + '/workflows/new?template=on-failed-deploy');
    await step.getByText('Wenn ein Deploy fehlschlägt', { exact: true }).first().waitFor();
    await proceed('Trigger');
    const deSwitch = step.getByRole('switch', { name: 'Fehlgeschlagene App-Deployments zurückrollen' });
    assert.ok(await deSwitch.isChecked());
    await step.getByRole('textbox', { name: /Namensfilter/ }).fill('sehr-langer-anwendungsname-fuer-einen-shop-*');
    await proceed('Name');
    await step.getByRole('button', { name: 'Erstellen und Rollback aktivieren' }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await shot('rollback-de-phone');
    assert.deepEqual(errors, []);
  });
} finally {
  await Promise.all([fake.stop(), host.close()]);
}
