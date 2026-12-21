/**
 * Small parts the Watch pages share (Activity, Docker events, Alerts, a channel's page):
 *
 *   CountChip   a filter chip with its count: pressed while it filters, pressed again shows every one again
 *   Bars        a bar a minute or a day (Etro's bar chart), with the axis said under it
 *   NewRows     "3 new": the rows that wait while you read, one press brings them in
 */
import type { ReactNode } from 'react';
import { Toggle } from '@/etro/ui/toggle';
import { Button } from '@/etro/ui/button';
import { BarChart } from '@/etro/ui/bar-chart';
import { ArrowUpIcon } from '@/etro/ui/icons';
import { num } from '../../lib/format';
import { locale } from '../../i18n';

export function CountChip({
  pressed,
  onPress,
  count,
  children,
}: {
  pressed: boolean;
  onPress: () => void;
  count?: number;
  children: ReactNode;
}) {
  return (
    <Toggle variant="outline" size="sm" pressed={pressed} onPressedChange={onPress}>
      {children}
      {count !== undefined ? <span className="text-muted-foreground tabular-nums">{num(count)}</span> : null}
    </Toggle>
  );
}

/**
 * Bars oldest first: `labels[i]` names bar i (the table view's rows), `series` is what a bar counts, `axis` what a bar
 * is (a minute, a day): the chart's keyboard hint and its table say it, never the data's field name.
 */
export function Bars({
  title,
  description,
  values,
  labels,
  series,
  axis,
  footer,
}: {
  title: ReactNode;
  description?: ReactNode;
  values: number[];
  labels: string[];
  series: string;
  axis: string;
  footer?: ReactNode;
}) {
  const data = values.map((n, i) => ({ at: labels[i] ?? String(i), n }));
  return (
    <BarChart
      title={title}
      titleAs="h3"
      description={description}
      data={data}
      index="at"
      indexLabel={axis}
      series={[{ key: 'n', label: series }]}
      height={96}
      valueLabels="none"
      legend={false}
      locale={locale()}
      // Etro's footer already sits at the card's text edge; `text-pretty` keeps a caption's last word off a line of its own
      footer={footer ? <p className="text-meta text-pretty text-muted-foreground">{footer}</p> : undefined}
    />
  );
}

/** The rows waiting behind "N new": a press brings them in and the list's top into view. It rides the top of the view
 * while the list is scrolled and takes no room of its own. */
export function NewRows({ n, label, onRelease }: { n: number; label: string; onRelease: () => void }) {
  if (!n) return null;
  return (
    <div className="sticky top-2 z-10 flex h-0 justify-center overflow-visible">
      <Button variant="secondary" size="sm" className="shadow-float" onClick={onRelease} aria-live="polite">
        <ArrowUpIcon aria-hidden="true" />
        {label}
      </Button>
    </div>
  );
}
