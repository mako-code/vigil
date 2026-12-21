// Run before either signing job. Only public, unauthenticated GitHub metadata is accepted.
type ReleaseSettings = {
  protection_rules?: { type: string; reviewers?: unknown[] }[];
  deployment_branch_policy?: { custom_branch_policies: boolean };
  total_count?: number;
  branch_policies?: { type: string; name: string }[];
};

export async function checkRelease(visibility: string | undefined, read: (path: string) => Promise<ReleaseSettings>) {
  if (visibility !== 'public') throw new Error('Public releases are disabled while the repository is private.');
  const environment = await read('environments/release');
  const reviewed = environment.protection_rules?.some((rule) => rule.type === 'required_reviewers' && rule.reviewers?.length);
  if (!reviewed) throw new Error('Configure required reviewers for the release environment.');
  if (!environment.deployment_branch_policy?.custom_branch_policies) throw new Error('Restrict deployments to release tags.');
  const policies = await read('environments/release/deployment-branch-policies');
  const policy = policies.branch_policies?.[0];
  if (policies.total_count !== 1 || policy?.type !== 'tag' || policy.name !== 'v*')
    throw new Error('The release environment must allow only v* tags.');
}

if (import.meta.main) {
  const repository = process.env.GITHUB_REPOSITORY;
  await checkRelease(process.env.REPOSITORY_VISIBILITY, async (path) => {
    const response = await fetch(`${process.env.GITHUB_API_URL}/repos/${repository}/${path}`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Could not verify ${path} (HTTP ${response.status}).`);
    return (await response.json()) as ReleaseSettings;
  });
}
