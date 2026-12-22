/**
 * A field for a secret or any other value that may be a whole file: one line to type in, and a pasted key, certificate
 * or JSON arrives with its lines (lib/pasted), still hidden. Hidden it is dots, with how many lines it holds under it;
 * shown it is a text of as many lines as it has (always one with `lines`, where Enter starts a new line).
 *
 *   <ValueField secret ariaLabel={t('…')} value={v} onInput={setV} />      dots, with its eye
 *   <ValueField secret shown={shown} … />                                  dots or text as the caller's own eye says
 *   <ValueField … />                                                       a plain value: text
 */
import { useId, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type Ref } from 'react';
import { Button } from '@/etro/ui/button';
import { Input } from '@/etro/ui/input';
import { Textarea } from '@/etro/ui/textarea';
import { EyeIcon, EyeOffIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { hiddenEdit, pastedText, severalLines, spliced } from '../lib/pasted';
import { t } from '../i18n';

export function ValueField(p: {
  value: string;
  onInput: (v: string) => void;
  /** dots until it is shown */
  secret?: boolean;
  /** whether it is shown, when the caller has an eye of its own (then none is drawn here) */
  shown?: boolean;
  /** shown, it is a text field however short its value */
  lines?: boolean;
  maxRows?: number;
  size?: 'sm' | 'default';
  id?: string;
  ariaLabel?: string;
  describedBy?: string;
  placeholder?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  invalid?: boolean;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  /** taken before the value itself (true: the paste is dealt with) */
  onPasteText?: (text: string) => boolean;
  /** `data-…` hooks for the field itself */
  hooks?: Record<`data-${string}`, string>;
  className?: string;
}) {
  const [own, setOwn] = useState(false);
  const shown = !p.secret || (p.shown ?? own);
  const many = severalLines(p.value);
  const linesId = useId();
  const field = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  // a text field while the value has lines, and while someone is in it: it never turns into a line under their hands
  const [inText, setInText] = useState(false);
  const asText = shown && (many || !!p.lines || inText);
  // a paste of several lines swaps the field: the focus goes on in the new one, at the end of what was pasted
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current === null) return;
    const at = caret.current;
    caret.current = null;
    const el = field.current;
    el?.focus();
    if (el && el.type !== 'password') el.setSelectionRange(at, at);
  });

  const onPaste = (e: ClipboardEvent<HTMLElement>) => {
    if (p.readOnly || p.disabled) return;
    const text = e.clipboardData.getData('text');
    if (p.onPasteText?.(text)) return e.preventDefault();
    if (!/[\r\n]/.test(text)) return;
    e.preventDefault();
    const el = e.target as HTMLInputElement;
    // dots of several lines are replaced as a whole: where the caret stands in them says nothing
    const whole = many && !shown;
    const from = whole ? 0 : (el.selectionStart ?? p.value.length);
    const to = whole ? p.value.length : (el.selectionEnd ?? p.value.length);
    caret.current = from + pastedText(text).length;
    p.onInput(spliced(p.value, from, to, text));
  };
  const common = {
    id: p.id,
    'aria-label': p.ariaLabel,
    'aria-invalid': p.invalid || undefined,
    placeholder: p.placeholder,
    disabled: p.disabled,
    readOnly: p.readOnly,
    autoFocus: p.autoFocus,
    spellCheck: false,
    autoComplete: 'off',
    autoCorrect: 'off',
    autoCapitalize: 'off',
    translate: 'no' as const,
    onPaste,
    onKeyDown: p.onKeyDown,
    ...p.hooks,
  };
  const eye = p.secret && p.shown === undefined && !p.disabled;
  const n = p.value.replace(/\n$/, '').split('\n').length;
  return (
    <span className={cn('grid min-w-0 gap-1', p.className)}>
      <span className="relative block min-w-0">
        {asText ? (
          <Textarea
            {...common}
            ref={field as Ref<HTMLTextAreaElement>}
            aria-describedby={p.describedBy}
            value={p.value}
            onValueChange={(v) => p.onInput(String(v))}
            onFocus={() => setInText(true)}
            onBlur={() => setInText(false)}
            minRows={1}
            maxRows={p.maxRows ?? 6}
            className={cn('font-mono', eye && 'pe-9')}
          />
        ) : (
          <Input
            {...common}
            ref={field as Ref<HTMLInputElement>}
            size={p.size}
            aria-describedby={[p.describedBy, many ? linesId : ''].filter(Boolean).join(' ') || undefined}
            type={shown ? 'text' : 'password'}
            value={p.value}
            onChange={(e) => {
              const now = e.currentTarget.value;
              p.onInput(many ? hiddenEdit(p.value, now, (e.nativeEvent as InputEvent).inputType ?? '') : now);
            }}
            className={cn('font-mono', eye && 'pe-9')}
          />
        )}
        {eye ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            // at the field's end, as every secret field has it, and beside the first line of a longer one
            className="absolute end-0.5 top-0.5"
            aria-label={shown ? t('ui.valueHide') : t('ui.valueShow')}
            title={shown ? t('ui.valueHide') : t('ui.valueShow')}
            onClick={() => setOwn(!shown)}
          >
            {shown ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
          </Button>
        ) : null}
      </span>
      {many && !shown ? (
        <span id={linesId} className="text-meta text-muted-foreground" data-value-lines={n}>
          {t('ui.valueLines', { n })}
        </span>
      ) : null}
    </span>
  );
}
