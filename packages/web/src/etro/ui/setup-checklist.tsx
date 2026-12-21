"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { AnimatePresence, motion, type Variants } from "motion/react";
import { CheckIcon } from "@/etro/ui/icons-status";
import { unpinHiddenInput } from "@/etro/lib/hidden-input";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { SPRING_SETTLE_MS, useMotionTokens, useParadigm, useSpring } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { useAnnounce } from "@/etro/hooks/use-announce";
import { AnimatedHeight } from "@/etro/ui/animated-height";
import { AnimatedNumber } from "@/etro/ui/animated-number";
import { Button } from "@/etro/ui/button";
import { Progress } from "@/etro/ui/progress";
import { defineMessages, type Translate, translator, useEtroMessages } from "@/etro/lib/etro-locale";

/** setup-checklist's words in German, keyed by the English it writes. */
const i18n = defineMessages("setup-checklist", {
  de: {
    "{filterCount} of {stepCount} done": "{filterCount} von {stepCount} erledigt",
    "Get set up": "Einrichten",
    "All set": "Alles erledigt",
    "{doneTitle}. Every step is done.": "{doneTitle}. Jeder Schritt ist erledigt.",
    "{title} {value}. {count} of {stepCount} done.": "{title} {value}. {count} von {stepCount} erledigt.",
    "not done": "nicht erledigt",
    "Hide checklist": "Checkliste ausblenden",
    "of {stepCount} done": "von {stepCount} erledigt",
    "Done": "Fertig",
    "Not done": "Nicht erledigt",
  },
});

export type SetupStep = {
  id: string;
  title: string;
  description?: string;
  done: boolean;
  /** The way to do the step, shown until it is done. */
  action?: { label: string; onAction: () => void };
};

/** "2 of 5 done", the words for progress through the steps. */
export function progressWords(steps: readonly Pick<SetupStep, "done">[], t: Translate = translator(i18n)): string {
  return t("{filterCount} of {stepCount} done", { filterCount: steps.filter((s) => s.done).length, stepCount: steps.length });
}

export type SetupChecklistProps = Omit<React.ComponentProps<"section">, "title"> & {
  title?: string;
  description?: string;
  steps: readonly SetupStep[];
  /** Lets people tick steps by hand. Without it, each step's state is shown but not editable. */
  onCheckedChange?: (id: string, done: boolean) => void;
  /** Shown once every step is done. */
  doneTitle?: string;
  doneDescription?: string;
  /** Adds a Hide button to the finished line. */
  onDismiss?: () => void;
};

const gather: Variants = {
  rest: { opacity: 1, y: 0, scale: 1 },
  gone: (i: { offset: number; still: boolean }) =>
    i.still
      ? { opacity: 0, transition: { duration: 0.1 } }
      : { opacity: 0, y: i.offset, scale: 0.98, transition: { duration: 0.26, ease: [0.4, 0, 0.6, 1] } },
};

/**
 * Onboarding steps with progress. Each tick blooms out from its check. When the last one lands, the rows gather
 * toward the middle into a single line of light that says "All set".
 */
