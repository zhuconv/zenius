// The types of update-runs.mjs for the SDK's type-check, as scratch-home.d.mts
// has them for scratch-home.mjs.

export type Values = Record<string, string | number | null | undefined>;
type Cut = (text: string) => string;
export interface Run {
  at: string;
  run: string;
  job(changes: Values, cut?: Cut): Run;
  started(owner: Values, cut?: Cut): Run;
  journal(values: Values, cut?: Cut): Run;
  result(values: Values, cut?: Cut): Run;
  write(name: string, text: string | Uint8Array): Run;
  empty(...names: string[]): Run;
  aged(name: string): Run;
  without(...names: string[]): Run;
  folder(...names: string[]): Run;
  begun(): Run;
  linked(name: string): Run;
  asFolder(name: string): Run;
}
export type Kind = "none" | "over" | "unbegun" | "other" | "open" | "cut" | "ended" | "unread";
export interface Case {
  is: Kind;
  unmarked: Kind;
  what: string;
  put(run: Run): void;
}
export const BOOT: string;
export const EARLIER: string;
export function gone(): number;
export const THERE: { pid: number; boot: string };
export const GONE: { pid: number; boot: string };
export function recordText(values: Values): string;
export const JOB_LINES: [name: string, value: string][];
export const RECORDS: {
  atWork: string[];
  inVain: string[];
  over: string[];
  result: string[];
  putBack: string[];
  outcomes: string[];
  faults: string[];
  halfDone: string[];
  helps: string[];
  ways: ["finish", "restore"];
};
export function jobOf(version: string): Values;
export function makeRun(at: string, job: Values, script?: string): Run;
export const RUNS: Case[];
export function theRun(what: string): Case;
