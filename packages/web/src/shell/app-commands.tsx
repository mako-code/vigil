/** The same commands in Search and at the top of the bar on the app's page. */
import { RefreshIcon, RocketIcon, ShieldCheckIcon } from '@/etro/ui/icons';
import { t } from '../i18n';
import { runExecution } from '../lib/run';
import type { PageCommand } from './page-commands';

type App = { id: string; name: string };

export function deployCommand({ id, name }: App, guarded: boolean): PageCommand {
  const deploy = t('shell.deployName', { name });
  return {
    id: 'deploy',
    label: guarded ? t('shell.requestDeployName', { name }) : deploy,
    icon: guarded ? <ShieldCheckIcon aria-hidden="true" /> : <RocketIcon aria-hidden="true" />,
    keywords: ['redeploy', 'up', deploy],
    requiresApproval: guarded,
    runs: true,
    run: () => void runExecution('DeployApp', { app: id }, name),
  };
}

export function restartCommand({ id, name }: App): PageCommand {
  return {
    id: 'restart',
    label: t('shell.restartName', { name }),
    icon: <RefreshIcon aria-hidden="true" />,
    runs: true,
    run: () => void runExecution('RestartApp', { app: id }, name),
  };
}
