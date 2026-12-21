/**
 * The page a share link opens: `/share/<id>#<key>`, for someone who is usually not signed in (Core serves it, with a
 * policy of its own: modules/secret-shares.ts), on the frame Core's own pages share (OwnPage.tsx).
 *
 * Nothing is asked of Core as the page opens. "Show the secret" is the one view: Core deletes the encrypted value as it
 * answers, the browser decrypts it with the key from the link's fragment (open.ts), and the value is drawn as text.
 * What the page can be:
 *
 *   ready        the link is whole: the button, and over it a note when Core asked for a sign-in first (401), for
 *                patience (429), or did not answer (the network, a 5xx): the button asks again
 *   opening      the request is on its way: the button works, and takes no second press
 *   shown        the value, Copy and Clear value. The key has left the address
 *   used         opened already, expired, taken back by hand or never there (Core answers all alike), or cleared here
 *   back         the saved secret it was made from changed, so Core took the link back
 *   bad          Core gave the value and this key does not open it
 *   nokey        the address has no whole id or key: nothing is asked
 *   unavailable  this browser cannot decrypt here (no Web Crypto: a page not over HTTPS): nothing is asked
 *
 * The value leaves the page when the person clears it and when the page is left (so going back does not show it again).
 */
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Alert, AlertDescription } from '@/etro/ui/alert';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { EmptyState, EmptyStateDescription, EmptyStateHeader, EmptyStateTitle } from '@/etro/ui/empty-state';
import { useAnnounce } from '@/etro/hooks/use-announce';
import { Heading, OwnPage } from '../OwnPage';
import { forgetKey, openShare, readLink, spent, type Opened, type ShareLink } from './open';
import { t } from './words';

/** a link that can no longer be opened, and why */
type Ended = 'used' | 'back' | 'bad' | 'nokey' | 'unavailable';
/** why the view did not happen just now; none of them spends the link */
type Held = 'signin' | 'slow' | 'failed';
type View = { at: 'ready'; note?: Held } | { at: 'opening' } | { at: 'shown'; value: string } | { at: Ended };

const ENDED: Record<Ended, { title: () => string; line: () => string }> = {
  used: { title: () => t('share.usedTitle'), line: () => t('share.used') },
  back: { title: () => t('share.backTitle'), line: () => t('share.back') },
  bad: { title: () => t('share.badTitle'), line: () => t('share.bad') },
  nokey: { title: () => t('share.nokeyTitle'), line: () => t('share.nokey') },
  unavailable: { title: () => t('share.unavailableTitle'), line: () => t('share.unavailable') },
};
const HELD: Record<Held, () => string> = {
  signin: () => t('share.signin'),
  slow: () => t('share.slow'),
  failed: () => t('share.fail'),
};

/** the name of what the page shows now: the tab's title and what a screen reader hears when it changes */
function titleOf(view: View): string {
  if (view.at === 'ready' || view.at === 'opening') return t('share.title');
  if (view.at === 'shown') return t('share.shownTitle');
  return ENDED[view.at].title();
}

export function SharePage() {
  // the link as the page opened: its key stays here, in memory, and nowhere else
  const [link] = useState<ShareLink | undefined>(() => readLink(location));
  const [view, setView] = useState<View>(() =>
    !link ? { at: 'nokey' } : !globalThis.crypto?.subtle ? { at: 'unavailable' } : { at: 'ready' },
  );
  const announce = useAnnounce();
  const card = useRef<HTMLDivElement>(null);
  const asking = useRef(false);

  const settle = (o: Opened) => {
    // the link is spent: its key leaves the address
    if (spent(o)) forgetKey();
    if (o.is === 'shown') setView({ at: 'shown', value: o.value });
    else if (o.is === 'signin' || o.is === 'slow' || o.is === 'failed') setView({ at: 'ready', note: o.is });
    else setView({ at: o.is });
  };
  /** the one view: asked for by the button, and by nothing else. A press while one is on its way asks nothing */
  const show = async () => {
    if (!link || asking.current) return;
    asking.current = true;
    setView({ at: 'opening' });
    try {
      settle(await openShare(link));
    } finally {
      asking.current = false;
    }
  };
  const clear = () => setView((v) => (v.at === 'shown' ? { at: 'used' } : v));

  // a link pasted over this one starts the page again; a page left takes the value with it (at once: the browser may
  // keep the page as it was for "back")
  useEffect(() => {
    const again = () => location.reload();
    const leave = () => flushSync(clear);
    addEventListener('hashchange', again);
    addEventListener('pagehide', leave);
    return () => {
      removeEventListener('hashchange', again);
      removeEventListener('pagehide', leave);
    };
  }, []);

  // each change is said once and takes the keys to what comes next: the value's Copy, the sign-in link, the button to
  // press again, or the words that say the link is over. The page as it opened takes nothing
  const at = view.at;
  const note = view.at === 'ready' ? view.note : undefined;
  const title = titleOf(view);
  const was = useRef(`${at} ${note}`);
  useEffect(() => {
    document.title = `${title} · Vigil`; // i18n-ignore: the product's name
    const now = `${at} ${note}`;
    if (was.current === now) return;
    was.current = now;
    if (at === 'opening') return;
    // (a note is an alert of its own: it speaks for itself)
    if (!note) announce(title);
    const next = at === 'shown' ? '[data-copy]' : note === 'signin' ? '[data-note] a' : at === 'ready' ? '[data-open]' : '';
    card.current?.querySelector<HTMLElement>(next || '[data-title]')?.focus();
  }, [at, note, title, announce]);

  return (
    <OwnPage card={{ ref: card, 'data-share-page': at } as object}>
      {view.at === 'shown' ? (
        <Shown value={view.value} onClear={clear} />
      ) : view.at === 'ready' || view.at === 'opening' ? (
        <Ready opening={view.at === 'opening'} note={note} onShow={() => void show()} />
      ) : (
        <Over ended={view.at} />
      )}
    </OwnPage>
  );
}

