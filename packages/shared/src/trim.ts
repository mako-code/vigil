/** Strip a run of one character in a single backwards pass, including on long malformed input. */
export function trimTrailing(value: string, char: '/' | '-' | '_' | '='): string {
  let end = value.length;
  while (end && value[end - 1] === char) end--;
  return value.slice(0, end);
}

/** The same for any of several characters (spaces, tabs and line ends after a value). */
export function trimTrailingAny(value: string, chars: string): string {
  let end = value.length;
  while (end && chars.includes(value[end - 1]!)) end--;
  return value.slice(0, end);
}
