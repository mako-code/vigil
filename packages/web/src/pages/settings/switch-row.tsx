/**
 * A switch in a dialog's form, with its label (and a line under it) beside it: Settings › Build machines' and
 * Onboarding keys' dialogs. The label names the switch (Base UI's switch is a span: a label's `for` does not reach it).
 */
import { useId } from 'react';
import { Switch } from '@/etro/ui/switch';

export function SwitchRow({
  label,
  line,
  checked,
  onChange,
}: {
  label: string;
  line?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="grid gap-0.5">
        <span id={id} className="text-ui font-medium text-foreground">
          {label}
        </span>
        {line ? <span className="text-meta text-muted-foreground">{line}</span> : null}
      </span>
      <Switch aria-labelledby={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
