// The types of next-release.mjs for the SDK's type-check, as scratch-home.d.mts
// has them for scratch-home.mjs.

/** A release's version, and its two files. */
export interface Release {
  version: string;
  pkg: string;
  installer: string;
}
export function makeReleases(dir: string): { old: Release; next: Release };
