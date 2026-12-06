// Refresh tests/lib/test-times.json from a test-all run's logs: each test
// file's seconds, from the lanes' .times files (tests/lib/file-times.mjs),
// and each lane's, from their .result files. tests/lib/shard.mjs splits the
// long suites by the files' times, and test-all starts the longest lanes
// first by the lanes'.
//
//   node scripts/lib/test-times.mjs <log folder>   e.g. $TMPDIR/zenius-test-all/<checkout suffix>
//
// Run it after a whole test-all that passed on the Linux server, the
// machine the shards are balanced for, never while a test-all runs in the
// same checkout: each shard lane reads the table as it starts, and a suite
// cut by two tables could run a file twice or not at all. New times move
// the cuts, so commit the table with a whole test-all that passed on it. A
// file or lane the run didn't time keeps its old time; a file that's gone
// from the checkout drops out. Only the lanes that passed count: a failed
// lane's times say little.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const TABLE = join(ROOT, "tests", "lib", "test-times.json");

const dir = process.argv[2];
if (!dir || !existsSync(dir)) {
  console.error("usage: node scripts/lib/test-times.mjs <test-all's log folder>");
  process.exit(2);
}
const table = existsSync(TABLE) ? JSON.parse(readFileSync(TABLE, "utf8")) : {};
const seconds = { ...(table.seconds ?? {}) };
const lanes = { ...(table.lanes ?? {}) };
const round = ms => Math.round(ms / 100) / 10;
let files = 0;
let timed = 0;
/**
 * Whether the lane's .result says it passed.
 * @param {string} lane
 * @returns {boolean}
 */
const passed = lane => {
  try {
    return readFileSync(join(dir, `${lane}.result`), "utf8").startsWith("PASS ");
  } catch {
    return false;
  }
};
for (const name of readdirSync(dir).sort()) {
  const path = join(dir, name);
  if (name.endsWith(".times") && passed(name.slice(0, -".times".length))) {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line.trim()) {
        continue;
      }
      const { file, ms } = JSON.parse(line);
      if (typeof file === "string" && Number.isFinite(ms)) {
        seconds[file] = round(ms);
        files++;
      }
    }
  } else if (name.endsWith(".result")) {
    // "PASS|FAIL <ms> <left>": a failed lane's time says little.
    const [verdict, ms] = readFileSync(path, "utf8").trim().split(/\s+/);
    if (verdict === "PASS" && Number.isFinite(Number(ms))) {
      lanes[name.slice(0, -".result".length)] = round(Number(ms));
      timed++;
    }
  }
}
for (const file of Object.keys(seconds)) {
  if (!existsSync(join(ROOT, file))) {
    delete seconds[file];
  }
}
const sorted = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const out = {
  about: table.about ?? "",
  seconds: sorted(seconds),
  lanes: sorted(lanes),
};
writeFileSync(TABLE, `${JSON.stringify(out, null, 2)}\n`);
console.log(`tests/lib/test-times.json: ${files} file times and ${timed} lane times from ${dir}`);
