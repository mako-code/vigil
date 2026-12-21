#!/usr/bin/env node
// The vigil/deploy Action's script (action.yml runs it with the inputs in INPUT_* variables): deploy an app
// with the CLI bundled beside it (vigil.mjs, built by packages/cli/build.mjs --action), wait for the
// result, and report it to GitHub as a Deployment of this commit with its statuses (in progress, then success or
// failure), linking the run in Vigil and the app. It uses the job's own GITHUB_TOKEN (permission `deployments: write`),
// so the GitHub App needs no new permission. No dependencies: Node 20 or later, as GitHub's runners have.
//
// The CLI writes the step's outputs (update-id, status, url) and the job summary itself; this adds the GitHub
// Deployment around it and exits with the CLI's status (0 success, 1 failure, 2 timeout or held up).
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const input = (name) => String(process.env[`INPUT_${name.toUpperCase().replace(/-/g, '_')}`] ?? '').trim();
const bool = (name, dflt) => {
  const v = input(name).toLowerCase();
  return v === '' ? dflt : !['false', '0', 'no', 'off'].includes(v);
};
const fail = (msg) => {
  // our own words: one line, no workflow command of anyone else's in it
  console.log(`::error title=Vigil::${msg.replace(/[\r\n%]/g, ' ')}`);
  output('status', 'failure');
  process.exit(1);
};
function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${String(value ?? '').replace(/[\r\n]+/g, ' ')}\n`);
}

/** The inputs, checked: what to deploy, how to sign in, and what to tell GitHub. */
export function readInputs() {
  const url = input('url').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(url)) fail("url is Vigil's address, e.g. https://vigil.example.com");
  const app = input('app');
  if (!app) fail('Give app: the app to deploy (its name or id)');
  const auth = input('auth') || 'api-key';
  if (auth !== 'api-key' && auth !== 'oidc') fail(`auth is oidc or api-key, not ${auth}`);
  const key = input('api-key');
  const secret = input('api-secret');
  if (auth === 'api-key' && (!key || !secret))
    fail(
      'Give api-key and api-secret (from secrets): a key scoped to this target, e.g. vigil key make ci --access operate --resources App:api --expires 90d. Or use auth: oidc and store no secret.',
    );
  if (auth === 'oidc') {
    // the job's own identity: GitHub hands the runner these only when the job may ask for an ID token
    if (key || secret) fail("auth: oidc signs in with the job's own identity: leave api-key and api-secret out");
    if (!process.env.ACTIONS_ID_TOKEN_REQUEST_URL || !process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN)
      fail('auth: oidc needs the job to have permissions: id-token: write (a pull request from a fork gets no token)');
  } else if (input('values')) fail('values go with auth: oidc: a CI trust rule says which names a job may hand a deploy');
  const image = input('image');
  const images = input('images');
  if (image && (images || input('commit')))
    fail("image is an image app's; images and commit are for an app that runs a compose file: give one or the other");
  return {
    url,
    target: app,
    kind: 'app',
    auth,
    key,
    secret,
    rule: input('rule'),
    audience: input('audience'),
    values: input('values')
      .split(/[\n,]/)
      .map((x) => x.trim())
      .filter(Boolean)
      .join(','),
    waitApproval: input('wait-approval'),
    image,
    images: images
      .split(/[\n,]/)
      .map((x) => x.trim())
      .filter(Boolean)
      .join(','),
    commit: input('commit'),
    wait: bool('wait', true),
    timeout: input('timeout'),
    environment: input('environment') || app,
    environmentUrl: input('environment-url'),
    token: input('github-token'),
    report: bool('github-deployment', true),
  };
}

/** GitHub's REST API with the job's token (GITHUB_API_URL: github.com's, or a GitHub Enterprise Server's). */
async function gh(token, method, path, body) {
  const api = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
  const r = await fetch(`${api}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': 'vigil-deploy-action',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${data?.message ?? ''}`.trim());
  return data;
}

