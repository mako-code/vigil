/**
 * A channel's Filters tab: which alerts it takes. Its levels, its alert types (in their groups), and the resources it
 * takes alerts from or never does. Nothing chosen sends every one; tests always go through.
 */
import { useMemo } from 'react';
import { RESOURCE_TYPES, type ResourceType } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Toggle } from '@/etro/ui/toggle';
import {
  MultiSelect,
  MultiSelectContent,
  MultiSelectGroup,
  MultiSelectGroupLabel,
  MultiSelectItem,
  MultiSelectList,
} from '@/etro/ui/multi-select';
import { SelectionInput } from '@/components/SelectionInput';
import { useValue } from '../../lib/signal';
import { store } from '../../lib/store';
import { list } from '../../lib/format';
import { kindName, kindNames } from '../../lib/kinds';
import { useCanChange } from '../../lib/access';
import { ALERT_GROUPS, ALERT_WORDS } from '../../lib/alert-words';
import { FormRow, FormSection, type Draft } from '../../components/ConfigForm';
import { LEVELS } from './fields';
import { t } from '../../i18n';

/** chips that each say one value is chosen (several may be) */
export function PickChips({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: string; label: string }[];
  value: string[];
  onChange: (v: string[]) => void;
  label: string;
}) {
  return (
    <span role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => (
        <Toggle
          key={o.value}
          variant="outline"
          size="sm"
          pressed={value.includes(o.value)}
          onPressedChange={(on) => onChange(on ? [...value, o.value] : value.filter((x) => x !== o.value))}
        >
          {o.label}
        </Toggle>
      ))}
    </span>
  );
}

/** the resources a channel can be narrowed to, in their kinds' groups, keyed `Type:id` */
function useResourceOptions() {
  const lists = useValue(store.lists);
  return useMemo(
    () =>
      (RESOURCE_TYPES as readonly ResourceType[])
        .filter((it) => it !== 'NotificationChannel')
        .map((it) => ({ type: it, items: lists[it].filter((r) => !r.template).map((r) => ({ value: `${it}:${r.id}`, label: r.name })) }))
        .filter((g) => g.items.length),
    [lists],
  );
}

/** a choice of resources, as chips in a field that finds them by name */
export function ResourcePick({
  value,
  onChange,
  label,
  placeholder,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  label: string;
  placeholder: string;
}) {
  const groups = useResourceOptions();
  const canChange = useCanChange();
  const { names, ambiguous } = useMemo(() => {
    const names = new Map<string, string>();
    const seen = new Set<string>();
    const ambiguous = new Set<string>();
    for (const { items } of groups) {
      for (const { value, label } of items) {
        names.set(value, label);
        if (seen.has(label)) ambiguous.add(label);
        seen.add(label);
      }
    }
    return { names, ambiguous };
  }, [groups]);
  const labelOf = (item: unknown) => {
    const key = String(item);
    const name = names.get(key);
    if (!name) return key;
    return ambiguous.has(name) ? [kindName(key.split(':')[0]), name].join(' · ') : name;
  };
  return (
    <MultiSelect<string>
      items={groups.flatMap((g) => g.items.map((x) => x.value))}
      value={value}
      onValueChange={(v) => onChange(v)}
      itemToStringLabel={labelOf}
      disabled={!canChange}
    >
      <SelectionInput getChipLabel={labelOf} label={label} placeholder={placeholder} />
      <MultiSelectContent>
        <MultiSelectList>
          {groups.map((g) => (
            <MultiSelectGroup key={g.type}>
              <MultiSelectGroupLabel>{kindNames(g.type)}</MultiSelectGroupLabel>
              {g.items.map((x) => (
                <MultiSelectItem key={x.value} value={x.value}>
                  {x.label}
                </MultiSelectItem>
              ))}
            </MultiSelectGroup>
          ))}
        </MultiSelectList>
      </MultiSelectContent>
    </MultiSelect>
  );
}

const keysOf = (xs: { type: string; id: string }[] | undefined) => (xs ?? []).map((x) => `${x.type}:${x.id}`);
const targetsOf = (v: string[]) =>
  v.map((x) => {
    const [type, id] = x.split(':');
    return { type, id };
  });
export const OFFERED = ALERT_GROUPS.reduce((n, g) => n + g.types.length, 0);

export function FiltersTab({ d }: { d: Draft }) {
  const levels = (d.draft.alert_levels ?? []) as string[];
  const types = (d.draft.alert_types ?? []) as string[];
  const setGroup = (g: { types: string[] }, picked: string[]) =>
    d.set('alert_types', [...types.filter((it) => !g.types.includes(it)), ...picked]);
  return (
    <div className="grid gap-5">
      <FormSection
        title={t('alerter.levels')}
        description={
          levels.length
            ? t('alerter.onlyJoinAlertsAreSent', { join: list(levels.map((l) => LEVELS.find((x) => x.value === l)?.label() ?? l)) })
            : t('alerter.everyLevelIsSentPick')
        }
      >
        <div className="px-5 py-3">
          <PickChips
            label={t('alerter.levels')}
            options={LEVELS.map((l) => ({ value: l.value, label: l.label() }))}
            value={levels}
            onChange={(v) => d.set('alert_levels', v)}
          />
        </div>
      </FormSection>
      <FormSection
        title={t('alerter.alertTypes')}
        description={
          types.length
            ? t('alerter.typescountOfOfferedTypesAre', { typesCount: types.length, offered: OFFERED })
            : t('alerter.everyTypeIsSentPick')
        }
        actions={
          types.length ? (
            <Button variant="ghost" size="xs" onClick={() => d.set('alert_types', [])}>
              {t('alerter.sendEveryType')}
            </Button>
          ) : undefined
        }
      >
        {ALERT_GROUPS.map((g) => (
          <FormRow key={g.label} label={g.label} layout="row">
            <PickChips
              label={g.label}
              options={g.types.map((it) => ({ value: it, label: ALERT_WORDS[it] ?? it }))}
              value={types.filter((it) => g.types.includes(it))}
              onChange={(v) => setGroup(g, v)}
            />
          </FormRow>
        ))}
      </FormSection>
      <FormSection title={t('alerter.resources')} description={t('alerter.testsAlwaysGoThroughLeaving')}>
        <FormRow label={t('alerter.onlyThese')} description={t('alerter.emptySendsAlertsFromEvery')}>
          <ResourcePick
            label={t('alerter.onlyTheseResources')}
            placeholder={t('alerter.everyResource')}
            value={keysOf(d.draft.resources)}
            onChange={(v) => d.set('resources', targetsOf(v))}
          />
        </FormRow>
        <FormRow label={t('alerter.neverThese')} description={t('alerter.theirAlertsAreRecordedBut')}>
          <ResourcePick
            label={t('alerter.neverTheseResources')}
            placeholder={t('alerter.noneLeftOut')}
            value={keysOf(d.draft.skip_resources)}
            onChange={(v) => d.set('skip_resources', targetsOf(v))}
          />
        </FormRow>
      </FormSection>
    </div>
  );
}
