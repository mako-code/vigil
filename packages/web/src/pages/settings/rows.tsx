/**
 * Rows in a card, as the people and sign-in pages list things (a group, a role, a provider, a connection):
 *
 *   <RowList label>…</RowList>                 the rows, divided by hairlines (a Section's body with `flush`)
 *   <Row lead title line end />                its tile, what it is, a quiet line under it, what sits at its end
 *   <SwitchRow icon title line checked onChange label disabled? why? />   a row whose switch applies at once
 *   dots([…])                                  facts in one quiet line: "Password · 2 passkeys · since 3 May"
 */
import type { ReactNode } from 'react';
import { CopyButton } from '@/etro/ui/copy-button';
import { Switch } from '@/etro/ui/switch';
import { cn } from '@/etro/lib/utils';
import type { Icon } from '../../lib/icons';
import { RowTile } from '../../components/SidePanels';
import { Why } from '../../components/why';
import { t } from '../../i18n';

/** A value shown once to copy (an invitation link, a key's secret, a token): whole, in mono, with its copy button. */
export function CopyValue({ value, label, className }: { value: string; label: string; className?: string }) {
  return (
    <div className={cn('flex min-w-0 items-start gap-1 rounded-md border border-border bg-muted ps-3 pe-1', className)}>
      <code className="min-w-0 flex-1 py-2 font-mono text-meta break-all text-foreground" data-copy-value="">
        {value}
      </code>
      <CopyButton value={value} aria-label={label} copiedLabel={t('parts.copied')} failedLabel={t('login.copyFailed')} className="mt-1" />
    </div>
  );
}

/** A field of a dialog: its label over its control (`id` ties them), a quiet line under it. */
export function DialogField({ label, id, line, children }: { label: string; id?: string; line?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      {id ? (
        <label htmlFor={id} className="text-ui font-medium text-foreground">
          {label}
        </label>
      ) : (
        <span className="text-ui font-medium text-foreground">{label}</span>
      )}
      {children}
      {line ? <div className="text-meta text-muted-foreground">{line}</div> : null}
    </div>
  );
}

/** Facts in one quiet line, the empty ones left out. */
export const dots = (items: (string | false | null | undefined | 0)[]) => items.filter(Boolean).join(' · ');

/** Rows in a card, divided by hairlines. */
export function RowList({ children, label, className }: { children: ReactNode; label?: string; className?: string }) {
  return (
    <ul aria-label={label} className={cn('grid divide-y divide-border', className)}>
      {children}
    </ul>
  );
}

/** One row: what leads it, what it is and a quiet line under it, and what sits at its end. */
export function Row({
  lead,
  title,
  line,
  end,
  className,
  ...rest
}: {
  lead?: ReactNode;
  title: ReactNode;
  line?: ReactNode;
  end?: ReactNode;
  className?: string;
  'data-row'?: string;
}) {
  return (
    <li {...rest} className={cn('flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5 text-ui', className)}>
      {lead}
      <span className="grid min-w-0 flex-1 basis-48 gap-0.5">
        <span className="min-w-0 break-words text-foreground">{title}</span>
        {line ? <span className="min-w-0 break-words text-meta text-muted-foreground">{line}</span> : null}
      </span>
      {end ? <span className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">{end}</span> : null}
    </li>
  );
}

/**
 * A row whose switch applies at once: its icon, what it is, what turning it does. `disabled` with `why`: unavailable
 * now for that reason (focusable, read-only, the reason on hover and focus).
 */
export function SwitchRow({
  icon,
  title,
  line,
  checked,
  onChange,
  label,
  disabled,
  why,
}: {
  icon: Icon;
  title: ReactNode;
  line?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  /** the switch's name for readers */
  label: string;
  disabled?: boolean;
  why?: string;
}) {
  return (
    <Row
      lead={<RowTile icon={icon} />}
      title={title}
      line={line}
      end={
        disabled ? (
          <Why why={why} mode="readOnly">
            <Switch aria-label={label} checked={checked} readOnly aria-disabled className="cursor-not-allowed opacity-50" />
          </Why>
        ) : (
          <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
        )
      }
    />
  );
}
