/** The compose flow's repository (AppNew.tsx, step 2): found on GitHub or by its address, then read. */
import { ArrowRightIcon, RefreshIcon } from '@/etro/ui/icons';
import { Button } from '@/etro/ui/button';
import { SearchInput } from '@/etro/ui/search-input';
import { Spinner } from '@/etro/ui/spinner';
import { RadioGroup, RadioGroupItem } from '@/etro/ui/radio-group';
import { go } from '../../lib/router';
import { useUser } from '../../lib/store';
import { hostOfAddress } from '../../lib/paths';
import { Why } from '../../components/why';
import { FaultNotice } from '../../components/FaultNotice';
import { RepoRow } from '../../components/NewFlow';
import { t, Msg } from '../../i18n';
import { IconTile, SelectInput, TextInput, gitHostIcon } from './parts';
import { names, type AppDraft } from './draft';

/** a GitHub repository: an account (or the GitHub App, or public ones), a search, the repositories it finds */
export function GitPick({ d }: { d: AppDraft }) {
  const admin = !!useUser()?.admin;
  const { appOn, ghApp, githubAccounts, account, setAccount, q, setQ, repos, repo, pick, pickText } = d.git;
  if (repo) return <Inspected d={d} />;
  const typed = q.trim();
  const found = repos.value ?? [];
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] sm:items-end">
        <SelectInput
          label={t('apps.account')}
          value={account}
          onChange={setAccount}
          options={[
            { value: '', label: appOn ? t('apps.githubApp') : t('apps.publicRepositories') },
            ...githubAccounts.map((a) => ({ value: a.id, label: t('apps.usernameOnGithub', { username: a.username }) })),
          ]}
        />
        <label className="grid gap-1.5">
          <span className="text-ui font-medium">{t('apps.repository')}</span>
          <SearchInput
            shortcut={null}
            value={q}
            onValueChange={(v) => setQ(String(v))}
            onClear={() => setQ('')}
            placeholder={account || appOn ? t('apps.filterYourRepositoriesOrPaste') : t('apps.searchGithubOrPasteOwner')}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              // Enter chooses a pasted address; it never continues the step
              e.preventDefault();
              if (/[/:]/.test(typed)) pickText(typed);
            }}
          />
        </label>
      </div>
      {/[/:]/.test(typed) && !found.some((r) => r.repo === typed) ? (
        <Button variant="outline" size="sm" className="justify-self-start" onClick={() => pickText(typed)}>
          {(() => {
            const I = gitHostIcon(hostOfAddress(typed));
            return <I aria-hidden="true" />;
          })()}
          <span className="min-w-0 truncate">
            <Msg k="apps.useQ" values={{ q: typed, b: (inner) => <b className="font-mono font-medium">{inner}</b> }} />
          </span>
        </Button>
      ) : null}
      {repos.fault ? <FaultNotice of={repos} inline /> : null}
      {repos.loading && !found.length ? <Spinner className="justify-self-start" /> : null}
      {found.length ? (
        <ul aria-label={t('apps.repositories')} className="grid gap-1.5">
          {found.slice(0, 12).map((r) => (
            <li key={`${r.provider ?? ''}/${r.repo}`}>
              <RepoRow r={r} onChoose={() => pick(r.repo, r.provider)} />
            </li>
          ))}
        </ul>
      ) : null}
      {!account && !q && !appOn && !ghApp.loading ? (
        admin && !githubAccounts.length ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/40 p-3">
            <IconTile icon={gitHostIcon()} tone="mark" />
            <div className="grid min-w-0 flex-1 basis-56 gap-0.5">
              <span className="text-ui font-medium">{t('apps.connectGithub')}</span>
              <span className="text-meta text-pretty text-muted-foreground">
                {ghApp.value?.configured ? t('apps.installTheGithubAppOn') : t('apps.createVigilSGithubApp')}{' '}
                {t('apps.publicOnesWorkWithoutIt')}
              </span>
            </div>
            <Button variant="outline" size="sm" onClick={(e) => go('/settings/github', { from: e.currentTarget })}>
              {t('apps.connectGithub')}
            </Button>
          </div>
        ) : (
          <p className="text-meta text-muted-foreground">{t('apps.addAGithubAccountIn')}</p>
        )
      ) : null}
    </div>
  );
}

/** any git host's repository, by the address you would clone */
export function AddressPick({ d }: { d: AppDraft }) {
  const { otherAccounts, account, setAccount, repo, pick, address, setAddress, parsed } = d.git;
  if (repo) return <Inspected d={d} />;
  const take = () => parsed && pick(parsed.repo, parsed.provider, parsed.https);
  const wrong = !!address.trim() && !parsed;
  return (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
      <TextInput
        label={t('apps.repositoryAddress')}
        value={address}
        onInput={setAddress}
        onEnter={take}
        placeholder="https://git.example.com/team/app.git"
        mono
        autoFocus
        error={wrong ? t('apps.vigilCannotReadThisAs') : undefined}
        description={
          parsed
            ? t('apps.vRepoOnProvider', {
                v: parsed.https === false ? t('apps.plainHttp') + ' ' : '',
                repo: parsed.repo,
                provider: parsed.provider,
              })
            : t('apps.publicRepositoriesNeedNoAccount')
        }
      />
      <Why why={parsed ? undefined : t('apps.pasteTheRepositorySAddress')}>
        <Button variant="outline" className="sm:mt-6" onClick={take}>
          {t('apps.readIt')}
          <ArrowRightIcon aria-hidden="true" />
        </Button>
      </Why>
      {otherAccounts.length ? (
        <SelectInput
          className="sm:col-span-2 sm:max-w-sm"
          label={t('apps.account')}
          value={account}
          onChange={setAccount}
          options={[
            { value: '', label: t('apps.noneAPublicRepository') },
            ...otherAccounts.map((a) => ({ value: a.id, label: t('apps.usernameOnDomain', { username: a.username, domain: a.domain }) })),
          ]}
        />
      ) : null}
    </div>
  );
}

