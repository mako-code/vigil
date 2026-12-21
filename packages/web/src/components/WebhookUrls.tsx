/**
 * A resource's webhook addresses for every git host: pick the host, copy the address for each action, and see which
 * header it signs with. Says plainly, in an amber notice, when no secret is set (every request is then refused) or
 * webhooks are off. Each address is a HookRow (below), the one way Vigil shows a webhook address.
 */
import { useState, type ReactNode } from 'react';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { CopyButton } from '@/etro/ui/copy-button';
import { AlertIcon } from '@/etro/ui/icons';
import { read } from '../lib/api';
import { splitAddress } from '../lib/address';
import { ago } from '../lib/format';
import { useRead } from '../lib/reads';
import { useMediaQuery } from '../lib/media';
import { store } from '../lib/store';
import type { ResourceType } from '@vigil/shared';
import { FaultNotice } from './FaultNotice';
import { Notice } from './Notice';
import { t, Msg, fmt } from '../i18n';
import { describeIn, type Kind } from './DeploySafety';

const KIND_OF: Record<string, Kind> = { App: 'app', Build: 'build', Blueprint: 'blueprint', Workflow: 'workflow' };

const PROVIDERS = [
  { value: 'github', label: () => 'GitHub' },
  { value: 'gitlab', label: () => t('parts.gitlab') },
  { value: 'gitea', label: () => t('parts.gitea') },
  { value: 'forgejo', label: () => t('parts.forgejo') },
  { value: 'bitbucket', label: () => t('parts.bitbucket') },
];
const ACTION_WORDS: Record<string, () => string> = {
  deploy: () => t('parts.deployOnPush'),
  refresh: () => t('parts.readTheRepo'),
  build: () => t('parts.buildOnPush'),
  pull: () => t('parts.pullOnPush'),
  clone: () => t('parts.cloneOnPush'),
  sync: () => t('parts.syncOnPush'),
  __ANY__: () => t('parts.runOnAPushTo'),
};

const code = (inner: ReactNode) => <code className="font-mono">{inner}</code>;

interface Ci {
  url: string;
  header: string;
  window_s: number;
  accepting: boolean;
  image: boolean;
}
interface Urls {
  accepting: boolean;
  enabled: boolean;
  secret: string;
  bound_to_repo?: boolean;
  ci?: Ci;
  actions: string[];
  providers: Record<string, Record<string, string>>;
  headers: Record<string, string>;
  events?: Record<string, string[]>;
  branch?: string;
  last_delivery_ts?: number;
  triggers?: Parameters<typeof describeIn>[0];
}

