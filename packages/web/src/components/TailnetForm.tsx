import { useMemo, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { DialogFooter } from '@/etro/ui/dialog';
import { RefreshIcon } from '@/etro/ui/icons';
import { invalidTailnetField, tailnetPlan, withTailnet } from '../lib/tailnet-compose';
import { listSecrets } from '../lib/secret-api';
import { useRead } from '../lib/reads';
import { SelectInput, TextInput } from '../pages/app-new/parts';
import { FaultNotice } from './FaultNotice';
import { Notice } from './Notice';
import { t } from '../i18n';

export default function TailnetForm(p: { text: string; name: string; edit: (text: string) => void; close: () => void }) {
  const plan = useMemo(() => tailnetPlan(p.text), [p.text]);
  const secrets = useRead(() => listSecrets({ recursive: true }), plan.error ? null : []);
  const [chosen, setChosen] = useState('');
  const target = plan.services.find((s) => s.name === chosen) ?? plan.services[0];
  const [hostname, setHostname] = useState(() =>
    p.name
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, ''),
  );
  const [port, setPort] = useState<string>();
  const [secret, setSecret] = useState('');
  const [failed, setFailed] = useState(false);
  if (!target)
    return (
      <Notice tone="warn">
        {plan.error === 'configured'
          ? t('apppage.tailnetConfigured')
          : plan.error === 'invalid'
            ? t('apppage.tailnetInvalid')
            : t('apppage.tailnetUnsupported')}
      </Notice>
    );
  const options = (secrets.value?.secrets ?? []).filter((s) => s.is_secret).map((s) => ({ value: s.key, label: s.key }));
  const settings = { service: target.name, hostname, port: port ?? target.port, secret };
  const invalid = invalidTailnetField(settings);
  const apply = () => {
    try {
      const updated = withTailnet(p.text, settings);
      p.edit(updated);
      p.close();
    } catch {
      setFailed(true);
    }
  };
  return (
    <>
      <div className="grid min-w-0 gap-4">
        <SelectInput
          label={t('apppage.tailnetService')}
          value={target.name}
          options={plan.services.map((s) => ({ label: s.name, value: s.name }))}
          onChange={(v) => {
            setChosen(v);
            setPort(undefined);
          }}
        />
        <div className="grid gap-3 sm:grid-cols-[1fr_9rem]">
          <TextInput
            mono
            label={t('apppage.tailnetHost')}
            value={hostname}
            onInput={setHostname}
            placeholder="my-app"
            error={hostname && invalid === 'hostname' ? t('apppage.tailnetBadName') : undefined}
          />
          <TextInput
            mono
            label={t('apppage.tailnetPort')}
            value={settings.port}
            onInput={setPort}
            placeholder="8080"
            error={settings.port && invalid === 'port' ? t('apppage.tailnetBadPort') : undefined}
          />
        </div>
        {secrets.fault ? (
          <FaultNotice of={secrets} />
        ) : (
          <SelectInput
            label={t('apppage.tailnetKey')}
            value={secret}
            options={options}
            onChange={setSecret}
            placeholder={t('apppage.tailnetPick')}
            description={t('apppage.tailnetKeyHelp')}
          />
        )}
        <div className="flex flex-wrap items-center gap-3 -mt-2">
          <a href="/secrets" target="_blank" rel="noopener" className="text-mark hover:underline">
            {t('apppage.tailnetSecrets')}
          </a>
          <Button size="sm" variant="ghost" onClick={() => secrets.refetch()} working={secrets.loading}>
            <RefreshIcon aria-hidden="true" />
            {t('apps.refresh')}
          </Button>
        </div>
        {target.published ? <Notice tone="warn">{t('apppage.tailnetRemove', { name: target.name })}</Notice> : null}
        {failed ? <Notice tone="fail">{t('apppage.tailnetInvalid')}</Notice> : null}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={p.close}>
          {t('apps.cancel')}
        </Button>
        <Button data-tailnet-apply="" disabled={!!invalid || !options.some((o) => o.value === secret)} onClick={apply}>
          {t('apppage.tailnetApply')}
        </Button>
      </DialogFooter>
    </>
  );
}
