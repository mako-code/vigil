/**
 * Workflows: the list of workflows, then the Schedules tab (every workflow's schedules). The tab is the address's
 * (`?tab=schedules`); the search (`q`) is the list's and the tab's both.
 */
import { setQuery, useTab } from '../lib/router';
import { ResourceList } from './ResourceList';
import { NewSchedule, SchedulesTab } from './workflow/Schedules';
import { t } from '../i18n';

const TABS = ['workflows', 'schedules'] as const;

export function WorkflowsPage() {
  const tab = useTab(TABS);
  return (
    <ResourceList
      type="Workflow"
      tabs={{
        items: [
          { id: 'workflows', label: t('workflow.workflows') },
          { id: 'schedules', label: t('schedules.schedules') },
        ],
        tab,
        // a tab's own filters and order stay in the address of the tab that set them
        onTabChange: (it) => setQuery({ tab: it === 'workflows' ? null : it, kind: null, sort: null, state: null, page: null }),
        other: <SchedulesTab />,
        actions: <NewSchedule />,
      }}
    />
  );
}
