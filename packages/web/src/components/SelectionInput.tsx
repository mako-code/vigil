import { ComboboxValue } from '@/etro/ui/combobox';
import { MultiSelectInput } from '@/etro/ui/multi-select';
import { cn } from '@/etro/lib/utils';
import { t } from '../i18n';
import './selection.css';

interface SelectionProps {
  label: string;
  placeholder?: string;
  invalid?: boolean;
  className?: string;
  getChipLabel?: (item: unknown) => string;
}

/** Keep all values registered with the combobox. Focusing the field reveals the full list and its removal controls. */
export function SelectionInput({ label, placeholder, invalid, className, getChipLabel }: SelectionProps) {
  return (
    <ComboboxValue>
      {(items: unknown[]) => (
        <div className={cn('relative w-full min-w-0', className)} data-slot="selection-field" data-many={items.length > 2 || undefined}>
          <MultiSelectInput
            aria-label={label}
            chipsLabel={label}
            aria-invalid={invalid || undefined}
            aria-description={items.length > 2 ? t('parts.selectionCount', { count: items.length }) : undefined}
            placeholder={placeholder}
            getChipLabel={getChipLabel}
          />
          {items.length > 2 && (
            <span
              data-slot="selection-count"
              aria-hidden="true"
              className="pointer-events-none absolute inset-e-2 top-1/2 hidden -translate-y-1/2 rounded-sm bg-secondary px-1.5 py-0.5 text-meta font-medium text-secondary-foreground tabular-nums"
            >
              +{items.length - 2}
            </span>
          )}
        </div>
      )}
    </ComboboxValue>
  );
}
