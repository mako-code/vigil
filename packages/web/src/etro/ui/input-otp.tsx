"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { OTPField } from "@base-ui/react/otp-field";
import { AnimatePresence, motion, useMotionValueEvent, type MotionValue } from "motion/react";
import { useControllableState } from "@/etro/hooks/use-controllable-state";
import { useSleight } from "@/etro/hooks/use-sleight";
import { unpinHiddenInput } from "@/etro/lib/hidden-input";
import { mergeRefs } from "@/etro/lib/merge-refs";
import { springFor, useParadigm, useSpring } from "@/etro/lib/motion";
import type { SleightStatus, WorkContext } from "@/etro/lib/sleight";
import { cn } from "@/etro/lib/utils";
import { DrawnCheck } from "@/etro/ui/roll";
import { defineMessages, msg, useEtroMessages } from "@/etro/lib/etro-locale";

/** input-otp's words in German, keyed by the English it writes. */
const i18n = defineMessages("input-otp", {
  de: {
    "Checking the code": "Code wird geprüft",
    "Code accepted": "Code akzeptiert",
    "Code refused": "Code abgelehnt",
    "Character {index} of {length}": "Zeichen {index} von {length}",
  },
});

type Caret = { index: number; x: number; y: number; w: number; h: number };

/** Base UI renders the field's hidden input just after its root and gives it no ref, so it is found from the root. */
const unpinCodeInput = (root: HTMLDivElement | null) => {
  const input = root?.nextElementSibling;
  if (input instanceof HTMLInputElement && input.getAttribute("aria-hidden") === "true") unpinHiddenInput(input);
};

/** Where a check stands: nothing yet, running, accepted, or refused. */
export type CodeCheck = "idle" | "checking" | "accepted" | "refused";

type OTPContextValue = {
  length: number;
  value: string;
  invalid: boolean;
  active: number | null;
  mask: boolean;
  check: CodeCheck;
  /** How many cells the checking line has passed. */
  scanned: number;
  /** A pasted code: characters arrive one after another. */
  pasting: boolean;
  /** A refused code: characters drop away from the right. */
  dropping: boolean;
};
const OTPContext = React.createContext<OTPContextValue>({ length: 0, value: "", invalid: false, active: null, mask: false, check: "idle", scanned: 0, pasting: false, dropping: false });

/** Keys that move between cells without typing. Movement by them jumps; typing and paste glide. */
const NAV_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End", "Tab"]);

/** How many of `length` cells a checking line at `value`, from 0 to 1, has passed. */
export function scannedCells(value: number, length: number): number {
  return Math.max(0, Math.min(length, Math.floor(value * length + 0.001)));
}

/** The state a check is in, from its Sleight's status and whether the last code was refused. */
export function codeCheck(status: SleightStatus, refused: boolean): CodeCheck {
  if (status === "working") return "checking";
  if (status === "done") return "accepted";
  return refused || status === "failed" ? "refused" : "idle";
}

/** A Sleight checking the code from outside the field. Its value draws the line along the cells' foot. */
export type InputOTPCheck = { value: MotionValue<number>; status: SleightStatus };

export type InputOTPProps = Omit<OTPField.Root.Props, "className" | "render" | "value" | "defaultValue" | "onValueChange"> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Marks every cell invalid and sets aria-invalid. Pair it with a visible message. */
  invalid?: boolean;
  /** Puts a separator after every n cells when slots render automatically. Default 3 for six cells. */
  groupSize?: number;
  className?: string;
  /** Custom slots and separators. Leave empty to render `length` cells. */
  children?: React.ReactNode;
  /**
   * Checks a whole code as its last character lands. Resolve true to accept it; false or a throw refuses it. While it
   * runs a teal line runs along the cells' foot; accepted, the cells seal green in turn; refused, the line runs back,
   * the cells turn red and the characters drop away from the right.
   */
  verify?: (code: string, ctx: WorkContext) => Promise<boolean>;
  /** Called once `verify` accepts a code. */
  onVerified?: (code: string) => void;
  /** Called once `verify` refuses a code, before its characters drop away. */
  onRefused?: (code: string) => void;
  /** A check run elsewhere, such as a form's submit, drawn on the cells the same way. */
  sleight?: InputOTPCheck;
  /** Words for the check's states, said once to screen readers. */
  messages?: { checking: string; accepted: string; refused: string };
};

