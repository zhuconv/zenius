// scripts/lib/test-times.mjs, which refreshes tests/lib/test-times.json
// from a test-all run's logs. It writes the table of the checkout it sits
// in, so these tests run a copy of it, in a tree of their own, with a log
// folder of their own.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { REPO_ROOT } from "../lib/targets.mjs";

/**
 * A tree with a copy of the script, the test files named, and the table
 * given (none for null); `fn` gets the tree and a log folder in it.
 * @param {string[]} files paths from the tree's root
 * @param {object | null} table
 * @param {(tree: string, logs: string) => void} fn
 */
function inTree(files, table, fn) {
  const tree = mkdtempSync(join(tmpdir(), "zt-times-"));
  try {
    for (const dir of ["scripts/lib", "tests/lib", "logs"]) {
      mkdirSync(join(tree, dir), { recursive: true });
    }
    copyFileSync(join(REPO_ROOT, "scripts", "lib", "test-times.mjs"), join(tree, "scripts", "lib", "test-times.mjs"));
    for (const file of files) {
      mkdirSync(join(tree, file, ".."), { recursive: true });
      writeFileSync(join(tree, file), "");
    }
    if (table) {
      writeFileSync(join(tree, "tests", "lib", "test-times.json"), `${JSON.stringify(table, null, 2)}\n`);
    }
    fn(tree, join(tree, "logs"));
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}
/** The copy's run on a log folder: its exit, its output, and the table it left. */
function refresh(tree, logs) {
  const r = spawnSync(process.execPath, [join(tree, "scripts", "lib", "test-times.mjs"), logs], { encoding: "utf8" });
  let text = null;
  try {
    text = readFileSync(join(tree, "tests", "lib", "test-times.json"), "utf8");
  } catch {}
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, text };
}
/** A lane's .times file: a JSON line for each file (tests/lib/file-times.mjs). */
const timesLines = times => times.map(([file, ms]) => `${JSON.stringify({ file, ms })}\n`).join("");

test("a run's times go into the table: each file's and each lane's, in seconds to a tenth, from the lanes that passed; the rest keep theirs", () => {
  const files = ["tests/zs/a.test.mjs", "tests/zs/b.test.mjs", "tests/zs/c.test.mjs", "tests/zs/d.test.mjs"];
  const table = {
    about: "The table's own words, kept.",
    seconds: { "tests/zs/a.test.mjs": 1, "tests/zs/c.test.mjs": 3, "tests/zs/d.test.mjs": 4 },
    lanes: { "zs-1": 10, "zs-2": 20, smoke: 5 },
  };
  inTree(files, table, (tree, logs) => {
    // zs-1 passed: a (old) and b (new to the table).
    writeFileSync(join(logs, "zs-1.times"), timesLines([["tests/zs/a.test.mjs", 12340], ["tests/zs/b.test.mjs", 50]]));
    writeFileSync(join(logs, "zs-1.result"), "PASS 61250 0\n");
    // zs-2 failed: neither c's time nor the lane's counts.
    writeFileSync(join(logs, "zs-2.times"), timesLines([["tests/zs/c.test.mjs", 99000]]));
    writeFileSync(join(logs, "zs-2.result"), "FAIL 70000 0\n");
    // A suite run whole, which writes no .times: its lane's time alone.
    writeFileSync(join(logs, "unit.result"), "PASS 6240 0\n");
    // What else a log folder holds: the lanes' logs, an earlier failed run's.
    writeFileSync(join(logs, "zs-1.log"), "ok\n");
    writeFileSync(join(logs, "zs-2.log.failed"), "not ok\n");
    const r = refresh(tree, logs);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `tests/lib/test-times.json: 2 file times and 2 lane times from ${logs}\n`);
    assert.deepEqual(JSON.parse(r.text), {
      about: "The table's own words, kept.",
      seconds: { "tests/zs/a.test.mjs": 12.3, "tests/zs/b.test.mjs": 0.1, "tests/zs/c.test.mjs": 3, "tests/zs/d.test.mjs": 4 },
      lanes: { smoke: 5, unit: 6.2, "zs-1": 61.3, "zs-2": 20 },
    });
    // Its form: sorted keys, two spaces, one object, a newline at the end.
    assert.equal(r.text, `${JSON.stringify(JSON.parse(r.text), null, 2)}\n`);
    assert.deepEqual(Object.keys(JSON.parse(r.text).lanes), ["smoke", "unit", "zs-1", "zs-2"]);
  });
});

test("a file gone from the checkout drops out of the table, and a table that isn't there yet is made", () => {
  inTree(["tests/zs/a.test.mjs"], { seconds: { "tests/zs/a.test.mjs": 2, "tests/zs/gone.test.mjs": 9 }, lanes: {} }, (tree, logs) => {
    const r = refresh(tree, logs);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `tests/lib/test-times.json: 0 file times and 0 lane times from ${logs}\n`);
    assert.deepEqual(JSON.parse(r.text), { about: "", seconds: { "tests/zs/a.test.mjs": 2 }, lanes: {} });
  });
  inTree(["tests/zs/a.test.mjs"], null, (tree, logs) => {
    writeFileSync(join(logs, "zs-1.times"), timesLines([["tests/zs/a.test.mjs", 2049]]));
    writeFileSync(join(logs, "zs-1.result"), "PASS 3000 0\n");
    const r = refresh(tree, logs);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.text), { about: "", seconds: { "tests/zs/a.test.mjs": 2 }, lanes: { "zs-1": 3 } });
  });
});

test("with no log folder, or one that isn't there, it says how to run it and leaves the table alone", () => {
  const table = { about: "", seconds: { "tests/zs/a.test.mjs": 2 }, lanes: {} };
  inTree(["tests/zs/a.test.mjs"], table, tree => {
    const before = readFileSync(join(tree, "tests", "lib", "test-times.json"), "utf8");
    for (const args of [[], [join(tree, "no-such-folder")]]) {
      const r = spawnSync(process.execPath, [join(tree, "scripts", "lib", "test-times.mjs"), ...args], { encoding: "utf8" });
      assert.equal(r.status, 2, `${args}: ${r.stderr}`);
      assert.match(r.stderr, /^usage: node scripts\/lib\/test-times\.mjs <test-all's log folder>$/m);
      assert.equal(readFileSync(join(tree, "tests", "lib", "test-times.json"), "utf8"), before);
    }
  });
});
