#!/usr/bin/env node
// .github/workflows/ci.yml, run on this machine: every job's steps in the same order with the same commands, against a
// clean checkout of one commit. The native Compose gate requires a disposable GitHub host and is reported as skipped.
//
//   npm run ci                          every job (checks, suite, go, images) on HEAD
//   npm run ci -- --job suite           one job (checks | suite | go | images; the flag can repeat)
//   npm run ci -- --ref origin/main     another commit (any rev git knows)
//   npm run ci -- --check               only check that this runner knows every step of ci.yml, run nothing
//   npm run ci -- --keep                leave the worktree in place (its path is printed)
//
// The commit is checked out into a fresh temporary git worktree (uncommitted edits never reach it), `npm ci` runs
// there once, and the worktree is removed at the end. The suite and the images job use the sandboxed Docker at
// tcp://127.0.0.1:23750 (CLAUDE.md › Running), which must be up: this never starts, stops or restarts it. The images
// job builds the three images in it, starts them as ci.yml does under its own names (lci-…, Core on the dind's port 9380,
// VIGIL_CI_PORT), and removes the containers and images it made.
//
// The report: .reports/ci/<short sha>.md, gitignored (each step: its command, result and duration, and the end of its output when it
// failed); every step's full output stays in the log directory the report names. Exits 1 when a step failed, 2 when
// ci.yml and this runner disagree (a step one has that the other does not know).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { DIND, ROOT, cleanEnv, dindAddr, dindUp, git, onExit, runBash, secs, tail, worktree } from './local-lib.mjs';

const FLAGS = ['--job', '--ref', '--check', '--keep'];
const USAGE = `usage: npm run ci -- [--job checks|suite|go|images]... [--ref <rev>] [--check] [--keep]
  --job    one job; the flag can repeat (every job when not said)
  --ref    the commit to run (HEAD when not said)
  --check  only check that this runner knows every step of ci.yml
  --keep   leave the worktree in place`;
const JOBS = { checks: 'check', suite: 'test', go: 'agent', images: 'images' }; // this runner's name → ci.yml's job id

