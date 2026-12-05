// test-all stops on a TMPDIR too long for the suites' Unix sockets, before
// it writes anything there, and runs on with one that fits. Each run names
// a suite that doesn't exist, so a test-all that got past the check would
// run nothing, not this suite again.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";

import { REPO_ROOT } from "../lib/targets.mjs";

const run = (tmp, env = {}, root = REPO_ROOT) =>
  spawnSync("bash", [join(root, "scripts/test-all.sh"), "zz-no-such-suite"], {
    env: { ...process.env, ...env, TMPDIR: tmp },
    encoding: "utf8",
    timeout: 60000,
  });

/**
 * test-all's bound on TMPDIR for a checkout with the ux suite, as
 * scripts/test-all.sh counts it: 40 bytes, or fewer where the checkout's
 * suffix (its folder's name without "zenius-") makes a ux shard's self-check
 * socket, 60 bytes plus the suffix below TMPDIR, deeper than input-1's
 * keyring socket at 63.
 * @param {string} root
 * @returns {number}
 */
const bound = root => {
  const suffix = Buffer.byteLength(basename(root).replace(/^zenius-?/, "")) || "main".length;
  return Math.min(40, 108 - 1 - Math.max(63, 60 + suffix));
};
const MOST = bound(REPO_ROOT);
const REFUSED = most =>
  new RegExp(
    `^test-all: TMPDIR is \\d+ bytes long, too long for the tests' Unix sockets \\(108 bytes\\)\\. Use one of at most ${most} bytes, or unset it for /tmp\\.` +
      (most < 40 ? ` This checkout's suffix, "[^"]+", is in a ux shard's socket path: a checkout folder with a shorter name leaves more room\\.` : "") +
      "$",
    "m",
  );

test("a TMPDIR longer than 40 bytes stops test-all with the reason, and nothing is written there", { skip: platform() !== "linux" && "the check is Linux's: the Mac keeps its own temporary folder" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "zt-guard-"));
  try {
    const long = join(dir, "x".repeat(Math.max(1, 41 - dir.length - 1)));
    mkdirSync(long);
    assert.ok(long.length > 40, `${long} is longer than 40 bytes`);
    const r = run(long);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, REFUSED(MOST));
    assert.deepEqual(readdirSync(long), [], "test-all wrote nothing in the TMPDIR it refused");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a TMPDIR of 40 characters but more bytes is refused too: the socket limit counts bytes, in a UTF-8 locale as well", { skip: platform() !== "linux" && "the check is Linux's" }, t => {
  const dir = mkdtempSync(join(tmpdir(), "zt-guard-"));
  try {
    if (dir.length > 38) {
      t.skip(`${dir} is ${dir.length} bytes: no room for a name of two-byte characters within 40 characters`);
      return;
    }
    // Two bytes a character, up to 40 characters in all, which is past 40 bytes.
    const tmp = join(dir, "\u00e9".repeat(39 - dir.length));
    mkdirSync(tmp);
    assert.ok([...tmp].length <= 40 && Buffer.byteLength(tmp) > 40, `${tmp}: at most 40 characters, more than 40 bytes`);
    const r = run(tmp, { LC_ALL: "C.UTF-8" });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, new RegExp(`^test-all: TMPDIR is ${Buffer.byteLength(tmp)} bytes long, `, "m"));
    assert.deepEqual(readdirSync(tmp), [], "test-all wrote nothing in the TMPDIR it refused");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a TMPDIR within the bound passes the check: 40 bytes, or fewer in a checkout with a long folder name", { skip: platform() !== "linux" && "the check is Linux's" }, t => {
  const dir = mkdtempSync(join(tmpdir(), "zt-guard-"));
  try {
    if (Buffer.byteLength(dir) > MOST) {
      // Under test-all, tmpdir() is the suite's own folder, 15 bytes below
      // test-all's TMPDIR: this case runs where that is /tmp or as short.
      t.skip(`${dir} is ${Buffer.byteLength(dir)} bytes, past this checkout's bound of ${MOST}: the base temporary folder is too long to make one that fits`);
      return;
    }
    const r = run(dir);
    assert.doesNotMatch(r.stderr, /too long for the tests' Unix sockets/);
    assert.ok(existsSync(join(dir, "zenius-test-all")), "test-all went on to make its log folder");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a checkout folder with a long name lowers the bound, since a ux shard's socket path holds its suffix", { skip: platform() !== "linux" && "the check is Linux's" }, t => {
  // A checkout of test-all and a ux suite whose folder's name, 24 bytes,
  // puts a ux shard's self-check socket 84 bytes below TMPDIR: at most 23
  // bytes fit, so a TMPDIR of 24 to 40 bytes is refused.
  const parent = mkdtempSync(join(tmpdir(), "zt-guard-"));
  const root = join(parent, "q".repeat(24));
  const base = mkdtempSync(join(tmpdir(), "t"));
  try {
    assert.equal(bound(root), 23);
    if (Buffer.byteLength(base) > 40) {
      t.skip(`${base} is ${Buffer.byteLength(base)} bytes: no room for a TMPDIR of 40 bytes or fewer`);
      return;
    }
    let tmp = base;
    if (Buffer.byteLength(tmp) < 30) {
      tmp = join(base, "x".repeat(30 - Buffer.byteLength(base) - 1));
      mkdirSync(tmp);
    }
    assert.ok(Buffer.byteLength(tmp) > 23 && Buffer.byteLength(tmp) <= 40, `${tmp}: more than 23 bytes, at most 40`);
    mkdirSync(join(root, "scripts"), { recursive: true });
    mkdirSync(join(root, "tests", "ux"), { recursive: true });
    copyFileSync(join(REPO_ROOT, "scripts", "test-all.sh"), join(root, "scripts", "test-all.sh"));
    writeFileSync(join(root, "tests", "ux", "run.sh"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    const r = run(tmp, {}, root);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, REFUSED(23));
    assert.match(r.stderr, /suffix, "q{24}", is in/);
    assert.deepEqual(readdirSync(tmp), [], "test-all wrote nothing in the TMPDIR it refused");
  } finally {
    rmSync(parent, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  }
});
