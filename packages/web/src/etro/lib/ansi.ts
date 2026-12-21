/**
 * A small reader for the ANSI color codes a build or a process prints (SGR, `ESC [ … m`). It keeps foreground color,
 * bold, dim and underline, which is what logs use, and drops every other code. Each color maps to one of Etro's text
 * tones, so every run holds 4.5:1 on a card and 7:1 under high contrast, where the tones deepen.
 */

export type AnsiColor = "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white" | "gray";
// Etro — Copyright (c) 2026 mako-code
// SPDX-License-Identifier: LicenseRef-Etro-Attribution-1.0
// https://etro.mako-code.dev/license
export type AnsiStyle = { fg?: AnsiColor; bold?: boolean; dim?: boolean; underline?: boolean };
export type AnsiRun = { text: string; style: AnsiStyle };

const BASE: AnsiColor[] = ["gray", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
// Select Graphic Rendition only. Cursor moves and other control sequences are stripped by ESCAPES below.
// eslint-disable-next-line no-control-regex
const SGR = /\x1b\[([\d;]*)m/g;
// Every other CSI sequence (cursor moves, erase line) and OSC titles, which a log has no use for.
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[\d;?]*[A-Za-ln-z]|\x1b\][^\x07]*\x07/g;

/** Reads a line into runs of text that share one style. Codes it does not know are dropped, never printed. */
export function parseAnsi(input: string): AnsiRun[] {
  const source = input.replace(ESCAPES, "");
  const runs: AnsiRun[] = [];
  let style: AnsiStyle = {};
  let last = 0;
  const push = (text: string) => {
    if (!text) return;
    const prev = runs[runs.length - 1];
    if (prev && sameStyle(prev.style, style)) prev.text += text;
    else runs.push({ text, style: { ...style } });
  };
  for (const m of source.matchAll(SGR)) {
    push(source.slice(last, m.index));
    last = (m.index ?? 0) + m[0].length;
    const codes = (m[1] || "0").split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]!;
      if (c === 0) style = {};
      else if (c === 1) style.bold = true;
      else if (c === 2) style.dim = true;
      else if (c === 4) style.underline = true;
      else if (c === 22) {
        style.bold = false;
        style.dim = false;
      } else if (c === 24) style.underline = false;
      else if (c === 39) style.fg = undefined;
      else if (c >= 30 && c <= 37) style.fg = BASE[c - 30];
      else if (c >= 90 && c <= 97) style.fg = c === 90 ? "gray" : BASE[c - 90];
      // 256-color and true-color foregrounds and backgrounds carry their own arguments: skip them whole.
      else if ((c === 38 || c === 48) && codes[i + 1] === 5) i += 2;
      else if ((c === 38 || c === 48) && codes[i + 1] === 2) i += 4;
    }
  }
  push(source.slice(last));
  return runs;
}

function sameStyle(a: AnsiStyle, b: AnsiStyle) {
  return a.fg === b.fg && !!a.bold === !!b.bold && !!a.dim === !!b.dim && !!a.underline === !!b.underline;
}

/** The text with every escape code removed, for search, copy and screen readers. */
export function stripAnsi(input: string): string {
  return input.replace(ESCAPES, "").replace(SGR, "");
}

/**
 * Etro's text tone for each color. Red, green, yellow and blue are the status tones; magenta is the lavender and cyan
 * the teal taken toward the ink, so both read as words at 4.5:1. White is the ink, gray the muted ink.
 */
export const ANSI_TONE: Record<AnsiColor, string> = {
  red: "text-destructive-text",
  green: "text-success-text",
  yellow: "text-warning-text",
  blue: "text-info-text",
  magenta: "text-mark",
  cyan: "text-[color-mix(in_oklab,var(--signal),var(--foreground)_38%)]",
  white: "text-foreground",
  gray: "text-muted-foreground",
};

/** The classes for one run: its tone, then weight and underline. Dim text takes the muted ink, never opacity. */
export function ansiClass(style: AnsiStyle): string {
  const tone = style.dim ? ANSI_TONE.gray : style.fg ? ANSI_TONE[style.fg] : "";
  return [tone, style.bold ? "font-semibold" : "", style.underline ? "underline underline-offset-2" : ""].filter(Boolean).join(" ");
}

/** Writes color codes, for sample data and tests. */
const wrap = (open: number, close: number) => (s: string) => `\x1b[${open}m${s}\x1b[${close}m`;
export const ansi = {
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  gray: wrap(90, 39),
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  underline: wrap(4, 24),
};
