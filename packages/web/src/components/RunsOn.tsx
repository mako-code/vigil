/**
 * A build's Runs on: a server of the fleet (`server_id`), a build machine of Settings › Build machines
 * (`build_machine`, by its name), or neither, Core's own host (for builds an admin set up). One setting for the person,
 * two fields for Core: the picker sets one and clears the other.
 *
 *   <RunsOnRow d={draft} />          the settings row (a select grouped into servers and build machines)
 *   runsOnWords(config)               { label, href? } for a header fact or a details row
 *   useBuildMachines()                Settings › Build machines' list, read once a session
 *   refreshBuildMachines()            read it again (Settings › Build machines, after a change)
 */
import type { ReactNode } from 'react';
import { Select, SelectContent, SelectGroup, SelectGroupLabel, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { read } from '../lib/api';
import { signal, useValue } from '../lib/signal';
import { store, useUser } from '../lib/store';
import { hrefOf } from '../lib/paths';
import { useCanChange } from '../lib/access';
import { FormRow } from './ConfigForm';
import { t } from '../i18n';

export interface MachineItem {
  name: string;
  kind: 'agent' | 'aws';
  description: string;
  any_build: boolean;
  builds: number;
}

const machines = signal<MachineItem[]>([]);
let asked = false;

/** read the build machines again */
export function refreshBuildMachines(): void {
  asked = true;
  read('ListBuildMachines').then(
    (l) => machines.set(Array.isArray(l) ? l : []),
    () => {},
  );
}

/** the build machines (read once a session; empty until read) */
export function useBuildMachines(): MachineItem[] {
  if (!asked) refreshBuildMachines();
  return useValue(machines);
}

/** a build machine's kind in words */
export const machineKindWords = (k: string): string => (k === 'aws' ? t('build.machineAws') : t('build.machineAgent'));

const CORE = '';
const enc = (c: { server_id?: string; build_machine?: string }) =>
  c.build_machine ? `machine:${c.build_machine}` : c.server_id ? `server:${c.server_id}` : CORE;

/** Where a build runs, in words, with the page it opens (a server's, or Settings › Build machines). */
export function runsOnWords(c: { server_id?: string; build_machine?: string } | undefined): { label: string; href?: string } {
  if (c?.build_machine) return { label: c.build_machine, href: '/settings/builds' };
  if (c?.server_id) return { label: store.nameOf('Server', c.server_id) ?? c.server_id, href: hrefOf('Server', c.server_id) };
  return { label: t('build.coresOwnHost') };
}

interface Option {
  value: string;
  label: string;
  hint?: string;
  group?: string;
}

/** The settings row: Core's own host, a server, or a build machine. */
export function RunsOnRow(p: { d: { draft: Record<string, any>; set: (k: string, v: any) => void } }): ReactNode {
  const user = useUser();
  const admin = !!(user?.admin || user?.super_admin);
  const list = useBuildMachines();
  const servers = useValue(store.lists).Server;
  const canChange = useCanChange();
  const now = enc(p.d.draft);
  const out: Option[] = [];
  // Core's own host: for an admin's builds; shown to others only when it is what the build says now
  if (admin || now === CORE) out.push({ value: CORE, label: t('build.coresOwnHost'), hint: admin ? undefined : t('build.adminsOnly') });
  for (const s of servers.filter((x) => !x.template))
    out.push({
      value: `server:${s.id}`,
      label: s.name,
      group: t('build.groupServers'),
      hint: s.state === 'Ok' ? undefined : t('build.notConnected'),
    });
  for (const m of list) {
    if (!(admin || m.any_build) && now !== `machine:${m.name}`) continue;
    out.push({ value: `machine:${m.name}`, label: m.name, group: t('build.groupMachines'), hint: machineKindWords(m.kind) });
  }
  // a value the lists do not hold (a server or machine since removed) stays, by its name
  if (now && !out.some((o) => o.value === now)) out.push({ value: now, label: now.replace(/^\w+:/, ''), hint: t('build.notThere') });
  const groups = [...new Set(out.map((o) => o.group ?? ''))];
  const chosen = out.find((o) => o.value === now);
  return (
    <FormRow label={t('build.runsOn')} description={t('build.runsOnLine')}>
      {canChange ? (
        <Select<string>
          items={out.map((o) => ({ value: o.value, label: o.label }))}
          value={now}
          onValueChange={(v) => {
            if (v === null) return;
            p.d.set('server_id', v.startsWith('server:') ? v.slice(7) : '');
            p.d.set('build_machine', v.startsWith('machine:') ? v.slice(8) : '');
          }}
        >
          <SelectTrigger aria-label={t('build.runsOn')} className="w-full max-w-[560px] min-w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {groups.map((g) => (
              <SelectGroup key={g || 'core'}>
                {g ? <SelectGroupLabel>{g}</SelectGroupLabel> : null}
                {out
                  .filter((o) => (o.group ?? '') === g)
                  .map((o) => (
                    <SelectItem key={o.value || 'core'} value={o.value}>
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="truncate">{o.label}</span>
                        {o.hint ? <span className="text-meta text-muted-foreground">{o.hint}</span> : null}
                      </span>
                    </SelectItem>
                  ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="text-ui text-foreground">{chosen?.label ?? runsOnWords(p.d.draft).label}</span>
      )}
    </FormRow>
  );
}
