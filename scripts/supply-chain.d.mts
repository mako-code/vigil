// Types for scripts/supply-chain.mjs (its tests are type-checked with Core's).
export function instructions(text: string): { op: string; args: string; line: number }[];
export function dockerfileProblems(text: string, name?: string): string[];
export function workflowProblems(text: string, name: string): string[];
export function sri(buf: Uint8Array): string;
export function lockProblems(lock: object, pkg: object, read?: (path: string) => Uint8Array | undefined): string[];
export const RUNTIME: string[];
export function depsDocProblems(doc: string, manifests: { dependencies?: Record<string, string> }[]): string[];
export function check(root?: string): string[];
export function parseGoMod(text: string): {
  go: string;
  requires: { path: string; version: string; indirect: boolean }[];
  replaces: string[];
  other: string[];
};
export function goModProblems(gomod: string, gosum: string, doc: string): string[];
export function agentImageProblems(config: string, doc: string): string[];
