/**
 * The audit log's Forwarding tab: the sinks events are sent to (syslog over TLS, a signed webhook) with how far each is
 * behind (read again every 10 seconds), how forwarding works, and the chain: how many events, how long they are kept,
 * the last signed anchor, Core's public key, and Verify chain beside its verdict.
 *
 * An auditor reads and verifies; what changes anything (a sink, the retention) is drawn only for admins.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { AuditSink } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Label } from '@/etro/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { Textarea } from '@/etro/ui/textarea';
import { toast } from '@/etro/ui/toast';
import { AlertCircleIcon, HistoryIcon, SendIcon, ServerIcon, ShieldCheckIcon, WebhookIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { ApiError, execute, read, write } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { ago, dateTime } from '../../lib/format';
import { Columns, Facts, Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { TextField } from '../../components/ConfigForm';
import { useAsk } from '../../components/AskFirst';
import { Why } from '../../components/why';
import type { Icon } from '../../lib/icons';
import { settledRun } from './Events';
import { brokenWords } from './words';
import { fmt, t } from '../../i18n';

/** how often the sinks are read again: how far behind each is changes by itself */
const TICK_MS = 10_000;

interface Verdict {
  ok: boolean;
  checked: number;
  broken_at?: number;
  reason?: string;
  anchors: number;
  anchors_other_key: number;
  /** events an older Vigil stored with half a character of a name; their hash proves the rest */
  cut?: number;
}

const said = (e: unknown) => (e instanceof ApiError ? e.message : String((e as Error)?.message ?? e));
const where = (s: AuditSink) => (s.kind === 'syslog' ? (s.config.host ? `${s.config.host}:${s.config.port}` : '') : (s.config.url ?? ''));
/** a sink's state in words: off, failing, behind, up to date, or nothing sent yet */
const stateWords = (s: AuditSink) =>
  !s.enabled
    ? t('audit.sinkOff')
    : s.last_error
      ? t('audit.sinkFailing', { error: s.last_error })
      : s.behind
        ? t('audit.sinkBehind', { n: s.behind, ago: fmt().duration(s.lag_seconds * 1000) })
        : s.last_ok
          ? t('audit.sinkUpToDate', { ago: ago(s.last_ok) })
          : t('audit.sinkNothingSentYet');

