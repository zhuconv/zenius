// test-all's shards: tests/lib/shard.mjs splits a suite's files by their
// times and orders the lanes, tests/lib/node-test.sh hands a runner its
// shard, and scripts/test-all.sh runs each shard as a lane of its own.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";

import { DEFAULT_SECONDS, order, parseShard, readTable, split, timesKey } from "../lib/shard.mjs";
import { REPO_ROOT } from "../lib/targets.mjs";

const f = name => join(REPO_ROOT, "tests", "zz", name);
const key = name => `tests/zz/${name}`;

test("split cuts the files, sorted as node --test runs them, into runs of consecutive files, the longest run as short as the cuts can make it", () => {
  const files = ["a", "b", "c", "d", "e"].map(n => f(`${n}.test.mjs`));
  const times = { [key("a.test.mjs")]: 5, [key("b.test.mjs")]: 50, [key("c.test.mjs")]: 20, [key("d.test.mjs")]: 30, [key("e.test.mjs")]: 1 };
  const names = shards => shards.map(s => s.map(x => basename(x)));
  // Two shards: a+b (55) and c+d+e (51); every other cut has a longer one.
  assert.deepEqual(names(split(files, 2, times)), [
    ["a.test.mjs", "b.test.mjs"],
    ["c.test.mjs", "d.test.mjs", "e.test.mjs"],
  ]);
  // Three: a (5), b (50), c+d+e (51).
  assert.deepEqual(names(split(files, 3, times)), [["a.test.mjs"], ["b.test.mjs"], ["c.test.mjs", "d.test.mjs", "e.test.mjs"]]);
  for (const n of [1, 2, 3, 4, 5]) {
    const shards = split(files, n, times);
    assert.equal(shards.length, n);
    assert.deepEqual(shards.flat(), files, `${n} shards are the files, in their order`);
    assert.ok(shards.every(s => s.length > 0), `${n} shards, none empty`);
    assert.deepEqual(split(files, n, times), shards, "the same files and table make the same shards");
    // A shell glob's order follows the locale; node's run doesn't.
    for (const given of [[...files].reverse(), [files[2], files[0], files[4], files[1], files[3]]]) {
      assert.deepEqual(split(given, n, times), shards, `${n} shards: the files in any order make the same shards`);
    }
  }
  assert.deepEqual(split(files, 1, times), [files], "one shard is the suite");
});

