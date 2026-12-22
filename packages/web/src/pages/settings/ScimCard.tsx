/**
 * Provisioning (SCIM), on Directory sign-in (Core: scim.ts). An identity provider (Okta, Microsoft Entra ID) makes
 * accounts here, keeps their name and email, and ends their access the moment the directory does. Users only: groups,
 * roles and permissions are set in Vigil.
 *
 * The connections (each its name, how its token starts, how many accounts it manages, whether it reaches every account
 * or only the ones it made (a switch, at once), when it was last used; Delete asks first), New connection (the token
 * is shown once, then never again), and the setup for Okta and for Entra as the values to type in, each to copy.
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { KeyIcon, PlusIcon, SyncIcon, TrashIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import type { ScimConnection } from '@vigil/shared';
import { read, write } from '../../lib/api';
import { ago } from '../../lib/format';
import { useRead } from '../../lib/reads';
import { Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { RowTile } from '../../components/SidePanels';
import { TextField } from '../../components/ConfigForm';
import { useAsk } from '../../components/AskFirst';
import { act } from './kit';
import { CopyValue, DialogField, Row, RowList, dots } from './rows';
import { Msg, t } from '../../i18n';

type Idp = 'okta' | 'entra';
/** the two identity providers by their names */
const IDP_NAME: Record<Idp, string> = { okta: 'Okta', entra: 'Microsoft Entra ID' }; // i18n-ignore: products' names

export function ScimCard() {
  const data = useRead(() => read('ListScimConnections'), []);
  const [making, setMaking] = useState(false);
  const [idp, setIdp] = useState<Idp>('okta');
  const { ask, Asking } = useAsk();
  const conns = data.value?.connections ?? [];
  const base = data.value?.base_url ?? '';
  /** which accounts it reaches: the ones it made (as it is made), or every person's */
  const reach = async (c: ScimConnection, all: boolean) => {
    await act(
      () => write('UpdateScimConnection', { id: c.id, manage_all: all }),
      all ? t('security.connectionManagesAll', { name: c.name }) : t('security.connectionManagesOwn', { name: c.name }),
    );
    data.refetch();
  };
  const drop = async (c: ScimConnection) => {
    const yes = await ask({
      title: t('security.deleteConnection', { name: c.name }),
      body: t('security.deleteConnectionBody', { n: c.users }),
      confirm: t('settings.delete'),
      danger: true,
    });
    if (!yes) return;
    await act(() => write('DeleteScimConnection', { id: c.id }), t('security.connectionDeleted', { name: c.name }));
    data.refetch();
  };
  /** a provider's own words (its form's labels, in English whatever the reader's language) */
  const theirs = (inner: ReactNode) => <span lang="en">{inner}</span>;
  // the values a provider's form asks for: what it is called there, what to type, and whether to copy it
  const setup: [ReactNode, ReactNode, string?][] =
    idp === 'okta'
      ? [
          [theirs(t('security.oktaBaseUrl')), base, t('security.oktaBaseUrl')],
          [theirs(t('security.oktaUniqueField')), 'userName', t('security.oktaUniqueField')],
          [theirs(t('security.oktaActions')), <Msg key="a" k="security.oktaActionsValue" values={{ en: theirs }} />],
          [theirs(t('security.oktaAuthMode')), theirs('HTTP Header')], // i18n-ignore: the choice's name in Okta's form
          [theirs(t('security.oktaToken')), t('security.theConnectionsToken')],
        ]
      : [
          [t('security.entraTenantUrl'), base, t('security.entraTenantUrl')],
          [t('security.entraSecretToken'), t('security.theConnectionsToken')],
          [t('security.entraMapping'), 'userPrincipalName → userName'], // i18n-ignore: attribute names
          [t('security.entraScope'), t('security.entraScopeValue')],
          [t('security.entraGroups'), t('security.entraGroupsValue')],
        ];
  return (
    <>
      <Section
        title={t('security.provisioning')}
        description={
          data.value ? (conns.length ? t('security.nConnections', { n: conns.length }) : t('security.provisioningOff')) : undefined
        }
        actions={
          <Button variant="outline" size="sm" onClick={() => setMaking(true)}>
            <PlusIcon aria-hidden="true" />
            {t('security.newConnection')}
          </Button>
        }
        flush
      >
        {data.fault ? (
          <div className="p-3">
            <FaultNotice of={data} />
          </div>
        ) : null}
        <RowList label={t('security.provisioning')}>
          <Row lead={<RowTile icon={SyncIcon} />} title={t('security.provisioningWhat')} line={t('security.provisioningLine')} />
          {conns.map((c) => (
            <Row
              key={c.id}
              data-row={c.id}
              lead={<RowTile icon={KeyIcon} />}
              title={<span className="font-medium">{c.name}</span>}
              line={
                <>
                  <code className="font-mono">{c.token_hint}…</code>
                  {' · '}
                  {dots([
                    t('security.nAccounts', { n: c.users }),
                    c.manage_all ? t('security.reachesEveryAccount') : t('security.reachesOwnAccounts'),
                    c.last_used_at ? t('security.lastUsed', { ago: ago(c.last_used_at) }) : t('security.neverUsed'),
                    t('security.madeBy', { by: c.created_by, ago: ago(c.created_at) }),
                  ])}
                </>
              }
              end={
                <>
                  <Switch
                    aria-label={t('security.manageEveryAccount')}
                    checked={c.manage_all}
                    onCheckedChange={(on) => void reach(c, on)}
                  />
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t('security.deleteConnection', { name: c.name })}
                    title={t('security.deleteConnection', { name: c.name })}
                    onClick={() => void drop(c)}
                  >
                    <TrashIcon aria-hidden="true" />
                  </Button>
                </>
              }
            />
          ))}
        </RowList>
      </Section>

      <Section
        title={t('security.setItUp')}
        description={t('security.setItUpLine')}
        actions={
          <SegmentedControl<Idp> size="sm" aria-label={t('security.identityProvider')} value={idp} onValueChange={setIdp}>
            <SegmentedControlItem value="okta">{IDP_NAME.okta}</SegmentedControlItem>
            <SegmentedControlItem value="entra">{IDP_NAME.entra}</SegmentedControlItem>
          </SegmentedControl>
        }
      >
        <div className="grid gap-3" data-scim-setup={idp}>
          <p className="text-ui text-muted-foreground">{idp === 'okta' ? t('security.oktaWhere') : t('security.entraWhere')}</p>
          {/* the columns of the form rows above (a third for the label, gap-8), so the values start where their controls do;
              a value in words sits as far down as a copy field's text, level with its label */}
          <dl className="grid gap-x-8 gap-y-3 text-ui sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            {setup.map(([label, value, name], i) => (
              <div key={i} className="contents">
                <dt className="text-muted-foreground sm:pt-2">{label}</dt>
                <dd className={cn('min-w-0 text-foreground', !(name && typeof value === 'string') && 'sm:pt-2')}>
                  {name && typeof value === 'string' ? <CopyValue value={value} label={t('security.copyValue', { label: name })} /> : value}
                </dd>
              </div>
            ))}
          </dl>
          <p className="text-ui text-muted-foreground">{t('security.scimHow')}</p>
        </div>
      </Section>

      <NewConnection open={making} base={base} onClose={() => setMaking(false)} onMade={data.refetch} />
      <Asking />
    </>
  );
}

