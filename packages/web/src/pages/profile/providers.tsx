/**
 * Sign-in providers on Your account › Sign-in: your identities at the providers this Vigil signs in through (who the
 * provider says you are there, when it was last used) with Unlink, and each provider you could link. Both ask for your
 * password or a code first where Core asks for one; linking goes on to the provider and comes back here (the page says
 * how it went). The last way in stays: Core refuses to take it.
 */
import { useState } from 'react';
import type { LinkedIdentity, PublicSignInProvider } from '@vigil/shared';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { LinkIcon, ShieldCheckIcon, UnlinkIcon } from '@/etro/ui/icons';
import { auth } from '../../lib/api';
import type { Read } from '../../lib/reads';
import { ago } from '../../lib/format';
import { Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { ProviderIcon } from '../sign-in-frame';
import { t } from '../../i18n';
import { act, Tile } from '../settings/kit';
import { asksPassword, Dots, hasKey, passwordWord, Reauth, Row, type Me, type Proof } from './parts';

/** what /auth/sso/identities answers */
export interface MyIdentities {
  has_password: boolean;
  directory: boolean;
  password_sign_in: boolean;
  asks_proof: boolean;
  trust_provider_mfa: boolean;
  identities: LinkedIdentity[];
  available: PublicSignInProvider[];
}

/** An identity's provider, as the sign-in page draws one */
const providerOf = (i: LinkedIdentity): PublicSignInProvider => ({
  id: i.provider_id,
  name: i.provider_name,
  icon: i.icon,
  kind: i.provider_kind,
});

/** A provider's mark on a row's tile, drawn as Settings' kit draws a tile. */
function ProviderTile({ provider, on }: { provider: PublicSignInProvider; on?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`grid size-8 shrink-0 place-items-center rounded-md [&_svg]:size-4 ${on ? 'bg-mark-wash text-mark' : 'bg-muted text-muted-foreground'}`}
    >
      <ProviderIcon provider={provider} />
    </span>
  );
}