test("node --test runs the files it's given sorted, as split cuts them, whatever order they came in", () => {
  const dir = mkdtempSync(join(tmpdir(), "zt-order-"));
  try {
    // Names a locale's sort puts the other way: sidebarstart before sidebar.
    const names = ["sidebarstart", "sidebar", "panellayout", "panel", "B"];
    for (const name of names) {
      writeFileSync(join(dir, `${name}.test.mjs`), `import test from "node:test";\ntest(${JSON.stringify(name)}, () => {});\n`);
    }
    const given = names.map(name => join(dir, `${name}.test.mjs`));
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ["--test", "--test-concurrency=1", "--test-reporter=tap", ...given], { cwd: dir, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const ran = [...r.stdout.matchAll(/^ok \d+ - (\S+)$/gm)].map(m => m[1]);
    assert.deepEqual(ran, ["B", "panel", "panellayout", "sidebar", "sidebarstart"]);
    assert.deepEqual(split(given, 1, {})[0].map(x => basename(x, ".test.mjs")), ran, "split's order is node's");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file the table doesn't name counts as DEFAULT_SECONDS, files of no time still fill every shard, and more shards than files leaves the last ones empty", () => {
  // In node's order: a new file the table doesn't name, an old one, a big one.
  const [fresh, old, big] = ["a-new", "b-old", "c-big"].map(n => f(`${n}.test.mjs`));
  const files = [fresh, old, big];
  // new (DEFAULT_SECONDS) and old (1) against big (DEFAULT_SECONDS + 2).
  assert.deepEqual(split(files, 2, { [key("b-old.test.mjs")]: 1, [key("c-big.test.mjs")]: DEFAULT_SECONDS + 2 }), [[fresh, old], [big]]);
  const zero = Object.fromEntries(["a-new", "b-old", "c-big"].map(n => [key(`${n}.test.mjs`), 0]));
  assert.deepEqual(split(files, 3, zero), [[fresh], [old], [big]]);
  assert.deepEqual(split(files.slice(0, 2), 3, {}), [[fresh], [old], []]);
  // A broken entry counts as unknown, not as nothing: old ("slow") and big
  // (-1) weigh DEFAULT_SECONDS each, as new does.
  assert.deepEqual(split(files, 2, { [key("b-old.test.mjs")]: "slow", [key("c-big.test.mjs")]: -1 }), [[fresh], [old, big]]);
});

test("parseShard takes i/n with 1 <= i <= n, and nothing else", () => {
  assert.deepEqual(parseShard("2/3"), [2, 3]);
  assert.deepEqual(parseShard("1/1"), [1, 1]);
  for (const bad of ["0/3", "4/3", "2", "2/", "/3", "a/b", "2/3/4", " 2/3", "", undefined, "02/3"]) {
    assert.equal(parseShard(bad), null, String(bad));
  }
});

test("order starts the longest lanes first, an untimed lane before them all, and a+b as the sum", () => {
  const lanes = { core: 300, e2e: 160, "sdk-unit": 97, "sdk-it": 126, smoke: 7 };
  assert.deepEqual(order(["smoke", "e2e", "sdk-unit+sdk-it", "core", "ux-1", "ux-2"], lanes), ["ux-1", "ux-2", "core", "sdk-unit+sdk-it", "e2e", "smoke"]);
  assert.deepEqual(order(["sdk-unit+new"], lanes), ["sdk-unit+new"], "a part with no time makes the lane untimed");
});

test("the committed table is one that shard.mjs reads: seconds by file under tests/, and by lane", () => {
  const { seconds, lanes } = readTable();
  assert.ok(Object.keys(seconds).length > 0);
  for (const [file, s] of Object.entries(seconds)) {
    assert.match(file, /^tests\/[^/]+\/[^/]+\.test\.mjs$/, file);
    assert.ok(typeof s === "number" && s >= 0, `${file}: ${s}`);
  }
  for (const [lane, s] of Object.entries(lanes)) {
    assert.ok(typeof s === "number" && s >= 0, `${lane}: ${s}`);
  }
  assert.equal(timesKey(join(REPO_ROOT, "tests", "core", "pages.test.mjs")), "tests/core/pages.test.mjs");
});

test("the command line prints one shard's files, or the lanes in order, and refuses a shard that isn't i/n", () => {
  const files = ["tests/core/pages.test.mjs", "tests/core/restart-tasks.test.mjs", "tests/core/install.test.mjs"].map(p => join(REPO_ROOT, p));
  const run = (...args) => spawnSync(process.execPath, [join(REPO_ROOT, "tests", "lib", "shard.mjs"), ...args], { encoding: "utf8" });
  const all = [1, 2, 3].map(i => run(`${i}/3`, ...files));
  for (const r of all) {
    assert.equal(r.status, 0, r.stderr);
  }
  assert.deepEqual(all.flatMap(r => r.stdout.split("\n").filter(Boolean)).sort(), [...files].sort());
  const bad = run("4/3", ...files);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /"4\/3" isn't a shard/);
  const ordered = run("--order", "parse", "e2e");
  assert.equal(ordered.status, 0, ordered.stderr);
  assert.deepEqual(ordered.stdout.split("\n").filter(Boolean), ["e2e", "parse"]);
});

test("the split suites' runners, and the stand-in below, take their shard of their own files only: files named on the command line run as named", () => {
  /** The code line before the runner's one shard_pick: what it splits. */
  const splits = (name, text) => {
    const lines = text.split("\n");
    const at = lines.flatMap((line, i) => (/^\s*shard_pick\b/.test(line) ? [i] : []));
    assert.equal(at.length, 1, `${name} calls shard_pick once`);
    return lines
      .slice(0, at[0])
      .filter(line => line.trim() && !line.trim().startsWith("#"))
      .at(-1)
      .trim();
  };
  for (const suite of ["core", "ux", "input", "observe"]) {
    const name = `tests/${suite}/run.sh`;
    assert.equal(splits(name, readFileSync(join(REPO_ROOT, name), "utf8")), `files=("$ROOT"/tests/${suite}/*.test.mjs)`, name);
  }
  assert.equal(splits("RUNNER", RUNNER), 'files=("$ROOT"/tests/zs/*.test.mjs)', "the stand-in does as they do");
});

// A suite's test file that notes, in $ZT_SEEN, which shard ran it.
const SEEN_FILE = name => `import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
test("${name}", () => {
  writeFileSync(join(process.env.ZT_SEEN, "${name}." + (process.env.ZENIUS_SHARD ?? "whole").replace("/", "of")), "");
});
`;
// The suite's runner, as tests/core/run.sh picks its shard: from its own
// files only, never from files named on its command line.
const RUNNER = `#!/usr/bin/env bash
set -euo pipefail
ROOT=$(cd "$(dirname "\${BASH_SOURCE[0]}")/../.." && pwd)
. "$ROOT/tests/lib/node-test.sh"
if (($#)); then
  files=("$@")
else
  files=("$ROOT"/tests/zs/*.test.mjs)
  shard_pick || exit 2
fi
if ((\${#files[@]} == 0)); then
  echo "tests/zs: shard $ZENIUS_SHARD has no files"
  exit 0
fi
node_test_reporters
if shard_first; then s=\${ZENIUS_SHARD:-whole}; touch "$ZT_SEEN/first.\${s/\\//of}"; fi
exec node --test \${REPORTERS[@]+"\${REPORTERS[@]}"} --test-concurrency=1 "\${files[@]}"
`;

test("test-all runs a split suite as a lane per shard, each with its own files and times, reruns one shard by its name, and keeps a serial run whole", t => {
  const tree = mkdtempSync(join(tmpdir(), "zt-sh-"));
  const suffix = basename(tree).replace(/^zenius-?/, "").toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  // test-all's TMPDIR, which on Linux must fit in 40 bytes: a short name.
  const tmp = mkdtempSync(join(tmpdir(), "s"));
  try {
    if (platform() === "linux" && Buffer.byteLength(tmp) > 40) {
      t.skip(`${tmp} is ${Buffer.byteLength(tmp)} bytes, longer than test-all's TMPDIR may be`);
      return;
    }
    for (const dir of ["scripts/lib", "tests/lib", "tests/zs", "tests/zw"]) {
      mkdirSync(join(tree, dir), { recursive: true });
    }
    for (const file of [
      "scripts/test-all.sh",
      "scripts/lib/test-all-failures.mjs",
      "tests/lib/scratch-home.sh",
      "tests/lib/scratch-home.mjs",
      "tests/lib/node-test.sh",
      "tests/lib/shard.mjs",
      "tests/lib/file-times.mjs",
    ]) {
      copyFileSync(join(REPO_ROOT, file), join(tree, file));
    }
    // a, the longest, alone in shard 1; b and c in shard 2.
    writeFileSync(
      join(tree, "tests", "lib", "test-times.json"),
      JSON.stringify({ seconds: { "tests/zs/a.test.mjs": 30, "tests/zs/b.test.mjs": 20, "tests/zs/c.test.mjs": 15 }, lanes: {} })
    );
    for (const name of ["a", "b", "c"]) {
      writeFileSync(join(tree, "tests", "zs", `${name}.test.mjs`), SEEN_FILE(name));
    }
    writeFileSync(join(tree, "tests", "zs", "run.sh"), RUNNER);
    chmodSync(join(tree, "tests", "zs", "run.sh"), 0o755);
    // zw, a suite whose runner takes no shard, and a smoke script, for a whole run.
    for (const script of ["tests/zw/run.sh", "scripts/test-smoke.sh"]) {
      writeFileSync(join(tree, script), "#!/bin/bash\nexit 0\n");
      chmodSync(join(tree, script), 0o755);
    }
    const seen = join(tmp, "seen");
    const logs = join(tmp, "zenius-test-all", suffix);
    const testAll = (args, env) => {
      rmSync(seen, { recursive: true, force: true });
      mkdirSync(seen);
      // A caller's own ZENIUS_SHARD (9/9) must never reach a lane. And no
      // NODE_TEST_CONTEXT: this file's would make the suite's node --test
      // report to this run instead of running its files.
      const all = { ...process.env, TMPDIR: tmp, ZT_SEEN: seen, ZENIUS_SERIAL: undefined, ZENIUS_JOBS: undefined, ZENIUS_SHARD: "9/9", ...env };
      delete all.NODE_TEST_CONTEXT;
      for (const [name, value] of Object.entries(all)) {
        if (value === undefined) {
          delete all[name];
        }
      }
      const r = spawnSync("bash", [join(tree, "scripts", "test-all.sh"), ...args], { env: all, encoding: "utf8", timeout: 120000 });
      return { ...r, report: `${r.stdout}\n${r.stderr}`, seen: readdirSync(seen).sort() };
    };

    // In parallel lanes, at most two at once: zs-1 and zs-2.
    let r = testAll(["zs"], { ZENIUS_SHARDS: "zs:2", ZENIUS_JOBS: "2" });
    assert.equal(r.status, 0, r.report);
    assert.match(r.stdout, /^PASS zs-1 \(/m, r.report);
    assert.match(r.stdout, /^PASS zs-2 \(/m, r.report);
    assert.match(r.stdout, /^test-all: ok \(parallel, at most 2 at once, /m, r.report);
    // Only shard 1 runs the whole-run extras (shard_first).
    assert.deepEqual(r.seen, ["a.1of2", "b.2of2", "c.2of2", "first.1of2"], r.report);
    const times = lane => readFileSync(join(logs, `${lane}.times`), "utf8").trim().split("\n").map(l => JSON.parse(l).file).sort();
    assert.deepEqual(times("zs-1"), ["tests/zs/a.test.mjs"]);
    assert.deepEqual(times("zs-2"), ["tests/zs/b.test.mjs", "tests/zs/c.test.mjs"]);

    // One shard by its name: the same files as in the whole run.
    r = testAll(["zs-2"], { ZENIUS_SHARDS: "zs:2" });
    assert.equal(r.status, 0, r.report);
    assert.doesNotMatch(r.stdout, /zs-1/, r.report);
    assert.deepEqual(r.seen, ["b.2of2", "c.2of2"], r.report);

    // A shard that doesn't exist stops the run before anything runs.
    r = testAll(["zs-3"], { ZENIUS_SHARDS: "zs:2" });
    assert.equal(r.status, 1, r.report);
    assert.match(r.stderr, /^test-all: no suite or shard named zs-3 here /m, r.report);
    assert.deepEqual(r.seen, [], r.report);

    // A serial run keeps the suite whole, in one lane, whatever the cap.
    r = testAll(["zs"], { ZENIUS_SHARDS: "zs:2", ZENIUS_SERIAL: "1", ZENIUS_JOBS: "4" });
    assert.equal(r.status, 0, r.report);
    assert.match(r.stdout, /^PASS zs \(/m, r.report);
    assert.match(r.stdout, /^test-all: ok \(serial, \d+ s\)$/m, r.report);
    assert.deepEqual(r.seen, ["a.whole", "b.whole", "c.whole", "first.whole"], r.report);
    assert.ok(existsSync(join(logs, "zs.times")), "the whole suite's times too");

    // A whole run starts the times afresh: the serial run's zs.times goes.
    r = testAll([], { ZENIUS_SHARDS: "zs:2", ZENIUS_JOBS: "2", ZENIUS_SKIP_SDK: "1" });
    assert.equal(r.status, 0, r.report);
    assert.match(r.stdout, /^PASS zw \(/m, r.report);
    assert.ok(!existsSync(join(logs, "zs.times")), "an earlier run's times are gone");
    assert.deepEqual(times("zs-2"), ["tests/zs/b.test.mjs", "tests/zs/c.test.mjs"]);

    // Only a suite whose runner takes a shard can be split.
    r = testAll(["zs"], { ZENIUS_SHARDS: "zs:2 zw:2" });
    assert.equal(r.status, 1, r.report);
    assert.match(r.stderr, /ZENIUS_SHARDS splits zw, whose runner takes no shard/, r.report);
    assert.deepEqual(r.seen, [], r.report);
    // smoke's runner is scripts/test-smoke.sh, with no tests/smoke/run.sh.
    r = testAll(["zs"], { ZENIUS_SHARDS: "smoke:2" });
    assert.equal(r.status, 1, r.report);
    assert.match(r.stderr, /ZENIUS_SHARDS splits smoke, whose runner takes no shard/, r.report);
    assert.deepEqual(r.seen, [], r.report);

    // A bad list or cap stops it with the reason.
    r = testAll(["zs"], { ZENIUS_SHARDS: "zs:two" });
    assert.equal(r.status, 1, r.report);
    assert.match(r.stderr, /"zs:two" in ZENIUS_SHARDS isn't <suite>:<number of shards>/, r.report);
    r = testAll(["zs"], { ZENIUS_JOBS: "0" });
    assert.equal(r.status, 1, r.report);
    assert.match(r.stderr, /ZENIUS_JOBS is "0"/, r.report);

    // The runner itself, as a developer runs it: files named on its command
    // line run as named, whatever ZENIUS_SHARD a shell left; with none named,
    // it runs its shard of the suite's own files.
    const runner = (args, shard) => {
      rmSync(seen, { recursive: true, force: true });
      mkdirSync(seen);
      const env = { ...process.env, TMPDIR: tmp, ZT_SEEN: seen, ZENIUS_SHARD: shard };
      delete env.NODE_TEST_CONTEXT;
      const run = spawnSync("bash", [join(tree, "tests", "zs", "run.sh"), ...args], { env, encoding: "utf8", timeout: 60000 });
      return { ...run, report: `${run.stdout}\n${run.stderr}`, seen: readdirSync(seen).sort() };
    };
    r = runner([join(tree, "tests", "zs", "a.test.mjs")], "2/2");
    assert.equal(r.status, 0, r.report);
    assert.deepEqual(r.seen, ["a.2of2"], `a file named runs, though shard 2 of the suite's own is b and c: ${r.report}`);
    r = runner([], "2/2");
    assert.equal(r.status, 0, r.report);
    assert.deepEqual(r.seen, ["b.2of2", "c.2of2"], r.report);
  } finally {
    rmSync(tree, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
});
