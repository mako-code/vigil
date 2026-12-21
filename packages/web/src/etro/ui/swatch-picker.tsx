"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Radio as BaseRadio } from "@base-ui/react/radio";
import { motion, useTransform } from "motion/react";
import { defineMessages, msg, useEtroMessages } from "@/etro/lib/etro-locale";
import { unpinHiddenInput } from "@/etro/lib/hidden-input";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { cn } from "@/etro/lib/utils";
import { boxOf, useSeat, type GlideHandle } from "@/etro/ui/glide";
import { RadioGroup } from "@/etro/ui/radio-group";
import { Roll } from "@/etro/ui/roll";
import { useStrike } from "@/etro/ui/strike";

/** swatch-picker's words in German, keyed by the English it writes. */
const i18n = defineMessages("swatch-picker", {
  de: {
    "Lavender": "Lavendel",
    "Teal": "Petrol",
    "Clay": "Ton",
    "Moss": "Moos",
    "Rose": "Rosé",
    "Sky": "Himmel",
    "Ochre": "Ocker",
    "Slate": "Schiefer",
  },
});

export type Swatch = { value: string; name: string; color: string };

/** The eight swatches an environment or a tag can take: the seven label colors and slate. */
export const LABEL_SWATCHES: Swatch[] = [
  { value: "lavender", name: msg("Lavender"), color: "var(--label-1)" },
  { value: "teal", name: msg("Teal"), color: "var(--label-2)" },
  { value: "clay", name: msg("Clay"), color: "var(--label-3)" },
  { value: "moss", name: msg("Moss"), color: "var(--label-4)" },
  { value: "rose", name: msg("Rose"), color: "var(--label-5)" },
  { value: "sky", name: msg("Sky"), color: "var(--label-6)" },
  { value: "ochre", name: msg("Ochre"), color: "var(--label-7)" },
  { value: "slate", name: msg("Slate"), color: "var(--muted-foreground)" },
];

/** Which way a choice moved along the row: 1 toward the end, -1 back toward the start. */
export function stepDirection(from: number, to: number): 1 | -1 {
  return to >= from ? 1 : -1;
}

export type SwatchPickerProps = Omit<React.ComponentProps<"div">, "defaultValue" | "onChange"> & {
  swatches?: Swatch[];
  /** What the color is for, shown above the swatches with the chosen color's name. */
  label: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
};

/**
 * SwatchPicker. A row of color swatches with one lavender ring. The ring glides edge first to the chosen swatch,
 * stretching into a capsule as it travels and seating round the new one, while the color's name rolls in the way you
 * moved. A chosen swatch draws in a little, so the ring has room.
 */
function SwatchPicker({ swatches = LABEL_SWATCHES, label, value: valueProp, defaultValue, onValueChange, className, ...props }: SwatchPickerProps) {
  const t = useEtroMessages(i18n);
  const [own, setOwn] = React.useState(defaultValue ?? swatches[0]?.value ?? "");
  const value = valueProp ?? own;
  const id = React.useId();
  const row = React.useRef<HTMLDivElement>(null);
  const index = Math.max(0, swatches.findIndex((s) => s.value === value));
  const previous = React.useRef(index);
  const [dir, setDir] = React.useState<1 | -1>(1);
  if (previous.current !== index) {
    setDir(stepDirection(previous.current, index));
    previous.current = index;
  }
  const glide = useSeat(row, value, (root) => {
    const el = root.querySelector<HTMLElement>(`[data-swatch="${CSS.escape(value)}"]`);
    return el ? boxOf(el, { l: -4, t: -4, r: -4, b: -4 }, root) : null;
  });
  const chosen = swatches[index];
  return (
    <div data-slot="swatch-picker" className={cn("grid gap-3", className)} {...props}>
      <div className="flex items-baseline justify-between gap-3">
        <span id={`${id}-label`} className="text-ui font-medium">
          {label}
        </span>
        <span aria-hidden className="text-ui text-muted-foreground">
          <Roll k={chosen?.value ?? ""} dir={dir} nowrap>
            {chosen ? t(chosen.name) : null}
          </Roll>
        </span>
      </div>
      <RadioGroup
        ref={row}
        aria-labelledby={`${id}-label`}
        value={value}
        onValueChange={(v) => {
          const next = String(v);
          if (valueProp === undefined) setOwn(next);
          onValueChange?.(next);
        }}
        className="flex flex-wrap gap-2 p-1.5"
      >
        <SwatchRing glide={glide} />
        {swatches.map((s) => (
          <SwatchItem key={s.value} swatch={s} />
        ))}
      </RadioGroup>
    </div>
  );
}

/** The ring: a hollow 2px lavender edge whose geometry follows the glide's edges, so it never covers a swatch. */
function SwatchRing({ glide }: { glide: GlideHandle }) {
  const { l, t, r, b } = glide.edges;
  const x = useTransform(l, (v) => v + 1);
  const y = useTransform(t, (v) => v + 1);
  const width = useTransform([l, r], ([a, c]) => Math.max(0, (c as number) - (a as number) - 2));
  const height = useTransform([t, b], ([a, c]) => Math.max(0, (c as number) - (a as number) - 2));
  const rx = useTransform([width, height], ([w, h]) => Math.min((w as number) / 2, (h as number) / 2));
  return (
    <motion.svg aria-hidden data-slot="swatch-picker-ring" className="pointer-events-none absolute inset-0 z-0 size-full overflow-visible fill-none stroke-mark" style={{ opacity: glide.opacity }}>
      <motion.rect x={x} y={y} width={width} height={height} rx={rx} strokeWidth={2} />
    </motion.svg>
  );
}

function SwatchItem({ swatch, className, ref, ...props }: { swatch: Swatch } & Omit<BaseRadio.Root.Props, "value">) {
  const t = useEtroMessages(i18n);
  const strike = useStrike<HTMLButtonElement>({ keys: [" "] });
  return (
    <BaseRadio.Root
      ref={mergeRefs(strike, ref) as React.Ref<HTMLButtonElement>}
      value={swatch.value}
      nativeButton
      render={<button type="button" />}
      aria-label={t(swatch.name)}
      data-slot="swatch-picker-item"
      data-swatch={swatch.value}
      className={cn("group/swatch etro-press relative z-1 grid size-7 cursor-pointer place-items-center rounded-full outline-none [--etro-press-scale:var(--etro-press-small)] focus-visible:outline-2 focus-visible:outline-offset-6 focus-visible:outline-ring", className)}
      style={{ "--swatch": swatch.color } as React.CSSProperties}
      {...props}
      inputRef={mergeRefs(unpinHiddenInput, props.inputRef)}
    >
      <span
        aria-hidden
        className={cn(
          "size-full rounded-full bg-(--swatch) outline -outline-offset-1 outline-foreground/15 [transition:scale_var(--etro-dur-morph)_var(--ease-morph),outline-color_var(--etro-dur-fade)_ease-out]",
          "group-hover/swatch:outline-mark-edge group-data-checked/swatch:scale-[calc(1-0.12*var(--etro-reach))]",
        )}
      />
    </BaseRadio.Root>
  );
}

export { SwatchPicker };
