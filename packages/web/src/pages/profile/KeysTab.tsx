/**
 * Your account › API keys: a new key (its scope chosen in the dialog; its secret shown once, to copy), your keys (each
 * with what it may do and where, the networks it is taken from, whether Core turned it off and why, when it was used,
 * when it ends; turned on again, or revoked after asking), and beside them how to call Vigil with one.
 */
import { useState } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { DescriptionList } from '@/etro/ui/description-list';
import { KeyIcon, PlusIcon, TrashIcon } from '@/etro/ui/icons';
import { type ReadResult, read, write } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { ago, dateTime } from '../../lib/format';
import { Columns, Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { HowToCall } from '../../components/HowToCall';
import { useAsk } from '../../components/AskFirst';
import { keyAccessWord, keyScopeWords, keyWhereWords, MakeKeyDialog, type MadeKey } from '../../components/KeyScope';
import { t } from '../../i18n';
import { act } from '../settings/kit';
import { Dots, Row } from './parts';

type ApiKeyRow = ReadResult<'ListApiKeys'>[number];

export function KeysTab() {
  const keys = useRead(() => read('ListApiKeys'), [], { fallback: [] });
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState<MadeKey | null>(null);
  const { ask, Asking } = useAsk();
  const rows = keys.value ?? [];

  const revoke = async (k: ApiKeyRow) => {
    const yes = await ask({
      title: t('profile.revokeName2', { name: k.name || t('profile.theKey') }),
      body: t('profile.callsSignedWithItFail'),
      confirm: t('profile.revoke'),
      danger: true,
    });
    if (!yes) return;
    await act(() => write('DeleteApiKey', { key: k.key }), t('profile.revokedName', { name: k.name }));
    keys.refetch();
  };
  const turnOn = async (k: ApiKeyRow) => {
    await act(() => write('EnableApiKey', { key: k.key }), t('security.keyOnAgain', { name: k.name }));
    keys.refetch();
  };

  return (
    <Columns
      main={
        <>
          <Section
            title={made ? t('profile.nameIsMade', { name: made.name }) : t('profile.newKey')}
            description={<span className="block first-letter:uppercase">{made ? keyScopeWords(made) : t('profile.neverMoreThanYou')}</span>}
            actions={
              made ? null : (
                <Button size="sm" onClick={() => setMaking(true)} data-new-key="">
                  <PlusIcon aria-hidden="true" />
                  {t('profile.newKey')}
                </Button>
              )
            }
          >
            {made ? (
              <div className="grid gap-3" data-made-key="">
                <div className="grid gap-1.5">
                  <span className="text-ui font-medium">{t('profile.nameSecret', { name: made.name })}</span>
                  <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-background py-1 ps-3 pe-1">
                    <code className="min-w-0 flex-1 font-mono text-ui break-all" data-secret="">
                      {made.secret}
                    </code>
                    <CopyButton
                      value={made.secret}
                      aria-label={t('profile.copy')}
                      copiedLabel={t('profile.copied')}
                      failedLabel={t('login.copyFailed')}
                    />
                  </div>
                </div>
                <DescriptionList items={[{ id: 'key', label: t('profile.key'), value: made.key, mono: true }]} />
                <p className="text-ui text-muted-foreground">{t('profile.thisIsTheOnlyTime')}</p>
                <div>
                  <Button size="sm" variant="outline" onClick={() => setMade(null)}>
                    {t('profile.done')}
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-ui text-muted-foreground">{t('profile.readOnlyReadAndRun')}</p>
            )}
          </Section>
          <Section title={t('profile.yourKeys')} description={keys.value ? t('count.apiKey', { n: rows.length }) : undefined} flush>
            {keys.fault ? (
              <div className="p-3">
                <FaultNotice of={keys} />
              </div>
            ) : (
              <ul className="divide-y divide-border" aria-label={t('profile.yourKeys')} data-keys="">
                {rows.length ? (
                  rows.map((k) => {
                    const ended = !!k.expires && k.expires < Date.now();
                    const off = k.disabled_at ? t('security.keyOffWhy', { reason: k.disabled_reason || 'other' }) : undefined;
                    return (
                      <Row
                        key={k.key}
                        data-key-row={k.key}
                        icon={KeyIcon}
                        on={!k.disabled_at && !ended}
                        headline={<span className="min-w-0 truncate">{k.name}</span>}
                        beside={
                          <>
                            <Badge variant="outline" className="font-normal">
                              {keyAccessWord(k)}
                            </Badge>
                            {off ? (
                              <Badge variant="warning" title={off}>
                                {t('security.keyOff')}
                              </Badge>
                            ) : null}
                          </>
                        }
                        line={
                          <Dots
                            items={[
                              t('profile.onKeywherewords', { keyWhereWords: keyWhereWords(k) }),
                              k.allowed_cidrs?.length ? t('security.keyFrom', { networks: k.allowed_cidrs.join(', ') }) : undefined,
                              off,
                              <code key="k" className="font-mono text-meta whitespace-nowrap">
                                {k.key}
                              </code>,
                              k.last_used_at ? t('profile.usedAgo', { ago: ago(k.last_used_at) }) : t('profile.neverUsed'),
                              k.expires
                                ? ended
                                  ? t('profile.endedAgo', { ago: ago(k.expires) })
                                  : t('parts.endsAt', { at: dateTime(k.expires) })
                                : t('parts.neverEnds'),
                              t('profile.madeAgo', { ago: ago(k.created_at) }),
                            ]}
                          />
                        }
                        actions={
                          <>
                            {k.disabled_at ? (
                              <Button size="sm" variant="ghost" onClick={() => void turnOn(k)} data-key-on="">
                                {t('security.turnOn')}
                              </Button>
                            ) : null}
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={t('profile.revokeName', { name: k.name })}
                              title={t('profile.revokeName', { name: k.name })}
                              onClick={() => void revoke(k)}
                              data-key-revoke=""
                            >
                              <TrashIcon aria-hidden="true" />
                            </Button>
                          </>
                        }
                      />
                    );
                  })
                ) : (
                  <Row
                    icon={KeyIcon}
                    headline={keys.loading ? t('profile.readingKeys') : t('profile.noKeysYet')}
                    line={t('profile.aKeyLetsAScript')}
                  />
                )}
              </ul>
            )}
          </Section>
          <MakeKeyDialog
            open={making}
            onClose={() => setMaking(false)}
            access="Operate"
            name=""
            onMade={(k) => {
              setMaking(false);
              setMade(k);
              keys.refetch();
            }}
          />
          <Asking />
        </>
      }
      side={<HowToCall who="you" />}
    />
  );
}
