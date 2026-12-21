import { join } from 'node:path';
import { chromium, webkit } from 'playwright-core';
import { startCore } from '../packages/core/test/helpers.ts';

/** Use a fresh Core per engine. The checks change account preferences and instance-wide settings. */
export async function checkInBrowsers(options, check) {
  const engines = process.argv.includes('--both') ? [chromium, webkit] : [process.argv.includes('--webkit') ? webkit : chromium];
  for (const engine of engines) {
    const out = process.env.SHOTS;
    const shots = out && engines.length > 1 ? join(out, engine.name()) : out;
    console.log(engine.name());
    const core = await startCore(options);
    let browser;
    try {
      browser = await engine.launch();
      await check({ browser, core, shots });
    } finally {
      await Promise.all([browser?.close(), core.stop()]);
    }
  }
}