/** the repository as read: its branch, its compose files to choose from */
function Inspected({ d }: { d: AppDraft }) {
  const { repo, provider, https, branch, setBranch, pick, inspection, inspected, file, setFile, fileQ, setFileQ, shownFiles } = d.git;
  const facts = [
    inspected?.https === false || https === false ? t('apps.http') : '',
    inspected?.provider ?? (provider || 'github.com'),
    inspected?.private ? t('apps.private') : '',
    inspected?.via === 'app' ? t('apps.throughTheGithubApp') : '',
  ]
    .filter(Boolean)
    .join(' ');
  const files = inspected?.compose_files ?? [];
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-center gap-3">
          <IconTile icon={gitHostIcon(inspected?.provider || provider || hostOfAddress(repo))} tone="mark" />
          <div className="grid min-w-0 flex-1 basis-48 gap-0.5">
            <span className="truncate text-ui font-medium">{inspected?.repo ?? repo}</span>
            <span className="text-meta text-muted-foreground">
              {facts}
              {inspected ? ` · ${t('count.composeFile', { n: files.length })}` : ''}
            </span>
          </div>
          {inspection.loading ? <Spinner /> : null}
          <div className="flex gap-1">
            <Button variant="ghost" size="sm" onClick={() => inspection.refetch()}>
              <RefreshIcon aria-hidden="true" />
              {t('apps.readAgain')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => pick('')}>
              {t('apps.chooseAnother')}
            </Button>
          </div>
        </div>
        {inspected?.description ? <p className="text-ui text-pretty text-muted-foreground">{inspected.description}</p> : null}
        {inspected?.branches.length ? (
          <SelectInput
            className="max-w-xs"
            label={t('apps.branch')}
            value={branch || inspected.branch}
            onChange={setBranch}
            options={inspected.branches.map((b) => ({ value: b, label: b }))}
          />
        ) : null}
        {inspection.fault ? <FaultNotice of={inspection} inline /> : null}
      </div>
      {inspected ? (
        files.length ? (
          <div className="grid gap-2">
            {files.length > 12 ? (
              <div className="flex flex-wrap items-center gap-3">
                <SearchInput
                  shortcut={null}
                  className="max-w-sm"
                  aria-label={t('apps.composeFiles')}
                  value={fileQ}
                  onValueChange={(v) => setFileQ(String(v))}
                  onClear={() => setFileQ('')}
                  placeholder={t('apps.filterComposeFilescountComposeFiles', { compose_filesCount: files.length })}
                  onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
                />
                {fileQ.trim() ? (
                  <span className="text-meta text-muted-foreground">
                    {t('apps.shownfilescountOfComposeFilescount', { shownFilesCount: shownFiles.length, compose_filesCount: files.length })}
                  </span>
                ) : null}
              </div>
            ) : null}
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-ui font-medium">{t('apps.composeFile')}</span>
              <span className="text-meta text-muted-foreground">
                {t('apps.tOnBranch', { t: t('count.file', { n: files.length }), branch: branch || inspected.branch })}
              </span>
            </div>
            <RadioGroup aria-label={t('apps.composeFile')} value={file} onValueChange={(v) => setFile(String(v))} className="gap-1">
              {shownFiles.map((f) => (
                <label
                  key={f.path}
                  className="flex min-w-0 cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-muted/60 has-[[data-checked]]:bg-muted/60"
                >
                  <RadioGroupItem value={f.path} />
                  <span className="grid min-w-0 gap-0.5 pt-0.5">
                    <span className="truncate font-mono text-meta">{f.path}</span>
                    <span className={f.summary.error ? 'text-meta text-destructive-text' : 'text-meta text-muted-foreground'}>
                      {f.summary.error
                        ? f.summary.error
                        : `${
                            f.summary.services.length
                              ? names(
                                  f.summary.services.map((s) => s.name),
                                  6,
                                )
                              : t('apps.noServices')
                          }${f.summary.variables.length ? ` · ${t('count.variable', { n: f.summary.variables.length })}` : ''}`}
                    </span>
                  </span>
                </label>
              ))}
            </RadioGroup>
          </div>
        ) : (
          <p className="text-meta text-muted-foreground">{t('apps.noComposeFilesOnBranch', { branch: inspected.branch })}</p>
        )
      ) : null}
    </div>
  );
}
