/**
 * Add a node: the command a new machine runs to join the swarm, as a worker or a manager (GetSwarmJoinCommand, read as
 * the dialog opens and when the role changes), with a copy button. The token in it is a credential: it is said so.
 */
import { useState } from 'react';
import { CopyButton } from '@/etro/ui/copy-button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { read } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { FaultNotice } from '../../components/FaultNotice';
import { t } from '../../i18n';

export function JoinDialog(p: { open: boolean; onClose: () => void; swarm: string }) {
  const [role, setRole] = useState<'worker' | 'manager'>('worker');
  const cmd = useRead(() => read('GetSwarmJoinCommand', { swarm: p.swarm, role }), p.open ? [p.swarm, role] : null);
  const command = cmd.value?.command;
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('swarm.addANode')}</DialogTitle>
          <DialogDescription>{t('swarm.runThisOnTheNew')}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-3">
          <SegmentedControl<string>
            aria-label={t('swarm.asA')}
            size="sm"
            value={role}
            onValueChange={(v) => setRole(v as 'worker' | 'manager')}
          >
            <SegmentedControlItem value="worker">{t('swarm.worker')}</SegmentedControlItem>
            <SegmentedControlItem value="manager">{t('swarm.manager2')}</SegmentedControlItem>
          </SegmentedControl>
          {command ? (
            <>
              <div className="flex min-w-0 items-start gap-2 rounded-md border border-border bg-muted p-3">
                <code data-join-command="" className="min-w-0 flex-1 font-mono text-meta break-all text-foreground">
                  {command}
                </code>
                <CopyButton
                  value={command}
                  aria-label={t('swarm.copy')}
                  copiedLabel={t('swarm.copied')}
                  failedLabel={t('login.copyFailed')}
                />
              </div>
              <p className="text-meta text-muted-foreground">{t('swarm.theTokenInItLets')}</p>
            </>
          ) : cmd.fault ? (
            <FaultNotice of={cmd} inline />
          ) : (
            <p role="status" className="text-ui text-muted-foreground">
              {t('swarm.reading')}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
