// The dev Vite without hot reload or file watching, so edits elsewhere in the tree never reload a page mid-run
// (e2e/suite-env.sh vite):
//   cd packages/web && VIGIL_CORE=http://localhost:9183 npx vite --config ../../e2e/vite-static.config.mjs --port 5583 --strictPort
import { fileURLToPath } from 'node:url';
import base from '../packages/web/vite.config.ts';

export default {
  ...base,
  root: fileURLToPath(new URL('../packages/web', import.meta.url)),
  server: { ...base.server, hmr: false, watch: null },
};