// Every step of ci.yml, as this runner knows it. A `run:` step is known by its exact text (trimmed), an action by its
// name (and its `target`, for the image builds). `do` says what runs here:
//   'verbatim'  the step's own `run:` text, as ci.yml has it
//   'worktree'  the checkout (the fresh worktree is it)          'node'  setup-node: this Node is the version ci.yml asks
//   'go'        setup-go: this machine's go is at least the version agent/go.mod asks
//   'npm-ci'    `npm ci` once per worktree (a later job reuses it) 'none'  nothing to do here (buildx: the dind's builder)
//   a string    a script of its own, for a step that needs this machine's names, ports or Docker (said why beside it)
// When ci.yml changes, change this table in the same commit: `npm run ci -- --check` fails until they agree.
const KNOWN = {
  check: [
    { uses: 'actions/checkout', do: 'worktree' },
    { uses: 'actions/setup-node', do: 'node' },
    { run: 'node scripts/release.mjs --check-files', do: 'verbatim' },
    { run: 'npm ci --no-audit --no-fund', do: 'npm-ci' },
    { run: 'npm run typecheck', do: 'verbatim' },
    { run: 'npm run format:check', do: 'verbatim' },
    { run: 'node scripts/api-calls.mjs --check', do: 'verbatim' },
    { run: 'node scripts/features.mjs', do: 'verbatim' },
    { run: 'node packages/cli/build.mjs --check', do: 'verbatim' },
    { run: 'node scripts/ci-local.mjs --check', do: 'verbatim' },
    { run: 'node scripts/supply-chain.mjs', do: 'verbatim' },
    { run: 'node scripts/agent-vectors.mts --check', do: 'verbatim' },
    { run: 'node scripts/agent-protocol-doc.mjs --check', do: 'verbatim' },
    { run: 'npm audit --omit=dev --audit-level=high', do: 'verbatim' },
    { run: 'node scripts/motion-lint.mjs', do: 'verbatim' },
    { run: 'node scripts/css-unused.mjs', do: 'verbatim' },
    { run: 'node scripts/exports-check.mjs', do: 'verbatim' },
    { run: 'node scripts/i18n-check.mjs', do: 'verbatim' },
    { run: 'npm run build -w web', do: 'verbatim' },
    { run: 'node scripts/bundle-budget.mjs', do: 'verbatim' },
    { run: 'npm run docs:check', do: 'verbatim' },
    { run: 'npm run docs:build', do: 'verbatim' },
  ],
  test: [
    { uses: 'actions/checkout', do: 'worktree' },
    { uses: 'actions/setup-node', do: 'node' },
    { uses: 'actions/setup-go', do: 'go' },
    { run: 'npm ci --no-audit --no-fund', do: 'npm-ci' },
    {
      run: 'docker run -d --privileged --name vigil-dev-dind -p 127.0.0.1:23750:2375 -e DOCKER_TLS_CERTDIR= docker:29-dind --tls=false\ndocker run -d --privileged --name vigil-empty-dind -p 127.0.0.1:23751:2375 -e DOCKER_TLS_CERTDIR= docker:29-dind --tls=false --label vigil.test=disposable\nfor port in 23750 23751; do\n  for _ in $(seq 1 60); do docker -H "tcp://127.0.0.1:$port" info >/dev/null 2>&1 && break; sleep 1; done\n  docker -H "tcp://127.0.0.1:$port" version\ndone',
      // here the dind is the one already running (shared with development and other runs): only check it answers
      do: `for _ in $(seq 1 10); do docker -H "$VIGIL_DIND" info >/dev/null 2>&1 && break; sleep 1; done\ndocker -H "$VIGIL_DIND" version || { echo "no Docker answers at $VIGIL_DIND: start the dind as CLAUDE.md › Running says"; exit 1; }`,
    },
    { run: 'node scripts/dind-networks.mjs', do: 'verbatim' },
    { run: 'node packages/core/test/images.ts', do: 'verbatim' },
    { run: 'npm test', do: 'verbatim' },
    { run: 'docker logs --tail 200 vigil-dev-dind', do: 'verbatim' },
  ],
  agent: [
    { uses: 'actions/checkout', do: 'worktree' },
    { uses: 'actions/setup-go', do: 'go' },
    { run: 'cd agent && go mod verify && go vet ./... && go test ./...', do: 'verbatim' },
    { run: 'cd agent && go run honnef.co/go/tools/cmd/staticcheck@v0.8.2 ./...', do: 'verbatim' },
    { run: 'cd agent && go run golang.org/x/vuln/cmd/govulncheck@v1.8.0 ./...', do: 'verbatim' },
    {
      run: 'cd agent\nfor t in linux/amd64 linux/arm64 darwin/arm64; do CGO_ENABLED=0 GOOS=${t%/*} GOARCH=${t#*/} go build -trimpath -o /dev/null ./cmd/vigil-agent; done',
      do: 'verbatim',
    },
  ],
  test_gate: [{ run: 'test "$RESULT" = success', do: 'github-only' }],
  image_gate: [{ run: 'test "$RESULT" = success', do: 'github-only' }],
  images: [
    { uses: 'actions/checkout', do: 'worktree' },
    { uses: 'docker/setup-buildx-action', do: 'none' },
    // The shipped Compose file binds the host Docker socket and /var/lib/vigil on a fresh GitHub VM.
    { uses: 'sigstore/cosign-installer', do: 'github-only' },
    { run: 'bash scripts/verify-install.sh vigil-core:ci 0.0.0-ci', do: 'github-only' },
    // built in the dind (load: its own image store), tagged with this run's names; no GitHub cache here
    {
      uses: 'docker/build-push-action',
      target: 'core',
      do: 'docker -H "$VIGIL_DIND" build --target core -t "$CORE_IMG" --build-arg VERSION=0.0.0-ci --build-arg REVISION="$SHA" .',
    },
    {
      uses: 'docker/build-push-action',
      target: 'agent',
      do: 'docker -H "$VIGIL_DIND" build --target agent -t "$AGENT_IMG" --build-arg VERSION=0.0.0-ci --build-arg REVISION="$SHA" .',
    },
    {
      uses: 'docker/build-push-action',
      target: 'cli',
      do: 'docker -H "$VIGIL_DIND" build --target cli -t "$CLI_IMG" --build-arg VERSION=0.0.0-ci --build-arg REVISION="$SHA" .',
    },
    {
      run: `test "$(docker run --rm vigil-cli:ci vigil --version)" = 0.0.0-ci
docker run --rm vigil-cli:ci sh -ec 'test "$(id -u)" = 1000 && test -w "$HOME" && vigil --version'
docker run --rm vigil-cli:ci vigil --help | grep 'vigil app deploy' >/dev/null`,
      do: `test "$(docker -H "$VIGIL_DIND" run --rm "$CLI_IMG" vigil --version)" = 0.0.0-ci
docker -H "$VIGIL_DIND" run --rm "$CLI_IMG" sh -ec 'test "$(id -u)" = 1000 && test -w "$HOME" && vigil --version'
docker -H "$VIGIL_DIND" run --rm "$CLI_IMG" vigil --help | grep 'vigil app deploy' >/dev/null`,
    },
    {
      run: `docker run -d --name vigil-ci -p 127.0.0.1:8460:8460 -v /var/run/docker.sock:/var/run/docker.sock \\
  -e VIGIL_INIT_ADMIN_USERNAME=admin -e VIGIL_INIT_ADMIN_PASSWORD=ci-admin-password vigil-core:ci
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' vigil-ci)" = healthy ] && break; sleep 2; done
docker logs vigil-ci
test "$(docker inspect -f '{{.State.Health.Status}}' vigil-ci)" = healthy
curl -fsS http://127.0.0.1:8460/ | grep '<!doctype html>' >/dev/null
curl -fsS http://127.0.0.1:8460/docs/deploying/apps | grep '<title>Apps' >/dev/null
docker exec vigil-ci vigil --help >/dev/null`,
      // the same, in the dind: this run's container name, the dind's socket, its port on the dind's address
      do: `export DOCKER_HOST="$VIGIL_DIND"
docker rm -f "$CORE_NAME" >/dev/null 2>&1 || true
docker run -d --name "$CORE_NAME" -p "$CORE_PORT:8460" -v /var/run/docker.sock:/var/run/docker.sock \\
  -e VIGIL_INIT_ADMIN_USERNAME=admin -e VIGIL_INIT_ADMIN_PASSWORD=ci-admin-password "$CORE_IMG"
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$CORE_NAME")" = healthy ] && break; sleep 2; done
docker logs "$CORE_NAME"
test "$(docker inspect -f '{{.State.Health.Status}}' "$CORE_NAME")" = healthy
curl -fsS "http://$DIND_ADDR:$CORE_PORT/" | grep '<!doctype html>' >/dev/null
curl -fsS "http://$DIND_ADDR:$CORE_PORT/docs/deploying/apps" | grep '<title>Apps' >/dev/null
docker exec "$CORE_NAME" vigil --help >/dev/null`,
    },
    {
      run: `docker run -d --name vigil-agent-ci -v /var/run/docker.sock:/var/run/docker.sock -e VIGIL_TRUST_FIRST_CORE=1 vigil-agent:ci
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' vigil-agent-ci)" = healthy ] && break; sleep 2; done
docker logs vigil-agent-ci
test "$(docker inspect -f '{{.State.Health.Status}}' vigil-agent-ci)" = healthy`,
      do: `export DOCKER_HOST="$VIGIL_DIND"
docker rm -f "$AGENT_NAME" >/dev/null 2>&1 || true
docker run -d --name "$AGENT_NAME" -v /var/run/docker.sock:/var/run/docker.sock -e VIGIL_TRUST_FIRST_CORE=1 "$AGENT_IMG"
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$AGENT_NAME")" = healthy ] && break; sleep 2; done
docker logs "$AGENT_NAME"
test "$(docker inspect -f '{{.State.Health.Status}}' "$AGENT_NAME")" = healthy`,
    },
    {
      run: `for img in vigil-core:ci vigil-agent:ci vigil-cli:ci; do
  docker run --rm --user 0 --entrypoint sh "$img" -c 'left="$(find / -xdev -type f -perm /6000; ls -d /app/packages/*/test 2>/dev/null; for t in apk npm npx gcc g++ make python3 curl wget; do command -v $t; done)"; [ -z "$left" ] || { echo "left in the image:"; echo "$left"; exit 1; }'
done
docker run -d --name vigil-ro-ci --read-only --tmpfs /tmp --tmpfs /root --security-opt no-new-privileges:true \\
  -v /var/run/docker.sock:/var/run/docker.sock -v vigil-ro-ci-data:/var/lib/vigil vigil-core:ci
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' vigil-ro-ci)" = healthy ] && break; sleep 2; done
docker logs vigil-ro-ci
test "$(docker inspect -f '{{.State.Health.Status}}' vigil-ro-ci)" = healthy`,
      // the same, in the dind: this run's images, container and volume names; VIGIL_CARE_ONLY keeps this Core's care
      // (autoheal, scans) off the containers other runs have on the shared dind
      do: `export DOCKER_HOST="$VIGIL_DIND"
for img in "$CORE_IMG" "$AGENT_IMG" "$CLI_IMG"; do
  docker run --rm --user 0 --entrypoint sh "$img" -c 'left="$(find / -xdev -type f -perm /6000; ls -d /app/packages/*/test 2>/dev/null; for t in apk npm npx gcc g++ make python3 curl wget; do command -v $t; done)"; [ -z "$left" ] || { echo "left in the image:"; echo "$left"; exit 1; }'
done
docker rm -f "$CORE_NAME-ro" >/dev/null 2>&1 || true
docker run -d --name "$CORE_NAME-ro" --read-only --tmpfs /tmp --tmpfs /root --security-opt no-new-privileges:true \\
  -e VIGIL_CARE_ONLY="$CORE_NAME-none" -v /var/run/docker.sock:/var/run/docker.sock -v "$CORE_NAME-ro-data:/var/lib/vigil" "$CORE_IMG"
for _ in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$CORE_NAME-ro")" = healthy ] && break; sleep 2; done
docker logs "$CORE_NAME-ro"
test "$(docker inspect -f '{{.State.Health.Status}}' "$CORE_NAME-ro")" = healthy`,
    },
    {
      run: "docker image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep ':ci'",
      do: `docker -H "$VIGIL_DIND" image ls --format '{{.Repository}}:{{.Tag}} {{.Size}}' | grep -F -e "$CORE_IMG" -e "$AGENT_IMG" -e "$CLI_IMG"`,
    },
  ],
};

