/** Keep the first 1,048,576 UTF-16 code units for a buffered reply. Ignore the rest without retaining it. */
export function terminalOutput(limit = 1024 * 1024) {
  let output = '';
  let truncated = false;
  return {
    append(chunk: string) {
      if (truncated) return;
      const room = limit - output.length;
      truncated = chunk.length > room;
      output += truncated ? chunk.slice(0, room) : chunk;
    },
    result() {
      // If the cutoff divided a surrogate pair, leave the whole character out.
      return { output: truncated ? output.replace(/[\uD800-\uDBFF]$/, '') : output, truncated };
    },
  };
}
