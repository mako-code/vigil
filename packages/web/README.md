# Vigil's web app

The interface Core serves: React 19, Vite and Tailwind 4 on Etro's items, in English and German.

```sh
npm run dev -w web          # Vite on :5480; the API is proxied to Core at $VIGIL_CORE (default http://localhost:8460)
npm run build -w web        # the static app in packages/web/dist, which Core serves, then Core's own pages in dist/own-pages
npm run typecheck -w web    # TypeScript and React effect checks
node scripts/etro.mjs add <item>   # an Etro item, as source in src/etro
```

Start a Core first (the repository's `CONTRIBUTING.md` says how). Core's own pages are not served by Vite: build, then open them on Core's own port. Where things are:

| Path | What |
|---|---|
| `src/main.tsx`, `src/App.tsx` | boot: the styles, the theme, the words, then sign-in or the window |
| `src/routes.tsx` | every page and its address |
| `src/shell` | the window: sidebar, top bar, crumbs, command bar, popovers |
| `src/components/page.tsx` | a page's anatomy: Page, ResourceHeader, TabBody, Columns, Section, Facts |
| `src/pages`, `src/components` | the pages and the pieces they share |
| `src/lib` | the API calls, the live socket, the store (signals), the router, places, formats |
| `src/etro` | Etro's items, written by `scripts/etro.mjs`; never edited by hand (Etro Attribution License 1.0) |
| `src/i18n` | every word, `en/<area>.ts` and `de/<area>.ts` |
| `share.html`, `github-app.html`, `src/own`, `own-public` | Core's own pages, outside the app: what a share link opens (for people who are not signed in) and the hand-over that posts a GitHub App's manifest to GitHub. Documents and a build of their own (`vite.own.config.ts` → `dist/own-pages`), with none of the app's code but Etro's items, the wordmark and their own words |

See [the design system](../../docs/DESIGN_SYSTEM.md) for page layouts and [the route table](src/routes.tsx) for page loading.

The tests in `test/*.test.ts` run with Core's and the shared package's (`npm test`). They test code that needs no browser (go keys, kinds, i18n words, schedule words, addresses, agent commands, the share page's logic). A few read files of the app: `go-keys.test.ts` reads `src/routes.tsx` (each go key's place is a route), `type-groups.test.ts` reads `src/pages/settings/type-groups.ts`, `own-pages.test.ts` reads what Core's own pages import.

The web type check reports unused locals and parameters in Vigil. Etro ships as source in `src/etro`, so its unused declarations are exempt. Other type errors there still fail the check.

## Regenerate Vigil’s icons

Run `node scripts/app-icons.mjs` from the repository root with Python 3 and Playwright's Chromium installed.
It writes the React mark, the app icons and the documentation logos. Use `node scripts/app-icons.mjs --check`
to compare all nine files without changing them. The install manifest lives in `public/manifest.webmanifest`.

The input paths live in `scripts/brand/outlined.json`. To change the lettering, use Python with fontTools and Brotli
to run `scripts/brand/outline.py` on `node_modules/@fontsource-variable/mona-sans/files/mona-sans-latin-wght-normal.woff2`.
Review its JSON output before replacing the outlines.
