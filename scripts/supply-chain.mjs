#!/usr/bin/env node
// What Vigil takes from outside is pinned to its content, and stays so. A CI step:
//
//   node scripts/supply-chain.mjs            check this checkout; exit 1 with every problem named
//
// What it holds:
//   - the Dockerfile: its frontend (`# syntax=`), every FROM and every COPY --from of an outside image carry a
//     sha256 digest; every download in a RUN is checked against a SHA-256 before it is used, and none is piped
//     into a shell or tar; an ADD from an address carries --checksum;
//   - the workflows: every action is pinned to a full commit, none runs on `pull_request_target` or `workflow_run`
//     (a pull request's code never runs with the repository's secrets), the default token reads only, and a workflow
//     pull requests start names no secret; a stored secret (the signing key) is named only by a job in an environment
//     (where the key is kept and a reviewer asked), a workflow a tag starts checks that the tagged commit is on the
//     default branch, and one that makes a release signs its files;
//   - package-lock.json: every package has an integrity hash and comes from registry.npmjs.org or a tarball in
//     vendor/ whose bytes hash to what the lockfile says (a package bundled inside another comes in that one's hashed
//     tarball); one react and one react-dom; a package with an install script runs it only
//     when package.json's allowScripts names that exact version, and allowScripts names nothing that is not there;
//   - docs/DEPENDENCIES.md names every package the production images run directly, and none that is gone;
//   - the Go agent (agent/go.mod, go.sum): no replace or local path, every module at one exact version with both
//     of its go.sum hashes, and docs/DEPENDENCIES.md names each of them (direct and brought) at that version.
//     `go mod verify` and govulncheck are steps of the Go agent's CI job (they need the module cache or the network);
//   - the images the agent pulls by itself (the scanner, the volume helper): each default carries a sha256 digest and
//     has its row in docs/DEPENDENCIES.md.
// The advisories themselves are a step of their own in ci.yml: `npm audit --omit=dev --audit-level=high`.
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const DIGEST = /@sha256:[0-9a-f]{64}$/;

