/** A value pasted into a field, whole: a one-line field of the browser's own drops or joins the lines of a key. */

/**
 * The text as it is kept: `\n` for every line end, and none at the end of a single line (what a copied token or
 * `cat token` brings along). A text of several lines keeps its last one, which some key files need.
 */
export function pastedText(text: string): string {
  const s = text.replace(/\r\n?/g, '\n');
  return /^[^\n]*\n$/.test(s) ? s.slice(0, -1) : s;
}
export const severalLines = (value: string) => value.includes('\n');
/** `value` with what was pasted between `from` and `to` */
export const spliced = (value: string, from: number, to: number, text: string) => value.slice(0, from) + pastedText(text) + value.slice(to);

/**
 * What an edit in a hidden field of several lines means. Its dots say nothing of where the lines are, so it is taken as
 * a whole: a delete empties it, one character over everything replaces it, any other key changes nothing.
 */
export function hiddenEdit(value: string, now: string, kind: string): string {
  if (kind.startsWith('delete')) return '';
  return now.length === 1 && value.length > 1 ? now : value;
}

/**
 * Whether a pasted text is a list of variables (a .env), told by its first line that is no comment: a key, a certificate
 * or JSON begins as none, and is one value whatever its other lines look like.
 */
export function isPairs(text: string): boolean {
  const first = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  return /^(?:export\s+)?[A-Za-z_][\w.-]*\s*=/.test(first ?? '');
}
