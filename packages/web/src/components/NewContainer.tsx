/**
 * A container from scratch on one server (CreateContainer), in a dialog: the image (one already here, or any
 * reference, pulled first), a name, ports, whether it starts now; its command, volumes, variables and restart policy one
 * press away. Pressed with something wrong, it says what under the form. The form becomes the run as it goes (the
 * pull's output, then Created / Started), and ends on a way to the new container.
 *
 * The spec sent is Docker Engine's create body: Image, Cmd, Env, ExposedPorts, HostConfig.{PortBindings, Binds,
 * RestartPolicy}, with its name.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleIcon, CollapsibleTrigger } from '@/etro/ui/collapsible';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Input } from '@/etro/ui/input';
import { Label } from '@/etro/ui/label';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { TagInput } from '@/etro/ui/tag-input';
import { toast } from '@/etro/ui/toast';
import { read } from '../lib/api';
import type { UpdateItem } from '../lib/store';
import { go } from '../lib/router';
import { useRead } from '../lib/reads';

import { TextField } from './ConfigForm';
import { KeyValueEditor, type KVPair } from './KeyValueEditor';
import { UpdateLog } from './RunBrowser';
import { ExecButton, waitForRun } from './run';
import { Mono } from './app-parts';
import { t } from '../i18n';
import { containerHref } from '../lib/paths';

/** split a command line the way a shell would for words and quotes (no expansion) */
function splitCommand(s: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (q) {
      if (ch === q) q = null;
      else if (ch === '\\' && q === '"' && i + 1 < s.length) cur += s[++i];
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      has = true;
    } else if (ch === '\\' && i + 1 < s.length) {
      cur += s[++i];
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur || has) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (cur || has) out.push(cur);
  return out;
}

const PORT = /^(?:(\[[0-9a-f:]+\]|\d{1,3}(?:\.\d{1,3}){3}):)?(?:(\d{1,5}):)?(\d{1,5})(?:\/(tcp|udp|sctp))?$/i;

/** "8080:80", "127.0.0.1:8080:80/udp", "80" (a port Docker picks on the host) → Engine's two maps */
function portSpec(ports: string[]) {
  const exposed: Record<string, object> = {};
  const bindings: Record<string, { HostIp?: string; HostPort: string }[]> = {};
  const bad: string[] = [];
  for (const raw of ports) {
    const m = PORT.exec(raw.trim());
    if (!m) {
      bad.push(raw);
      continue;
    }
    const [, ip, host, ctr, proto] = m;
    const key = `${ctr}/${(proto ?? 'tcp').toLowerCase()}`;
    exposed[key] = {};
    (bindings[key] ??= []).push({ ...(ip ? { HostIp: ip.replace(/^\[|\]$/g, '') } : {}), HostPort: host ?? '' });
  }
  return { exposed, bindings, bad };
}

/** "/srv/data:/data", "data:/data:ro" → Binds, as docker run -v reads them */
const VOLUME = /^[^:]+:\/[^:]*(:(ro|rw|z|Z|ro,z|ro,Z))?$/;

function containerSpec(f: {
  image: string;
  name: string;
  ports: string[];
  volumes: string[];
  env: KVPair[];
  restart: string;
  command: string;
}) {
  const { exposed, bindings } = portSpec(f.ports);
  return {
    name: f.name.trim() || undefined,
    Image: f.image.trim(),
    ...(f.command.trim() ? { Cmd: splitCommand(f.command.trim()) } : {}),
    Env: f.env.filter((x) => x.key.trim()).map((x) => `${x.key.trim()}=${x.value}`),
    ExposedPorts: exposed,
    HostConfig: {
      PortBindings: bindings,
      Binds: f.volumes.map((v) => v.trim()).filter(Boolean),
      RestartPolicy: { Name: f.restart === 'no' ? '' : f.restart, ...(f.restart === 'on-failure' ? { MaximumRetryCount: 0 } : {}) },
    },
  };
}

const RESTART = ['no', 'unless-stopped', 'always', 'on-failure'] as const;
const restartLabel = (v: string) =>
  v === 'no'
    ? t('container.never')
    : v === 'unless-stopped'
      ? t('container.unlessStopped')
      : v === 'always'
        ? t('container.always')
        : t('container.onFailure');

type Phase = 'form' | 'working' | 'done' | 'failed';

