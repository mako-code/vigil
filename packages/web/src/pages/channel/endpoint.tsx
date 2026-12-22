/**
 * A channel's Endpoint tab: where its alerts go (the kind, then that kind's few fields from the table in fields.ts),
 * whether it sends, and the language its alerts are written in. A webhook's body template is checked as it is typed. A
 * credential (a token, a password, the signing secret, and an address that carries the token) comes masked to an
 * admin without a reveal grant once a secrets password is set: the eye in the field asks for it. A Browser channel's
 * browsers are listed here, with Turn on for this one.
 */
import { Token } from '../../components/app-parts';
import { ALERT_TEMPLATE_FIELDS, renderAlertTemplate } from '@vigil/shared';
import { LOCALE_NAMES } from '@vigil/shared/i18n/locales';
import { Button } from '@/etro/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { PencilIcon } from '@/etro/ui/icons';
import { A } from '../../lib/router';
import { useCanChange } from '../../lib/access';
import { ALERTER_KINDS, kindOf } from '../../lib/alerter-kinds';
import { BoolRow, FormRow, FormSection, NumberRow, SelectRow, TextRow, type Draft } from '../../components/ConfigForm';
import { CodeEditor } from '../../components/CodeEditor';
import { SecretsUnlock, useSecretReveal } from '../../components/SecretsLock';
import { BrowserPush } from '../../components/BrowserPush';
import { channelIcon } from './kinds';
import { FIELDS, type FieldSpec, type Kind } from './fields';
import { LOCALES, Msg, t } from '../../i18n';

type EndpointDraft = { draft: Record<string, any>; set: (k: any, v: any) => void };

/** A field of the endpoint; a credential (and an address that came masked) with its eye. */
function ChannelField({ d, f }: { d: EndpointDraft; f: FieldSpec }) {
  const r = useSecretReveal(d.draft[f.k]);
  // an address is shown as text: its eye is there only while it came masked
  const reveal = f.secret ? r : f.k === 'url' && r.masked ? r : undefined;
  return (
    <>
      <TextRow
        d={d}
        k={f.k}
        label={f.label()}
        line={f.line?.()}
        placeholder={f.placeholder?.()}
        mono={f.mono}
        type={f.secret && !reveal ? 'password' : 'text'}
        reveal={reveal}
      />
      {f.secret || f.k === 'url' ? <SecretsUnlock /> : null}
    </>
  );
}

const TEMPLATE_START = `{
  "text": "{{level}}: {{title}}",
  "details": "{{message}}",
  "resolved": {{resolved}},
  "link": "{{link}}"
}`;
const TEMPLATE_WORDS: Record<string, () => string> = {
  id: () => t('alerter.theAlertsId'),
  delivery: () => t('alerter.theSameOnEveryTry'),
  type: () => t('alerter.theAlertType'),
  level: () => t('alerter.criticalWarningOrOk'),
  resolved: () => t('alerter.trueOrFalse'),
  title: () => t('alerter.oneLine'),
  message: () => t('alerter.theTitleAndWhatFollows'),
  target_type: () => t('alerter.serverApp'),
  target_name: () => t('alerter.itsName'),
  server: () => t('alerter.whereItRuns'),
  time: () => 'ISO 8601',
  link: () => t('alerter.itsPageInVigil'),
};
/** what a body template comes to with an alert full of awkward characters: its first problem, or nothing */
const templateProblem = (value: string) => {
  if (!value.trim()) return undefined;
  const awkward = 'a "quote", a back\\slash, a {{type}} and a new\nline';
  const sample = Object.fromEntries(ALERT_TEMPLATE_FIELDS.map((f) => [f, f === 'resolved' ? false : awkward])) as Record<
    (typeof ALERT_TEMPLATE_FIELDS)[number],
    string | boolean
  >;
  return renderAlertTemplate(value, sample).problems[0];
};

/**
 * A webhook's body template: JSON with {{field}} placeholders, each value JSON-escaped where it sits. Checked here as it
 * is typed, and again by Core when it is saved.
 */