/** A new connection: its name; Core answers with its token, shown here once and never again. */
function NewConnection({ open, base, onClose, onMade }: { open: boolean; base: string; onClose: () => void; onMade: () => void }) {
  const id = useId();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ token: string; connection: ScimConnection } | null>(null);
  useEffect(() => {
    if (!open) return;
    setName('');
    setMade(null);
  }, [open]);
  const make = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    const r = await act(() => write('CreateScimConnection', { name: name.trim() }));
    setBusy(false);
    if (r) {
      setMade(r);
      onMade();
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg" data-dialog="scim-connection">
        <DialogHeader>
          <DialogTitle>{made ? t('security.connectionMade', { name: made.connection.name }) : t('security.newConnection')}</DialogTitle>
          <DialogDescription>{made ? t('security.tokenOnce') : t('security.newConnectionLine')}</DialogDescription>
        </DialogHeader>
        {made ? (
          <div className="grid gap-4">
            <DialogField label={t('security.bearerToken')}>
              <CopyValue value={made.token} label={t('security.bearerToken')} />
            </DialogField>
            <DialogField label={t('security.baseUrl')}>
              <CopyValue value={base} label={t('security.baseUrl')} />
            </DialogField>
            <p className="text-meta text-muted-foreground">{t('security.tokenOnlyScim')}</p>
          </div>
        ) : (
          <DialogField label={t('settings.name')} id={`${id}-name`} line={t('security.connectionNameLine')}>
            <TextField
              id={`${id}-name`}
              value={name}
              onInput={setName}
              placeholder={t('security.connectionNamePlaceholder')}
              onEnter={() => void make()}
              autoFocus
            />
          </DialogField>
        )}
        <DialogFooter>
          {made ? (
            <Button data-dialog-main="" onClick={onClose}>
              {t('security.done')}
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={onClose}>
                {t('settings.cancel')}
              </Button>
              <Button data-dialog-main="" disabled={!name.trim()} working={busy} onClick={() => void make()}>
                {t('security.makeConnection')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
