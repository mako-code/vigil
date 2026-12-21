"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Form as BaseForm } from "@base-ui/react/form";
import { useControllableState } from "@/etro/hooks/use-controllable-state";
import { useFlip, useUnfoldIn } from "@/etro/hooks/use-flip";
import { useSleight } from "@/etro/hooks/use-sleight";
import type { Character, WorkContext } from "@/etro/lib/sleight";
import { cn } from "@/etro/lib/utils";
import { Button } from "@/etro/ui/button";
import { Form } from "@/etro/ui/form";
import { DrawnCheck, Roll } from "@/etro/ui/roll";
import { WorkButton } from "@/etro/ui/work-button";
import { defineMessages, msg } from "@/etro/lib/etro-locale";

/** step-form's words in German, keyed by the English it writes. Components that show them look them up here. */
defineMessages("step-form", {
  de: {
    "Continue": "Weiter",
    "Finish": "Abschließen",
    "Checking": "Wird geprüft",
    "Saved": "Gespeichert",
    "Try again": "Erneut versuchen",
    "Back": "Zurück",
    "Change": "Wechseln",
  },
});

/** What the form has gathered so far, by field name. */
export type StepValues = Record<string, string>;

export type StepFormStep = {
  /** A stable id. */
  id: string;
  /** The step's name, such as "Region". It heads the step open and folded. */
  title: React.ReactNode;
  /** One line under the title while the step is open, such as "Where does it run?". */
  ask?: React.ReactNode;
  /**
   * The step's fields: Field and Input parts with names. Given a function, it gets every value so far, so a field
   * opened again with Change shows what was chosen.
   */
  fields: React.ReactNode | ((values: StepValues) => React.ReactNode);
  /** The folded line: what this step settled. Defaults to the step's own values, joined. */
  summary?: (values: StepValues) => React.ReactNode;
  /**
   * The app's work for this step, run by Continue with every value so far. It resolves when the server has
   * accepted, and its throw is shown under the step: a message in the server's words, and `fields`, an error per
   * field name, under those fields.
   */
  submit?: (values: StepValues, ctx: WorkContext) => Promise<unknown>;
};

/** A refusal the app can throw from `submit`: its message goes under the step, its `fields` under each field. */
export class StepRefusal extends Error {
  readonly fields: Record<string, string>;

  constructor(
    message: string,
    fields: Record<string, string> = {},
  ) {
    super(message);
    this.fields = fields;
    this.name = "StepRefusal";
  }
}

export type StepFormWords = {
  continue: string;
  /** The last step's Continue. */
  finish: string;
  working: string;
  done: string;
  failed: string;
  back: string;
  change: string;
  /** The change button's name to a screen reader, such as "Change region". */
  changeLabel: (title: string) => string;
  /** Read before a step's title, such as "Step 2 of 3". */
  stepOf: (n: number, total: number) => string;
};

const WORDS: StepFormWords = {
  continue: msg("Continue"),
  finish: msg("Finish"),
  working: msg("Checking"),
  done: msg("Saved"),
  failed: msg("Try again"),
  back: msg("Back"),
  change: msg("Change"),
  changeLabel: (title) => `Change ${title.toLowerCase()}`,
  stepOf: (n, total) => `Step ${n} of ${total}`,
};

export type StepFormProps = Omit<React.ComponentProps<"ol">, "children" | "onSubmit"> & {
  steps: StepFormStep[];
  /** The open step, from 0. `steps.length` is the finished form. */
  step?: number;
  defaultStep?: number;
  onStepChange?: (step: number) => void;
  /** Every value gathered, by field name. */
  values?: StepValues;
  defaultValues?: StepValues;
  onValuesChange?: (values: StepValues) => void;
  /** Called once the last step's work has succeeded, with every value. */
  onComplete?: (values: StepValues) => void;
  /** Shown under the folded steps once the form is finished, such as a summary and a way to start over. */
  complete?: React.ReactNode;
  /** Every word the form says. */
  words?: Partial<StepFormWords>;
  /** The pace and failure of each step's check. */
  character?: Character;
};

const textOf = (node: React.ReactNode): string => (typeof node === "string" || typeof node === "number" ? String(node) : "");

/**
 * A form in steps. A finished step folds into one line you can still read and change, and the next opens under it.
 * Continue runs the app's own work for the step and shows its real answer; a refusal stays under the step in the
 * server's words. Steps travel to their new places by transform alone, and the open step unfolds by clip-path.
 */
