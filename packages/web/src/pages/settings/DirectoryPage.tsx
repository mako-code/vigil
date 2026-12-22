/**
 * Settings › Sign-in › Directory sign-in (LDAP and Active Directory; admins; Core: ldap.ts, modules/ldap.ts). The form,
 * one save bar for all of it: the switch and the servers (allowing plain LDAP asks first, and the warning while it
 * applies), the connection, Vigil's account in the directory (its password sealed: never sent back; the eye shows
 * what is typed, or the saved one through the secrets password; removed while sign-in is off), where people are
 * found, their groups, which directory groups set which Vigil groups and who may sign in. Then provisioning by SCIM
 * (ScimCard). Beside the form: Test (a username, no password: what Vigil would see) and the latest changes. The sign-in
 * page itself does not change: the same username and password form.
 */
import { useEffect, useId, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { AlertCircleIcon, AlertIcon, CheckCircleIcon, PlusIcon, SitemapIcon, TrashIcon, XCircleIcon } from '@/etro/ui/icons';
import { ApiError, read, write } from '../../lib/api';
import { secretsHidden, unlockSecrets } from '../../lib/secrets';
import { useValue } from '../../lib/signal';
import { useTurn } from '../../lib/turn';
import { useRead } from '../../lib/reads';
import { Facts, Section } from '../../components/page';
import { Notice } from '../../components/Notice';
import { FaultNotice } from '../../components/FaultNotice';
import { RowTile } from '../../components/SidePanels';
import { useAsk } from '../../components/AskFirst';
import { SecretsUnlock } from '../../components/SecretsLock';
import {
  BoolRow,
  CodeRow,
  FormRow,
  FormSection,
  ListRow,
  NumberRow,
  RevealTextField,
  SaveBar,
  SelectRow,
  TextField,
  TextRow,
  useDraft,
  type FieldReveal,
} from '../../components/ConfigForm';
import { act, AdminOnly, LatestChanges, SettingsPage, useOnFinished } from './kit';
import { ScimCard } from './ScimCard';
import { DialogField, Row, RowList } from './rows';
import { lower, t } from '../../i18n';

interface Settings {
  enabled: boolean;
  urls: string[];
  insecure: boolean;
  ca_cert: string;
  bind_dn: string;
  bind_password: string;
  has_bind_password?: boolean;
  user_base: string;
  user_filter: string;
  attr_username: string;
  attr_display_name: string;
  attr_email: string;
  group_source: 'member_of' | 'search';
  attr_member_of: string;
  group_base: string;
  group_filter: string;
  attr_group_name: string;
  group_map: { directory: string; group: string }[];
  allowed_groups: string[];
  auto_enable: boolean;
  nested_groups: boolean;
  timeout_s: number;
  check_seconds?: number;
}
interface TestOut {
  ok: boolean;
  steps: { ok: boolean; line: string }[];
  user?: {
    dn: string;
    username: string;
    display_name: string;
    email: string;
    groups: { dn: string; name: string }[];
    may_sign_in: boolean;
    vigil_user?: string;
    vigil_groups: { in: string[]; out: string[] };
  };
}
const OPS = [
  'CreateScimConnection',
  'UpdateScimConnection',
  'DeleteScimConnection',
  'UpdateLdapSettings',
  'TestLdapSettings',
  'RevealLdapBindPassword',
  'UpdateUserGroupsFromDirectory',
  'RefuseDirectoryUser',
  'CreateUserFromDirectory',
];

export function DirectoryPage() {
  return (
    <AdminOnly title={t('settings.directorySignIn')}>
      <Directory />
    </AdminOnly>
  );
}

function Directory() {
  const saved = useRead(() => read('GetLdapSettings').then((s) => ({ ...s, bind_password: '' })), []);
  const groups = useRead(() => read('ListUserGroups', {}), []);
  // saved by somebody else meanwhile: the save bar asks about it
  useOnFinished(['UpdateLdapSettings'], saved.refetch);
  const d = useDraft<Settings>(saved.value);
  const { ask, Asking } = useAsk();
  // the bind password: dots; the eye shows what is typed, or (an admin who may see secrets) the saved one
  const [revealed, setRevealed] = useState('');
  const [shown, setShown] = useState(false);
  // what was revealed goes with the session, and with this session's right to see it
  const hidden = useValue(secretsHidden);
  const turn = useTurn(hidden);
  useEffect(() => {
    setShown(false);
    setRevealed('');
  }, [hidden]);
  const s = saved.value;
  const save = async (c: Partial<Settings>) => {
    try {
      const r = await write('UpdateLdapSettings', c);
      saved.mutate({ ...r, bind_password: '' });
      // the password is sealed and never read back: once sent it is no draft (one typed meanwhile is)
      d.setDraft((x) => (x.bind_password === c.bind_password ? { ...x, bind_password: '' } : x));
    } catch (e) {
      saved.refetch();
      throw e;
    } finally {
      setRevealed('');
    }
  };
  /** passwords in the clear on the network: asked before it goes in the draft */
  const draft = {
    draft: d.draft,
    set: (k: keyof Settings, v: unknown) => {
      if (k === 'insecure' && v === true)
        void ask({
          title: t('settings.plainLdapAskTitle'),
          body: t('settings.plainLdapAskBody'),
          confirm: t('settings.allowPlainLdapWithoutTls'),
          danger: true,
        }).then((yes) => yes && d.set('insecure', true));
      else d.set(k, v as never);
    },
  };
  const pwReveal: FieldReveal = {
    shown,
    can: !!d.draft.bind_password || !!s?.has_bind_password,
    toggle: (eye) =>
      void (async () => {
        if (shown) {
          setShown(false);
          setRevealed('');
          return;
        }
        if (!d.draft.bind_password) {
          const mine = turn();
          if (!(await unlockSecrets(() => eye))) return;
          const r = await act(() => write('RevealLdapBindPassword', {}));
          if (!r || !mine()) return;
          setRevealed(r.bind_password);
        }
        setShown(true);
      })(),
  };
  const plainUrls = (d.draft.urls ?? []).filter((u) => /^ldap:\/\//i.test(u));
  const mapRows = d.draft.group_map ?? [];
  const setRow = (i: number, k: 'directory' | 'group', v: string) =>
    d.set(
      'group_map',
      mapRows.map((r, j) => (j === i ? { ...r, [k]: v } : r)),
    );
  const vigilGroups = [
    { value: '', label: t('settings.chooseAGroup') },
    ...(groups.value ?? []).filter((g) => !g.everyone).map((g) => ({ value: g.id, label: g.name })),
  ];
  const every = (() => {
    const sec = s?.check_seconds ?? 300;
    return sec < 120 ? t('count.second', { n: sec }) : t('count.minute', { n: Math.round(sec / 60) });
  })();
  const sub = !s
    ? t('settings.readingTheSettings')
    : !s.enabled
      ? t('settings.offPeopleSignInWith')
      : t('settings.onTT2V', {
          t: t('count.server', { n: s.urls.length }),
          t2: t('count.groupMapping', { n: s.group_map.length }),
          groups: s.allowed_groups.length,
        });

  return (
    <SettingsPage
      title={t('settings.directorySignIn')}
      description={sub}
      side={
        <>
          {s ? <DirectoryTest settings={d.draft} /> : null}
          <LatestChanges title={t('settings.latestChangesHere')} match={{ ops: OPS }} n={6} />
        </>
      }
    >
      {saved.fault ? <FaultNotice of={saved} /> : null}
      {s ? (
        <>
          <FormSection title={t('settings.directory')} description={t('settings.peopleSignInWithTheir')}>
            <BoolRow d={d} k="enabled" label={t('settings.signInWithTheDirectory')} line={t('settings.ldapOrActiveDirectoryTurned')} />
            <ListRow
              d={d}
              k="urls"
              label={t('settings.servers')}
              placeholder="ldaps://ldap.example.org:636"
              line={t('settings.triedInOrderWhileOne')}
            />
            <BoolRow
              d={draft}
              k="insecure"
              label={t('settings.allowPlainLdapWithoutTls')}
              line={t('settings.onlyForADirectoryOn')}
              dependent
            />
          </FormSection>
          {d.draft.insecure && plainUrls.length ? (
            <Notice tone="warn" icon={AlertIcon}>
              <span className="font-medium">{t('settings.passwordsCrossTheNetworkAs')}</span>{' '}
              {t('settings.withoutTlsVigilSBind', { join: plainUrls.join(', ') })}
            </Notice>
          ) : null}
          <FormSection title={t('settings.connection')} description={t('settings.howVigilTrustsTheDirectory')}>
            <CodeRow
              d={d}
              k="ca_cert"
              label={t('settings.caCertificate')}
              lang="text"
              minHeight={96}
              placeholder={t('settings.beginCertificateEndCertificate')}
              line={t('settings.pemTheDirectorySCertificate')}
            />
            <NumberRow d={d} k="timeout_s" label={t('settings.timeToAnswer')} min={1} max={60} suffix="s" />
          </FormSection>
          <FormSection title={t('settings.vigilSAccountInThe')} description={t('settings.vigilBindsWithItTo')}>
            <TextRow d={d} k="bind_dn" label={t('settings.bindDn')} mono placeholder={t('settings.cnVigilOuServicesDc')} wide />
            <FormRow
              label={t('settings.bindPassword')}
              description={s.has_bind_password ? t('settings.savedAndSealedTypeA') : t('settings.keptSealedNeverShownAgain')}
              layout="stack"
            >
              <RevealTextField
                ariaLabel={t('settings.bindPassword')}
                value={d.draft.bind_password || revealed}
                onInput={(v) => {
                  setRevealed('');
                  d.set('bind_password', v);
                }}
                placeholder={s.has_bind_password ? '••••••••' : ''}
                mono
                reveal={pwReveal}
                what={lower(t('settings.bindPassword'))}
                className="max-w-2xl"
              />
              {/* a saved one can be removed while sign-in is off (by whoever may see secrets, as the eye) */}
              {s.has_bind_password && !s.enabled && !d.draft.enabled && !d.draft.bind_password ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={(e) => {
                    const el = e.currentTarget;
                    void (async () => {
                      if (!(await unlockSecrets(() => el))) return;
                      await act(() => save({ remove_bind_password: true } as Partial<Settings>));
                    })();
                  }}
                >
                  <TrashIcon aria-hidden="true" />
                  {t('settings.removeBindPassword')}
                </Button>
              ) : null}
            </FormRow>
          </FormSection>
          <SecretsUnlock />
          <FormSection title={t('settings.people')} description={t('settings.whereVigilLooksForThe')}>
            <TextRow d={d} k="user_base" label={t('settings.searchBase')} mono placeholder={t('settings.ouPeopleDcExampleDc')} wide />
            <TextRow d={d} k="user_filter" label={t('settings.filter')} mono wide />
            <TextRow d={d} k="attr_username" label={t('settings.usernameFrom')} mono line={t('settings.theFirstOfTheseThe')} />
            <TextRow d={d} k="attr_display_name" label={t('settings.displayNameFrom')} mono />
            <TextRow d={d} k="attr_email" label={t('settings.emailFrom')} mono />
            <BoolRow d={d} k="auto_enable" label={t('settings.enableNewDirectoryUsers')} line={t('settings.aPersonSFirstSign')} />
          </FormSection>
          <FormSection title={t('settings.groups')} description={t('settings.howVigilLearnsAPerson')}>
            <SelectRow<Settings['group_source']>
              d={d}
              k="group_source"
              label={t('settings.readGroupsFrom')}
              options={[
                { value: 'member_of', label: t('settings.thePersonSMemberof') },
                { value: 'search', label: t('settings.aGroupSearch') },
              ]}
            />
            {d.draft.group_source === 'search' ? (
              <>
                <TextRow
                  d={d}
                  k="group_base"
                  label={t('settings.searchBase')}
                  mono
                  placeholder={t('settings.ouGroupsDcExampleDc')}
                  wide
                  dependent
                />
                <TextRow d={d} k="group_filter" label={t('settings.filter')} mono wide dependent line={t('settings.dnIsThePersonS')} />
                <TextRow d={d} k="attr_group_name" label={t('settings.groupNameFrom')} mono dependent />
              </>
            ) : (
              <TextRow d={d} k="attr_member_of" label={t('settings.attribute')} mono dependent />
            )}
            <BoolRow
              d={d}
              k="nested_groups"
              label={t('settings.includeNestedGroupsActiveDirectory')}
              line={t('settings.alsoTheGroupsAPerson')}
            />
          </FormSection>
          <FormSection title={t('settings.directoryGroupsToVigilGroups')} description={t('settings.atEachSignInA')}>
            <div className="grid gap-2 px-5 py-3">
              {mapRows.length ? (
                <ul className="grid gap-2" aria-label={t('settings.groupMappings')}>
                  {mapRows.map((r, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-2" data-mapping={i}>
                      <TextField
                        ariaLabel={t('settings.directoryGroup')}
                        value={r.directory}
                        onInput={(v) => setRow(i, 'directory', v)}
                        placeholder={t('settings.opsOrCnOpsOu')}
                        mono
                        className="max-w-80 min-w-48 flex-1"
                      />
                      <Select<string> items={vigilGroups} value={r.group} onValueChange={(v) => setRow(i, 'group', v ?? '')}>
                        <SelectTrigger aria-label={t('settings.vigilGroup')} className="w-56">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {vigilGroups.map((o) => (
                            <SelectItem key={o.value || 'none'} value={o.value}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('settings.removeTheMappingForDirectory', { directory: r.directory || t('settings.thisRow') })}
                        title={t('settings.removeTheMappingForDirectory', { directory: r.directory || t('settings.thisRow') })}
                        onClick={() =>
                          d.set(
                            'group_map',
                            mapRows.filter((_, j) => j !== i),
                          )
                        }
                      >
                        <TrashIcon aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div>
                <Button variant="outline" size="sm" onClick={() => d.set('group_map', [...mapRows, { directory: '', group: '' }])}>
                  <PlusIcon aria-hidden="true" />
                  {t('settings.addAMapping')}
                </Button>
              </div>
            </div>
            <ListRow
              d={d}
              k="allowed_groups"
              label={t('settings.onlyTheseMaySignIn')}
              placeholder={t('settings.addADirectoryGroup')}
              line={t('settings.emptyAnyoneTheFilterFinds')}
            />
            {/* the form's last word, inside it: the save bar follows the form */}
            <p className="px-5 py-3 text-ui text-muted-foreground">{t('settings.everyEveryVigilAsksThe', { every })}</p>
          </FormSection>
          <SaveBar
            dirty={d.dirty}
            count={Object.keys(d.changes).length}
            onReset={() => {
              d.reset();
              setRevealed('');
              setShown(false);
            }}
            conflict={d.conflictBar}
            onSave={() => save(d.changes)}
          />
        </>
      ) : !saved.fault ? (
        <p role="status" className="text-ui text-muted-foreground">
          {t('settings.readingTheSettings')}
        </p>
      ) : null}
      {/* provisioning: accounts made and ended at an identity provider's word (users only) */}
      <ScimCard />
      <Asking />
    </SettingsPage>
  );
}

/** Test: a username (never a password), against what the form holds now: each step, then the person Vigil found. */
function DirectoryTest({ settings }: { settings: Settings }) {
  const id = useId();
  const [who, setWho] = useState('');
  const [testing, setTesting] = useState(false);
  const [out, setOut] = useState<TestOut>();
  const [err, setErr] = useState('');
  const test = async () => {
    setTesting(true);
    setErr('');
    try {
      const { has_bind_password: _h, check_seconds: _c, ...draft } = settings;
      setOut(
        await write('TestLdapSettings', {
          username: who.trim(),
          settings: { ...draft, bind_password: draft.bind_password || undefined },
        }),
      );
    } catch (e) {
      setOut(undefined);
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setTesting(false);
    }
  };
  const u = out?.user;
  return (
    <>
      <Section title={t('settings.test')} description={t('settings.bindsWithVigilSAccount')}>
        <div className="grid gap-3" role="group" aria-label={t('settings.testTheDirectory')}>
          <DialogField label={t('settings.usernameToFind')} id={`${id}-who`}>
            <div className="flex gap-2">
              <TextField
                id={`${id}-who`}
                value={who}
                onInput={setWho}
                placeholder={t('settings.aUsernameOrEmail')}
                onEnter={() => void test()}
              />
              <Button variant="outline" working={testing} onClick={() => void test()}>
                <SitemapIcon aria-hidden="true" />
                {testing ? t('settings.testing') : t('settings.test')}
              </Button>
            </div>
          </DialogField>
          {err ? (
            <Notice tone="fail" icon={AlertCircleIcon}>
              <span className="font-medium">{t('settings.theTestDidNotRun')}</span> {err}
            </Notice>
          ) : null}
        </div>
      </Section>
      {out ? (
        <Section title={t('settings.whatVigilSaw')} description={out.ok ? t('settings.itWorks') : t('settings.somethingIsWrong')} flush>
          <RowList label={t('settings.whatVigilSaw')}>
            {out.steps.map((s, i) => (
              <Row
                key={i}
                data-step={s.ok ? 'ok' : 'failed'}
                lead={<RowTile icon={s.ok ? CheckCircleIcon : XCircleIcon} tone={s.ok ? undefined : 'fail'} />}
                title={s.line}
              />
            ))}
          </RowList>
        </Section>
      ) : null}
      {u ? (
        <Section title={u.display_name || u.username}>
          <Facts
            className="grid-cols-1 sm:grid-cols-[minmax(7rem,auto)_minmax(0,1fr)]"
            rows={[
              ['DN', <code className="font-mono break-all">{u.dn}</code>], // i18n-ignore: the directory's own word
              [
                t('settings.vigilUsername'),
                `${u.username} ${u.vigil_user ? t('settings.signedInBefore') : t('settings.madeAtTheFirstSign')}`,
              ],
              ...(u.email ? ([[t('settings.email'), u.email]] as [string, string][]) : []),
              [t('settings.directoryGroups'), u.groups.length ? u.groups.map((g) => g.name).join(', ') : t('settings.none')],
              [
                t('settings.vigilGroups'),
                [
                  u.vigil_groups.in.length ? t('settings.inJoin', { join: u.vigil_groups.in.join(', ') }) : '',
                  u.vigil_groups.out.length ? t('settings.notInJoin', { join: u.vigil_groups.out.join(', ') }) : '',
                ]
                  .filter(Boolean)
                  .join('; ') || t('settings.noMappingApplies'),
              ],
              [t('settings.maySignIn'), u.may_sign_in ? t('settings.yes') : t('settings.no')],
            ]}
          />
        </Section>
      ) : null}
    </>
  );
}