export function ForwardingTab({ admin, adding, onAdding }: { admin: boolean; adding: boolean; onAdding: (on: boolean) => void }) {
  const sinks = useRead(() => read('ListAuditSinks'), [], { fallback: [], pollMs: TICK_MS });
  const settings = useRead(() => read('GetAuditSettings'), []);
  const [editing, setEditing] = useState<AuditSink | null>(null);
  const [keeping, setKeeping] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [verifying, setVerifying] = useState(false);
  const { ask, Asking } = useAsk();

  const verify = async () => {
    setVerifying(true);
    try {
      setVerdict(await read('VerifyAuditChain'));
      settings.refetch();
    } catch (e) {
      toast.error(t('audit.couldNotVerify'), { description: said(e) });
    } finally {
      setVerifying(false);
    }
  };
  const test = async (s: AuditSink) => {
    setTesting(s.id);
    try {
      const done = await settledRun(await execute('TestAuditSink', { id: s.id }), 80);
      const err = (done.logs ?? [])
        .map((l) => l.stderr)
        .filter(Boolean)
        .join(' ');
      if (done.success) toast.success(t('audit.sinkTookTheTest', { name: s.name }));
      else toast.error(t('audit.sinkDidNotTakeTheTest', { name: s.name }), { description: err });
    } catch (e) {
      toast.error(t('settings.thatDidNotGoThrough'), { description: said(e) });
    } finally {
      setTesting(null);
      sinks.refetch();
    }
  };
  const remove = async (s: AuditSink) => {
    const yes = await ask({
      title: t('audit.removeSinkName', { name: s.name }),
      body: t('audit.removeSinkLine'),
      confirm: t('audit.remove'),
      cancel: t('audit.keepName', { name: s.name }),
      danger: true,
    });
    if (!yes) return;
    try {
      await write('DeleteAuditSink', { id: s.id });
      toast.success(t('audit.sinkRemoved', { name: s.name }));
    } catch (e) {
      toast.error(t('settings.thatDidNotGoThrough'), { description: said(e) });
    }
    sinks.refetch();
  };

  const list = sinks.value ?? [];
  const s = settings.value;
  return (
    <>
      <Columns
        main={
          <>
            <Section title={t('audit.sinks')} description={t('audit.sinksLine')} flush>
              <FaultNotice of={sinks} />
              {!sinks.fault && !list.length ? (
                <Row
                  icon={SendIcon}
                  title={sinks.loading && sinks.value === undefined ? t('audit.readingSinks') : t('audit.noSinksYet')}
                  line={t('audit.noSinksLine')}
                />
              ) : null}
              {list.map((x) => (
                <SinkRow
                  key={x.id}
                  sink={x}
                  admin={admin}
                  testing={testing === x.id}
                  onTest={() => void test(x)}
                  onEdit={() => setEditing(x)}
                  onRemove={() => void remove(x)}
                />
              ))}
            </Section>
            <Section title={t('audit.howForwardingWorks')} flush>
              <Row icon={ServerIcon} title={t('audit.syslogTls')} line={t('audit.syslogLine')} />
              <Row icon={WebhookIcon} title={t('audit.webhook')} line={t('audit.webhookLine')} />
              <Row icon={HistoryIcon} title={t('audit.inOrder')} line={t('audit.inOrderLine')} />
            </Section>
          </>
        }
        side={
          <Section title={t('audit.theChain')} description={t('audit.theChainLine')}>
            <FaultNotice of={settings} />
            {s ? (
              <div className="grid gap-4">
                <Facts
                  rows={[
                    [t('audit.events'), <span className="tabular-nums">{fmt().number(s.events)}</span>],
                    [t('audit.oldest'), s.oldest_ts ? dateTime(s.oldest_ts) : t('audit.none')],
                    [t('audit.keptFor'), s.keep_days ? t('audit.days', { n: s.keep_days }) : t('audit.forEver')],
                    [
                      t('audit.lastAnchor'),
                      s.last_anchor ? t('audit.anchorAt', { seq: s.last_anchor.seq, ago: ago(s.last_anchor.ts) }) : t('audit.noAnchorYet'),
                    ],
                    [
                      t('audit.signedBy'),
                      <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                        <code className="min-w-0 truncate font-mono text-meta" title={s.core_public_key}>
                          {`${s.core_public_key.slice(0, 24)}…`}
                        </code>
                        <CopyButton
                          value={s.core_public_key}
                          size="icon-sm"
                          aria-label={t('parts.copyName', { name: t('audit.signedBy') })}
                          title={t('parts.copyName', { name: t('audit.signedBy') })}
                          copiedLabel={t('parts.copied')}
                          failedLabel={t('login.copyFailed')}
                        />
                      </span>,
                    ],
                  ]}
                />
                {verdict ? (
                  <p
                    role="status"
                    className={cn(
                      'flex items-start gap-2 rounded-md border p-3 text-ui',
                      verdict.ok
                        ? 'border-success/30 bg-success/10 text-success-text'
                        : 'border-destructive/30 bg-destructive/10 text-destructive-text',
                    )}
                  >
                    {verdict.ok ? (
                      <ShieldCheckIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                    ) : (
                      <AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                    )}
                    <span className="grid gap-1">
                      <span>
                        {verdict.ok
                          ? t('audit.chainHolds', { n: verdict.checked, anchors: verdict.anchors })
                          : t('audit.chainBroken', { seq: verdict.broken_at ?? 0, why: brokenWords(verdict.reason ?? 'hash') })}
                      </span>
                      {verdict.cut ? <span data-chain-cut="">{t('audit.chainCut', { n: verdict.cut })}</span> : null}
                    </span>
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" working={verifying} aria-busy={verifying || undefined} onClick={() => void verify()}>
                    <ShieldCheckIcon aria-hidden="true" />
                    {t('audit.verifyChain')}
                  </Button>
                  {s.may_change ? (
                    <Button variant="ghost" size="sm" onClick={() => setKeeping(true)}>
                      <HistoryIcon aria-hidden="true" />
                      {t('audit.changeRetention')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : settings.loading ? (
              <p role="status" className="text-ui text-muted-foreground">
                {t('audit.readingTheLog')}
              </p>
            ) : null}
          </Section>
        }
      />
      <SinkDialog
        adding={adding}
        sink={adding ? null : editing}
        onClose={() => (adding ? onAdding(false) : setEditing(null))}
        onSaved={() => {
          if (adding) onAdding(false);
          else setEditing(null);
          sinks.refetch();
        }}
      />
      {s ? (
        <KeepDialog
          open={keeping}
          days={s.keep_days}
          onClose={() => setKeeping(false)}
          onSaved={() => {
            setKeeping(false);
            settings.refetch();
          }}
        />
      ) : null}
      <Asking />
    </>
  );
}

/** A row of a section: its icon on a quiet tile, a line in words under its title, and what can be done to it. */
function Row({
  icon: Glyph,
  title,
  line,
  tone,
  after,
}: {
  icon: Icon;
  title: ReactNode;
  line: ReactNode;
  tone?: 'fail' | 'warn';
  after?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3 border-b border-border px-5 py-3 last:border-b-0 max-sm:flex-wrap">
      <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
        <Glyph aria-hidden="true" className="size-4" />
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5 max-sm:basis-[calc(100%-2.75rem)]">
        <div className="flex min-w-0 flex-wrap items-center gap-2 font-medium text-foreground">{title}</div>
        <p
          className={cn(
            'min-w-0 text-meta break-words',
            tone === 'fail' ? 'text-destructive-text' : tone === 'warn' ? 'text-warning-text' : 'text-muted-foreground',
          )}
        >
          {line}
        </p>
      </div>
      {after}
    </div>
  );
}

/** A sink: its name and kind, whether it is signed, its state and where it sends; Test, Edit and Remove for admins. */
function SinkRow({
  sink: s,
  admin,
  testing,
  onTest,
  onEdit,
  onRemove,
}: {
  sink: AuditSink;
  admin: boolean;
  testing: boolean;
  onTest: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const tag = cn('shrink-0 rounded-sm border border-border px-1.5 text-meta font-normal text-muted-foreground');
  return (
    <Row
      icon={s.kind === 'syslog' ? ServerIcon : WebhookIcon}
      title={
        <>
          <span className="min-w-0 truncate">{s.name}</span>
          <span className={tag}>{s.kind === 'syslog' ? t('audit.syslogTls') : t('audit.webhook')}</span>
          {s.kind === 'webhook' && s.has_secret ? <span className={tag}>{t('audit.signed')}</span> : null}
        </>
      }
      line={[stateWords(s), where(s)].filter(Boolean).join(' · ')}
      tone={s.enabled && s.last_error ? 'fail' : s.enabled && s.behind ? 'warn' : undefined}
      after={
        admin ? (
          <span className="flex shrink-0 flex-wrap justify-end gap-1 max-sm:ms-auto">
            <Button variant="ghost" size="xs" working={testing} aria-busy={testing || undefined} onClick={onTest}>
              {t('audit.test')}
            </Button>
            <Button variant="ghost" size="xs" onClick={onEdit}>
              {t('audit.edit')}
            </Button>
            <Button variant="ghost" size="xs" onClick={onRemove}>
              {t('audit.remove')}
            </Button>
          </span>
        ) : undefined
      }
    />
  );
}

/** How long events are kept, in days (0 keeps them for ever). */
function KeepDialog({ open, days, onClose, onSaved }: { open: boolean; days: number; onClose: () => void; onSaved: () => void }) {
  const [value, setValue] = useState(String(days));
  const [saving, setSaving] = useState(false);
  // each opening starts from what is kept now
  useEffect(() => {
    if (open) setValue(String(days));
  }, [open, days]);
  const n = Number(value.trim());
  const bad = !/^\d+$/.test(value.trim()) || n > 36500;
  const save = async () => {
    if (bad || saving) return;
    setSaving(true);
    try {
      await write('UpdateAuditSettings', { keep_days: n });
      toast.success(t('audit.retentionSaved'));
      onSaved();
    } catch (e) {
      toast.error(t('settings.thatDidNotGoThrough'), { description: said(e) });
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('audit.changeRetention')}</DialogTitle>
          <DialogDescription>{t('audit.retentionLine')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="au-keep-days">{t('audit.daysToKeep')}</Label>
          <TextField
            id="au-keep-days"
            value={value}
            onInput={setValue}
            invalid={bad}
            autoFocus
            onEnter={() => void save()}
            className="tabular-nums"
          />
          <p className={cn('text-meta', bad ? 'text-destructive-text' : 'text-muted-foreground')} role={bad ? 'alert' : undefined}>
            {bad ? t('audit.aWholeNumberOfDays') : t('audit.zeroKeepsForEver')}
          </p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('audit.cancel')}
          </Button>
          <Why why={bad ? t('audit.aWholeNumberOfDays') : undefined}>
            <Button working={saving} onClick={() => void save()}>
              {t('audit.save')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Kind = 'syslog' | 'webhook';

/** Add a sink, or change one: its name, its address (host and port with a CA, or a webhook's address and secret), on or off. */
function SinkDialog({
  adding,
  sink,
  onClose,
  onSaved,
}: {
  /** a new sink (`sink` is then null) */
  adding: boolean;
  /** the sink to change */
  sink: AuditSink | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Kind>('syslog');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('6514');
  const [ca, setCa] = useState('');
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [fromStart, setFromStart] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // each opening fills it for what it opens for (the sink's id, '' for a new one, null while closed); what it says
  // stays while it leaves: whether it adds (`isNew`) and the sink's name (`was`)
  const want = adding ? '' : (sink?.id ?? null);
  const [filled, setFilled] = useState<string | null>(null);
  const [isNew, setIsNew] = useState(true);
  const [was, setWas] = useState('');
  if (want !== filled) {
    setFilled(want);
    if (want !== null) {
      setIsNew(adding);
      setWas(sink?.name ?? '');
      setError('');
      setSecret('');
      setFromStart(false);
      setName(sink?.name ?? '');
      setKind(sink?.kind ?? 'syslog');
      setHost(sink?.config.host ?? '');
      setPort(String(sink?.config.port ?? 6514));
      setCa(sink?.config.ca ?? '');
      setUrl(sink?.config.url ?? '');
      setEnabled(sink?.enabled ?? true);
    }
  }
  const shortSecret = !!secret && secret.length < 16;
  const missing = !name.trim()
    ? t('parts.aNameIsNeeded')
    : kind === 'syslog'
      ? !host.trim()
        ? t('audit.aHostIsNeeded')
        : !/^\d+$/.test(port)
          ? t('audit.aPortIsAWholeNumber')
          : undefined
      : !/^https?:\/\//.test(url.trim())
        ? t('audit.anAddressStartsWithHttp')
        : shortSecret
          ? t('audit.secretTooShort')
          : undefined;
  const save = async () => {
    if (missing || saving || (!adding && !sink)) return;
    setError('');
    setSaving(true);
    const body = {
      name: name.trim(),
      enabled,
      ...(kind === 'syslog'
        ? { host: host.trim(), port: Number(port), ca: ca.trim() }
        : { url: url.trim(), ...(secret ? { secret } : {}) }),
    };
    try {
      if (adding || !sink) await write('CreateAuditSink', { ...body, kind, from_start: fromStart });
      else await write('UpdateAuditSink', { ...body, id: sink.id });
      toast.success(t('audit.sinkSaved', { name: body.name }));
      onSaved();
    } catch (e) {
      setError(said(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={want !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{isNew ? t('audit.addASink') : t('audit.editSinkName', { name: was })}</DialogTitle>
          <DialogDescription>{t('audit.sinkDialogLine')}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="au-sink-name">{t('audit.name')}</Label>
            <TextField id="au-sink-name" value={name} onInput={setName} autoFocus onEnter={() => void save()} />
          </div>
          {isNew ? (
            <div className="grid gap-1.5">
              <Label htmlFor="au-sink-kind">{t('audit.kindOfSink')}</Label>
              <Select<Kind>
                items={[
                  { value: 'syslog', label: t('audit.syslogTls') },
                  { value: 'webhook', label: t('audit.webhook') },
                ]}
                value={kind}
                onValueChange={(v) => v && setKind(v)}
              >
                <SelectTrigger id="au-sink-kind" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="syslog">{t('audit.syslogTls')}</SelectItem>
                  <SelectItem value="webhook">{t('audit.webhook')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {kind === 'syslog' ? (
            <>
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,7rem)] gap-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="au-sink-host">{t('audit.host')}</Label>
                  <TextField id="au-sink-host" value={host} onInput={setHost} mono placeholder="syslog.example.com" />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="au-sink-port">{t('audit.port')}</Label>
                  <TextField id="au-sink-port" value={port} onInput={setPort} mono invalid={!/^\d+$/.test(port)} />
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="au-sink-ca">{t('audit.ca')}</Label>
                <Textarea
                  id="au-sink-ca"
                  value={ca}
                  onValueChange={(v) => setCa(String(v))}
                  minRows={4}
                  maxRows={10}
                  spellCheck={false}
                  placeholder={t('audit.caPlaceholder')}
                  className="font-mono text-meta"
                />
                <p className="text-meta text-muted-foreground">{t('audit.caLine')}</p>
              </div>
            </>
          ) : (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="au-sink-url">{t('audit.address')}</Label>
                <TextField id="au-sink-url" type="url" value={url} onInput={setUrl} mono placeholder="https://siem.example.com/vigil" />
                <p className="text-meta text-muted-foreground">{t('audit.addressLine')}</p>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="au-sink-secret">{t('audit.signingSecret')}</Label>
                <TextField
                  id="au-sink-secret"
                  type="password"
                  value={secret}
                  onInput={setSecret}
                  invalid={shortSecret}
                  autoComplete="new-password"
                />
                <p className={cn('text-meta', shortSecret ? 'text-destructive-text' : 'text-muted-foreground')}>
                  {shortSecret ? t('audit.secretTooShort') : isNew ? t('audit.secretLine') : t('audit.secretKeptLine')}
                </p>
              </div>
            </>
          )}
          <div className="flex items-center gap-3">
            <Switch id="au-sink-on" checked={enabled} onCheckedChange={setEnabled} />
            <Label htmlFor="au-sink-on">{t('audit.sendEvents')}</Label>
          </div>
          {isNew ? (
            <div className="flex items-center gap-3">
              <Switch id="au-sink-all" checked={fromStart} onCheckedChange={setFromStart} />
              <Label htmlFor="au-sink-all">{t('audit.sendEverythingKept')}</Label>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-ui text-destructive-text">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('audit.cancel')}
          </Button>
          <Why why={missing}>
            <Button working={saving} onClick={() => void save()}>
              {isNew ? t('audit.addASink') : t('audit.save')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
