/**
 * Pieces both deploy flows draw (AppNew.tsx, AppNewImage.tsx): the icon a template or a popular image names, a git
 * host's icon, a short list of what happens (each line an icon tile, a headline and a line under it), and a field
 * with its label over it, its line under it and what is wrong with it under that.
 */
import type { ReactNode } from 'react';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import {
  ActivityIcon,
  BoltIcon,
  BranchIcon,
  ChartLineIcon,
  CommitIcon,
  DatabaseIcon,
  GlobeIcon,
  PackageIcon,
  WorkflowIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import type { Icon } from '../../lib/icons';
import type { Template } from './draft';

/** the icons Core's templates and popular images name, drawn with Etro's set (an unknown one is an app's) */
const NAMED: Record<string, Icon> = {
  globe: GlobeIcon,
  'v-volume': DatabaseIcon,
  bolt: BoltIcon,
  'v-activity': ActivityIcon,
  chart: ChartLineIcon,
  'v-repo': CommitIcon,
  'v-workflow': WorkflowIcon,
  'v-vigil': GlobeIcon,
};
export const namedIcon = (name: string | undefined): Icon => (name && NAMED[name]) || PackageIcon;
export const templateIcon = (template: Template) => namedIcon(template.source === 'yours' ? undefined : template.icon);

/** a git host's icon: GitHub's for github.com (and its subdomains), a plain repository's for any other */
export const gitHostIcon = (provider?: string): Icon =>
  !provider || /(^|\.)github\.com$/i.test(provider.replace(/:\d+$/, '')) ? BranchIcon : CommitIcon;

/** an icon on a quiet tile; `tone="mark"` for the one that leads */
export function IconTile({ icon: I, tone, className }: { icon: Icon; tone?: 'mark'; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-md border',
        tone === 'mark' ? 'border-mark-line bg-mark-wash text-mark' : 'border-border bg-muted text-muted-foreground',
        className,
      )}
    >
      <I className="size-4" />
    </span>
  );
}

export interface Line {
  key: string;
  icon: Icon;
  tone?: 'mark';
  headline: ReactNode;
  line?: ReactNode;
}

/** what happens, in order: each line an icon tile, a headline and a line under it */
export function Lines({ label, lines }: { label: string; lines: Line[] }) {
  return (
    <ul aria-label={label} className="grid gap-3">
      {lines.map((l) => (
        <li key={l.key} className="flex min-w-0 gap-3">
          <IconTile icon={l.icon} tone={l.tone} />
          <div className="grid min-w-0 gap-0.5">
            <span className="text-ui font-medium">{l.headline}</span>
            {l.line ? <span className="text-meta text-pretty text-muted-foreground">{l.line}</span> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** a text field: its label over it, its line under it, what is wrong with it under that (what was typed stays) */
export function TextInput(p: {
  label: string;
  value: string;
  onInput: (v: string) => void;
  placeholder?: string;
  description?: ReactNode;
  /** what is wrong with it, said under it */
  error?: string;
  /** a warning: drawn as wanting a look, said by the caller */
  warn?: boolean;
  mono?: boolean;
  /** Enter does this (and never continues the step) */
  onEnter?: () => void;
  onBlur?: () => void;
  autoFocus?: boolean;
  /** nothing to type here now: `description` says why */
  readOnly?: boolean;
  /** no label drawn: the name to a screen reader */
  bare?: boolean;
  className?: string;
}) {
  return (
    <Field invalid={!!p.error} className={p.className}>
      {p.bare ? null : <FieldLabel>{p.label}</FieldLabel>}
      <Input
        value={p.value}
        onValueChange={(v) => p.onInput(String(v))}
        placeholder={p.placeholder}
        aria-label={p.bare ? p.label : undefined}
        aria-invalid={p.error || p.warn ? true : undefined}
        spellCheck={p.mono ? false : undefined}
        autoComplete="off"
        autoFocus={p.autoFocus}
        readOnly={p.readOnly}
        onBlur={p.onBlur}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && p.onEnter) {
            e.preventDefault();
            p.onEnter();
          }
        }}
        className={cn(p.mono && 'font-mono')}
      />
      {p.description ? <FieldDescription>{p.description}</FieldDescription> : null}
      <FieldError match={!!p.error}>{p.error}</FieldError>
    </Field>
  );
}

/** a choice from a list, with its label over it and its line under it */
export function SelectInput<T extends string>(p: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  placeholder?: string;
  description?: ReactNode;
  className?: string;
}) {
  return (
    <Field className={p.className}>
      <FieldLabel>{p.label}</FieldLabel>
      <Select<T> items={p.options} value={p.value} onValueChange={(v) => v !== null && p.onChange(v)}>
        <SelectTrigger aria-label={p.label} className="w-full min-w-40">
          <SelectValue placeholder={p.placeholder} />
        </SelectTrigger>
        <SelectContent>
          {p.options.map((o) => (
            <SelectItem key={o.value || '\u00b7none'} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {p.description ? <FieldDescription>{p.description}</FieldDescription> : null}
    </Field>
  );
}
