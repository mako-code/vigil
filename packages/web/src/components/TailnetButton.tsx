import { lazyTranslated } from '../i18n/lazy';
import { Suspense, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Spinner } from '@/etro/ui/spinner';
import { t } from '../i18n';

const TailnetForm = lazyTranslated(() => import('./TailnetForm'));

export function TailnetButton(p: { text: string; name: string; edit: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" data-tailnet="" onClick={() => setOpen(true)}>
        {t('apppage.tailnet')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="min-w-0">
          <DialogHeader>
            <DialogTitle>{t('apppage.tailnetTitle')}</DialogTitle>
            <DialogDescription>{t('apppage.tailnetLine')}</DialogDescription>
          </DialogHeader>
          {open ? (
            <Suspense fallback={<Spinner />}>
              <TailnetForm {...p} close={() => setOpen(false)} />
            </Suspense>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
