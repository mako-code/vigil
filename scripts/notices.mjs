#!/usr/bin/env node
// THIRD_PARTY_NOTICES.md, from what the build takes: the npm packages Core runs and the web app and docs bundle
// (package-lock.json and their licence files in node_modules), the Go agent's modules (agent/go.mod, their licence
// files from the module cache) and the programs the Dockerfile copies into the images. The images carry the file at
// /usr/share/doc/vigil/.
//
//   node scripts/notices.mjs            write THIRD_PARTY_NOTICES.md
//   node scripts/notices.mjs --check    exit 1 when THIRD_PARTY_NOTICES.md is not what this would write
//
// Needs `npm ci` (node_modules) and Go (`go mod download` finds the agent's modules in the cache, or fetches them).
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const OUT = join(ROOT, 'THIRD_PARTY_NOTICES.md');
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')).packages;
const dockerfile = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');

// What each part of Vigil ships: Core's image runs these workspaces' node_modules, the web app bundles its own, and
// the docs site (built by VitePress, a development dependency) bundles VitePress's theme and what it runs in the browser.
const CORE = ['packages/shared', 'packages/core', 'packages/cli', 'packages/client'];
const WEB = ['packages/web'];
const DOCS_RUNTIME = [
  'vitepress',
  'vue',
  '@vue/runtime-dom',
  '@vue/runtime-core',
  '@vue/reactivity',
  '@vue/shared',
  '@vueuse/core',
  '@vueuse/shared',
  '@vueuse/integrations',
  'focus-trap',
  'tabbable',
  'mark.js',
  'minisearch',
];
// Vigil's own workspaces, which are not third-party
const OWN = (name) => name.startsWith('@vigil/') || name === 'web';
// Etro's items the web app holds as source (scripts/etro.mjs installs them into packages/web/src/etro)
const etro = JSON.parse(readFileSync(join(ROOT, 'packages/web/etro.json'), 'utf8'));

// microsandbox's image brings libkrunfw, which embeds a Linux kernel: their versions as that image ships them, read
// from the files (`ls /usr/local/lib/libkrunfw*`; `grep -a -o 'Linux version [0-9.]*' /usr/local/lib/libkrunfw.so.*`).
// When MSB_VERSION moves, read them again from the new image and add its row.
const KRUNFW = { '0.7.16': { libkrunfw: '5.6.1', kernel: '6.12.118' } };

