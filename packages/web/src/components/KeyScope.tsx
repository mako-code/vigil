/**
 * Making an API key with its scope: one dialog for Your account › API keys, a service user's API keys (Settings › Users)
 * and Settings › AI clients. Its name; its access (View only, View and operate, Manage, with one line on what the
 * chosen one means); where it reaches (all resources, or the chosen resources and tags); the networks it is taken
 * from; when it ends (the security policy may ask for an expiry and cap it: only the choices it allows are offered). A
 * key's scope is never widened afterwards: to change it, make a new key.
 *
 *   <MakeKeyDialog open={open} onClose={…} name="" forUser={serviceUserId} onMade={(k) => …} />
 *   keyScopeWords(k)   "View and operate on 2 resources and the tag prod" (a row of a keys list)
 *   keyAccessWord(k)   "View and operate"      keyWhereWords(k)   "all resources"
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Label } from '@/etro/ui/label';
import { MultiSelect, MultiSelectContent, MultiSelectItem, MultiSelectList } from '@/etro/ui/multi-select';
import { SelectionInput } from './SelectionInput';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { TagInput } from '@/etro/ui/tag-input';
import type { KeyAccess, ResourceType } from '@vigil/shared';
import { read, write } from '../lib/api';
import { kindNames } from '../lib/kinds';
import { list } from '../lib/format';
import { useRead } from '../lib/reads';
import { useValue } from '../lib/signal';
import { store } from '../lib/store';
import { TextField } from './ConfigForm';
import { t } from '../i18n';

/** a key Core just made: its secret is shown this once */
export interface MadeKey {
  key: string;
  secret: string;
  name: string;
  access: KeyAccess;
  where: { resources?: { type: ResourceType; id: string }[]; tags?: string[] };
}

const ACCESS_LINE: Record<KeyAccess, () => string> = {
  View: () => t('parts.itLooksListsStatesLogs'),
  Operate: () => t('parts.itLooksAndRunsDeploy'),
  Manage: () => t('parts.everythingYouCanDoAdmin'),
};
const ACCESSES: KeyAccess[] = ['View', 'Operate', 'Manage'];

/** the types a key can be limited to, in the order the sidebar lists them */
const SCOPE_TYPES: ResourceType[] = ['Server', 'Swarm', 'App', 'Sandbox', 'Build', 'Workflow'];

/** Where a key reaches, in words: "all resources", "2 resources and the tag prod". */
export function keyWhereWords(k: { where?: MadeKey['where'] }): string {
  const n = k.where?.resources?.length ?? 0;
  const tags = (k.where?.tags ?? []).map((id) => store.tags().find((it) => it.id === id)?.name ?? id);
  if (!n && !tags.length) return t('parts.allResources2');
  return list(
    [
      n ? t('count.resource', { n }) : '',
      tags.length ? `${tags.length === 1 ? t('parts.theTag') : t('parts.theTags')} ${tags.join(', ')}` : '',
    ].filter(Boolean),
  );
}
/** A key's access in words: "View and operate". */
export const keyAccessWord = (k: { access?: KeyAccess }) => t('parts.keyAccess', { access: k.access ?? 'Manage' });
/** "View and operate on 2 resources and the tag prod" */
export const keyScopeWords = (k: { access?: KeyAccess; where?: MadeKey['where'] }) =>
  t('parts.keyaccesswordOnKeywherewords', { keyAccessWord: keyAccessWord(k), keyWhereWords: keyWhereWords(k) });

type Option = { value: string; label: string };

/** a question of the dialog: its label over its control, a quiet line under it */
function Ask({ label, id, line, children }: { label: string; id?: string; line?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      {id ? <Label htmlFor={id}>{label}</Label> : <span className="text-ui font-medium text-foreground">{label}</span>}
      {children}
      {line ? <div className="text-meta text-muted-foreground">{line}</div> : null}
    </div>
  );
}

