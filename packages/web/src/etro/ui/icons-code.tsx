"use client";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license

// Etro's icons, written from its icon set: the code family. Add the item again to update it.
import { createIcon } from "@/etro/ui/icon";

// ---------------------------------------------------------------- glyphs

/** The brackets part a step and close. */
export const CodeIcon = /*#__PURE__*/ createIcon({
  name: "code",
  motion: "nudge",
  parts: [
    { d: "M8 7L3 12L8 17", motion: { fx: "there", x: -1 } },
    { d: "M16 7L21 12L16 17", motion: { fx: "there", x: 1 } },
  ],
});

/** The cursor blinks once. */
export const TerminalIcon = /*#__PURE__*/ createIcon({
  name: "terminal",
  motion: "nudge",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M7 9L10 12L7 15" },
    { d: "M12 15L17 15", motion: { fx: "there", opacity: 0.2 } },
  ],
});

/** The cursor blinks once. */
export const ShellPromptIcon = /*#__PURE__*/ createIcon({
  name: "shell-prompt",
  motion: "nudge",
  parts: [
    { d: "M4 6L10 12L4 18" },
    { d: "M12 18L20 18", motion: { fx: "there", opacity: 0.2 } },
  ],
});

/** The branch writes on off the trunk. */
export const BranchIcon = /*#__PURE__*/ createIcon({
  name: "branch",
  motion: "draw",
  parts: [
    { d: "M7 3C8.381 3 9.5 4.119 9.5 5.5C9.5 6.881 8.381 8 7 8C5.619 8 4.5 6.881 4.5 5.5C4.5 4.119 5.619 3 7 3" },
    { d: "M7 8L7 21" },
    { d: "M7 17L11 13H15", motion: { fx: "draw" } },
    { d: "M17.5 10.5C18.881 10.5 20 11.619 20 13C20 14.381 18.881 15.5 17.5 15.5C16.119 15.5 15 14.381 15 13C15 11.619 16.119 10.5 17.5 10.5" },
  ],
});

/** The commit swells a step and settles. */
export const CommitIcon = /*#__PURE__*/ createIcon({
  name: "commit",
  motion: "nudge",
  parts: [
    { d: "M2.5 12L8.5 12" },
    { d: "M12 8.5C13.933 8.5 15.5 10.067 15.5 12C15.5 13.933 13.933 15.5 12 15.5C10.067 15.5 8.5 13.933 8.5 12C8.5 10.067 10.067 8.5 12 8.5", motion: { fx: "there", scale: 1.15 } },
    { d: "M15.5 12L21.5 12" },
  ],
});

/** The branch writes on into the trunk. */
export const MergeBranchIcon = /*#__PURE__*/ createIcon({
  name: "merge-branch",
  motion: "draw",
  parts: [
    { d: "M7 3C8.381 3 9.5 4.119 9.5 5.5C9.5 6.881 8.381 8 7 8C5.619 8 4.5 6.881 4.5 5.5C4.5 4.119 5.619 3 7 3" },
    { d: "M7 8L7 21" },
    { d: "M17.5 3C18.881 3 20 4.119 20 5.5C20 6.881 18.881 8 17.5 8C16.119 8 15 6.881 15 5.5C15 4.119 16.119 3 17.5 3" },
    { d: "M17.5 8V11L12.5 16H7", motion: { fx: "draw" } },
  ],
});

/** The change arrow leans toward the base and returns. */
export const PullRequestIcon = /*#__PURE__*/ createIcon({
  name: "pull-request",
  motion: "nudge",
  parts: [
    { d: "M6 3C7.381 3 8.5 4.119 8.5 5.5C8.5 6.881 7.381 8 6 8C4.619 8 3.5 6.881 3.5 5.5C3.5 4.119 4.619 3 6 3" },
    { d: "M6 8L6 16" },
    { d: "M6 16C7.381 16 8.5 17.119 8.5 18.5C8.5 19.881 7.381 21 6 21C4.619 21 3.5 19.881 3.5 18.5C3.5 17.119 4.619 16 6 16" },
    { d: "M18 16C19.381 16 20.5 17.119 20.5 18.5C20.5 19.881 19.381 21 18 21C16.619 21 15.5 19.881 15.5 18.5C15.5 17.119 16.619 16 18 16" },
    { d: "M18 16V9A3 3 0 0 0 15 6H11" },
    { d: "M13 4L11 6L13 8", motion: { fx: "there", x: -1 } },
  ],
});

