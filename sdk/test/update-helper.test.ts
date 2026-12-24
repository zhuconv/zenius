// scripts/update-helper.sh, with which zenius installs a release by itself once
// Zen has quit. It runs here as Zen's quit starts it (updaterun.sys.mjs): with a
// job, in Zen's environment, beside a Zen that's about to end. Each case has a
// fake machine of its own (release-lib.ts), where the old release was installed
// by hand, and what the script leaves there is compared with the new release's
// install by hand, or with what was there before.
//
// scripts/release.sh packs both releases (tests/lib/next-release.mjs), from
// HEAD's files: commit a change to the scripts before running this. Nothing
// reaches the network: npm is a stand-in, and so are Zen and curl, which only
// fails.
//
// ZENIUS_EVERY_CUT=1 cuts an install and a put-back off before each command
// that changes the disk, and not before some of them. That takes minutes.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { before, describe, it, type TestContext } from "node:test";
import { makeCuts } from "../../tests/lib/cuts.mjs";
import { makeReleases, type Release } from "../../tests/lib/next-release.mjs";
import { guardHome } from "../../tests/lib/scratch-home.mjs";
import { startUnreaped, writeLatePs } from "../../tests/lib/unreaped.mjs";
import { BOOT, gone, jobOf, makeRun, RECORDS, recordText, RUNS, theRun } from "../../tests/lib/update-runs.mjs";
import { installed, MAC, machine, PATH, REPO, run, runBeside, scratch, sha256, tree, until, type Machine } from "./release-lib.ts";

const EVERY = process.env.ZENIUS_EVERY_CUT === "1";
type Env = Record<string, string>;

/** The release that's installed, and the next series', which zenius offers by itself. */
let old: Release;
let next: Release;
let NEW = "";
/** The new release's script, as its package has it. */
let helper = "";
before(() => {
  ({ old, next } = makeReleases(scratch("zenius-update-assets-")));
  NEW = next.version;
  helper = run("tar", ["-xOzf", next.pkg, `zenius-${NEW}/scripts/update-helper.sh`]).out;
});

/** Lines of shell that hold a program there until the test lets it go on, for a minute at most. */
const hold = (name: string) => `: >"$HOME/${name}.at"; i=0; while [ ! -e "$HOME/${name}.go" ] && [ "$i" -lt 1200 ]; do i=$((i + 1)); /bin/sleep 0.05; done\n`;
/** The same for sync's stand-in, once the update is about to change something. */
const HOLD_INSTALL = `if [[ $step == installing ]]; then ${hold("sync")}fi\n`;
const isHeld = (m: Machine, name: string) => until(() => existsSync(join(m.home, `${name}.at`)), `it doesn't come to where ${name} waits`);
const letGo = (m: Machine, name: string) => writeFileSync(join(m.home, `${name}.go`), "");
/** What a stand-in or one of the new release's installers does from now on: npm's is npm.does, theirs does.<name>. "" is nothing more than usual. */
function does(m: Machine, name: string, lines: string) {
  for (const file of [`${name}.at`, `${name}.go`]) rmSync(join(m.home, file), { force: true });
  writeFileSync(name === "npm" ? m.npmDoes : join(m.home, `does.${name}`), lines);
}

/** Variables of the user's session, and those that Gecko adds to a Zen's own environment. */
const SESSION = { DISPLAY: ":77", XDG_CURRENT_DESKTOP: "it's a test" };
const GECKO = [
  "MOZ_APP_SILENT_START",
  "MOZ_ASSUME_USER_NS",
  "MOZ_LAUNCHED_CHILD",
  "NO_AT_BRIDGE",
  "SELECTABLE_PROFILE_RESET_PATH",
  "SELECTABLE_PROFILE_RESET_STORE_ID",
  "XRE_BINARY_PATH",
  "XRE_PROFILE_LOCAL_PATH",
  "XRE_PROFILE_PATH",
  "XRE_RESTARTED_BY_PROFILE_MANAGER",
  "XRE_START_OFFLINE",
  "XUL_APP_FILE",
  "__GL_ALLOW_FXAA_USAGE",
  "mesa_glthread",
];

type Options = {
  user?: string;
  app?: boolean;
  /** What the first install's environment has besides. */
  folders?: (home: string) => Env;
  /** Its choices. */
  args?: string[];
  /** Done before it. */
  first?: (m: Machine, node: string) => void;
};
/**
 * A machine where the old release was installed by hand, with this Node, and
 * the new one was downloaded since, as zenius does it. The user's agents have
 * learned something of a site. Zen's PATH has no Node.
 */
async function updatable({ folders = () => ({}), args = [], first = () => {}, ...options }: Options = {}) {
  const m = machine(() => old.installer, options);
  const zhome = join(m.home, ".zenius");
  const node = join(m.home, "it's node/bin");
  mkdirSync(node, { recursive: true });
  symlinkSync(process.execPath, join(node, "node"));
  symlinkSync(join(m.home, "fake-bin/npm"), join(node, "npm"));
  const own = join(m.home, "zen-bin");
  mkdirSync(own);
  const standIn = (name: string, ...lines: string[]) => writeFileSync(join(own, name), ["#!/bin/bash", ...lines, ""].join("\n"), { mode: 0o755 });
  standIn("curl", 'echo "$*" >>"$HOME/curl.log"', "exit 7");
  // It notes how far the last update's journal is, and leaves this computer's disks alone.
  standIn("sync", `step=$(tail -n 20 "$HOME"/.zenius/update/run-*/journal | sed -n 's/^step=//p' | tail -n 1)`, 'echo "$step" >>"$HOME/sync.log"', 'if [[ -e $HOME/does.sync ]]; then . "$HOME/does.sync"; fi');
  if (MAC) standIn("open", 'echo "$*" >>"$HOME/open.log"', '[[ $1 == -n ]] || exit 1', "app=$2", "shift 2", 'if [[ ${1:-} == --args ]]; then shift; fi', '"$app/Contents/MacOS/zen" ${1+"$@"} </dev/null >/dev/null 2>&1 &');
  first(m, node);

  const env: Env = { PATH: `${node}:${PATH}`, ...folders(m.home) };
  const byHand = (release: Release, more: string[] = []) => m.installs(more, { ...env, ZENIUS_RELEASE_URL: release.pkg }, release.installer);
  const made = await byHand(old, args);
  assert.equal(made.code, options.app === false ? 3 : 0, made.out);
  const learning = join(env.ZENIUS_CLI_DIR ?? join(zhome, "cli"), "skill/zenius/learnings/my-site");
  mkdirSync(learning, { recursive: true });
  writeFileSync(join(learning, "manifest.json"), '{ "mine": true }\n');
  const files = join(zhome, "update", `${NEW}-0123abcd`);
  mkdirSync(files, { recursive: true, mode: 0o700 });
  copyFileSync(next.pkg, join(files, basename(next.pkg)));
  copyFileSync(next.installer, join(files, "install.sh"));
  return { ...m, zhome, node, files, byHand, path: `${own}:/usr/bin:/bin`, lock: join(zhome, "install.lock") };
}
type Updatable = Awaited<ReturnType<typeof updatable>>;

let handmade: Promise<ReturnType<typeof installed>> | undefined;
/** What the new release's install by hand leaves on such a machine. */
const handInstalled = (options?: Options) => {
  const make = async () => {
    const m = await updatable(options);
    const made = await m.byHand(next);
    assert.equal(made.code, 0, made.out);
    return installed(m);
  };
  return options ? make() : (handmade ??= make());
};

const read = (file: string): Record<string, string> => Object.fromEntries(readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => [line.split("=", 1)[0], line.slice(line.indexOf("=") + 1)]));

/** The script's own limits, in seconds. These cases don't wait that long, so theirs are shorter. */
const LIMITS = { ZEN_S: 180, AGAIN_S: 10, CLICK_S: 180, QUIET_S: 600, BUSY_S: 900 };
const SHORT = { ZEN_S: 30, AGAIN_S: 1, CLICK_S: 60, QUIET_S: 60, BUSY_S: 60 };
const limited = (limits: Partial<typeof LIMITS>) =>
  Object.entries({ ...SHORT, ...limits }).reduce((script, [name, s]) => {
    const line = new RegExp(`(^| )${name}=\\d+(?= |$)`, "m");
    assert.match(script, line);
    return script.replace(line, `$1${name}=${s}`);
  }, helper);