const keyOf = (s) =>
  s.uses ? `uses ${s.uses.split('@')[0]}${s.with?.target ? ` target=${s.with.target}` : ''}` : `run ${String(s.run).trim()}`;
const knownKey = (k) => (k.uses ? `uses ${k.uses}${k.target ? ` target=${k.target}` : ''}` : `run ${k.run.trim()}`);

/** ci.yml's steps matched to this runner's; a step either side lacks is drift. */
export const plan = (yml = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')) => {
  const wf = parse(yml);
  const drift = [];
  const jobs = {};
  for (const id of Object.keys(wf.jobs)) {
    if (!KNOWN[id]) {
      drift.push(`ci.yml has a job "${id}" this runner does not know`);
      continue;
    }
    const known = new Map(KNOWN[id].map((k) => [knownKey(k), k]));
    const seen = new Set();
    jobs[id] = {
      name: id === 'test' ? 'Unit suite' : id === 'images' ? 'Images build and start (local Docker)' : (wf.jobs[id].name ?? id),
      timeoutMin: wf.jobs[id]['timeout-minutes'] ?? 360,
      steps: wf.jobs[id].steps.map((s) => {
        const key = keyOf(s);
        const k = known.get(key);
        if (!k) drift.push(`ci.yml's job "${id}" has a step this runner does not know: ${s.name ?? key.split('\n')[0]}`);
        seen.add(key);
        const label =
          s.name?.replace('${{ matrix.arch }}', 'AMD64 and ARM64') ?? (s.uses ? s.uses.split('@')[0] : String(s.run).trim().split('\n')[0]);
        return { label, if: s.if ?? '', run: s.run, uses: s.uses, do: k?.do };
      }),
    };
    for (const key of known.keys())
      if (!seen.has(key)) drift.push(`this runner knows a step ci.yml's job "${id}" no longer has: ${key.split('\n')[0]}`);
  }
  for (const id of Object.keys(KNOWN)) if (!wf.jobs[id]) drift.push(`ci.yml has no job "${id}" any more`);
  return { env: wf.env ?? {}, jobs, drift };
};

