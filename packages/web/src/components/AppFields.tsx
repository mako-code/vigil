/**
 * The app settings that the plain ConfigForm rows can't hold: where it runs (a server, or a swarm through its
 * manager), the extra env files (rows of a path and whether a change to it counts), the config files its services
 * read (a path, the services, and what a change to it needs), and the registry it logs in to before pulling (a
 * provider and one of the accounts on it). Also what changed in the tracked files since the last deploy.
 */
import { useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Switch } from '@/etro/ui/switch';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { MultiSelect, MultiSelectContent, MultiSelectItem, MultiSelectList } from '@/etro/ui/multi-select';
import { SelectionInput } from './SelectionInput';
import { CloseIcon, PlusIcon } from '@/etro/ui/icons';
import { read } from '../lib/api';
import { store, useList, useUser } from '../lib/store';
import { useValue } from '../lib/signal';
import { withHidden, type PickOption } from '../lib/pick-options';
import { useRead, useFaultShown } from '../lib/reads';
import { useCanChange } from '../lib/access';
import { FormRow, SelectRow, TextField, type Draft } from './ConfigForm';
import { t } from '../i18n';

/** The server a swarm's work goes through: the manager Core last reached, else its first. */
export const managerOf = (swarmId: string): string => {
  const sw = store.lists().Swarm.find((x) => x.id === swarmId);
  return (sw?.info?.manager_server_id as string | undefined) ?? (sw?.info?.server_ids as string[] | undefined)?.[0] ?? '';
};

/** A server, or a swarm (docker stack deploy through its manager). Picking a swarm sets the server to its manager. */
export function WhereRows({ d }: { d: Draft }) {
  const serverList = useList('Server');
  const swarmList = useList('Swarm');
  const canChange = useCanChange();
  const user = useUser();
  const loaded = useValue(store.loaded);
  // the one it is on may be one this person can't view: then it is said so, never by its raw id, and it stays a choice
  // (an admin views them all: there an id with no row is a thing that is gone)
  const [on] = useState({ server: d.draft.server_id as string, swarm: d.draft.swarm_id as string });
  const seen = !loaded || !!(user?.admin || user?.super_admin);
  const named = (options: PickOption[], ids: string[], hidden: string) => (seen ? options : withHidden(options, ids, hidden));
  const where = d.draft.swarm_id ? 'swarm' : 'server';
  // a server whose agent runs with Docker off cannot run an app: not offered (the one it is on stays, to be moved off)
  const servers = serverList
    .filter((x) => x.info.docker !== false || x.id === d.draft.server_id)
    .map((x) => ({ value: x.id, label: x.name }));
  const swarms = swarmList.map((x) => ({ value: x.id, label: x.name }));
  const pickSwarm = (id: string) => {
    d.set('swarm_id', id);
    const m = managerOf(id);
    if (m) d.set('server_id', m);
  };
  const manager = serverList.find((x) => x.id === d.draft.server_id)?.name;
  return (
    <>
      {swarmList.length || d.draft.swarm_id ? (
        <FormRow label={t('parts.runsOn')} description={t('parts.oneServerSDockerWith')}>
          <SegmentedControl
            aria-label={t('parts.runsOn')}
            size="sm"
            value={where}
            disabled={!canChange}
            onValueChange={(v) => (v === 'server' ? d.set('swarm_id', '') : pickSwarm(swarmList[0]?.id ?? ''))}
          >
            <SegmentedControlItem value="server">{t('parts.aServer')}</SegmentedControlItem>
            <SegmentedControlItem value="swarm">{t('parts.aSwarm')}</SegmentedControlItem>
          </SegmentedControl>
        </FormRow>
      ) : null}
      {where === 'swarm' ? (
        <SelectRow
          d={{ draft: d.draft, set: (_k: string, v: string) => pickSwarm(v) }}
          k="swarm_id"
          label={t('parts.swarm')}
          options={named(swarms, [on.swarm, d.draft.swarm_id], t('parts.hiddenSwarm'))}
          line={manager ? t('parts.deployedThroughItsManagerManager', { manager }) : t('parts.noManagerOfThisSwarm')}
          dependent
        />
      ) : (
        <SelectRow
          d={d}
          k="server_id"
          label={t('parts.server')}
          options={named(servers, [on.server, d.draft.server_id], t('parts.hiddenServer'))}
          line={t('parts.theHostWhoseDockerRuns')}
        />
      )}
    </>
  );
}