export function NewContainer(p: { open: boolean; onClose: () => void; server: { id: string; name: string } }) {
  const [image, setImage] = useState('');
  const [name, setName] = useState('');
  const [ports, setPorts] = useState<string[]>([]);
  const [volumes, setVolumes] = useState<string[]>([]);
  const [env, setEnv] = useState<KVPair[]>([]);
  const [envOk, setEnvOk] = useState(true);
  const [restart, setRestart] = useState('unless-stopped');
  const [command, setCommand] = useState('');
  const [start, setStart] = useState(true);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState('');
  const [run, setRun] = useState<UpdateItem | null>(null);
  const [phase, setPhase] = useState<Phase>('form');
  const [made, setMade] = useState('');
  // the images already on the server, offered as the field's choices
  const images = useRead(
    () => read('ListImages', { server: p.server.id }).then((xs) => [...new Set(xs.flatMap((x) => (x.tags ?? []) as string[]))].sort()),
    p.open ? [p.server.id] : null,
    { fallback: [] },
  );
  const reset = () => {
    setImage('');
    setName('');
    setPorts([]);
    setVolumes([]);
    setEnv([]);
    setEnvOk(true);
    setRestart('unless-stopped');
    setCommand('');
    setStart(true);
    setMore(false);
    setErr('');
    setRun(null);
    setPhase('form');
  };
  // the variables' fold opens itself while one of them is wrong
  useEffect(() => {
    if (!envOk) setMore(true);
  }, [envOk]);
  const close = () => {
    if (phase === 'working') return;
    if (phase !== 'form') reset();
    p.onClose();
  };
  /** before it runs: what is wrong with the form, said under it (ExecButton's confirm) */
  const valid = () => {
    setErr('');
    const fail = (m: string) => (setErr(m), false);
    if (!image.trim()) return fail(t('container.nameAnImage'));
    if (name.trim() && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name.trim())) return fail(t('container.aNameHasLettersDigits'));
    const badPorts = portSpec(ports).bad;
    if (badPorts.length) return fail(t('container.joinWriteAPortAs', { join: badPorts.join(', ') }));
    const badVols = volumes.filter((v) => !VOLUME.test(v.trim()));
    if (badVols.length) return fail(t('container.joinWriteAVolumeAs', { join: badVols.join(', ') }));
    if (!envOk) return fail(t('container.fixTheVariablesFirst'));
    return true;
  };
  const params = {
    server: p.server.id,
    spec: containerSpec({ image, name, ports, volumes, env, restart, command }),
    start,
  };
  /** it has started (ExecButton): the form becomes its run, and the button follows it to its end */
  const follow = async (u: UpdateItem) => {
    const what = name.trim() || image.trim();
    setRun(u);
    setPhase('working');
    try {
      await waitForRun(u.id);
      toast.success(t(start ? 'container.startedWhat' : 'container.madeWhat', { what }), {
        description: t('container.onName', { name: p.server.name }),
      });
      setMade(name.trim());
      // the button draws its check before the footer turns to the new container
      setTimeout(() => setPhase('done'), 700);
    } catch {
      setPhase('failed');
    }
  };
  const vars = env.filter((x) => x.key).length;
  const moreLine = [
    command.trim() ? t('container.itsOwnCommand') : t('container.theImageSCommand'),
    volumes.length ? t('count.volume', { n: volumes.length }) : t('container.noVolumes'),
    vars ? t('count.variable', { n: vars }) : t('container.noVariables'),
    t('container.restartsHow', { how: restart }),
  ].join(' · ');

  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && close()} disablePointerDismissal={phase === 'working'}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('container.newContainer')}</DialogTitle>
          <DialogDescription>{t('container.onNameNotManagedBy', { name: p.server.name })}</DialogDescription>
        </DialogHeader>
        {phase === 'form' ? (
          <div className="grid min-w-0 gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="nc-image">{t('container.image')}</Label>
              <Input
                id="nc-image"
                list="nc-images"
                value={image}
                onValueChange={(v) => setImage(String(v))}
                placeholder="nginx:1.27-alpine"
                className="font-mono"
                spellCheck={false}
                autoFocus
              />
              <datalist id="nc-images">
                {(images.value ?? []).map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
              <p className="text-meta text-muted-foreground">{t('container.typeAnyImageItIs')}</p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="nc-name">{t('container.name')}</Label>
              <TextField id="nc-name" value={name} onInput={setName} placeholder={t('container.dockerPicksOne')} mono />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="nc-ports">{t('container.ports')}</Label>
              <TagInput id="nc-ports" value={ports} onValueChange={setPorts} placeholder="8080:80" />
              <p className="text-meta text-muted-foreground">{t('container.hostContainerUdpForUdp')}</p>
            </div>
            <Collapsible open={more} onOpenChange={setMore} className="rounded-lg border border-border">
              <CollapsibleTrigger className="flex w-full min-w-0 items-center gap-3 px-3 py-2.5 text-start">
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="text-ui font-medium text-foreground">{t('container.commandVolumesVariablesAndRestart')}</span>
                  <span className="truncate text-meta text-muted-foreground">{moreLine}</span>
                </span>
                <CollapsibleIcon open={more} />
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="grid min-w-0 gap-4 border-t border-border p-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="nc-command">{t('container.command')}</Label>
                    <TextField id="nc-command" value={command} onInput={setCommand} placeholder={t('container.theImageSOwn')} mono />
                    <p className="text-meta text-muted-foreground">{t('container.replacesTheImageSCommand')}</p>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="nc-volumes">{t('container.volumes')}</Label>
                    <TagInput id="nc-volumes" value={volumes} onValueChange={setVolumes} placeholder="data:/data" />
                    <p className="text-meta text-muted-foreground">{t('container.aVolumeOrAHost')}</p>
                  </div>
                  <div className="grid gap-1.5">
                    <span className="text-ui font-medium">{t('container.variables')}</span>
                    <KeyValueEditor
                      kind="env"
                      label={t('container.variables')}
                      value={env}
                      onChange={(x, ok) => {
                        setEnv(x);
                        setEnvOk(ok);
                      }}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <span id="nc-restart" className="text-ui font-medium">
                      {t('container.restart')}
                    </span>
                    <SegmentedControl size="sm" value={restart} onValueChange={(v) => setRestart(String(v))} aria-labelledby="nc-restart">
                      {RESTART.map((v) => (
                        <SegmentedControlItem key={v} value={v}>
                          {restartLabel(v)}
                        </SegmentedControlItem>
                      ))}
                    </SegmentedControl>
                    <p className="text-meta text-muted-foreground">{t('container.whatDockerDoesWhenIt')}</p>
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
            <div className="flex items-start gap-3">
              <Switch id="nc-start" checked={start} onCheckedChange={setStart} />
              <div className="grid gap-0.5">
                <Label htmlFor="nc-start">{t('container.startItNow')}</Label>
                <p className="text-meta text-muted-foreground">{t('container.offMadeButLeftStopped')}</p>
              </div>
            </div>
            {err ? (
              <p role="alert" className="text-meta text-destructive-text">
                {err}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="grid min-w-0 gap-2">
            <Mono>{name.trim() || image.trim()}</Mono>
            {run ? <UpdateLog id={run.id} initial={run} open /> : null}
          </div>
        )}
        <DialogFooter>
          {phase === 'form' || phase === 'working' ? (
            <>
              {/* what is still needed, beside the button it holds */}
              {!image.trim() ? (
                <span className="me-auto self-center text-meta text-muted-foreground">{t('container.stillNeededAnImage')}</span>
              ) : null}
              <Button variant="ghost" disabled={phase === 'working'} onClick={close}>
                {t('container.cancel')}
              </Button>
              <ExecButton
                name="CreateContainer"
                params={params}
                label={start ? t('container.makeAndStart') : t('container.makeContainer')}
                variant="default"
                confirm={valid}
                onStarted={(u) => void follow(u)}
              />
            </>
          ) : (
            <>
              {phase === 'failed' ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setRun(null);
                    setPhase('form');
                  }}
                >
                  {t('container.backToTheForm')}
                </Button>
              ) : null}
              {phase === 'done' && made ? (
                <>
                  <Button variant="ghost" onClick={close}>
                    {t('container.close')}
                  </Button>
                  <Button
                    onClick={() => {
                      const n = made;
                      reset();
                      p.onClose();
                      go(containerHref(p.server.id, n));
                    }}
                  >
                    {t('container.openMade', { made })}
                  </Button>
                </>
              ) : (
                <Button variant="outline" onClick={close}>
                  {t('container.close')}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
