/**
 * Run a one-off command in an app's service (RunAppService: `docker compose run --rm`): a fresh container from the
 * service's definition, the app untouched. Once started, the button follows the run (working → done or failed) and
 * what the command prints streams in below, and stays there when it ends. A run that goes on (a service with no end
 * of its own) is stopped from here (CancelAppServiceRun): its container goes.
 */
import { focusWhenScrollable } from '../lib/scroll-focus';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Label } from '@/etro/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { StatusMark } from '@/etro/ui/status-mark';
import { execute, read, ApiError } from '../lib/api';
import { store } from '../lib/store';
import { useRead } from '../lib/reads';
import { useValue } from '../lib/signal';
import { duration } from '../lib/format';
import { TextField } from './ConfigForm';
import { waitForRun } from './run';
import { t } from '../i18n';

export function RunServiceDialog(p: {
  open: boolean;
  onClose: () => void;
  app: { id: string; name: string };
  /** the services to choose from; `service` picks one up front */
  services: string[];
  service?: string;
  /** the person holds Terminal here: only then may they type a command of their own (Core's rule) */
  canType: boolean;
}) {
  const [service, setService] = useState('');
  const [command, setCommand] = useState('');
  const [detach, setDetach] = useState(false);
  const [run, setRun] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<{ working: boolean; seal: 'done' | 'failed' | null }>({ working: false, seal: null });
  // each opening starts clean, on the service it was opened for
  useEffect(() => {
    if (!p.open) return;
    setService(p.service ?? p.services[0] ?? '');
    setRun(null);
    setError('');
    setPhase({ working: false, seal: null });
    // the services are read as the dialog opens, not followed while it is open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.open]);
  // the run: live from the socket while it runs, then read once for the whole output
  const done = useRead(() => read('GetRun', { id: run! }), run ? [run] : null);
  const running = useValue(store.running);
  const update = run ? (running[run] ?? done.value) : undefined;
  const last = update?.logs.at(-1);
  const out = last
    ? (last.stdout + (last.stderr ? (last.stdout && !last.stdout.endsWith('\n') ? '\n' : '') + last.stderr : '')).replace(/\n$/, '')
    : '';
  const ended = update?.status === 'Complete';
  const ms = last?.end_ts ? last.end_ts - last.start_ts : undefined;
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    return focusWhenScrollable(pre.current);
  }, [run]);
  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [out]);

  const start = async () => {
    if (!service || phase.working) return;
    setError('');
    setRun(null);
    setPhase({ working: true, seal: null });
    let id: string | null = null;
    try {
      const u = await execute('RunAppService', { app: p.app.id, service, command: (p.canType && command.trim()) || undefined, detach });
      id = u.id;
      setRun(u.id);
      await waitForRun(u.id).finally(() => done.refetch());
      setPhase({ working: false, seal: 'done' });
    } catch (e) {
      if (!id) setError(e instanceof ApiError ? e.message : (e as Error).message);
      setPhase({ working: false, seal: 'failed' });
    }
  };

  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('parts.runACommandInService', { service: service || t('parts.aService') })}</DialogTitle>
          <DialogDescription>{t('parts.aFreshContainerFromName', { name: p.app.name })}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          {p.services.length > 1 ? (
            <div className="grid gap-1.5">
              <Label htmlFor="rsd-service">{t('parts.service')}</Label>
              <Select<string>
                items={p.services.map((s) => ({ value: s, label: s }))}
                value={service || null}
                onValueChange={(v) => v !== null && setService(v)}
              >
                <SelectTrigger id="rsd-service" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {p.services.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {p.canType ? (
            <div className="grid gap-1.5">
              <Label htmlFor="rsd-command">{t('parts.command')}</Label>
              <TextField
                id="rsd-command"
                value={command}
                onInput={setCommand}
                placeholder={t('parts.emptyRunsTheServiceS')}
                mono
                autoFocus
                onEnter={() => void start()}
              />
              <p className="text-meta text-muted-foreground">{t('parts.runWithShCIn')}</p>
            </div>
          ) : (
            <p className="text-ui text-muted-foreground">{t('parts.ownCommandNeedsTerminal')}</p>
          )}
          <div className="flex items-start gap-3">
            <Switch id="rsd-detach" checked={detach} onCheckedChange={setDetach} />
            <div className="grid gap-0.5">
              <Label htmlFor="rsd-detach">{t('parts.inTheBackground')}</Label>
              <p className="text-meta text-muted-foreground">{t('parts.answerAtOnceDockerCompose')}</p>
            </div>
          </div>
          {run ? (
            <div className="grid min-w-0 gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-ui">
                <StatusMark
                  status={!ended ? 'running' : update?.success ? 'success' : 'failed'}
                  labels={{ running: t('parts.running2'), success: t('parts.ran'), failed: t('parts.failed2') }}
                  showLabel={false}
                />
                <span>
                  {!ended
                    ? t('parts.running2')
                    : update?.success
                      ? t('parts.ranInDuration', { duration: duration(ms ?? 0) })
                      : t('parts.failedAfterDuration', { duration: duration(ms ?? 0) })}
                </span>
                {last?.command ? <code className="min-w-0 truncate font-mono text-meta text-muted-foreground">{last.command}</code> : null}
              </div>
              <pre
                ref={pre}
                aria-label={t('parts.whatItPrinted')}
                className="focus-visible:focus-ring-inset max-h-72 min-h-16 overflow-auto rounded-md border border-border bg-muted p-3 font-mono text-meta whitespace-pre-wrap text-foreground"
              >
                {out || (ended ? t('parts.itPrintedNothing') : '')}
              </pre>
            </div>
          ) : error ? (
            <p role="alert" className="text-ui text-destructive-text">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          {run && !ended ? (
            <Button
              variant="ghost"
              onClick={() =>
                void execute('CancelAppServiceRun', { app: p.app.id }).catch((e) => setError(e instanceof ApiError ? e.message : String(e)))
              }
            >
              {t('parts.stopTheRun')}
            </Button>
          ) : (
            <Button variant="ghost" onClick={p.onClose}>
              {run ? t('parts.close') : t('parts.cancel')}
            </Button>
          )}
          <Button data-dialog-main="" disabled={!service} working={phase.working} seal={phase.seal} onClick={() => void start()}>
            {phase.working ? t('work.running') : run ? t('parts.runAgain') : t('parts.run')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
