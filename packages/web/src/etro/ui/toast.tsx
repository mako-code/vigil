"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

import * as React from "react";
import { Toast as BaseToast } from "@base-ui/react/toast";
import { AlertCircleIcon, CircleDashedIcon, InfoIcon, AlertIcon } from "@/etro/ui/icons-status";
import { usePageVisibility } from "@/etro/hooks/use-page-visibility";
import { useParadigm } from "@/etro/lib/motion";
import { cn } from "@/etro/lib/utils";
import { Ebb, EbbMore, EbbTime } from "@/etro/ui/ebb";
import { CloseIcon } from "@/etro/ui/icons-navigation";
import { DrawnCheck, IconSwap, Roll, Spinner } from "@/etro/ui/roll";
import { useSurface } from "@/etro/ui/strike";
import { Trace } from "@/etro/ui/trace";
import { defineMessages, msg, useEtroMessages } from "@/etro/lib/etro-locale";

/** toast's words in German, keyed by the English it writes. */
const i18n = defineMessages("toast", {
  de: {
    "Success": "Erfolg",
    "Error": "Fehler",
    "Warning": "Warnung",
    "Note": "Notiz",
    "In progress": "Läuft",
    "Queued": "In der Warteschlange",
    "Running": "Läuft",
    "Done": "Fertig",
    "Failed": "Fehlgeschlagen",
    "Dismiss notification": "Benachrichtigung schließen",
  },
});

// ---------------------------------------------------------------- physics

/** Sonner's fling threshold: a release faster than this dismisses even a short swipe. */
export const FLING_VELOCITY = 0.11;
/** Base UI dismisses past this distance on its own. Below it, only a fling dismisses. */
export const SWIPE_DISTANCE = 40;
/** A swipe must travel this far before speed counts, so a click with a jittery hand never dismisses. */
export const MIN_FLING_DISTANCE = 8;

export type SwipeDirection = "up" | "down" | "left" | "right";

const along = (d: SwipeDirection, dx: number, dy: number) =>
  d === "right" ? dx : d === "left" ? -dx : d === "down" ? dy : -dy;

/**
 * The direction a released swipe should dismiss toward because of its speed, or null. Velocity is
 * distance over time from press to release (px/ms), the way Sonner measures it. A release past
 * SWIPE_DISTANCE returns null because Base UI already dismisses it by distance.
 */
export function flingDirection(
  move: { dx: number; dy: number; dt: number },
  directions: readonly SwipeDirection[],
): SwipeDirection | null {
  if (move.dt <= 0) return null;
  for (const d of directions) {
    const distance = along(d, move.dx, move.dy);
    if (distance < MIN_FLING_DISTANCE || distance > SWIPE_DISTANCE) continue;
    if (distance / move.dt > FLING_VELOCITY) return d;
  }
  return null;
}

// ---------------------------------------------------------------- manager and API

export type ToastStatus = "default" | "success" | "error" | "warning" | "info" | "loading";
export type TaskState = "queued" | "running" | "done" | "failed";

type ToastData = {
  /** 0 to 1 while a task runs. Drawn, never announced. */
  progress?: number;
  task?: TaskState;
  /** An ebb toast's time, in ms, or null for the Toaster's. Its light is then its only timer. */
  ebb?: number | null;
};

type ToastAction = { label: string; onClick: () => void };

export type ToastOptions = {
  description?: React.ReactNode;
  /**
   * Milliseconds before the toast leaves. 0 keeps it until dismissed. A toast with an action ignores it and stays
   * until the action is pressed or the toast is dismissed, unless it is an ebb toast.
   */
  timeout?: number;
  /** "high" interrupts the screen reader. Keep it for failures the person must act on now. */
  priority?: "low" | "high";
  /** One button. Pressing it runs `onClick` and closes the toast. */
  action?: ToastAction;
  /**
   * An undo window whose light drains: the toast's time (`timeout`, or the Toaster's) is drawn as a pale wash that
   * draws back like a tide, said in words at a few marks, held while the stack is pointed at or focused, and given
   * back whole by More time. It is the toast's one timer, so it closes the toast when the light runs out, even with
   * an action.
   */
  ebb?: boolean;
  onClose?: () => void;
};

