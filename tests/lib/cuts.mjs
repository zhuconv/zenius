// Cuts an installer off in the middle, as a power cut would, for a test of
// what the next run makes of that. Stand-ins for the commands with which the
// installers change the disk go first on PATH:
//
//   const cuts = makeCuts(folder);                   // a new folder of the test's own
//   spawnSync("bash", [script], { env: { ...env, PATH: `${cuts.path}:${PATH}`, ...cuts.env({ before: "mv * */cli" }) } });
//   cuts.wasCut();                                   // it came to that command
//   cuts.lines();                                    // every such command so far, with its arguments
//
// The chosen one does nothing but end the run: it kills the program that the
// test started and every process from that one down to itself, each by its own
// id, so no trap runs and nothing cleans up. When it can't find that program
// above itself, it ends nothing, and the run goes on uncut. With `fails` it does
// nothing but fail, as on a full disk, and the run goes on from there. A cp of a
// folder has begun its copy by then.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const COMMANDS = ["chmod", "cp", "ln", "mkdir", "mv", "rm", "rmdir"];

const STAND_IN = `#!/bin/bash
name=\${0##*/}
[[ -n \${CUTS:-} ]] || exec "/bin/$name" "$@"
line=$name
for arg in "$@"; do line="$line $arg"; done
printf '%s\\n' "$line" >>"$CUTS/log"
hit=''
if [[ -n $CUT_BEFORE && $line == $CUT_BEFORE ]]; then
  echo >>"$CUTS/matches"
  if [[ $(grep -c '' "$CUTS/matches") -eq $CUT_NTH ]]; then hit=1; fi
fi
if [[ $(grep -c '' "$CUTS/log") -eq $CUT_AT ]]; then hit=1; fi
if [[ -n $hit && ! -e $CUTS/cut ]]; then
  if [[ -n $CUT_FAILS ]]; then
    printf '%s\\n' "$line" >"$CUTS/cut"
    if [[ $name == cp && -d \${*: -2:1} ]]; then /bin/mkdir "\${*: -1}"; fi
    exit 1
  fi
  ids=() id=$PPID
  while [[ $id =~ ^[1-9][0-9]*$ && $id -gt 1 && $id != "$CUT_TEST" ]]; do
    ids=("$id" \${ids[@]+"\${ids[@]}"})
    id=$(ps -o ppid= -p "$id")
    id=\${id//[[:space:]]/}
  done
  if [[ $id == "$CUT_TEST" && \${#ids[@]} -gt 0 ]]; then
    printf '%s\\n' "$line" >"$CUTS/cut"
    # The first one first: none of them may hear of another's end.
    for id in "\${ids[@]}"; do kill -KILL "$id"; done
    exit 1
  fi
fi
exec "/bin/$name" "$@"
`;

/** @param {string} dir  a folder that isn't there yet */
export function makeCuts(dir) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  for (const name of COMMANDS) {
    writeFileSync(join(bin, name), STAND_IN, { mode: 0o755 });
  }
  const read = name => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").split("\n").filter(Boolean) : []);
  return {
    path: bin,
    /**
     * What the next run needs in its environment, and nothing on record of the
     * one before.
     *
     * @param {object} [where]  the command that ends it; without one, none does
     * @param {string} [where.before]  a pattern of bash's for its line
     * @param {number} [where.nth]  which of the lines that match, from 1
     * @param {number} [where.at]  its number among all lines, from 1
     * @param {boolean} [where.fails]  it only fails, and nothing ends
     */
    env({ before = "", nth = 1, at = 0, fails = false } = {}) {
      for (const name of ["log", "matches", "cut"]) {
        rmSync(join(dir, name), { force: true });
      }
      return { CUTS: dir, CUT_BEFORE: before, CUT_NTH: String(nth), CUT_AT: String(at), CUT_FAILS: fails ? "1" : "", CUT_TEST: String(process.pid) };
    },
    /** The lines of the run's commands, in their order. */
    lines: () => read("log"),
    /** The line at which it was cut off, or that failed, or null. */
    wasCut: () => read("cut")[0] ?? null,
  };
}
