// Types for scripts/mac-agent-guard.mjs (its test is type-checked with Core's).
export function moveRefusal(o: { repo: string; ref: string; sha: string; was: string; main?: string }): string | undefined;
export function newestRelease(tags: string[]): string | undefined;
