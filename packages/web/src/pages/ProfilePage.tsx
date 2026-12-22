/**
 * Your account (`/profile`, from the account menu): who you are, with your role and whether two-step sign-in is on, in
 * five tabs: Profile (your name, changed in place, your facts, what you ran and changed), Sign-in (your password, the
 * sign-in providers, two-step sign-in, passkeys), Sessions, API keys and Appearance. `?section=password`, `sign-in`,
 * `two-step` or `passkeys` opens Sign-in at that section. Back from linking an identity at a provider (`?linked=`,
 * `?link_error=`), the page says how it went.
 */
import { useContext, useEffect, useRef, type ReactNode } from 'react';
import { Badge } from '@/etro/ui/badge';
import { HistoryIcon, KeyIcon, ShieldCheckIcon } from '@/etro/ui/icons';
import { toast } from '@/etro/ui/toast';
import { SignInContext } from '../lib/sign-in-info';
import { auth, read } from '../lib/api';
import { mayLeave } from '../lib/drafts';
import { useRead } from '../lib/reads';
import { prefersReducedMotion, setQuery, useQuery } from '../lib/router';
import { store } from '../lib/store';
import { Columns, Page, ResourceHeader, Section, TabBody } from '../components/page';
import { FaultNotice } from '../components/FaultNotice';
import { Sessions } from '../components/Sessions';
import { t, tk } from '../i18n';
import { RoleChip } from './settings/people';
import { HowRows } from './profile/parts';
import { ProfileTab } from './profile/ProfileTab';
import { SignInTab } from './profile/SignInTab';
import { KeysTab } from './profile/KeysTab';
import { AppearanceTab } from './profile/AppearanceTab';

const TABS = ['profile', 'sign-in', 'sessions', 'keys', 'appearance'] as const;
type Tab = (typeof TABS)[number];
/** the sections of the Sign-in tab: `?section=` opens the tab and brings the section into view (Settings' links to
 * two-step sign-in, Core's way back from linking a sign-in provider) */
const SIGN_IN_SECTIONS = new Set(['password', 'sign-in', 'two-step', 'passkeys']);

/** which tab the address opens, and the section of Sign-in to bring into view */
function where(q: URLSearchParams): { tab: Tab; section: string | null } {
  const asked = q.get('tab');
  const section = q.get('section');
  const inSignIn = !!section && SIGN_IN_SECTIONS.has(section);
  const tab: Tab = asked ? (TABS.includes(asked as Tab) ? (asked as Tab) : 'profile') : inSignIn ? 'sign-in' : 'profile';
  return { tab, section: tab === 'sign-in' && inSignIn ? section : null };
}

export function ProfilePage() {
  const q = useQuery();
  const { tab, section } = where(q);
  const me = useRead(() => read('GetUser'), []);
  const info = useContext(SignInContext);
  const u = me.value;

  // back from linking an identity at a provider: say how it went, on the Sign-in tab's providers
  useEffect(() => {
    const linked = q.get('linked');
    const err = q.get('link_error');
    // the provider by its name (the sign-in page's list), its id when that cannot be read
    if (linked) {
      const name = info?.providers.find((x) => x.id === linked)?.name ?? linked;
      toast.success(t('profile.linkedLoginlabel', { loginLabel: name }), { description: t('profile.youCanSignInWith') });
    }
    if (err) {
      // Core's refusal in the person's language when it gave its code
      let params: Record<string, unknown> | undefined;
      try {
        params = JSON.parse(q.get('link_params') ?? 'null') ?? undefined;
      } catch {}
      const code = q.get('link_code');
      toast.error(t('profile.thatAccountWasNotLinked'), { description: code ? tk(code, params, err) : err, timeout: 0 });
    }
    if (linked || err) setQuery({ section: 'sign-in', tab: null, linked: null, link_error: null, link_code: null, link_params: null });
    // once, as the page opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // a section asked for by the address comes into view once it is drawn
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!section || !u || shown.current === section) return;
    const el = document.getElementById(`profile-${section}`);
    if (!el) return;
    shown.current = section;
    el.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [section, u]);

  const changed = () => {
    me.refetch();
    // two-step sign-in, passkeys and the password change what /auth/me says (the window reads it: the enrol notice)
    void auth
      .me()
      .then((m) => {
        if (m && m.id === store.user()?.id) store.setUser(m);
      })
      .catch(() => {});
  };
  const renamed = (username: string) => {
    me.mutate((prev) => (prev ? { ...prev, username } : prev));
    if (u) store.patchUser(u.id, { username });
    me.refetch();
  };

  const LINE: Record<Tab, string> = {
    profile: t('profile.yourNameYourGroupsWhat'),
    'sign-in': t('profile.signInTabLine'),
    sessions: t('audit.sessionsLine'),
    keys: t('profile.callVigilFromScriptsAnd'),
    appearance: t('profile.appearanceLine'),
  };
  // on when a sign-in asks for a second step, whatever it is (Core's one answer: `two_step`)
  const twoStep = !!u?.two_step?.asks.length;
  const waiting = (body: () => ReactNode) =>
    me.fault ? (
      <FaultNotice of={me} />
    ) : u ? (
      body()
    ) : (
      <p role="status" className="text-ui text-muted-foreground">
        {t('profile.readingYourAccount')}
      </p>
    );

  return (
    <Page kind="resource">
      <ResourceHeader
        title={t('profile.yourAccount')}
        chips={
          u ? (
            <>
              <RoleChip user={{ ...u, enabled: true }} />
              <Badge
                variant="outline"
                className={twoStep ? undefined : 'font-normal text-muted-foreground'}
                data-two-step={twoStep ? 'on' : 'off'}
              >
                {twoStep ? <ShieldCheckIcon aria-hidden="true" /> : null}
                {twoStep ? t('profile.twoStepOn') : t('profile.twoStepOff')}
              </Badge>
            </>
          ) : null
        }
        facts={<span className="text-ui text-muted-foreground">{LINE[tab]}</span>}
        tabs={[
          { id: 'profile', label: t('profile.tabProfile') },
          { id: 'sign-in', label: t('profile.tabSignIn') },
          { id: 'sessions', label: t('audit.sessions') },
          { id: 'keys', label: t('profile.apiKeys') },
          { id: 'appearance', label: t('settings.appearance') },
        ]}
        tab={tab}
        onTabChange={(x) => void mayLeave().then((ok) => ok && setQuery({ tab: x === 'profile' ? null : x, section: null }))}
      />
      <TabBody tab={tab}>
        {tab === 'profile' ? waiting(() => <ProfileTab me={u!} onRenamed={renamed} />) : null}
        {tab === 'sign-in' ? waiting(() => <SignInTab me={u!} onChanged={changed} />) : null}
        {tab === 'sessions' ? (
          <Columns
            main={<Sessions />}
            side={
              <Section title={t('audit.sessionsHow')}>
                <HowRows
                  rows={[
                    { icon: HistoryIcon, headline: t('audit.sessionsHowIdle') },
                    { icon: KeyIcon, headline: t('audit.sessionsHowChange') },
                  ]}
                />
              </Section>
            }
          />
        ) : null}
        {tab === 'keys' ? <KeysTab /> : null}
        {tab === 'appearance' ? <AppearanceTab /> : null}
      </TabBody>
    </Page>
  );
}
