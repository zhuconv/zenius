#!/usr/bin/env node
// One shard of a suite's test files, for test-all's parallel lanes
// (scripts/test-all.sh, "shards"): a long suite such as core or ux runs as
// several lanes, each with a dev Zen of its own and part of the suite's files.
// And the order test-all starts its lanes in.
//
//   node tests/lib/shard.mjs <i>/<n> <file>...   prints shard i's files, one a line
//   node tests/lib/shard.mjs --order <lane>...   prints the lanes, the longest first
//
// Each shard is a run of consecutive files in the order node --test runs
// them: its runner sorts the files it's given, as strings, whatever order
// they came in. Shard 1 holds the first files, shard 2 the next ones, and so
// on. So a shard runs its files in the order a whole run does, with the same
// files between any two of them, and no file sees a state an earlier one
// left that the whole run would have cleared before it. Two splits broke
// that, and ux failed in shards while passing alone and whole: one dealt the
// files out by time alone, which put watch.test.mjs after keptcode.test.mjs
// without sidebar.test.mjs between them; one cut in the shell glob's order,
// which follows the locale, and on the Linux server put sidebarstart.test.mjs
// in the shard before sidebar.test.mjs's, where node runs sidebar first.
// The cuts make the longest shard as short as they can, by each file's
// seconds in tests/lib/test-times.json; a file the table doesn't name yet
// counts as DEFAULT_SECONDS. The same files and the same table always make
// the same shards, on any machine: a failed shard reruns with the same
// files. No shard is empty unless there are more shards than files.
//
// The lanes' order is by their times in the table's "lanes", so that with a
// cap on the lanes at once (ZENIUS_JOBS) the long ones don't start last. A
// lane the table doesn't name yet goes first, in the order given, and a
// lane given as a+b (the SDK's two suites, which share one) takes the sum.
//
// The times are the suites' own measure on the Linux server
// (scripts/lib/test-times.mjs writes them from a test-all run's logs), and a
// stale table only makes the shards less even or the order worse, never
// drops a file or a lane. A table that doesn't parse fails every split
// suite's lane, loudly, and the lanes then start in the order given.
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_SECONDS = 10;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const TIMES_FILE = join(ROOT, "tests", "lib", "test-times.json");

/**
 * A path as the module's own: through any link, such as the Mac's /tmp -> /private/tmp.
 * @param {string} path
 * @returns {string}
 */
const real = path => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/**
 * The table's key for a file: its path from the checkout's root, with "/".
 * @param {string} file
 * @returns {string}
 */
export const timesKey = file => relative(ROOT, real(resolve(file))).split(sep).join("/");

/**
 * Split files into n shards, each a run of consecutive files in the order
 * node --test runs them, with the longest shard as short as the cuts can
 * make it.
 * @param {string[]} given the files, in any order
 * @param {number} n
 * @param {Record<string, number>} times seconds by timesKey
 * @returns {string[][]} n lists, together the files sorted as node sorts them
 */
export function split(given, n, times) {
  // Node's own sort: the default one, by UTF-16 code unit (above).
  const files = [...given].sort();
  const m = files.length;
  if (m <= n) {
    return Array.from({ length: n }, (_, i) => (i < m ? [files[i]] : []));
  }
  const weight = f => {
    const s = times[timesKey(f)];
    return typeof s === "number" && Number.isFinite(s) && s >= 0 ? s : DEFAULT_SECONDS;
  };
  const sum = [0];
  for (const f of files) {
    sum.push(sum[sum.length - 1] + weight(f));
  }
  // best[k][j]: the longest shard's time, at its least, when the first j
  // files make k shards; from[k][j]: where the last of those shards starts.
  // A later start wins only when it's strictly better, so ties always cut
  // the same way.
  const best = Array.from({ length: n + 1 }, () => Array(m + 1).fill(Infinity));
  const from = Array.from({ length: n + 1 }, () => Array(m + 1).fill(0));
  best[0][0] = 0;
  for (let k = 1; k <= n; k++) {
    for (let j = k; j <= m; j++) {
      for (let i = k - 1; i < j; i++) {
        const longest = Math.max(best[k - 1][i], sum[j] - sum[i]);
        if (longest < best[k][j]) {
          best[k][j] = longest;
          from[k][j] = i;
        }
      }
    }
  }
  const shards = [];
  for (let k = n, j = m; k > 0; k--) {
    const i = from[k][j];
    shards.unshift(files.slice(i, j));
    j = i;
  }
  return shards;
}

/**
 * "i/n", 1 <= i <= n: the shard's [i, n], or null.
 * @param {unknown} text
 * @returns {[number, number] | null}
 */
export function parseShard(text) {
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(String(text ?? ""));
  if (!m) {
    return null;
  }
  const i = Number(m[1]);
  const n = Number(m[2]);
  return i <= n ? [i, n] : null;
}

/**
 * The lanes, the longest first by their seconds; a lane with no time first.
 * @param {string[]} lanes
 * @param {Record<string, number>} laneTimes
 */
export function order(lanes, laneTimes) {
  const time = lane => {
    let sum = 0;
    for (const part of lane.split("+")) {
      const s = laneTimes[part];
      if (typeof s !== "number" || !Number.isFinite(s) || s < 0) {
        return Infinity;
      }
      sum += s;
    }
    return sum;
  };
  return lanes
    .map((lane, i) => ({ lane, i, t: time(lane) }))
    .sort((a, b) => (a.t === b.t ? a.i - b.i : b.t - a.t))
    .map(item => item.lane);
}

/**
 * The table: {seconds: by file, lanes: by lane}, each {} where it's missing.
 * @param {string} [file]
 * @returns {{seconds: Record<string, number>, lanes: Record<string, number>}}
 */
export function readTable(file = TIMES_FILE) {
  const table = JSON.parse(readFileSync(file, "utf8"));
  return { seconds: table.seconds ?? {}, lanes: table.lanes ?? {} };
}

// Run as a command, by whatever path: the Mac's /tmp is a link to /private/tmp,
// and the module's own URL is the real path.
if (process.argv[1] && real(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [spec, ...rest] = process.argv.slice(2);
  if (spec === "--order") {
    for (const lane of order(rest, readTable().lanes)) {
      console.log(lane);
    }
  } else {
    const shard = parseShard(spec);
    if (!shard) {
      console.error(`tests/lib/shard.mjs: "${spec ?? ""}" isn't a shard: give i/n, with 1 <= i <= n, then the files`);
      process.exit(2);
    }
    const [i, n] = shard;
    for (const f of split(rest, n, readTable().seconds)[i - 1]) {
      console.log(f);
    }
  }
}