/**
 * Stable keys for a list of rows that a draft holds (one per row, kept while rows are edited, renewed when the list is
 * replaced), so a row's controls keep their own state when a row above them goes.
 */
function useRowKeys(len: number, prefix: string) {
  const n = useRef(0);
  const next = () => `${prefix}${n.current++}`;
  const [keys, setKeys] = useState<string[]>(() => Array.from({ length: len }, next));
  let now = keys;
  if (keys.length !== len) {
    now = Array.from({ length: len }, (_, i) => keys[i] ?? next());
    setKeys(now);
  }
  return {
    keys: now,
    drop: (i: number) => setKeys((k) => k.filter((_, j) => j !== i)),
    add: () => setKeys((k) => [...k, next()]),
  };
}

/** a row's remove button, and the list's add: they only edit, so a page the person may only read hides them */
const EDIT_ONLY = 'in-data-readonly:hidden';

/** why a list of files cannot be saved yet: a row with no path in it (each such row says so too) */
export const filesHold = (rows: { path: string }[] | undefined) =>
  rows?.some((r) => !r.path.trim()) ? t('parts.nameTheFileOrRemove') : undefined;

/** Env files beside the main one: `--env-file` each, in order (a later one wins). */
export function EnvFilesRow({ d }: { d: Draft }) {
  const rows = (d.draft.env_files ?? []) as { path: string; track: boolean }[];
  const k = useRowKeys(rows.length, 'ef');
  const canChange = useCanChange();
  const put = (i: number, patch: Partial<{ path: string; track: boolean }>) =>
    d.set(
      'env_files',
      rows.map((r, j) => (j === i ? { ...r, ...patch } : r)),
    );
  const remove = (i: number) => {
    k.drop(i);
    d.set(
      'env_files',
      rows.filter((_, j) => j !== i),
    );
  };
  const add = () => {
    k.add();
    d.set('env_files', [...rows, { path: '', track: true }]);
  };
  return (
    <FormRow label={t('parts.moreEnvFiles')} description={t('parts.passedAfterTheMainOne')} layout="stack">
      <div className="grid w-full gap-2">
        {rows.map((r, i) => (
          <div key={k.keys[i]} className="flex min-w-0 flex-wrap items-center gap-3">
            <TextField
              ariaLabel={t('parts.envFileN', { n: i + 1 })}
              value={r.path}
              onInput={(v) => put(i, { path: v })}
              placeholder="secrets.env"
              mono
              disabled={!canChange}
              className="max-w-md min-w-40 flex-1"
            />
            <label className="inline-flex items-center gap-2 text-ui">
              <Switch
                checked={r.track}
                onCheckedChange={(v) => put(i, { track: v })}
                disabled={!canChange}
                aria-label={t('parts.trackChangesToPath', { path: r.path || t('parts.thisFile') })}
              />
              <span aria-hidden="true">{t('parts.trackChanges')}</span>
            </label>
            <Button
              variant="ghost"
              size="icon-sm"
              className={EDIT_ONLY}
              aria-label={t('parts.removePath', { path: r.path || t('parts.thisEnvFile') })}
              title={t('parts.removePath', { path: r.path || t('parts.thisEnvFile') })}
              onClick={() => remove(i)}
            >
              <CloseIcon aria-hidden="true" />
            </Button>
            {r.path.trim() ? null : <p className="basis-full text-meta text-warning-text">{t('parts.nameTheFileOrRemove')}</p>}
          </div>
        ))}
        <div className={EDIT_ONLY}>
          <Button variant="ghost" size="sm" onClick={add}>
            <PlusIcon aria-hidden="true" />
            {t('parts.addAnEnvFile')}
          </Button>
        </div>
      </div>
    </FormRow>
  );
}

type FileRequires = 'None' | 'Restart' | 'Redeploy';
interface ConfigFile {
  path: string;
  services: string[];
  requires: FileRequires;
}

/**
 * Files the services read beside the compose files (an nginx.conf, a config.toml): a path relative to the run
 * directory, the services it applies to (none: every service), and what a change to it needs at Deploy if changed.
 * Core keeps only a digest of each, never its contents.
 */