// A package that carries no licence file of its own gets its licence's standard text (sugar-high, the code editor
// item's highlighter, ships none).
const STANDARD = {
  MIT: `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
  ISC: `Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby
granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.`,
};

// The Go standard library, compiled into vigil-agent
const GO_LICENSE = `Copyright 2009 The Go Authors.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the
following conditions are met:

   * Redistributions of source code must retain the above copyright notice, this list of conditions and the following
disclaimer.
   * Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the
following disclaimer in the documentation and/or other materials provided with the distribution.
   * Neither the name of Google LLC nor the names of its contributors may be used to endorse or promote products
derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES,
INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

const fail = (msg) => {
  console.error(`notices: ${msg}`);
  process.exit(1);
};

/** The lockfile path a package at `from` gets for `name`: its own node_modules, then each folder above. */
function resolve(from, name) {
  for (let dir = from; ;) {
    const at = `${dir ? `${dir}/` : ''}node_modules/${name}`;
    if (lock[at]) return at;
    if (!dir) return null;
    const i = dir.lastIndexOf('/node_modules/');
    dir = i >= 0 ? dir.slice(0, i) : '';
  }
}

/** Every package `roots` bring at run time (dependencies and the optional ones installed), by lockfile path. */
function closure(roots) {
  const seen = new Set();
  const queue = [...roots];
  while (queue.length) {
    const at = queue.shift();
    const entry = lock[at];
    if (!entry) continue;
    const deps = { ...entry.dependencies, ...entry.optionalDependencies, ...entry.peerDependencies };
    for (const name of Object.keys(deps)) {
      const dep = resolve(at, name);
      if (!dep || seen.has(dep)) continue;
      const target = lock[dep].link ? lock[dep].resolved : dep;
      if (lock[dep].link) {
        queue.push(target);
        continue;
      }
      seen.add(dep);
      queue.push(dep);
    }
  }
  return seen;
}

const nameOf = (at) => at.slice(at.lastIndexOf('node_modules/') + 'node_modules/'.length);
const parts = new Map(); // lockfile path → the parts of Vigil that ship it
const mark = (set, part) => {
  for (const at of set) if (!OWN(nameOf(at))) parts.set(at, [...new Set([...(parts.get(at) ?? []), part])]);
};
mark(closure(CORE), 'Core');
mark(closure(WEB), 'web app');
mark(
  new Set(
    DOCS_RUNTIME.map((n) => `node_modules/${n}`).filter((at) => lock[at] || fail(`${at} is not in package-lock.json: update DOCS_RUNTIME`)),
  ),
  'docs',
);

const LICENSE_FILE = /^(licen[cs]e|copying)(\.(md|txt|markdown))?$|^licen[cs]e[-_.]/i;
const COPYRIGHT = /^\s*(copyright\b|\(c\)\s|©)/i;

/** A licence's text split into its copyright lines and the rest. */
function split(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const notices = lines.filter((l) => COPYRIGHT.test(l)).map((l) => l.trim());
  const body = lines
    .filter((l) => !COPYRIGHT.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { notices, body };
}

const entries = []; // { name, version, license, parts, notices, body }
for (const [at, shippedIn] of parts) {
  const entry = lock[at];
  const name = nameOf(at);
  const dir = join(ROOT, at);
  if (!existsSync(dir)) fail(`${name} is not installed: run npm ci first`);
  const files = readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f))
    .sort();
  let notices = [];
  let body = '';
  if (files.length) {
    const texts = files.map((f) => split(readFileSync(join(dir, f), 'utf8')));
    notices = texts.flatMap((t) => t.notices);
    body = texts.map((t) => t.body).join('\n\n');
  } else if (STANDARD[entry.license]) {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const author = typeof pkg.author === 'string' ? pkg.author.split('<', 1)[0].trimEnd() : pkg.author?.name;
    notices = author ? [`Copyright (c) ${author}`] : [];
    body = STANDARD[entry.license];
  } else fail(`${name}@${entry.version} has no licence file and no standard text for "${entry.license}" here`);
  entries.push({ name, version: entry.version, license: entry.license ?? 'see its text', parts: shippedIn.sort(), notices, body });
}
entries.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

// the Go agent's modules, at the versions go.mod requires
const gomod = readFileSync(join(ROOT, 'agent/go.mod'), 'utf8');
const requires = [...gomod.matchAll(/^\s*(?:require\s+)?([a-z0-9.\-]+\/[\w.\-/]+)\s+(v[\w.\-+]+)(?:\s*\/\/.*)?$/gm)].map((m) => ({
  path: m[1],
  version: m[2],
}));
const goEntries = requires.map(({ path, version }) => {
  let dir;
  try {
    dir = JSON.parse(
      execFileSync('go', ['mod', 'download', '-json', `${path}@${version}`], { cwd: join(ROOT, 'agent'), encoding: 'utf8' }),
    ).Dir;
  } catch (e) {
    fail(`could not find ${path}@${version} (Go installed? cd agent && go mod download): ${e.message.split('\n')[0]}`);
  }
  const files = readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f) || /^patents$/i.test(f))
    .sort();
  if (!files.length) fail(`${path}@${version} has no licence file`);
  const texts = files.map((f) => split(readFileSync(join(dir, f), 'utf8')));
  return { name: path, version, notices: texts.flatMap((t) => t.notices), body: texts.map((t) => t.body).join('\n\n') };
});

