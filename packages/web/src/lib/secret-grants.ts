import type { PermissionLevel } from '@vigil/shared';
import { t } from '../i18n';

export const BASE = 'base';
export const envHref = (slug: string) => `/secrets/e/${slug}`;

export function secretGrantHref(pattern: string) {
  const env = pattern.split(':', 1)[0];
  return `${envHref(!env || env === '*' ? BASE : env)}?tab=access`;
}

export const secretLevelWord = (l: PermissionLevel) =>
  l === 'Operate'
    ? t('secrets.levelUse')
    : l === 'Manage'
      ? t('secrets.levelWrite')
      : l === 'View'
        ? t('secrets.levelRead')
        : t('secrets.levelNone');