export function ConfigFilesRow({ d, services }: { d: Draft; services: string[] }) {
  const rows = (d.draft.watch_files ?? []) as ConfigFile[];
  const k = useRowKeys(rows.length, 'cf');
  const canChange = useCanChange();
  const put = (i: number, patch: Partial<ConfigFile>) =>
    d.set(
      'watch_files',
      rows.map((r, j) => (j === i ? { ...r, ...patch } : r)),
    );
  const remove = (i: number) => {
    k.drop(i);
    d.set(
      'watch_files',
      rows.filter((_, j) => j !== i),
    );
  };
  const add = () => {
    k.add();
    d.set('watch_files', [...rows, { path: '', services: [], requires: 'Restart' }]);
  };
  // the app's services, and any a saved row names that the files no longer declare
  const options = (r: ConfigFile) => [...new Set([...services, ...r.services])];
  return (
    <FormRow label={t('parts.configFiles')} description={t('parts.filesTheServicesReadRelative')} layout="stack">
      <div className="grid w-full gap-2">
        {rows.map((r, i) => (
          <div key={k.keys[i]} className="flex min-w-0 flex-wrap items-center gap-3">
            <TextField
              ariaLabel={t('parts.configFileN', { n: i + 1 })}
              value={r.path}
              onInput={(v) => put(i, { path: v })}
              placeholder="nginx.conf"
              mono
              disabled={!canChange}
              className="max-w-xs min-w-36 flex-1"
            />
            <div className="max-w-xs min-w-44 flex-1">
              <MultiSelect<string>
                items={options(r)}
                value={r.services}
                onValueChange={(v) => put(i, { services: v })}
                disabled={!canChange}
              >
                <SelectionInput
                  label={t('parts.servicesThatReadPath', { path: r.path || t('parts.thisFile') })}
                  placeholder={t('parts.everyService')}
                />
                <MultiSelectContent>
                  <MultiSelectList>
                    {(s: string) => (
                      <MultiSelectItem key={s} value={s} className="font-mono">
                        {s}
                      </MultiSelectItem>
                    )}
                  </MultiSelectList>
                </MultiSelectContent>
              </MultiSelect>
            </div>
            <SegmentedControl
              aria-label={t('parts.whenPathChanges', { path: r.path || t('parts.thisFile') })}
              size="sm"
              value={r.requires}
              disabled={!canChange}
              onValueChange={(v) => put(i, { requires: v as FileRequires })}
            >
              <SegmentedControlItem value="None">{t('parts.none')}</SegmentedControlItem>
              <SegmentedControlItem value="Restart">{t('parts.restart')}</SegmentedControlItem>
              <SegmentedControlItem value="Redeploy">{t('parts.redeploy')}</SegmentedControlItem>
            </SegmentedControl>
            <Button
              variant="ghost"
              size="icon-sm"
              className={EDIT_ONLY}
              aria-label={t('parts.removePath', { path: r.path || t('parts.thisConfigFile') })}
              title={t('parts.removePath', { path: r.path || t('parts.thisConfigFile') })}
              onClick={() => remove(i)}
            >
              <CloseIcon aria-hidden="true" />
            </Button>
            {r.path.trim() ? null : <p className="basis-full text-meta text-warning-text">{t('parts.nameTheFileOrRemove')}</p>}
          </div>
        ))}
        <div className={EDIT_ONLY}>
          <Button variant="ghost" size="sm" onClick={add}>
            <PlusIcon aria-hidden="true" />
            {t('parts.addAConfigFile')}
          </Button>
        </div>
      </div>
    </FormRow>
  );
}

export interface FileChange {
  path: string;
  kind: 'env' | 'config';
  /** changed, gone (it was there at the deploy), or tracked since the deploy */
  how: 'changed' | 'gone' | 'new';
  /** what Deploy if changed does about it ("restarts web"), in words */
  needs: string;
}

/**
 * The tracked files (env files with Track changes, config files) that differ from the last deploy, as Core's digests
 * say (the file dependencies; the same rule as DeployAppIfChanged). No record of the last deploy claims
 * nothing.
 */
