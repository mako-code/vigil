/** Strip a run of one character in a single backwards pass, including on long malformed input. */
export function trimTrailing(value: string, char: '/' | '-' | '_' | '='): string {
  let end = value.length;
  while (end && value[end - 1] === char) end--;
  return value.slice(0, end);
}