const manager = BaseToast.createToastManager<ToastData>();

const actionProps = (action: ToastAction | undefined) =>
  action ? { children: action.label, onClick: action.onClick } : undefined;

/**
 * Base UI's fields for a toast. Each toast has one timer. An ebb toast's light is its timer, so Base UI runs none
 * for it. Any other toast that offers an action runs none either: it waits for the action or a dismissal, because
 * a timer could take the action away before a person reaches it.
 */
function toObject(options: ToastOptions | undefined) {
  const { action, ebb, timeout, ...rest } = options ?? {};
  const fields: Record<string, unknown> = { ...rest };
  if (options && "action" in options) fields.actionProps = actionProps(action);
  if (ebb) {
    fields.timeout = 0;
    fields.data = { ebb: timeout ?? null };
  } else if (action) fields.timeout = 0;
  else if (timeout !== undefined) fields.timeout = timeout;
  return fields;
}

function add(type: ToastStatus, title: React.ReactNode, options?: ToastOptions) {
  return manager.add({ type, title, ...toObject(options) });
}

/** Status words read before the title, so a status never rests on the icon or its color. */
const STATUS_WORD: Partial<Record<string, string>> = {
  success: msg("Success"),
  error: msg("Error"),
  warning: msg("Warning"),
  info: msg("Note"),
  loading: msg("In progress"),
  queued: msg("Queued"),
  running: msg("Running"),
  done: msg("Done"),
  failed: msg("Failed"),
};

type TaskUpdate = { title?: React.ReactNode; description?: React.ReactNode };

export type TaskHandle = {
  id: string;
  /** Moves the task to running. */
  run: (update?: TaskUpdate & { progress?: number }) => void;
  /** Sets progress from 0 to 1. Only the bar changes, so nothing is announced. */
  progress: (value: number) => void;
  /** Finishes the task. The toast then leaves on the normal timer, or stays while it offers an action. */
  done: (update?: TaskUpdate & { action?: ToastAction; timeout?: number }) => void;
  /** Fails the task. The toast stays until dismissed, so the person can read it and retry. */
  fail: (update?: TaskUpdate & { action?: ToastAction; timeout?: number }) => void;
  dismiss: () => void;
};

const TASK_TYPE: Record<TaskState, string> = { queued: "queued", running: "running", done: "success", failed: "error" };

/**
 * One toast that follows a task from queued to running to done or failed. It updates in place:
 * the same toast changes its icon, text and progress, and each state change is announced once.
 */
function task(title: React.ReactNode, options?: Omit<ToastOptions, "timeout">): TaskHandle {
  const id = manager.add({ type: TASK_TYPE.queued, title, timeout: 0, ...toObject(options), data: { task: "queued" } });
  const set = (state: TaskState, update: Record<string, unknown> & { data?: ToastData }) =>
    manager.update(id, { type: TASK_TYPE[state], ...update, data: { task: state, ...update.data } });
  return {
    id,
    run: ({ progress, ...update } = {}) => set("running", { ...update, data: { progress } }),
    progress: (value) =>
      manager.update(id, (prev) => ({
        data: { ...prev.data, task: "running", progress: Math.min(1, Math.max(0, value)) },
      })),
    done: ({ action, timeout, ...update } = {}) =>
      set("done", { ...update, timeout: action ? 0 : timeout, actionProps: actionProps(action) }),
    fail: ({ action, timeout = 0, ...update } = {}) =>
      set("failed", { ...update, timeout: action ? 0 : timeout, actionProps: actionProps(action) }),
    dismiss: () => manager.close(id),
  };
}

type PromiseMessages<T> = {
  loading: React.ReactNode;
  success: React.ReactNode | ((value: T) => React.ReactNode);
  error: React.ReactNode | ((error: unknown) => React.ReactNode);
};