export function fileChanges(app: any): FileChange[] {
  const deployed = app?.info?.deployed_file_digests as Record<string, string | null> | undefined;
  const latest = (app?.info?.latest_file_digests ?? {}) as Record<string, string | null>;
  if (!deployed) return [];
  const cfg = app.config ?? {};
  const compose = new Set<string>(cfg.files?.length ? cfg.files : ['compose.yaml']);
  const env = [...new Set<string>((cfg.env_files ?? []).filter((f: any) => f.track && f.path).map((f: any) => f.path))].filter(
    (x) => !compose.has(x),
  );
  const config = ((cfg.watch_files ?? []) as ConfigFile[]).filter((f) => f.path && !compose.has(f.path) && !env.includes(f.path));
  const how = (path: string): FileChange['how'] | undefined =>
    !(path in deployed) ? 'new' : (latest[path] ?? null) === deployed[path] ? undefined : latest[path] == null ? 'gone' : 'changed';
  // the services a config file names, or all of them (a select in both languages: never a glued phrase)
  const who = (xs: string[]) => ({ all: xs.length ? 'no' : 'yes', services: xs.join(', ') });
  const out: FileChange[] = [];
  for (const path of env) {
    const h = how(path);
    if (h) out.push({ path, kind: 'env', how: h, needs: t('parts.redeploysTheApp') });
  }
  for (const f of config) {
    const h = how(f.path);
    if (!h) continue;
    const needs =
      h === 'new'
        ? t('parts.redeploysTheApp')
        : f.requires === 'None'
          ? t('parts.recordedOnlyNothingRestarts')
          : f.requires === 'Redeploy'
            ? t('apppage.composeRedeploysServices', who(f.services))
            : t('apppage.composeRestartsServices', who(f.services));
    out.push({ path: f.path, kind: 'config', how: h, needs });
  }
  return out;
}

/** The registry to log in to before pulling: a provider, then one of the accounts Core has on it. */
export function RegistryRows({ d }: { d: Draft }) {
  const registries = useRead(() => read('ListRegistryAccountsFromConfig'), [], {
    fallback: [],
  });
  useFaultShown(registries.fault);
  const canChange = useCanChange();
  const list = registries.value ?? [];
  const cur = (d.draft.registry ?? '') as string;
  const domains = [...new Set([...list.map((r) => r.domain), ...(cur ? [cur] : [])])];
  const accounts = list.find((r) => r.domain === cur)?.accounts ?? [];
  const account = (d.draft.registry_account ?? '') as string;
  const registryOptions = [
    { value: '', label: domains.length ? t('parts.nonePullAsAnyone') : t('parts.noneNoRegistryAccountsYet') },
    ...domains.map((x) => ({ value: x, label: x })),
  ];
  const accountOptions = [
    { value: '', label: t('parts.none') },
    ...accounts.map((a) => ({ value: a.username, label: a.username })),
    ...(account && !accounts.some((a) => a.username === account) ? [{ value: account, label: account }] : []),
  ];
  return (
    <>
      <FormRow
        label={t('parts.registry')}
        description={
          registries.fault ? (
            <span role="alert" className="text-destructive-text">
              {t('apppage.composeRegistriesNotRead', { why: registries.fault.message })}{' '}
              <Button variant="link" size="xs" onClick={registries.refetch}>
                {t('parts.tryAgain')}
              </Button>
            </span>
          ) : (
            t('parts.loggedInToBeforePulling')
          )
        }
      >
        <PlainSelect
          ariaLabel={t('parts.registry')}
          value={cur}
          options={registryOptions}
          disabled={!canChange}
          onChange={(v) => {
            d.set('registry', v);
            d.set('registry_account', '');
          }}
        />
      </FormRow>
      {cur ? (
        <FormRow
          label={t('parts.account')}
          description={accounts.length ? undefined : t('parts.noAccountOnRegistryProvider', { registry: cur })}
          dependent
        >
          <PlainSelect
            ariaLabel={t('parts.registryAccount')}
            value={account}
            options={accountOptions}
            disabled={!canChange}
            onChange={(v) => d.set('registry_account', v)}
          />
        </FormRow>
      ) : null}
    </>
  );
}

/** Etro's Select over plain options (a row's own control, outside a draft's field) */
function PlainSelect(p: {
  ariaLabel: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <Select<string> items={p.options} value={p.value} onValueChange={(v) => v !== null && p.onChange(v)} disabled={p.disabled}>
      <SelectTrigger aria-label={p.ariaLabel} className="w-full min-w-48">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {p.options.map((o) => (
          <SelectItem key={o.value || '·none'} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