/** `end`: what the path of zenius's home has at its end in the job. `script`: what makes another script of the release's own. */
type How = { reopen?: boolean; defaultProfile?: boolean; limits?: Partial<typeof LIMITS>; env?: Env; end?: string; script?: (text: string) => string };
let runs = 0;
/** An update that Zen's quit starts, as start() in updaterun.sys.mjs leaves one: a folder with its job and the release's script, and which process that is. */
function update(m: Updatable, zen: number, { reopen = true, defaultProfile = false, limits = {}, end = "", script: change = (text) => text }: How = {}) {
  const run = `run-${(++runs).toString(16).padStart(8, "0")}`;
  const at = join(m.zhome, "update", run);
  const script = change(limited(limits));
  const { binDir, cliDir, skillDirs } = JSON.parse(readFileSync(join(m.zhome, "install.json"), "utf8")) as Env;
  mkdirSync(at, { mode: 0o700 });
  const job = {
    ...jobOf(NEW),
    run,
    reopen: reopen ? "yes" : "no",
    click: reopen ? "click-0123abcd" : null,
    script_sha256: createHash("sha256").update(script).digest("hex"),
    package: join(m.files, basename(next.pkg)),
    package_sha256: sha256(next.pkg),
    installer: join(m.files, "install.sh"),
    installer_sha256: sha256(next.installer),
    home: m.zhome + end,
    node: m.node,
    bin_dir: binDir,
    cli_dir: cliDir,
    skill_dirs: skillDirs,
    pid: zen,
    boot: BOOT,
    profile: m.profile,
    default_profile: defaultProfile ? "yes" : "no",
    ...(MAC ? { app: m.app, bin: null } : { bin: m.bin }),
  };
  writeFileSync(join(at, "job"), recordText(job), { mode: 0o600 });
  writeFileSync(join(at, "update-helper.sh"), script, { mode: 0o600 });
  const has = (name: string) => existsSync(join(at, name));
  return {
    run,
    at,
    has,
    /** A record of its script's: "journal" or "result". */
    read: (name: string) => (has(name) ? read(join(at, name)) : {}),
    log: () => (has("log") ? readFileSync(join(at, "log"), "utf8") : "(it has no log)"),
    /** Starts its script, with nothing in its environment but Zen's and `env`. `code` is null when it was killed. */
    start(args: string[] = [], env: Env = {}) {
      guardHome({ HOME: m.home, ZENIUS_HOME: m.zhome }, "an update's script");
      const zens = { HOME: m.home, PATH: m.path, TMPDIR: tmpdir(), ZENIUS_APP_BIN: m.bin, ...SESSION, ...Object.fromEntries(GECKO.map((name) => [name, "1"])), ...env };
      const started = (pid: number) => has("started") || writeFileSync(join(at, "started"), recordText({ pid, boot: BOOT }), { mode: 0o600 });
      return runBeside("/usr/bin/env", ["-i", ...Object.entries(zens).map(([name, value]) => `${name}=${value}`), "/bin/bash", join(at, "update-helper.sh"), join(at, "job"), ...args], {}, "/", started);
    },
  };
}
type Update = ReturnType<typeof update>;

/**
 * Zen runs, and quits: the update's script starts, and Zen ends, unless it
 * `stays`. Then `during` does what else happens meanwhile.
 *
 * @returns the update once its script has ended, with the arguments of each Zen that was opened since
 */
async function quits(m: Updatable, how: How & { stays?: boolean } = {}, during: (u: Update) => unknown = () => {}) {
  const zen = m.zen.hasProfile() ? (m.zen.starts().at(-1)?.pid as number) : await m.zen.open();
  const before = m.zen.starts().length;
  const u = update(m, zen, how);
  const ending = u.start([], how.env);
  if (!how.stays) await m.zen.end();
  await during(u);
  const { code, out } = await ending;
  assert.equal(out, "", "all that it prints is in its log");
  const opened = m.zen.starts().slice(before).map(({ args }) => args);
  return { ...u, code, opened };
}
/** That script with a fault of a later release's in it, right before its line `at`: a name that nothing sets. */
const broken = (text: string, at: string) => {
  const parts = text.split(`\n${at}`);
  assert.equal(parts.length, 2, at);
  return parts.join(`\n  : "$never_set"\n${at}`);
};
/** Which it met, as its log says. */
const NEVER_SET = /never_set: unbound variable$/m;
/** How the script opens Zen: with this profile, by its name. */
const again = (m: Machine) => (MAC ? `-foreground --profile ${m.profile}` : `--profile ${m.profile}`);

/** The outcome of an install that went in, and all that a put-back ends with, which the user asked for: as zenius 0.3.1 reads them in the records of each later release's script (RECORDS). */
const [INSTALLED] = RECORDS.outcomes;
const PUT_BACK = RECORDS.putBack.flatMap((line) => line.match(/^(?:outcome|fault|reason)=(.*)$/)?.[1] ?? []).join(" ");

/**
 * This record has the lines that zenius 0.3.1 reads in it, for each later
 * release too (RECORDS). An install that went in has no fault, and a reason
 * only where that says more.
 */
function assertLines(u: Update, record: string, lines: string[]) {
  const name = (line: string) => line.split("=", 1)[0];
  const its = readFileSync(join(u.at, record), "utf8").split("\n").slice(0, -1);
  const isIn = its.includes(`outcome=${INSTALLED}`);
  const names = lines.map(name).filter((each) => !isIn || !["fault", "reason"].includes(each) || its.map(name).includes(each));
  assert.deepEqual([its.map(name), its.at(-1)], [names, lines.at(-1)], u.log());
}

/**
 * This update is over, as its result says, and its journal in the same words
 * ("installed", or an outcome, whose fault it was and why). It left nothing but
 * its records, which are for the user alone: no preparation, no copies and no
 * lock, unless another install has that.
 */
function assertEnded(m: Updatable, u: Update, want: string, { locked = false } = {}) {
  const result = u.read("result");
  const { format, run, version, outcome, fault, reason, end, ...more } = result;
  assert.deepEqual([[outcome, fault, reason].filter(Boolean).join(" "), format, run, version, end, more], [want, "1", u.run, NEW, "yes", {}], u.log());
  const { pid, boot, step, ...journal } = u.read("journal");
  assert.deepEqual(journal, result);
  assert.deepEqual([boot, step], [BOOT, outcome]);
  assert.match(pid, /^[1-9]\d*$/);
  assertLines(u, "journal", RECORDS.over);
  assertLines(u, "result", RECORDS.result);
  assert.ok(RECORDS.outcomes.includes(outcome) && (outcome === INSTALLED || RECORDS.faults.includes(fault)), want);
  assert.deepEqual(readdirSync(u.at).sort(), ["job", "journal", "log", "result", "started", "update-helper.sh"]);
  for (const name of ["journal", "log", "result"]) assert.equal(statSync(join(u.at, name)).mode & 0o777, 0o600, name);
  assert.equal(!!lstatSync(m.lock, { throwIfNoEntry: false }), locked, "the lock");
}

/** It isn't over, since going on with it came to nothing, or the old release couldn't be put back: how far that was, and why, as its journal says without an outcome. */
function inVain(u: Update) {
  assert.ok(!u.has("result"));
  assert.ok(RECORDS.halfDone.some(u.has), "nothing tells zenius 0.3.1 that it isn't over");
  assertLines(u, "journal", RECORDS.inVain);
  const { pid, boot, step, fault, reason, ...about } = u.read("journal");
  assert.match(pid, /^[1-9]\d*$/);
  assert.equal(boot, BOOT);
  assert.deepEqual(about, { format: "1", run: u.run, version: NEW, end: "yes" });
  assert.ok(RECORDS.faults.includes(fault), fault);
  return [step, fault, reason].join(" ");
}

/** All of the machine's home, but for the updates' own folder, a lock that a killed script left, what Zen has in its profile, and what the stand-ins write. */
const everything = (m: Machine) =>
  Object.fromEntries(Object.entries(tree(m.home)).filter(([path]) => !/^(\.zenius\/(update|install\.lock)|does\.[^/]*|npm\.does|[^/]*\.(log|env|at|go|ids))(\/|$)|\/(lock|\.parentlock)$/.test(path)));
const lines = (m: Machine, file: string) => (existsSync(join(m.home, file)) ? readFileSync(join(m.home, file), "utf8").split("\n").filter(Boolean) : []);
/** How often npm got packages so far: once for the first install. */
const npmRuns = (m: Machine) => lines(m, "npm.log").filter((line) => line.startsWith("ci ")).length;
/** npm starts a program of its own here, and both of them take minutes. */
const STUCK = 'echo $$ >>"$HOME/npm.ids"; /bin/sleep 300 & echo $! >>"$HOME/npm.ids"; : >"$HOME/npm.at"; wait\n';
/** Both are gone. */
async function assertStuckEnded(m: Machine) {
  const ids = lines(m, "npm.ids");
  assert.equal(ids.length, 2);
  await until(() => ids.every((id) => /^(Z.*)?$/.test(spawnSync("ps", ["-o", "stat=", "-p", id], { encoding: "utf8" }).stdout.trim())), "npm, or what it started, still runs", 5000);
  rmSync(join(m.home, "npm.ids"));
}

