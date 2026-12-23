/** A question on the terminal, and its answer. */
import { createInterface } from 'node:readline/promises';

/** A line typed as the answer (trimmed); '' when nobody is there to answer (a closed stdin, Ctrl+D). */
export function askLine(question: string, out: NodeJS.WriteStream = process.stderr): Promise<string> {
  return new Promise((res) => {
    const rl = createInterface({ input: process.stdin, output: out });
    // a last line with no line end comes as a line of its own, not as the answer
    rl.on('line', (a) => res(a.trim()));
    rl.on('close', () => res(''));
    // closed at once: left open it reads the keys of the next question too, and shows them
    void rl.question(question).then((a) => {
      res(a.trim());
      rl.close();
    });
  });
}
