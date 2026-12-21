/**
 * A CI trust rule that lists no events takes no job that runs proposed code,
 * on GitHub or GitLab, whatever its event is called.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CiTrustMatchSchema, ciIdentityOf, ciMatchProblem } from '../src/ci-trust.ts';

const github = (o: Record<string, unknown>) =>
  ciIdentityOf('github', {
    iss: 'https://token.actions.githubusercontent.com',
    repository: 'acme/api',
    repository_id: '701',
    repository_owner: 'acme',
    repository_owner_id: '9',
    ref: 'refs/heads/main',
    event_name: 'push',
    job_workflow_ref: 'acme/api/.github/workflows/deploy.yml@refs/heads/main',
    run_id: '1',
    ...o,
  });
const gitlab = (o: Record<string, unknown>) =>
  ciIdentityOf('gitlab', {
    iss: 'https://gitlab.com',
    project_path: 'acme/api',
    project_id: 701,
    namespace_path: 'acme',
    namespace_id: 9,
    ref_path: 'refs/heads/main',
    pipeline_source: 'push',
    job_id: 1,
    ...o,
  });
const rule = (o: object = {}) => CiTrustMatchSchema.parse({ repository: 'acme/api', repository_id: '701', owner_id: '9', ...o });

test("with no events listed, a job on proposed code is stopped at the event: reviews, a merge queue, a pull or merge request's ref", () => {
  const none = rule();
  assert.equal(ciMatchProblem(none, github({})), undefined);
  assert.equal(ciMatchProblem(none, gitlab({})), undefined);
  for (const id of [
    github({ event_name: 'pull_request_review', ref: 'refs/pull/7/merge' }),
    github({ event_name: 'pull_request_review_comment', ref: 'refs/pull/7/merge' }),
    github({ event_name: 'merge_group', ref: 'refs/heads/gh-readonly-queue/main/pr-7-abc' }),
    github({ event_name: 'an_event_of_later', ref: 'refs/pull/7/head' }),
    gitlab({ pipeline_source: 'an_event_of_later', ref_path: 'refs/merge-requests/7/head' }),
    gitlab({ pipeline_source: 'merge_request_event', ref_path: 'refs/merge-requests/7/merge' }),
  ]) {
    assert.equal(
      ciMatchProblem(none, id)?.condition,
      'event',
      `${id.issuer} ${id.event} on ${id.ref} was taken by a rule that lists no event`,
    );
  }
  // also when the rule would take every ref by a pattern
  assert.equal(
    ciMatchProblem(rule({ refs: ['refs/*'] }), github({ event_name: 'an_event_of_later', ref: 'refs/pull/7/merge' }))?.condition,
    'event',
  );
  // listed, it is the rule's maker's own decision
  assert.equal(
    ciMatchProblem(rule({ events: ['pull_request_review'] }), github({ event_name: 'pull_request_review', ref: 'refs/pull/7/merge' })),
    undefined,
  );
});
