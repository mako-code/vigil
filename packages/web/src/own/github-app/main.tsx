/**
 * The GitHub App hand-over (github-app.html; Core serves it at /auth/github-app/new, to a signed-in admin who chose
 * "Create the GitHub App": modules/github-app.ts). GitHub's manifest flow starts with a form posted from the browser
 * to GitHub, and the app's own policy lets a form go to Core alone, so this is a page of its own whose policy names
 * GitHub's address. Core writes the form's address and the manifest into the document (`data-action`,
 * `data-manifest` on #root); the page posts them at once and shows where it is going for as long as GitHub takes
 * to answer. The button is for a browser that holds the form back.
 *
 * With JavaScript off the document carries the same form itself, in the words of 'handoff.line' and
 * 'handoff.continue', which the build writes into it in both languages.
 */
import '../own.css';
import { useEffect, useRef } from 'react';
import { Button } from '@/etro/ui/button';
import en from '../../i18n/en/handoff';
import de from '../../i18n/de/handoff';
import { Heading, mount, OwnPage } from '../OwnPage';
import { wordsOf } from '../words';

// (only a signed-in admin reaches this page: it speaks the language they chose in the app)
const { locale, t } = wordsOf({ en, de }, { kept: true });
const { action = '', manifest = '' } = document.getElementById('root')!.dataset;

function HandOver() {
  const form = useRef<HTMLFormElement>(null);
  const sent = useRef(false);
  useEffect(() => {
    document.title = `${t('handoff.title')} · Vigil`; // i18n-ignore: the product's name
    // once (an effect runs twice under StrictMode in development), and only with what Core wrote in
    if (sent.current || !/^https?:\/\//.test(action)) return;
    sent.current = true;
    form.current?.submit();
  }, []);
  return (
    <OwnPage card={{ 'data-own-page': 'github-app' } as object}>
      <form ref={form} method="post" action={action} className="grid grid-cols-1 gap-6">
        <input type="hidden" name="manifest" value={manifest} />
        <Heading title={t('handoff.title')} line={t('handoff.line')} />
        <Button type="submit" size="lg" className="w-full" working data-continue="">
          {t('handoff.continue')}
        </Button>
      </form>
    </OwnPage>
  );
}

mount(<HandOver />, locale);