// the programs the Dockerfile copies in, at its versions
const arg = (name) => (new RegExp(`^(?:ARG\\s+)?${name}=(\\S+)`, 'm').exec(dockerfile) ?? fail(`the Dockerfile has no ${name}`))[1];
const msb = arg('MSB_VERSION');
const krun =
  KRUNFW[msb] ?? fail(`microsandbox ${msb} is new here: read libkrunfw's and the kernel's version from its image and add them to KRUNFW`);
const nodeTag = arg('NODE_IMAGE').split('@')[0];

const md = [];
md.push(
  '# Third-party notices',
  '',
  'Vigil is licensed under the MIT licence (`LICENSE`). Its images, web app and documentation also include software',
  'each under its own licence. This file lists them with their copyright notices and licence texts. Every image holds a',
  'copy at `/usr/share/doc/vigil/THIRD_PARTY_NOTICES.md`, beside `LICENSE`.',
  '',
  'It is written by `node scripts/notices.mjs` from `package-lock.json`, `agent/go.mod`, the `Dockerfile` and',
  '`packages/web/etro.json`; never edit it by hand.',
  '',
  '## Etro',
  '',
  "The web app's interface is built with Etro (<https://etro.mako-code.dev>). Etro's items are held as source in",
  "`packages/web/src/etro/` (installed by `scripts/etro.mjs` from Etro's registry) and bundled into the web app's files.",
  `Etro ${etro.version}, under the Etro Attribution License 1.0 (not MIT): an application that uses Etro shows the credit`,
  '"Built with Etro" in its interface, as Vigil does in the account menu, on the sign-in page and on Settings › Core.',
  '',
  '```',
  readFileSync(join(ROOT, 'packages/web/src/etro/LICENSE'), 'utf8').trim(),
  '```',
  '',
  `The items (${etro.items.length}, with the items they build on): ${etro.items.map((i) => `\`${i}\``).join(', ')}.`,
  '',
  '## Programs in the images',
  '',
  '| Program | Version | Licence | In | Source |',
  '|---|---|---|---|---|',
  `| Node.js | \`${nodeTag}\` | MIT, with the licences of what it bundles in \`/usr/local/LICENSE\` in the image | vigil-core, vigil-cli | <https://github.com/nodejs/node> |`,
  `| Docker CLI | ${arg('DOCKER_VERSION')} | Apache-2.0 | vigil-core, vigil-agent | <https://github.com/docker/cli> |`,
  `| Docker Compose | ${arg('COMPOSE_VERSION')}+vigil.2 | Apache-2.0 | vigil-core, vigil-agent | <https://github.com/docker/compose> |`,
  `| Docker Buildx | ${arg('BUILDX_VERSION')}+vigil.3 | Apache-2.0 | vigil-core, vigil-agent | <https://github.com/docker/buildx> |`,
  `| microsandbox (\`msb\`, \`msb-metrics\`) | ${msb} | Apache-2.0 | vigil-core, vigil-agent | <https://github.com/superradcompany/microsandbox> |`,
  `| libkrunfw | ${krun.libkrunfw} (from microsandbox ${msb}'s image) | LGPL-2.1-only; the Linux kernel it embeds: GPL-2.0-only | vigil-core, vigil-agent | [below](#libkrunfw-and-the-linux-kernel) |`,
  '| Expat (Git HTTP push) | 2.11.0 with [upstream fix](https://github.com/libexpat/libexpat/pull/1537) | MIT, see `/usr/share/doc/expat/COPYING` | vigil-core, vigil-agent | <https://github.com/libexpat/libexpat/tree/R_2_11_0> |',
  '| Wolfi packages including glibc, BusyBox and CA certificates, plus Git, OpenSSH, Bash, procps and tini in Core and agent | versions and licences in `/lib/apk/db/installed` (P, V and L fields) | individual package licences | vigil-core, vigil-agent, vigil-cli | <https://github.com/wolfi-dev/os> (recipes and upstream sources) |',
  '| The Go standard library, compiled into `vigil-agent` | the Go of `agent/go.mod` | BSD-3-Clause | vigil-core, vigil-agent | <https://go.dev/src> |',
  '',
  'Vigil replaces Buildx’s automatic builder name generator with Go’s crypto/rand in `deploy/docker-plugins/buildx-names.patch`.',
  'Vigil builds Compose and Buildx from the upstream releases with dependency updates listed in',
  '`deploy/docker-plugins/build.sh`. The plugin licences, Compose notice and Go module inventories are in',
  '`/usr/local/share/doc/vigil/` in Core and agent images. The Docker CLI and microsandbox are upstream binaries.',
  'Each project’s source repository includes the licences of the libraries it links.',
  '',
  '### libkrunfw and the Linux kernel',
  '',
  `microsandbox runs each sandbox on a Linux ${krun.kernel} kernel that libkrunfw (\`libkrunfw.so.${krun.libkrunfw}\`) carries.`,
  'libkrunfw is under the GNU Lesser General Public License 2.1, and the kernel under the GNU General Public License 2.0',
  '(<https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html>, <https://www.gnu.org/licenses/old-licenses/gpl-2.0.html>).',
  'Their source:',
  '',
  '- libkrunfw, with the kernel configuration and patches it applies: <https://github.com/containers/libkrunfw>, as',
  `  microsandbox builds it: <https://github.com/superradcompany/microsandbox>;`,
  `- the kernel: <https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-${krun.kernel}.tar.xz>.`,
  '',
  'For three years after the last image that carries them is published, anyone may ask for the complete corresponding',
  'source code of libkrunfw and of the kernel as built into that image: open an issue at',
  '<https://github.com/mako-code/vigil/issues>, naming the image and its version. It is sent on a medium customarily used',
  'for software interchange, for no more than the cost of sending it.',
  '',
  "## The Go agent's modules",
  '',
  '| Module | Version |',
  '|---|---|',
  ...goEntries.map((g) => `| \`${g.name}\` | ${g.version} |`),
  '',
  '## npm packages',
  '',
  'In **Core** (its image runs them), the **web app** (bundled into its files) or the **docs** site (bundled into its',
  'pages).',
  '',
  '| Package | Version | Licence | In |',
  '|---|---|---|---|',
  ...entries.map((e) => `| \`${e.name}\` | ${e.version} | ${e.license} | ${e.parts.join(', ')} |`),
  '',
  '## Licence texts',
  '',
  'Each text once, after the copyright notices of everything under it.',
);

