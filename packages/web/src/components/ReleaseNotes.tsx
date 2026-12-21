/**
 * "Release notes" beside an update: the link an image's OCI source label gives (Core made a GitHub repository's into
 * its releases page). Only an http(s) link is drawn, and it opens on its own with no opener and no referrer.
 */
import { cn } from '@/etro/lib/utils';
import { ExternalIcon } from '@/etro/ui/icons';
import { buttonVariants } from '@/etro/ui/button';
import { webHref } from '../lib/format';
import { t } from '../i18n';

export function ReleaseNotes({ href, label }: { href?: string; label?: string }) {
  const safe = webHref(href);
  if (!safe) return null;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
      <ExternalIcon aria-hidden="true" />
      {label ?? t('parts.releaseNotes')}
    </a>
  );
}
