/**
 * A new notification channel (/alerts/channels/new, `?kind=` chooses where): where alerts go (twelve kinds, each with
 * its own mark), that kind's address or token with plain help and checks as it is typed, a test sent from here with the
 * answer inline (before anything is saved), which alerts it gets (levels, types, resources), and its name. Save makes
 * it, and it becomes its page. Built on the creation flows' kit (components/NewFlow.tsx): the steps fold as they are
 * done, "The new notification channel" stands beside them.
 */
import { useMemo, useState } from 'react';
import { slugify } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Switch } from '@/etro/ui/switch';
import { Label } from '@/etro/ui/label';
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  NumberFieldScrubLabel,
} from '@/etro/ui/number-field';
import { AlertCircleIcon, BellOffIcon, BellRingIcon, CheckIcon, FilterIcon, KeyRoundIcon, SendIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { write, ApiError } from '../lib/api';
import { store } from '../lib/store';
import { useQuery } from '../lib/router';
import { list } from '../lib/format';
import { pushBlocked } from '../lib/pwa';
import { ALERTER_KINDS, kindOf } from '../lib/alerter-kinds';
import { ALERT_GROUPS, ALERT_WORDS } from '../lib/alert-words';
import { TextField } from '../components/ConfigForm';
import {
  FlowMore,
  FlowGate,
  FlowPage,
  FlowResult,
  FlowSteps,
  NameField,
  Summary,
  Tiles,
  useFlowRun,
  useName,
  type Need,
  type SummaryRow,
} from '../components/NewFlow';
import { BodyTemplateField, VariablesNote } from './channel/endpoint';
import { OFFERED, PickChips, ResourcePick } from './channel/filters';
import { blank, FIELD_NEED, FIELDS, LEVELS, problemsOf, type FieldSpec, type Kind, type Params } from './channel/fields';
import { channelIcon } from './channel/kinds';
import { locale, lower, Msg, t } from '../i18n';

const randomSecret = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
const STEPS = ['kind', 'settings', 'filters', 'name'] as const;

/** where it sends, short and without its secrets: a host, a chat, an address */
function destination(kind: Kind, p: Params): string {
  const host = (u: string) => {
    try {
      return new URL(u.trim()).host;
    } catch {
      return '';
    }
  };
  if (kind === 'Browser') return t('alerter.theBrowsersYouTurnIt');
  if (kind === 'Email') return p.email.trim() || '…';
  if (kind === 'Telegram') return p.chat_id.trim() ? `chat ${p.chat_id.trim()}` : '…'; // i18n-ignore: Telegram's word
  if (kind === 'Pushover') return p.chat_id.trim() ? t('alerter.yourPushoverDevices') : '…';
  if (kind === 'Matrix') return p.chat_id.trim() || host(p.url) || '…';
  if (kind === 'Ntfy') {
    try {
      const u = new URL(p.url.trim());
      return `${u.host}${u.pathname}`;
    } catch {
      return '…';
    }
  }
  return host(p.url) || '…';
}

type Answer = { ok: boolean; message: string; ms: number; status?: number; sig: string };

export function NotificationChannelNew() {
  return (
    <FlowGate type="NotificationChannel" page={{ title: t('alerter.newNotificationChannel'), sub: t('alerter.whereAlertsGoAndWhich') }}>
      <ChannelFlow />
    </FlowGate>
  );
}

function ChannelFlow() {
  const asked = useQuery().get('kind') as Kind | null;
  /** the kind the flow opens on: the one `?kind=` asks for when it is one, else Slack */
  const first: Kind = asked && ALERTER_KINDS.some((k) => k.value === asked) ? asked : 'Slack';
  const [kind, setKind] = useState<Kind>(first);
  const [params, setParams] = useState<Params>(blank);
  const set = <K extends keyof Params>(k: K, v: Params[K]) => setParams((p) => ({ ...p, [k]: v }));
  const problems = useMemo(() => problemsOf(kind, params), [kind, params]);
  const firstError = (Object.keys(problems) as (keyof Params)[]).find((f) => problems[f]?.level === 'error');
  const blocking = firstError ? problems[firstError]!.text : undefined;
  /** a problem is said under its field once something was typed in it */
  const shown = (k: keyof Params) => (String(params[k]).trim() ? problems[k] : undefined);
  /** something was typed: only then does the summary call a missing field out */
  const typed = (['url', 'token', 'chat_id', 'email', 'smtp_host', 'smtp_from'] as const).some((k) => params[k].trim());

  // which alerts it gets
  const [levels, setLevels] = useState<string[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [only, setOnly] = useState<string[]>([]);
  const setGroup = (g: { types: string[] }, picked: string[]) => setTypes((ts) => [...ts.filter((it) => !g.types.includes(it)), ...picked]);
  const filterWords = [
    levels.length ? list(levels.map((l) => lower(LEVELS.find((x) => x.value === l)!.label()))) : t('alerter.everyLevel2'),
    types.length ? t('alerter.typescountOfOfferedTypes', { typesCount: types.length, offered: OFFERED }) : t('alerter.everyType2'),
    only.length ? t('count.resource', { n: only.length }) : t('alerter.everyResource2'),
  ].join(' · ');

  const k = kindOf(kind);
  const n = useName('NotificationChannel', slugify(t('alerter.titleAlerts', { title: k.title })));
  const [enabled, setEnabled] = useState(true);
  const [step, setStep] = useState(0);
  const run = useFlowRun('NotificationChannel');

  // the test: sent from here, before anything is saved; it holds while the settings are the ones tested
  const endpoint = { type: kind, params };
  const sig = JSON.stringify(endpoint);
  const [answer, setAnswer] = useState<Answer>();
  const [testing, setTesting] = useState(false);
  const [slow, setSlow] = useState(false);
  const fresh = answer?.sig === sig;
  const test = async () => {
    if (blocking || testing) return;
    setTesting(true);
    setSlow(false);
    const it = setTimeout(() => setSlow(true), 1600);
    let r: Omit<Answer, 'sig'>;
    try {
      r = await write('TestNotificationEndpoint', { endpoint, name: n.final });
    } catch (e) {
      r = { ok: false, ms: 0, message: e instanceof ApiError ? e.message : String(e) };
    } finally {
      clearTimeout(it);
      setSlow(false);
      setTesting(false);
    }
    setAnswer({ ...r, sig });
  };

  const create = async () => {
    const a = await write('CreateNotificationChannel', {
      name: n.final,
      config: {
        enabled,
        endpoint,
        alert_types: types,
        alert_levels: levels as ('Ok' | 'Warning' | 'Critical')[],
        resources: only.map((x) => ({ type: x.split(':')[0] as never, id: x.split(':')[1] })),
      },
    });
    n.setMade(a.id);
    await store.refreshType('NotificationChannel');
    return { id: a.id, name: n.final };
  };

  const field = (f: FieldSpec) => {
    const p = shown(f.k);
    return (
      <div key={`${kind}:${f.k}`} className="grid gap-1.5">
        <Label htmlFor={`nc-${f.k}`}>{f.label()}</Label>
        <TextField
          id={`nc-${f.k}`}
          value={String(params[f.k] ?? '')}
          onInput={(v) => set(f.k, v)}
          placeholder={f.placeholder?.()}
          type={f.secret ? 'password' : 'text'}
          mono={f.mono}
          invalid={p?.level === 'error'}
        />
        {p ? (
          <p
            role={p.level === 'error' ? 'alert' : undefined}
            className={cn('text-ui', p.level === 'error' ? 'text-destructive-text' : 'text-warning-text')}
          >
            {p.text}
          </p>
        ) : f.flowLine || f.line ? (
          <p className="text-ui text-muted-foreground">{(f.flowLine ?? f.line)!()}</p>
        ) : null}
      </div>
    );
  };

  const settings = (
    <div className="grid gap-4">
      {kind === 'Browser' ? (
        <>
          <p className="text-ui text-muted-foreground">
            <Msg k="alerter.eachAlertItTakesArrives" values={{ b: (inner) => <b className="text-foreground">{inner}</b> }} />
          </p>
          {pushBlocked() ? (
            <p data-push-blocked="" className="text-ui text-warning-text">
              {pushBlocked()}
            </p>
          ) : null}
        </>
      ) : null}
      {FIELDS[kind].map((f) =>
        kind === 'Custom' && f.k === 'secret' ? (
          <div key="secret" className="flex items-end gap-2">
            <div className="min-w-0 flex-1">{field(f)}</div>
            <Button variant="ghost" className="mb-6" onClick={() => set('secret', randomSecret())}>
              <KeyRoundIcon aria-hidden="true" />
              {t('alerter.makeOne')}
            </Button>
          </div>
        ) : (
          field(f)
        ),
      )}
      {kind === 'Email' ? (
        <div className="flex flex-wrap items-center gap-6">
          <NumberField
            value={params.smtp_port}
            min={1}
            max={65535}
            locale={locale()}
            format={{ useGrouping: false }}
            onValueChange={(v: number | null) => set('smtp_port', v ?? 587)}
          >
            <NumberFieldScrubLabel>{t('alerter.port')}</NumberFieldScrubLabel>
            <NumberFieldGroup className="w-36">
              <NumberFieldDecrement />
              <NumberFieldInput />
              <NumberFieldIncrement />
            </NumberFieldGroup>
          </NumberField>
          <label className="inline-flex items-center gap-2 text-ui">
            <Switch checked={params.smtp_tls} onCheckedChange={(v: boolean) => set('smtp_tls', v)} />
            {t('alerter.useTls')}
          </label>
          <p className="basis-full text-ui text-muted-foreground">{t('alerter.port465SpeaksTlsFrom')}</p>
        </div>
      ) : null}
      {kind === 'Custom' ? (
        <div className="rounded-lg border border-border">
          <BodyTemplateField value={params.body_template} onChange={(v) => set('body_template', v)} />
        </div>
      ) : null}
      {kind !== 'Browser' ? (
        <>
          <VariablesNote />
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="outline"
              working={testing}
              seal={answer && fresh ? (answer.ok ? 'done' : 'failed') : null}
              aria-disabled={!!blocking || undefined}
              title={blocking}
              onClick={() => void test()}
            >
              <SendIcon aria-hidden="true" />
              {testing ? t('alerter.sendingATest') : answer && fresh && answer.ok ? t('alerter.theTestArrived') : t('alerter.sendATest')}
            </Button>
            <span className="text-ui text-muted-foreground">
              {slow ? t('alerter.noAnswerYetACustom') : blocking ? t('alerter.fillInTheSettingsTo') : t('alerter.aTestAlertSentNow')}
            </span>
          </div>
        </>
      ) : null}
      {answer ? (
        <div
          role="status"
          data-ok={answer.ok}
          className={cn(
            'flex items-start gap-2 rounded-lg border px-3 py-2 text-ui',
            answer.ok ? 'border-border' : 'border-destructive/40 bg-destructive/5',
          )}
        >
          {answer.ok ? (
            <CheckIcon aria-hidden="true" className="mt-0.5 size-4 text-success-text" />
          ) : (
            <AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 text-destructive-text" />
          )}
          <div className="grid min-w-0 gap-1">
            <b className="font-medium">
              {answer.ok
                ? t('alerter.itArrivedVInMs', { v: answer.status ? ` (${answer.status})` : '', ms: answer.ms })
                : t('alerter.itDidNotArrive2')}
            </b>
            {!answer.ok ? <pre className="font-mono text-meta whitespace-pre-wrap text-muted-foreground">{answer.message}</pre> : null}
            {!fresh ? <span className="text-muted-foreground">{t('alerter.theSettingsChangedSinceSend')}</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );

  const filters = (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <div className="flex items-baseline gap-2">
          <b className="text-ui font-medium">{t('alerter.levels')}</b>
          <span className="text-ui text-muted-foreground">
            {levels.length ? t('alerter.levelscountOf3', { levelsCount: levels.length }) : t('alerter.everyLevel')}
          </span>
        </div>
        <PickChips
          label={t('alerter.levels')}
          options={LEVELS.map((l) => ({ value: l.value, label: l.label() }))}
          value={levels}
          onChange={setLevels}
        />
        <span className="text-meta text-muted-foreground">{t('alerter.anAlertThatResolvesIs')}</span>
      </div>
      {/* which types and which resources: every one unless chosen, each one press away (open once chosen) */}
      <FlowMore
        title={t('alerter.types')}
        line={types.length ? t('alerter.typescountOfOffered', { typesCount: types.length, offered: OFFERED }) : t('alerter.everyType')}
        defaultOpen={types.length > 0}
      >
        <div className="grid gap-3">
          {types.length ? (
            <div>
              <Button variant="ghost" size="xs" onClick={() => setTypes([])}>
                {t('alerter.sendEveryType')}
              </Button>
            </div>
          ) : null}
          {ALERT_GROUPS.map((g) => (
            <div key={g.label} className="grid gap-1.5">
              <span className="text-meta text-muted-foreground">{g.label}</span>
              <PickChips
                label={g.label}
                options={g.types.map((it) => ({ value: it, label: ALERT_WORDS[it] ?? it }))}
                value={types.filter((it) => g.types.includes(it))}
                onChange={(v) => setGroup(g, v)}
              />
            </div>
          ))}
        </div>
      </FlowMore>
      <FlowMore
        title={t('alerter.resources')}
        line={only.length ? t('alerter.onlyOnlycount', { onlyCount: only.length }) : t('alerter.everyResource')}
        defaultOpen={only.length > 0}
      >
        <ResourcePick label={t('alerter.onlyTheseResources')} placeholder={t('alerter.everyResource')} value={only} onChange={setOnly} />
      </FlowMore>
    </div>
  );

  const name = (
    <div className="grid gap-4">
      <NameField n={n} alone />
      <label className="inline-flex items-start gap-3 text-ui">
        <Switch checked={enabled} onCheckedChange={setEnabled} />
        <span className="grid gap-0.5">
          <span className="font-medium">{t('alerter.sendAlerts')}</span>
          <span className="text-muted-foreground">{t('alerter.offKeepsItAndIts')}</span>
        </span>
      </label>
      {kind !== 'Browser' && (!answer || !fresh || !answer.ok) ? (
        <p className="text-ui text-warning-text">
          {!answer ? t('alerter.noTestWasSentYou') : !fresh ? t('alerter.theSettingsChangedAfterThe') : t('alerter.theLastTestDidNot')}
        </p>
      ) : null}
    </div>
  );

  // ---------------------------------------------------------------- "The new notification channel"
  const needs: Need[] = [];
  // in a few words: the sentence is its field's
  if (blocking)
    needs.push({ key: 'settings', what: (firstError && FIELD_NEED[firstError]?.()) || t('alerter.itsSettings'), step: 'settings' });
  if (n.problem) needs.push({ key: 'name', what: n.need, step: 'name' });
  const rows: SummaryRow[] = [
    {
      key: 'kind',
      label: t('alerter.sendsTo'),
      value: `${k.title} · ${destination(kind, params)}`,
      step: 'settings',
      icon: channelIcon(kind),
      warn: !!blocking && typed,
    },
    {
      key: 'test',
      label: t('alerter.test'),
      value:
        kind === 'Browser'
          ? t('alerter.fromItsPageOnceA')
          : !answer
            ? t('alerter.notSentYet')
            : !fresh
              ? t('alerter.theSettingsChangedSinceThe')
              : answer.ok
                ? t('alerter.arrivedInMsMs', { ms: answer.ms })
                : t('alerter.didNotArrive'),
      step: 'settings',
      icon: kind === 'Browser' ? BellRingIcon : answer && fresh && answer.ok ? CheckIcon : AlertCircleIcon,
      warn: !!answer && fresh && !answer.ok,
    },
    { key: 'gets', label: t('alerter.gets'), value: filterWords, step: 'filters', icon: FilterIcon },
    {
      key: 'on',
      label: t('alerter.onceItIsSaved'),
      value: enabled ? t('alerter.sendsAlertsAtOnce') : t('alerter.keptAndSendsNothingUntil'),
      step: 'name',
      icon: enabled ? BellRingIcon : BellOffIcon,
    },
  ];
  const entered = typed || kind !== first || levels.length > 0 || types.length > 0 || only.length > 0 || !!n.name;

  return (
    <FlowPage
      type="NotificationChannel"
      title={t('alerter.newNotificationChannel')}
      sub={t('alerter.whereAlertsGoAndWhich')}
      phase={run.phase}
      dirty={entered && run.phase === 'form'}
      side={
        <Summary
          type="NotificationChannel"
          icon={channelIcon(kind)}
          name={n.final}
          sub={t('alerter.alerterTitle', { title: k.title })}
          flow={run}
          rows={rows}
          needs={needs}
          goStep={(s) => setStep(Math.max(0, STEPS.indexOf(s as (typeof STEPS)[number])))}
        />
      }
    >
      {run.phase === 'form' ? (
        <FlowSteps
          label={t('alerter.newNotificationChannel')}
          step={step}
          onStep={setStep}
          finish={t('alerter.save')}
          onFinish={async () => {
            await run.work(create);
            run.open();
          }}
          steps={[
            {
              id: 'kind',
              title: t('alerter.where'),
              ask: t('alerter.whereAlertsGo'),
              done: k.title,
              body: (
                <Tiles<Kind>
                  label={t('alerter.whereAlertsGo2')}
                  value={kind}
                  onChange={(v) => {
                    setKind(v);
                    setAnswer(undefined);
                  }}
                  options={ALERTER_KINDS.map((x) => ({ value: x.value, title: x.title, line: x.line, icon: channelIcon(x.value) }))}
                  min={240}
                />
              ),
            },
            {
              id: 'settings',
              title: t('alerter.titleSettings', { title: k.title }),
              ask: kind === 'Browser' ? t('alerter.nothingToFillInThe') : t('alerter.checkedAsYouTypeSend'),
              done: destination(kind, params),
              body: settings,
              why: blocking,
            },
            {
              id: 'filters',
              title: t('alerter.whichAlerts'),
              ask: t('alerter.nothingChosenSendsEverythingTests'),
              done: filterWords,
              body: filters,
            },
            {
              id: 'name',
              title: t('alerter.name'),
              ask: t('alerter.whatVigilCallsItNothing'),
              done: n.final,
              body: name,
              why: n.problem,
              whyShown: !!n.name.trim(),
            },
          ]}
        />
      ) : (
        <FlowResult
          type="NotificationChannel"
          icon={channelIcon(kind)}
          id={run.made?.id}
          head={run.head}
          title={n.final}
          state={run.phase === 'failed' ? 'failed' : run.made ? 'done' : 'working'}
          line={
            run.phase === 'failed'
              ? run.error
              : run.made
                ? t('alerter.savedOpeningTheNotificationChannel')
                : t('alerter.savingTheNotificationChannel')
          }
        />
      )}
    </FlowPage>
  );
}