export function BodyTemplateField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const canChange = useCanChange();
  const problem = templateProblem(value);
  return (
    <FormRow label={t('alerter.bodyTemplate')} description={t('alerter.emptySendsTheAlertAs')} layout="stack">
      <div className="grid w-full min-w-0 gap-2">
        <CodeEditor
          label={t('alerter.bodyTemplate')}
          lang="json"
          value={value}
          onChange={onChange}
          readOnly={!canChange}
          minHeight={120}
          placeholder={TEMPLATE_START}
        />
        {problem ? (
          <p role="alert" className="text-ui text-destructive-text">
            {problem}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-meta text-muted-foreground">
          {(ALERT_TEMPLATE_FIELDS as readonly string[]).map((f) => (
            <span key={f}>
              <code className="font-mono text-foreground">{`{{${f}}}`}</code> {TEMPLATE_WORDS[f]?.()}
            </span>
          ))}
        </div>
        {!value.trim() && canChange ? (
          <div>
            <Button variant="ghost" size="xs" onClick={() => onChange(TEMPLATE_START)}>
              <PencilIcon aria-hidden="true" />
              {t('alerter.startFromAnExample')}
            </Button>
          </div>
        ) : null}
      </div>
    </FormRow>
  );
}

/** "Every field takes a variable…": how to keep a credential out of the channel's settings */
export function VariablesNote() {
  return (
    <p className="text-ui text-muted-foreground">
      <Msg
        k="alerter.everyFieldTakesVariableKeep2"
        values={{
          code: (inner) => <Token className="text-foreground">{inner}</Token>,
          link: (inner) => (
            <A href="/secrets" className="text-mark hover:underline">
              {inner}
            </A>
          ),
        }}
      />
    </p>
  );
}

/** The kind, as a select of every kind with its line (the flow shows them as cards; here it is chosen once). */
function KindRow({ d }: { d: Draft }) {
  const canChange = useCanChange();
  const type = (d.draft.endpoint?.type ?? 'Custom') as Kind;
  const K = channelIcon(type);
  const setType = (v: Kind) => d.set('endpoint', { ...(d.draft.endpoint ?? {}), type: v, params: d.draft.endpoint?.params ?? {} });
  return (
    <FormRow label={t('alerter.endpoint')} description={kindOf(type).line}>
      <Select<Kind> value={type} onValueChange={(v) => v !== null && setType(v)} disabled={!canChange}>
        <SelectTrigger aria-label={t('alerter.endpoint')} className="w-full">
          <SelectValue>
            {() => (
              <span className="inline-flex items-center gap-2">
                <K aria-hidden="true" className="size-4 text-muted-foreground" />
                {kindOf(type).title}
              </span>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {ALERTER_KINDS.map((k) => {
            const I = channelIcon(k.value);
            return (
              <SelectItem key={k.value} value={k.value}>
                <span className="flex items-start gap-2.5 py-0.5">
                  <I aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <span className="grid gap-0.5">
                    <span>{k.title}</span>
                    <span className="text-meta text-muted-foreground">{k.line}</span>
                  </span>
                </span>
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
    </FormRow>
  );
}

export function EndpointTab({ d, id, savedType }: { d: Draft; id: string; savedType?: string }) {
  const type = (d.draft.endpoint?.type ?? 'Custom') as Kind;
  // the endpoint's params, for the field rows
  const ep: EndpointDraft = {
    draft: d.draft.endpoint?.params ?? {},
    set: (k: string, v: unknown) =>
      d.set('endpoint', { ...(d.draft.endpoint ?? {}), type, params: { ...(d.draft.endpoint?.params ?? {}), [k]: v } }),
  };
  return (
    <div className="grid gap-5">
      <FormSection title={t('alerter.whereAlertsGo2')}>
        <KindRow d={d} />
      </FormSection>
      <FormSection title={t('alerter.titleSettings', { title: kindOf(type).title })}>
        {type === 'Browser' ? <p className="px-5 py-3 text-ui text-muted-foreground">{t('alerter.eachAlertItTakesArrives2')}</p> : null}
        {FIELDS[type].map((f) => (
          <ChannelField key={`${type}:${f.k}`} d={ep} f={f} />
        ))}
        {type === 'Email' ? (
          <>
            <NumberRow d={ep} k="smtp_port" label={t('alerter.port')} min={1} max={65535} />
            <BoolRow d={ep} k="smtp_tls" label={t('alerter.useTls')} line={t('alerter.port465SpeaksTlsFrom2')} />
          </>
        ) : null}
        {type === 'Custom' ? <BodyTemplateField value={ep.draft.body_template ?? ''} onChange={(v) => ep.set('body_template', v)} /> : null}
        <BoolRow d={d} k="enabled" label={t('alerter.sendAlerts')} line={t('alerter.offKeepsTheNotificationChannelAnd')} />
        <SelectRow
          d={d}
          k="language"
          label={t('alerter.language')}
          line={t('alerter.languageLine')}
          options={[{ value: '', label: t('alerter.languageCore') }, ...LOCALES.map((l) => ({ value: l, label: LOCALE_NAMES[l] }))]}
        />
        {type !== 'Browser' ? (
          <div className="px-5 py-3">
            <VariablesNote />
          </div>
        ) : null}
      </FormSection>
      {type === 'Browser' ? <BrowserPush alerter={id} saved={savedType === 'Browser'} /> : null}
    </div>
  );
}