/** The plus and the minus part a step and close. */
export const DiffIcon = /*#__PURE__*/ createIcon({
  name: "diff",
  motion: "nudge",
  parts: [
    { d: "M12 3.5L12 10.5", motion: { fx: "there", y: -0.75 } },
    { d: "M8.5 7L15.5 7", motion: { fx: "there", y: -0.75 } },
    { d: "M8.5 14L15.5 14", motion: { fx: "there", y: 0.75 } },
    { d: "M8.5 19L15.5 19" },
  ],
});

/** The change marks write on. */
export const FileDiffIcon = /*#__PURE__*/ createIcon({
  name: "file-diff",
  motion: "draw",
  parts: [
    { d: "M7 3H14L19 8V19A2 2 0 0 1 17 21H7A2 2 0 0 1 5 19V5A2 2 0 0 1 7 3Z" },
    { d: "M14 3V8H19" },
    { d: "M12 8.5L12 13.5", motion: { fx: "draw", order: 0 } },
    { d: "M9.5 11L14.5 11", motion: { fx: "draw", order: 1 } },
    { d: "M9.5 17L14.5 17", motion: { fx: "draw", order: 2 } },
  ],
});

/** The bug creeps a step and stops. */
export const BugIcon = /*#__PURE__*/ createIcon({
  name: "bug",
  motion: "nudge",
  nudge: [0, -0.75],
  parts: [
    { d: "M12 8L12 8A5 5 0 0 1 17 13L17 16A5 5 0 0 1 12 21L12 21A5 5 0 0 1 7 16L7 13A5 5 0 0 1 12 8Z" },
    { d: "M9.5 8.67V7.5A2.5 2.5 0 0 1 14.5 7.5V8.67" },
    { d: "M12 13L12 21" },
    { d: "M4 9.5L7.42 11" },
    { d: "M3 14.5L7 14.5" },
    { d: "M4 20.5L7.42 18" },
    { d: "M20 9.5L16.58 11" },
    { d: "M21 14.5L17 14.5" },
    { d: "M20 20.5L16.58 18" },
  ],
});

/** The braces close in a step and open. */
export const BracesIcon = /*#__PURE__*/ createIcon({
  name: "braces",
  motion: "nudge",
  parts: [
    { d: "M9 3.5H8A2 2 0 0 0 6 5.5V10L4 12L6 14V18.5A2 2 0 0 0 8 20.5H9", motion: { fx: "there", x: 0.75 } },
    { d: "M15 3.5H16A2 2 0 0 1 18 5.5V10L20 12L18 14V18.5A2 2 0 0 1 16 20.5H15", motion: { fx: "there", x: -0.75 } },
  ],
});

/** The f and its x write on in the box. */
export const FunctionIcon = /*#__PURE__*/ createIcon({
  name: "function",
  motion: "draw",
  parts: [
    { d: "M6 3L18 3A3 3 0 0 1 21 6L21 18A3 3 0 0 1 18 21L6 21A3 3 0 0 1 3 18L3 6A3 3 0 0 1 6 3Z" },
    { d: "M11 7H10A2 2 0 0 0 8 9V17", motion: { fx: "draw", order: 0 } },
    { d: "M6.5 11L10.5 11", motion: { fx: "draw", order: 1 } },
    { d: "M13 12L17 17", motion: { fx: "draw", order: 2 } },
    { d: "M17 12L13 17", motion: { fx: "draw", order: 3 } },
  ],
});

/** The star turns a step and settles. */
export const RegexIcon = /*#__PURE__*/ createIcon({
  name: "regex",
  motion: "nudge",
  parts: [
    { d: "M15.5 12.5L15.5 4.5", motion: { fx: "there", rotate: 30, origin: [15.5, 8.5] } },
    { d: "M18.96 10.5L12.04 6.5", motion: { fx: "there", rotate: 30, origin: [15.5, 8.5] } },
    { d: "M12.04 10.5L18.96 6.5", motion: { fx: "there", rotate: 30, origin: [15.5, 8.5] } },
    { d: "M6 16.5C6.828 16.5 7.5 17.172 7.5 18C7.5 18.828 6.828 19.5 6 19.5C5.172 19.5 4.5 18.828 4.5 18C4.5 17.172 5.172 16.5 6 16.5", fill: true },
  ],
});

/** The core swells a step and settles. */
export const ComponentIcon = /*#__PURE__*/ createIcon({
  name: "component",
  motion: "nudge",
  parts: [
    { d: "M12 2.5L21.5 12L12 21.5L2.5 12Z" },
    { d: "M12 8L16 12L12 16L8 12Z", motion: { fx: "there", scale: 1.2 } },
  ],
});

