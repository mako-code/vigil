/**
 * Settings › CI trust (Sign-in and security; admins; Core: ci-trust.ts): which CI jobs Vigil believes by their own
 * identity (the OIDC token GitHub Actions or GitLab CI issues the job), and what each gets: a credential for 15 minutes
 * that reaches the apps the rule names, and values it may hand a deploy. The rules as a table in a card; a rule has no
 * page: it opens under its row (every fact, Change, Remove: asks first). Beside them: what a workflow needs (the
 * audience, the token address, the key values are sealed to, Rotate key: asks first) and the token test.
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { Textarea } from '@/etro/ui/textarea';
import { AlertIcon, BoltIcon, BranchIcon, PencilIcon, PlusIcon, RefreshIcon, TrashIcon, VerifiedIcon } from '@/etro/ui/icons';
import type { CiTrustRule } from '@vigil/shared';
import { ApiError, read, write } from '../../lib/api';
import { ago } from '../../lib/format';
import { useRead } from '../../lib/reads';
import { A } from '../../lib/router';
import { Facts, Section } from '../../components/page';
import { Notice } from '../../components/Notice';
import { Mono } from '../../components/app-parts';
import { TextField } from '../../components/ConfigForm';
import { useAsk } from '../../components/AskFirst';
import { Why } from '../../components/why';
import { act, AdminOnly, ItemTable, NameCell, SettingsPage, Tile, useChoice } from './kit';
import { DialogField } from './rows';
import { Msg, fmt, t, tk } from '../../i18n';

interface Tested {
  ok: boolean;
  refused?: string;
  who?: string;
  identity?: {
    repository: string;
    repository_id: string;
    owner_id: string;
    ref: string;
    environment: string;
    workflow: string;
    event: string;
  };
  rules: { id: string; name: string; matches: boolean; condition?: string; had?: string }[];
  already_used: boolean;
}

const issuerWord = (i: string) => (i === 'gitlab' ? t('citrust.gitlab') : t('citrust.github'));
const list = (xs: string[]) => (xs.length ? xs.join(', ') : '');
const split = (s: string) =>
  s
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
const grantLine = (r: CiTrustRule) =>
  r.grants.apps.length
    ? t(r.grants.access === 'View' ? 'citrust.readsApps' : 'citrust.deploysApps', { apps: r.grants.apps.join(', ') })
    : t('citrust.grantsNothing');

export function CiTrustPage() {
  return (
    <AdminOnly title={t('citrust.title')}>
      <Rules />
    </AdminOnly>
  );
}

function Rules() {
  const rules = useRead(() => read('ListCiTrustRules'), []);
  const setup = useRead(() => read('GetCiTrustSetup'), []);
  const choice = useChoice();
  const [editing, setEditing] = useState<CiTrustRule | true | null>(null);
  const { ask, Asking } = useAsk();
  const all = rules.value ?? [];
  const s = setup.value;
  const remove = async (r: CiTrustRule) => {
    const yes = await ask({
      title: t('settings.removeName', { name: r.name }),
      body: t('citrust.removeLine'),
      confirm: t('citrust.removeRule'),
      danger: true,
    });
    if (!yes) return;
    choice.choose(null);
    await act(() => write('DeleteCiTrustRule', { rule: r.id }), t('citrust.removed', { name: r.name }));
    rules.refetch();
  };
  const rotate = async () => {
    const yes = await ask({ title: t('citrust.rotateTitle'), body: t('citrust.rotateLine'), confirm: t('citrust.rotateKey') });
    if (!yes) return;
    await act(() => write('RotateCiReceiveKey', {}), t('citrust.keyRotated'));
    setup.refetch();
  };
  const facts = (r: CiTrustRule): [ReactNode, ReactNode][] => [
    [
      t('citrust.issuer'),
      <>
        {issuerWord(r.issuer)} <Mono>{r.issuer_address}</Mono>
      </>,
    ],
    [
      t('citrust.repository'),
      <>
        {r.match.repository}{' '}
        <span className="text-muted-foreground">
          {t('citrust.idsLine', { repository_id: r.match.repository_id, owner_id: r.match.owner_id })}
        </span>
      </>,
    ],
    [t('citrust.refs'), list(r.match.refs) || t('citrust.anyRef')],
    [t('citrust.environments'), list(r.match.environments) || t('citrust.anyEnvironment')],
    [t('citrust.workflows'), list(r.match.workflows) || t('citrust.anyWorkflow')],
    [t('citrust.events'), list(r.match.events) || t('citrust.eventsDefault')],
    [
      t('citrust.appsNow'),
      r.apps_now.length ? (
        <span className="flex flex-wrap gap-2">
          {r.apps_now.map((a) => (
            <span key={a.id} className="inline-flex items-center gap-1.5">
              <A href={`/apps/${a.id}`} morph={false} className="text-mark underline underline-offset-4">
                {a.name}
              </A>
              {a.protected ? <Badge variant="warning">{t('citrust.protected')}</Badge> : null}
            </span>
          ))}
        </span>
      ) : (
        t('citrust.noAppYet')
      ),
    ],
    [t('citrust.access'), r.grants.access === 'View' ? t('citrust.accessView') : t('citrust.accessOperate')],
    [
      t('citrust.values'),
      r.grants.values.names.length
        ? `${r.grants.values.names.join(', ')} · ${r.grants.values.store ? t('citrust.keptIn', { where: `${r.grants.values.store.environment}:${r.grants.values.store.path}` }) : t('citrust.thisDeployOnly')}`
        : t('citrust.noValues'),
    ],
    [t('citrust.lastUsed'), r.last_used_at ? `${ago(r.last_used_at)} · ${r.last_used}` : t('settings.notYet')],
    [t('citrust.changed'), `${ago(r.updated_at)}${r.updated_by ? ` · ${r.updated_by}` : ''}`],
  ];
  const noAudience = s?.audience_set === false;
  return (
    <SettingsPage
      title={t('citrust.title')}
      description={t('citrust.sub')}
      actions={
        <Why why={noAudience ? t('citrust.noAudienceShort') : undefined}>
          <Button variant="outline" onClick={() => setEditing(true)}>
            <PlusIcon aria-hidden="true" />
            {t('citrust.newRule')}
          </Button>
        </Why>
      }
      side={
        <>
          <Section title={t('citrust.setupTitle')}>
            <div className="grid gap-3" data-ci-setup="">
              <p className="text-ui text-muted-foreground">
                {t('citrust.setupLine', { minutes: Math.round((s?.credential_seconds ?? 900) / 60) })}
              </p>
              {/* no public address: nothing to check a job's token against, so say what to set */}
              {noAudience ? (
                <Notice icon={AlertIcon} tone="warn">
                  <Msg k="citrust.noAudience" values={{ example: 'https://vigil.example.com', code: (inner) => <Mono>{inner}</Mono> }} />
                </Notice>
              ) : null}
              {setup.fault ? null : s ? (
                <Facts
                  className="grid-cols-1 sm:grid-cols-[minmax(6rem,auto)_minmax(0,1fr)]"
                  rows={[
                    ...(s.audience
                      ? ([
                          [
                            t('citrust.audience'),
                            <Mono copy={s.audience} className="block w-full text-left">
                              {s.audience}
                            </Mono>,
                          ],
                        ] as [ReactNode, ReactNode][])
                      : []),
                    [
                      t('citrust.tokenUrl'),
                      <Mono copy={s.token_url} className="block w-full text-left">
                        {s.token_url}
                      </Mono>,
                    ],
                    [
                      t('citrust.receiveKey'),
                      <span className="grid justify-items-start gap-1">
                        <span>
                          <Mono>{s.receive_key.key_id}</Mono>{' '}
                          <span className="whitespace-nowrap text-muted-foreground">
                            {t('citrust.keySince', { when: ago(s.receive_key.created_at) })}
                          </span>
                        </span>
                        <span>
                          <Button variant="ghost" size="xs" className="-ms-2" onClick={() => void rotate()}>
                            <RefreshIcon aria-hidden="true" />
                            {t('citrust.rotateKey')}
                          </Button>
                        </span>
                      </span>,
                    ],
                  ]}
                />
              ) : null}
              <p className="text-ui text-muted-foreground">
                {t('citrust.setupDocs')}{' '}
                <a href="/docs/cicd/ci-trust" className="text-mark underline underline-offset-4">
                  {t('citrust.openDocs')}
                </a>
              </p>
            </div>
          </Section>
          <TokenTest onTested={rules.refetch} />
        </>
      }
    >
      <ItemTable<CiTrustRule>
        label={t('citrust.rules')}
        title={t('citrust.rules')}
        facts={rules.value && all.length ? t('citrust.ruleCount', { n: all.length }) : undefined}
        columns={[
          { label: t('citrust.colRule') },
          { label: t('citrust.colGrants') },
          { label: t('citrust.colApps'), num: true, wide: true },
          { label: t('citrust.lastUsed'), wide: true },
        ]}
        rows={all}
        keyOf={(r) => r.id}
        choice={choice}
        of={rules}
        empty={
          rules.loading && !rules.value ? (
            t('citrust.reading')
          ) : (
            <span className="grid gap-0.5">
              <span className="font-medium text-foreground">{t('citrust.emptyTitle')}</span>
              <span>{t('citrust.emptyLine')}</span>
            </span>
          )
        }
        cells={(r, open) => [
          <NameCell
            key="n"
            lead={<Tile icon={r.issuer === 'gitlab' ? VerifiedIcon : BranchIcon} tone={r.enabled ? 'mark' : undefined} />}
            name={r.name}
            open={open}
            onOpen={() => choice.toggle(r.id)}
            beside={
              !r.enabled ? (
                <Badge variant="outline">{t('citrust.off')}</Badge>
              ) : r.stopped ? (
                <span title={t('citrust.stoppedLine')}>
                  <Badge variant="warning">{t('citrust.stopped')}</Badge>
                </span>
              ) : undefined
            }
            sub={`${r.match.repository}${r.match.environments.length ? ` · ${r.match.environments.join(', ')}` : r.match.refs.length ? ` · ${r.match.refs.join(', ')}` : ''}`}
          />,
          grantLine(r),
          fmt().int(r.apps_now.length),
          r.last_used_at ? ago(r.last_used_at) : t('settings.notYet'),
        ]}
        opened={(r) => ({
          label: t('citrust.theRule', { name: r.name }),
          facts: r.description ? [[t('citrust.description'), r.description], ...facts(r)] : facts(r),
          actions: (
            <>
              <Button variant="outline" size="sm" onClick={() => setEditing(r)}>
                <PencilIcon aria-hidden="true" />
                {t('citrust.change')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => void remove(r)}>
                <TrashIcon aria-hidden="true" />
                {t('settings.remove')}
              </Button>
            </>
          ),
        })}
      />
      <RuleDialog
        rule={editing}
        onClose={() => setEditing(null)}
        onSaved={(id) => {
          setEditing(null);
          rules.refetch();
          choice.choose(id);
        }}
      />
      <Asking />
    </SettingsPage>
  );
}

