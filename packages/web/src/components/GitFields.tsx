/**
 * The git source of a build, an app or a blueprint: host, account, repository, branch, commit, and clone over HTTPS.
 * The accounts are the git accounts Core holds for the host (their tokens never reach the browser).
 *
 *   <GitFields d={d} dependent />   rows of the page's own draft (git_provider, git_account, repo, branch, commit, git_https)
 */
import { read } from '../lib/api';
import { useRead } from '../lib/reads';
import { BoolRow, SelectRow, TextRow } from './ConfigForm';
import { FaultNotice } from './FaultNotice';
import { t } from '../i18n';

type Draft = { draft: Record<string, any>; set: (k: any, v: any) => void };

export function GitFields({ d, dependent }: { d: Draft; dependent?: boolean }) {
  const accounts = useRead(() => read('ListGitAccounts'), [], { fallback: [] });
  const host = d.draft.git_provider || 'github.com';
  return (
    <>
      <TextRow d={d} k="git_provider" label={t('parts.gitHost')} placeholder="github.com" dependent={dependent} mono />
      <SelectRow
        d={d}
        k="git_account"
        label={t('parts.account')}
        options={[
          { value: '', label: t('parts.nonePublic') },
          ...(accounts.value ?? []).filter((a) => a.domain === host).map((a) => ({ value: a.username, label: a.username })),
        ]}
        line={accounts.fault ? <FaultNotice of={accounts} inline /> : t('parts.forAPrivateRepositoryTokens')}
        dependent={dependent}
      />
      <TextRow d={d} k="repo" label={t('parts.repository')} placeholder="owner/name" dependent={dependent} mono wide />
      <TextRow d={d} k="branch" label={t('parts.branch')} placeholder={t('parts.main')} dependent={dependent} mono />
      <TextRow d={d} k="commit" label={t('parts.pinACommit')} placeholder={t('parts.followTheBranch')} dependent={dependent} mono />
      <BoolRow d={d} k="git_https" label={t('parts.cloneOverHttps')} dependent={dependent} />
    </>
  );
}
