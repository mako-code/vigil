/**
 * How to call Vigil with an API key, in a card: who the key acts as, the two headers it is sent with, and one call to
 * copy (curl, against this Core's own address). Your account's API keys tab, the API reference and a person's page
 * (a service user's keys) show it; `here` leaves out the link to the API reference when it is the page you are on.
 */
import { focusWhenScrollable } from '../lib/scroll-focus';
import { CopyButton } from '@/etro/ui/copy-button';
import { A } from '../lib/router';
import { Msg, t } from '../i18n';
import { Section } from './page';

export function HowToCall({ who, here }: { who: string; here?: boolean }) {
  const call = t('settings.curlXPostOriginRead', { origin: location.origin });
  return (
    <Section title={t('settings.howToCallWithA')}>
      <div className="grid gap-3">
        <p className="text-ui text-muted-foreground">
          {t('settings.aKeyActsAsWho', { who })}
          {here ? null : (
            <>
              {' '}
              <Msg
                k="settings.theApiReferenceListsEvery"
                values={{
                  link: (inner) => (
                    <A href="/api" className="text-foreground underline underline-offset-2">
                      {inner}
                    </A>
                  ),
                }}
              />
            </>
          )}
        </p>
        {/* the copy button beside the call, never over it: on a narrow screen a long line wraps, never cut off */}
        <div className="flex min-w-0 items-start gap-1 rounded-lg border border-border bg-muted/40 py-1 ps-4 pe-1">
          <pre
            ref={focusWhenScrollable}
            className="focus-visible:focus-ring-inset min-w-0 flex-1 py-2 font-mono text-meta leading-relaxed wrap-anywhere whitespace-pre-wrap"
          >
            {call}
          </pre>
          <CopyButton
            value={call}
            className="shrink-0"
            aria-label={t('profile.copy')}
            copiedLabel={t('profile.copied')}
            failedLabel={t('login.copyFailed')}
          />
        </div>
      </div>
    </Section>
  );
}
