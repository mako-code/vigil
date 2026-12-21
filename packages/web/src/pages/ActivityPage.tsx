/**
 * Activity, in two tabs: what Vigil and people did, and what Docker did.
 *
 *   Runs and changes   every run and change (pages/activity/Runs.tsx); the header says today's counts
 *   Docker events      Docker's events on every server, live (pages/activity/DockerEvents.tsx); the header says where they come from, with Pause and Clear
 *
 * Docker's events are read once their tab is first shown, then keep streaming while the other tab is, so coming back to
 * them loses nothing.
 */
import { useState } from 'react';
import { ListHeader, Page, TabBody } from '../components/page';
import { setQuery, useTab } from '../lib/router';
import { headLine, RunsTab, useDayCounts } from './activity/Runs';
import { DockerEventsActions, DockerEventsTab, eventsLine, useDockerEventsState } from './activity/DockerEvents';
import { t } from '../i18n';

const TABS = ['runs', 'events'] as const;

export function ActivityPage() {
  const tab = useTab(TABS);
  const counts = useDayCounts();
  const events = useDockerEventsState(tab === 'events');
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <Page kind="list">
      <ListHeader
        title={t('activity.activity')}
        description={tab === 'events' ? eventsLine(events) : headLine(counts.value)}
        actions={tab === 'events' ? <DockerEventsActions s={events} onClear={() => (setOpened(null), events.clear())} /> : undefined}
        tabs={[
          { id: 'runs', label: t('activity.tabRuns') },
          { id: 'events', label: t('activity.tabEvents') },
        ]}
        tab={tab}
        onTabChange={(x) => setQuery({ tab: x === 'runs' ? null : x, q: null, show: null, type: null })}
      />
      <TabBody tab={tab}>
        {tab === 'events' ? <DockerEventsTab s={events} opened={opened} setOpened={setOpened} /> : <RunsTab counts={counts} />}
      </TabBody>
    </Page>
  );
}