const DEFAULT_MESSAGES = { checking: msg("Checking the code"), accepted: msg("Code accepted"), refused: msg("Code refused") };

/**
 * A one-time code field built on Base UI's OTP Field. One ring marks the cell that takes the next character and
 * steps along as you type, and each character rolls up into its cell; a pasted code arrives cell by cell. With
 * `verify`, the last character starts the check: a teal line runs along the cells' foot, turning each cell as it
 * passes, and reaches the end only when the answer comes.
 */
function InputOTP({
  length,
  value: valueProp,
  defaultValue = "",
  onValueChange,
  invalid = false,
  groupSize,
  className,
  children,
  verify,
  onVerified,
  onRefused,
  sleight: external,
  messages = DEFAULT_MESSAGES,
  mask = false,
  readOnly,
  onValueComplete,
  ref,
  ...props
}: InputOTPProps) {
  const [value, setValue] = useControllableState({ value: valueProp, defaultValue, onChange: onValueChange, name: "InputOTP" });
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [caret, setCaret] = React.useState<Caret | null>(null);
  const [pasting, setPasting] = React.useState(false);
  const [refused, setRefused] = React.useState(false);
  const [dropping, setDropping] = React.useState(false);
  const [scanned, setScanned] = React.useState(0);
  const glide = React.useRef(true);
  const track = useSpring("track");
  const still = useParadigm() === "reduced";
  const own = useSleight({ pace: 650, ceiling: 0.88, failure: "unwind", finish: 260 }, { name: "input-otp-check" });
  const shown = external ?? own;
  const check = codeCheck(shown.status, refused);
  const locked = check === "checking" || check === "accepted";

  useMotionValueEvent(shown.value, "change", (v) => setScanned(scannedCells(v, length)));

  const measure = (input: HTMLElement) => {
    const root = rootRef.current;
    if (!root) return;
    const cells = [...root.querySelectorAll<HTMLInputElement>("[data-slot=input-otp-slot]")];
    const index = cells.indexOf(input as HTMLInputElement);
    if (index < 0) return;
    const r = root.getBoundingClientRect();
    const c = input.getBoundingClientRect();
    setCaret({ index, x: c.left - r.left, y: c.top - r.top, w: c.width, h: c.height });
  };

  React.useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const active = root.ownerDocument.activeElement;
      if (active instanceof HTMLElement && root.contains(active)) measure(active);
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  React.useEffect(() => {
    if (!pasting) return;
    const t = window.setTimeout(() => setPasting(false), 60 + length * 40 + 240);
    return () => window.clearTimeout(t);
  }, [pasting, length]);

  const drop = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => void (drop.current && clearTimeout(drop.current)), []);

  const run = async (code: string) => {
    if (!verify) return;
    setRefused(false);
    const r = await own.run(async (ctx) => {
      if (!(await verify(code, ctx))) throw new Error("refused");
      return code;
    });
    if (r.ok) return onVerified?.(code);
    if (r.superseded) return;
    setRefused(true);
    onRefused?.(code);
    // The characters drop away from the right once the line has run back, and the first cell takes the next try.
    drop.current = setTimeout(
      () => {
        // The faces take their staggered exit first, then the value clears, so they leave from the right.
        setDropping(true);
        requestAnimationFrame(() => {
          setValue("");
          rootRef.current?.querySelector<HTMLInputElement>("[data-slot=input-otp-slot]")?.focus();
        });
      },
      still ? 0 : 420,
    );
  };

  const size = groupSize ?? (length === 6 ? 3 : length === 8 ? 4 : 0);
  const slots =
    children ??
    Array.from({ length }, (_, i) => (
      <React.Fragment key={i}>
        {size && i > 0 && i % size === 0 ? <InputOTPSeparator /> : null}
        <InputOTPSlot index={i} />
      </React.Fragment>
    ));

  const words = check === "checking" ? messages.checking : check === "accepted" ? messages.accepted : check === "refused" ? messages.refused : "";
  const checked = !!verify || !!external;

  return (
    <OTPContext.Provider value={{ length, value, invalid: invalid || check === "refused", active: locked ? null : (caret?.index ?? null), mask, check, scanned, pasting, dropping }}>
      <OTPField.Root
        ref={mergeRefs(rootRef, unpinCodeInput, ref)}
        length={length}
        value={value}
        mask={mask}
        readOnly={readOnly || locked}
        onValueChange={(v, details) => {
          if (details.reason === "input-paste") setPasting(true);
          setDropping(false);
          if (refused && v.length) setRefused(false);
          setValue(v);
        }}
        onValueComplete={(v, details) => {
          onValueComplete?.(v, details);
          void run(v);
        }}
        data-slot="input-otp"
        data-invalid={invalid || check === "refused" || undefined}
        data-pasting={pasting || undefined}
        data-check={check === "idle" ? undefined : check}
        aria-busy={check === "checking" || undefined}
        onKeyDownCapture={(e) => {
          glide.current = !NAV_KEYS.has(e.key);
        }}
        onPointerDownCapture={() => {
          glide.current = true;
        }}
        onFocus={(e) => measure(e.target as HTMLElement)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setCaret(null);
        }}
        className={cn("group/otp relative flex w-fit min-w-0 max-w-full items-center gap-1 sm:gap-2", checked && "pb-2", className)}
        {...props}
      >
        {slots}
        {checked ? (
          <span aria-hidden="true" data-slot="input-otp-done" className="grid size-5 shrink-0 place-items-center text-success">
            {check === "accepted" ? <DrawnCheck className="size-4" /> : null}
          </span>
        ) : null}
        <motion.span
          aria-hidden="true"
          data-slot="input-otp-caret"
          initial={false}
          animate={caret && !locked ? { x: caret.x, y: caret.y, opacity: 1 } : { opacity: 0 }}
          transition={glide.current ? { default: track, opacity: { duration: 0.12 } } : { duration: 0 }}
          style={{ width: caret?.w ?? 0, height: caret?.h ?? 0 }}
          className={cn(
            // The field's focus ring, one crisp 2px line laid inside the cell's edge, with no shadow.
            "pointer-events-none absolute top-0 left-0 rounded-md focus-ring-inset",
            invalid && "outline-destructive",
          )}
        />
        {checked ? <ScanLine value={shown.value} check={check} /> : null}
        {checked ? (
          <span data-slot="input-otp-status" role="status" className="sr-only">
            {words}
          </span>
        ) : null}
      </OTPField.Root>
    </OTPContext.Provider>
  );
}