/** Shows a toast for a promise: loading, then success or error, in place. */
function promise<T>(p: Promise<T>, messages: PromiseMessages<T>) {
  return manager.promise(p, {
    loading: { title: messages.loading, type: "loading" },
    success: (value: T) => ({
      title:
        typeof messages.success === "function"
          ? (messages.success as (v: T) => React.ReactNode)(value)
          : messages.success,
      type: "success",
    }),
    error: (err: unknown) => ({
      title:
        typeof messages.error === "function"
          ? (messages.error as (e: unknown) => React.ReactNode)(err)
          : messages.error,
      type: "error",
    }),
  });
}

/** Queue a toast from anywhere, including outside React. Mount one <Toaster /> to render them. */
const toast = Object.assign((title: React.ReactNode, options?: ToastOptions) => add("default", title, options), {
  success: (title: React.ReactNode, options?: ToastOptions) => add("success", title, options),
  error: (title: React.ReactNode, options?: ToastOptions) => add("error", title, options),
  warning: (title: React.ReactNode, options?: ToastOptions) => add("warning", title, options),
  info: (title: React.ReactNode, options?: ToastOptions) => add("info", title, options),
  loading: (title: React.ReactNode, options?: ToastOptions) => add("loading", title, options),
  task,
  promise,
  update: (id: string, update: { title?: React.ReactNode } & Omit<ToastOptions, "ebb">) => manager.update(id, toObject(update)),
  dismiss: (id?: string) => manager.close(id),
});

// ---------------------------------------------------------------- rendering

type Position = "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right";

type ToasterProps = Omit<React.ComponentProps<typeof BaseToast.Viewport>, "children" | "className"> & {
  position?: Position;
  /** How many toasts show at once. Older ones wait, inert, until there is room. */
  limit?: number;
  /** Default milliseconds before a toast leaves. */
  timeout?: number;
  /**
   * Draws the stack inside this element, at its corner, instead of over the page: a demo or a pane keeps its toasts
   * in its own frame. Give the element `position: relative`.
   */
  container?: HTMLElement | React.RefObject<HTMLElement | null> | null;
  className?: string;
};

const viewportPosition: Record<Position, string> = {
  "top-left": "top-4 left-4",
  "top-center": "top-4 left-1/2 -translate-x-1/2",
  "top-right": "top-4 right-4",
  "bottom-left": "bottom-4 left-4",
  "bottom-center": "bottom-4 left-1/2 -translate-x-1/2",
  "bottom-right": "bottom-4 right-4",
};

/**
 * Pauses toast timers while the tab is hidden. Base UI pauses on window blur; a hidden tab
 * usually blurs the window too, but not always (minimized windows, some engines).
 */
