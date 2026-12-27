// A crash of a test's own dev Zen (scripts/zen-dev.sh), for the tests that
// start it again after one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * An instance's dev Zen, checked before the crash below SIGKILLs it: its
 * command line must name the instance's profile under ~/.zenius-dev. A pid
 * file can be stale and its pid reused by any process, the user's daily Zen
 * included (pids get recycled, on the Mac too). The pid file's pid if it is
 * that Zen, else the one found by the profile's path, as zen-dev.sh's
 * profile_pid finds a Zen that relaunched itself; else a loud error, and no
 * kill.
 *
 * @param {string} instance
 */
function devZenPid(instance) {
  const home = process.env.ZENIUS_DEV_HOME || join(homedir(), ".zenius-dev");
  const profile = join(home, "profiles", instance);
  const commandOf = pid => {
    try {
      return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim();
    } catch {
      return "";
    }
  };
  // Exact arguments, so profile "x" never matches "x-2"; never a content process.
  const names = command => {
    const args = command.split(/\s+/);
    return !args.includes("-contentproc") && args.some((arg, i) => arg === "--profile" && args[i + 1] === profile);
  };
  const recorded = Number(readFileSync(join(home, "run", `${instance}.pid`), "utf8").trim());
  if (Number.isInteger(recorded) && recorded > 1 && names(commandOf(recorded))) {
    return recorded;
  }
  // Every process's command line, which on a busy machine passes
  // execFileSync's 1 MiB default.
  for (const row of execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(row);
    if (m && names(m[2])) {
      return Number(m[1]);
    }
  }
  throw new Error(
    `Not killing pid ${recorded}: the pid file names it, but its command line ` +
      `(${JSON.stringify(commandOf(recorded).slice(0, 200))}) doesn't name the dev profile ${profile}, ` +
      "and no process does. It may be another process, such as the user's own Zen."
  );
}

/**
 * SIGKILL an instance's dev Zen, as a crash ends it, and wait until it's gone.
 *
 * @param {string} instance
 */
export async function killDevZen(instance) {
  const pid = devZenPid(instance);
  process.kill(pid, "SIGKILL");
  for (let alive = true, end = Date.now() + 10000; alive; ) {
    try {
      process.kill(pid, 0);
      assert.ok(Date.now() < end, `Zen (pid ${pid}) still runs 10 s after SIGKILL`);
      await new Promise(resolve => setTimeout(resolve, 50));
    } catch (e) {
      if (e.code !== "ESRCH") {
        throw e;
      }
      alive = false;
    }
  }
}