/** A Dockerfile's instructions: continuation lines joined, comments and heredoc bodies left out. */
export function instructions(text) {
  const out = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (/^\s*#/.test(line) || !line.trim()) continue;
    const from = i + 1;
    while (/\\\s*$/.test(line) && i + 1 < lines.length) {
      const next = lines[++i];
      // a comment line inside a continued instruction is dropped, as Docker drops it
      line = /^\s*#/.test(next) ? line : `${line.replace(/\\\s*$/, ' ')}${next}`;
    }
    const m = /^\s*(\w+)\s+([\s\S]*)$/.exec(line);
    if (!m) continue;
    out.push({ op: m[1].toUpperCase(), args: m[2].trim(), line: from });
    // a heredoc's body is a file's text, not instructions
    for (const h of m[2].matchAll(/<<-?\s*(['"]?)(\w+)\1/g)) {
      while (i + 1 < lines.length && lines[++i].trim() !== h[2]);
    }
  }
  return out;
}

/** What a Dockerfile takes from outside without pinning it. */
export function dockerfileProblems(text, name = 'Dockerfile') {
  const problems = [];
  const syntax = /^#\s*syntax\s*=\s*(\S+)/m.exec(text.split('\n').slice(0, 3).join('\n'));
  if (syntax && !DIGEST.test(syntax[1])) problems.push(`${name}: the frontend ${syntax[1]} is not pinned by digest (# syntax=…@sha256:…)`);
  const args = {};
  const stages = new Set();
  const sub = (s) => s.replace(/\$\{(\w+)\}|\$(\w+)/g, (_m, a, b) => args[a ?? b] ?? '');
  let n = 0;
  for (const ins of instructions(text)) {
    const at = `${name}:${ins.line}`;
    if (ins.op === 'ARG') {
      const m = /^(\w+)(?:=(.*))?$/.exec(ins.args);
      if (m && m[2] !== undefined && args[m[1]] === undefined) args[m[1]] = sub(m[2].replace(/^["']|["']$/g, ''));
    } else if (ins.op === 'FROM') {
      const parts = ins.args.split(/\s+/).filter((p) => !p.startsWith('--'));
      const ref = sub(parts[0] ?? '');
      if (ref !== 'scratch' && !stages.has(ref) && !DIGEST.test(ref))
        problems.push(`${at}: FROM ${ref || parts[0]} is not pinned by digest (a tag can be moved)`);
      stages.add(String(n++));
      if (/^as$/i.test(parts[1] ?? '') && parts[2]) stages.add(parts[2]);
    } else if (ins.op === 'COPY' || ins.op === 'ADD') {
      const src = /--from=(\S+)/.exec(ins.args)?.[1];
      if (src && !stages.has(sub(src)) && !DIGEST.test(sub(src)))
        problems.push(`${at}: COPY --from=${src} names an image that is not pinned by digest`);
      if (ins.op === 'ADD' && /\bhttps?:\/\//.test(ins.args) && !/--checksum=sha256:/.test(ins.args))
        problems.push(`${at}: ADD from an address without --checksum=sha256:…`);
    } else if (ins.op === 'RUN') {
      // a call with flags or an address (`apt-get install curl` is not one)
      const downloads = (ins.args.match(/\b(curl|wget)\s+[-"'h]/g) ?? []).length;
      const checks = (ins.args.match(/\bsha256sum\s+(-c|--check)\b/g) ?? []).length;
      if (downloads > checks)
        problems.push(
          `${at}: ${downloads} download${downloads === 1 ? '' : 's'} and ${checks} checksum check${checks === 1 ? '' : 's'}: check each against its SHA-256 (sha256sum -c) before it is used`,
        );
      if (/\b(curl|wget)\s+[-"'h][^&;]*\|/.test(ins.args))
        problems.push(`${at}: a download is piped into another command before anything checks it`);
    }
  }
  return problems;
}

/** What a workflow would let a stranger's pull request, or a moved action tag, do. */
export function workflowProblems(text, name) {
  const problems = [];
  const wf = parse(text) ?? {};
  const on = typeof wf.on === 'string' ? [wf.on] : Array.isArray(wf.on) ? wf.on : Object.keys(wf.on ?? {});
  for (const t of ['pull_request_target', 'workflow_run'])
    if (on.includes(t)) problems.push(`${name}: runs on ${t}: a pull request's code would run with the repository's token and secrets`);
  const writes = (p) => p === 'write-all' || (p && typeof p === 'object' && Object.values(p).includes('write'));
  if (wf.permissions === undefined) problems.push(`${name}: no top-level permissions: the default token may write`);
  else if (writes(wf.permissions)) problems.push(`${name}: the top-level permissions write: give a job what it needs, not every job`);
  if (on.includes('pull_request') && /\bsecrets\./.test(text)) problems.push(`${name}: a workflow pull requests start names a secret`);
  // a pushed tag is all it takes to start it: only a commit of the default branch is published under the project's key
  const byTag = wf.on && typeof wf.on === 'object' && !Array.isArray(wf.on) && !!wf.on.push?.tags;
  if (byTag && !/\bgit merge-base --is-ancestor\b/.test(text))
    problems.push(
      `${name}: a tag starts it and nothing checks the tagged commit is on the default branch (git merge-base --is-ancestor): any commit, tagged, would be published`,
    );
  // a release's files beside a checksum only: whoever can change the release's files changes both
  if (/\bgh release create\b/.test(text) && !/\bcosign sign-blob\b/.test(text))
    problems.push(
      `${name}: makes a release and signs none of its files (cosign sign-blob): a checksum beside a file proves nothing about it`,
    );
  for (const [id, job] of Object.entries(wf.jobs ?? {})) {
    // a stored secret (the signing key) is named only by a job in an environment: the key can then be kept in the
    // environment, out of every other job's reach, and a reviewer asked before the job starts
    const named = new Set([...JSON.stringify(job).matchAll(/\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]));
    named.delete('GITHUB_TOKEN');
    if (named.size && !job.environment)
      problems.push(
        `${name}: job ${id} uses the secret ${[...named].sort().join(', ')} outside an environment: give the job an environment (environment: release), keep the secret in it and ask a reviewer there`,
      );
    for (const s of [...(job.steps ?? []), ...(job.uses ? [{ uses: job.uses }] : [])]) {
      if (typeof s.uses !== 'string' || s.uses.startsWith('./')) continue;
      if (!/@[0-9a-f]{40}$/.test(s.uses))
        problems.push(`${name}: job ${id} uses ${s.uses}, not pinned to a full commit (a tag or branch can be moved)`);
    }
  }
  return problems;
}

/** `sha512-<base64>` of a file's bytes, as a lockfile writes it */
export const sri = (buf) => `sha512-${createHash('sha512').update(buf).digest('base64')}`;

/**
 * What the lockfile would let `npm ci` install unchecked. `read(path)` gives a vendored tarball's bytes (undefined when
 * it is not there).
 */
export function lockProblems(lock, pkg, read = () => undefined) {
  const problems = [];
  if (lock.lockfileVersion !== 3) problems.push(`package-lock.json: lockfileVersion ${lock.lockfileVersion}, not 3`);
  const allow = pkg.allowScripts ?? {};
  const scripted = new Set();
  const scriptedNames = new Set();
  /** one copy of each: two Reacts in one page break every hook */
  const ONE = ['react', 'react-dom'];
  const copies = Object.fromEntries(ONE.map((n) => [n, 0]));
  for (const [key, e] of Object.entries(lock.packages ?? {})) {
    // a link is a workspace; a bundled package comes inside its parent's tarball, which the lockfile hashes
    if (!key.includes('node_modules/') || e.link || e.inBundle) continue;
    const name = key.slice(key.lastIndexOf('node_modules/') + 13);
    if (name in copies) copies[name]++;
    if (!e.integrity) problems.push(`package-lock.json: ${key} has no integrity hash`);
    const from = String(e.resolved ?? '');
    if (from.startsWith('file:vendor/')) {
      const bytes = read(from.slice(5));
      if (!bytes) problems.push(`package-lock.json: ${key} comes from ${from}, which is not there`);
      else if (e.integrity && sri(bytes) !== e.integrity)
        problems.push(`${from.slice(5)} does not hash to what package-lock.json says for ${key}: the tarball changed`);
    } else if (!from.startsWith('https://registry.npmjs.org/'))
      problems.push(`package-lock.json: ${key} comes from ${from || 'nowhere'}, not registry.npmjs.org or vendor/`);
    if (e.hasInstallScript) {
      scripted.add(`${name}@${e.version}`);
      scriptedNames.add(name);
      if (allow[`${name}@${e.version}`] === undefined && allow[name] !== false)
        problems.push(`package.json: ${name}@${e.version} has an install script and allowScripts does not say whether it may run`);
    }
  }
  for (const [k, v] of Object.entries(allow)) {
    if (typeof v !== 'boolean') problems.push(`package.json: allowScripts entry for ${k} must be a boolean`);
    else if (!v) {
      if (!scriptedNames.has(k) && !scripted.has(k))
        problems.push(`package.json: allowScripts refuses ${k}, which the lockfile does not have with an install script`);
    } else if (!/@\d/.test(k.slice(1))) problems.push(`package.json: allowScripts allows ${k} at any version: name the exact one`);
    else if (!scripted.has(k))
      problems.push(`package.json: allowScripts allows ${k}, which the lockfile does not have with an install script`);
  }
  for (const n of ONE)
    if (copies[n] !== 1) problems.push(`package-lock.json: ${copies[n]} copies of ${n} (one, pinned by the root overrides)`);
  return problems;
}

/** The workspaces the production image runs (Dockerfile: core-deps; the agent is the Go binary). */
export const RUNTIME = ['shared', 'core', 'client', 'cli'];

/** docs/DEPENDENCIES.md names every direct production dependency of the runtime workspaces, and none that is gone. */
export function depsDocProblems(doc, manifests) {
  const problems = [];
  const direct = new Set();
  for (const m of manifests) for (const d of Object.keys(m.dependencies ?? {})) if (!d.startsWith('@vigil/')) direct.add(d);
  // the table under "What runs in production": a row's first cell is the package, in backticks
  const section = /## What runs in production\n([\s\S]*?)(?=\n## |$)/.exec(doc)?.[1] ?? '';
  const rows = new Set([...section.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]));
  for (const d of direct) if (!rows.has(d)) problems.push(`docs/DEPENDENCIES.md: ${d} runs in production and has no row saying why`);
  for (const r of rows) if (!direct.has(r)) problems.push(`docs/DEPENDENCIES.md: ${r} has a row but is no longer a production dependency`);
  return problems;
}

/** go.mod's requirements: { path, version, indirect } each, and what else it says. */
export function parseGoMod(text) {
  const out = { go: '', requires: [], replaces: [], other: [] };
  let block = '';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/(?! indirect).*$/, '').trim();
    if (!line) continue;
    if (block) {
      if (line === ')') {
        block = '';
        continue;
      }
      if (block === 'require') {
        const m = /^(\S+)\s+(\S+)(\s+\/\/ indirect)?$/.exec(line);
        if (m) out.requires.push({ path: m[1], version: m[2], indirect: !!m[3] });
        else out.other.push(line);
      } else if (block === 'replace') out.replaces.push(line);
      else out.other.push(`${block} ${line}`);
      continue;
    }
    const b = /^(require|replace|exclude|retract|tool|godebug)\s*\($/.exec(line);
    if (b) {
      block = b[1];
      continue;
    }
    const one = /^require\s+(\S+)\s+(\S+)(\s+\/\/ indirect)?$/.exec(line);
    if (one) out.requires.push({ path: one[1], version: one[2], indirect: !!one[3] });
    else if (/^replace\s/.test(line)) out.replaces.push(line);
    else if (/^go\s/.test(line)) out.go = line.split(/\s+/)[1];
    else if (!/^module\s/.test(line)) out.other.push(line);
  }
  return out;
}

/** What the Go agent's modules would let `go build` take unchecked, or this page not say. */
export function goModProblems(gomod, gosum, doc) {
  const problems = [];
  const m = parseGoMod(gomod);
  if (!/^1\.\d+(\.\d+)?$/.test(m.go)) problems.push(`agent/go.mod: no go version (${m.go || 'none'})`);
  for (const r of m.replaces) problems.push(`agent/go.mod: replace ${r}: a module comes from somewhere go.sum does not check`);
  for (const o of m.other) if (!/^toolchain\s/.test(o)) problems.push(`agent/go.mod: ${o}: not something this check knows`);
  const sum = new Set(gosum.split('\n').map((l) => l.trim().split(/\s+/).slice(0, 2).join(' ')));
  for (const r of m.requires) {
    if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+incompatible)?$/.test(r.version))
      problems.push(`agent/go.mod: ${r.path} ${r.version} is not one exact version`);
    if (!sum.has(`${r.path} ${r.version}`)) problems.push(`agent/go.sum: no hash of ${r.path} ${r.version} (its code)`);
    if (!sum.has(`${r.path} ${r.version}/go.mod`)) problems.push(`agent/go.sum: no hash of ${r.path} ${r.version}/go.mod`);
  }
  // the tables under "The Go agent": a row's first cell is the module in backticks, the second its version
  const section = /## The Go agent\b[^\n]*\n([\s\S]*?)(?=\n## |$)/.exec(doc)?.[1] ?? '';
  if (!section) problems.push('docs/DEPENDENCIES.md: no "## The Go agent" section naming its modules');
  const rows = new Map([...section.matchAll(/^\| `([^`]+)` \| `?(v[^ |`]+)`? \|/gm)].map((x) => [x[1], x[2]]));
  for (const r of m.requires) {
    const v = rows.get(r.path);
    if (v === undefined)
      problems.push(
        `docs/DEPENDENCIES.md: the Go agent's ${r.path} ${r.version}${r.indirect ? ' (brought by another)' : ''} has no row saying why`,
      );
    else if (v !== r.version) problems.push(`docs/DEPENDENCIES.md: ${r.path} is ${v} in its row and ${r.version} in agent/go.mod`);
  }
  for (const [path] of rows)
    if (!m.requires.some((r) => r.path === path))
      problems.push(`docs/DEPENDENCIES.md: ${path} has a row but agent/go.mod no longer requires it`);
  return problems;
}

/**
 * An image the agent pulls by itself (the scanner, the volume helper) that its config names by a tag alone, or that
 * docs/DEPENDENCIES.md does not say how it is pinned.
 */
export function agentImageProblems(config, doc) {
  const problems = [];
  const defaults = [...config.matchAll(/\bc\.(\w*Image)\s*=\s*or(?:NonEmpty)?\("(\w+)",\s*"([^"]*)"\)/g)];
  if (!defaults.length) problems.push('agent/internal/config/config.go: no default image found: this check no longer reads the config');
  const section = /## How each thing is pinned\n([\s\S]*?)(?=\n## |$)/.exec(doc)?.[1] ?? '';
  for (const [, field, env, image] of defaults) {
    if (!DIGEST.test(image))
      problems.push(
        `agent/internal/config/config.go: VIGIL_${env} defaults to ${image}, which is not pinned by digest (a tag can be moved)`,
      );
    if (!section.includes(`\`${field}\``))
      problems.push(`docs/DEPENDENCIES.md: ${field}, the image VIGIL_${env} defaults to, has no row under "How each thing is pinned"`);
  }
  return problems;
}

/** Every problem in this checkout. */
export function check(root = ROOT) {
  const text = (f) => readFileSync(join(root, f), 'utf8');
  const problems = [...dockerfileProblems(text('Dockerfile'))];
  const wfDir = join(root, '.github/workflows');
  for (const f of existsSync(wfDir) ? readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f)) : [])
    problems.push(...workflowProblems(text(`.github/workflows/${f}`), `.github/workflows/${f}`));
  problems.push(
    ...lockProblems(JSON.parse(text('package-lock.json')), JSON.parse(text('package.json')), (p) =>
      existsSync(join(root, p)) ? readFileSync(join(root, p)) : undefined,
    ),
  );
  const doc = existsSync(join(root, 'docs/DEPENDENCIES.md')) ? text('docs/DEPENDENCIES.md') : '';
  problems.push(
    ...depsDocProblems(
      doc,
      RUNTIME.map((w) => JSON.parse(text(`packages/${w}/package.json`))),
    ),
  );
  if (existsSync(join(root, 'agent/go.mod')))
    problems.push(...goModProblems(text('agent/go.mod'), existsSync(join(root, 'agent/go.sum')) ? text('agent/go.sum') : '', doc));
  if (existsSync(join(root, 'agent/internal/config/config.go')))
    problems.push(...agentImageProblems(text('agent/internal/config/config.go'), doc));
  return problems;
}

if (import.meta.main) {
  const problems = check();
  if (problems.length) {
    console.error(`supply-chain: ${problems.length} problem${problems.length === 1 ? '' : 's'}\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log(
    "supply-chain: the Dockerfile, the workflows, the lockfile, the Go agent's go.mod, go.sum and default images, and docs/DEPENDENCIES.md agree: everything from outside is pinned",
  );
}
