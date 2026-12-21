/**
 * New network on a server (CreateNetwork, Manage): a name, the driver, a subnet if Docker should not pick one, and
 * whether it is internal (no way out) or attachable (containers outside a swarm service may join it). A name or a
 * subnet Docker would refuse is said under its field before anything is sent; Core's refusal is said under the form.
 */
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { toast } from '@/etro/ui/toast';
import { write, ApiError } from '../../lib/api';
import type { ServerRecord } from './shared';
import { t } from '../../i18n';

const DRIVERS = () => [
  { value: 'bridge', label: t('server.bridgeOneHost') },
  { value: 'overlay', label: t('server.overlayAcrossASwarm') },
  { value: 'macvlan', label: t('server.macvlanOnTheLan') },
  { value: 'ipvlan', label: 'ipvlan' },
];
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const SUBNET = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$|^[0-9a-f:]+\/\d{1,3}$/i;

/** what is wrong with each field, said under it (nothing: it can be sent) */
const problems = (name: string, subnet: string) => ({
  name: !name ? t('server.aNetworkNeedsAName') : !NAME.test(name) ? t('server.aNameHasLettersDigits') : undefined,
  subnet: subnet && !SUBNET.test(subnet) ? t('server.aSubnetIsWrittenLike') : undefined,
});

export function NewNetwork(p: { open: boolean; onClose: () => void; server: ServerRecord; onDone: () => void }) {
  const [name, setName] = useState('');
  const [driver, setDriver] = useState('bridge');
  const [subnet, setSubnet] = useState('');
  const [internal, setInternal] = useState(false);
  const [attachable, setAttachable] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState('');
  const wrong = problems(name, subnet.trim());
  const reset = () => {
    setName('');
    setDriver('bridge');
    setSubnet('');
    setInternal(false);
    setAttachable(false);
    setTried(false);
    setRefused('');
  };
  const submit = async () => {
    if (busy) return;
    setTried(true);
    setRefused('');
    if (wrong.name || wrong.subnet) return;
    setBusy(true);
    try {
      await write('CreateNetwork', {
        server: p.server.id,
        name,
        driver,
        subnet: subnet.trim() || undefined,
        internal,
        attachable,
      });
      toast.success(t('server.madeName', { name }), { description: t('server.aDriverNetworkOnName', { driver, name: p.server.name }) });
      reset();
      p.onClose();
      p.onDone();
    } catch (e) {
      setRefused(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const drivers = DRIVERS();
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('server.newNetwork')}</DialogTitle>
          <DialogDescription>{t('server.onNameContainersJoinIt', { name: p.server.name })}</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field invalid={tried && !!wrong.name}>
            <FieldLabel>{t('server.name')}</FieldLabel>
            <Input
              value={name}
              onValueChange={(v) => setName(String(v))}
              placeholder={t('server.backend')}
              className="font-mono"
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
            />
            {tried && wrong.name ? <FieldError match>{wrong.name}</FieldError> : null}
          </Field>
          <Field>
            <FieldLabel>{t('server.driver')}</FieldLabel>
            <Select<string> items={drivers} value={driver} onValueChange={(v) => v !== null && setDriver(v)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {drivers.map((d) => (
                  <SelectItem key={d.value} value={d.value}>
                    {d.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field invalid={tried && !!wrong.subnet}>
            <FieldLabel>{t('server.subnet')}</FieldLabel>
            <Input
              value={subnet}
              onValueChange={(v) => setSubnet(String(v))}
              placeholder={t('server.dockerPicksOne')}
              className="font-mono"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
            />
            {tried && wrong.subnet ? (
              <FieldError match>{wrong.subnet}</FieldError>
            ) : (
              <FieldDescription>{t('server.optionalInCidr1020')}</FieldDescription>
            )}
          </Field>
          <div className="grid gap-3 rounded-lg border border-border p-3">
            <SwitchRow label={t('server.internal2')} description={t('server.noWayOutToThe')} checked={internal} onChange={setInternal} />
            <SwitchRow
              label={t('server.attachable2')}
              description={t('server.containersOutsideASwarmService')}
              checked={attachable}
              onChange={setAttachable}
            />
          </div>
          {refused ? (
            <p role="alert" className="text-ui text-destructive-text">
              {refused}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={p.onClose}>
              {t('server.cancel')}
            </Button>
            <Button type="submit" working={busy}>
              {busy ? t('server.making') : t('server.makeNetwork')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SwitchRow(p: { label: string; description: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start justify-between gap-4">
      <span className="grid gap-0.5">
        <span className="text-ui font-medium">{p.label}</span>
        <span className="text-meta text-muted-foreground">{p.description}</span>
      </span>
      <Switch checked={p.checked} onCheckedChange={p.onChange} aria-label={p.label} />
    </label>
  );
}