/** a choice of several, its values by id (the options are the one source of the objects the field shows) */
function PickMany(p: {
  options: Option[];
  value: string[];
  onChange: (v: string[]) => void;
  label: string;
  placeholder: string;
  /** what it holds is wrong (nothing chosen where something must be) */
  invalid?: boolean;
}) {
  const chosen = useMemo(() => p.options.filter((o) => p.value.includes(o.value)), [p.options, p.value]);
  return (
    <MultiSelect<Option>
      items={p.options}
      value={chosen}
      onValueChange={(v) => p.onChange(v.map((o) => o.value))}
      itemToStringLabel={(o: Option) => o.label}
      isItemEqualToValue={(a: Option, b: Option) => a.value === b.value}
    >
      <SelectionInput label={p.label} invalid={p.invalid} placeholder={p.placeholder} />
      <MultiSelectContent>
        <MultiSelectList>
          {(o: Option) => (
            <MultiSelectItem key={o.value} value={o}>
              {o.label}
            </MultiSelectItem>
          )}
        </MultiSelectList>
      </MultiSelectContent>
    </MultiSelect>
  );
}

export function MakeKeyDialog(p: {
  open: boolean;
  onClose: () => void;
  /** what the dialog starts with (every key dialog opens at View and operate, Manage one choice away) */
  access?: KeyAccess;
  name: string;
  /** a service user's key: made with CreateApiKeyForServiceUser */
  forUser?: string;
  onMade: (k: MadeKey) => void;
}) {
  const id = useId();
  const [name, setName] = useState(p.name);
  const [access, setAccess] = useState<KeyAccess>(p.access ?? 'Operate');
  const [where, setWhere] = useState<'all' | 'some'>('all');
  const [resources, setResources] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [ends, setEnds] = useState('0');
  const [networks, setNetworks] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** Create was pressed while the chosen scope held nothing: said at the scope, nothing made */
  const [missing, setMissing] = useState(false);
  const scopeRef = useRef<HTMLDivElement>(null);
  const lists = useValue(store.lists);
  const allTags = useValue(store.tags);
  // what the security policy asks of a new key: read each time the dialog opens
  const policy = useRead(() => read('GetApiKeyPolicy'), p.open ? [p.open] : null);
  // each opening starts afresh, from the page's defaults
  useEffect(() => {
    if (!p.open) return;
    setName(p.name);
    setAccess(p.access ?? 'Operate');
    setWhere('all');
    setResources([]);
    setTags([]);
    setEnds('0');
    setNetworks([]);
    setError('');
    setMissing(false);
  }, [p.open, p.name, p.access]);
  /** the lifetimes offered: never only while the policy allows it, and none past its maximum */
  const endOptions = useMemo<Option[]>(() => {
    const max = policy.value?.max_days ?? 0;
    const days = [30, 90, 365].filter((d) => !max || d <= max);
    if (max && !days.includes(max)) days.push(max);
    const word = (d: number) =>
      d === 30 ? t('parts.in30Days') : d === 90 ? t('parts.in90Days') : d === 365 ? t('parts.inAYear') : t('security.inNDays', { n: d });
    return [
      ...(max || policy.value?.require_expiry ? [] : [{ value: '0', label: t('parts.never') }]),
      ...days.map((d) => ({ value: String(d), label: word(d) })),
    ];
  }, [policy.value]);
  // a choice the policy does not offer falls to the first it does
  const endsNow = endOptions.some((o) => o.value === ends) ? ends : (endOptions[0]?.value ?? '0');
  const resourceOptions = useMemo<Option[]>(
    () =>
      SCOPE_TYPES.flatMap((it) =>
        lists[it].filter((r) => !r.template).map((r) => ({ value: `${it}:${r.id}`, label: `${r.name} · ${kindNames(it)}` })),
      ),
    [lists],
  );
  const tagOptions = useMemo<Option[]>(() => allTags.map((it) => ({ value: it.id, label: it.name })), [allTags]);
  const empty = where === 'some' && !resources.length && !tags.length;
  const make = async () => {
    if (busy) return;
    // the button never waits disabled: pressed with no resource or tag chosen, it says so at the scope and makes nothing
    if (empty) {
      setMissing(true);
      scopeRef.current?.querySelector<HTMLInputElement>('input')?.focus();
      return;
    }
    setBusy(true);
    setError('');
    try {
      const days = Number(endsNow);
      const scope =
        where === 'some'
          ? {
              resources: resources.map((v) => {
                const [type, rid] = v.split(':');
                return { type: type as ResourceType, id: rid! };
              }),
              tags,
            }
          : {};
      const n = name.trim() || t('parts.apiKeyName');
      const params = {
        name: n,
        access,
        expires: days ? Date.now() + days * 86_400_000 : 0,
        ...scope,
        ...(networks.length ? { allowed_cidrs: networks } : {}),
      };
      const k = p.forUser ? await write('CreateApiKeyForServiceUser', { ...params, user: p.forUser }) : await write('CreateApiKey', params);
      // A service user's reply omits scope. A personal key includes the effective values.
      p.onMade({ access, where: scope, ...k, name: n });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const defaults = policy.value?.default_cidrs ?? [];
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="sm:max-w-xl" data-testid="key-scope">
        <DialogHeader>
          <DialogTitle>{t('parts.newKey')}</DialogTitle>
          <DialogDescription>{t('parts.itsAccessAndWhereIt')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <Ask label={t('parts.name')} id={`${id}-name`}>
            <TextField
              id={`${id}-name`}
              value={name}
              onInput={setName}
              placeholder={t('parts.whatUsesItALaptop')}
              onEnter={() => void make()}
              autoFocus
            />
          </Ask>
          <Ask label={t('parts.access')} line={t('parts.accessLineNeverMoreThan', { ACCESS_LINE: ACCESS_LINE[access]() })}>
            <SegmentedControl<KeyAccess>
              size="sm"
              aria-label={t('parts.access')}
              value={access}
              onValueChange={setAccess}
              className="justify-self-start"
            >
              {ACCESSES.map((a) => (
                <SegmentedControlItem key={a} value={a}>
                  {keyAccessWord({ access: a })}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </Ask>
          <Ask
            label={t('parts.where')}
            line={
              where === 'some' ? (
                empty ? (
                  <span
                    role={missing ? 'alert' : undefined}
                    className={missing ? 'text-destructive-text' : undefined}
                    data-scope-missing={missing ? '' : undefined}
                  >
                    {t('parts.chooseAtLeastOneResource')}
                  </span>
                ) : (
                  t('parts.outsideTheseItSeesNothing')
                )
              ) : undefined
            }
          >
            <SegmentedControl<'all' | 'some'>
              size="sm"
              aria-label={t('parts.where')}
              value={where}
              onValueChange={(w) => (setWhere(w), setMissing(false))}
              className="justify-self-start"
            >
              <SegmentedControlItem value="all">{t('parts.allResources')}</SegmentedControlItem>
              <SegmentedControlItem value="some">{t('parts.onlyChosenOnes')}</SegmentedControlItem>
            </SegmentedControl>
            {where === 'some' ? (
              <div ref={scopeRef} className="grid gap-1.5">
                <PickMany
                  invalid={missing && empty}
                  options={resourceOptions}
                  value={resources}
                  onChange={setResources}
                  label={t('parts.resourcesTheKeyReaches')}
                  placeholder={t('parts.chooseResources')}
                />
                <PickMany
                  options={tagOptions}
                  value={tags}
                  onChange={setTags}
                  label={t('parts.tagsTheKeyReaches')}
                  placeholder={t('parts.orResourcesWithTheseTags')}
                  invalid={missing && empty}
                />
              </div>
            ) : null}
          </Ask>
          <Ask label={t('parts.ends')} id={`${id}-ends`}>
            <Select<string> items={endOptions} value={endsNow} onValueChange={(v) => v !== null && setEnds(v)}>
              <SelectTrigger id={`${id}-ends`} className="w-full max-w-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {endOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Ask>
          <Ask
            label={t('security.takenFrom')}
            id={`${id}-nets`}
            line={defaults.length ? t('security.takenFromPolicyLine') : t('security.takenFromLine')}
          >
            <TagInput
              id={`${id}-nets`}
              aria-label={t('security.takenFrom')}
              value={networks}
              onValueChange={setNetworks}
              placeholder={defaults.length ? defaults.join(', ') : t('security.anyAddress')}
            />
          </Ask>
          {error ? (
            <p role="alert" className="text-ui text-destructive-text">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('parts.cancel')}
          </Button>
          <Button data-dialog-main="" working={busy} onClick={() => void make()}>
            {t('parts.makeTheKey')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