const main = async () => {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }
  // a misspelt flag is said, never a whole run of something else
  const unknown = args.find((a, i) => !FLAGS.includes(a) && !['--job', '--ref'].includes(args[i - 1]));
  if (unknown !== undefined) {
    console.error(`ci: unknown argument "${unknown}"\n${USAGE}`);
    process.exit(2);
  }
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const picked = args.flatMap((a, i) => (a === '--job' ? [args[i + 1]] : []));
  for (const j of picked)
    if (!JOBS[j]) {
      console.error(`ci: no job "${j}" (checks, suite, go or images)`);
      process.exit(2);
    }
  const disagree = (drift, where) => {
    console.error(
      `ci: ${where} and scripts/ci-local.mjs disagree:\n  ${drift.join('\n  ')}\nchange KNOWN in scripts/ci-local.mjs with ci.yml`,
    );
    process.exit(2);
  };
  if (args.includes('--check')) {
    const { jobs, drift } = plan();
    if (drift.length) disagree(drift, '.github/workflows/ci.yml');
    console.log(
      `ci: scripts/ci-local.mjs knows every step of ci.yml (${Object.values(jobs).reduce((n, j) => n + j.steps.length, 0)} steps in ${Object.keys(jobs).length} jobs)`,
    );
    return;
  }
  const want = (picked.length ? picked : Object.keys(JOBS)).map((j) => JOBS[j]);
  const ref = opt('--ref') ?? 'HEAD';

  const wt = worktree(ref, 'ci');
  // the steps are the commit's own ci.yml
  const { env: wfEnv, jobs, drift } = plan(readFileSync(join(wt.dir, '.github/workflows/ci.yml'), 'utf8'));
  if (drift.length) {
    wt.remove();
    disagree(drift, `${wt.short}'s .github/workflows/ci.yml`);
  }
  const logs = mkdtempSync(join(tmpdir(), `vigil-ci-logs-${wt.short}-`));
  const subject = git('log', '-1', '--format=%s', wt.sha);
  const started = new Date();
  console.log(`ci: ${wt.short} ${subject.slice(0, 80)}\nci: worktree ${wt.dir}, logs ${logs}`);

  const rows = []; // { job, label, command, result, ms, tail }
  let npmDone = false;
  const RUNTAG = wt.short;
  const imgEnv = {
    VIGIL_DIND: DIND,
    VIGIL_TEST_DOCKER_HOST: DIND,
    VIGIL_CI_DIND: DIND,
    SHA: wt.sha,
    CORE_IMG: `lci-vigil-core:ci-${RUNTAG}`,
    AGENT_IMG: `lci-vigil-agent:ci-${RUNTAG}`,
    CLI_IMG: `lci-vigil-cli:ci-${RUNTAG}`,
    CORE_NAME: `lci-core-${RUNTAG}`,
    AGENT_NAME: `lci-agent-${RUNTAG}`,
    CORE_PORT: process.env.VIGIL_CI_PORT ?? '9380',
    DIND_ADDR: want.includes('images') ? dindAddr() : '',
  };
  const env = cleanEnv(imgEnv);
  const testEnv = { ...env };
  if (process.env.VIGIL_CI_DIND_ADDR) testEnv.VIGIL_CI_DIND_ADDR = process.env.VIGIL_CI_DIND_ADDR;
  if (process.env.VIGIL_TEST_EMPTY_DOCKER_HOST) testEnv.VIGIL_TEST_EMPTY_DOCKER_HOST = process.env.VIGIL_TEST_EMPTY_DOCKER_HOST;
  if (process.env.VIGIL_TEST_RELEASE_VERSION !== undefined) testEnv.VIGIL_TEST_RELEASE_VERSION = process.env.VIGIL_TEST_RELEASE_VERSION;
  if (process.env.VIGIL_COSIGN_PUB) testEnv.VIGIL_COSIGN_PUB = resolve(process.env.VIGIL_COSIGN_PUB);
  let testSummary;
  // what the images job makes: its containers (the read-only Core too, and its data volume) and three images, never
  // anything else on the dind
  const removeImagesJob = () => {
    for (const a of [
      ['rm', '-f', '-v', imgEnv.CORE_NAME, `${imgEnv.CORE_NAME}-ro`, imgEnv.AGENT_NAME],
      ['volume', 'rm', '-f', `${imgEnv.CORE_NAME}-ro-data`],
      ['rmi', imgEnv.CORE_IMG, imgEnv.AGENT_IMG, imgEnv.CLI_IMG],
    ]) {
      try {
        execFileSync('docker', ['-H', DIND, ...a], { stdio: 'ignore' });
      } catch {}
    }
  };
  if (want.includes('images')) onExit(removeImagesJob);

  for (const id of want) {
    const job = jobs[id];
    const deadline = Date.now() + job.timeoutMin * 60_000;
    let failed = false;
    if ((id === 'test' || id === 'images') && !dindUp()) {
      rows.push({
        job: job.name,
        label: 'The sandboxed Docker answers',
        command: `docker -H ${DIND} info`,
        result: 'fail',
        ms: 0,
        tail: `no Docker answers at ${DIND}: start the dind as CLAUDE.md › Running says (this runner never starts it)`,
      });
      console.log(`✗ ${job.name} › the dind at ${DIND} does not answer`);
      continue;
    }
    for (const [n, s] of job.steps.entries()) {
      const cond = s.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '').trim();
      const wanted = cond === 'failure()' ? failed : cond === 'always()' ? true : !failed;
      const command = s.do === 'verbatim' ? s.run.trim() : s.do; // a keyword (worktree, node, npm-ci, none) or a script
      if (!wanted || s.do === 'github-only') {
        rows.push({ job: job.name, label: s.label, command, result: 'skipped', ms: 0 });
        if (cond !== 'failure()') console.log(`- ${job.name} › ${s.label}  skipped${s.do === 'github-only' ? ' (GitHub only)' : ''}`);
        continue;
      }
      const logFile = join(logs, `${id}-${String(n + 1).padStart(2, '0')}.log`);
      let r;
      if (s.do === 'worktree') {
        r = { ok: true, ms: 0 };
        writeFileSync(logFile, `worktree ${wt.dir} at ${wt.sha}\n`);
      } else if (s.do === 'none') {
        r = { ok: true, ms: 0 };
        writeFileSync(logFile, "the dind's own builder builds the images\n");
      } else if (s.do === 'node') {
        const want = String(wfEnv.NODE_VERSION ?? '').trim();
        const have = process.versions.node;
        r = { ok: !want || have.split('.')[0] === want.split('.')[0], ms: 0 };
        writeFileSync(logFile, `ci.yml asks Node ${want}; this is Node ${have}\n`);
      } else if (s.do === 'go') {
        const want = /^go\s+(\S+)/m.exec(readFileSync(join(wt.dir, 'agent/go.mod'), 'utf8'))?.[1] ?? '';
        let have = '';
        try {
          have = execFileSync('go', ['env', 'GOVERSION'], { encoding: 'utf8' }).trim().replace(/^go/, '');
        } catch {}
        const num = (v) => v.split('.').map(Number);
        const [a, b] = [num(have || '0'), num(want || '0')];
        r = { ok: !!have && (a[0] > b[0] || (a[0] === b[0] && (a[1] ?? 0) >= (b[1] ?? 0))), ms: 0 };
        writeFileSync(logFile, `agent/go.mod asks Go ${want}; this is Go ${have || '(none: install Go)'}\n`);
      } else if (s.do === 'npm-ci') {
        if (npmDone) {
          r = { ok: true, ms: 0 };
          writeFileSync(logFile, 'done once for this worktree by an earlier job\n');
        } else {
          r = await runBash(s.run.trim(), { cwd: wt.dir, env, logFile, timeoutMs: Math.max(1, deadline - Date.now()) });
          npmDone = r.ok;
        }
      } else {
        r = await runBash(command, {
          cwd: wt.dir,
          env: command === 'npm test' ? testEnv : env,
          logFile,
          timeoutMs: Math.max(1, deadline - Date.now()),
        });
        if (command === 'npm test') {
          const totals = [...readFileSync(logFile, 'utf8').matchAll(/^(?:ℹ|#) (pass|fail|skipped|cancelled|todo) (\d+)\s*$/gm)];
          testSummary = totals.map(([, kind, count]) => `${count} ${kind}`).join(', ');
          if (testSummary) console.log(`Tests reported ${testSummary}`);
        }
      }
      const result = r.ok ? 'pass' : 'fail';
      if (!r.ok && cond !== 'failure()') failed = true;
      rows.push({ job: job.name, label: s.label, command, result, ms: r.ms, tail: r.ok ? '' : tail(logFile), log: logFile });
      console.log(`${r.ok ? '✓' : '✗'} ${job.name} › ${s.label}  ${secs(r.ms)}`);
    }
    if (id === 'images') removeImagesJob();
  }

  if (!args.includes('--keep')) wt.remove();
  else console.log(`ci: kept ${wt.dir}`);

  const fails = rows.filter((r) => r.result === 'fail');
  const total = Date.now() - started.getTime();
  const label = {
    worktree: 'a fresh git worktree of the commit',
    node: `Node ${process.versions.node} (ci.yml: ${wfEnv.NODE_VERSION})`,
    go: 'the Go toolchain (agent/go.mod)',
    none: "the dind's own builder",
    'github-only': 'requires disposable GitHub AMD64 and ARM64 runners',
    'npm-ci': 'npm ci --no-audit --no-fund',
  };
  const md = [
    `# CI ${wt.short}`,
    '',
    `- Commit: \`${wt.sha}\` ${subject}`,
    `- Run: ${started.toISOString()} on ${process.platform}/${process.arch}, Node ${process.versions.node}, Docker for the suite and images: \`${DIND}\``,
    `- Jobs: ${want.map((id) => jobs[id].name).join('; ')}`,
    `- Result: **${fails.length ? `${fails.length} step${fails.length > 1 ? 's' : ''} failed` : 'all local steps passed'}** in ${secs(total)}`,
    ...(testSummary ? [`- Tests reported ${testSummary}`] : []),
    `- Full output of every step: \`${logs}\``,
    '',
    '| Job | Step | Command | Result | Time |',
    '|---|---|---|---|---|',
    ...rows.map(
      (r) =>
        `| ${r.job} | ${r.label} | ${
          '`' +
          String(label[r.command] ?? r.command)
            .split('\n')[0]
            .replaceAll('|', '\\|') +
          (String(r.command).includes('\n') ? ' …' : '') +
          '`'
        } | ${r.result} | ${r.result === 'skipped' ? '' : secs(r.ms)} |`,
    ),
    '',
    ...fails.flatMap((r) => [
      `## ${r.job} › ${r.label}: failed`,
      '',
      '```sh',
      String(r.command),
      '```',
      '',
      '```',
      r.tail || '(no output)',
      '```',
      '',
    ]),
  ].join('\n');
  mkdirSync(join(ROOT, '.reports/ci'), { recursive: true });
  const report = join(ROOT, '.reports/ci', `${wt.short}.md`);
  writeFileSync(report, md);
  console.log(
    `ci: ${fails.length ? `${fails.length} failed` : 'all local steps passed'} in ${secs(total)}; report ${report.replace(ROOT + '/', '')}`,
  );
  process.exit(fails.length ? 1 : 0);
};

if (import.meta.main) await main();
