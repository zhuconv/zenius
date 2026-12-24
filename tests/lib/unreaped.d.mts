// The types of unreaped.mjs for the SDK's type-check, as scratch-home.d.mts has
// them for scratch-home.mjs.

export interface Unreaped {
  pid: number;
  parent: number;
  end(): void;
}
export function startUnreaped(command: string, args?: string[], env?: Record<string, string | undefined>): Promise<Unreaped>;
export function writeLatePs(dir: string, program: Unreaped, nth?: number): void;
