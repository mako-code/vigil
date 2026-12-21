/**
 * Where an app or a deployment reads its secrets, and the notice that one changed since it was deployed
 * (docs/site/secrets/using-secrets.md):
 *
 *   SecretsSettings      its Settings' "Secrets" section: the environment (one of those the person may Use, or its
 *                        server's or swarm's), the folder `${{ secrets.NAME }}` is looked for in first, and what happens when a
 *                        secret it uses changes (tell me: an amber notice; redeploy: `deploy_on.secret_change`)
 *   HostSecretsSettings  a server's or a swarm's "Secrets" section: the environment what runs on it reads
 *   SecretsChangedChip   the amber chip in its header: how many changed; a press lists them, each opens its page
 *   SecretsChangedMark   the same in a list row (inside the row's link: words only, the names in its title)
 *   SecretsChangedNotice its Overview's notice naming them, with the page's own Redeploy when the person may
 *
 * Core says which: `info.secrets_changed` (the references it was deployed with whose value is another now).
 */
import { useState, type ReactNode } from 'react';
import { secretRef } from '@vigil/shared';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Input } from '@/etro/ui/input';
import { Badge } from '@/etro/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/etro/ui/dropdown-menu';
import { ChevronDownIcon, KeyRoundIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { FormRow, FormSection } from './ConfigForm';
import { FaultNotice } from './FaultNotice';
import { Notice } from './Notice';
import { A, go } from '../lib/router';
import { list } from '../lib/format';
import { useRead } from '../lib/reads';
import { useCanChange } from '../lib/access';
import { holds, listEnvironments, listUses, normFolder, secretHref, type SecretEnv } from '../lib/secret-api';
import { t, Msg } from '../i18n';

type Draft = { draft: Record<string, any>; set: (k: any, v: any) => void };
type Kind = 'App';
type Option = { value: string; label: string; hint?: string };

/** The environments, chosen from: each with what keeps it apart (not the person's to use, protected, gone). */
function EnvSelect({ value, options, onChange }: { value: string; options: Option[]; onChange: (v: string) => void }) {
  const canChange = useCanChange();
  return (
    <Select
      items={options.map((o) => ({ value: o.value, label: o.label }))}
      value={value}
      onValueChange={(v) => onChange((v as string | null) ?? '')}
      disabled={!canChange}
    >
      <SelectTrigger aria-label={t('secretuse.environment')} className="w-full max-w-[560px] min-w-48">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value || '\u0000'} value={o.value}>
            {o.label}
            {o.hint ? <span className="ms-auto ps-3 text-meta text-muted-foreground">{o.hint}</span> : null}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const useEnvironments = () => useRead(() => listEnvironments().then((r) => r.environments), []);

/** The "Secrets" section of an app's or a deployment's Settings. */
export function SecretsSettings({ d, saved }: { d: Draft; saved: Record<string, any> }) {
  const canChange = useCanChange();
  const envs = useEnvironments();
  const all: SecretEnv[] = envs.value ?? [];
  const onSwarm = !!d.draft.swarm_id;
  const env = (d.draft.secret_environment ?? '') as string;
  const options: Option[] = [{ value: '', label: onSwarm ? t('secretuse.fromItsSwarm') : t('secretuse.fromItsServer') }];
  for (const e of all) {
    const mine = holds(e.may, 'Operate');
    const kept = e.slug === env || e.slug === saved.secret_environment;
    if (!mine && !kept) continue;
    options.push({
      value: e.slug,
      label: e.base ? t('secretuse.baseOnly') : e.name,
      hint: !mine ? t('secretuse.youMayNotUseIt') : e.protected ? t('secretuse.protected') : undefined,
    });
  }
  // an environment it names that is gone: listed, so the person sees what it says and can choose another
  if (env && envs.value && !all.some((e) => e.slug === env)) options.push({ value: env, label: env, hint: t('secretuse.noLongerThere') });
  const chosen = all.find((e) => e.slug === env);
  const folder = (d.draft.secret_path ?? '/') as string;
  const folderOk = normFolder(folder) === folder;
  const redeploy = !!d.draft.deploy_on?.secret_change;
  const envLine: ReactNode = envs.fault ? (
    <FaultNotice of={envs} inline />
  ) : env && envs.value && !chosen ? (
    <span className="text-warning-text">{t('secretuse.envGone', { slug: env })}</span>
  ) : chosen && !holds(chosen.may, 'Operate') ? (
    t('secretuse.envNotYours')
  ) : !env ? (
    onSwarm ? (
      t('secretuse.envFromSwarmLine')
    ) : (
      t('secretuse.envFromServerLine')
    )
  ) : chosen?.base ? (
    t('secretuse.envBaseLine')
  ) : (
    t('secretuse.envLine', { name: chosen?.name ?? env })
  );
  return (
    <FormSection title={t('secretuse.secrets')} description={t('secretuse.sectionLine')}>
      <FormRow label={t('secretuse.environment')} description={envLine}>
        <EnvSelect value={env} options={options} onChange={(v) => d.set('secret_environment', v)} />
      </FormRow>
      <FormRow
        label={t('secretuse.folder')}
        description={
          folderOk ? (
            <Msg
              k="secretuse.folderLine"
              values={{ ref: secretRef('NAME'), abs: secretRef('/shop/NAME'), code: (inner) => <code className="font-mono">{inner}</code> }}
            />
          ) : (
            <span role="alert" className="text-destructive-text">
              {t('secretuse.folderBad')}
            </span>
          )
        }
      >
        <Input
          aria-label={t('secretuse.folder')}
          disabled={!canChange}
          aria-invalid={!folderOk || undefined}
          value={folder}
          onChange={(e) => d.set('secret_path', e.currentTarget.value.trim() === '' ? '/' : e.currentTarget.value)}
          placeholder="/"
          className="w-full max-w-[560px] font-mono"
          spellCheck={false}
        />
      </FormRow>
      <FormRow label={t('secretuse.whenASecretChanges')} description={redeploy ? t('secretuse.redeployLine') : t('secretuse.tellMeLine')}>
        <SegmentedControl<string>
          size="sm"
          aria-label={t('secretuse.whenASecretChanges')}
          disabled={!canChange}
          value={redeploy ? 'redeploy' : 'tell'}
          onValueChange={(v) => d.set('deploy_on', { ...(d.draft.deploy_on ?? {}), secret_change: v === 'redeploy' })}
        >
          <SegmentedControlItem value="tell">{t('secretuse.tellMe')}</SegmentedControlItem>
          <SegmentedControlItem value="redeploy">{t('secretuse.redeploy')}</SegmentedControlItem>
        </SegmentedControl>
      </FormRow>
    </FormSection>
  );
}

/**
 * The "Secrets" section of a server's or a swarm's Settings: the environment the apps and deployments on it read
 * (`secret_environment`), unless one chooses its own. The base values, or one of the environments the person may Use
 * (an environment it names already stays listed, with why). No folder and no redeploy choice: those are an app's own.
 */
export function HostSecretsSettings({ d, saved, kind }: { d: Draft; saved: Record<string, any>; kind: 'Server' | 'Swarm' }) {
  const envs = useEnvironments();
  const all: SecretEnv[] = envs.value ?? [];
  const env = (d.draft.secret_environment ?? '') as string;
  const chosen = all.find((e) => e.slug === env);
  const options: Option[] = [{ value: '', label: t('secretuse.baseOnly') }];
  for (const e of all) {
    const mine = holds(e.may, 'Operate');
    const kept = e.slug === env || e.slug === saved.secret_environment;
    // the base environment is the empty choice above, unless the config names it by its slug
    if ((e.base && !kept) || (!mine && !kept)) continue;
    options.push({
      value: e.slug,
      label: e.base ? t('secretuse.baseOnly') : e.name,
      hint: !mine ? t('secretuse.youMayNotUseIt') : e.protected ? t('secretuse.protected') : undefined,
    });
  }
  if (env && envs.value && !all.some((e) => e.slug === env)) options.push({ value: env, label: env, hint: t('secretuse.noLongerThere') });
  const envLine: ReactNode = envs.fault ? (
    <FaultNotice of={envs} inline />
  ) : env && envs.value && !chosen ? (
    <span className="text-warning-text">{t('secretuse.envGone', { slug: env })}</span>
  ) : chosen && !holds(chosen.may, 'Operate') ? (
    t('secretuse.envNotYours')
  ) : !env || chosen?.base ? (
    t('secretuse.hostEnvBaseLine', { kind })
  ) : (
    t('secretuse.hostEnvLine', { kind, name: chosen?.name ?? env })
  );
  return (
    <FormSection title={t('secretuse.secrets')} description={t('secretuse.hostSectionLine', { kind })}>
      <FormRow label={t('secretuse.environment')} description={envLine}>
        <EnvSelect value={env} options={options} onChange={(v) => d.set('secret_environment', v)} />
      </FormRow>
    </FormSection>
  );
}

/** The changed names of a resource with the page each opens (a name that cannot be matched opens the Secrets place). */
async function linksOf(type: Kind, id: string, names: string[]) {
  // best-effort: a name whose secret cannot be looked up still opens the Secrets place
  const uses = await listUses().catch(() => []);
  const mine = uses.filter((u) => u.target.type === type && u.target.id === id);
  return names.map((name) => {
    const u = mine.find((x) => x.ref === name) ?? mine.find((x) => x.key === name || x.name === name);
    return { name, href: u ? secretHref(u.id) : '/secrets' };
  });
}

/** The amber chip in an app's or a deployment's header: a press lists the names, each opens its secret's page. */
export function SecretsChangedChip({ type, id, names }: { type: Kind; id: string; names: string[] }) {
  const [links, setLinks] = useState<{ name: string; href: string }[] | null>(null);
  if (!names.length) return null;
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) void linksOf(type, id, names).then(setLinks);
      }}
    >
      <DropdownMenuTrigger
        title={list(names)}
        data-secrets-changed={names.length}
        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm border border-warning/60 bg-warning/14 px-1.5 text-meta font-medium text-foreground outline-none hover:bg-warning/20 focus-visible:focus-ring dark:border-warning/40"
      >
        <KeyRoundIcon aria-hidden="true" className="size-3.5 text-warning-text" />
        <span className="tabular-nums">{t('secretuse.nChanged', { n: names.length })}</span>
        <ChevronDownIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('secretuse.changedSinceItsDeploy')}</DropdownMenuLabel>
          {(links ?? names.map((name) => ({ name, href: '' }))).map((l) => (
            <DropdownMenuItem key={l.name} disabled={!l.href} onClick={() => l.href && go(l.href)}>
              <code className="font-mono">{l.name}</code>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** In a list row (inside the row's own link): the key and how many, amber; its words and the names in its title. */
export function SecretsChangedMark({ names, lead }: { names?: string[]; lead?: boolean }) {
  if (!names?.length) return null;
  return (
    // `lead`: first in its cell, so a narrow column cuts the words after it, never the mark
    <span
      className={cn('inline-flex items-center gap-0.5 text-meta text-warning-text', lead ? 'me-1.5 shrink-0' : 'ms-1.5')}
      title={`${t('secretuse.nChanged', { n: names.length })}: ${list(names)}`}
      aria-label={t('secretuse.nChanged', { n: names.length })}
      data-secrets-changed={names.length}
    >
      <KeyRoundIcon aria-hidden="true" className="size-3.5" />
      <span className="tabular-nums">{names.length}</span>
    </span>
  );
}

/** An Overview's notice: which secrets changed since the deploy, with the page's own deploy button (when the person may). */
export function SecretsChangedNotice({ type, id, names, action }: { type: Kind; id: string; names: string[]; action?: ReactNode }) {
  const key = names.join('\n');
  const links = useRead(() => linksOf(type, id, names), names.length ? [type, id, key] : null);
  if (!names.length) return null;
  const ls = links.value ?? names.map((name) => ({ name, href: '' }));
  return (
    <Notice icon={KeyRoundIcon} tone="warn" action={action}>
      <span className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-1" data-secrets-changed={names.length}>
        <span>{t('secretuse.noticeWords', { n: names.length })}</span>
        {ls.map((l) =>
          l.href ? (
            <A key={l.name} href={l.href} morph={false} className="text-mark underline-offset-4 hover:underline">
              <Badge variant="outline" className="font-mono">
                {l.name}
              </Badge>
            </A>
          ) : (
            <Badge key={l.name} variant="outline" className="font-mono">
              {l.name}
            </Badge>
          ),
        )}
      </span>
    </Notice>
  );
}
