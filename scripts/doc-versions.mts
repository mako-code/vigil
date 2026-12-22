/**
 * Vigil's version in the commands and files people copy: the docs' pages, README.md and compose.yaml. `docs:check`
 * fails on one that is not the version in package.json, and `npm run release` moves them with it, so a page never tells
 * a reader to install a release from before a fix.
 *
 * What counts is what names a release of Vigil: its images by their public name, a release's files, the Actions at a
 * tag, `version=…` before such a command, and what /health and `--version` answer. Sentences about a version (the release
 * notes, "since 1.1.4") and images from a registry of your own do not. A pre-release moves nothing: the docs go on
 * naming the last release, which is what people should run.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const V = String.raw`(\d+\.\d+(?:\.\d+)?)(?!\.?\d|-rc|-local)`;
/** What stands before a version, and after it where that is what tells. */
const NAMES = [
  [String.raw`ghcr\.io/mako-code/vigil-(?:core|agent|cli):`],
  // the image named alone in a sentence, never one of another registry (localhost:5000/vigil-core:…)
  [String.raw`(?<![\w./-])vigil-(?:core|agent|cli):`],
  // a release's files: vigil-1.1.4.mjs, vigil-agent-1.1.4-linux-amd64
  [String.raw`(?<![\w.-])vigil-(?:agent-)?`, String.raw`\.mjs|-linux|-darwin`],
  [String.raw`mako-code/vigil/releases/download/v`],
  [String.raw`raw\.githubusercontent\.com/mako-code/vigil/v`],
  [String.raw`mako-code/vigil/actions/[a-z-]+@v`],
  [String.raw`^version=`],
  [String.raw`--build-arg VERSION=`],
  // what a Vigil of this version answers
  [String.raw`"ok":true,"version":"`],
  [String.raw`Vigil (?:Core|agent) `, String.raw` on http|\. Public key`],
  // "1.1 follows that line's fixes, 1.1.4 stays put"
  ['Core runs, for example `v'],
  ['`', '` follows that line'],
  ['follows ', "'s fixes"],
  ['or :', ' for its fixes'],
  ['[`:]', '`? stays put'],
] as [string, string?][];
const PLACES = NAMES.map(([before, after]) => new RegExp(`(${before})${V}${after ? `(?=${after})` : ''}`, 'gm'));
/** Lines that show an upgrade between two versions, or an answer from another one: examples, not commands. */
const EXAMPLES = [/was upgraded from \d/, /was made by Vigil/];
/** Pages about versions. */
const SKIP = /^docs\/site\/prologue\/release-notes\.md$/;

const each = (text: string, f: (line: string, n: number) => string) =>
  text
    .split('\n')
    .map((line, i) => (EXAMPLES.some((e) => e.test(line)) ? line : f(line, i + 1)))
    .join('\n');
/** A version as this place writes it: `1.1` stays a minor line, `1.1.4` a release. */
const as = (written: string, version: string) => (written.split('.').length === 2 ? version.split('.').slice(0, 2).join('.') : version);

/** Each place in a text that names another version of Vigil than `version`: its line and what it names. */
export function staleVersions(text: string, version: string): { line: number; names: string }[] {
  const out: { line: number; names: string }[] = [];
  each(text, (line, n) => {
    for (const re of PLACES)
      for (const m of line.matchAll(re))
        if (m[2] !== as(m[2]!, version) && !out.some((o) => o.line === n && o.names === `${m[1]}${m[2]}`))
          out.push({ line: n, names: `${m[1]}${m[2]}` });
    return line;
  });
  return out;
}
/** The text with every such place at `version`. */
export const moveVersions = (text: string, version: string): string =>
  version.includes('-')
    ? text
    : each(text, (line) => PLACES.reduce((l, re) => l.replace(re, (_, name: string, was: string) => `${name}${as(was, version)}`), line));

/** The version the docs are for: package.json's, or on a pre-release the last release (README.md names it). */
export function docsVersion(root: string): string {
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  return version.includes('-') ? (/^version=(\S+)$/m.exec(readFileSync(join(root, 'README.md'), 'utf8'))?.[1] ?? version) : version;
}

/** The files that hold such commands, from the repository's root. */
export function versionedFiles(root: string): { file: string; text: string }[] {
  const out = ['README.md', 'compose.yaml'];
  const walk = (d: string) => {
    for (const e of readdirSync(join(root, d), { withFileTypes: true })) {
      const p = `${d}/${e.name}`;
      if (e.isDirectory()) {
        if (!['node_modules', '.vitepress', 'scripts', 'public'].includes(e.name)) walk(p);
      } else if (p.endsWith('.md') && !SKIP.test(p)) out.push(p);
    }
  };
  walk('docs/site');
  return out.map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }));
}
