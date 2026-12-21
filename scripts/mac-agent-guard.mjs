// What scripts/mac-agent.mjs may move the agent on this Mac to on its own.
//
// The hourly update builds whatever its ref names in the owner's checkout and runs it as the owner. A checkout is a
// busy place: branches of work in progress, worktrees, tags made to try a release. So an update nobody asked for by
// hand only goes forward on the main line:
//   - the new commit contains the one the agent runs (never an older commit, never a rewritten history);
//   - `release` (the newest v* tag) takes a tag only once its commit is on the main branch: a tag made on a branch of
//     its own is not a release until that branch is merged.
// A person who names a ref (`update --ref v1.0.0`) or says `--force` decides for themselves.
import { execFileSync } from 'node:child_process';

const git = (repo, ...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const contains = (repo, older, newer) => {
  try {
    git(repo, 'merge-base', '--is-ancestor', older, newer);
    return true;
  } catch {
    return false;
  }
};
const known = (repo, rev) => {
  try {
    git(repo, 'rev-parse', '--verify', '--quiet', `${rev}^{commit}`);
    return true;
  } catch {
    return false;
  }
};

/**
 * Why an update of its own may not move the agent from the commit `was` to `sha` (what `ref` names now); undefined
 * when it may. `main` is the branch releases are merged into.
 */
export function moveRefusal({ repo, ref, sha, was, main = 'main' }) {
  const short = (s) => s.slice(0, 10);
  if (ref === 'release') {
    if (!known(repo, main))
      return `${repo} has no branch ${main}, so no tag can be told from a release: nothing changed. (update --ref <tag> takes one by hand.)`;
    if (!contains(repo, sha, main))
      return `The newest v* tag is at ${short(sha)}, which is not on ${main}: a tag is a release once its commit is merged there. Nothing changed. (update --ref <tag> takes it by hand.)`;
  }
  if (was && known(repo, was) && !contains(repo, was, sha))
    return `${ref} is now ${short(sha)}, which does not contain ${short(was)}, the commit this agent runs: it is older, or the history was rewritten. Nothing changed. (update --force takes it anyway.)`;
  if (was && !known(repo, was))
    return `${short(was)}, the commit this agent runs, is no longer in ${repo}: the history was rewritten, or this is another repository. Nothing changed. (update --force takes ${short(sha)} anyway.)`;
  return undefined;
}

/**
 * The newest release among a checkout's tags: the highest vX.Y.Z. A tag with more after the number (v1.1.0-rc.1) is a
 * trial of a release, never one, however git sorts it.
 */
export function newestRelease(tags) {
  const parts = (t) => t.slice(1).split('.').map(Number);
  return tags
    .filter((t) => /^v\d+\.\d+\.\d+$/.test(t))
    .sort((a, b) => {
      const [x, y] = [parts(a), parts(b)];
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
    })[0];
}