function SetupChecklist({
  title: titleProp,
  description,
  steps,
  onCheckedChange,
  doneTitle: doneTitleProp,
  doneDescription,
  onDismiss,
  className,
  ref,
  ...props
}: SetupChecklistProps) {
  const t = useEtroMessages(i18n);
  const title = titleProp === undefined ? t("Get set up") : titleProp;
  const doneTitle = doneTitleProp === undefined ? t("All set") : doneTitleProp;
  const still = useParadigm() === "reduced";
  const tokens = useMotionTokens();
  const settle = useSpring("settle");
  const announce = useAnnounce();
  const titleId = React.useId();
  const done = steps.filter((s) => s.done).length;
  const complete = steps.length > 0 && done === steps.length;
  const rows = React.useRef<HTMLOListElement>(null);
  const [rowHeight, setRowHeight] = React.useState(56);

  const section = React.useRef<HTMLElement>(null);
  // The last tick removes the control that has focus. Hand focus to the finished line instead of the page.
  const refocus = React.useRef(false);

  const toggle = (step: SetupStep, next: boolean) => {
    onCheckedChange?.(step.id, next);
    const count = done + (next ? 1 : -1);
    if (next && count === steps.length) {
      refocus.current = section.current?.contains(document.activeElement) ?? false;
      announce(t("{doneTitle}. Every step is done.", { doneTitle }));
    }
    else announce(t("{title} {value}. {count} of {stepCount} done.", { title: step.title, value: next ? "done" : t("not done"), count, stepCount: steps.length }));
  };

  // Rows gather toward the middle row, so the list folds into the line that replaces it.
  React.useLayoutEffect(() => {
    const first = rows.current?.firstElementChild as HTMLElement | null;
    if (first) setRowHeight(first.offsetHeight);
  }, [steps.length]);
  const middle = (steps.length - 1) / 2;

  return (
    <section
      ref={mergeRefs(section, ref)}
      data-slot="setup-checklist"
      data-complete={complete || undefined}
      aria-labelledby={titleId}
      className={cn("flex flex-col rounded-xl border border-border bg-card p-5 text-card-foreground", className)}
      {...props}
    >
      <AnimatedHeight spring="settle">
        <AnimatePresence mode="wait" initial={false}>
          {complete ? (
            <motion.div
              key="done"
              data-slot="setup-checklist-done"
              className="flex flex-col items-center gap-3 py-3 text-center"
              initial="hidden"
              animate="shown"
            >
              <motion.span
                aria-hidden="true"
                className="h-px w-full max-w-64 origin-center bg-border-strong"
                variants={{ hidden: { scaleX: still ? 1 : 0, opacity: 0 }, shown: { scaleX: 1, opacity: 1, transition: still ? { duration: 0.12 } : settle } }}
              />
              <motion.div
                className="flex flex-col items-center gap-1"
                variants={{
                  hidden: { opacity: 0, y: still ? 0 : tokens.travel.xs, filter: `blur(${still ? 0 : tokens.blurIn}px)` },
                  shown: { opacity: 1, y: 0, filter: "blur(0px)", transition: { delay: still ? 0 : 0.28, duration: still ? 0.12 : 0.24, ease: [0.2, 0, 0, 1] } },
                }}
              >
                <h2
                  id={titleId}
                  tabIndex={-1}
                  ref={(el) => {
                    if (el && refocus.current) {
                      refocus.current = false;
                      el.focus({ preventScroll: true });
                    }
                  }}
                  className="flex items-center gap-2 text-title outline-none"
                >
                  <CheckIcon size={16} className="size-4 text-success-text" aria-hidden="true" />
                  {doneTitle}
                </h2>
                {doneDescription ? <p className="text-ui text-muted-foreground">{doneDescription}</p> : null}
                {onDismiss ? (
                  <Button variant="ghost" size="sm" className="mt-1" onClick={onDismiss}>
                    {t("Hide checklist")}
                  </Button>
                ) : null}
              </motion.div>
            </motion.div>
          ) : (
            <motion.div
              key="steps"
              initial={false}
              exit="gone"
              variants={{ gone: { transition: { staggerChildren: still ? 0 : 0.03 } } }}
              className="flex flex-col gap-4"
            >
              <motion.header variants={{ gone: { opacity: 0, transition: { duration: still ? 0.1 : 0.2 } } }} className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <h2 id={titleId} className="text-title">
                    {title}
                  </h2>
                  {description ? <p className="text-ui text-muted-foreground">{description}</p> : null}
                </div>
                <Progress value={done} max={steps.length} aria-label={progressWords(steps, t)} getAriaValueText={() => progressWords(steps, t)}>
                  <span className="flex items-baseline gap-1 text-ui text-muted-foreground tabular-nums" aria-hidden="true">
                    <AnimatedNumber value={done} spring="toggle" className="font-medium text-foreground" />
                    {t("of {stepCount} done", { stepCount: steps.length })}
                  </span>
                </Progress>
              </motion.header>
              <ol ref={rows} className="flex flex-col divide-y divide-border">
                {steps.map((step, i) => (
                  <motion.li
                    key={step.id}
                    variants={gather}
                    custom={{ offset: (middle - i) * rowHeight * 0.6, still }}
                    className="flex items-start gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <StepCheck step={step} editable={!!onCheckedChange} onChange={(next) => toggle(step, next)} still={still} />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
                      <span
                        className={cn(
                          "text-ui font-medium transition-colors duration-(--etro-dur-moderate) ease-out",
                          step.done && "text-muted-foreground",
                        )}
                      >
                        {step.title}
                      </span>
                      {step.description ? <span className="text-ui text-muted-foreground">{step.description}</span> : null}
                    </div>
                    {step.action && !step.done ? (
                      <Button variant="secondary" size="sm" onClick={step.action.onAction}>
                        {step.action.label}
                      </Button>
                    ) : null}
                  </motion.li>
                ))}
              </ol>
            </motion.div>
          )}
        </AnimatePresence>
      </AnimatedHeight>
    </section>
  );
}