describe("an update of zenius's own, once Zen has quit", { concurrency: 8 }, () => {
  it("after the click: it's the install by hand, without network once it changes anything, and Zen opens again as it was", async () => {
    const m = await updatable();
    const u = await quits(m);
    assertEnded(m, u, "installed");
    assert.equal(u.code, 0);
    assert.deepEqual(installed(m), await handInstalled());
    assert.deepEqual([npmRuns(m), lines(m, "curl.log")], [2, []], "npm ran once for it, and curl never");
    assert.deepEqual(lines(m, "sync.log"), ["waiting", "installing", "installed"], "its journal is on disk from its first word on, before the first change, and before its copies go");
    assert.deepEqual(u.opened, [again(m)]);
    // macOS's open passes no environment on.
    if (!MAC) {
      const env = m.zen.env();
      assert.deepEqual(GECKO.filter((name) => name in env), []);
      assert.deepEqual([env.DISPLAY, env.XDG_CURRENT_DESKTOP, env.HOME, env.PATH], [SESSION.DISPLAY, SESSION.XDG_CURRENT_DESKTOP, m.home, m.path]);
      assert.equal(env.umask, process.umask().toString(8).padStart(4, "0"));
    }
  });

  it("after a quit without a click: it waits longer first, and Zen stays closed; a later click finds the release in, and only opens Zen", async () => {
    const m = await updatable();
    let waited = 0;
    const quiet = await quits(m, { reopen: false, limits: { AGAIN_S: 2 } }, async () => {
      const from = Date.now();
      await until(() => npmRuns(m) === 2, "it doesn't prepare anything");
      waited = Date.now() - from;
    });
    assert.ok(waited >= 1900, `it waited ${waited} ms`);
    assertEnded(m, quiet, "installed");
    assert.deepEqual(quiet.opened, []);
    assert.deepEqual(installed(m), await handInstalled());

    const before = everything(m);
    const click = await quits(m, { defaultProfile: true });
    assertEnded(m, click, "installed already");
    assert.deepEqual(click.opened, [""], "with the profile that Zen opens by itself");
    assert.deepEqual(everything(m), before);
    assert.equal(npmRuns(m), 2);
  });

  const FOLDERS: [name: "ZENIUS_BIN_DIR" | "ZENIUS_CLI_DIR" | "ZENIUS_SKILL_DIRS", folder: string, end: string][] = [
    ["ZENIUS_BIN_DIR", "own bin", ""],
    ["ZENIUS_CLI_DIR", "own cli", ""],
    ["ZENIUS_CLI_DIR", "own cli", "/"],
    ["ZENIUS_SKILL_DIRS", "skills", ""],
  ];
  for (const [name, folder, end] of FOLDERS) {
    it(`${name} of the last install${end && ", with a slash at its end,"} holds for a failed update and for a good one`, async () => {
      const m = await updatable({ folders: (home) => ({ [name]: name === "ZENIUS_SKILL_DIRS" ? `${home}/${folder}/one ${home}/${folder}/two` : `${home}/${folder}${end}` }) });
      const own = join(m.home, folder);
      const places = {
        cli: name === "ZENIUS_CLI_DIR" ? own : join(m.zhome, "cli"),
        bin: name === "ZENIUS_BIN_DIR" ? own : join(m.home, ".local/bin"),
        skills: name === "ZENIUS_SKILL_DIRS" ? [join(own, "one"), join(own, "two")] : [join(m.home, ".claude/skills"), join(m.home, ".agents/skills")],
      };
      const usual = { ZENIUS_CLI_DIR: [".zenius/cli"], ZENIUS_BIN_DIR: [".local/bin"], ZENIUS_SKILL_DIRS: [".claude/skills", ".agents/skills"] }[name];
      const recorded = () => Object.entries(JSON.parse(readFileSync(join(m.zhome, "install.json"), "utf8")) as Env).filter(([key]) => /Dirs?$/.test(key));
      const [before, folders] = [installed(m, places), recorded()];
      assert.equal(folders.length, 1);

      does(m, "install-cli.sh", "exit 1\n");
      assertEnded(m, await quits(m, { reopen: false }), "restored release install");
      assert.deepEqual([installed(m, places), recorded()], [before, folders]);
      does(m, "install-cli.sh", "");
      assertEnded(m, await quits(m), "installed");
      assert.deepEqual(recorded(), folders);
      assert.ok(m.command(join(places.bin, "zenius"), ["--version"]).out.includes(NEW));
      for (const dir of places.skills) assert.equal(readlinkSync(join(dir, "zenius")), join(places.cli, "skill/zenius"));
      assert.deepEqual(usual.filter((path) => existsSync(join(m.home, path))), [], "nothing at the usual place");
    });
  }

  it("in a home with a space in its name, given with a slash at its end, beside a copy of the skill that was installed another way: a failed update and a good one", async () => {
    const options: Options = {
      user: "jo smith",
      first: (m) => {
        mkdirSync(join(m.home, ".claude/skills/zenius"), { recursive: true });
        writeFileSync(join(m.home, ".claude/skills/zenius/SKILL.md"), "npx's copy\n");
      },
    };
    const m = await updatable(options);
    const before = installed(m);
    assert.equal(readlinkSync(join(m.home, ".agents/skills/zenius")), join(m.zhome, "cli/skill/zenius"));
    does(m, "install-cli.sh", "exit 1\n");
    const failed = await quits(m, { end: "/" });
    assertEnded(m, failed, "restored release install");
    assert.doesNotMatch(failed.log(), /the old release's install-cli\.sh failed/);
    assert.deepEqual(installed(m), before);
    does(m, "install-cli.sh", "");
    assertEnded(m, await quits(m, { end: "/" }), "installed");
    assert.deepEqual(installed(m), await handInstalled(options));
  });

  it("Zen's app without fx-autoconfig's two files: the release is installed, and that's its reason", async () => {
    const m = await updatable({ app: false });
    const u = await quits(m);
    assertEnded(m, u, "installed app-files");
    assert.deepEqual(u.opened, [again(m)]);
    assert.equal(JSON.parse(readFileSync(join(m.profile, "chrome/JS/zenius/install.json"), "utf8")).runtimeVersion, NEW);
    assert.ok(m.command(join(m.home, ".local/bin/zenius"), ["--version"]).out.includes(NEW));
  });

  // What ends it before its first change, and how that's put right again.
  type Trouble = [what: string, want: string, arrange: (m: Updatable) => () => void];
  const changed = (path: (m: Updatable) => string, change: (path: string) => void) => (m: Updatable) => {
    const at = path(m);
    const kept = join(m.home, "kept.log");
    copyFileSync(at, kept);
    const { mode } = statSync(at);
    change(at);
    return () => {
      copyFileSync(kept, at);
      chmodSync(at, mode);
    };
  };
  const npmSays = (line: string) => (m: Updatable) => {
    does(m, "npm", `echo "${line}" >&2; exit 1\n`);
    return () => does(m, "npm", "");
  };
  /** Another update's folder, one of the cases in tests/lib/update-runs.mjs. */
  const another = (what: string) => (m: Updatable) => {
    const at = join(m.zhome, "update/run-ffffffff");
    theRun(what).put(makeRun(at, jobOf(NEW)));
    return () => rmSync(at, { recursive: true });
  };
  const TROUBLES: Trouble[][] = [
    [
      ["the package on disk isn't the one that was checked", "release files", changed((m) => join(m.files, basename(next.pkg)), (at) => appendFileSync(at, "x"))],
      ["its installer isn't", "release files", changed((m) => join(m.files, "install.sh"), (at) => appendFileSync(at, "#"))],
      ["the registry can't be found, in npm 11's words", "outside network", npmSays("npm error code ENOTFOUND")],
      ["the connection ends, in npm 10's words", "outside network", npmSays("npm ERR! code ECONNRESET")],
      ["a sign-in page answers for the registry", "outside network", npmSays("npm error code SELF_SIGNED_CERT_IN_CHAIN")],
      ["the registry has trouble", "outside network", npmSays("npm error code E503")],
      ["a package isn't the one in the lock", "release prepare", npmSays("npm error code EINTEGRITY")],
      ["npm only speaks of such a code", "release prepare", npmSays("npm error the code ENOTFOUND is about the network")],
    ],
    [
      [
        "Node goes in the middle",
        "outside node",
        (m) => {
          does(m, "npm", `rm "${m.node}/node"; exit 1\n`);
          return () => {
            does(m, "npm", "");
            symlinkSync(process.execPath, join(m.node, "node"));
          };
        },
      ],
      // Where the system has an npm of its own, on every PATH, that one would do.
      ...(["/usr/bin/npm", "/bin/npm"].some((path) => existsSync(path))
        ? []
        : [
            [
              "npm went before",
              "outside node",
              (m) => {
                renameSync(join(m.node, "npm"), join(m.node, "npm.log"));
                return () => renameSync(join(m.node, "npm.log"), join(m.node, "npm"));
              },
            ] satisfies Trouble,
          ]),
      ["zenius's home holds another release than Zen's profile", "outside old-release", changed((m) => join(m.zhome, "release/RELEASE"), (at) => writeFileSync(at, "version=0.0.1\ncommit=0123456\n"))],
      ["the release there has no installer that runs", "outside old-release", changed((m) => join(m.zhome, "release/scripts/install-cli.sh"), (at) => chmodSync(at, 0o644))],
      ["an earlier update was cut off", "outside unfinished", another("cut: its installer hadn't begun")],
      ["an earlier one's installer had begun", "outside unfinished", another("cut: its installer had, and its copies are gone")],
      ["an earlier one left its copies, and empty records", "outside unfinished", another("cut: its records are empty, as a power cut may leave them")],
      ["another script goes on with an earlier one, and waits for the lock", "outside unfinished", another("open: another process goes on with it")],
    ],
  ];
  for (const [i, troubles] of TROUBLES.entries()) {
    it(`what ends it before its first change leaves everything as it was, and Zen opens again after the click (${i + 1} of ${TROUBLES.length})`, async () => {
      const m = await updatable();
      const before = everything(m);
      for (const [what, why, arrange] of troubles) {
        const putRight = arrange(m);
        const u = await quits(m);
        assertEnded(m, u, `unchanged ${why}`);
        putRight();
        assert.deepEqual(everything(m), before, what);
        assert.deepEqual(u.opened, [again(m)], what);
      }
      assertEnded(m, await quits(m), "installed");
    });
  }

  it("an earlier update that has ended, or that had changed nothing, isn't in its way, and stays as it is", async () => {
    const m = await updatable();
    const others = RUNS.flatMap(({ is, put }, i) => {
      const at = join(m.zhome, "update", `run-ffff${i.toString(16).padStart(4, "0")}`);
      put(makeRun(at, jobOf(NEW)));
      if (is === "over" || is === "none" || !["undo", "prepared/begun"].some((name) => existsSync(join(at, name)))) return [{ at, before: tree(at) }];
      rmSync(at, { recursive: true });
      return [];
    });
    assert.ok(others.length > 40, `${others.length} of them`);
    assertEnded(m, await quits(m), "installed");
    for (const { at, before } of others) assert.deepEqual(tree(at), before);
  });

  it("a preparation that takes too long is ended, with all that it has started: sooner after a click than without one", async () => {
    const m = await updatable();
    const before = everything(m);
    // Each limit is long enough to come to npm.
    for (const [reopen, limits] of [
      [true, { CLICK_S: 40 }],
      [false, { QUIET_S: 40 }],
    ] as const) {
      does(m, "npm", STUCK);
      const u = await quits(m, { reopen, limits });
      assertEnded(m, u, "unchanged outside slow");
      await assertStuckEnded(m);
      assert.deepEqual(everything(m), before);
      assert.equal(u.opened.length, reopen ? 1 : 0);
    }
  });

  it("a Zen that has the profile before the first change ends it, whenever it was opened, and no second one opens", async () => {
    const m = await updatable();
    const before = everything(m);
    const assertLeft = (u: Awaited<ReturnType<typeof quits>>, want: string, opened: string[]) => {
      assertEnded(m, u, want);
      assert.deepEqual(everything(m), before);
      assert.deepEqual(u.opened, opened, "only what the user opened");
      assert.ok(m.zen.hasProfile());
    };
    assertLeft(await quits(m, { stays: true, limits: { ZEN_S: 2 } }), "unchanged outside zen-running", []);
    assertLeft(await quits(m, { reopen: false, limits: { AGAIN_S: 8 } }, () => m.zen.open()), "unchanged outside zen-open", [""]);
    assert.equal(npmRuns(m), 1, "neither came to a preparation");

    does(m, "npm", STUCK);
    const preparing = await quits(m, {}, async () => {
      await isHeld(m, "npm");
      await m.zen.open();
    });
    assertLeft(preparing, "unchanged outside zen-open", [""]);
    await assertStuckEnded(m);

    // After its last look, and before the installer's own.
    does(m, "npm", "");
    does(m, "sync", HOLD_INSTALL);
    const refused = await quits(m, {}, async () => {
      await isHeld(m, "sync");
      await m.zen.open();
      letGo(m, "sync");
    });
    assertLeft(refused, "unchanged outside zen-open", [""]);
  });

  const stateOf = (pid: number) => spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout;
  /** Opens Zen from a parent that never asks what became of it. */
  async function opensUnreaped(m: Machine, t: TestContext) {
    const zen = await startUnreaped(m.bin, [], { PATH });
    t.after(zen.end);
    await until(() => m.zen.hasProfile(), "Zen's stand-in doesn't open");
    return zen;
  }

  it("a Zen that has ended has no profile open, also while its parent hasn't asked what became of it", async (t) => {
    const m = await updatable();
    const zen = await opensUnreaped(m, t);
    const u = await quits(m);
    assertEnded(m, u, "installed");
    assert.deepEqual(u.opened, [again(m)]);
    assert.match(stateOf(zen.pid), /^Z/, "nothing had asked by then");
  });

  it("nor has one whose parent asks that just as the script looks at the profile", { skip: MAC && "only Zen's link has the script ask about its process" }, async (t) => {
    const m = await updatable();
    const zen = await opensUnreaped(m, t);
    // The script's first look says that this Zen has ended, and the second is the one at the profile.
    writeLatePs(join(m.home, "zen-bin"), zen, 2);
    const u = await quits(m);
    assertEnded(m, u, "installed");
    assert.deepEqual(u.opened, [again(m)]);
    assert.equal(stateOf(zen.pid), "", "it went meanwhile");
  });

  it("told to end, as at a logout: before its first change it ends at once, with what it has started, and Zen stays closed; later it goes through", async () => {
    const m = await updatable();
    const before = everything(m);
    const tell = (u: Update) => process.kill(Number(u.read("journal").pid), "SIGTERM");
    const waiting = await quits(m, { stays: true }, async (u) => {
      await until(() => u.has("journal"), "it writes no journal");
      tell(u);
    });
    does(m, "npm", STUCK);
    const preparing = await quits(m, {}, async (u) => {
      await isHeld(m, "npm");
      tell(u);
    });
    await assertStuckEnded(m);
    for (const u of [waiting, preparing]) {
      assert.deepEqual([u.code, u.has("result"), u.has("undo"), u.read("journal").reason, u.opened], [1, false, false, undefined, []]);
      assert.ok(!lstatSync(m.lock, { throwIfNoEntry: false }));
    }
    assert.deepEqual(everything(m), before);

    does(m, "npm", "");
    does(m, "install.sh", hold("install.sh"));
    const installing = await quits(m, {}, async (u) => {
      await isHeld(m, "install.sh");
      tell(u);
      letGo(m, "install.sh");
    });
    assertEnded(m, installing, "installed");
    assert.deepEqual(installed(m), await handInstalled());
  });

  it("another install has the lock: a quit without a click leaves it at that, and a click's waits; one that's no install's holds it up a few seconds, and stays", async () => {
    const m = await updatable();
    const before = everything(m);
    symlinkSync(`${process.pid} ${BOOT}`, m.lock);
    const quiet = await quits(m, { reopen: false });
    assertEnded(m, quiet, "unchanged outside busy", { locked: true });
    assert.equal(readlinkSync(m.lock), `${process.pid} ${BOOT}`);
    rmSync(m.lock);
    for (const put of [() => writeFileSync(m.lock, "someone's own"), () => mkdirSync(m.lock)]) {
      put();
      const its = tree(m.lock);
      const odd = await quits(m);
      assertEnded(m, odd, "unchanged outside busy", { locked: true });
      assert.deepEqual(tree(m.lock), its);
      assert.deepEqual(odd.opened, [again(m)]);
      rmSync(m.lock, { recursive: true });
    }
    assert.deepEqual(everything(m), before);

    symlinkSync(`${process.pid} ${BOOT}`, m.lock);
    const click = await quits(m, {}, async (u) => {
      await until(() => u.log().includes(`process ${process.pid} is installing: waiting until that's done`), "it doesn't say that it waits");
      // The process of this one is gone, so it's free.
      symlinkSync(`${gone()} ${BOOT}`, join(m.home, "lock.log"));
      renameSync(join(m.home, "lock.log"), m.lock);
    });
    assertEnded(m, click, "installed");
    assert.deepEqual(installed(m), await handInstalled());
  });

  it("a click while an earlier quit's update installs: its script waits, finds the release in, and opens Zen; an install by hand stops meanwhile", async () => {
    const m = await updatable();
    does(m, "sync", HOLD_INSTALL);
    const earlier = update(m, await m.zen.open(), { reopen: false });
    const ending = earlier.start();
    await m.zen.end();
    await isHeld(m, "sync");
    const byHand = await m.byHand(next);
    assert.equal(byHand.code, 1);
    assert.ok(byHand.out.includes(`another install of zen(ius) is under way (process ${earlier.read("journal").pid}, in ${m.lock}): nothing has changed`), byHand.out);
    // The user opens Zen, clicks, and Zen quits again.
    const click = await quits(m, {}, async (u) => {
      await until(() => u.log().includes("is installing: waiting"), "it doesn't wait");
      letGo(m, "sync");
    });
    await ending;
    assertEnded(m, earlier, "installed");
    assertEnded(m, click, "installed already");
    assert.deepEqual(click.opened, [again(m)]);
    assert.deepEqual(installed(m), await handInstalled());
    assert.equal(npmRuns(m), 2);
  });

  it("a click while an earlier quit's update prepares, and then fails: its script waits, and installs", async () => {
    const m = await updatable();
    does(m, "npm", `${hold("npm")}[ -e "$HOME/failed.at" ] || { : >"$HOME/failed.at"; echo "npm error code EINTEGRITY"; exit 1; }\n`);
    const earlier = update(m, gone(), { reopen: false });
    const ending = earlier.start();
    await isHeld(m, "npm");
    const click = update(m, gone());
    const waiting = click.start();
    await until(() => click.log().includes("is installing: waiting"), "it doesn't wait");
    letGo(m, "npm");
    await Promise.all([ending, waiting]);
    assertEnded(m, earlier, "unchanged release prepare");
    assertEnded(m, click, "installed");
    assert.deepEqual(m.zen.starts().map(({ args }) => args), [again(m)]);
    assert.deepEqual(installed(m), await handInstalled());
  });

  it("a script that breaks before its first change, as a later release's may each time: its journal says that nothing has changed, by its own fault, and Zen opens again after the click alone", async () => {
    const m = await updatable();
    const before = everything(m);
    for (const reopen of [true, false]) {
      const u = await quits(m, { reopen, script: (text) => broken(text, "  note copying && keep_old") });
      assert.ok(u.code, u.log());
      assert.match(u.log(), NEVER_SET);
      assertLines(u, "journal", RECORDS.over);
      const { step, outcome, fault, reason } = u.read("journal");
      assert.deepEqual([step, outcome, fault, reason, u.has("result")], ["preparing", "unchanged", "release", "broke", false], u.log());
      assert.deepEqual(everything(m), before);
      assert.deepEqual(u.opened, reopen ? [again(m)] : []);
      assert.ok(!lstatSync(m.lock, { throwIfNoEntry: false }), "the lock is free again");
    }
  });

  it("a failure after the first change puts all of the old release back, without network, its files' times too; the next click installs", async () => {
    const m = await updatable();
    const files = ["release", "agents", "cli"].flatMap((name) => Object.entries(tree(join(m.zhome, name))).filter(([, what]) => what.startsWith("file ")).map(([path]) => join(m.zhome, name, path)));
    // Each has a time of its own, and the command's bundle one that's later than its sources'.
    for (const [i, file] of files.entries()) utimesSync(file, 1_700_000_000 + i, 1_700_000_000 + i);
    utimesSync(join(m.zhome, "release/sdk/dist/zenius.mjs"), 1_710_000_000, 1_710_000_000);
    const times = () => files.map((file) => [file, Math.floor(statSync(file).mtimeMs / 1000)]);
    const [before, theirs] = [installed(m), times()];
    does(m, "install-cli.sh", "exit 1\n");
    const failed = await quits(m);
    assertEnded(m, failed, "restored release install");
    assert.equal(failed.code, 0);
    assert.deepEqual(installed(m), before);
    assert.deepEqual(times(), theirs);
    assert.deepEqual(failed.opened, [again(m)]);
    assert.deepEqual([npmRuns(m), lines(m, "curl.log")], [2, []]);
    assert.deepEqual(lines(m, "sync.log"), ["waiting", "installing", "restored"]);
    does(m, "install-cli.sh", "");
    assertEnded(m, await quits(m), "installed");
    assert.deepEqual(installed(m), await handInstalled());
  });

  it("a Zen that's opened after the first change: the old release goes back while Zen's profile is still whole, and else at the next quit, from its copies", async () => {
    const m = await updatable();
    const before = installed(m);
    const opens = (name: string) => async () => {
      await isHeld(m, name);
      await m.zen.open();
      letGo(m, name);
    };
    does(m, "install.sh", hold("install.sh"));
    const early = await quits(m, {}, opens("install.sh"));
    assertEnded(m, early, "restored outside zen-open");
    assert.deepEqual(installed(m), before);
    assert.deepEqual(early.opened, [""], "only the user's");

    does(m, "install.sh", "");
    does(m, "install-cli.sh", `${hold("install-cli.sh")}exit 1\n`);
    const late = await quits(m, {}, opens("install-cli.sh"));
    const { step, outcome, fault, reason } = late.read("journal");
    assert.deepEqual([late.code, late.has("result"), step, outcome, fault, reason], [1, false, "restoring", undefined, "outside", "zen-open"], late.log());
    assert.ok(late.has("undo/release"));
    assert.ok(!lstatSync(m.lock, { throwIfNoEntry: false }));
    assert.deepEqual(late.opened, [""]);
    // The next Zen offers this, and quits for it.
    const restoring = late.start(["restore", String(m.zen.starts().at(-1)?.pid)]);
    await m.zen.end();
    assert.equal((await restoring).code, 0, late.log());
    assertEnded(m, late, PUT_BACK);
    assert.deepEqual(installed(m), before);
    assert.equal(m.zen.starts().at(-1)?.args, again(m));
    assert.ok(m.zen.hasProfile());
  });

  it("when the old release can't be put back either, Zen opens again after the click all the same, its journal and its log say why, and the copies stay until it can", async () => {
    const m = await updatable();
    const script = join(m.zhome, "release/scripts/install.sh");
    writeFileSync(script, readFileSync(script, "utf8").replace("set -euo pipefail\n", (line) => `${line}[[ ! -e $HOME/broken.at ]] || exit 1\n`));
    const before = installed(m);
    writeFileSync(join(m.home, "broken.at"), "");
    does(m, "install-cli.sh", "exit 1\n");
    const u = await quits(m);
    assert.deepEqual([u.code, inVain(u)], [1, "restoring release install"], u.log());
    assert.match(u.log(), / the old release can't be put back now \(install\)$/m);
    assert.deepEqual(u.opened, [again(m)]);
    assert.ok(u.has("undo/release"));
    /** The user has the next Zen put it back. */
    const restores = async () => {
      const restoring = u.start(["restore", String(m.zen.starts().at(-1)?.pid)]);
      await m.zen.end();
      return (await restoring).code;
    };
    assert.deepEqual([await restores(), inVain(u)], [1, "restoring outside put-back"], u.log());
    assert.match(u.log(), / the old release can't be put back now \(put-back\)$/m);
    assert.ok(u.has("undo/release") && m.zen.hasProfile());
    rmSync(join(m.home, "broken.at"));
    assert.equal(await restores(), 0, u.log());
    assertEnded(m, u, PUT_BACK);
    assert.deepEqual(installed(m), before);
  });
});

// A power cut in the middle, as tests/lib/cuts.mjs makes one: before a command
// that changes the disk, or that would, the script and all that it has started
// are gone.
describe("an update of zenius's own that's cut off", { concurrency: EVERY ? 16 : 8 }, () => {
  const cutsOf = (m: Updatable) => {
    const cuts = makeCuts(join(scratch("zenius-update-cuts-"), "cuts"));
    return { ...cuts, env: (where: Parameters<typeof cuts.env>[0]) => ({ PATH: `${cuts.path}:${m.path}`, ...cuts.env(where) }) };
  };
  const NOTED = "mv -f */journal.new */journal";

  it("before its first change, in the middle of its copies too: nothing has changed, the next one goes through, and an uninstall takes what it left", async () => {
    const m = await updatable();
    const cuts = cutsOf(m);
    const before = everything(m);
    const left: { u: Update; its: Record<string, string> }[] = [];
    const places = [
      ...[1, 2, 3].map((nth) => ({ before: NOTED, nth, copies: false })),
      { before: "cp -Rp */.zenius/release */undo.new/release", copies: true },
      { before: "cp -Rp */.zenius/agents */undo.new/agents", copies: true },
      { before: "mv */undo.new */undo", copies: true },
    ];
    for (const { copies, ...where } of places) {
      const u = await quits(m, { env: cuts.env(where) });
      assert.equal(u.code, null, u.log());
      assert.ok(cuts.wasCut(), where.before);
      assert.deepEqual([u.has("result"), u.has("undo.new"), u.has("undo"), u.has("prepared/begun")], [false, copies, false, false]);
      assert.deepEqual(everything(m), before, where.before);
      left.push({ u, its: tree(u.at) });
    }
    assertEnded(m, await quits(m), "installed");
    assert.deepEqual(installed(m), await handInstalled());
    for (const { u, its } of left) assert.deepEqual(tree(u.at), its, "what they left is zenius's to clear, at its next start");
    await m.zen.end();
    const { code, out } = await m.byHand(next, ["--uninstall"]);
    assert.equal(code, 0, out);
    assert.deepEqual(readdirSync(join(m.zhome, "update")), [basename(m.files)]);
  });

  it("a full disk as it's about to change something, or before that, in the middle of the new agents: it gives up, with nothing changed", async () => {
    const m = await updatable();
    const before = everything(m);
    const cuts = cutsOf(m);
    for (const [where, want] of [
      [{ before: NOTED, nth: 4 }, "unchanged release prepare"],
      [{ before: "cp -Rp */prepared/agents */.zenius/agents.new" }, "unchanged release install"],
    ] as const) {
      const u = await quits(m, { env: cuts.env({ ...where, fails: true }) });
      assert.ok(cuts.wasCut(), u.log());
      assertEnded(m, u, want);
      assert.deepEqual(everything(m), before);
      assert.deepEqual(u.opened, [again(m)]);
    }
  });

  /** What an install or a put-back has beside the folders in zenius's home until they're in their place: release.new, or cli.old.<id>. */
  const onTheirWay = (m: Updatable) => readdirSync(m.zhome).filter((name) => /\.(new|old)(\.|$)/.test(name));

  it("a failure on a full disk, with the new agents beside the old ones: those go first, and make room for the old release", async () => {
    const m = await updatable();
    const before = installed(m);
    const lines = ["#!/bin/bash", '[[ $* != */undo/* || ! -e $HOME/.zenius/agents.new ]] || { echo "No space left on device" >&2; exit 1; }', 'exec /bin/cp "$@"', ""];
    writeFileSync(join(m.home, "zen-bin/cp"), lines.join("\n"), { mode: 0o755 });
    does(m, "install.sh", 'if [ -d "$HOME/.zenius/agents.new/node_modules" ]; then exit 1; fi\n');
    const u = await quits(m);
    assertEnded(m, u, "restored release install");
    assert.deepEqual([installed(m), onTheirWay(m)], [before, []]);
  });

  it("a full disk as the old release goes back: nothing of that copy stays, Zen opens again after the click, and a later put-back goes through", async () => {
    const m = await updatable();
    const before = installed(m);
    const cuts = cutsOf(m);
    does(m, "install-cli.sh", "exit 1\n");
    const u = await quits(m, { env: cuts.env({ before: "cp -Rp */undo/agents */.zenius/agents.new", fails: true }) });
    assert.ok(cuts.wasCut(), u.log());
    assert.deepEqual([u.code, inVain(u), u.has("undo/release"), onTheirWay(m)], [1, "restoring release install", true, []], u.log());
    assert.deepEqual(u.opened, [again(m)]);
    const restoring = u.start(["restore", String(m.zen.starts().at(-1)?.pid)]);
    await m.zen.end();
    assert.equal((await restoring).code, 0, u.log());
    assertEnded(m, u, PUT_BACK);
    assert.deepEqual(installed(m), before);
  });

  it("while it cleans up after itself: it's over, whatever is left of its copies", async () => {
    const m = await updatable();
    const cuts = cutsOf(m);
    const u = await quits(m, { env: cuts.env({ before: "rm -rf */prepared */undo.new */undo *" }) });
    assert.equal(u.code, null, u.log());
    const { outcome, end } = u.read("journal");
    assert.deepEqual([outcome, end, u.has("result"), u.has("undo")], ["installed", "yes", false, true]);
    rmSync(join(u.at, "undo/release"), { recursive: true });
    assert.deepEqual(installed(m), await handInstalled());
    assertEnded(m, await quits(m), "installed already");
  });

  it("with no agents of the sidebar's before, since the user has their own: the old release goes back without any", async () => {
    let config = "";
    const m = await updatable({
      first: ({ home }) => {
        config = join(home, "Library/Application Support/zenius-agent-sidebar/config.json");
        mkdirSync(dirname(config), { recursive: true });
        writeFileSync(config, "{}\n");
      },
    });
    assert.ok(!existsSync(join(m.zhome, "agents")));
    const before = installed(m);
    rmSync(config);
    const cuts = cutsOf(m);
    // All is in but its last word.
    const u = await quits(m, { env: cuts.env({ before: NOTED, nth: 5 }) });
    assert.equal(u.code, null, u.log());
    assert.ok(existsSync(join(m.zhome, "agents/node")));
    assert.equal((await u.start(["restore", String(gone())])).code, 0, u.log());
    assertEnded(m, u, PUT_BACK);
    assert.deepEqual(installed(m), before);
  });

  it("with a sandboxed command: the old one goes back as it was, there's one with the sandbox at any time, and going on with the update keeps it", async (t) => {
    const major = readFileSync(join(REPO, "scripts/install-cli.sh"), "utf8").match(/^SANDBOX_NODE_MAJOR=(\d+)$/m)?.[1];
    if (process.versions.node.split(".")[0] !== major) return t.skip(`the sandbox runs on Node ${major}, and this is ${process.versions.node}`);
    if (!MAC && !existsSync("/usr/bin/bwrap")) return t.skip("no bubblewrap here for the sandbox");
    const m = await updatable({ args: ["--sandbox"] });
    const launcher = () => readFileSync(join(m.home, ".local/bin/zenius"), "utf8");
    const assertSandboxed = () => assert.match(launcher().split("\n")[1], /\(zenius-sandbox-launcher /);
    assertSandboxed();
    const before = installed(m);
    const cuts = cutsOf(m);
    /** An update that's cut off with the new one in, and then twice as the old one goes back. */
    const cutOff = async () => {
      const u = await quits(m, { env: cuts.env({ before: "mv */agents.new */agents" }) });
      assert.equal(u.code, null, u.log());
      assert.ok(launcher().endsWith(`# ${NEW}\n`), "the new one is in");
      for (const before of ["cp -Rp */undo/launcher *", "mv -f */zenius.new.run-* */zenius"]) {
        assert.equal((await u.start(["restore", String(gone())], cuts.env({ before }))).code, null, u.log());
        assertSandboxed();
      }
      return u;
    };
    const back = await cutOff();
    assert.equal((await back.start(["restore", String(gone())])).code, 0, back.log());
    assertEnded(m, back, PUT_BACK);
    assert.deepEqual(installed(m), before);
    const on = await cutOff();
    assert.equal((await on.start(["finish", String(gone())])).code, 0, on.log());
    assertEnded(m, on, "installed");
    assertSandboxed();
    assert.ok(launcher().endsWith(`# ${NEW}\n`));
    assert.deepEqual(readdirSync(join(m.home, ".local/bin")), ["zenius"]);
  });

  it("as it puts the old release back, once Zen's profile has the old record again: the next put-back doesn't take that for a whole one", async () => {
    // At one time, so that the old installer writes the very record that was there before.
    const m = await updatable({
      first: (_m, node) => writeFileSync(join(node, "date"), '#!/bin/bash\nif [[ $* == "-u +%Y-%m-%dT%H:%M:%SZ" ]]; then echo 2026-12-24T00:00:00Z; else exec /bin/date "$@"; fi\n', { mode: 0o755 }),
    });
    const before = installed(m);
    const cuts = cutsOf(m);
    does(m, "install-cli.sh", "exit 1\n");
    // The new installer's record goes in first, and this is the old one's.
    const u = await quits(m, { env: cuts.env({ before: "mv */.zenius/install.json.tmp-* */.zenius/install.json", nth: 2 }) });
    assert.equal(u.code, null, u.log());
    assert.ok(cuts.wasCut(), u.log());
    const same = (now: string, copy: string) => readFileSync(now).equals(readFileSync(join(u.at, "undo", copy)));
    assert.deepEqual([same(join(m.profile, "chrome/JS/zenius/install.json"), "in-profile.json"), same(join(m.zhome, "install.json"), "in-home.json")], [true, false]);
    assert.equal((await u.start(["restore", String(gone())])).code, 0, u.log());
    assertEnded(m, u, PUT_BACK);
    assert.deepEqual(installed(m), before);
  });

  // From its first change to its last word it can be cut off anywhere, and then
  // finished or put back, whichever the user picks. So can a put-back.
  type Way = "finish" | "restore";
  /** As zenius 0.3.1 names them to the script of every later release. */
  const WAYS = RECORDS.ways;
  /**
   * A machine where an update was cut off right before its first change, and a
   * way back to where each of these goes on from: there, or with all of the new
   * release in, but for the update's last word.
   */
  async function begun() {
    const m = await updatable();
    const before = installed(m);
    const cuts = cutsOf(m);
    const u = await quits(m, { env: cuts.env({ before: "cp */prepared/package.tar.gz *" }) });
    assert.equal(u.code, null, u.log());
    assert.deepEqual([u.read("journal").step, u.has("undo/release"), u.has("prepared/begun")], ["installing", true, false]);
    assertLines(u, "journal", RECORDS.atWork);
    const kept = scratch("zenius-update-kept-");
    const copy = (from: string, to: string) => {
      rmSync(to, { recursive: true, force: true });
      mkdirSync(to, { mode: 0o700 });
      const copied = run("cp", ["-Rp", `${from}/.`, to]);
      assert.equal(copied.code, 0, copied.out);
    };
    copy(m.home, join(kept, "finish"));
    const { code } = await u.start(["finish", String(gone())], cuts.env({ before: NOTED, nth: 3 }));
    assert.equal(code, null, u.log());
    assert.deepEqual([u.read("journal").step, u.has("undo/release"), existsSync(join(m.zhome, "agents.old"))], ["installing", true, false]);
    assert.deepEqual(RECORDS.halfDone.map((name) => [name, u.has(name)]), [["undo", true], ["prepared/begun", true]], "what tells zenius 0.3.1 that it's half done");
    copy(m.home, join(kept, "restore"));
    return { m, u, cuts, before, back: (way: Way) => copy(join(kept, way), m.home) };
  }
  type Begun = Awaited<ReturnType<typeof begun>>;
  /** Goes on from there, or puts the old release back, and that's how it ends. */
  async function ends({ m, u, before }: Begun, way: Way, what: string, env: Env = {}, want = way === "finish" ? "installed" : PUT_BACK) {
    const earlier = u.log().length;
    const { code } = await u.start([way, String(gone())], env);
    assert.equal(code, 0, `${what}: ${u.log()}`);
    assertEnded(m, u, want);
    const now = installed(m);
    // Where the new install.sh had only begun to stage its files in Zen's
    // profile, a put-back doesn't run the old one. They go with the next install.
    if (way === "restore" && !u.log().slice(earlier).includes("Installing zenius ")) {
      now.profile = Object.fromEntries(Object.entries(now.profile).filter(([path]) => !/^JS\/\.zenius-new-\d+(\/|$)/.test(path)));
    }
    assert.deepEqual(now, want === "installed" ? await handInstalled() : before, what);
    assert.deepEqual(onTheirWay(m), [], `${what}: nothing is left beside them`);
    assert.ok(m.zen.hasProfile(), `${what}: Zen is open again`);
    await m.zen.end();
  }

  it("a full disk as it's gone on with: nothing goes, least of all its copies, Zen opens again, and it can be finished later, and put back", async () => {
    const b = await begun();
    const { m, u, cuts } = b;
    for (const from of WAYS) {
      for (const then of WAYS) {
        b.back(from);
        const inside = () => ["prepared", "undo"].map((name) => tree(join(u.at, name)));
        const [before, its] = [everything(m), inside()];
        const { code } = await u.start(["finish", String(gone())], cuts.env({ before: NOTED, nth: 2, fails: true }));
        assert.ok(cuts.wasCut(), u.log());
        assert.deepEqual([code, u.has("result"), u.read("journal").outcome], [1, false, undefined], u.log());
        assert.deepEqual(inside(), its);
        assert.deepEqual(everything(m), before);
        assert.ok(m.zen.hasProfile());
        await m.zen.end();
        await ends(b, then, `from ${from}, then ${then}`);
      }
    }
  });

  it("an install that's gone on with, and fails: the old release goes back, also when this time nothing had changed yet", async () => {
    const b = await begun();
    const { m, u } = b;
    const failures: [want: string, arrange: () => void][] = [
      ["restored release install", () => does(m, "install.sh", "exit 1\n")],
      // Where the system has a Node of its own, on every PATH, that one would do.
      ...(["/usr/bin/node", "/bin/node"].some((path) => existsSync(path)) ? [] : [["restored outside node", () => rmSync(join(m.node, "node"))] satisfies [string, () => void]]),
      ["restored release files", () => appendFileSync(join(m.files, "install.sh"), "#")],
    ];
    for (const from of WAYS) {
      for (const [want, arrange] of failures) {
        b.back(from);
        arrange();
        await ends(b, "finish", `from ${from}`, {}, want);
      }
    }
  });

  it("a finish or a put-back that comes to nothing changes nothing, and its journal says why, without an outcome; the next one begins anew, and goes through", async () => {
    const b = await begun();
    const { m, u } = b;
    const script = join(u.at, "update-helper.sh");
    for (const way of WAYS) {
      b.back(way);
      const inside = () => ["prepared", "undo"].map((name) => tree(join(u.at, name)));
      const [before, its] = [everything(m), inside()];
      /** One that waits for the Zen `zen` with these limits, with what happens `during` that. Zen opens again after it as often as `opens`. */
      const tries = async (reason: string, zen: number, opens: number, limits: Partial<typeof LIMITS> = {}, during: () => unknown = () => {}) => {
        writeFileSync(script, limited(limits));
        const starts = m.zen.starts().length;
        const ending = u.start([way, String(zen)]);
        await during();
        assert.equal((await ending).code, 1, u.log());
        assert.equal(inVain(u), `waiting outside ${reason}`, `${way}: ${u.log()}`);
        assert.deepEqual([everything(m), inside()], [before, its], `${way}, ${reason}`);
        assert.equal(m.zen.starts().length - starts, opens, `${way}, ${reason}`);
        await m.zen.end();
      };
      await m.zen.open();
      await tries("zen-open", gone(), 0);
      await tries("zen-running", await m.zen.open(), 0, { ZEN_S: 1 });
      symlinkSync(`${process.pid} ${BOOT}`, m.lock);
      await tries("busy", gone(), 1, { BUSY_S: 1 });
      rmSync(m.lock);
      // As at a logout: Zen stays closed after that.
      await tries("stopped", await m.zen.open(), 0, {}, async () => {
        const isAnew = () => u.read("journal").step === "waiting" && !u.read("journal").reason;
        await until(isAnew, "its journal doesn't begin anew");
        const pid = Number(u.read("journal").pid);
        assert.ok(Number.isInteger(pid) && pid > 1);
        process.kill(pid, "SIGTERM");
      });
      assert.match(u.log(), /told to end$/m);
      writeFileSync(script, limited({}));
      await ends(b, way, `a ${way} after those`);
    }
  });

  it("a script that breaks as it goes on with an install: nothing has changed, Zen opens again, and its journal says so, or has no word of it at all where that's what broke", async () => {
    const b = await begun();
    const { m, u } = b;
    const script = join(u.at, "update-helper.sh");
    const right = limited({});
    for (const way of WAYS) {
      for (const [at, says] of [["  case $mode in\n    restore)", "waiting release broke"], ['  record "$folder/journal"', null]] as const) {
        b.back(way);
        const inside = () => ["prepared", "undo"].map((name) => tree(join(u.at, name)));
        const [before, its, journal] = [everything(m), inside(), u.read("journal")];
        const old = readlinkSync(m.lock);
        writeFileSync(script, broken(right, at));
        const starts = m.zen.starts().length;
        const { code } = await u.start([way, String(gone())]);
        assert.ok(code, `${way}: ${u.log()}`);
        assert.match(u.log(), NEVER_SET);
        if (says) assert.equal(inVain(u), says, `${way}: ${u.log()}`);
        else assert.deepEqual(u.read("journal"), journal, "it's the one before this try");
        assert.deepEqual([everything(m), inside()], [before, its], way);
        assert.equal(m.zen.starts().length - starts, 1, `${way}: Zen is open again`);
        // The install that was cut off has left its lock. One that breaks at its
        // first word never comes to that.
        if (says) assert.ok(!lstatSync(m.lock, { throwIfNoEntry: false }), `${way}: it gives its lock back`);
        else assert.equal(readlinkSync(m.lock), old, way);
        await m.zen.end();
        writeFileSync(script, right);
        await ends(b, way, `a ${way} with a script that doesn't`, b.cuts.env({}));
        // The process of that old lock is gone, so it's free: the next one takes it, and gives it back.
        const [takes, frees] = [`ln -s ${u.read("journal").pid} ${BOOT} ${m.lock}`, `rm -f ${m.lock}`];
        const about = b.cuts.lines().filter((line) => line.endsWith(` ${m.lock}`));
        assert.deepEqual(about, says ? [takes, frees] : [takes, frees, takes, frees], way);
      }
    }
  });

  it("a Zen that's opened while a finish or a put-back is at work, once Zen's profile has the new release: neither goes through, the journal says why, and the next one does", async () => {
    const b = await begun();
    const { m, u } = b;
    const cp = join(m.home, "zen-bin/cp");
    for (const [way, held] of [["finish", "install.sh"], ["restore", "cp"]] as const) {
      b.back("restore");
      // Before the installer's own look at the profile: the new release's, or the old one's, which comes after these copies.
      if (way === "finish") does(m, "install.sh", hold("install.sh"));
      else writeFileSync(cp, `#!/bin/bash\ncase $* in */undo/agents*) ${hold("cp")};; esac\nexec /bin/cp "$@"\n`, { mode: 0o755 });
      const ending = u.start([way, String(gone())]);
      await isHeld(m, held);
      await m.zen.open();
      letGo(m, held);
      assert.equal((await ending).code, 1, u.log());
      assert.equal(inVain(u), "restoring outside zen-open", `${way}: ${u.log()}`);
      assert.ok(u.has("undo/release"));
      await m.zen.end();
      does(m, "install.sh", "");
      rmSync(cp, { force: true });
      await ends(b, way, `a ${way} after that`);
    }
  });

  /** The commands of each way that change the disk, up to the one that notes how it ended: from then on it's over. */
  let counted: Promise<Record<Way, string[]>> | undefined;
  const count = async () => {
    const b = await begun();
    const all = { finish: [] as string[], restore: [] as string[] };
    for (const way of WAYS) {
      b.back(way);
      await ends(b, way, way, b.cuts.env({}));
      const lines = b.cuts.lines();
      all[way] = lines.slice(0, lines.findLastIndex((line) => /^mv -f \S+\/journal\.new /.test(line)) + 1);
      assert.ok(all[way].length > 20, `${way}: ${all[way].length} commands`);
    }
    return all;
  };
  // Between two moves that belong together, and before the records that each installer writes last.
  const POINTS = [/^mv \S+\/release\.new \S+\/release$/, /^mv \S+\/zenius \S+\/\.zenius-old-\d+$/, /^mv \S+\/\.zenius-new-\d+ \S+\/zenius$/, /^mv \S+\/\.zenius\/install\.json\.tmp-\d+ /, /^mv \S+\/cli\.new\.\d+ \S+\/cli$/, /^mv \S+\/agents\.new \S+\/agents$/];
  type Task = { way: Way; at: number; then: Way };
  let tasks: Promise<Task[]> | undefined;
  const list = async () => {
    const all = await (counted ??= count());
    return WAYS.flatMap((way) =>
      all[way].flatMap((line, i): Task[] => {
        const at = i + 1;
        if (EVERY || POINTS.some((point) => point.test(line))) return [{ way, at, then: "finish" }, { way, at, then: "restore" }];
        return at % 12 === 1 ? [{ way, at, then: at % 24 === 1 ? "finish" : "restore" }] : [];
      }),
    );
  };
  const WORKERS = EVERY ? 16 : 8;
  for (let i = 1; i <= WORKERS; i++) {
    it(`before ${EVERY ? "each" : "some"} of the commands that change the disk, from its first change on, or a put-back's: it can be finished then, and put back (${i} of ${WORKERS})`, async (t) => {
      const queue = await (tasks ??= list());
      const b = await begun();
      let done = 0;
      for (let task = queue.shift(); task; task = queue.shift()) {
        const { way, at, then } = task;
        b.back(way);
        const { code } = await b.u.start([way, String(gone())], b.cuts.env({ at }));
        const what = `${way === "finish" ? "an install" : "a put-back"}, cut off at its command ${at}, ${b.cuts.wasCut()}, then ${then}`;
        assert.equal(code, null, `${what}: ${b.u.log()}`);
        assert.ok(b.cuts.wasCut(), what);
        // With no word of why, zenius goes by the computer's start.
        assertLines(b.u, "journal", RECORDS.atWork);
        assert.ok(RECORDS.halfDone.some(b.u.has), what);
        await ends(b, then, what);
        done++;
      }
      t.diagnostic(`${done} cuts`);
    });
  }
});

describe("scripts/update-helper.sh's text", () => {
  const script = (name: string) => readFileSync(join(REPO, "scripts", name), "utf8");
  const module = (name: string) => readFileSync(join(REPO, "runtime/JS/zenius/modules", name), "utf8");
  const found = (text: string, pattern: RegExp) => {
    const match = text.match(pattern);
    assert.ok(match, `nothing in it matches ${pattern}`);
    return match[1];
  };

  it("has the lock of scripts/release-install.sh and its look at an update's records word for word, and the mark of the computer's start that zenius prints", () => {
    const own = script("update-helper.sh");
    for (const [part, holds] of [
      [/^(OWNER='[^]*?^free_lock\(\) \{.*)$/m, /^take_lock\(\) \{$/m],
      [/^(# What an update has on record in its folder, [^]*?^is_half_done\(\) \{.*)$/m, /^is_over\(\) \{$/m],
    ]) {
      assert.match(found(own, part), holds);
      assert.equal(found(own, part), found(script("release-install.sh"), part));
    }
    assert.equal(found(own, /^boot_mark\(\) \{ (.*); \}$/m), found(module("updateready.sys.mjs"), /^export const BOOT = "(.*)";$/m));
  });

  it("takes the job that this zenius writes, and reads each line of it that it needs", () => {
    const text = script("update-helper.sh");
    assert.equal(found(text, /^JOB_FORMAT=(\d+)$/m), found(module("updateready.sys.mjs"), /^export const JOB_FORMAT = (\d+);$/m));
    const job = module("updaterun.sys.mjs");
    const names = [found(job, /^const ALWAYS = \{\n([^]*?)^\};$/m), found(job, /^const SOMETIMES = \{ (.*) \};$/m)].flatMap((part) => [...part.matchAll(/\b([a-z0-9_]+): (?:new RegExp|\/|[A-Z])/g)].map((match) => match[1]));
    // These are zenius's own: the click, when that was, the script's sum, and the computer's start that the job is from.
    const read = found(text, /^ {6}(format \| .*)\)$/m).split(" | ");
    assert.deepEqual(names.filter((name) => !read.includes(name)).sort(), ["at", "boot", "click", "script_sha256"]);
    assert.deepEqual(read.filter((name) => !names.includes(name)), []);
  });

  it("gives Zen 3 minutes to end and the user 10 seconds to open it again, a preparation 3 minutes after a click and 10 without one, and another install 15", () => {
    for (const [name, s] of Object.entries(LIMITS)) assert.match(script("update-helper.sh"), new RegExp(`^(\\w+=\\d+ )?${name}=${s}( |$)`, "m"));
  });

  it("names each of its reasons at its top, by whose fault that is", () => {
    const text = script("update-helper.sh");
    const top = text.slice(0, text.indexOf("\n\n"));
    const reasons = { outside: found(top, /^# {5}outside: ([^]*?)^# {5}release:/m), release: found(top, /^# {5}release: ([^]*?)^# {5}with installed:/m) };
    const installed = top.slice(top.indexOf("#     with installed:\n"));
    const names = (part: string, reason: string) => new RegExp(`^(# +)?${reason} `, "m").test(part);
    const used = [...text.matchAll(/(?:give_up|settle unchanged|settle restored|leave|go_back|tell_why|set --|why=')\s*(outside|release) ([a-z-]+)/g)].map((match) => [match[1], match[2]] as const);
    assert.ok(used.length > 15, `${used.length} uses`);
    for (const [fault, reason] of used) assert.ok(names(reasons[fault as keyof typeof reasons], reason), `${fault} ${reason}`);
    const others = [...text.matchAll(/settle installed '' ([a-z-]+)/g)].map((match) => match[1]);
    assert.deepEqual(others.filter((reason) => !names(installed, reason)), []);
    assert.ok(others.length > 1);
    // zenius's app menu has its words for each that an install can fail for. A put-back is the user's own.
    const said = found(module("../ui/updateprompt.sys.mjs"), /^const WHY = \{\n([^]*?)^\};$/m);
    const failed = [...new Set(used.map(([, reason]) => reason))].filter((reason) => reason !== "put-back");
    assert.deepEqual(failed.filter((reason) => !new RegExp(`^  "?${reason}"?: "`, "m").test(said)), []);
  });

  it("promises there what zenius 0.3.1 goes by, for every later release: which of them another try can help with, and the two ways to go on with an install", () => {
    const text = script("update-helper.sh");
    assert.deepEqual(found(text, /^# - after (.*), all outside, another try can$/m).split(/, | or /), RECORDS.helps);
    assert.deepEqual(JSON.parse(`[${found(module("updaterun.sys.mjs"), /^const TRY_AGAIN = \[(.*)\];$/m)}]`), RECORDS.helps);
    const [finish, restore] = RECORDS.ways;
    assert.ok(text.includes(`\n# zenius 0.3.1 starts each later release's script with ${finish} <process id> or\n# ${restore} <process id> to go on with its install, so these two stay as they are.\n`));
  });
});