function StepForm({
  steps,
  step: stepProp,
  defaultStep = 0,
  onStepChange,
  values: valuesProp,
  defaultValues = {},
  onValuesChange,
  onComplete,
  complete,
  words: wordsProp,
  character,
  className,
  ...props
}: StepFormProps) {
  const words = { ...WORDS, ...wordsProp };
  const [at, setAt] = useControllableState({ value: stepProp, defaultValue: defaultStep, onChange: onStepChange, name: "StepForm", prop: "step" });
  const [values, setValues] = useControllableState({ value: valuesProp, defaultValue: defaultValues, onChange: onValuesChange, name: "StepForm", prop: "values" });
  // What each step itself settled, for its folded line.
  const [own, setOwn] = React.useState<Record<string, StepValues>>({});
  const list = React.useRef<HTMLOListElement>(null);
  const flip = useFlip(list, { spring: "glide", stagger: 14 });
  const total = steps.length;
  const go = (to: number) => flip(() => setAt(Math.max(0, Math.min(total, to))));

  return (
    <ol ref={list} data-slot="step-form" className={cn("grid w-full max-w-lg gap-2", className)} {...props}>
      {steps.map((s, i) => {
        const state = i < at ? "done" : i === at ? "now" : "next";
        const title = textOf(s.title);
        return (
          <li
            key={s.id}
            data-slot="step-form-step"
            data-state={state}
            aria-current={state === "now" ? "step" : undefined}
            className={cn("grid rounded-xl border", state === "now" ? "border-border bg-card text-card-foreground" : "border-transparent")}
          >
            <div data-slot="step-form-head" data-flip={`head-${s.id}`} className={cn("flex min-h-10 min-w-0 items-center gap-3 px-3", state === "now" && "pt-2")}>
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-6 shrink-0 place-items-center rounded-full border text-meta font-medium tabular-nums",
                  state === "done" ? "border-mark-line bg-mark-wash text-mark" : state === "now" ? "border-mark text-foreground" : "border-border text-muted-foreground",
                )}
              >
                {state === "done" ? <DrawnCheck className="size-3.5" /> : i + 1}
              </span>
              <span className={cn("min-w-0 shrink-0 text-ui font-medium", state === "next" && "text-muted-foreground")}>
                <span className="sr-only">{words.stepOf(i + 1, total)}. </span>
                {s.title}
              </span>
              {state === "done" ? (
                <>
                  <span data-slot="step-form-summary" className="min-w-0 flex-1 truncate text-ui text-muted-foreground">
                    <Roll k={JSON.stringify(own[s.id] ?? {})}>{s.summary ? s.summary(values) : Object.values(own[s.id] ?? {}).filter(Boolean).join(", ")}</Roll>
                  </span>
                  <Button size="xs" variant="ghost" data-slot="step-form-change" className="shrink-0" aria-label={words.changeLabel(title || String(i + 1))} onClick={() => go(i)}>
                    {words.change}
                  </Button>
                </>
              ) : null}
            </div>
            {state === "now" ? (
              <StepBody
                key={s.id}
                step={s}
                index={i}
                total={total}
                values={values}
                words={words}
                character={character}
                onBack={i > 0 ? () => go(i - 1) : undefined}
                onAccepted={(mine) => {
                  const next = { ...values, ...mine };
                  setValues(next);
                  setOwn((o) => ({ ...o, [s.id]: mine }));
                  go(i + 1);
                  if (i + 1 === total) onComplete?.(next);
                }}
              />
            ) : null}
          </li>
        );
      })}
      {at >= total && complete ? (
        <li data-slot="step-form-complete" data-flip="complete" className="grid rounded-xl border border-border bg-card p-4 text-ui text-card-foreground">
          {complete}
        </li>
      ) : null}
    </ol>
  );
}

function StepBody({
  step,
  index,
  total,
  values,
  words,
  character,
  onBack,
  onAccepted,
}: {
  step: StepFormStep;
  index: number;
  total: number;
  values: StepValues;
  words: StepFormWords;
  character?: Character;
  onBack?: () => void;
  onAccepted: (mine: StepValues) => void;
}) {
  const body = useUnfoldIn<HTMLDivElement>();
  const form = React.useRef<HTMLFormElement>(null);
  const actions = React.useRef<BaseForm.Actions | null>(null);
  const button = React.useRef<HTMLButtonElement>(null);
  const sleight = useSleight(character ?? { pace: 900, failure: "halt" }, { name: "Step form" });
  const [refusal, setRefusal] = React.useState("");
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const read = (): StepValues => {
    const out: StepValues = {};
    if (!form.current) return out;
    for (const [k, v] of new FormData(form.current)) out[k] = typeof v === "string" ? v : v.name;
    return out;
  };
  // The open step takes focus when it opens after a Continue, Back or Change, without scrolling the page.
  React.useEffect(() => {
    const root = body.current;
    if (!root || !root.closest("[data-slot=step-form]")?.contains(document.activeElement)) return;
    root.querySelector<HTMLElement>("input,select,textarea,button")?.focus({ preventScroll: true });
  }, [body]);
  const fields = typeof step.fields === "function" ? step.fields(values) : step.fields;
  const last = index === total - 1;
  return (
    <div ref={body} data-slot="step-form-body" data-flip={`body-${step.id}`} role="group" aria-label={textOf(step.title) || undefined} className="grid gap-4 px-3 pt-1 pb-3">
      {step.ask ? <p className="ps-9 text-ui text-muted-foreground">{step.ask}</p> : null}
      <Form
        ref={form}
        actionsRef={actions}
        errors={errors}
        className="grid gap-4 ps-9"
        onSubmit={(e) => {
          // Enter in a field continues, as the button does.
          e.preventDefault();
          button.current?.click();
        }}
      >
        {fields}
        <p data-slot="step-form-error" role="alert" className="min-h-4 text-meta text-destructive-text empty:min-h-0">
          {refusal}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <WorkButton
            ref={button}
            sleight={sleight}
            variant="default"
            size="sm"
            data-slot="step-form-continue"
            labels={{ idle: last ? words.finish : words.continue, working: words.working, done: words.done, failed: words.failed }}
            revert={false}
            check={() => {
              actions.current?.validate();
              return form.current?.checkValidity() ?? true;
            }}
            work={async (ctx) => {
              setRefusal("");
              setErrors({});
              const mine = read();
              if (step.submit) await step.submit({ ...values, ...mine }, ctx);
              return mine;
            }}
            onSettle={(r) => {
              if (r.ok) return onAccepted(r.value);
              const e = r.error;
              setRefusal(e instanceof Error ? e.message : String(e));
              if (e instanceof StepRefusal) setErrors(e.fields);
            }}
          />
          {onBack ? (
            <Button size="sm" variant="ghost" onClick={onBack}>
              {words.back}
            </Button>
          ) : null}
        </div>
      </Form>
    </div>
  );
}

export { StepForm };