/** Paste a job's token: what Vigil makes of it, check by check and rule by rule. The token is used up by the test. */
function TokenTest({ onTested }: { onTested: () => void }) {
  const id = useId();
  const [token, setToken] = useState('');
  const [result, setResult] = useState<Tested | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const test = async () => {
    if (!token.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      setResult(await write('TestCiToken', { token: token.trim() }));
      // the token is spent: it is not kept on the page either
      setToken('');
      onTested();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const r = result;
  return (
    <Section title={t('citrust.testTitle')}>
      <div className="grid gap-3" data-token-test="">
        <p className="text-ui text-muted-foreground">{t('citrust.testLine')}</p>
        <DialogField label={t('citrust.jobToken')} id={`${id}-token`}>
          <Textarea
            id={`${id}-token`}
            value={token}
            onValueChange={(v) => setToken(String(v))}
            minRows={3}
            maxRows={8}
            spellCheck={false}
            className="font-mono"
          />
        </DialogField>
        <div>
          <Button variant="outline" disabled={!token.trim()} working={busy} onClick={() => void test()}>
            <BoltIcon aria-hidden="true" />
            {busy ? t('citrust.testing') : t('citrust.testToken')}
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-ui text-destructive-text">
            {error}
          </p>
        ) : null}
        {r ? (
          <div className="grid gap-2" data-token-result={r.ok ? 'ok' : 'refused'}>
            {/* i18n-dynamic: err.ciTrust.refused. */}
            <p className={r.ok ? 'text-ui text-muted-foreground' : 'text-ui text-destructive-text'}>
              {r.ok
                ? t('citrust.tokenTaken', { who: r.who ?? '' })
                : t('citrust.tokenRefused', { why: tk(`err.ciTrust.refused.${r.refused}`) })}
            </p>
            {r.identity ? (
              <Facts
                className="grid-cols-1 sm:grid-cols-[minmax(6rem,auto)_minmax(0,1fr)]"
                rows={[
                  [t('citrust.repository'), r.identity.repository],
                  [t('citrust.repositoryId'), <Mono copy={r.identity.repository_id}>{r.identity.repository_id}</Mono>],
                  [t('citrust.ownerId'), <Mono copy={r.identity.owner_id}>{r.identity.owner_id}</Mono>],
                  [t('citrust.refs'), r.identity.ref || '—'],
                  [t('citrust.environments'), r.identity.environment || '—'],
                  [t('citrust.workflows'), r.identity.workflow || '—'],
                  [t('citrust.events'), r.identity.event || '—'],
                ]}
              />
            ) : null}
            {r.rules.map((x) => (
              <p key={x.id} className="flex flex-wrap items-center gap-1.5 text-ui">
                <Badge variant={x.matches ? 'secondary' : 'outline'}>{x.matches ? t('citrust.matches') : t('citrust.noMatch')}</Badge>
                <b className="font-medium text-foreground">{x.name}</b>
                {!x.matches ? (
                  <span className="text-muted-foreground">
                    {x.condition === 'maker'
                      ? t('citrust.stoppedLine')
                      : t('citrust.stoppedBy', { condition: x.condition ?? '', had: x.had || t('citrust.nothing') })}
                  </span>
                ) : null}
              </p>
            ))}
          </div>
        ) : null}
      </div>
    </Section>
  );
}

