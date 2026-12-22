/**
 * Over a resource's page whose resource someone else deleted while it was open (lib/resource): who did, when Activity
 * says so, and the way back to its list. The page stays under it, to read and copy from.
 */
import { useContext } from 'react';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { TrashIcon } from '@/etro/ui/icons';
import { PageAccessContext, type Gone } from '../lib/access';
import { listHref } from '../lib/paths';
import { A } from '../lib/router';
import { useDraftWords } from '../lib/drafts';
import { signal, useValue } from '../lib/signal';
import { store } from '../lib/store';
import { Notice } from './Notice';
import { t } from '../i18n';

const NONE = signal<Gone | undefined>(undefined);

export function DeletedNotice() {
  const it = useValue(useContext(PageAccessContext)?.gone ?? NONE);
  const updates = useValue(store.updates);
  const words = useDraftWords();
  if (!it) return null;
  const run = updates.find((u) => u.operation === `Delete${it.type}` && u.target.id === it.id);
  return (
    <div className="px-5 pt-4" data-deleted-notice="">
      <Notice
        tone="warn"
        icon={TrashIcon}
        action={
          <span className="flex flex-wrap gap-2">
            {words ? (
              <CopyButton value={words} variant="outline" size="sm" copiedLabel={t('parts.copied')}>
                {t('app.copyWhatYouTyped')}
              </CopyButton>
            ) : null}
            <Button variant="outline" size="sm" nativeButton={false} render={<A href={listHref(it.type)} morph={false} />}>
              {t('app.backToTolowercase', { type: it.type })}
            </Button>
          </span>
        }
      >
        <p className="font-medium" role="alert">
          {t('app.deletedElsewhere', { name: it.name, who: run?.operator_name ?? 'none' })}
        </p>
        <p>{t('app.deletedElsewhereLine')}</p>
      </Notice>
    </div>
  );
}