export function WebhookUrls({ type, id, refresh }: { type: string; id: string; refresh?: unknown }) {
  const [provider, setProvider] = useState('github');
  // on a phone the hosts are a select: five or six of them do not fit a row there
  const wide = useMediaQuery('(min-width: 640px)');
  const urls = useRead(() => read('GetWebhookUrls', { target: { type, id } } as never), [type, id, JSON.stringify(refresh ?? null)]);
  // what its hook takes, in the person's language (Core's `summary` is its English)
  const said = (u: Urls) => {
    const name = store.lists()[type as ResourceType]?.find((r) => r.id === id)?.name ?? '';
    if (!u.triggers) return t('parts.trigDeployment', { name, ci: u.ci ? 'yes' : 'no' });
    return describeIn(u.triggers, KIND_OF[type] ?? ('repo' as Kind), { name });
  };
  const u = urls.value;
  if (urls.fault) return <FaultNotice of={urls} />;
  if (!u) return null;
  const providers = u.ci ? [...PROVIDERS, { value: 'custom', label: () => 'CI' }] : PROVIDERS;
  const hostWord = PROVIDERS.find((x) => x.value === provider)?.label() ?? provider;
  const events = u.events?.[provider] ?? [];
  return (
    <div className="grid w-full min-w-0 gap-3">
      {!u.accepting ? (
        <Notice icon={AlertIcon} tone="warn">
          {!u.enabled ? t('parts.webhooksAreOffForThis') : t('parts.noWebhookSecretIsSet')}
        </Notice>
      ) : null}
      {u.accepting && u.secret === 'core' ? (
        <p className="text-ui text-muted-foreground">
          {t('parts.signedWithCoreSShared')} {u.bound_to_repo ? t('parts.onlyDeliveriesForItsOwn') : t('parts.anyoneWhoHoldsThatSecret')}
        </p>
      ) : null}
      {wide ? (
        <SegmentedControl<string>
          size="sm"
          aria-label={t('parts.gitHost')}
          value={provider}
          onValueChange={setProvider}
          className="justify-self-start"
        >
          {providers.map((p) => (
            <SegmentedControlItem key={p.value} value={p.value}>
              {p.label()}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      ) : (
        <Select<string>
          items={providers.map((p) => ({ value: p.value, label: p.label() }))}
          value={provider}
          onValueChange={(v) => v !== null && setProvider(v)}
        >
          <SelectTrigger size="sm" aria-label={t('parts.gitHost')} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {providers.map((p) => (
              <SelectItem key={p.value} value={p.value}>
                {p.label()}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {provider === 'custom' && u.ci ? <CiHook ci={u.ci} /> : null}
      {provider !== 'custom' ? (
        <>
          <div className="grid min-w-0 gap-2">
            {u.actions.map((a) => (
              <HookRow key={a} what={ACTION_WORDS[a]?.() ?? t('parts.runOnAPushToA', { a })} url={u.providers[provider]?.[a] ?? ''} />
            ))}
          </div>
          {!u.events ? (
            <p className="text-ui text-muted-foreground">
              <Msg k="parts.hookPushEvents" values={{ headers: u.headers[provider], branch: u.branch || 'none', code }} />
            </p>
          ) : u.last_delivery_ts ? (
            <p className="text-ui text-muted-foreground">
              {t('parts.connectedTheLastDeliveryCame', { ago: ago(u.last_delivery_ts), summary: said(u) })}
            </p>
          ) : (
            <>
              <ol className="ms-5 grid list-decimal gap-1 text-ui text-foreground marker:text-muted-foreground">
                <li>{t('parts.inProviderOpenWebhook', { provider: hostWord })}</li>
                <li>
                  <Msg k="parts.contentTypeApplicationJsonAnd" values={{ headers: u.headers[provider], code }} />
                </li>
                <li>
                  {events.length
                    ? t('parts.sendJoinEvents', { join: fmt().list(events) })
                    : provider === 'bitbucket' && u.triggers?.releases
                      ? t('parts.bitbucketSendsNoReleaseEvents')
                      : t('parts.noEventsAreNeededIt')}
                </li>
              </ol>
              <p className="text-ui text-muted-foreground">{t('parts.noDeliveryHasArrivedYet', { summary: said(u) })}</p>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}

/**
 * Every webhook address Vigil shows is drawn by these (apps in WebhookUrls; repos, builds, workflows and syncs
 * through HookAddresses; the GitHub App's on Settings › GitHub): each address in its own well with what it does above
 * it, on one line, the whole address in its title, and its copy button beside it. When it does not fit it is cut in the
 * middle: the head gives way first with an ellipsis at its end, and the tail (the id and the action) stays whole. On a
 * phone, where even the tail does not fit, the whole address wraps instead, never cut at both ends. The pieces are one
 * text, so selecting it, reading it aloud and copying it give the whole address.
 */
function HookRow({ what, url }: { what: string; url: string }) {
  const [head, tail] = splitAddress(url);
  return (
    <div className="grid min-w-0 gap-1">
      <span className="text-meta text-muted-foreground">{what}</span>
      <div className="flex min-w-0 items-center gap-1 rounded-md border border-border bg-muted ps-3 pe-1">
        <code
          className="flex min-w-0 flex-1 py-1.5 font-mono text-ui whitespace-nowrap max-sm:block max-sm:wrap-anywhere max-sm:whitespace-normal"
          title={url}
        >
          <span className="min-w-0 shrink-[1000] overflow-hidden text-ellipsis max-sm:overflow-visible">{head}</span>
          <span className="min-w-0 overflow-hidden text-ellipsis [direction:rtl] max-sm:overflow-visible max-sm:[direction:ltr]">
            <span dir="ltr">{tail}</span>
          </span>
        </code>
        <CopyButton
          value={url}
          aria-label={t('parts.copyTheAddress')}
          copiedLabel={t('parts.copied')}
          failedLabel={t('login.copyFailed')}
        />
      </div>
    </div>
  );
}

/** A list of webhook addresses, each a HookRow, for the resources whose addresses need no git host to choose. */
export function HookAddresses({ rows }: { rows: { what: string; url: string }[] }) {
  return (
    <div className="grid min-w-0 gap-2">
      {rows.map((r) => (
        <HookRow key={r.url} what={r.what} url={r.url} />
      ))}
    </div>
  );
}

/** A CI's own request: the address, the body, and how to sign it (as a Custom alerter signs), with a shell example. */
function CiHook({ ci }: { ci: Ci }) {
  const body = ci.image ? '{"image":"v1.2.3"}' : '{}';
  const example = [
    `BODY='${body}'`,
    'T=$(date +%s)',
    `SIG=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')`,
    `curl -X POST -H 'content-type: application/json' -H "${ci.header}: t=$T,v1=$SIG" -d "$BODY" ${ci.url}`,
  ].join('\n'); // i18n-ignore: a shell example
  return (
    <>
      {!ci.accepting ? (
        <Notice icon={AlertIcon} tone="warn">
          {t('parts.aCiRequestNeedsA')}
        </Notice>
      ) : null}
      <div className="grid min-w-0 gap-2">
        <HookRow what={t('apps.deploy')} url={ci.url} />
      </div>
      <p className="text-ui text-muted-foreground">
        {ci.image ? (
          <Msg k="parts.ciPostImage" values={{ image: t('parts.imageV123'), empty: '{}', code }} />
        ) : (
          <Msg k="parts.vDeploysItPullingIts" values={{ v: '{}', code }} />
        )}{' '}
        <Msg
          k="parts.ciSign"
          values={{
            header: ci.header,
            format: t('parts.tV1'),
            window: t('count.minute', { n: Math.round(ci.window_s / 60) }),
            code,
          }}
        />
      </p>
      <div className="flex min-w-0 items-start gap-1 rounded-md border border-border bg-muted ps-3 pe-1">
        <code className="min-w-0 flex-1 overflow-x-auto py-2 font-mono text-meta whitespace-pre">{example}</code>
        <CopyButton
          value={example}
          aria-label={t('parts.copyTheExample')}
          copiedLabel={t('parts.copied')}
          failedLabel={t('login.copyFailed')}
          className="mt-1"
        />
      </div>
    </>
  );
}