/** The checking line along the cells' foot: teal while it runs, green once accepted, red as it runs back. */
function ScanLine({ value, check }: { value: MotionValue<number>; check: CodeCheck }) {
  return (
    <span aria-hidden="true" data-slot="input-otp-scan" className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden rounded-full">
      <motion.i
        className={cn(
          "block size-full origin-left transition-colors duration-(--etro-dur-fade) ease-out",
          check === "accepted" ? "bg-success" : check === "refused" ? "bg-destructive" : "bg-signal",
        )}
        style={{ scaleX: value }}
      />
    </span>
  );
}

type InputOTPSlotProps = Omit<OTPField.Input.Props, "className"> & {
  /** Position of this cell, used for its accessible name. The first cell takes the field's label. */
  index?: number;
  className?: string;
};

/**
 * One character cell, drawn like Input. The native caret is hidden; a thin bar marks where the next character goes.
 * A character rolls up into its cell as it lands, and drops away when a refused code clears.
 */
function InputOTPSlot({ index, className, ...props }: InputOTPSlotProps) {
  const t = useEtroMessages(i18n);
  const { length, value, invalid, active, mask, check, scanned, pasting, dropping } = React.useContext(OTPContext);
  const paradigm = useParadigm();
  const still = paradigm === "reduced";
  const i = index ?? 0;
  const ch = index !== undefined ? value[index] : undefined;
  const empty = index !== undefined && !ch;
  const showCaret = index !== undefined && active === index && empty;
  const roll = still ? { duration: 0.12 } : springFor(paradigm, "roll");
  const late = still ? 0 : pasting ? i * 0.03 : 0;
  return (
    <span
      className="relative grid min-w-6 grid-cols-1"
      data-scanned={check === "checking" && i < scanned ? "" : undefined}
      data-check={check === "idle" ? undefined : check}
      style={{ "--i": i } as React.CSSProperties}
    >
      <OTPField.Input
        data-slot="input-otp-slot"
        aria-label={index === undefined || index === 0 ? undefined : t("Character {index} of {length}", { index: index + 1, length })}
        aria-invalid={invalid || undefined}
        className={cn(
          "size-9 min-w-0 max-w-full rounded-md border border-input bg-card text-center text-heading font-medium text-foreground tabular-nums caret-transparent outline-none",
          "selection:bg-transparent",
          // The character is drawn by the face above, so it can roll; the input keeps the value.
          index !== undefined && "text-transparent",
          "transition-[border-color,background-color] duration-(--etro-dur-fast) ease-out reduced:transition-none",
          "hover:border-border-strong focus:border-ring",
          "data-disabled:cursor-not-allowed data-disabled:opacity-50",
          "group-data-invalid/otp:border-destructive",
          // The checking line turns each cell as it passes; an accepted code seals them green in turn.
          "in-data-scanned:border-signal",
          "in-data-[check=accepted]:border-success in-data-[check=accepted]:delay-[calc(var(--i)*40ms)] reduced:in-data-[check=accepted]:delay-0",
          // A pasted code lights each cell in turn, then the light settles.
          "group-data-pasting/otp:bg-accent group-data-pasting/otp:delay-[calc(var(--i)*40ms)] reduced:delay-0",
          className,
        )}
        {...props}
      />
      {index !== undefined ? (
        <span aria-hidden="true" data-slot="input-otp-face" className="pointer-events-none absolute inset-0 grid place-items-center overflow-hidden rounded-md text-heading font-medium text-foreground tabular-nums">
          <AnimatePresence initial={false}>
            {ch ? (
              <motion.span
                key={`${ch}`}
                className="col-start-1 row-start-1"
                initial={still ? { opacity: 0 } : { opacity: 0, y: "60%" }}
                animate={{ opacity: 1, y: "0%" }}
                exit={
                  still
                    ? { opacity: 0, transition: { duration: 0.1 } }
                    : { opacity: 0, y: "50%", transition: { duration: 0.16, delay: dropping ? (length - 1 - i) * 0.03 : 0, ease: [0.3, 0, 0.8, 0.15] } }
                }
                transition={{ default: { ...roll, delay: late }, opacity: { duration: 0.12, delay: late } }}
              >
                {mask ? "•" : ch}
              </motion.span>
            ) : null}
          </AnimatePresence>
        </span>
      ) : null}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-1/2 left-1/2 h-4 w-px -translate-x-1/2 -translate-y-1/2 bg-foreground transition-opacity duration-(--etro-dur-fast)",
          showCaret ? "opacity-70" : "opacity-0",
        )}
      />
    </span>
  );
}

/** A quiet dash between groups of cells. */
function InputOTPSeparator({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      role="separator"
      data-slot="input-otp-separator"
      className={cn("h-px w-3 bg-input", className)}
      {...props}
    />
  );
}

export { InputOTP, InputOTPSeparator, InputOTPSlot };
