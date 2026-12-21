/** Every call an agent answers, as the Go agent's table and the golden vectors have them (agent/testdata/vectors.json). */
import { readFileSync } from 'node:fs';

export const METHODS: string[] = JSON.parse(readFileSync(new URL('../../../agent/testdata/vectors.json', import.meta.url), 'utf8')).methods;
