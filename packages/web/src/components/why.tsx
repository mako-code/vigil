/**
 * A control that is unavailable just now, and why. Restart while the thing is not running,
 * Deploy while a deploy runs, Save with nothing to save: the control stays in the tab order and is marked aria-disabled
 * (Base UI's `focusableWhenDisabled`, which also blocks its action), and its reason is said on hover and on keyboard
 * focus (Etro's tooltip) and to screen readers (`aria-describedby`). Never the native `disabled` attribute for it: a
 * disabled control cannot be focused, so its reason could not be reached by keyboard. What a person may never do is
 * not drawn at all.
 *
 *   <Why why={running ? undefined : t('apps.itIsNotRunning')}>
 *     <Button onClick={restart}>{t('apps.restart')}</Button>
 *   </Why>
 *
 * With a reason, the child (an Etro Button, or anything that takes Base UI's `disabled` and `focusableWhenDisabled`) is
 * made unavailable; without one it is drawn as it is. `mode="readOnly"` is for a control with no focusable disabled form
 * (a switch): the child is made read-only and aria-disabled by its caller, and gets the reason here.
 */
import { cloneElement, useId, type ReactElement } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/etro/ui/tooltip';

export function Why({
  why,
  mode = 'disabled',
  children,
}: {
  why?: string | null;
  mode?: 'disabled' | 'readOnly';
  children: ReactElement<Record<string, unknown>>;
}) {
  const id = useId();
  if (!why) return children;
  const described = [children.props['aria-describedby'], id].filter(Boolean).join(' ');
  const props =
    mode === 'disabled'
      ? { disabled: true, focusableWhenDisabled: true, 'aria-describedby': described }
      : { 'aria-describedby': described };
  return (
    <>
      <Tooltip>
        <TooltipTrigger render={cloneElement(children, props)} />
        <TooltipContent>{why}</TooltipContent>
      </Tooltip>
      <span id={id} hidden>
        {why}
      </span>
    </>
  );
}
