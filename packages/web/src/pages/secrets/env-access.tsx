/**
 * An environment's Access tab (admins): who may View, Use, Manage and Reveal its secrets. The grants that count here
 * are this environment's (`<slug>:<folder pattern>`) and, while it is not protected, every unprotected environment's
 * (`*:…`). A grant's level and Reveal change in place, at once; a grant is added in a dialog and removed at once.
 * Everyone never reveals: a secret's value is shown only to named people and groups.
 */
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldLabel } from '@/etro/ui/field';
import { GroupIcon, PlusIcon, TrashIcon, UserIcon, UsersIcon } from '@/etro/ui/icons';
import { Select, SelectContent, SelectGroup, SelectGroupLabel, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { read } from '../../lib/api';
import { deleteGrant, listGrants, secretsTouched, setGrant, type Grant, type Level, type SecretEnv } from '../../lib/secret-api';
import { useRead } from '../../lib/reads';
import { useValue } from '../../lib/signal';
import { FaultNotice } from '../../components/FaultNotice';
import { TextField } from '../../components/ConfigForm';
import { Facts, Section } from '../../components/page';
import { Why } from '../../components/why';
import { act } from './kit';
import { SwitchLine } from './secret-dialogs';
import { secretLevelWord } from '../../lib/secret-grants';
import { t } from '../../i18n';

type Subject = { type: Grant['subject']['type']; id: string; name: string };
const LEVELS: Level[] = ['View', 'Operate', 'Manage'];
const PATTERN = /^\/[A-Za-z0-9_.*/-]*$/;
const subjectKey = (s: { type: string; id: string }) => `${s.type}:${s.id}`;
/** the subject a new grant starts with */
const EVERYONE = subjectKey({ type: 'Everyone', id: '' });

function SubjectIcon({ type }: { type: Grant['subject']['type'] }) {
  const Icon = type === 'Everyone' ? UsersIcon : type === 'UserGroup' ? GroupIcon : UserIcon;
  return <Icon size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />;
}

export function Access({ env }: { env: SecretEnv }) {
  const touched = useValue(secretsTouched);
  const grants = useRead(() => listGrants(), [touched], { fallback: [] as Grant[] });
  const people = useRead(() => read('ListUsers'), [], { fallback: [] });
  const groups = useRead(() => read('ListUserGroups'), [], { fallback: [] });
  const [adding, setAdding] = useState(false);
  // the grants that count here: this environment's, and every unprotected one's (`*`)
  const here = (grants.value ?? []).filter((g) => g.pattern.startsWith(`${env.slug}:`) || (!env.protected && g.pattern.startsWith('*:')));
  const put = async (g: Grant, o: { level?: Level; reveal?: boolean }) => {
    const r = await act(
      () =>
        setGrant({
          subject: { type: g.subject.type, id: g.subject.id },
          pattern: g.pattern,
          level: o.level ?? g.level,
          reveal: o.reveal ?? g.reveal,
        }),
      t('secrets.grantSaved'),
    );
    if (r !== undefined) grants.refetch();
  };
  const remove = async (g: Grant) => {
    if ((await act(() => deleteGrant(g.id), t('secrets.grantRemoved'))) !== undefined) grants.refetch();
  };
  const subjects: Subject[] = [
    { type: 'Everyone', id: '', name: t('secrets.everyone') },
    ...(groups.value ?? []).map((g) => ({ type: 'UserGroup' as const, id: g.id, name: g.name })),
    ...(people.value ?? [])
      .filter((u) => !u.service_user)
      .map((u) => ({ type: 'User' as const, id: u.id ?? u.username, name: u.username })),
  ];
  const levelOptions = (['None', ...LEVELS] as Level[]).map((l) => ({ value: l, label: secretLevelWord(l) }));
  return (
    <div className="grid min-w-0 gap-5">
      <p className="max-w-[80ch] text-ui text-muted-foreground">
        {env.protected ? t('secrets.accessProtectedLine', { env: env.name }) : t('secrets.accessLine', { env: env.name })}
      </p>
      <Section
        title={t('secrets.whoMayWhat')}
        description={t('secrets.countGrant', { n: here.length })}
        actions={
          <Button variant="ghost" size="xs" data-add-grant="" onClick={() => setAdding(true)}>
            <PlusIcon aria-hidden="true" />
            {t('secrets.addGrant')}
          </Button>
        }
        flush
      >
        <FaultNotice of={grants} />
        {!here.length ? (
          <p className="px-5 py-4 text-ui text-muted-foreground">{t('secrets.noGrantHere')}</p>
        ) : (
          <Table caption={t('secrets.whoMay')} containerClassName="rounded-none border-0" data-grants="">
            <TableHeader>
              <TableRow>
                <TableHead>{t('secrets.who')}</TableHead>
                <TableHead>{t('secrets.where')}</TableHead>
                <TableHead>{t('secrets.level')}</TableHead>
                <TableHead>{t('secrets.reveal')}</TableHead>
                <TableHead>
                  <span className="sr-only">{t('secrets.remove')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {here.map((g) => {
                const who = g.subject.type === 'Everyone' ? t('secrets.everyone') : g.subject_name;
                return (
                  <TableRow key={g.id} data-key={g.id} data-grant={subjectKey(g.subject)}>
                    <TableCell>
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <SubjectIcon type={g.subject.type} />
                        <span className="truncate">{who}</span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <code className="font-mono text-meta" title={g.pattern.startsWith('*:') ? t('secrets.starLine') : undefined}>
                        {g.pattern}
                      </code>
                    </TableCell>
                    <TableCell>
                      <Select
                        items={levelOptions}
                        value={g.level}
                        onValueChange={(v) => v && v !== g.level && void put(g, { level: v as Level })}
                      >
                        <SelectTrigger size="sm" className="w-36" aria-label={t('secrets.levelOf', { who })} data-grant-level="">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {levelOptions.map((o) => (
                            <SelectItem key={o.value} value={o.value}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>
                      {g.subject.type === 'Everyone' ? (
                        <span
                          className="text-muted-foreground"
                          title={t('secrets.everyoneNeverReveals')}
                          aria-label={t('secrets.everyoneNeverReveals')}
                        >
                          —
                        </span>
                      ) : (
                        <Switch
                          checked={g.reveal}
                          onCheckedChange={(v) => void put(g, { reveal: v })}
                          aria-label={t('secrets.revealFor', { who })}
                        />
                      )}
                    </TableCell>
                    <TableCell className="text-end">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('secrets.removeGrant', { who })}
                        title={t('secrets.removeGrant', { who })}
                        data-remove-grant=""
                        onClick={() => void remove(g)}
                      >
                        <TrashIcon aria-hidden="true" />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Section>
      <Section title={t('secrets.levels')}>
        <Facts
          rows={[
            [t('secrets.levelRead'), t('secrets.levelReadLine')],
            [t('secrets.levelUse'), t('secrets.levelUseLine')],
            [t('secrets.levelWrite'), t('secrets.levelWriteLine')],
            [t('secrets.reveal'), t('secrets.revealLevelLine')],
          ]}
        />
      </Section>
      <AddGrant
        open={adding}
        env={env}
        subjects={subjects}
        onClose={() => setAdding(false)}
        onDone={() => {
          setAdding(false);
          grants.refetch();
        }}
      />
    </div>
  );
}

function AddGrant(p: { open: boolean; env: SecretEnv; subjects: Subject[]; onClose: () => void; onDone: () => void }) {
  const [who, setWho] = useState(EVERYONE);
  const [path, setPath] = useState('/**');
  const [level, setLevel] = useState<Level>('Operate');
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [was, setWas] = useState(p.open);
  if (p.open !== was) {
    setWas(p.open);
    if (p.open) {
      setWho(EVERYONE);
      setPath('/**');
      setLevel('Operate');
      setReveal(false);
    }
  }
  const subject = p.subjects.find((s) => subjectKey(s) === who);
  const valid = PATTERN.test(path);
  const add = async () => {
    if (!subject || !valid || busy) return;
    setBusy(true);
    const r = await act(
      () =>
        setGrant({
          subject: { type: subject.type, id: subject.id },
          pattern: `${p.env.slug}:${path}`,
          level,
          reveal: subject.type !== 'Everyone' && reveal,
        }),
      t('secrets.grantSaved'),
    );
    setBusy(false);
    if (r !== undefined) p.onDone();
  };
  const option = (s: Subject) => ({ value: subjectKey(s), label: s.name });
  const groupsOf: { label?: string; items: Subject[] }[] = [
    { items: p.subjects.filter((s) => s.type === 'Everyone') },
    { label: t('secrets.groups'), items: p.subjects.filter((s) => s.type === 'UserGroup') },
    { label: t('secrets.people'), items: p.subjects.filter((s) => s.type === 'User') },
  ].filter((g) => g.items.length);
  const levelOptions = LEVELS.map((l) => ({ value: l, label: secretLevelWord(l) }));
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('secrets.addGrantIn', { env: p.env.name })}</DialogTitle>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          <Field>
            <FieldLabel>{t('secrets.who')}</FieldLabel>
            <Select items={p.subjects.map(option)} value={who} onValueChange={(v) => setWho(String(v ?? EVERYONE))}>
              <SelectTrigger className="w-full" data-grant-who="">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {groupsOf.map((g, i) => (
                  <SelectGroup key={g.label ?? i}>
                    {g.label ? <SelectGroupLabel>{g.label}</SelectGroupLabel> : null}
                    {g.items.map((s) => (
                      <SelectItem key={subjectKey(s)} value={subjectKey(s)}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel>{t('secrets.folderPattern')}</FieldLabel>
            <TextField value={path} onInput={setPath} mono invalid={!valid} onEnter={() => void add()} />
            <p className={valid ? 'text-meta text-muted-foreground' : 'text-meta text-destructive-text'} role={valid ? undefined : 'alert'}>
              {t('secrets.patternLine', { env: p.env.slug })}
            </p>
          </Field>
          <Field>
            <FieldLabel>{t('secrets.level')}</FieldLabel>
            <Select items={levelOptions} value={level} onValueChange={(v) => v && setLevel(v as Level)}>
              <SelectTrigger className="w-full" data-grant-new-level="">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {levelOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {subject?.type !== 'Everyone' ? (
            <SwitchLine
              id="sx-grant-reveal"
              checked={reveal}
              onChange={setReveal}
              label={t('secrets.reveal')}
              line={t('secrets.revealLevelLine')}
            />
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('secrets.cancel')}
          </Button>
          <Why why={!valid ? t('secrets.patternLine', { env: p.env.slug }) : !subject ? t('secrets.chooseWhoFirst') : undefined}>
            <Button working={busy} data-grant-add="" onClick={() => void add()}>
              {t('secrets.addGrant')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