/** The tick. Turning it on draws the check and blooms a soft disc of tint out from it, once. */
function StepCheck({ step, editable, onChange, still }: { step: SetupStep; editable: boolean; onChange: (done: boolean) => void; still: boolean }) {
  const t = useEtroMessages(i18n);
  const paradigm = useParadigm();
  const bloom = React.useRef<HTMLSpanElement>(null);
  const previous = React.useRef(step.done);
  React.useEffect(() => {
    const was = previous.current;
    previous.current = step.done;
    if (!step.done || was) return;
    bloom.current?.animate(
      still
        ? [{ opacity: 0.6 }, { opacity: 0 }]
        : [
            { opacity: 0.9, scale: 0.5 },
            { opacity: 0.55, scale: 1.5, offset: 0.4 },
            { opacity: 0, scale: 2.1 },
          ],
      // The disc spreads for as long as the row's settle spring takes, so the tick and its bloom land together.
      { duration: still ? 120 : SPRING_SETTLE_MS[paradigm].settle, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  }, [step.done, still, paradigm]);

  const mark = (
    <>
      <span ref={bloom} aria-hidden="true" className="pointer-events-none absolute inset-0.5 -z-10 rounded-full bg-selected opacity-0" />
      <span
        aria-hidden="true"
        className={cn(
          "grid size-5 place-items-center rounded-full border transition-[background-color,border-color,scale] duration-[var(--etro-dur-fade),var(--etro-dur-fade),var(--etro-dur-release)] ease-[ease-out,ease-out,var(--etro-spring-release)]",
          // Pointed at, an open step's ring shifts toward lavender and a done one's fill deepens; pressed, it shrinks to 88%.
          step.done
            ? "border-mark bg-mark text-mark-foreground group-hover/check:bg-[color-mix(in_oklab,var(--mark),var(--foreground)_14%)]"
            : "border-input bg-card group-hover/check:border-mark-edge",
          "group-active/check:scale-[calc(1-0.12*var(--etro-reach))] group-active/check:duration-[60ms,60ms,var(--etro-dur-strike)] group-active/check:ease-[linear,linear,var(--etro-spring-strike)]",
        )}
      >
        <svg viewBox="0 0 16 16" fill="none" className="size-3">
          <path
            d="M3.5 8.4 6.6 11.4 12.5 4.9"
            pathLength={1}
            stroke="currentColor"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={cn(
              "[stroke-dasharray:1] transition-[stroke-dashoffset] ease-toggle",
              step.done ? "[stroke-dashoffset:0] duration-(--etro-dur-toggle)" : "[stroke-dashoffset:1] duration-(--etro-dur-fast)",
            )}
          />
        </svg>
      </span>
    </>
  );

  if (!editable) {
    return (
      <span data-slot="setup-checklist-check" className="relative isolate grid size-6 shrink-0 place-items-center">
        {mark}
        <span className="sr-only">{step.done ? t("Done") : t("Not done")}</span>
      </span>
    );
  }
  return (
    <BaseCheckbox.Root
      data-slot="setup-checklist-check"
      checked={step.done}
      onCheckedChange={(next) => onChange(next)}
      aria-label={step.title}
      inputRef={unpinHiddenInput}
      className="group/check relative isolate grid size-6 shrink-0 cursor-pointer place-items-center rounded-full outline-none focus-visible:focus-ring"
    >
      {mark}
    </BaseCheckbox.Root>
  );
}

export { SetupChecklist };