function Ready({ opening, note, onShow }: { opening: boolean; note?: Held; onShow: () => void }) {
  return (
    <div className="grid grid-cols-1 gap-6">
      <Heading title={t('share.title')} line={t('share.lead')} />
      <div className="grid grid-cols-1 gap-4">
        {/* what stands in the way of the view just now: a warning that takes nothing from the link */}
        {note ? (
          <Alert variant="warning" statusLabel={t('share.warning')} data-note={note}>
            <AlertDescription className="text-foreground">
              <span>{HELD[note]()}</span>
              {note === 'signin' ? (
                <Button variant="link" size="sm" nativeButton={false} render={<a href="/" target="_blank" rel="noopener" />}>
                  {t('share.signinLink')}
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}
        <Button className="w-full" data-open="" loading={opening} loadingLabel={t('share.opening')} onClick={onShow}>
          {t('share.open')}
        </Button>
      </div>
      <p className="text-meta text-pretty text-muted-foreground">{t('share.foot')}</p>
    </div>
  );
}

function Shown({ value, onClear }: { value: string; onClear: () => void }) {
  const box = useRef<HTMLPreElement>(null);
  const [byHand, setByHand] = useState(false);
  /** no clipboard here (a page not over HTTPS): the value is chosen for the person to copy themselves */
  const choose = () => {
    const sel = getSelection();
    if (!box.current || !sel) return;
    const range = document.createRange();
    range.selectNodeContents(box.current);
    sel.removeAllRanges();
    sel.addRange(range);
    setByHand(true);
  };
  return (
    <div className="grid grid-cols-1 gap-6">
      <Heading title={t('share.shownTitle')} line={t('share.shownLead')} />
      <div className="grid grid-cols-1 gap-4">
        {/* the value as text (never markup): mono, its lines as they were sent, long ones wrapped, a tall one scrolled */}
        <pre
          ref={box}
          data-value=""
          tabIndex={0}
          translate="no"
          aria-label={t('share.value')}
          className="max-h-[40dvh] min-w-0 overflow-auto rounded-md border border-border bg-muted px-3 py-2 font-mono text-ui wrap-anywhere whitespace-pre-wrap text-foreground outline-none select-all focus-visible:focus-ring"
        >
          {value}
        </pre>
        {byHand ? (
          <p role="status" className="text-meta text-muted-foreground">
            {t('share.copyYourself')}
          </p>
        ) : null}
        {/* one width and one size, as the sign-in page's buttons */}
        <div className="grid grid-cols-1 gap-2">
          <CopyButton
            data-copy=""
            value={value}
            variant="default"
            size="default"
            className="w-full"
            copiedLabel={t('share.copied')}
            failedLabel={t('share.copyFailed')}
            onCopied={() => setByHand(false)}
            onCopyError={choose}
          >
            {t('share.copy')}
          </CopyButton>
          <Button variant="outline" className="w-full" data-clear="" onClick={onClear}>
            {t('share.clear')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * A link that is over: what happened and what to do, on Etro's empty state set at the start and in the heading's size,
 * as the page's other states. Nothing is left to press.
 */
function Over({ ended }: { ended: Ended }) {
  const e = ENDED[ended];
  return (
    <EmptyState className="items-start gap-0 p-0 text-start md:p-0">
      <EmptyStateHeader className="items-start gap-1.5">
        <EmptyStateTitle
          data-title=""
          tabIndex={-1}
          role="heading"
          aria-level={1}
          className="text-2xl break-words hyphens-auto outline-none"
        >
          {e.title()}
        </EmptyStateTitle>
        <EmptyStateDescription className="text-pretty">{e.line()}</EmptyStateDescription>
      </EmptyStateHeader>
    </EmptyState>
  );
}
