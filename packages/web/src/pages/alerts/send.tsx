import { useMemo, useState } from 'react';
import { matchesAlertFilters, type SeverityLevel } from '@vigil/shared';
import { MultiSelect, MultiSelectContent, MultiSelectEmpty, MultiSelectItem, MultiSelectList } from '@/etro/ui/multi-select';
import { toast } from '@/etro/ui/toast';
import { SelectionInput } from '../../components/SelectionInput';
import type { ReadResult } from '../../lib/api';
import { Button } from '@/etro/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/etro/ui/dialog';
import { Field, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { Textarea } from '@/etro/ui/textarea';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { MegaphoneIcon } from '@/etro/ui/icons';
import { seesAll } from '../../lib/may-make';
import { useList, useUser } from '../../lib/store';
import { ExecButton } from '../../components/run';
import { t } from '../../i18n';

type Channel = ReadResult<'ListNotificationChannels'>[number];
type Draft = {
  open: boolean;
  level: SeverityLevel;
  message: string;
  details: string;
  // null means all matching channels. An empty manual selection must never send to all.
  picked: string[] | null;
};

const EMPTY: Draft = { open: false, level: 'Warning', message: '', details: '', picked: null };

const operable = (c: Channel) => c.permission_level === 'Operate' || c.permission_level === 'Manage';

function matches(c: Channel, level: SeverityLevel) {
  return !c.template && c.info.enabled && operable(c) && matchesAlertFilters(c.info, 'Custom', level);
}

export function SendAlertButton() {
  const [draft, setDraft] = useState(EMPTY);
  const { open, level, message, details, picked } = draft;
  const change = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const channels = useList('NotificationChannel');
  const sees = seesAll(useUser());
  const choices = useMemo(() => channels.filter((c) => matches(c, level)), [channels, level]);
  const selected = useMemo(() => picked && new Set(picked), [picked]);
  const { active, paused, ids, recipients } = useMemo(() => {
    const targets = selected ? choices.filter((c) => selected.has(c.id)) : choices;
    const active = targets.filter((c) => !c.info.in_maintenance);
    const ids = targets.map((c) => c.id);
    // Keep paused channels out of a send even if their window ends while the request is in flight.
    return { active, paused: targets.length - active.length, ids, recipients: active.length ? active.map((c) => c.id) : ids };
  }, [choices, selected]);
  const recordOnly = paused > 0 && !active.length;
  const none = choices.length ? t('alerts.pickAtLeastOne') : t('alerts.noNotificationChannelTakesCustomAlerts');
  const summary = active.length
    ? t('alerts.itGoesToNameThat', { n: active.length, name: active[0]!.name })
    : paused
      ? t('alerts.onlyInHistory')
      : none;
  // someone who may send through no channel is not offered it; an admin learns in the dialog that there is none
  if (!sees && !open && !channels.some((c) => !c.template && operable(c))) return null;
  return (
    <Dialog open={open} onOpenChange={(open) => change({ open })}>
      <DialogTrigger render={<Button variant="outline" />}>
        <MegaphoneIcon aria-hidden="true" />
        {t('alerts.sendAnAlert')}
      </DialogTrigger>
      <DialogContent className="min-w-0 max-w-md grid-cols-[minmax(0,1fr)] [overflow-wrap:anywhere]">
        <DialogHeader>
          <DialogTitle>{t('alerts.sendAnAlert')}</DialogTitle>
          <DialogDescription aria-live="polite">
            {summary}
            {paused && active.length ? ' ' + t('alerts.skippingPaused', { n: paused }) : null}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          <SegmentedControl<SeverityLevel>
            aria-label={t('alerts.level')}
            value={level}
            onValueChange={(next) =>
              change({
                level: next,
                picked: selected ? channels.filter((c) => selected.has(c.id) && matches(c, next)).map((c) => c.id) : null,
              })
            }
            className="w-full"
          >
            <SegmentedControlItem value="Ok">{t('alerts.notice')}</SegmentedControlItem>
            <SegmentedControlItem value="Warning">{t('alerts.warning')}</SegmentedControlItem>
            <SegmentedControlItem value="Critical">{t('alerts.critical')}</SegmentedControlItem>
          </SegmentedControl>
          {choices.length || selected ? (
            <div className="grid min-w-0 gap-1">
              <div className="flex flex-wrap items-center justify-between gap-1 text-ui">
                <span className="font-medium">{selected ? t('alerts.recipients') : t('alerts.allMatching')}</span>
                <Button type="button" size="xs" variant="ghost" onClick={() => change({ picked: selected ? null : [] })}>
                  {selected ? t('alerts.useMatching') : t('alerts.pickChannels')}
                </Button>
              </div>
              {selected ? <ChannelPicker choices={choices} value={ids} onChange={(picked) => change({ picked })} /> : null}
            </div>
          ) : null}
          <Field>
            <FieldLabel>{t('alerts.message')}</FieldLabel>
            <Input
              value={message}
              maxLength={300}
              placeholder={t('alerts.databaseMaintenanceAt0200')}
              onChange={(e) => change({ message: e.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel>{t('alerts.details')}</FieldLabel>
            <Textarea
              value={details}
              minRows={3}
              maxRows={8}
              placeholder={t('alerts.whatPeopleShouldKnowOr')}
              onChange={(e) => change({ details: e.target.value })}
            />
          </Field>
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>{t('alerts.cancel')}</DialogClose>
          <ExecButton
            name="SendAlert"
            params={{ level, message, details, channels: recipients, record_only: recordOnly }}
            label={recordOnly ? t('alerts.recordOnly') : t('alerts.send')}
            variant="default"
            size="default"
            disabled={!message.trim() || !ids.length}
            why={!ids.length ? none : t('alerts.writeAMessage')}
            onSuccess={() => {
              toast.success(t('alerts.recorded'));
              // A completion from an earlier send cannot dismiss or erase a newer draft.
              setDraft((current) => (current === draft ? EMPTY : current));
            }}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ChannelPicker({ choices, value, onChange }: { choices: Channel[]; value: string[]; onChange: (ids: string[]) => void }) {
  const names = new Map(choices.map((c) => [c.id, c.name]));
  const label = (id: unknown) => names.get(String(id)) ?? '';
  return (
    <MultiSelect<string>
      items={[...names.keys()]}
      value={value}
      onValueChange={onChange}
      itemToStringLabel={label}
      disabled={!choices.length}
    >
      <SelectionInput label={t('alerts.recipients')} placeholder={t('alerts.pickChannels')} getChipLabel={label} />
      <MultiSelectContent>
        <MultiSelectEmpty>{t('alerts.noChannelMatch')}</MultiSelectEmpty>
        <MultiSelectList>
          {choices.map((c) => (
            <MultiSelectItem key={c.id} value={c.id}>
              <span className="min-w-0 break-words">{c.name}</span>
              {c.info.in_maintenance ? <span className="text-meta text-muted-foreground">{t('alerts.maintenance')}</span> : null}
            </MultiSelectItem>
          ))}
        </MultiSelectList>
      </MultiSelectContent>
    </MultiSelect>
  );
}
