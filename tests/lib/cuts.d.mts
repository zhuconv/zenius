// The types of cuts.mjs for the SDK's type-check, as scratch-home.d.mts has
// them for scratch-home.mjs.

export interface Cuts {
  path: string;
  env(where?: { before?: string; nth?: number; at?: number; fails?: boolean }): Record<string, string>;
  lines(): string[];
  wasCut(): string | null;
}
export function makeCuts(dir: string): Cuts;
