/**
 * Rotate keys: the agent proposes a new key pair and proves it holds it, Core pins the new public key, and the agent
 * switches (RotateServerKeys, a write: Manage). The fingerprint shown rolls from the old key's to the new one's as the
 * button seals. An admin also sees who set the server up, because an agent an admin onboards lands only in a server an
 * admin set up:
 * - set up by an admin, its key not bound: Bind key (BindServerKey binds the key pinned now, never one this page sends);
 * - added by someone who is not an admin: said so, with Mark as set up by an admin… (MarkServerSetUpByAdmin), asked
 *   first with what it gives away. Removing the server is the other cure.
 */
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Roll } from '@/etro/ui/roll';
import { toast } from '@/etro/ui/toast';
import { KeyIcon, KeyRoundIcon } from '@/etro/ui/icons';
import { write, ApiError } from '../../lib/api';
import { store, useUser } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { useAsk } from '../../components/AskFirst';
import { useWork } from '../../components/use-work';
import type { ServerRecord } from './shared';
import { t } from '../../i18n';

const words = (e: unknown) => (e instanceof ApiError ? e.message : String((e as Error)?.message ?? e));

export function KeysDialog(p: { open: boolean; onClose: () => void; server: ServerRecord; onRotated: () => void }) {
  const [fp, setFp] = useState<string | null>(null);
  const lists = useValue(store.lists);
  const user = useUser();
  const { ask, Asking } = useAsk();
  const rotateWork = useWork();
  const bindWork = useWork();
  const markWork = useWork();
  const shown = fp ?? lists.Server.find((x) => x.id === p.server.id)?.info.fingerprint ?? '—';
  const admin = !!user?.admin && !fp;
  const adminMade = p.server.info?.created_by_admin === true;
  const unbound = admin && adminMade && !!p.server.config?.public_key && p.server.info?.key_bound_by_admin !== true;
  const notAdmins = admin && !adminMade;
  const close = () => {
    setFp(null);
    p.onClose();
  };
  const rotate = async () => {
    if (rotateWork.working) return;
    const r = await rotateWork.run(() => write('RotateServerKeys', { server: p.server.id }));
    if (!r.ok) {
      toast.error(t('server.rotateKeys2'), { description: words(r.error) });
      return;
    }
    setFp(r.value.fingerprint);
    p.onRotated();
    toast.success(t('server.newKeyForName', { name: p.server.name }), { description: r.value.fingerprint });
  };
  const act = async (work: ReturnType<typeof useWork>, name: 'BindServerKey' | 'MarkServerSetUpByAdmin', title: string) => {
    if (work.working) return;
    const r = await work.run(() => write(name, { server: p.server.id }));
    if (!r.ok) {
      toast.error(title, { description: words(r.error) });
      return;
    }
    p.onRotated();
    toast.success(title, { description: shown });
  };
  const mark = async () => {
    const ok = await ask({
      title: t('server.markNameAsSetUp', { name: p.server.name }),
      body: t('server.anAgentYouOnboardUnder', { name: p.server.name }),
      confirm: t('server.markAsSetUpBy2'),
      danger: true,
    });
    if (ok) void act(markWork, 'MarkServerSetUpByAdmin', t('server.nameIsMarkedAsSet', { name: p.server.name }));
  };
  return (
    <>
      <Dialog open={p.open} onOpenChange={(o) => !o && close()}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('server.rotateKeysOnName', { name: p.server.name })}</DialogTitle>
            <DialogDescription>{t('server.theAgentMakesANew')}</DialogDescription>
          </DialogHeader>
          <div className="grid min-w-0 gap-4">
            <div className="grid gap-1">
              <span className="text-meta text-muted-foreground">{fp ? t('server.newKey') : t('server.currentKey')}</span>
              <code data-new={fp ? '' : undefined} className="font-mono text-ui break-all data-[new]:text-mark">
                <Roll k={shown}>{shown}</Roll>
              </code>
            </div>
            {unbound ? (
              <div className="grid gap-2 rounded-lg border border-border p-3">
                <p className="text-ui text-muted-foreground">{t('server.noAdminHasBoundThis')}</p>
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    working={bindWork.working}
                    seal={bindWork.seal}
                    onClick={() => void act(bindWork, 'BindServerKey', t('server.nameSKeyIsBound', { name: p.server.name }))}
                  >
                    <KeyIcon aria-hidden="true" />
                    {bindWork.status === 'working'
                      ? t('work.binding')
                      : bindWork.status === 'done'
                        ? t('server.bound')
                        : t('server.bindKey')}
                  </Button>
                </div>
              </div>
            ) : null}
            {notAdmins ? (
              <div className="grid gap-2 rounded-lg border border-border p-3">
                <p className="text-ui text-muted-foreground">{t('server.someoneWhoIsNotAn')}</p>
                <div>
                  <Button variant="outline" size="sm" working={markWork.working} seal={markWork.seal} onClick={() => void mark()}>
                    {markWork.status === 'working'
                      ? t('work.marking')
                      : markWork.status === 'done'
                        ? t('server.marked')
                        : t('server.markAsSetUpBy')}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={close}>
              {fp ? t('server.close') : t('server.cancel')}
            </Button>
            <Button working={rotateWork.working} seal={rotateWork.seal} onClick={() => void rotate()}>
              <KeyRoundIcon aria-hidden="true" />
              {rotateWork.status === 'working'
                ? t('work.rotating')
                : rotateWork.status === 'done'
                  ? t('server.rotated')
                  : t('server.rotateKeys2')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Asking />
    </>
  );
}
