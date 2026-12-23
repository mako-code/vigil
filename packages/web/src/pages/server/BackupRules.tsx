/**
 * The server's volume backup rules, a section of its Settings: each rule (which volumes, when, what it keeps, where,
 * whether it stops the containers, which volumes it covers now), Add rule, Edit and Remove (asked first), and where
 * backups go besides this server's folder: S3, set up, changed or removed in a dialog (the keys are sealed and never
 * shown again). Every change needs Manage on the server; with less the section is read-only.
 */
import { useRef, useState } from 'react';
import { nextRuns, ruleProblem, ruleVolumes, type VolumeBackupRule, type VolumeBackupSettings } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput } from '@/etro/ui/number-field';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { toast } from '@/etro/ui/toast';
import { CalendarClockIcon, CloudIcon, PencilIcon, PlusIcon, TrashIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { ApiError, read, write, errorText } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { readSchedule } from '../../lib/schedule-read';
import { withZone, zoneOf } from '../../lib/schedule-words';
import { useValue } from '../../lib/signal';
import { store } from '../../lib/store';
import { dateTime } from '../../lib/format';
import { FormSection } from '../../components/ConfigForm';
import { FaultNotice } from '../../components/FaultNotice';
import { useAsk } from '../../components/AskFirst';
import { useWork } from '../../components/use-work';
import { Why } from '../../components/why';
import { ScheduleField, unreadWords } from '../../components/NewFlow';
import { Choice, keepWords, whereWords, SwitchLine } from '../volume/backups';
import { locale, t, tk } from '../../i18n';

type Rule = Omit<VolumeBackupRule, 'id'> & { id?: string; next_run?: number; schedule_error?: string };
type S3 = VolumeBackupSettings['s3'];

const blank = (): Rule => ({
  enabled: true,
  volumes: '',
  schedule_format: 'English',
  schedule: 'every day at 03:00', // i18n-ignore: a schedule is written in English, whatever language the page is in
  keep_last: 7,
  keep_days: 0,
  destination: 'local',
  stop_containers: false,
});
const hostOf = (u: string) => {
  try {
    return new URL(u).host;
  } catch {
    return '';
  }
};

export function VolumeBackupRules({ server, canWrite }: { server: { id: string; name: string }; canWrite: boolean }) {
  // saved here or by somebody else: read again
  const saved = useValue(store.updates).find((u) => u.operation === 'UpdateVolumeBackupSettings' && u.target.id === server.id)?.start_ts;
  const settings = useRead(() => read('GetVolumeBackupSettings', { server: server.id }), [server.id], { refreshTick: saved });
  const volumes = useRead(() => read('ListVolumes', { server: server.id }), [server.id], { fallback: [] });
  const names = (volumes.value ?? []).map((v) => v.name);
  const s = settings.value;
  const [editing, setEditing] = useState<{ rule: Rule; seen?: Rule } | null>(null);
  /** the edit whose person was told that somebody else changed its rule, and that rule as it was then (none: removed) */
  const told = useRef<{ edit: object | null; now?: Rule } | null>(null);
  const [s3Open, setS3Open] = useState(false);
  const { ask, Asking } = useAsk();

  /**
   * Saves what `change` makes of the rules shown: Core keeps what somebody else changed since they were read, or refuses.
   * `seen`: the rule being edited as it was when Edit was opened. The page is live, so the one shown now may be somebody
   * else's already, and saving over it is asked first.
   */
  const saveRules = async (change: (rules: Rule[]) => Rule[], seen?: Rule) => {
    const shown: Rule[] = s?.rules ?? [];
    const was = seen ? [...shown.filter((x) => x.id !== seen.id), seen] : shown;
    const own = ({ next_run: _n, schedule_error: _e, ...x }: Rule) => x;
    try {
      const r = await write('UpdateVolumeBackupSettings', { server: server.id, rules: change(shown).map(own), was_rules: was.map(own) });
      settings.mutate({ ...r, dir: s?.dir });
    } catch (e) {
      settings.refetch();
      throw e;
    }
  };
  const remove = async (rule: Rule) => {
    const ok = await ask({
      title: t('volume.removeThisRule'),
      body: t('volume.itStopsBackingUpThe'),
      confirm: t('volume.removeRule'),
      danger: true,
    });
    if (!ok) return;
    await saveRules((rules) => rules.filter((x) => x.id !== rule.id)).catch((e) =>
      toast.error(t('volume.theRuleWasNotRemoved'), { description: errorText(e) }),
    );
  };

  return (
    <FormSection
      id="volume-backups"
      title={t('volume.volumeBackups')}
      description={t('volume.rulesThatBackThisServer')}
      actions={
        canWrite ? (
          <Button variant="outline" size="sm" onClick={() => setEditing({ rule: blank() })}>
            <PlusIcon aria-hidden="true" />
            {t('volume.addRule')}
          </Button>
        ) : undefined
      }
    >
      {settings.fault ? (
        <div className="px-5 py-3">
          <FaultNotice of={settings} />
        </div>
      ) : !s ? (
        <p role="status" className="px-5 py-3 text-ui text-muted-foreground">
          {t('volume.reading')}
        </p>
      ) : (
        <>
          {s.rules.length ? (
            s.rules.map((r) => {
              const covers = ruleVolumes(r, names);
              return (
                <div key={r.id} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                  <span
                    className={cn(
                      'grid size-8 shrink-0 place-items-center rounded-lg',
                      r.schedule_error
                        ? 'bg-warning/14 text-warning-text'
                        : r.enabled
                          ? 'bg-muted text-foreground'
                          : 'bg-muted/50 text-muted-foreground',
                    )}
                  >
                    <CalendarClockIcon aria-hidden="true" className="size-4" />
                  </span>
                  <span className="grid min-w-0 flex-1 basis-56 gap-0.5">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="truncate font-mono text-ui font-medium">{r.volumes}</span>
                      {!r.enabled ? <span className="text-ui text-muted-foreground">{t('volume.off')}</span> : null}
                    </span>
                    <span className="text-meta text-muted-foreground">
                      {r.schedule_error
                        ? t('volume.vigilCannotReadTheSchedule', { schedule_error: r.schedule_error })
                        : `${withZone(r.schedule, readSchedule(r.schedule_format, r.schedule), zoneOf(), r.next_run ?? Date.now())}${r.next_run ? t('volume.nextFmt', { fmt: dateTime(r.next_run) }) : ''}`}{' '}
                      · {keepWords(r)} · {whereWords(r.destination)}
                      {r.stop_containers ? ` ${t('volume.stopsContainers')}` : ''} ·{' '}
                      {covers.length ? t('volume.takesJoin', { join: covers.join(', ') }) : t('volume.takesNoVolumeNow')}
                    </span>
                  </span>
                  {canWrite ? (
                    <span className="flex shrink-0 items-center gap-1">
                      <Button variant="ghost" size="sm" onClick={() => setEditing({ rule: { ...r }, seen: r })}>
                        <PencilIcon aria-hidden="true" />
                        {t('volume.edit')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('volume.removeTheRuleForVolumes', { volumes: r.volumes })}
                        title={t('volume.removeTheRuleForVolumes', { volumes: r.volumes })}
                        onClick={() => void remove(r)}
                      >
                        <TrashIcon aria-hidden="true" />
                      </Button>
                    </span>
                  ) : null}
                </div>
              );
            })
          ) : (
            <p className="px-5 py-3 text-ui text-muted-foreground">{t('volume.noRulesYetARule')}</p>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted/50 text-muted-foreground">
              <CloudIcon aria-hidden="true" className="size-4" />
            </span>
            <span className="min-w-0 flex-1 basis-56 text-ui wrap-anywhere text-muted-foreground">
              {s.s3
                ? t('volume.s3BucketVAtHostof', {
                    bucket: s.s3.bucket,
                    v: s.s3.prefix ? `/${s.s3.prefix}` : '',
                    hostOf: hostOf(s.s3.endpoint) || 'AWS',
                  })
                : t('volume.s3NotSetUp')}{' '}
              {s.dir ? t('volume.thisServerSFolderDir', { dir: s.dir }) : ''}
            </span>
            {canWrite ? (
              // data-card-actions: the quiet button's padding hangs outside the text edges, so its word ends where the
              // head's Add rule ends, and starts at the text edge when it wraps under the line
              <span data-card-actions="" className="flex">
                <Button variant="ghost" size="sm" onClick={() => setS3Open(true)}>
                  {s.s3 ? t('volume.changeS3') : t('volume.setUpS3')}
                </Button>
              </span>
            ) : null}
          </div>
        </>
      )}
      <RuleDialog
        edit={editing}
        names={names}
        s3={!!s?.s3}
        onClose={() => setEditing(null)}
        // somebody else changed or removed it meanwhile: that is said, and the save after it is this person's answer (a
        // rule that was removed comes back with it)
        onSave={async (rule) => {
          const seen = told.current?.edit === editing ? told.current?.now : editing?.seen;
          try {
            await saveRules(
              (rules) => (rules.some((x) => x.id === rule.id) ? rules.map((x) => (x.id === rule.id ? rule : x)) : [...rules, rule]),
              seen,
            );
          } catch (e) {
            if (e instanceof ApiError && e.status === 409) {
              const { rules } = await read('GetVolumeBackupSettings', { server: server.id });
              told.current = { edit: editing, now: rules.find((x) => x.id === rule.id) };
            }
            throw e;
          }
        }}
      />
      <S3Dialog open={s3Open} server={server.id} current={s?.s3 ?? null} onClose={() => setS3Open(false)} onSaved={settings.refetch} />
      <Asking />
    </FormSection>
  );
}

/** A switch with its words beside it. */

/** A whole number from 0, with its unit after it. */
function Count(p: { label: string; description: string; aria: string; value: number; onChange: (v: number) => void; unit: string }) {
  return (
    <Field>
      <FieldLabel>{p.label}</FieldLabel>
      <span className="flex items-center gap-2">
        <NumberField
          locale={locale()}
          value={p.value}
          onValueChange={(v) => p.onChange(v ?? 0)}
          min={0}
          max={10000}
          className="w-40"
          aria-label={p.aria}
        >
          <NumberFieldGroup>
            <NumberFieldDecrement />
            <NumberFieldInput aria-label={p.aria} />
            <NumberFieldIncrement />
          </NumberFieldGroup>
        </NumberField>
        <span className="text-ui text-muted-foreground">{p.unit}</span>
      </span>
      <FieldDescription>{p.description}</FieldDescription>
    </Field>
  );
}

function RuleDialog(p: {
  edit: { rule: Rule } | null;
  names: string[];
  s3: boolean;
  onClose: () => void;
  onSave: (r: Rule) => Promise<void>;
}) {
  const [r, setR] = useState<Rule>(blank);
  const [err, setErr] = useState('');
  const work = useWork();
  // each opening starts from the rule it opened with
  const [was, setWas] = useState(p.edit);
  if (was !== p.edit) {
    setWas(p.edit);
    if (p.edit) {
      setR({ ...p.edit.rule });
      setErr('');
    }
  }
  const set = <K extends keyof Rule>(k: K, v: Rule[K]) => setR((x) => ({ ...x, [k]: v }));
  const covers = ruleVolumes(r, p.names);
  const wrong = ruleProblem(r as Partial<VolumeBackupRule>);
  const problem = wrong
    ? tk(wrong.code, wrong.params)
    : r.schedule.trim()
      ? unreadWords(nextRuns(r.schedule_format, r.schedule.trim(), zoneOf(), 1))
      : undefined;
  const save = async () => {
    setErr('');
    if (problem) return setErr(problem);
    if (!p.edit || work.working) return;
    const res = await work.run(() => p.onSave(r));
    if (res.ok) p.onClose();
    else setErr(errorText(res.error));
  };
  return (
    <Dialog open={!!p.edit} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{p.edit?.rule.id ? t('volume.editBackupRule') : t('volume.newBackupRule')}</DialogTitle>
          <DialogDescription>{t('volume.whichVolumesWhenHowMany')}</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field>
            <FieldLabel>{t('volume.volumes')}</FieldLabel>
            <Input
              value={r.volumes}
              onValueChange={(v) => set('volumes', String(v))}
              placeholder={t('volume.pgDataApp')}
              className="font-mono"
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
            />
            <FieldDescription>{t('volume.namesWildcardsAppOrA')}</FieldDescription>
            {r.volumes.trim() ? (
              <FieldDescription className="text-foreground">
                {covers.length ? t('volume.takesJoinNow', { join: covers.join(', ') }) : t('volume.takesNoVolumeOnThis')}
              </FieldDescription>
            ) : null}
          </Field>
          <ScheduleField
            format={r.schedule_format as 'English' | 'Cron'}
            onFormat={(f) => set('schedule_format', f)}
            value={r.schedule}
            onInput={(v) => set('schedule', v)}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <Count
              label={t('volume.keepTheLast')}
              description={t('volume.copiesOfEachVolume0')}
              aria={t('volume.keepTheLast')}
              value={r.keep_last}
              onChange={(v) => set('keep_last', v)}
              unit={t('volume.copies')}
            />
            <Count
              label={t('volume.andAnyYoungerThan')}
              description={t('volume.eepsNoAgeA')}
              aria={t('volume.keepTheCopiesYoungerThan')}
              value={r.keep_days}
              onChange={(v) => set('keep_days', v)}
              unit={t('volume.days')}
            />
          </div>
          <Choice label={t('volume.where')}>
            <SegmentedControl
              size="sm"
              aria-label={t('volume.whereTheBackupsGo')}
              value={r.destination}
              onValueChange={(v) => set('destination', v as 'local' | 's3')}
            >
              <SegmentedControlItem value="local">{t('volume.thisServerSFolder')}</SegmentedControlItem>
              <SegmentedControlItem value="s3" disabled={!p.s3}>
                S3
              </SegmentedControlItem>
            </SegmentedControl>
            {/* S3 waits until it is set up: why, under the choice */}
            {p.s3 ? null : <p className="text-meta text-muted-foreground">{t('volume.s3IsNotSetUp')}</p>}
          </Choice>
          <div className="grid gap-3 rounded-lg border border-border p-3">
            <SwitchLine
              label={t('volume.stopTheContainersThatUse2')}
              description={t('volume.liveLine')}
              checked={r.stop_containers}
              onChange={(v) => set('stop_containers', v)}
            />
            <SwitchLine
              label={t('volume.on')}
              description={t('volume.anOffRuleKeepsIts')}
              checked={r.enabled}
              onChange={(v) => set('enabled', v)}
            />
          </div>
          {err ? (
            <p role="alert" className="text-ui text-destructive-text">
              {err}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={p.onClose}>
              {t('volume.cancel')}
            </Button>
            <Button type="submit" working={work.working} seal={work.seal}>
              {t('volume.saveRule')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface S3Form {
  endpoint: string;
  bucket: string;
  region: string;
  prefix: string;
  access_key_id: string;
  secret_access_key: string;
  allow_http: boolean;
}

function S3Dialog(p: { open: boolean; server: string; current: S3; onClose: () => void; onSaved: () => void }) {
  const fresh = (c: S3): S3Form => ({
    endpoint: c?.endpoint ?? '',
    bucket: c?.bucket ?? '',
    region: c?.region ?? '',
    prefix: c?.prefix ?? 'vigil/',
    access_key_id: '',
    secret_access_key: '',
    allow_http: !!c?.allow_http,
  });
  const [f, setF] = useState<S3Form>(() => fresh(p.current));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // opened: the saved settings (never the keys: those are typed again to change them)
  const [was, setWas] = useState(p.open);
  if (was !== p.open) {
    setWas(p.open);
    if (p.open) {
      setF(fresh(p.current));
      setErr('');
    }
  }
  const set = <K extends keyof S3Form>(k: K, v: S3Form[K]) => setF((x) => ({ ...x, [k]: v }));
  // a new endpoint or bucket: the saved keys do not go with it (Core refuses the save without new ones)
  const moved =
    !!p.current && (f.endpoint.trim().replace(/\/+$/, '') !== (p.current.endpoint ?? '') || f.bucket.trim() !== p.current.bucket);
  const save = async (remove = false) => {
    if (busy) return;
    setErr('');
    setBusy(true);
    try {
      await write('UpdateVolumeBackupSettings', { server: p.server, s3: remove ? null : f });
      if (remove) toast.success(t('volume.s3Removed'), { description: t('volume.backupsAlreadyInS3Stay') });
      else toast.success(t('volume.s3Saved'), { description: t('volume.bucketBucket', { bucket: f.bucket }) });
      p.onSaved();
      p.onClose();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const text = (
    k: 'endpoint' | 'bucket' | 'region' | 'prefix' | 'access_key_id',
    label: string,
    o: { placeholder?: string; description?: string } = {},
  ) => (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <Input
        value={f[k]}
        onValueChange={(v) => set(k, String(v))}
        placeholder={o.placeholder}
        className="font-mono"
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
      />
      {o.description ? <FieldDescription>{o.description}</FieldDescription> : null}
    </Field>
  );
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('volume.s3ForVolumeBackups')}</DialogTitle>
          <DialogDescription>{t('volume.anyS3CompatibleStoreAws')}</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (f.bucket) void save();
          }}
        >
          {text('endpoint', t('volume.endpoint'), {
            placeholder: 'https://s3.eu-west-1.amazonaws.com',
            description: t('volume.leaveEmptyForAwsIn'),
          })}
          {text('bucket', t('volume.bucket'), { placeholder: t('volume.backups2') })}
          {text('region', t('volume.region'), { placeholder: 'us-east-1' })}
          {text('prefix', t('volume.prefix'), { placeholder: 'vigil/', description: t('volume.backupsGoUnderVolumes') })}
          {/* saved keys stay with the endpoint and bucket they were entered for */}
          {text('access_key_id', t('volume.accessKeyId'), {
            placeholder: p.current && !moved ? t('volume.savedEnterNewKeysTo') : '',
            description: moved ? t('volume.aNewEndpointOrBucket') : undefined,
          })}
          <Field>
            <FieldLabel>{t('volume.secretAccessKey')}</FieldLabel>
            <Input
              type="password"
              value={f.secret_access_key}
              onValueChange={(v) => set('secret_access_key', String(v))}
              placeholder={p.current && !moved ? t('volume.saved') : ''}
              autoComplete="off"
            />
          </Field>
          <div className="grid gap-3 rounded-lg border border-border p-3">
            <SwitchLine
              label={t('volume.allowPlainHttp')}
              description={t('volume.onlyForAnS3On')}
              checked={f.allow_http}
              onChange={(v) => set('allow_http', v)}
            />
          </div>
          {err ? (
            <p role="alert" className="text-ui text-destructive-text">
              {err}
            </p>
          ) : null}
          <DialogFooter>
            {p.current ? (
              <Button type="button" variant="ghost" className="sm:me-auto" onClick={() => void save(true)}>
                {t('volume.removeS3')}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" onClick={p.onClose}>
              {t('volume.cancel')}
            </Button>
            <Why why={f.bucket ? undefined : t('volume.nameTheBucket')}>
              <Button type="submit" working={busy}>
                {busy ? t('volume.saving') : t('volume.saveS3')}
              </Button>
            </Why>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
