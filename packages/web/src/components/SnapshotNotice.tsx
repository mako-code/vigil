import { useMemo } from 'react';
import { ago, dateTime, tick } from '../lib/format';
import { faultOf, type ReadFault } from '../lib/reads';
import { useValue } from '../lib/signal';
import type { Snapshot } from '../lib/snapshot';
import { t } from '../i18n';
import { FaultNotice } from './FaultNotice';

/** Shared reads keep their last good data. Only the failure is announced, never each tick of its age. */
type Status = Snapshot | { at: number; fault: ReadFault | undefined };
export function SnapshotNotice({ status, retry, label }: { status: Status; retry: () => void; label: string }) {
  const { at } = status;
  const error = 'error' in status ? status.error : null;
  const sharedFault = useMemo(() => (error == null ? undefined : faultOf(error)), [error]);
  const fault = 'fault' in status ? status.fault : sharedFault;
  const now = useValue(tick);
  if (at && !fault) return null;
  return (
    <div data-snapshot={fault ? (at ? 'stale' : 'unavailable') : 'loading'} className="grid gap-1 px-4 py-3 text-ui wrap-anywhere">
      {!fault ? (
        <span role="status" className="text-muted-foreground">
          {label} · {t('parts.reading')}
        </span>
      ) : (
        <>
          <span className="font-medium" title={at ? dateTime(at) : undefined}>
            {at ? t('parts.snapshotStale', { label, age: ago(at, Math.max(at, now)) }) : t('parts.snapshotUnavailable', { label })}
          </span>
          <FaultNotice of={{ fault, refetch: retry }} inline />
        </>
      )}
    </div>
  );
}