export function Providers({ me, mine, onChanged }: { me: Me; mine: Read<MyIdentities>; onChanged: () => void }) {
  const [linking, setLinking] = useState<PublicSignInProvider | null>(null);
  const [unlinking, setUnlinking] = useState<LinkedIdentity | null>(null);
  const m = mine.value;
  // a password or a code to type, or a passkey or security key to touch: asked in the dialog. An account with none of
  // them proves itself with a recent sign-in, and goes straight on (or is asked to sign in again)
  const proofWanted = m?.asks_proof !== false || hasKey(me);
  const proof = { hasPassword: asksPassword(me), passwordLabel: passwordWord(me), hasTotp: !!me.totp_enabled, hasKey: hasKey(me) };

  /** to the provider, to sign in there as the identity to link (Core answers its address once it knows it is you) */
  const link = async (sp: PublicSignInProvider, p: Proof) => {
    const r = await act(() => auth.post<{ url: string }>('sso/link', { provider: sp.id, ...p }));
    if (!r?.url) return false;
    window.location.href = r.url;
    return true;
  };
  const unlink = async (i: LinkedIdentity, p: Proof) => {
    const r = await act(
      () => auth.post('sso/unlink', { provider: i.provider_id, ...p }),
      t('profile.unlinkedLoginlabel', { loginLabel: i.provider_name }),
    );
    if (r) {
      mine.refetch();
      onChanged();
    }
    return !!r;
  };
  const none = !!m && !m.identities.length && !m.available.length;
  return (
    <Section
      id="profile-sign-in"
      className="scroll-mt-24"
      title={t('profile.signInProviders')}
      description={t('profile.signInProvidersLine')}
      flush
    >
      {mine.fault ? (
        <div className="p-3">
          <FaultNotice of={mine} />
        </div>
      ) : (
        <div className="divide-y divide-border">
          <div>
            <h3 className="flex items-baseline gap-2 px-5 pt-3 text-ui font-medium">
              {t('profile.linkedIdentities')}
              {m ? <span className="font-normal text-muted-foreground">{t('profile.nLinked', { n: m.identities.length })}</span> : null}
            </h3>
            <ul className="divide-y divide-border">
              {m?.identities.length ? (
                m.identities.map((i) => (
                  <li key={i.provider_id} className="flex min-w-0 items-start gap-3 px-5 py-3" data-identity={i.provider_id}>
                    <ProviderTile provider={providerOf(i)} on={i.provider_enabled} />
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <span className="flex min-w-0 flex-wrap items-center gap-2 text-ui font-medium">
                        {i.provider_name}
                        {i.provider_enabled ? null : (
                          <Badge variant="outline" className="font-normal text-muted-foreground">
                            {t('profile.providerOff')}
                          </Badge>
                        )}
                      </span>
                      <Dots
                        items={[
                          i.username || i.email,
                          i.username && i.email ? i.email : undefined,
                          t('profile.linkedAgo', { ago: ago(i.linked_at) }),
                          i.last_sign_in_at ? t('profile.usedAgo', { ago: ago(i.last_sign_in_at) }) : t('profile.neverUsed'),
                        ]}
                      />
                    </div>
                    <Button size="sm" variant="ghost" onClick={() => setUnlinking(i)}>
                      {t('profile.unlink')}
                    </Button>
                  </li>
                ))
              ) : (
                <Row
                  icon={UnlinkIcon}
                  headline={mine.loading && !m ? t('profile.readingYourAccount') : t('profile.noIdentityYet')}
                  line={none ? t('profile.noProviderSetUp') : t('profile.noIdentityYetLine')}
                />
              )}
            </ul>
          </div>
          {m?.available.length ? (
            <div>
              <h3 className="grid gap-0.5 px-5 pt-3">
                <span className="text-ui font-medium">{t('profile.linkAnother')}</span>
                <span className="text-ui font-normal text-muted-foreground">{t('profile.linkAnotherLine')}</span>
              </h3>
              <ul className="divide-y divide-border">
                {m.available.map((sp) => (
                  <li key={sp.id} className="flex min-w-0 items-center gap-3 px-5 py-3" data-provider={sp.id}>
                    <ProviderTile provider={sp} />
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      <span className="text-ui font-medium">{sp.name}</span>
                      <span className="text-ui text-muted-foreground">{t('profile.notLinked')}</span>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => (proofWanted ? setLinking(sp) : void link(sp, {}))}>
                      <LinkIcon aria-hidden="true" />
                      {t('profile.link')}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {/* nobody skips their own second step: only the security policy lets a provider's stand for it, and says so here */}
          {m?.trust_provider_mfa && m.identities.some((i) => i.provider_kind === 'oidc') ? (
            <div className="flex items-start gap-3 px-5 py-3">
              <Tile icon={ShieldCheckIcon} />
              <div className="grid gap-0.5">
                <span className="text-ui font-medium">{t('security.providerSecondStep')}</span>
                <span className="text-ui text-muted-foreground">{t('security.providerSecondStepLine')}</span>
              </div>
            </div>
          ) : null}
        </div>
      )}
      <Reauth
        {...proof}
        open={!!linking}
        title={t('profile.linkName', { name: linking?.name ?? '' })}
        body={t('profile.linkBody', { name: linking?.name ?? '' })}
        confirm={t('profile.continueToName', { name: linking?.name ?? '' })}
        onClose={() => setLinking(null)}
        onConfirm={(p) => link(linking!, p)}
      />
      <Reauth
        {...proof}
        open={!!unlinking}
        title={t('profile.unlinkLoginlabel', { loginLabel: unlinking?.provider_name ?? '' })}
        body={t('profile.youCanNoLongerSign')}
        confirm={t('profile.unlink')}
        danger
        onClose={() => setUnlinking(null)}
        onConfirm={(p) => unlink(unlinking!, p)}
      />
    </Section>
  );
}
