/**
 * Pull an image onto a server: its reference (and an account, for a private registry), then the pull's own output
 * streaming in under the form (PullImage's run) until it lands in the list. While it pulls the dialog stays; once done
 * it offers another pull or closing.
 */
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { toast } from '@/etro/ui/toast';
import { DownloadIcon } from '@/etro/ui/icons';
import { read } from '../../lib/api';
import { useRead } from '../../lib/reads';
import type { UpdateItem } from '../../lib/store';
import { useRunOn, waitForRun } from '../../components/run';
import { UpdateLog } from '../../components/RunBrowser';
import { Mono } from '../../components/app-parts';
import { Why } from '../../components/why';
import type { ServerRecord } from './shared';
import { t } from '../../i18n';

/** the select's value for "no account" (a select's value is never empty) */
const PUBLIC = '·public';

type Phase = 'idle' | 'pulling' | 'done' | 'failed';

export function PullDialog(p: { open: boolean; onClose: () => void; server: ServerRecord; onPulled: () => void }) {
  const [image, setImage] = useState('');
  const [account, setAccount] = useState(PUBLIC);
  const [missing, setMissing] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [run, setRun] = useState<UpdateItem | null>(null);
  const pull = useRunOn();
  const accounts = useRead(() => read('ListRegistryAccounts', {}), p.open ? [] : null, {
    fallback: [],
  });
  const ref = image.trim();
  const close = () => {
    if (phase === 'pulling') return;
    setRun(null);
    setPhase('idle');
    pull.clear();
    p.onClose();
  };
  const again = () => {
    setRun(null);
    setPhase('idle');
    pull.clear();
  };
  const start = () => {
    if (phase === 'pulling') return;
    if (!ref) return setMissing(true);
    void pull.run('PullImage', { server: p.server.id, image: ref, account: account === PUBLIC ? undefined : account }, (u) => {
      setRun(u);
      setPhase('pulling');
      waitForRun(u.id).then(
        () => {
          toast.success(t('server.pulledRef', { ref }), { description: t('server.onName', { name: p.server.name }) });
          p.onPulled();
          setPhase('done');
        },
        () => setPhase('failed'),
      );
    });
  };
  const options = [
    { value: PUBLIC, label: t('server.nonePublic') },
    ...(accounts.value ?? []).map((a) => ({ value: a.username, label: `${a.username} · ${a.domain}` })),
  ];
  const editing = phase === 'idle' || phase === 'failed';
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-2xl" showCloseButton={phase !== 'pulling'}>
        <DialogHeader>
          <DialogTitle>{t('server.pullAnImage')}</DialogTitle>
          <DialogDescription>{t('server.ontoNameDockerHubUnless', { name: p.server.name })}</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            start();
          }}
        >
          {editing ? (
            <>
              <Field invalid={missing && !ref}>
                <FieldLabel>{t('server.image2')}</FieldLabel>
                <Input
                  value={image}
                  onValueChange={(v) => {
                    setImage(String(v));
                    setMissing(false);
                  }}
                  placeholder="nginx:1.27-alpine"
                  className="font-mono"
                  autoFocus
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                />
                {missing && !ref ? (
                  <FieldError match>{t('server.anImageToPullIsNeeded')}</FieldError>
                ) : (
                  <FieldDescription>{t('server.nameTagOrRegistryExample')}</FieldDescription>
                )}
              </Field>
              {(accounts.value ?? []).length ? (
                <Field>
                  <FieldLabel>{t('server.account')}</FieldLabel>
                  <Select<string> items={options} value={account} onValueChange={(v) => v !== null && setAccount(v)}>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {options.map((o) => (
                        <SelectItem key={o.value} value={o.value}>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              ) : null}
            </>
          ) : null}
          {run ? (
            <div className="grid min-w-0 gap-2">
              <span className="text-ui font-medium">
                <Mono>{ref}</Mono>
              </span>
              <div className="max-h-80 min-w-0 overflow-auto rounded-lg border border-border">
                <UpdateLog id={run.id} initial={run} open />
              </div>
            </div>
          ) : null}
          <DialogFooter>
            {phase === 'done' ? (
              <>
                <Button type="button" variant="ghost" onClick={again}>
                  {t('server.pullAnother')}
                </Button>
                <Button type="button" onClick={close}>
                  {t('server.close')}
                </Button>
              </>
            ) : (
              <>
                <Why why={phase === 'pulling' ? t('server.waitForThePullToEnd') : undefined}>
                  <Button type="button" variant="ghost" onClick={close}>
                    {t('server.cancel')}
                  </Button>
                </Why>
                <Button type="submit" working={pull.phase.working || phase === 'pulling'} seal={pull.phase.seal}>
                  <DownloadIcon aria-hidden="true" />
                  {t('server.pull')}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
