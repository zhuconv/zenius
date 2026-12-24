// Two releases of zen(ius) for the tests of its own updates, packed by
// scripts/release.sh as the real ones are: this checkout's, from HEAD, and the
// next series', x.(y+1).0, from a repo with HEAD's files and some changes.
// Nothing here reaches the network, but the bundle's build needs the packages
// that npm ci puts in sdk/node_modules.
//
// The packages hold HEAD's files (git archive), not the working tree's: commit
// a change to the runtime or the scripts before running a test with these.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");

function done(command, args, { cwd = REPO, env = {} } = {}) {
  const { status, stdout, stderr, error } = spawnSync(command, args, { cwd, encoding: "utf8", env: { ...process.env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ...env } });
  assert.equal(status, 0, `${command} ${args[0]}: ${error?.message ?? ""}${stdout}${stderr}`);
}

function packed(repo, version, out) {
  done("bash", [join(repo, "scripts/release.sh"), "--out", out, "--test-build"]);
  return { version, pkg: join(out, `zenius-${version}.tar.gz`), installer: join(out, "install.sh") };
}

/**
 * @param {string} dir  an empty folder of the test's own
 */
export function makeReleases(dir) {
  const old = JSON.parse(readFileSync(join(REPO, "sdk/package.json"), "utf8")).version;
  const next = old.replace(/^(\d+)\.(\d+)\..*$/, (_all, major, minor) => `${major}.${Number(minor) + 1}.0`);
  return { old: packed(REPO, old, join(dir, "old")), next: packed(nextRepo(join(dir, "repo"), old, next), next, join(dir, "next")) };
}

/**
 * A repo with HEAD's files as version `next`. A file of each kind that an
 * install puts somewhere has changed, one is new, and one is gone. Each of its
 * two installers first does what the file does.<its name> in the home says, but
 * for a dry run: a test has it wait there, or fail.
 */
function nextRepo(repo, old, next) {
  const change = (path, to) => {
    const text = readFileSync(join(repo, path), "utf8");
    assert.notEqual(to(text), text, path);
    writeFileSync(join(repo, path), to(text));
  };
  mkdirSync(repo);
  done("bash", ["-c", 'set -o pipefail; git archive HEAD runtime sdk skill scripts LICENSE LICENSES THIRD_PARTY.md | tar -x -C "$1"', "next", repo]);
  change("sdk/package.json", text => text.replace(`"version": "${old}"`, `"version": "${next}"`));
  change("runtime/JS/zenius/modules/util.sys.mjs", text => text.replace(`RUNTIME_VERSION = "${old}"`, `RUNTIME_VERSION = "${next}"`));
  for (const path of ["runtime/JS/zenius.uc.js", "runtime/JS/agent-sidebar.uc.js", "runtime/JS/agent-sidebar/panel.js"]) {
    change(path, text => `${text}// ${next}\n`);
  }
  change("skill/zenius/SKILL.md", text => `${text}\n${next}\n`);
  change("sdk/sandbox/launcher.sh", text => `${text}# ${next}\n`);
  change("runtime/agents/package-lock.json", text => `${text}\n`);
  writeFileSync(join(repo, "runtime/JS/zenius/modules/added.sys.mjs"), `// ${next}\n`);
  rmSync(join(repo, "runtime/JS/agent-sidebar/pencil.svg"));
  const does = 'if [[ " ${*:-} " != *" --dry-run "* && -e $HOME/does.${0##*/} ]]; then . "$HOME/does.${0##*/}"; fi\n';
  for (const name of ["install.sh", "install-cli.sh"]) {
    change(`scripts/${name}`, text => text.replace("set -euo pipefail\n", line => line + does));
  }
  const git = (...args) => done("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], { cwd: repo, env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  git("init", "-q");
  git("add", "-A", "-f");
  git("commit", "-q", "-m", next);
  symlinkSync(join(REPO, "sdk/node_modules"), join(repo, "sdk/node_modules"));
  return repo;
}