type Fields = Record<string, string | boolean>;
const fromRule = (r: CiTrustRule | undefined): Fields =>
  r
    ? {
        name: r.name,
        description: r.description,
        enabled: r.enabled,
        issuer: r.issuer,
        issuer_url: r.issuer_url,
        repository: r.match.repository,
        repository_id: r.match.repository_id,
        owner_id: r.match.owner_id,
        refs: r.match.refs.join(', '),
        ref_protected: !!r.match.ref_protected,
        environments: r.match.environments.join(', '),
        workflows: r.match.workflows.join(', '),
        events: r.match.events.join(', '),
        apps: r.grants.apps.join(', '),
        access: r.grants.access,
        values: r.grants.values.names.join(', '),
        store_env: r.grants.values.store?.environment ?? '',
        store_path: r.grants.values.store?.path ?? '/',
      }
    : {
        name: '',
        description: '',
        enabled: true,
        issuer: 'github',
        issuer_url: '',
        repository: '',
        repository_id: '',
        owner_id: '',
        refs: 'refs/heads/main',
        ref_protected: true,
        environments: '',
        workflows: '',
        events: '',
        apps: '',
        access: 'Operate',
        values: '',
        store_env: '',
        store_path: '/',
      };

/** A new rule, or a change of one: Core's refusal is said in the dialog. */
function RuleDialog({ rule, onClose, onSaved }: { rule: CiTrustRule | true | null; onClose: () => void; onSaved: (id: string) => void }) {
  const uid = useId();
  const editing = rule && rule !== true ? rule : undefined;
  const [f, setF] = useState<Fields>(() => fromRule(undefined));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!rule) return;
    setError('');
    setF(fromRule(editing));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rule]);
  const set = (k: string, v: string | boolean) => {
    setF((x) => ({ ...x, [k]: v }));
    setError('');
  };
  const s = (k: string) => String(f[k] ?? '');
  const ready = !!s('name').trim() && !!s('repository').trim();
  // another repository than the one the ids were looked up for: they are looked up again when it is saved
  const idsFor = () =>
    editing && editing.match.repository === s('repository').trim()
      ? { repository_id: s('repository_id').trim(), owner_id: s('owner_id').trim() }
      : {
          repository_id: s('repository_id').trim() === editing?.match.repository_id ? '' : s('repository_id').trim(),
          owner_id: s('owner_id').trim() === editing?.match.owner_id ? '' : s('owner_id').trim(),
        };
  const config = () => ({
    description: s('description'),
    enabled: !!f.enabled,
    issuer: s('issuer'),
    issuer_url: s('issuer_url').trim(),
    match: {
      repository: s('repository').trim(),
      ...idsFor(),
      refs: split(s('refs')),
      ref_protected: s('issuer') === 'gitlab' && !!f.ref_protected,
      environments: split(s('environments')),
      workflows: split(s('workflows')),
      events: split(s('events')),
    },
    grants: {
      apps: split(s('apps')),
      access: s('access'),
      values: {
        names: split(s('values')),
        store: s('store_env').trim() ? { environment: s('store_env').trim(), path: s('store_path').trim() || '/' } : null,
      },
    },
  });
  const save = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      const made = editing
        ? await write('UpdateCiTrustRule', { rule: editing.id, name: s('name').trim(), config: config() })
        : await write('CreateCiTrustRule', { name: s('name').trim(), config: config() });
      onSaved(made.id);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const text = (k: string, label: string, o: { line?: string; placeholder?: string; mono?: boolean } = {}) => (
    <DialogField label={label} id={`${uid}-${k}`} line={o.line}>
      <TextField id={`${uid}-${k}`} value={s(k)} onInput={(v) => set(k, v)} placeholder={o.placeholder} mono={o.mono} />
    </DialogField>
  );
  const toggle = (k: string, label: string, line: string) => (
    <label className="flex items-start justify-between gap-3 text-ui">
      <span className="grid gap-0.5">
        <span className="font-medium text-foreground">{label}</span>
        <span className="text-meta text-muted-foreground">{line}</span>
      </span>
      <Switch aria-label={label} checked={!!f[k]} onCheckedChange={(v) => set(k, v)} />
    </label>
  );
  return (
    <Dialog open={!!rule} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl" data-dialog="ci-rule">
        <DialogHeader>
          <DialogTitle>{editing ? t('citrust.changeName', { name: editing.name }) : t('citrust.newRule')}</DialogTitle>
          <DialogDescription>{t('citrust.dialogLine')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          {text('name', t('citrust.ruleName'), { placeholder: 'acme-api-production', mono: true })}
          <DialogField label={t('citrust.issuer')}>
            <SegmentedControl<string>
              size="sm"
              aria-label={t('citrust.issuer')}
              value={s('issuer')}
              onValueChange={(v) => set('issuer', v)}
              className="justify-self-start"
            >
              <SegmentedControlItem value="github">{t('citrust.github')}</SegmentedControlItem>
              <SegmentedControlItem value="gitlab">{t('citrust.gitlab')}</SegmentedControlItem>
            </SegmentedControl>
          </DialogField>
          {text('repository', t('citrust.repository'), { placeholder: 'acme/api', mono: true, line: t('citrust.repositoryLine') })}
          <div className="grid gap-4 sm:grid-cols-2">
            {text('repository_id', t('citrust.repositoryId'), { mono: true, placeholder: t('citrust.lookedUp') })}
            {text('owner_id', t('citrust.ownerId'), { mono: true, placeholder: t('citrust.lookedUp') })}
          </div>
          {text('refs', t('citrust.refs'), { mono: true, line: t('citrust.refsLine') })}
          {s('issuer') === 'gitlab' ? toggle('ref_protected', t('citrust.refProtected'), t('citrust.refProtectedLine')) : null}
          {text('environments', t('citrust.environments'), { mono: true, line: t('citrust.environmentsLine') })}
          {text('workflows', t('citrust.workflows'), {
            mono: true,
            placeholder: 'acme/api/.github/workflows/deploy.yml@refs/heads/main',
            line: t('citrust.workflowsLine'),
          })}
          {text('events', t('citrust.events'), { mono: true, line: t('citrust.eventsLine') })}
          {text('apps', t('citrust.apps'), { mono: true, line: t('citrust.appsLine') })}
          <DialogField label={t('citrust.access')}>
            <SegmentedControl<string>
              size="sm"
              aria-label={t('citrust.access')}
              value={s('access')}
              onValueChange={(v) => set('access', v)}
              className="justify-self-start"
            >
              <SegmentedControlItem value="Operate">{t('citrust.accessOperate')}</SegmentedControlItem>
              <SegmentedControlItem value="View">{t('citrust.accessView')}</SegmentedControlItem>
            </SegmentedControl>
          </DialogField>
          {s('access') === 'Operate' ? (
            <>
              {text('values', t('citrust.values'), { placeholder: 'MIGRATION_TOKEN', mono: true, line: t('citrust.valuesLine') })}
              {s('values').trim() ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  {text('store_env', t('citrust.storeEnv'), { mono: true, placeholder: t('citrust.notKept') })}
                  {text('store_path', t('citrust.storePath'), { mono: true })}
                </div>
              ) : null}
            </>
          ) : null}
          {text('issuer_url', t('citrust.issuerUrl'), {
            mono: true,
            placeholder: 'https://token.actions.githubusercontent.com',
            line: t('citrust.issuerUrlLine'),
          })}
          {text('description', t('citrust.description'))}
          {toggle('enabled', t('citrust.enabled'), t('citrust.enabledLine'))}
          {error ? (
            <p role="alert" className="text-ui text-destructive-text">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('settings.cancel')}
          </Button>
          <Button data-dialog-main="" disabled={!ready} working={busy} onClick={() => void save()}>
            {editing ? t('citrust.saveRule') : t('citrust.addRule')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