// group by identical text (copyright lines aside), Go's own first, then the modules and packages by name
const groups = new Map();
const add = (label, notices, body) => {
  const key = body.replace(/\s+/g, ' ').trim();
  const g = groups.get(key) ?? { body, items: [] };
  g.items.push({ label, notices });
  groups.set(key, g);
};
add('The Go standard library', split(GO_LICENSE).notices, split(GO_LICENSE).body);
for (const g of goEntries) add(`${g.name} ${g.version}`, g.notices, g.body);
for (const e of entries) add(`${e.name} ${e.version}`, e.notices, e.body);
let n = 0;
for (const g of groups.values()) {
  n++;
  md.push('', `### Text ${n}`, '', 'For:', '');
  for (const item of g.items) md.push(`- ${item.label}${item.notices.length ? `: ${[...new Set(item.notices)].join('; ')}` : ''}`);
  md.push('', '```text', g.body, '```');
}
const text = `${md.join('\n').replace(/[ \t]+$/gm, '')}\n`;

if (process.argv.includes('--check')) {
  const now = existsSync(OUT) ? readFileSync(OUT, 'utf8') : '';
  if (now !== text) fail('THIRD_PARTY_NOTICES.md is out of date: run node scripts/notices.mjs');
  console.log(`notices: THIRD_PARTY_NOTICES.md is current (${entries.length} npm packages, ${goEntries.length} Go modules)`);
} else {
  writeFileSync(OUT, text);
  console.log(
    `notices: wrote THIRD_PARTY_NOTICES.md (${entries.length} npm packages, ${goEntries.length} Go modules, ${groups.size} licence texts)`,
  );
}
