# Third-party notices

Vigil is licensed under the MIT licence (`LICENSE`). Its images, web app and documentation also include software
each under its own licence. This file lists them with their copyright notices and licence texts. Every image holds a
copy at `/usr/share/doc/vigil/THIRD_PARTY_NOTICES.md`, beside `LICENSE`.

It is written by `node scripts/notices.mjs` from `package-lock.json`, `agent/go.mod`, the `Dockerfile` and
`packages/web/etro.json`; never edit it by hand.

## Etro

The web app's interface is built with Etro (<https://etro.mako-code.dev>). Etro's items are held as source in
`packages/web/src/etro/` (installed by `scripts/etro.mjs` from Etro's registry) and bundled into the web app's files.
Etro 2.1.0, under the Etro Attribution License 1.0 (not MIT): an application that uses Etro shows the credit
"Built with Etro" in its interface, as Vigil does in the account menu, on the sign-in page and on Settings › Core.

```
Etro Attribution License 1.0

Copyright (c) 2026 mako-code
https://etro.mako-code.dev

1. Permission

You may use, copy, modify, combine, distribute, sublicense and sell Etro and
works made with it, for personal and commercial purposes, free of charge.
You may keep the rest of your work private and choose its license.

2. Attribution

If you make an application or site that uses Etro available to other people,
show the readable credit “Built with Etro” or an equivalent clear attribution
in its normal interface. A footer, settings screen, credits page or About view
is sufficient. One credit per application or site is enough. A source comment
alone is insufficient for a user-facing application. A link to
https://etro.mako-code.dev is welcome and optional.

If you distribute Etro source, icons or modified Etro components, keep the above
copyright notice and either a copy of this license or a link to
https://etro.mako-code.dev/license with the distributed code. For a tool
with no visual interface, put the credit in its help or documentation.

3. Other material

Third-party software, fonts, icons and other third-party works retain their
own licenses. This license covers only material the copyright holder has
the right to license. Attribution does not imply endorsement.

4. Warranty

Etro is provided as is, without warranties. To the extent allowed by law,
the copyright holder is not liable for loss arising from its use. Nothing in
these terms excludes rights or liability that cannot lawfully be excluded.
```

The items (80, with the items they build on): `alert`, `alert-dialog`, `animated-number`, `ansi`, `badge`, `bar-chart`, `bottom-tabs`, `breadcrumb`, `built-with-etro`, `bulk-bar`, `button`, `button-group`, `card`, `checkbox`, `collapsible`, `combobox`, `command-bar`, `command-snippet`, `copy-button`, `data-table`, `description-list`, `dialog`, `digest-chip`, `drawer`, `dropdown-menu`, `empty-state`, `etro-pairs`, `etro-provider`, `etro-theme`, `field`, `icons`, `inline-edit`, `input`, `input-group`, `input-otp`, `iso`, `json-viewer`, `kbd`, `label`, `line-chart`, `multi-select`, `native-select`, `number-field`, `page-header`, `page-shell`, `passkey-ceremony`, `password-input`, `popover`, `progress`, `qr-code`, `radio-group`, `recent-activity`, `recovery-codes`, `relative-time`, `reorder-list`, `segmented-control`, `select`, `separator`, `setup-checklist`, `sheet`, `sidebar`, `skeleton`, `sparkline`, `spinner`, `split-button`, `stat`, `status-mark`, `step-form`, `swatch-picker`, `switch`, `table`, `tabs`, `tag-input`, `textarea`, `theme-toggle`, `toast`, `toggle-group`, `tooltip`, `top-bar`, `totp-setup`.

## Programs in the images

| Program | Version | Licence | In | Source |
|---|---|---|---|---|
| Node.js | `node:26-trixie-slim` | MIT, with the licences of what it bundles in `/usr/local/LICENSE` in the image | vigil-core, vigil-cli | <https://github.com/nodejs/node> |
| Docker CLI | 29.10.2 | Apache-2.0 | vigil-core, vigil-agent | <https://github.com/docker/cli> |
| Docker Compose | v5.8.1+vigil.2 | Apache-2.0 | vigil-core, vigil-agent | <https://github.com/docker/compose> |
| Docker Buildx | v0.39.1+vigil.3 | Apache-2.0 | vigil-core, vigil-agent | <https://github.com/docker/buildx> |
| microsandbox (`msb`, `msb-metrics`) | 0.7.16 | Apache-2.0 | vigil-core, vigil-agent | <https://github.com/superradcompany/microsandbox> |
| libkrunfw | 5.6.1 (from microsandbox 0.7.16's image) | LGPL-2.1-only; the Linux kernel it embeds: GPL-2.0-only | vigil-core, vigil-agent | [below](#libkrunfw-and-the-linux-kernel) |
| Expat (Git HTTP push) | 2.11.0 with [upstream fix](https://github.com/libexpat/libexpat/pull/1537) | MIT, see `/usr/share/doc/expat/COPYING` | vigil-core, vigil-agent | <https://github.com/libexpat/libexpat/tree/R_2_11_0> |
| Wolfi packages including glibc, BusyBox and CA certificates, plus Git, OpenSSH, Bash, procps and tini in Core and agent | versions and licences in `/lib/apk/db/installed` (P, V and L fields) | individual package licences | vigil-core, vigil-agent, vigil-cli | <https://github.com/wolfi-dev/os> (recipes and upstream sources) |
| The Go standard library, compiled into `vigil-agent` | the Go of `agent/go.mod` | BSD-3-Clause | vigil-core, vigil-agent | <https://go.dev/src> |

Vigil replaces Buildx’s automatic builder name generator with Go’s crypto/rand in `deploy/docker-plugins/buildx-names.patch`.
Vigil builds Compose and Buildx from the upstream releases with dependency updates listed in
`deploy/docker-plugins/build.sh`. The plugin licences, Compose notice and Go module inventories are in
`/usr/local/share/doc/vigil/` in Core and agent images. The Docker CLI and microsandbox are upstream binaries.
Each project’s source repository includes the licences of the libraries it links.

### libkrunfw and the Linux kernel

microsandbox runs each sandbox on a Linux 6.12.118 kernel that libkrunfw (`libkrunfw.so.5.6.1`) carries.
libkrunfw is under the GNU Lesser General Public License 2.1, and the kernel under the GNU General Public License 2.0
(<https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html>, <https://www.gnu.org/licenses/old-licenses/gpl-2.0.html>).
Their source:

- libkrunfw, with the kernel configuration and patches it applies: <https://github.com/containers/libkrunfw>, as
  microsandbox builds it: <https://github.com/superradcompany/microsandbox>;
- the kernel: <https://cdn.kernel.org/pub/linux/kernel/v6.x/linux-6.12.118.tar.xz>.

For three years after the last image that carries them is published, anyone may ask for the complete corresponding
source code of libkrunfw and of the kernel as built into that image: open an issue at
<https://github.com/mako-code/vigil/issues>, naming the image and its version. It is sent on a medium customarily used
for software interchange, for no more than the cost of sending it.

## The Go agent's modules

| Module | Version |
|---|---|
| `github.com/coder/websocket` | v1.8.17 |
| `github.com/creack/pty` | v1.1.24 |
| `golang.org/x/sys` | v0.51.0 |

## npm packages

In **Core** (its image runs them), the **web app** (bundled into its files) or the **docs** site (bundled into its
pages).

| Package | Version | Licence | In |
|---|---|---|---|
| `@babel/runtime` | 8.1.8 | MIT | web app |
| `@base-ui/react` | 1.10.0 | MIT | web app |
| `@base-ui/utils` | 0.6.0 | MIT | web app |
| `@codemirror/autocomplete` | 6.20.4 | MIT | web app |
| `@codemirror/commands` | 6.11.2 | MIT | web app |
| `@codemirror/lang-javascript` | 6.2.5 | MIT | web app |
| `@codemirror/lang-json` | 6.0.2 | MIT | web app |
| `@codemirror/lang-yaml` | 6.1.4 | MIT | web app |
| `@codemirror/language` | 6.13.1 | MIT | web app |
| `@codemirror/legacy-modes` | 6.5.5 | MIT | web app |
| `@codemirror/lint` | 6.9.8 | MIT | web app |
| `@codemirror/merge` | 6.13.0 | MIT | web app |
| `@codemirror/search` | 6.7.3 | MIT | web app |
| `@codemirror/state` | 6.7.6 | MIT | web app |
| `@codemirror/streamparser` | 6.0.0 | MIT | web app |
| `@codemirror/view` | 6.44.3 | MIT | web app |
| `@floating-ui/core` | 1.8.0 | MIT | web app |
| `@floating-ui/dom` | 1.8.0 | MIT | web app |
| `@floating-ui/react-dom` | 2.1.9 | MIT | web app |
| `@floating-ui/utils` | 0.2.12 | MIT | web app |
| `@fontsource-variable/inter` | 5.3.2 | OFL-1.1 | web app |
| `@fontsource-variable/jetbrains-mono` | 5.3.1 | OFL-1.1 | web app |
| `@fontsource-variable/mona-sans` | 5.3.1 | OFL-1.1 | web app |
| `@hexagon/base64` | 1.1.28 | MIT | Core |
| `@hono/node-server` | 2.1.13 | MIT | Core |
| `@levischuck/tiny-cbor` | 0.2.11 | MIT | Core |
| `@lezer/common` | 1.5.5 | MIT | web app |
| `@lezer/highlight` | 1.2.5 | MIT | web app |
| `@lezer/javascript` | 1.5.6 | MIT | web app |
| `@lezer/json` | 1.0.3 | MIT | web app |
| `@lezer/lr` | 1.4.12 | MIT | web app |
| `@lezer/yaml` | 1.1.0 | MIT | web app |
| `@marijn/find-cluster-break` | 1.0.4 | MIT | web app |
| `@modelcontextprotocol/sdk` | 1.32.3 | MIT | Core |
| `@noble/ciphers` | 2.5.0 | MIT | Core, web app |
| `@noble/hashes` | 2.5.1 | MIT | Core, web app |
| `@peculiar/asn1-android` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-asym-key` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-cms` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-csr` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-ecc` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-pfx` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-pkcs8` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-pkcs9` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-rsa` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-schema` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-x509` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-x509-attr` | 2.11.1 | MIT | Core |
| `@peculiar/asn1-x509-post-quantum` | 2.11.1 | MIT | Core |
| `@peculiar/utils` | 2.0.3 | MIT | Core |
| `@peculiar/x509` | 2.2.0 | MIT | Core |
| `@radix-ui/react-compose-refs` | 1.1.7 | MIT | web app |
| `@radix-ui/react-context` | 1.3.2 | MIT | web app |
| `@radix-ui/react-dialog` | 1.3.4 | MIT | web app |
| `@radix-ui/react-dismissable-layer` | 1.2.4 | MIT | web app |
| `@radix-ui/react-focus-guards` | 1.2.2 | MIT | web app |
| `@radix-ui/react-focus-scope` | 1.3.4 | MIT | web app |
| `@radix-ui/react-id` | 1.1.6 | MIT | web app |
| `@radix-ui/react-portal` | 1.2.3 | MIT | web app |
| `@radix-ui/react-presence` | 1.1.13 | MIT | web app |
| `@radix-ui/react-primitive` | 2.2.3 | MIT | web app |
| `@radix-ui/react-slot` | 1.5.3 | MIT | web app |
| `@radix-ui/react-use-callback-ref` | 1.1.7 | MIT | web app |
| `@radix-ui/react-use-controllable-state` | 1.3.3 | MIT | web app |
| `@radix-ui/react-use-effect-event` | 0.0.7 | MIT | web app |
| `@radix-ui/react-use-layout-effect` | 1.1.6 | MIT | web app |
| `@radix-ui/utils` | 0.0.5 | MIT | web app |
| `@simplewebauthn/browser` | 14.2.0 | MIT | web app |
| `@simplewebauthn/server` | 14.2.1 | MIT | Core |
| `@tanstack/react-store` | 0.11.4 | MIT | web app |
| `@tanstack/react-table` | 9.3.1 | MIT | web app |
| `@tanstack/react-virtual` | 3.15.3 | MIT | web app |
| `@tanstack/store` | 0.11.3 | MIT | web app |
| `@tanstack/table-core` | 9.3.1 | MIT | web app |
| `@tanstack/virtual-core` | 3.22.1 | MIT | web app |
| `@types/react` | 19.3.4 | MIT | web app |
| `@types/react-dom` | 19.3.0 | MIT | web app |
| `@vue/reactivity` | 3.5.46 | MIT | docs |
| `@vue/runtime-core` | 3.5.46 | MIT | docs |
| `@vue/runtime-dom` | 3.5.46 | MIT | docs |
| `@vue/shared` | 3.5.46 | MIT | docs |
| `@vueuse/core` | 12.8.2 | MIT | docs |
| `@vueuse/integrations` | 12.8.2 | MIT | docs |
| `@vueuse/shared` | 12.8.2 | MIT | docs |
| `@xterm/addon-fit` | 0.11.0 | MIT | web app |
| `@xterm/addon-search` | 0.16.0 | MIT | web app |
| `@xterm/addon-web-links` | 0.12.0 | MIT | web app |
| `@xterm/xterm` | 6.0.0 | MIT | web app |
| `accepts` | 2.0.0 | MIT | Core |
| `ajv` | 8.20.0 | MIT | Core |
| `ajv-formats` | 3.0.1 | MIT | Core |
| `asn1js` | 3.1.0 | BSD-3-Clause | Core |
| `body-parser` | 2.4.0 | MIT | Core |
| `bytes` | 3.1.2 | MIT | Core |
| `call-bind-apply-helpers` | 1.0.2 | MIT | Core |
| `call-bound` | 1.0.4 | MIT | Core |
| `class-variance-authority` | 0.7.1 | Apache-2.0 | web app |
| `clsx` | 2.1.1 | MIT | web app |
| `cmdk` | 1.1.1 | MIT | web app |
| `content-disposition` | 2.0.1 | MIT | Core |
| `content-type` | 1.0.5 | MIT | Core |
| `content-type` | 2.1.0 | MIT | Core |
| `content-type` | 2.1.0 | MIT | Core |
| `content-type` | 2.1.0 | MIT | Core |
| `content-type` | 2.1.0 | MIT | Core |
| `cookie` | 0.7.2 | MIT | Core |
| `cookie-signature` | 1.2.2 | MIT | Core |
| `cors` | 2.8.6 | MIT | Core |
| `crelt` | 1.0.7 | MIT | web app |
| `croner` | 11.2.0 | MIT | Core, web app |
| `cross-spawn` | 7.1.2 | MIT | Core |
| `csstype` | 3.2.4 | MIT | web app |
| `debug` | 4.4.3 | MIT | Core |
| `depd` | 2.0.0 | MIT | Core |
| `detect-node-es` | 1.1.0 | MIT | web app |
| `dunder-proto` | 1.0.1 | MIT | Core |
| `ee-first` | 1.1.1 | MIT | Core |
| `encodeurl` | 2.0.3 | MIT | Core |
| `es-define-property` | 1.0.1 | MIT | Core |
| `es-errors` | 1.3.0 | MIT | Core |
| `es-object-atoms` | 1.1.2 | MIT | Core |
| `escape-html` | 1.0.3 | MIT | Core |
| `etag` | 1.8.1 | MIT | Core |
| `eventsource` | 3.0.7 | MIT | Core |
| `eventsource-parser` | 3.1.1 | MIT | Core |
| `express` | 5.3.0 | MIT | Core |
| `express-rate-limit` | 8.7.5 | MIT | Core |
| `fast-deep-equal` | 3.1.3 | MIT | Core |
| `fast-uri` | 3.1.9 | BSD-3-Clause | Core |
| `finalhandler` | 2.1.1 | MIT | Core |
| `focus-trap` | 7.8.0 | MIT | docs |
| `forwarded` | 0.2.0 | MIT | Core |
| `framer-motion` | 15.0.3 | MIT | web app |
| `fresh` | 2.0.0 | MIT | Core |
| `function-bind` | 1.1.2 | MIT | Core |
| `get-intrinsic` | 1.3.0 | MIT | Core |
| `get-nonce` | 1.0.1 | MIT | web app |
| `get-proto` | 1.0.1 | MIT | Core |
| `gopd` | 1.2.0 | MIT | Core |
| `has-symbols` | 1.1.0 | MIT | Core |
| `hasown` | 2.0.4 | MIT | Core |
| `hono` | 4.13.27 | MIT | Core |
| `hono` | 5.0.3 | MIT | Core |
| `http-errors` | 2.0.1 | MIT | Core |
| `iconv-lite` | 0.7.3 | MIT | Core |
| `inherits` | 2.0.4 | ISC | Core |
| `ip-address` | 10.7.6 | MIT | Core |
| `ipaddr.js` | 1.9.1 | MIT | Core |
| `is-promise` | 4.0.0 | MIT | Core |
| `isexe` | 2.0.0 | ISC | Core |
| `jose` | 6.3.1 | MIT | Core |
| `json-schema-traverse` | 1.0.0 | MIT | Core |
| `json-schema-typed` | 8.0.2 | BSD-2-Clause | Core |
| `ldapts` | 9.3.6 | MIT | Core |
| `mark.js` | 8.11.1 | MIT | docs |
| `math-intrinsics` | 1.1.0 | MIT | Core |
| `media-typer` | 1.1.1 | MIT | Core |
| `merge-descriptors` | 2.0.0 | MIT | Core |
| `mime-db` | 1.54.0 | MIT | Core |
| `mime-types` | 3.0.2 | MIT | Core |
| `minisearch` | 7.2.0 | MIT | docs |
| `motion` | 15.0.3 | MIT | web app |
| `motion-dom` | 15.0.3 | MIT | web app |
| `motion-utils` | 15.0.0 | MIT | web app |
| `ms` | 2.1.3 | MIT | Core |
| `negotiator` | 1.1.0 | MIT | Core |
| `nodemailer` | 10.6.7 | MIT-0 | Core |
| `object-assign` | 4.1.1 | MIT | Core |
| `object-inspect` | 1.14.0 | MIT | Core |
| `on-finished` | 2.4.2 | MIT | Core |
| `once` | 1.4.0 | ISC | Core |
| `parseurl` | 1.3.3 | MIT | Core |
| `path-key` | 3.1.1 | MIT | Core |
| `path-to-regexp` | 8.4.2 | MIT | Core |
| `pkce-challenge` | 5.0.2 | MIT | Core |
| `proxy-addr` | 2.0.8 | MIT | Core |
| `pvtsutils` | 1.3.6 | MIT | Core |
| `pvutils` | 1.2.0 | MIT | Core |
| `qs` | 6.17.1 | BSD-3-Clause | Core |
| `range-parser` | 1.3.0 | MIT | Core |
| `raw-body` | 3.0.2 | MIT | Core |
| `react` | 19.3.1 | MIT | web app |
| `react-dom` | 19.3.1 | MIT | web app |
| `react-remove-scroll` | 2.7.2 | MIT | web app |
| `react-remove-scroll-bar` | 2.3.8 | MIT | web app |
| `react-resizable-panels` | 4.27.5 | MIT | web app |
| `react-style-singleton` | 2.2.3 | MIT | web app |
| `reflect-metadata` | 0.2.2 | Apache-2.0 | Core |
| `require-from-string` | 2.0.2 | MIT | Core |
| `reselect` | 5.3.0 | MIT | web app |
| `router` | 2.3.0 | MIT | Core |
| `safer-buffer` | 2.1.2 | MIT | Core |
| `scheduler` | 0.28.0 | MIT | web app |
| `send` | 1.2.1 | MIT | Core |
| `serve-static` | 2.2.1 | MIT | Core |
| `setprototypeof` | 1.2.0 | ISC | Core |
| `shebang-command` | 2.0.0 | MIT | Core |
| `shebang-regex` | 3.0.0 | MIT | Core |
| `side-channel` | 1.1.1 | MIT | Core |
| `side-channel-list` | 1.0.1 | MIT | Core |
| `side-channel-map` | 1.0.1 | MIT | Core |
| `side-channel-weakmap` | 1.0.2 | MIT | Core |
| `statuses` | 2.0.2 | MIT | Core |
| `strict-event-emitter-types` | 2.0.0 | ISC | Core |
| `style-mod` | 4.1.5 | MIT | web app |
| `sugar-high` | 2.8.0 | MIT | web app |
| `tabbable` | 6.5.2 | MIT | docs |
| `tailwind-merge` | 3.7.3 | MIT | web app |
| `toidentifier` | 1.0.1 | MIT | Core |
| `tslib` | 1.14.1 | 0BSD | Core |
| `tslib` | 2.9.1 | 0BSD | Core, web app |
| `tsyringe` | 4.10.0 | MIT | Core |
| `tw-animate-css` | 1.5.0 | MIT | web app |
| `type-is` | 2.1.0 | MIT | Core |
| `unpipe` | 1.0.0 | MIT | Core |
| `use-callback-ref` | 1.3.3 | MIT | web app |
| `use-sidecar` | 1.1.3 | MIT | web app |
| `use-sync-external-store` | 1.7.0 | MIT | web app |
| `vary` | 1.1.2 | MIT | Core |
| `vitepress` | 1.6.4 | MIT | docs |
| `vue` | 3.5.46 | MIT | docs |
| `w3c-keyname` | 2.2.8 | MIT | web app |
| `which` | 2.0.2 | ISC | Core |
| `wrappy` | 1.0.2 | ISC | Core |
| `ws` | 8.23.3 | MIT | Core |
| `yaml` | 2.9.1 | ISC | Core, web app |
| `zod` | 4.6.7 | MIT | Core, web app |
| `zod-to-json-schema` | 3.25.2 | ISC | Core |

## Licence texts

Each text once, after the copyright notices of everything under it.

### Text 1

For:

- The Go standard library: Copyright 2009 The Go Authors.

```text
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
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Text 2

For:

- github.com/coder/websocket v1.8.17: Copyright (c) 2025 Coder; copyright notice and this permission notice appear in all copies.

```text
Permission to use, copy, modify, and distribute this software for any
purpose with or without fee is hereby granted, provided that the above

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

### Text 3

For:

- github.com/creack/pty v1.1.24: Copyright (c) 2011 Keith Rarick
- @xterm/addon-fit 0.11.0: Copyright (c) 2019, The xterm.js authors (https://github.com/xtermjs/xterm.js)
- @xterm/addon-search 0.16.0: Copyright (c) 2017, The xterm.js authors (https://github.com/xtermjs/xterm.js)
- @xterm/addon-web-links 0.12.0: Copyright (c) 2017, The xterm.js authors (https://github.com/xtermjs/xterm.js)
- @xterm/xterm 6.0.0: Copyright (c) 2017-2019, The xterm.js authors (https://github.com/xtermjs/xterm.js); Copyright (c) 2014-2016, SourceLair Private Company (https://www.sourcelair.com); Copyright (c) 2012-2013, Christopher Jeffrey (https://github.com/chjj/)
- crelt 1.0.7: Copyright (C) 2020 by Marijn Haverbeke <marijn@haverbeke.berlin>
- csstype 3.2.4: Copyright (c) 2017-2018 Fredrik Nicol
- function-bind 1.1.2: Copyright (c) 2013 Raynos.
- iconv-lite 0.7.3: Copyright (c) 2011 Alexander Shtuchkin
- ip-address 10.7.6: Copyright (C) 2011 by Beau Gunderson
- ipaddr.js 1.9.1: Copyright (C) 2011-2017 whitequark <whitequark@whitequark.org>
- is-promise 4.0.0: Copyright (c) 2014 Forbes Lindesay
- ldapts 9.3.6: Copyright (c) 2018 jim@biacreations.com
- minisearch 7.2.0: Copyright 2022 Luca Ongaro
- react-remove-scroll-bar 2.3.8: Copyright (c) Anton Korzunov
- style-mod 4.1.5: Copyright (C) 2018 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- sugar-high 2.8.0
- w3c-keyname 2.2.8: Copyright (C) 2016 by Marijn Haverbeke <marijn@haverbeke.berlin> and others

```text
Permission is hereby granted, free of charge, to any person
obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the
Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall
be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR
PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS
OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR
OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Text 4

For:

- golang.org/x/sys v0.51.0: Copyright 2009 The Go Authors.; copyright notice, this list of conditions and the following disclaimer

```text
Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
in the documentation and/or other materials provided with the
distribution.
   * Neither the name of Google LLC nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

Additional IP Rights Grant (Patents)

"This implementation" means the copyrightable works distributed by
Google as part of the Go project.

Google hereby grants to You a perpetual, worldwide, non-exclusive,
no-charge, royalty-free, irrevocable (except as stated in this section)
patent license to make, have made, use, offer to sell, sell, import,
transfer and otherwise run, modify and propagate the contents of this
implementation of Go, where such license applies only to those patent
claims, both currently owned or controlled by Google and acquired in
the future, licensable by Google that are necessarily infringed by this
implementation of Go.  This grant does not include claims that would be
infringed only as a consequence of further modification of this
implementation.  If you or your agent or exclusive licensee institute or
order or agree to the institution of patent litigation against any
entity (including a cross-claim or counterclaim in a lawsuit) alleging
that this implementation of Go or any code incorporated within this
implementation of Go constitutes direct or contributory patent
infringement, or inducement of patent infringement, then any patent
rights granted to you under this License for this implementation of Go
shall terminate as of the date such litigation is filed.
```

### Text 5

For:

- @babel/runtime 8.1.8: Copyright (c) 2014-present Sebastian McKenzie and other contributors
- @base-ui/react 1.10.0: Copyright (c) 2019 Material-UI SAS
- @base-ui/utils 0.6.0: Copyright (c) 2019 Material-UI SAS
- @codemirror/autocomplete 6.20.4: Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/commands 6.11.2: Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/lang-javascript 6.2.5: Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/lang-json 6.0.2: Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/lang-yaml 6.1.4: Copyright (C) 2024 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/language 6.13.1: Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/legacy-modes 6.5.5: Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/lint 6.9.8: Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/merge 6.13.0: Copyright (C) 2018-2022 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/search 6.7.3: Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/state 6.7.6: Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/streamparser 6.0.0: Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @codemirror/view 6.44.3: Copyright (C) 2018-2021 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @hono/node-server 2.1.13: Copyright (c) 2022 - present, Yusuke Wada and Hono contributors
- @levischuck/tiny-cbor 0.2.11: Copyright (c) 2025 Levi
- @lezer/common 1.5.5: Copyright (C) 2018 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @lezer/highlight 1.2.5: Copyright (C) 2018 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @lezer/javascript 1.5.6: Copyright (C) 2018 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @lezer/json 1.0.3: Copyright (C) 2020 by Marijn Haverbeke <marijn@haverbeke.berlin>, Arun Srinivasan <rulfzid@gmail.com>, and others
- @lezer/lr 1.4.12: Copyright (C) 2018 by Marijn Haverbeke <marijn@haverbeke.berlin> and others
- @lezer/yaml 1.1.0: Copyright (C) 2024 by Marijn Haverbeke <marijnh@gmail.com> and others
- @marijn/find-cluster-break 1.0.4: Copyright (C) 2024 by Marijn Haverbeke <marijn@haverbeke.berlin>
- @modelcontextprotocol/sdk 1.32.3: Copyright (c) 2024 Anthropic, PBC
- @peculiar/asn1-android 2.11.1: Copyright (c) 2020
- @peculiar/asn1-asym-key 2.11.1: Copyright (c) 2023 Peculiar Ventures, LLC
- @peculiar/asn1-cms 2.11.1: Copyright (c) 2020
- @peculiar/asn1-csr 2.11.1: Copyright (c) 2020
- @peculiar/asn1-ecc 2.11.1: Copyright (c) 2020
- @peculiar/asn1-pfx 2.11.1: Copyright (c) 2020
- @peculiar/asn1-pkcs8 2.11.1: Copyright (c) 2020
- @peculiar/asn1-pkcs9 2.11.1: Copyright (c) 2020
- @peculiar/asn1-rsa 2.11.1: Copyright (c) 2020
- @peculiar/asn1-schema 2.11.1: Copyright (c) 2020
- @peculiar/asn1-x509 2.11.1: Copyright (c) 2020
- @peculiar/asn1-x509-attr 2.11.1: Copyright (c) 2020
- @peculiar/asn1-x509-post-quantum 2.11.1: Copyright (c) 2023 Peculiar Ventures, LLC
- @peculiar/utils 2.0.3: Copyright (c) 2017-2026 Peculiar Ventures, LLC
- @peculiar/x509 2.2.0: Copyright (c) Peculiar Ventures. All rights reserved.
- @radix-ui/react-compose-refs 1.1.7: Copyright (c) 2022 WorkOS
- @radix-ui/react-context 1.3.2: Copyright (c) 2022 WorkOS
- @radix-ui/react-dialog 1.3.4: Copyright (c) 2022 WorkOS
- @radix-ui/react-dismissable-layer 1.2.4: Copyright (c) 2022 WorkOS
- @radix-ui/react-focus-guards 1.2.2: Copyright (c) 2022 WorkOS
- @radix-ui/react-focus-scope 1.3.4: Copyright (c) 2022 WorkOS
- @radix-ui/react-id 1.1.6: Copyright (c) 2022 WorkOS
- @radix-ui/react-portal 1.2.3: Copyright (c) 2022 WorkOS
- @radix-ui/react-presence 1.1.13: Copyright (c) 2022 WorkOS
- @radix-ui/react-primitive 2.2.3: Copyright (c) 2022 WorkOS
- @radix-ui/react-slot 1.5.3: Copyright (c) 2022 WorkOS
- @radix-ui/react-use-callback-ref 1.1.7: Copyright (c) 2022 WorkOS
- @radix-ui/react-use-controllable-state 1.3.3: Copyright (c) 2022 WorkOS
- @radix-ui/react-use-effect-event 0.0.7: Copyright (c) 2022 WorkOS
- @radix-ui/react-use-layout-effect 1.1.6: Copyright (c) 2022 WorkOS
- @radix-ui/utils 0.0.5: Copyright (c) 2022 WorkOS
- @simplewebauthn/browser 14.2.0: Copyright (c) 2020 Matthew Miller
- @simplewebauthn/server 14.2.1: Copyright (c) 2020 Matthew Miller
- @tanstack/react-store 0.11.4: Copyright (c) 2021 Tanner Linsley
- @tanstack/react-table 9.3.1: Copyright (c) 2016 Tanner Linsley
- @tanstack/react-virtual 3.15.3: Copyright (c) 2021-present Tanner Linsley
- @tanstack/store 0.11.3: Copyright (c) 2021 Tanner Linsley
- @tanstack/table-core 9.3.1: Copyright (c) 2016 Tanner Linsley
- @tanstack/virtual-core 3.22.1: Copyright (c) 2021-present Tanner Linsley
- @vueuse/core 12.8.2: Copyright (c) 2019-PRESENT Anthony Fu<https://github.com/antfu>
- @vueuse/integrations 12.8.2: Copyright (c) 2019-PRESENT Anthony Fu<https://github.com/antfu>
- @vueuse/shared 12.8.2: Copyright (c) 2019-PRESENT Anthony Fu<https://github.com/antfu>
- ajv-formats 3.0.1: Copyright (c) 2020 Evgeny Poberezkin
- call-bind-apply-helpers 1.0.2: Copyright (c) 2024 Jordan Harband
- call-bound 1.0.4: Copyright (c) 2024 Jordan Harband
- clsx 2.1.1: Copyright (c) Luke Edwards <luke.edwards05@gmail.com> (lukeed.com)
- cmdk 1.1.1: Copyright (c) 2022 Paco Coursey
- detect-node-es 1.1.0: Copyright (c) 2017 Ilya Kantor
- dunder-proto 1.0.1: Copyright (c) 2024 ECMAScript Shims
- es-define-property 1.0.1: Copyright (c) 2024 Jordan Harband
- es-errors 1.3.0: Copyright (c) 2024 Jordan Harband
- es-object-atoms 1.1.2: Copyright (c) 2024 Jordan Harband
- eventsource-parser 3.1.1: Copyright (c) 2026 Espen Hovlandsdal <espen@hovlandsdal.com>
- express-rate-limit 8.7.5: Copyright 2023 Nathan Friedly, Vedant K
- fast-deep-equal 3.1.3: Copyright (c) 2017 Evgeny Poberezkin
- get-intrinsic 1.3.0: Copyright (c) 2020 Jordan Harband
- get-nonce 1.0.1: Copyright (c) 2020 Anton Korzunov
- get-proto 1.0.1: Copyright (c) 2025 Jordan Harband
- gopd 1.2.0: Copyright (c) 2022 Jordan Harband
- has-symbols 1.1.0: Copyright (c) 2016 Jordan Harband
- hasown 2.0.4: Copyright (c) Jordan Harband and contributors
- hono 4.13.27: Copyright (c) 2021 - present, Yusuke Wada and Hono contributors
- hono 5.0.3: Copyright (c) 2021 - present, Yusuke Wada and Hono contributors
- json-schema-traverse 1.0.0: Copyright (c) 2017 Evgeny Poberezkin
- math-intrinsics 1.1.0: Copyright (c) 2024 ECMAScript Shims
- merge-descriptors 2.0.0: Copyright (c) Jonathan Ong <me@jongleberry.com>; Copyright (c) Douglas Christopher Wilson <doug@somethingdoug.com>; Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)
- object-inspect 1.14.0: Copyright (c) 2013 James Halliday
- path-key 3.1.1: Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (sindresorhus.com)
- pkce-challenge 5.0.2: Copyright (c) 2019
- pvtsutils 1.3.6: Copyright (c) 2017-2024 Peculiar Ventures, LLC
- react 19.3.1: Copyright (c) Meta Platforms, Inc. and affiliates.
- react-dom 19.3.1: Copyright (c) Meta Platforms, Inc. and affiliates.
- react-remove-scroll 2.7.2: Copyright (c) 2017 Anton Korzunov
- react-style-singleton 2.2.3: Copyright (c) 2017 Anton Korzunov
- safer-buffer 2.1.2: Copyright (c) 2018 Nikita Skovoroda <chalkerx@gmail.com>
- scheduler 0.28.0: Copyright (c) Meta Platforms, Inc. and affiliates.
- shebang-command 2.0.0: Copyright (c) Kevin Mårtensson <kevinmartensson@gmail.com> (github.com/kevva)
- shebang-regex 3.0.0: Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (sindresorhus.com)
- side-channel 1.1.1: Copyright (c) 2019 Jordan Harband
- side-channel-list 1.0.1: Copyright (c) 2024 Jordan Harband
- side-channel-map 1.0.1: Copyright (c) 2024 Jordan Harband
- side-channel-weakmap 1.0.2: Copyright (c) 2019 Jordan Harband
- tailwind-merge 3.7.3: Copyright (c) 2021 Dany Castillo
- toidentifier 1.0.1: Copyright (c) 2016 Douglas Christopher Wilson <doug@somethingdoug.com>
- tw-animate-css 1.5.0: Copyright (c) 2025 Wombosvideo
- use-callback-ref 1.3.3: Copyright (c) 2017 Anton Korzunov
- use-sidecar 1.1.3: Copyright (c) 2017 Anton Korzunov
- use-sync-external-store 1.7.0: Copyright (c) Meta Platforms, Inc. and affiliates.
- vitepress 1.6.4: Copyright (c) 2019-present, Yuxi (Evan) You
- zod 4.6.7: Copyright (c) 2025 Colin McDonnell

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Text 6

For:

- @floating-ui/core 1.8.0: Copyright (c) 2021-present Floating UI contributors; COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
- @floating-ui/dom 1.8.0: Copyright (c) 2021-present Floating UI contributors; COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
- @floating-ui/react-dom 2.1.9: Copyright (c) 2021-present Floating UI contributors; COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
- @floating-ui/utils 0.2.12: Copyright (c) 2021-present Floating UI contributors; COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Text 7

For:

- @fontsource-variable/inter 5.3.2: Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter) Inter-Italic[opsz,wght].ttf: Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter); copyright statement(s).; Copyright Holder. This restriction only applies to the primary font name as; Copyright Holder(s) and the Author(s) or with their explicit written; COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
- @fontsource-variable/jetbrains-mono 5.3.1: Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono) JetBrainsMono-Italic[wght].ttf: Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono); copyright statement(s).; Copyright Holder. This restriction only applies to the primary font name as; Copyright Holder(s) and the Author(s) or with their explicit written; COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
- @fontsource-variable/mona-sans 5.3.1: Copyright 2022 The Mona Sans Project Authors (https://github.com/github/mona-sans), with Reserved Font Name "Mona" MonaSans-Italic[wdth,wght].ttf: Copyright 2022 The Mona Sans Project Authors (https://github.com/github/mona-sans), with Reserved Font Name "Mona"; copyright statement(s).; Copyright Holder. This restriction only applies to the primary font name as; Copyright Holder(s) and the Author(s) or with their explicit written; COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,

```text
This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL

-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

### Text 8

For:

- @hexagon/base64 1.1.28: Copyright (c) 2021-2022 Hexagon <github.com/Hexagon>
- @vue/reactivity 3.5.46: Copyright (c) 2018-present, Yuxi (Evan) You
- @vue/runtime-core 3.5.46: Copyright (c) 2018-present, Yuxi (Evan) You
- @vue/runtime-dom 3.5.46: Copyright (c) 2018-present, Yuxi (Evan) You
- @vue/shared 3.5.46: Copyright (c) 2018-present, Yuxi (Evan) You
- ajv 8.20.0: Copyright (c) 2015-2021 Evgeny Poberezkin
- croner 11.2.0: Copyright (c) 2015-2026 Hexagon <github.com/Hexagon>
- cross-spawn 7.1.2: Copyright (c) 2018 Made With MOXY Lda <hello@moxy.studio>
- ee-first 1.1.1: Copyright (c) 2014 Jonathan Ong me@jongleberry.com
- focus-trap 7.8.0: Copyright (c) 2015-2016 David Clark
- framer-motion 15.0.3: Copyright (c) 2018 Framer B.V.
- http-errors 2.0.1: Copyright (c) 2014 Jonathan Ong me@jongleberry.com; Copyright (c) 2016 Douglas Christopher Wilson doug@somethingdoug.com
- jose 6.3.1: Copyright (c) 2018 Filip Skokan
- mark.js 8.11.1: Copyright (c) 2014–2018 Julian Kühnel
- motion 15.0.3: Copyright (c) 2024 [Motion](https://motion.dev) B.V.
- motion-dom 15.0.3: Copyright (c) 2024 [Motion](https://motion.dev) B.V.
- motion-utils 15.0.0: Copyright (c) 2024 [Motion](https://motion.dev) B.V.
- ms 2.1.3: Copyright (c) 2020 Vercel, Inc.
- object-assign 4.1.1: Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (sindresorhus.com)
- path-to-regexp 8.4.2: Copyright (c) 2014 Blake Embrey (hello@blakeembrey.com)
- raw-body 3.0.2: Copyright (c) 2013-2014 Jonathan Ong <me@jongleberry.com>; Copyright (c) 2014-2022 Douglas Christopher Wilson <doug@somethingdoug.com>
- react-resizable-panels 4.27.5: Copyright (c) 2018 Brian Vaughn
- require-from-string 2.0.2: Copyright (c) Vsevolod Strukchinsky <floatdrop@gmail.com> (github.com/floatdrop)
- reselect 5.3.0: Copyright (c) 2015-2018 Reselect Contributors
- statuses 2.0.2: Copyright (c) 2014 Jonathan Ong <me@jongleberry.com>; Copyright (c) 2016 Douglas Christopher Wilson <doug@somethingdoug.com>
- tabbable 6.5.2: Copyright (c) 2015 David Clark
- vue 3.5.46: Copyright (c) 2018-present, Yuxi (Evan) You

```text
The MIT License (MIT)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Text 9

For:

- @noble/ciphers 2.5.0: Copyright (c) 2022 Paul Miller (https://paulmillr.com); Copyright (c) 2016 Thomas Pornin <pornin@bolet.org>
- @noble/hashes 2.5.1: Copyright (c) 2022 Paul Miller (https://paulmillr.com)

```text
The MIT License (MIT)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the “Software”), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

### Text 10

For:

- @types/react 19.3.4: Copyright (c) Microsoft Corporation.
- @types/react-dom 19.3.0: Copyright (c) Microsoft Corporation.
- tsyringe 4.10.0: Copyright (c) Microsoft Corporation. All rights reserved.

```text
MIT License

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE
```

### Text 11

For:

- accepts 2.0.0: Copyright (c) 2014 Jonathan Ong <me@jongleberry.com>; Copyright (c) 2015 Douglas Christopher Wilson <doug@somethingdoug.com>
- body-parser 2.4.0: Copyright (c) 2014 Jonathan Ong <me@jongleberry.com>; Copyright (c) 2014-2015 Douglas Christopher Wilson <doug@somethingdoug.com>
- bytes 3.1.2: Copyright (c) 2012-2014 TJ Holowaychuk <tj@vision-media.ca>; Copyright (c) 2015 Jed Watson <jed.watson@me.com>
- content-disposition 2.0.1: Copyright (c) 2014-2017 Douglas Christopher Wilson
- content-type 1.0.5: Copyright (c) 2015 Douglas Christopher Wilson
- content-type 2.1.0: Copyright (c) 2015 Douglas Christopher Wilson
- content-type 2.1.0: Copyright (c) 2015 Douglas Christopher Wilson
- content-type 2.1.0: Copyright (c) 2015 Douglas Christopher Wilson
- content-type 2.1.0: Copyright (c) 2015 Douglas Christopher Wilson
- cookie 0.7.2: Copyright (c) 2012-2014 Roman Shtylman <shtylman@gmail.com>; Copyright (c) 2015 Douglas Christopher Wilson <doug@somethingdoug.com>
- cookie-signature 1.2.2: Copyright (c) 2012–2024 LearnBoost <tj@learnboost.com> and other contributors;
- cors 2.8.6: Copyright (c) 2013 Troy Goode <troygoode@gmail.com>
- debug 4.4.3: Copyright (c) 2014-2017 TJ Holowaychuk <tj@vision-media.ca>; Copyright (c) 2018-2021 Josh Junon
- depd 2.0.0: Copyright (c) 2014-2018 Douglas Christopher Wilson
- encodeurl 2.0.3: Copyright (c) 2016 Douglas Christopher Wilson
- escape-html 1.0.3: Copyright (c) 2012-2013 TJ Holowaychuk; Copyright (c) 2015 Andreas Lubbe; Copyright (c) 2015 Tiancheng "Timothy" Gu
- etag 1.8.1: Copyright (c) 2014-2016 Douglas Christopher Wilson
- express 5.3.0: Copyright (c) 2009-2014 TJ Holowaychuk <tj@vision-media.ca>; Copyright (c) 2013-2014 Roman Shtylman <shtylman+expressjs@gmail.com>; Copyright (c) 2014-2015 Douglas Christopher Wilson <doug@somethingdoug.com>
- finalhandler 2.1.1: Copyright (c) 2014-2022 Douglas Christopher Wilson <doug@somethingdoug.com>
- forwarded 0.2.0: Copyright (c) 2014-2017 Douglas Christopher Wilson
- fresh 2.0.0: Copyright (c) 2012 TJ Holowaychuk <tj@vision-media.ca>; Copyright (c) 2016-2017 Douglas Christopher Wilson <doug@somethingdoug.com>
- media-typer 1.1.1: Copyright (c) 2014-2017 Douglas Christopher Wilson
- mime-db 1.54.0: Copyright (c) 2014 Jonathan Ong <me@jongleberry.com>; Copyright (c) 2015-2022 Douglas Christopher Wilson <doug@somethingdoug.com>
- mime-types 3.0.2: Copyright (c) 2014 Jonathan Ong <me@jongleberry.com>; Copyright (c) 2015 Douglas Christopher Wilson <doug@somethingdoug.com>
- negotiator 1.1.0: Copyright (c) 2012-2014 Federico Romero; Copyright (c) 2012-2014 Isaac Z. Schlueter; Copyright (c) 2014-2015 Douglas Christopher Wilson
- on-finished 2.4.2: Copyright (c) 2013 Jonathan Ong <me@jongleberry.com>; Copyright (c) 2014 Douglas Christopher Wilson <doug@somethingdoug.com>
- parseurl 1.3.3: Copyright (c) 2014 Jonathan Ong <me@jongleberry.com>; Copyright (c) 2014-2017 Douglas Christopher Wilson <doug@somethingdoug.com>
- proxy-addr 2.0.8: Copyright (c) 2014-2016 Douglas Christopher Wilson
- range-parser 1.3.0: Copyright (c) 2012-2014 TJ Holowaychuk <tj@vision-media.ca>; Copyright (c) 2015-2016 Douglas Christopher Wilson <doug@somethingdoug.com
- router 2.3.0: Copyright (c) 2013 Roman Shtylman; Copyright (c) 2014-2022 Douglas Christopher Wilson
- send 1.2.1: Copyright (c) 2012 TJ Holowaychuk; Copyright (c) 2014-2022 Douglas Christopher Wilson
- serve-static 2.2.1: Copyright (c) 2010 Sencha Inc.; Copyright (c) 2011 LearnBoost; Copyright (c) 2011 TJ Holowaychuk; Copyright (c) 2014-2016 Douglas Christopher Wilson
- type-is 2.1.0: Copyright (c) 2014 Jonathan Ong <me@jongleberry.com>; Copyright (c) 2014-2015 Douglas Christopher Wilson <doug@somethingdoug.com>
- unpipe 1.0.0: Copyright (c) 2015 Douglas Christopher Wilson <doug@somethingdoug.com>
- vary 1.1.2: Copyright (c) 2014-2017 Douglas Christopher Wilson

```text
(The MIT License)

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
'Software'), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Text 12

For:

- asn1js 3.1.0: Copyright (c) 2014, GMO GlobalSign; Copyright (c) 2015-2022, Peculiar Ventures

```text
All rights reserved.

Author 2014-2019, Yury Strozhevsky

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice, this
  list of conditions and the following disclaimer in the documentation and/or
  other materials provided with the distribution.

* Neither the name of the copyright holder nor the names of its
  contributors may be used to endorse or promote products derived from
  this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Text 13

For:

- class-variance-authority 0.7.1: copyright notice that is included in or attached to the work; copyright license to reproduce, prepare Derivative Works of,; (c) You must retain, in the Source form of any Derivative Works; Copyright 2022 Joe Bell

```text
Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

### Text 14

For:

- eventsource 3.0.7: Copyright (c) EventSource GitHub organisation

```text
The MIT License

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Text 15

For:

- fast-uri 3.1.9: Copyright (c) 2011-2021, Gary Court until https://github.com/garycourt/uri-js/commit/a1acf730b4bba3f1097c9f52e7d9d3aba8cdcaae; Copyright (c) 2021-present The Fastify team <https://github.com/fastify/fastify#team>

```text
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:
    * Redistributions of source code must retain the above copyright
      notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above copyright
      notice, this list of conditions and the following disclaimer in the
      documentation and/or other materials provided with the distribution.
    * The names of any contributors may not be used to endorse or promote
      products derived from this software without specific prior written
      permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDERS AND CONTRIBUTORS BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

                                  *   *   *

The complete list of contributors can be found at:
- https://github.com/garycourt/uri-js/graphs/contributors
```

### Text 16

For:

- inherits 2.0.4: Copyright (c) Isaac Z. Schlueter; copyright notice and this permission notice appear in all copies.
- isexe 2.0.0: Copyright (c) Isaac Z. Schlueter and Contributors; copyright notice and this permission notice appear in all copies.
- once 1.4.0: Copyright (c) Isaac Z. Schlueter and Contributors; copyright notice and this permission notice appear in all copies.
- which 2.0.2: Copyright (c) Isaac Z. Schlueter and Contributors; copyright notice and this permission notice appear in all copies.
- wrappy 1.0.2: Copyright (c) Isaac Z. Schlueter and Contributors; copyright notice and this permission notice appear in all copies.

```text
The ISC License

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

### Text 17

For:

- json-schema-typed 8.0.2

```text
BSD 2-Clause License

Original source code is copyright (c) 2019-2025 Remy Rylan
<https://github.com/RemyRylan>

All JSON Schema documentation and descriptions are copyright (c):

2009 [draft-0] IETF Trust <https://www.ietf.org/>, Kris Zyp <kris@sitepen.com>,
and SitePen (USA) <https://www.sitepen.com/>.

2009 [draft-1] IETF Trust <https://www.ietf.org/>, Kris Zyp <kris@sitepen.com>,
and SitePen (USA) <https://www.sitepen.com/>.

2010 [draft-2] IETF Trust <https://www.ietf.org/>, Kris Zyp <kris@sitepen.com>,
and SitePen (USA) <https://www.sitepen.com/>.

2010 [draft-3] IETF Trust <https://www.ietf.org/>, Kris Zyp <kris@sitepen.com>,
Gary Court <gary.court@gmail.com>, and SitePen (USA) <https://www.sitepen.com/>.

2013 [draft-4] IETF Trust <https://www.ietf.org/>), Francis Galiegue
<fgaliegue@gmail.com>, Kris Zyp <kris@sitepen.com>, Gary Court
<gary.court@gmail.com>, and SitePen (USA) <https://www.sitepen.com/>.

2018 [draft-7] IETF Trust <https://www.ietf.org/>, Austin Wright <aaa@bzfx.net>,
Henry Andrews <henry@cloudflare.com>, Geraint Luff <luffgd@gmail.com>, and
Cloudflare, Inc. <https://www.cloudflare.com/>.

2019 [draft-2019-09] IETF Trust <https://www.ietf.org/>, Austin Wright
<aaa@bzfx.net>, Henry Andrews <andrews_henry@yahoo.com>, Ben Hutton
<bh7@sanger.ac.uk>, and Greg Dennis <gregsdennis@yahoo.com>.

2020 [draft-2020-12] IETF Trust <https://www.ietf.org/>, Austin Wright
<aaa@bzfx.net>, Henry Andrews <andrews_henry@yahoo.com>, Ben Hutton
<ben@jsonschema.dev>, and Greg Dennis <gregsdennis@yahoo.com>.

All rights reserved.

Redistribution and use in source and binary forms, with or without modification,
are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR
ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON
ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Text 18

For:

- nodemailer 10.6.7: Copyright (c) 2011-2023 Andris Reinman

```text
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Text 19

For:

- pvutils 1.2.0: Copyright (c) 2016-2019, Peculiar Ventures

```text
MIT License

All rights reserved.

Author 2016-2019, Yury Strozhevsky

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Text 20

For:

- qs 6.17.1: Copyright (c) 2014, Nathan LaFreniere and other [contributors](https://github.com/ljharb/qs/graphs/contributors)

```text
BSD 3-Clause License

All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its
   contributors may be used to endorse or promote products derived from
   this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Text 21

For:

- reflect-metadata 0.2.2

```text
Apache License

Version 2.0, January 2004

http://www.apache.org/licenses/

TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

1. Definitions.

"License" shall mean the terms and conditions for use, reproduction, and distribution as defined by Sections 1 through 9 of this document.

"Licensor" shall mean the copyright owner or entity authorized by the copyright owner that is granting the License.

"Legal Entity" shall mean the union of the acting entity and all other entities that control, are controlled by, or are under common control with that entity. For the purposes of this definition, "control" means (i) the power, direct or indirect, to cause the direction or management of such entity, whether by contract or otherwise, or (ii) ownership of fifty percent (50%) or more of the outstanding shares, or (iii) beneficial ownership of such entity.

"You" (or "Your") shall mean an individual or Legal Entity exercising permissions granted by this License.

"Source" form shall mean the preferred form for making modifications, including but not limited to software source code, documentation source, and configuration files.

"Object" form shall mean any form resulting from mechanical transformation or translation of a Source form, including but not limited to compiled object code, generated documentation, and conversions to other media types.

"Work" shall mean the work of authorship, whether in Source or Object form, made available under the License, as indicated by a copyright notice that is included in or attached to the work (an example is provided in the Appendix below).

"Derivative Works" shall mean any work, whether in Source or Object form, that is based on (or derived from) the Work and for which the editorial revisions, annotations, elaborations, or other modifications represent, as a whole, an original work of authorship. For the purposes of this License, Derivative Works shall not include works that remain separable from, or merely link (or bind by name) to the interfaces of, the Work and Derivative Works thereof.

"Contribution" shall mean any work of authorship, including the original version of the Work and any modifications or additions to that Work or Derivative Works thereof, that is intentionally submitted to Licensor for inclusion in the Work by the copyright owner or by an individual or Legal Entity authorized to submit on behalf of the copyright owner. For the purposes of this definition, "submitted" means any form of electronic, verbal, or written communication sent to the Licensor or its representatives, including but not limited to communication on electronic mailing lists, source code control systems, and issue tracking systems that are managed by, or on behalf of, the Licensor for the purpose of discussing and improving the Work, but excluding communication that is conspicuously marked or otherwise designated in writing by the copyright owner as "Not a Contribution."

"Contributor" shall mean Licensor and any individual or Legal Entity on behalf of whom a Contribution has been received by Licensor and subsequently incorporated within the Work.

2. Grant of Copyright License. Subject to the terms and conditions of this License, each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license to reproduce, prepare Derivative Works of, publicly display, publicly perform, sublicense, and distribute the Work and such Derivative Works in Source or Object form.

3. Grant of Patent License. Subject to the terms and conditions of this License, each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable (except as stated in this section) patent license to make, have made, use, offer to sell, sell, import, and otherwise transfer the Work, where such license applies only to those patent claims licensable by such Contributor that are necessarily infringed by their Contribution(s) alone or by combination of their Contribution(s) with the Work to which such Contribution(s) was submitted. If You institute patent litigation against any entity (including a cross-claim or counterclaim in a lawsuit) alleging that the Work or a Contribution incorporated within the Work constitutes direct or contributory patent infringement, then any patent licenses granted to You under this License for that Work shall terminate as of the date such litigation is filed.

4. Redistribution. You may reproduce and distribute copies of the Work or Derivative Works thereof in any medium, with or without modifications, and in Source or Object form, provided that You meet the following conditions:

You must give any other recipients of the Work or Derivative Works a copy of this License; and

You must cause any modified files to carry prominent notices stating that You changed the files; and

You must retain, in the Source form of any Derivative Works that You distribute, all copyright, patent, trademark, and attribution notices from the Source form of the Work, excluding those notices that do not pertain to any part of the Derivative Works; and

If the Work includes a "NOTICE" text file as part of its distribution, then any Derivative Works that You distribute must include a readable copy of the attribution notices contained within such NOTICE file, excluding those notices that do not pertain to any part of the Derivative Works, in at least one of the following places: within a NOTICE text file distributed as part of the Derivative Works; within the Source form or documentation, if provided along with the Derivative Works; or, within a display generated by the Derivative Works, if and wherever such third-party notices normally appear. The contents of the NOTICE file are for informational purposes only and do not modify the License. You may add Your own attribution notices within Derivative Works that You distribute, alongside or as an addendum to the NOTICE text from the Work, provided that such additional attribution notices cannot be construed as modifying the License. You may add Your own copyright statement to Your modifications and may provide additional or different license terms and conditions for use, reproduction, or distribution of Your modifications, or for any such Derivative Works as a whole, provided Your use, reproduction, and distribution of the Work otherwise complies with the conditions stated in this License.

5. Submission of Contributions. Unless You explicitly state otherwise, any Contribution intentionally submitted for inclusion in the Work by You to the Licensor shall be under the terms and conditions of this License, without any additional terms or conditions. Notwithstanding the above, nothing herein shall supersede or modify the terms of any separate license agreement you may have executed with Licensor regarding such Contributions.

6. Trademarks. This License does not grant permission to use the trade names, trademarks, service marks, or product names of the Licensor, except as required for reasonable and customary use in describing the origin of the Work and reproducing the content of the NOTICE file.

7. Disclaimer of Warranty. Unless required by applicable law or agreed to in writing, Licensor provides the Work (and each Contributor provides its Contributions) on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied, including, without limitation, any warranties or conditions of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A PARTICULAR PURPOSE. You are solely responsible for determining the appropriateness of using or redistributing the Work and assume any risks associated with Your exercise of permissions under this License.

8. Limitation of Liability. In no event and under no legal theory, whether in tort (including negligence), contract, or otherwise, unless required by applicable law (such as deliberate and grossly negligent acts) or agreed to in writing, shall any Contributor be liable to You for damages, including any direct, indirect, special, incidental, or consequential damages of any character arising as a result of this License or out of the use or inability to use the Work (including but not limited to damages for loss of goodwill, work stoppage, computer failure or malfunction, or any and all other commercial damages or losses), even if such Contributor has been advised of the possibility of such damages.

9. Accepting Warranty or Additional Liability. While redistributing the Work or Derivative Works thereof, You may choose to offer, and charge a fee for, acceptance of support, warranty, indemnity, or other liability obligations and/or rights consistent with this License. However, in accepting such obligations, You may act only on Your own behalf and on Your sole responsibility, not on behalf of any other Contributor, and only if You agree to indemnify, defend, and hold each Contributor harmless for any liability incurred by, or claims asserted against, such Contributor by reason of your accepting any such warranty or additional liability.

END OF TERMS AND CONDITIONS
```

### Text 22

For:

- setprototypeof 1.2.0: Copyright (c) 2015, Wes Todd; copyright notice and this permission notice appear in all copies.

```text
Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY
SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION
OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN
CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

### Text 23

For:

- strict-event-emitter-types 2.0.0: Copyright (c) Brian Terlson
- yaml 2.9.1: Copyright Eemeli Aro <eemeli@gmail.com>

```text
Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby
granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.
```

### Text 24

For:

- tslib 1.14.1: Copyright (c) Microsoft Corporation.
- tslib 2.9.1: Copyright (c) Microsoft Corporation.

```text
Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

### Text 25

For:

- ws 8.23.3: Copyright (c) 2011 Einar Otto Stangvik <einaros@gmail.com>; Copyright (c) 2013 Arnout Kazemier and contributors; Copyright (c) 2016 Luigi Pinca and contributors; COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER

```text
Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Text 26

For:

- zod-to-json-schema 3.25.2: Copyright (c) 2020, Stefan Terdell; copyright notice and this permission notice appear in all copies.

```text
ISC License

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```