/** A GitHub Deployment of this commit to the environment, or undefined when GitHub said no (the deploy goes on). */
async function startDeployment(o) {
  const repo = process.env.GITHUB_REPOSITORY;
  const sha = process.env.GITHUB_SHA;
  if (!o.report || !o.token || !repo || !sha) return undefined;
  try {
    const d = await gh(o.token, 'POST', `/repos/${repo}/deployments`, {
      ref: sha,
      environment: o.environment,
      description: `Vigil: ${o.kind} ${o.target}`.slice(0, 140),
      auto_merge: false,
      required_contexts: [],
      payload: { vigil: { url: o.url, [o.kind]: o.target } },
    });
    if (!d?.id) return undefined;
    await setStatus(o, d.id, 'in_progress', { description: `Deploying ${o.target} with Vigil`, log_url: runUrl() });
    return d.id;
  } catch (e) {
    console.log(
      `::warning title=Vigil::No GitHub Deployment was made (${String(e.message).replace(/[\r\n%]/g, ' ')}): give the job permissions: deployments: write`,
    );
    return undefined;
  }
}

/** This workflow run's page on GitHub. */
const runUrl = () =>
  process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;

async function setStatus(o, id, state, extra) {
  const body = { state, auto_inactive: state === 'success', ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v)) };
  if (body.description) body.description = String(body.description).slice(0, 140);
  await gh(o.token, 'POST', `/repos/${process.env.GITHUB_REPOSITORY}/deployments/${id}/statuses`, body);
}

/** The CLI's deploy, its log through to this step's log, its JSON result back (or undefined when it was refused). */
function runCli(o) {
  const args = [join(HERE, 'vigil.mjs'), 'app', 'deploy', o.target, '--output', 'json'];
  if (o.image) args.push('--image', o.image);
  if (o.images) args.push('--images', o.images);
  if (o.commit) args.push('--commit', o.commit);
  if (!o.wait) args.push('--no-wait');
  if (o.timeout) args.push('--timeout', o.timeout);
  // names only: each value is read by the CLI from the step's environment, never passed as an argument
  if (o.values) args.push('--values', o.values);
  if (o.waitApproval) args.push('--wait-approval', o.waitApproval);
  // the CLI gets Vigil's address and how to sign in, never the GitHub token or the other inputs. With auth: oidc it
  // asks the runner for the job's ID token itself (ACTIONS_ID_TOKEN_REQUEST_*, already in the environment) and trades
  // it for a 15-minute credential: neither is printed, passed as an argument or written to the job summary
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('INPUT_') && k !== 'VIGIL_API_KEY' && k !== 'VIGIL_API_SECRET'),
  );
  if (o.auth === 'oidc')
    Object.assign(env, {
      VIGIL_URL: o.url,
      VIGIL_OIDC: '1',
      ...(o.rule ? { VIGIL_OIDC_RULE: o.rule } : {}),
      ...(o.audience ? { VIGIL_OIDC_AUDIENCE: o.audience } : {}),
    });
  else Object.assign(env, { VIGIL_URL: o.url, VIGIL_API_KEY: o.key, VIGIL_API_SECRET: o.secret });
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('close', (code) => {
      let result;
      try {
        result = JSON.parse(out);
      } catch {
        if (out.trim()) process.stderr.write(out);
      }
      resolve({ code: code ?? 1, result });
    });
  });
}

const STATE = {
  success: 'success',
  failure: 'failure',
  held: 'pending',
  timeout: 'error',
  started: 'in_progress',
  waits_for_approval: 'pending',
};
const WORDS = {
  success: 'Deployed with Vigil',
  failure: 'The deploy failed in Vigil',
  held: 'Held up by the vulnerability policy in Vigil',
  timeout: 'Still running in Vigil when the wait ended',
  started: 'Started in Vigil',
  waits_for_approval: 'Waits for approval in Vigil',
};

export async function main() {
  const o = readInputs();
  const id = await startDeployment(o);
  const { code, result } = await runCli(o);
  const status = result?.status ?? 'failure';
  if (!result) output('status', 'failure');
  if (id) {
    try {
      await setStatus(o, id, STATE[status] ?? 'failure', {
        description: `${WORDS[status] ?? WORDS.failure}${result?.failed_at ? ` at ${result.failed_at}` : ''}`,
        log_url: result?.url ?? runUrl(),
        environment_url: o.environmentUrl || result?.app_url,
      });
    } catch (e) {
      console.log(`::warning title=Vigil::The GitHub Deployment's status was not set (${String(e.message).replace(/[\r\n%]/g, ' ')})`);
    }
  }
  process.exit(code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
