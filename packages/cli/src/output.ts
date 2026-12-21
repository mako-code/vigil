/** A live terminal or transport can keep stdin open. Flush both pipes before forcing an exit. */
export async function exitAfterOutput(code: number): Promise<never> {
  const drain = (stream: NodeJS.WriteStream) => new Promise<void>((done) => stream.write('', () => done()));
  await Promise.all([drain(process.stdout), drain(process.stderr)]);
  process.exit(code);
}