/** The piece shifts a step to fit and settles. */
export const PuzzleIcon = /*#__PURE__*/ createIcon({
  name: "puzzle",
  motion: "nudge",
  nudge: [0, 0.75],
  parts: [
    { d: "M7 7H9.5A2.5 2.5 0 1 1 12.5 7H15A2 2 0 0 1 17 9V11.5A2.5 2.5 0 1 1 17 14.5V17A2 2 0 0 1 15 19H7A2 2 0 0 1 5 17V9A2 2 0 0 1 7 7Z" },
  ],
});

/** The fourth block slides into place and back out. */
export const PluginIcon = /*#__PURE__*/ createIcon({
  name: "plugin",
  motion: "nudge",
  parts: [
    { d: "M5 3L9 3A2 2 0 0 1 11 5L11 9A2 2 0 0 1 9 11L5 11A2 2 0 0 1 3 9L3 5A2 2 0 0 1 5 3Z" },
    { d: "M5 13L9 13A2 2 0 0 1 11 15L11 19A2 2 0 0 1 9 21L5 21A2 2 0 0 1 3 19L3 15A2 2 0 0 1 5 13Z" },
    { d: "M15 13L19 13A2 2 0 0 1 21 15L21 19A2 2 0 0 1 19 21L15 21A2 2 0 0 1 13 19L13 15A2 2 0 0 1 15 13Z" },
    { d: "M17.5 2.5L21.5 6.5L17.5 10.5L13.5 6.5Z", motion: { fx: "there", x: -1, y: 1 } },
  ],
});

/** The call arcs over and lands. */
export const WebhookIcon = /*#__PURE__*/ createIcon({
  name: "webhook",
  motion: "draw",
  parts: [
    { d: "M6 15.5C7.381 15.5 8.5 16.619 8.5 18C8.5 19.381 7.381 20.5 6 20.5C4.619 20.5 3.5 19.381 3.5 18C3.5 16.619 4.619 15.5 6 15.5" },
    { d: "M6 15.5V12A6 6 0 0 1 18 12V18", motion: { fx: "draw", order: 0 } },
    { d: "M15.5 15.5L18 18L20.5 15.5" },
  ],
});

/** The links write on from step to step. */
export const WorkflowIcon = /*#__PURE__*/ createIcon({
  name: "workflow",
  motion: "draw",
  parts: [
    { d: "M5 3L8 3A2 2 0 0 1 10 5L10 8A2 2 0 0 1 8 10L5 10A2 2 0 0 1 3 8L3 5A2 2 0 0 1 5 3Z" },
    { d: "M10 6.5L14 6.5", motion: { fx: "draw", order: 0 } },
    { d: "M16 3L19 3A2 2 0 0 1 21 5L21 8A2 2 0 0 1 19 10L16 10A2 2 0 0 1 14 8L14 5A2 2 0 0 1 16 3Z" },
    { d: "M17.5 10L17.5 14", motion: { fx: "draw", order: 1 } },
    { d: "M16 14L19 14A2 2 0 0 1 21 16L21 19A2 2 0 0 1 19 21L16 21A2 2 0 0 1 14 19L14 16A2 2 0 0 1 16 14Z" },
  ],
});

/** The lines write on, one after another. */
export const LogsIcon = /*#__PURE__*/ createIcon({
  name: "logs",
  motion: "draw",
  parts: [
    { d: "M3 6L6 6" },
    { d: "M9 6L21 6", motion: { fx: "draw", order: 0 } },
    { d: "M3 12L6 12" },
    { d: "M9 12L18 12", motion: { fx: "draw", order: 1 } },
    { d: "M3 18L6 18" },
    { d: "M9 18L20 18", motion: { fx: "draw", order: 2 } },
  ],
});

/** Every glyph of the family, by name. */
export const codeIcons = {
  code: CodeIcon,
  terminal: TerminalIcon,
  "shell-prompt": ShellPromptIcon,
  branch: BranchIcon,
  commit: CommitIcon,
  "merge-branch": MergeBranchIcon,
  "pull-request": PullRequestIcon,
  diff: DiffIcon,
  "file-diff": FileDiffIcon,
  bug: BugIcon,
  braces: BracesIcon,
  function: FunctionIcon,
  regex: RegexIcon,
  component: ComponentIcon,
  puzzle: PuzzleIcon,
  plugin: PluginIcon,
  webhook: WebhookIcon,
  workflow: WorkflowIcon,
  logs: LogsIcon,
} as const;
