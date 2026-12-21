/**
 * Your account › Profile: you (your name, changed in place, and your facts beside their labels), and what you ran and
 * changed lately, beside it, with the way to all of it on Activity.
 */
import { useMemo } from 'react';
import { DescriptionList } from '@/etro/ui/description-list';
import { HistoryIcon } from '@/etro/ui/icons';
import { buttonVariants } from '@/etro/ui/button';
import { cn } from '@/etro/lib/utils';
import { read, write } from '../../lib/api';
import { store, type UpdateItem } from '../../lib/store';
import { useRead } from '../../lib/reads';
import { A } from '../../lib/router';
import { dateTime, duration, list } from '../../lib/format';
import { kindWords } from '../../lib/kinds';
import { Columns, Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { RunRow } from '../../components/AutomateKit';
import { t } from '../../i18n';
import { act, Tile } from '../settings/kit';
import { loginLabel, UserAvatar } from '../settings/people';
import { InlineEdit, type Me } from './parts';

/** a tall window (a large display) lists more of what you ran */
const RUN_ROWS = () => (window.matchMedia?.('(min-height: 1300px)').matches ? 18 : 10);

export function ProfileTab({ me, onRenamed }: { me: Me; onRenamed: (username: string) => void }) {
  const mayAdd =
    list([me.may_create_servers && kindWords('Server'), me.may_create_builds && kindWords('Build')].filter(Boolean) as string[]) ||
    (me.admin ? t('profile.anything') : t('profile.nothing'));
  return (
    <Columns
      main={
        <Section
          title={t('profile.you')}
          description={<span className="block first-letter:uppercase">{t('profile.pressYourNameToChange')}</span>}
        >
          <div className="grid gap-4">
            <div className="flex min-w-0 items-center gap-3">
              <UserAvatar user={me} size="lg" />
              <InlineEdit
                label={t('profile.username')}
                value={me.username}
                size="lg"
                validate={(v) => (/^[\w.@+-]{1,64}$/.test(v) ? undefined : t('profile.aZAZDigits'))}
                onCommit={async (v) => {
                  const r = await act(() => write('UpdateUsername', { username: v }), t('profile.youAreVNow', { v }));
                  if (r) onRenamed(v);
                  return !!r;
                }}
              />
            </div>
            <DescriptionList
              items={[
                { id: 'email', label: t('profile.email'), value: me.email || t('profile.none') },
                { id: 'since', label: t('profile.memberSince'), value: dateTime(me.created_at) },
                {
                  id: 'groups',
                  label: t('profile.groups'),
                  value: me.groups?.length ? me.groups.map((g) => g.name).join(', ') : t('profile.none'),
                },
                { id: 'may-add', label: t('profile.mayAdd'), value: mayAdd },
                {
                  id: 'signs-in',
                  label: t('profile.signsInWith'),
                  value: (me.logins ?? []).map(loginLabel).join(', ') || t('profile.nothingYet'),
                },
              ]}
            />
          </div>
        </Section>
      }
      side={<YourRuns me={me} />}
    />
  );
}

/** What you ran and changed: the run rows (a row opens its run), and all of it on Activity. */
function YourRuns({ me }: { me: Me }) {
  const rows = useMemo(RUN_ROWS, []);
  const runs = useRead(() => read('ListActivity', { operator: me.id, limit: rows }), [me.id, rows], { fallback: [] });
  const on = (u: UpdateItem) =>
    u.target.type === 'System' ? undefined : (store.nameOf(u.target.type, u.target.id) ?? u.target_name ?? u.target.type);
  const by = (u: UpdateItem) =>
    [
      u.via === 'mcp' ? t('parts.byViaMcp', { by: u.operator_name ?? 'Vigil' }) : (u.operator_name ?? 'Vigil'),
      u.end_ts && u.end_ts - u.start_ts >= 1000 ? duration(u.end_ts - u.start_ts) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  const value = runs.value;
  return (
    <Section
      title={t('profile.whatYouRanAndChanged')}
      actions={
        <A
          href={`/activity?q=${encodeURIComponent(me.username)}`}
          morph={false}
          className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}
        >
          {t('settings.allActivity')}
        </A>
      }
      flush
    >
      {runs.fault ? (
        <div className="p-3">
          <FaultNotice of={runs} />
        </div>
      ) : value === undefined ? (
        <p role="status" className="flex items-center gap-3 px-4 py-3 text-ui text-muted-foreground">
          <Tile icon={HistoryIcon} />
          {t('settings.reading')}
        </p>
      ) : value.length ? (
        <div className="divide-y divide-border" data-your-runs="">
          {value.map((u) => (
            <RunRow key={u.id} u={u} morph on={on(u)} line={by(u)} />
          ))}
        </div>
      ) : (
        <p className="px-4 py-3 text-ui text-muted-foreground">{t('profile.nothingYet')}</p>
      )}
    </Section>
  );
}
