/** The Containers place: every container across the fleet, the one list a server's Containers tab shows too. */
import { Page } from '../components/page';
import { ContainerList } from '../components/ContainerList';

export function ContainersPage() {
  return (
    <Page kind="list">
      <ContainerList />
    </Page>
  );
}
