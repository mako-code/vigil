/**
 * Deploy a version of a build: a button whose menu lists the apps that run the build's image (each deploys this
 * version: DeployApp with it), then "A new app of this version…" (the deploy flow with this build and version chosen;
 * for someone who may make an app). The header's Deploy is the latest version's; the Versions tab has one per version.
 * Not drawn when the menu would hold nothing.
 */
import type { ReactNode } from 'react';
import { Button, type ButtonProps } from '@/etro/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/etro/ui/dropdown-menu';
import { ChevronDownIcon, PlusIcon, RocketIcon } from '@/etro/ui/icons';
import { TYPE_ICON } from '../../lib/icons';
import { mayCreate, useList } from '../../lib/store';
import { go } from '../../lib/router';
import { runExecution } from '../../lib/run';
import { stateWord } from '../../components/StateMark';
import { deploymentsOf, verText, type Ver } from './model';
import { t } from '../../i18n';

export function DeployMenu(p: {
  build: string;
  version: Ver;
  variant?: ButtonProps['variant'];
  size?: ButtonProps['size'];
  title?: string;
  /** the button's words: Deploy by default */
  children?: ReactNode;
}) {
  const apps = deploymentsOf(useList('App'), p.build);
  const ver = verText(p.version);
  const canNew = mayCreate('App');
  if (!apps.length && !canNew) return null;
  const AppIcon = TYPE_ICON.App;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant={p.variant ?? 'outline'} size={p.size ?? 'sm'} title={p.title} />}>
        <RocketIcon aria-hidden="true" />
        {p.children ?? t('build.deploy')}
        <ChevronDownIcon aria-hidden="true" className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('build.deployVertextTo', { verText: ver })}</DropdownMenuLabel>
          {apps.map((d) => (
            <DropdownMenuItem key={d.id} onClick={() => void runExecution('DeployApp', { app: d.id, version: ver }, d.name)}>
              <AppIcon aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{d.name}</span>
              <span className="ms-auto text-meta text-muted-foreground">
                {d.info.deployed_version
                  ? t('build.runsDeployedVersion', { deployed_version: d.info.deployed_version })
                  : stateWord(d.state, 'App')}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {apps.length && canNew ? <DropdownMenuSeparator /> : null}
        {canNew ? (
          <DropdownMenuItem
            onClick={() => go(`/apps/new?from=image&build=${encodeURIComponent(p.build)}&version=${encodeURIComponent(ver)}`)}
          >
            <PlusIcon aria-hidden="true" />
            {t('build.aNewDeploymentOfThis')}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
