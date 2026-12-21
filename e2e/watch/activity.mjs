// Activity (e2e/watch.mjs): Runs and changes (the chips, the search, Show older, a row opening its run), the run
// page (a deploy's log, a workflow run, a change to Core), the Docker events tab (a kind chip, Pause and Resume, an
// event's record under its row); each in English and German, light and
// dark, at three widths.
import { DELIBERATE, findClipped } from '../route-clip.mjs';

export default async function ({ core, open, shot, check, api, liveSwitch }) {
  const runs = await api('ListActivity', { limit: 100 });
  const deploy = runs.find((u) => u.operation === 'DeployApp' && u.success);
  const workflow = runs.find((u) => u.operation === 'RunWorkflow' && u.success);
  const failed = runs.find((u) => u.status === 'Complete' && !u.success && !u.cancelled);
  const coreChange = runs.find((u) => u.target.type === 'System');
  check(!!(deploy && workflow && failed && coreChange), 'the seed has a deploy, a workflow run, a failure and a change to Core');

  for (const [lang, theme] of [
    ['en', 'light'],
    ['de', 'dark'],
  ]) {
    for (const width of [390, 1440, 1920]) {
      const { ctx, page, errors } = await open({ lang, theme, width });
      for (const [path, name] of [
        ['/activity', 'runs'],
        ['/activity?tab=events', 'events'],
        [`/activity/${deploy?.id}`, 'run-deploy'],
        [`/activity/${workflow?.id}`, 'run-workflow'],
        [`/activity/${failed?.id}`, 'run-failed'],
        [`/activity/${coreChange?.id}`, 'run-core'],
      ]) {
        await page.goto(`${core}${path}`);
        await page.waitForSelector('[data-page-part="1"]', { timeout: 15000 });
        await page.waitForTimeout(700);
        await shot(page, `activity-${name}-${lang}-${theme}-${width}`);
      }
      check(!errors.length, `activity pages without errors (${lang}, ${theme}, ${width}) ${errors.join(' | ')}`);
      await ctx.close();
    }
  }

  const { ctx, page, errors } = await open({ lang: 'en', theme: 'light', width: 1440 });
  // every word follows the language switched live
  await page.goto(`${core}/activity`);
  await page.waitForSelector('tr[data-morph-key]', { timeout: 15000 });
  await liveSwitch(
    page,
    'Activity',
    ['Runs and changes', 'Docker events', 'What ran'],
    ['Runs und Änderungen', 'Docker-Events', 'Vorgang'],
  );
  await page.goto(`${core}/activity?tab=events`);
  await page.waitForTimeout(800);
  await liveSwitch(page, 'Docker events', ['A minute at a time'], ['Minute für Minute']);
  // runs and changes: the chips narrow, the search finds, a row opens its run
  await page.goto(`${core}/activity`);
  await page.waitForSelector('tr[data-morph-key]', { timeout: 15000 });
  await page.getByRole('button', { name: /^Failed/ }).click();
  await page.waitForTimeout(600);
  check(page.url().includes('show=failed'), 'the Failed chip filters (?show=failed)');
  const marks = await page.locator('tr[data-morph-key]').count();
  check(marks > 0, `failed runs are listed (${marks})`);
  await page.getByRole('button', { name: /^Failed/ }).click();
  await page.getByRole('searchbox').fill('deploy');
  await page.waitForTimeout(400);
  check(page.url().includes('q=deploy'), 'the search is kept in the address');
  check(
    await page
      .getByRole('status')
      .filter({ hasText: /update|change|run/i })
      .count(),
    'the search says how many it found',
  );
  await page.getByRole('searchbox').fill('');
  await page.goto(`${core}/activity/${deploy.id}`);
  await page.waitForSelector('text=every step succeeded', { timeout: 10000 }).catch(() => {});
  check(await page.getByText('every step succeeded').count(), "a deploy's log says how it went");
  await page.goto(`${core}/activity`);
  await page.waitForSelector('tr[data-morph-key]');
  await page.locator(`tr[data-morph-key="${workflow.id}"]`).click();
  await page.waitForURL(new RegExp(`/activity/${workflow.id}$`), { timeout: 10000 });
  check(await page.getByRole('heading', { name: /watch-nightly/ }).count(), 'a row opens its run, titled for what ran');
  // a workflow's run lists its steps (components/WorkflowRun.tsx): the seed's two
  await page.waitForSelector('[data-slot=workflow-run] li', { timeout: 10000 }).catch(() => {});
  const steps = await page.locator('[data-slot=workflow-run] ul[aria-label] > li').allInnerTexts();
  check(steps.length >= 2 && steps.some((x) => x.includes('Wait again')), `a workflow run lists its steps (${steps.length})`);
  await shot(page, 'activity-run-workflow-steps-en-light-1440');

  // Docker events: a kind chip, Pause, an event's record
  await page.goto(`${core}/activity?tab=events`);
  await page.waitForSelector('[role=log] tbody tr', { timeout: 20000 });
  await page.getByRole('button', { name: /^Containers/ }).click();
  await page.waitForTimeout(400);
  const rows = await page.locator('[role=log] tbody tr').count();
  check(rows > 0, `the Containers chip leaves container events (${rows})`);
  await page.getByRole('button', { name: 'Pause' }).click();
  check(await page.getByRole('button', { name: 'Resume' }).count(), 'Pause holds the events, and offers Resume');
  await page.getByRole('button', { name: 'Resume' }).click();
  await page
    .locator('[role=log] tbody tr')
    .first()
    .click({ position: { x: 30, y: 10 } });
  await page.waitForTimeout(400);
  check(await page.getByText('What Docker said').count(), 'an event opens its record under its row');
  await shot(page, 'activity-events-record-en-light-1440');
  await page
    .getByRole('button', { name: /^Only / })
    .first()
    .click();
  await page.waitForTimeout(300);
  check(((await page.getByRole('searchbox').inputValue()) ?? '').length > 0, 'Only this name finds its events');
  check(!errors.length, `activity flows without errors ${errors.join(' | ')}`);
  await ctx.close();

  // ---- Docker events: no cell's text is cut off without an ellipsis, and its whole text is a point or a press away.
  // At 390, 1440 and 2560, in English and German, with an event whose name, image and project are longer than any
  // column (put into the backlog's answer in the browser: Docker makes none this long on its own here). The table must
  // not scroll sideways inside its card, where its Detail column would be cut at the card's edge with nothing to say
  // there was more.
  const servers = await api('ListServers');
  const LONG = {
    ts: Date.now(),
    type: 'container',
    action: 'die',
    actor_id: 'f00d'.repeat(16),
    actor_name: 'a-container-with-a-name-far-too-long-for-its-column-at-any-width-of-the-window-1',
    attributes: {
      name: 'a-container-with-a-name-far-too-long-for-its-column-at-any-width-of-the-window-1',
      image: 'registry.example.com/platform/a-rather-long-image-name-for-a-worker:1.37.0-alpine3.22',
      exitCode: '137',
      'com.docker.compose.project': 'a-compose-project-with-a-long-name-too-and-then-some-more-of-it',
    },
    server_id: servers[0]?.id,
  };
  const DETAIL = `${LONG.attributes.image} · exit 137 · ${LONG.attributes['com.docker.compose.project']}`;
  for (const lang of ['en', 'de']) {
    for (const width of [390, 1440, 2560]) {
      const { ctx: c2, page: p2, errors: e2 } = await open({ lang, theme: lang === 'en' ? 'light' : 'dark', width });
      await p2.route(/\/api\/v1\/ListDockerEvents$/, async (route) => {
        const answer = await route.fetch();
        const rows = await answer.json().catch(() => []);
        return route.fulfill({ response: answer, json: [LONG, ...(Array.isArray(rows) ? rows : [])] });
      });
      await p2.goto(`${core}/activity?tab=events`);
      await p2.waitForSelector('table[data-docker-events] tbody tr', { timeout: 20000 });
      await p2.waitForTimeout(600);
      const seen = await p2.evaluate((name) => {
        const table = document.querySelector('table[data-docker-events]');
        const box = table.parentElement;
        const cut = [];
        // every heading and cell, and the name inside its cell: what does not fit ends in an ellipsis and says itself whole
        for (const el of table.querySelectorAll('th, td, td a, td button')) {
          if (!el.getClientRects().length || el.scrollWidth <= el.clientWidth + 1) continue;
          const s = getComputedStyle(el);
          const text = (el.textContent ?? '').trim();
          const whole = (el.getAttribute('title') ?? '').trim();
          if (s.textOverflow !== 'ellipsis' || s.overflowX === 'visible' || whole !== text)
            cut.push(`${el.tagName} "${text.slice(0, 40)}"`);
        }
        const row = [...table.querySelectorAll('tbody tr')].find((tr) => tr.textContent.includes(name.slice(0, 12)));
        const cells = row
          ? [...row.cells].map((td) => ({
              shown: td.getClientRects().length > 0,
              title: td.getAttribute('title') ?? td.querySelector('[title]')?.getAttribute('title') ?? '',
            }))
          : [];
        return {
          sideways: box.scrollWidth - box.clientWidth,
          cut,
          cells,
          cue: table.closest('[data-scroll-cue]')?.getAttribute('data-more-columns') ?? '',
        };
      }, LONG.actor_name);
      check(
        seen.sideways <= 1,
        `Docker events (${lang}, ${width}): the table fits its card, nothing scrolls sideways (${seen.sideways}px)`,
      );
      check(
        !seen.cut.length,
        `Docker events (${lang}, ${width}): every text that does not fit ends in an ellipsis with its whole text in its title ${seen.cut.join(', ')}`,
      );
      check(seen.cells[1]?.title === LONG.actor_name, `Docker events (${lang}, ${width}): the long name says itself whole`);
      // the Detail column is there from 1024 px on: its long text says itself whole; under that, the row's record does
      const detail = seen.cells[4];
      if (width >= 1024)
        check(detail?.shown && detail.title === DETAIL, `Docker events (${lang}, ${width}): the Detail cell's title is all of it`);
      else check(detail && !detail.shown, `Docker events (${lang}, ${width}): no Detail column at this width`);
      const clipped = await p2.evaluate(findClipped, DELIBERATE);
      check(
        !clipped.found.length,
        `Docker events (${lang}, ${width}): nothing on the page is cut off ${JSON.stringify(clipped.found).slice(0, 300)}`,
      );
      await shot(p2, `activity-events-long-${lang}-${width}`);
      // a press on the row: its record says everything in full (the way on a touch screen, and for the columns a
      // narrow window leaves out)
      await p2
        .locator('table[data-docker-events] tbody tr')
        .filter({ hasText: LONG.actor_name.slice(0, 12) })
        .first()
        .click({ position: { x: 30, y: 10 } });
      await p2.waitForTimeout(400);
      const record = await p2.locator('table[data-docker-events] tbody').innerText();
      check(
        record.includes(LONG.attributes.image) &&
          record.includes(LONG.attributes['com.docker.compose.project']) &&
          /exit 137/.test(record) &&
          record.includes(LONG.actor_name),
        `Docker events (${lang}, ${width}): the row's record says the image, the exit code, the project and the name in full`,
      );
      const after = await p2.evaluate(findClipped, DELIBERATE);
      check(
        !after.found.length,
        `Docker events (${lang}, ${width}): nothing is cut off with the record open ${JSON.stringify(after.found).slice(0, 300)}`,
      );
      await shot(p2, `activity-events-long-record-${lang}-${width}`);
      check(!e2.length, `Docker events (${lang}, ${width}) without errors ${e2.join(' | ')}`);
      await c2.close();
    }
  }
}