function usePauseWhileHidden() {
  const visible = usePageVisibility();
  const blurred = React.useRef(false);
  const sent = React.useRef(false);
  const sending = React.useRef(false);

  React.useEffect(() => {
    // Blur and focus do not bubble, so these see only events aimed at the window itself.
    const onBlur = () => {
      if (!sending.current) blurred.current = true;
    };
    const onFocus = () => {
      if (!sending.current) blurred.current = false;
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  React.useEffect(() => {
    const send = (type: "blur" | "focus") => {
      sending.current = true;
      window.dispatchEvent(new FocusEvent(type));
      sending.current = false;
    };
    // Base UI pauses on window blur and resumes on focus. A hidden tab usually blurs the window on its
    // own; a blur is sent only when it did not, and only that blur is ever undone.
    if (!visible && !blurred.current && !sent.current) {
      sent.current = true;
      send("blur");
    } else if (visible && sent.current) {
      sent.current = false;
      if (document.hasFocus()) send("focus");
    }
  }, [visible]);
}

/**
 * Whether the window has lost focus, as Base UI's timers see it: they pause on a blur aimed at the window and resume
 * on its focus, including the ones usePauseWhileHidden sends for a hidden tab.
 */
function useWindowBlurred() {
  const [blurred, setBlurred] = React.useState(false);
  React.useEffect(() => {
    const onBlur = () => setBlurred(true);
    const onFocus = () => setBlurred(false);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  return blurred;
}

/** What an ebb toast needs from its Toaster: the default time, and whether the window holds every timer. */
const ToasterTimer = React.createContext({ timeout: 5000, blurred: false });

/** The element `container` names, once it is in the document: a ref is read after the commit that attaches it. */
function useContainer(container: HTMLElement | React.RefObject<HTMLElement | null> | null | undefined) {
  const [node, setNode] = React.useState<HTMLElement | null>(null);
  React.useEffect(() => {
    setNode(container && "current" in container ? container.current : (container ?? null));
  }, [container]);
  return node;
}

/**
 * Renders the toast stack. F6 moves focus into it; Tab and Shift+Tab move between toasts. Other props, such as
 * data attributes or an aria-label, go to the viewport, the stack's root element.
 */
function Toaster({ position = "bottom-right", limit = 3, timeout = 5000, container, className, ...props }: ToasterProps) {
  usePauseWhileHidden();
  const blurred = useWindowBlurred();
  const timer = React.useMemo(() => ({ timeout, blurred }), [timeout, blurred]);
  const side = position.startsWith("top") ? "top" : "bottom";
  const frame = useContainer(container);
  return (
    <ToasterTimer.Provider value={timer}>
      <BaseToast.Provider toastManager={manager} limit={limit} timeout={timeout}>
        <BaseToast.Portal container={frame ?? undefined}>
          <BaseToast.Viewport
            {...props}
            data-slot="toaster"
            data-side={side}
            // Pointing at the stack or focusing in it holds every toast's time line, as Base UI holds their timers.
            data-drain-hold=""
            className={cn(
              "group/toaster z-[100] outline-none",
              frame ? "absolute w-[min(22.5rem,calc(100%-2rem))]" : "fixed w-[min(22.5rem,calc(100vw-2rem))]",
              viewportPosition[position],
              className,
            )}
          >
            <ToastList />
          </BaseToast.Viewport>
        </BaseToast.Portal>
      </BaseToast.Provider>
    </ToasterTimer.Provider>
  );
}

function ToastList() {
  const { toasts } = BaseToast.useToastManager<ToastData>();
  return toasts.map((t) => <ToastItem key={t.id} toast={t} />);
}

const SWIPE_DIRECTIONS: SwipeDirection[] = ["right", "down"];

/** The status mark. Work in progress is a teal arc lapping; a finished job's check draws itself on. */
function ToastIcon({ type, task: state }: { type?: string; task?: TaskState }) {
  const cls = "size-4 shrink-0";
  if (state === "queued") return <CircleDashedIcon className={cn(cls, "text-muted-foreground")} aria-hidden="true" />;
  if (state === "running" || type === "loading") return <Spinner className={cls} />;
  if (state === "done") return <DrawnCheck className={cn(cls, "text-success-text")} />;
  if (state === "failed") return <AlertCircleIcon className={cn(cls, "text-destructive-text")} aria-hidden="true" />;
  switch (type) {
    case "success":
      return <DrawnCheck className={cn(cls, "text-success-text")} />;
    case "error":
      return <AlertCircleIcon className={cn(cls, "text-destructive-text")} aria-hidden="true" />;
    case "warning":
      return <AlertIcon className={cn(cls, "text-warning-text")} aria-hidden="true" />;
    case "info":
      return <InfoIcon className={cn(cls, "text-info-text")} aria-hidden="true" />;
    default:
      return null;
  }
}

function ToastItem({ toast: t }: { toast: BaseToast.Root.ToastObject<ToastData> }) {
  const tr = useEtroMessages(i18n);
  const [flung, setFlung] = React.useState<SwipeDirection | null>(null);
  const press = React.useRef<{ x: number; y: number; t: number; id: number } | null>(null);
  const state = t.data?.task;
  const word = tr(STATUS_WORD[state ?? t.type ?? ""]);
  const progress = t.data?.progress;
  const reduced = useParadigm() === "reduced";
  const timer = React.useContext(ToasterTimer);
  // An ebb toast's time. 0 is no time limit, so a toast told to stay has no light to drain.
  const ebbMs = t.data?.ebb === undefined ? 0 : (t.data.ebb ?? timer.timeout);
  // Every other timed toast draws its time as a teal line along its foot. Work in progress has no time limit.
  const timeMs = ebbMs > 0 || t.type === "loading" || state === "running" || state === "queued" ? 0 : (t.timeout ?? timer.timeout);
  const close = useSurface<HTMLButtonElement>({ keys: [" ", "Enter"] });
  const action = useSurface<HTMLButtonElement>({ keys: [" ", "Enter"] });
  const status = state ?? t.type ?? "default";

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // Same rule as Base UI: a press on a control is a press, never the start of a swipe.
    if ((event.target as Element).closest('button,a,input,textarea,[role="button"],[data-base-ui-swipe-ignore]'))
      return;
    press.current = { x: event.clientX, y: event.clientY, t: event.timeStamp, id: event.pointerId };
    const onUp = (up: PointerEvent) => {
      const start = press.current;
      if (!start || up.pointerId !== start.id) return;
      press.current = null;
      document.removeEventListener("pointerup", onUp, true);
      const d = flingDirection(
        { dx: up.clientX - start.x, dy: up.clientY - start.y, dt: up.timeStamp - start.t },
        SWIPE_DIRECTIONS,
      );
      if (d) {
        setFlung(d);
        manager.close(t.id);
      }
    };
    document.addEventListener("pointerup", onUp, true);
  };

  return (
    <BaseToast.Root
      toast={t}
      swipeDirection={SWIPE_DIRECTIONS}
      data-slot="toast"
      data-flung={flung ?? undefined}
      onPointerDown={onPointerDown}
      // Reduced motion: a new toast fades in place instead of rising from the edge.
      style={reduced ? ({ "--y-enter": "0px" } as React.CSSProperties) : undefined}
      className={cn(
        // A toast floats, so it has a shadow and no line. Dark grounds and high contrast add the line.
        "absolute inset-x-0 rounded-xl border border-transparent bg-popover text-ui text-popover-foreground shadow-toast outline-none select-none focus-visible:focus-ring dark:border-border hc:border-border",
        "z-[calc(1000-var(--toast-index))]",
        // Geometry. --h is this toast's height, --fh the front toast's. Behind toasts sit 10px apart and shrink 5% a step.
        "[--gap:0.75rem] [--peek:10px] [--h:var(--toast-height,var(--toast-frontmost-height,0px))] [--fh:var(--toast-frontmost-height,var(--h))] [--s:calc(1-var(--toast-index)*var(--etro-recede,0.05))]",
        "[--clip-pad:-24px] [--front:calc(1-min(1,var(--toast-index)))]",
        // Bottom stacks grow upward.
        "group-data-[side=bottom]/toaster:bottom-0 group-data-[side=bottom]/toaster:origin-top",
        "group-data-[side=bottom]/toaster:[--y:calc(var(--h)-var(--fh)-var(--peek)*var(--toast-index))]",
        "group-data-[side=bottom]/toaster:[--y-open:calc(var(--toast-offset-y)*-1-var(--gap)*var(--toast-index))]",
        "group-data-[side=bottom]/toaster:[--y-enter:var(--etro-travel-arrive)] group-data-[side=bottom]/toaster:[--y-leave:var(--etro-travel-panel)]",
        "group-data-[side=bottom]/toaster:[--clip:inset(var(--clip-pad)_var(--clip-pad)_max(var(--clip-pad),calc(var(--h)-var(--fh)+var(--clip-pad)*var(--front)))_var(--clip-pad)_round_var(--radius-xl))]",
        "group-data-[side=bottom]/toaster:after:top-full",
        // Top stacks grow downward.
        "group-data-[side=top]/toaster:top-0 group-data-[side=top]/toaster:origin-bottom",
        "group-data-[side=top]/toaster:[--y:calc(var(--fh)+var(--peek)*var(--toast-index)-var(--h))]",
        "group-data-[side=top]/toaster:[--y-open:calc(var(--toast-offset-y)+var(--gap)*var(--toast-index))]",
        "group-data-[side=top]/toaster:[--y-enter:calc(var(--etro-travel-arrive)*-1)] group-data-[side=top]/toaster:[--y-leave:calc(var(--etro-travel-panel)*-1)]",
        "group-data-[side=top]/toaster:[--clip:inset(max(var(--clip-pad),calc(var(--h)-var(--fh)+var(--clip-pad)*var(--front)))_var(--clip-pad)_var(--clip-pad)_var(--clip-pad)_round_var(--radius-xl))]",
        "group-data-[side=top]/toaster:after:bottom-full",
        // Collapsed and expanded. Transitions, never keyframes, so a burst of adds retargets mid-flight.
        "[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--y)+var(--toast-swipe-movement-y)))_scale(var(--s))] [clip-path:var(--clip)]",
        "data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--y-open)+var(--toast-swipe-movement-y)))] data-expanded:[clip-path:inset(var(--clip-pad)_round_var(--radius-xl))]",
        // Arrive, recede and fan out on the morph spring; leave in 120ms, accelerating away.
        "[transition:transform_var(--etro-dur-morph)_var(--etro-spring-morph),clip-path_var(--etro-dur-morph)_var(--etro-spring-morph),opacity_var(--etro-dur-fade)_ease-out]",
        "data-ending-style:[transition:transform_var(--etro-dur-exit)_cubic-bezier(0.3,0,0.8,0.15),clip-path_var(--etro-dur-exit)_cubic-bezier(0.3,0,0.8,0.15),opacity_var(--etro-dur-exit)_cubic-bezier(0.3,0,0.8,0.15)]",
        "data-swiping:[transition-duration:0ms]",
        // The hover bridge: fills the gap to the next toast so moving between them never collapses the stack.
        "after:absolute after:inset-x-0 after:h-[calc(var(--gap)+1px)] after:content-['']",
        // Rise 28px from 96% at the stack's edge; reduced motion fades in place.
        "data-starting-style:[transform:translateY(var(--y-enter))_scale(calc(1-0.04*var(--etro-reach)))] data-expanded:data-starting-style:[transform:translateY(var(--y-enter))_scale(calc(1-0.04*var(--etro-reach)))] data-starting-style:opacity-0",
        // Leave: a short drop and fade, or onward in the direction of the swipe.
        "data-ending-style:opacity-0 data-ending-style:[transform:translateY(calc(var(--y)+var(--y-leave)))_scale(var(--s))]",
        "data-expanded:data-ending-style:[transform:translateY(calc(var(--y-open)+var(--y-leave)))]",
        "data-[swipe-direction=right]:data-ending-style:[transform:translateX(calc(var(--toast-swipe-movement-x)+110%))_translateY(var(--y-open))]",
        "data-[flung=right]:data-ending-style:[transform:translateX(calc(var(--toast-swipe-movement-x)+110%))_translateY(var(--y-open))]",
        "data-[swipe-direction=down]:data-ending-style:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
        "data-[flung=down]:data-ending-style:[transform:translateY(calc(var(--toast-swipe-movement-y)+150%))]",
        "data-limited:pointer-events-none data-limited:opacity-0",
      )}
    >
      <BaseToast.Content
        data-slot="toast-content"
        className={cn(
          "flex items-start gap-3 overflow-hidden px-4 py-3 pr-10 transition-opacity duration-(--etro-dur-base)",
          "data-behind:opacity-0 data-expanded:opacity-100",
        )}
        // An ebb toast's body is the ebb: one surface, whose light is the toast's one timer. It holds by the toast's
        // own rules, read from Base UI: while the stack is pointed at or focused (expanded), while the window is
        // blurred, and in a hidden tab.
        render={
          ebbMs > 0
            ? (contentProps, state) => (
                <Ebb
                  {...contentProps}
                  duration={ebbMs}
                  paused={state.expanded || timer.blurred}
                  label={typeof t.actionProps?.children === "string" ? t.actionProps.children : undefined}
                  onEnd={() => manager.close(t.id)}
                />
              )
            : undefined
        }
      >
        {(t.type && t.type !== "default") || state ? (
          <span className="mt-0.5 flex">
            {/* A toast that follows work in place: its spinner gives way to the outcome's mark. */}
            <IconSwap k={status}>
              <ToastIcon type={t.type} task={state} />
            </IconSwap>
          </span>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <BaseToast.Title data-slot="toast-title" className="text-ui font-medium">
            {word ? <span className="sr-only">{tr(word)}: </span> : null}
            {/* An updated title rolls in place. */}
            <Roll k={`${status}:${typeof t.title === "string" ? t.title : ""}`}>{t.title}</Roll>
          </BaseToast.Title>
          {t.description ? (
            <BaseToast.Description data-slot="toast-description" className="text-ui text-muted-foreground">
              {t.description}
            </BaseToast.Description>
          ) : null}
          {state === "running" && typeof progress === "number" ? (
            <div aria-hidden="true" className="mt-2 h-0.5 overflow-hidden rounded-full bg-input/50">
              <div
                className="h-full origin-left rounded-full bg-mark transition-transform duration-(--etro-dur-slow) ease-out"
                style={{ transform: `scaleX(${progress})` }}
              />
            </div>
          ) : null}
          {t.actionProps || ebbMs > 0 ? (
            <div className="mt-2 flex items-center gap-2">
              {t.actionProps ? (
                <BaseToast.Action
                  data-slot="toast-action"
                  ref={action}
                  // The action has been taken, so the toast has done its job. It runs after the caller's onClick.
                  onClick={() => manager.close(t.id)}
                  className="etro-host etro-press inline-flex h-7 items-center rounded-md border border-input bg-popover px-3 text-ui font-medium text-foreground outline-none [--etro-bw:1px] [--etro-r:6px] hover:border-mark-edge data-press:border-mark data-press:bg-[color-mix(in_oklab,var(--popover),var(--mark)_8%)]"
                  render={(actionProps) => (
                    <button {...actionProps} type="button">
                      <Trace />
                      {actionProps.children}
                    </button>
                  )}
                />
              ) : null}
              {ebbMs > 0 ? (
                <>
                  <EbbMore />
                  {/* Said by the ebb at each mark, with the action's name; the stack's live region would say it twice. */}
                  <EbbTime aria-hidden="true" className="ml-auto" />
                </>
              ) : null}
            </div>
          ) : null}
        </div>
        <BaseToast.Close
          data-slot="toast-close"
          aria-label={tr("Dismiss notification")}
          ref={close}
          className="group/icon etro-host etro-press absolute top-2.5 right-2.5 inline-flex size-6 items-center justify-center rounded-sm text-muted-foreground outline-none [--etro-r:4px] hover:bg-accent hover:text-foreground data-press:bg-mark-wash"
        >
          <Trace />
          <CloseIcon className="size-3.5" aria-hidden="true" />
        </BaseToast.Close>
      </BaseToast.Content>
      {timeMs > 0 ? (
        // The toast's time: a flat teal line along its foot that shortens. It shows time passing, so it is a timer.
        <span
          key={`${status}-${timeMs}`}
          aria-hidden="true"
          data-timer=""
          data-slot="toast-time"
          className="etro-drain pointer-events-none absolute inset-x-2.5 bottom-0 h-0.5 rounded-full bg-signal"
          style={{ animationDuration: `${timeMs}ms` }}
        />
      ) : null}
    </BaseToast.Root>
  );
}

export { toast, Toaster };
