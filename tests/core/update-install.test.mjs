// zenius's own update for real. A dev Zen runs an installed release of zenius,
// whose own check finds the next one on the tests' GitHub on this machine
// (tests/fixtures/releases.mjs). Zen quits, and that release's script installs
// it (scripts/update-helper.sh), as on a user's computer. That script's own
// cases are in sdk/test/update-helper.test.ts, with a stand-in for Zen. Here
// Zen is the real one, and so are the check, the click, the quit, both
// releases as scripts/release.sh packs them, and Zen's next start, with what
// its popup and its app menu say of an update that failed or didn't finish.
//
// Everything is in a home of this file's own, the dev profile too, so neither
// the script nor the Zen that it opens reaches anything of the account's. npm,
// which would go to its registry, and sync, which would wait for all of this
// computer's disks, are stand-ins, first on Zen's PATH.
//
// On a Mac so is `open`, with which the script opens Zen there: macOS's own
// gives Zen none of this environment, so it would use the account's own zenius.
// And the dev profile is where the run's other Zens have theirs: a profile is a
// dev one only in the .zenius-dev of Zen's home folder, and that's the account's
// own on a Mac, whatever HOME says.
//
// The tests go on from one another, in this order.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, before, test } from "node:test";

import { Client } from "../../scripts/lib/rpc.mjs";
import { release, startReleases } from "../fixtures/releases.mjs";
import { makeReleases } from "../lib/next-release.mjs";
import { guardHome } from "../lib/scratch-home.mjs";
import { sleep } from "./lib.mjs";

const MAC = process.platform === "darwin";
const NAME = `${process.env.ZENIUS_INSTANCE ?? "coretest"}-upd`;

let scratch;
/** HOME here, and what's in it, but for the profile on a Mac. */
let home;
let updates;
let profile;
/** The home folder that Zen goes by. */
let zensHome;
let env;
let mock;
/** The release that's installed first, and the next one. */
let old;
let next;

function run(command, args) {
  const { status, stdout, stderr, error } = spawnSync(command, args, { cwd: home, encoding: "utf8", env });
  return { status, out: `${error?.message ?? ""}${stdout}${stderr}` };
}
function zenDev(...args) {
  const { status, out } = run(process.env.ZENIUS_DEV, [NAME, ...args]);
  assert.equal(status, 0, `zen-dev.sh ${args.join(" ")}: ${out}`);
  if (args[0] === "start") {
    // Where it finds one that runs already, it starts none.
    assert.match(out, / started \(pid \d+\)/);
  }
  return out.trim();
}
/** A release's install by hand, with its own one-step installer. */
function byHand({ pkg, installer }) {
  const { status, out } = spawnSync("bash", [installer, "--profile", profile], { cwd: home, encoding: "utf8", env: { ...env, ZENIUS_RELEASE_URL: pkg } });
  assert.equal(status, 0, out);
}
async function until(what, check, ms = 60000) {
  for (const end = Date.now() + ms; ; await sleep(50)) {
    const got = await check();
    if (got) {
      return got;
    }
    assert.ok(Date.now() < end, `${what}, within ${ms / 1000} s`);
  }
}
const alive = pid => /^[^Z]/.test(spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());
/** What a process was started with, by the names: its environment, but for what a shell sets for itself, and its umask. On Linux: a Mac has no /proc, and its open gives Zen an environment of macOS's. */
function startedWith(pid) {
  const lines = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter(line => line && !/^(_|SHLVL|PWD|OLDPWD)=/.test(line));
  const [umask] = /^Umask:.*$/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
  return new Map([...lines, umask].map(line => [line.split(/[=:]/, 1)[0], line]));
}

/** The folders of the updates that are on record. */
const runs = () => (existsSync(updates) ? readdirSync(updates).filter(name => name.startsWith("run-")).map(name => join(updates, name)) : []);
/** How each update so far has ended, and its process: its journal by then, which the stand-in of sync keeps. */
const ends = () =>
  (existsSync(join(home, "journals")) ? readFileSync(join(home, "journals"), "utf8") : "")
    .split("end=yes\n")
    .map(text => Object.fromEntries(text.split("\n").filter(Boolean).map(line => line.split("="))))
    .filter(({ outcome }) => outcome)
    .map(({ outcome, fault, reason, pid }) => ({ how: [outcome, fault, reason].filter(Boolean).join(" "), pid: Number(pid) }));
/** The `nth` update of this file ends like this, and so does its process. */
async function assertEnds(nth, how) {
  const end = await until(`update ${nth} ends`, () => ends()[nth - 1], 120000);
  assert.equal(end.how, how);
  await until("its script is gone", () => !alive(end.pid));
  assert.equal(ends().length, nth);
}
/** What zenius's own check has on record, by one of its names. */
const kept = name => JSON.parse(readFileSync(join(updates, "check.json"), "utf8"))[name];
/** Once Zen has started again, nothing tells of an earlier click or install any more, but for the installs in these folders. */
const assertCleared = (...kept) => {
  const names = kept.map(folder => basename(folder)).sort();
  return until("the records go", () => readdirSync(updates).filter(name => /^(click|run|failed)-/.test(name)).sort().join() === names.join());
};

/** The Zen that has the profile, once its zenius answers: its process, the zenius that runs in it, and its chrome code. */
async function zen() {
  const client = await until("zenius answers", async () => {
    const each = new Client(net.createConnection(join(home, ".zenius/run", `${NAME}.sock`)), { callTimeout: 30000 });
    return each.ready(5000).then(() => each, () => null);
  });
  const chrome = (code, arg) => client.call("dev.evalChrome", { code, arg });
  const { runtimeVersion: version } = await client.call("browser.version");
  // The user is in it, where its popups come up.
  const { pid, own } = await chrome(
    `for (const end = Date.now() + 10000; Services.focus.activeWindow !== win; await new Promise(r => win.setTimeout(r, 25))) {
       if (Date.now() > end) throw new Error("Zen's window didn't come to the front");
       win.focus();
     }
     return { pid: Services.appinfo.processID, own: Services.dirsvc.get("Home", Ci.nsIFile).path };`
  );
  if (!MAC) {
    assert.equal(own, home, "Zen goes by HOME");
  }
  zensHome = own;
  return { pid, version, chrome, close: () => client.close() };
}
/**
 * What zenius shows of the next release, as Zen's start left it, or with `looks`
 * once zenius has looked for a new release, as it does each day: the popup, or
 * the badge alone, the words of the app menu's row, and those on the popup's
 * third button, when it has that.
 */
async function offer({ chrome }, { looks = false } = {}) {
  const { kind, version, ...rest } = await chrome(
    `const { updatePrompt } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/updateprompt.sys.mjs");
     const isUp = () => service.updateCheck && (arg || updatePrompt.kind);
     for (const end = Date.now() + 20000; !isUp() && Date.now() < end; ) await new Promise(r => win.setTimeout(r, 50));
     if (arg) {
       service.updateCheck.firstMs = 0;
       await service.updateCheck.look();
     }
     const id = "appMenu-zenius-update-banner";
     const row = win.document.getElementById(id) ?? win.PanelUI.mainView.querySelector("#" + id);
     const own = win.document.getElementById("zenius-update-own");
     const words = each => (each && !each.hidden ? each.getAttribute("label") : null);
     return { kind: updatePrompt.kind, ...updatePrompt.state(), row: words(row), own: words(own) };`,
    looks
  );
  assert.deepEqual([kind, version], ["public", next.version]);
  return rest;
}
/** zenius looks for a new release, and has the next one ready for a click. */
async function offered(zen, shown = "badge") {
  assert.deepEqual(await offer(zen, { looks: true }), { shown, row: `zenius ${next.version} ready \u2014 quit and update`, own: null });
}
/** Zen's own log, since its last start. */
const zensLog = () => {
  const file = join(home, ".zenius-dev/logs", `${NAME}.log`);
  return existsSync(file) ? readFileSync(file, "utf8") : "";
};
/** An install's log, as the app menu names it: from Zen's home folder on, if it's in there. */
const logOf = folder => join(folder, "log").replace(`${zensHome}/`, "~/");
/** What zenius shows once two quits in a row have come to nothing: of the last one, in this folder, whose script was stopped. Then there's the install command as well. */
const stopped = folder => ({
  shown: "prompt",
  row: `zenius ${next.version} didn't install. Something ended it before it began. zenius tries again when Zen quits, or now with Quit and update. More in ${logOf(folder)}`,
  own: "Copy its install command, for a terminal",
});
/** What zenius shows of an install that didn't finish, in this folder. `tried`: a click after that came to nothing, and why. */
const cutOff = (folder, tried = "") => ({
  shown: "prompt",
  row: `zenius ${next.version} didn't finish installing. ${tried && `The last try didn't work: ${tried} `}Finish it, or put zenius ${old.version} back: Zen quits, and opens again by itself. More in ${logOf(folder)}`,
  own: `Quit and put zenius ${old.version} back`,
});
/**
 * The user quits, a moment after this call answers: by the app menu's Quit, by
 * the popup's main button, or by its own one for the old release ("own"). Then
 * Zen ends.
 */
async function quits({ pid, chrome, close }, { click = false } = {}) {
  await chrome(
    `const { setTimeout: later } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
     const { AppMenuNotifications } = ChromeUtils.importESModule("resource://gre/modules/AppMenuNotifications.sys.mjs");
     later(() => {
       if (arg === "own") win.document.getElementById("zenius-update-own").click();
       else if (arg) AppMenuNotifications.callMainAction(win, AppMenuNotifications.notifications.find(each => each.id === "zenius-update"), true);
       else win.document.getElementById("cmd_quitApplication").doCommand();
     }, 200);
     return true;`,
    click
  );
  await until("Zen ends", () => !alive(pid));
  close();
}

/** Where an install puts things, but for its own record in the profile, which has its time. */
const PLACES = () => [join(profile, "chrome/JS"), join(home, ".zenius/release"), join(home, ".zenius/cli"), join(home, ".zenius/agents")];
/** Copies of all that. @returns {() => void} it's all the same as now */
function keep() {
  const copies = mkdtempSync(join(scratch, "kept-"));
  const places = PLACES().map((place, i) => [join(copies, String(i)), place]);
  for (const [copy, place] of places) {
    cpSync(place, copy, { recursive: true, verbatimSymlinks: true });
  }
  return () => {
    for (const [copy, place] of places) {
      const { status, out } = run("diff", ["-r", "--no-dereference", "-x", "install.json", copy, place]);
      assert.equal(status, 0, out);
    }
  };
}
/** All that there is of the zenius that runs is of this release: the runtime, the command and the release in its home. */
function assertInstalled(release, { version }) {
  assert.equal(version, release.version);
  assert.match(readFileSync(join(home, ".zenius/release/RELEASE"), "utf8"), new RegExp(`^version=${release.version}$`, "m"));
  assert.equal(existsSync(join(profile, "chrome/JS/zenius/modules/added.sys.mjs")), release === next);
  assert.equal(existsSync(join(profile, "chrome/JS/agent-sidebar/pencil.svg")), release === old);
  const { status, out } = run(join(home, ".local/bin/zenius"), ["--version"]);
  assert.equal(status, 0, out);
  assert.ok(out.includes(release.version), out);
}

/**
 * The user clicks Quit and update, and the computer goes off as the new
 * release's installer comes to the command, with the runtime in Zen's profile
 * already. The script and all that it has under way end one by one, from it on.
 *
 * @returns {Promise<string>} the folder of that install
 */
async function cutHalfway(zen) {
  const earlier = runs();
  const waiting = join(home, "installing");
  writeFileSync(join(home, "does.install-cli.sh"), `echo $$ >"${waiting}"; while [ -e "${waiting}" ]; do /bin/sleep 0.1; done\n`);
  await quits(zen, { click: true });
  const last = Number(await until("its installer comes to the command", () => existsSync(waiting) && readFileSync(waiting, "utf8").trim(), 120000));
  const [folder, ...more] = runs().filter(each => !earlier.includes(each));
  assert.deepEqual(more, []);
  const script = Number(/^pid=(\d+)$/m.exec(readFileSync(join(folder, "journal"), "utf8"))[1]);
  const says = (name, pid) => spawnSync("ps", ["-ww", "-o", `${name}=`, "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  assert.ok(says("args", script).includes(`${folder}/update-helper.sh`));
  // Each is certainly one of them: it's the parent of the next one, up to the script.
  const all = [last];
  while (all[0] !== script && all.length < 10) {
    all.unshift(Number(says("ppid", all[0])));
  }
  assert.ok(all[0] === script && all.every(pid => Number.isInteger(pid) && pid > 1), all.join(", "));
  for (const pid of all) {
    process.kill(pid, "SIGKILL");
    await until("it's gone", () => !alive(pid));
  }
  rmSync(waiting);
  rmSync(join(home, "does.install-cli.sh"));
  assert.deepEqual(["undo/release/RELEASE", "prepared/begun", "result"].map(name => existsSync(join(folder, name))), [true, true, false]);
  return folder;
}

/** What the updates' scripts wrote: the last lines of each journal and log, of those still there and of all that sync's stand-in kept. */
const written = () =>
  [join(home, "journals"), join(home, "logs"), ...runs().flatMap(folder => [join(folder, "journal"), join(folder, "log")])]
    .filter(existsSync)
    .map(file => `${file.slice(home.length + 1)}: ${readFileSync(file, "utf8").split("\n").slice(-60).join("\n")}`);
let failed = false;
/** A test that says, if it fails, what the updates' scripts and Zen wrote. */
const updateTest = (name, fn) =>
  test(name, async t => {
    try {
      await fn(t);
    } catch (e) {
      failed = true;
      const zens = `Zen: ${zensLog().split("\n").slice(-60).join("\n")}`;
      for (const text of [...written(), zens]) {
        t.diagnostic(text);
      }
      throw e;
    }
  });

before(async () => {
  // Short: a socket's path has a limit, and a Mac's own temporary folder takes half of it. Its /tmp is a link.
  scratch = realpathSync(mkdtempSync(join(MAC ? "/tmp" : tmpdir(), "zu-")));
  home = join(scratch, "home");
  updates = join(home, ".zenius/update");
  const [bin, node] = [join(home, "bin"), join(home, "it's node/bin")];
  for (const dir of [bin, node]) {
    mkdirSync(dir, { recursive: true });
  }
  const standIn = (path, ...lines) => writeFileSync(path, ["#!/bin/sh", ...lines, ""].join("\n"), { mode: 0o755 });
  symlinkSync(process.execPath, join(node, "node"));
  standIn(
    join(node, "npm"),
    'if [ "$*" = --version ]; then echo 11.6.2; exit; fi',
    'echo "$*" >>"$HOME/npm.log"',
    "mkdir -p node_modules/@agentclientprotocol/claude-agent-acp node_modules/@agentclientprotocol/codex-acp"
  );
  // sync's keeps what the update has on record by then. With the file "holding" there, one that's about to run its installer waits for the test.
  standIn(
    join(bin, "sync"),
    'run=$(ls -td "$HOME"/.zenius/update/run-*/journal | head -n 1)',
    'cat "$run" >>"$HOME/journals"',
    'cat "${run%journal}log" >>"$HOME/logs"',
    'if [ -e "$HOME/holding" ] && grep -q "^step=installing$" "$run"; then echo $$ >"$HOME/holding"; while [ -e "$HOME/holding" ]; do /bin/sleep 0.1; done; fi'
  );
  standIn(join(bin, "curl"), 'echo "$*" >>"$HOME/curl.log"', "exit 7");
  // With the file "copying" there, the script's copy of the sidebar's agents waits for the test, which ends both.
  standIn(join(bin, "cp"), 'case $* in */undo.new/agents) if [ -e "$HOME/copying" ]; then echo $$ >"$HOME/copying"; while [ -e "$HOME/copying" ]; do /bin/sleep 0.1; done; fi ;; esac', 'exec /bin/cp "$@"');
  // The script gives the user ten seconds to open Zen again. With the file "slow" there, they're over once it's gone.
  standIn(join(bin, "sleep"), 'if [ "$1" = 10 ] && [ -e "$HOME/slow" ]; then while [ -e "$HOME/slow" ]; do /bin/sleep 0.1; done; exit; fi', 'exec /bin/sleep "$@"');
  if (MAC) {
    // It passes the script's environment on, but for Gecko's own names, and macOS's umask.
    const [, gecko] = /^GECKO='(.*)'$/m.exec(readFileSync(new URL("../../scripts/update-helper.sh", import.meta.url), "utf8"));
    const starts = '"$app/Contents/MacOS/zen" "$@" </dev/null >/dev/null 2>&1 &';
    standIn(join(bin, "open"), '[ "$1" = -n ] || exit 1', "app=$2", "shift 2", '[ "$1" != --args ] || shift', `unset ${gecko}`, "umask 022", starts);
  }

  mock = await startReleases();
  const prefs = {
    "zenius.update.check": true,
    "zenius.dev.updateCheckURL": mock.url,
    // A run of the tests can be a systemd service, with this Zen in it.
    "zenius.dev.updateCgroup": join(home, "no-cgroup"),
  };
  const setPrefs = more => writeFileSync(join(home, "prefs.js"), Object.entries({ ...prefs, ...more }).map(([name, value]) => `user_pref("${name}", ${JSON.stringify(value)});\n`).join(""));
  env = {
    ...process.env,
    HOME: home,
    ZENIUS_HOME: join(home, ".zenius"),
    PATH: `${node}:${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    ZEN_BIN: MAC ? undefined : (process.env.ZEN_BIN ?? join(homedir(), "opt/zen-1.25b/zen")),
    ZENIUS_INSTALLED: "1",
    ZENIUS_DEV_PREFS: join(home, "prefs.js"),
  };
  guardHome(env, "an update in a dev Zen");
  if (MAC) {
    env.ZENIUS_DEV_HOME = realpathSync(process.env.ZENIUS_DEV_HOME ?? join(homedir(), ".zenius-dev"));
    // The installers look for it in HOME.
    symlinkSync(env.ZENIUS_DEV_HOME, join(home, ".zenius-dev"));
    // The .app that dev Zens run there: it has fx-autoconfig's two files, which the installer looks for.
    const { status, stdout, stderr } = spawnSync(process.env.ZENIUS_DEV, ["--app", "path"], { cwd: home, encoding: "utf8", env });
    assert.equal(status, 0, stderr);
    env.ZEN_APP = dirname(dirname(dirname(stdout.trim())));
    // What a run that was cut off left of this profile.
    zenDev("reset");
  }

  mkdirSync(join(scratch, "releases"));
  ({ old, next } = makeReleases(join(scratch, "releases")));
  mock.answer = release(next.version);
  mock.files.set(next.version, Object.fromEntries([next.pkg, next.installer].map(file => [basename(file), readFileSync(file)])));
  profile = zenDev("path");
  mkdirSync(profile, { recursive: true });
  byHand(old);
  // zenius takes the test's address for GitHub's only in a dev profile. In any
  // other its check would go to GitHub itself, so it's off until that's known.
  setPrefs({ "zenius.update.check": false });
  const start = run(process.env.ZENIUS_DEV, [NAME, "start"]);
  const listens = zensLog().split("\n").find(line => line.includes("listening on "));
  zenDev("stop");
  assert.ok(listens?.includes(", dev=true)"), `zenius doesn't take ${profile} for a dev profile: ${listens ?? start.out}`);
  setPrefs();
});
after(async () => {
  if (home) {
    // After a test that failed, a script may be at work still, and would open a Zen here again.
    const journals = () => runs().map(folder => join(folder, "journal")).filter(existsSync);
    for (const name of ["slow", "copying", "holding", "installing"]) {
      rmSync(join(home, name), { force: true });
    }
    await until("the scripts are gone", () => !journals().some(file => alive(/^pid=(\d+)$/m.exec(readFileSync(file, "utf8"))?.[1]))).catch(() => {});
    if (failed) {
      // All of it goes with this home.
      console.log(["after the failure, once the scripts had ended:", ...written()].join("\n"));
    }
    run(process.env.ZENIUS_DEV, [NAME, "reset"]);
  }
  await mock?.close();
  if (scratch) {
    if (MAC) {
      // The link alone, and first, so that nothing below can go through it.
      rmSync(join(home, ".zenius-dev"), { force: true });
    }
    // Zen's other processes end after it, and may write until then.
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

updateTest("the user quits Zen and has it open again within ten seconds: nothing installs, and that Zen goes on", async () => {
  zenDev("start");
  const first = await zen();
  assertInstalled(old, first);
  await offered(first, "prompt");
  await until("it's on record that the popup came up", () => kept("popup")?.how === "click");
  const assertSame = keep();
  writeFileSync(join(home, "slow"), "");
  await quits(first);
  zenDev("start");
  const again = await zen();
  rmSync(join(home, "slow"));
  await assertEnds(1, "unchanged outside zen-open");
  assertSame();
  assert.equal(again.version, old.version);
  assert.ok(alive(again.pid));
  again.close();
});

updateTest("at the next quit the computer goes off while the script copies what it's about to replace: nothing has changed, and Zen's next start takes those copies away, and says so of the second quit in a row", async () => {
  const before = await zen();
  await offered(before);
  const assertSame = keep();
  const earlier = runs();
  writeFileSync(join(home, "copying"), "");
  await quits(before);
  const copying = Number(await until("it copies the agents", () => readFileSync(join(home, "copying"), "utf8").trim(), 120000));
  const [folder, ...more] = runs().filter(each => !earlier.includes(each));
  assert.deepEqual(more, []);
  const script = Number(/^pid=(\d+)$/m.exec(readFileSync(join(folder, "journal"), "utf8"))[1]);
  // Each is certainly the one that's meant, and the script goes first: it hears nothing of the other's end.
  for (const [pid, what] of [[script, `${folder}/update-helper.sh`], [copying, `${folder}/undo.new/agents`]]) {
    assert.ok(pid > 1 && spawnSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8" }).stdout.includes(what), what);
    process.kill(pid, "SIGKILL");
    await until("it's gone", () => !alive(pid));
  }
  rmSync(join(home, "copying"));
  const isThere = name => existsSync(join(folder, name));
  assert.deepEqual(["undo.new/release/RELEASE", "undo.new/agents", "undo", "prepared/ready", "prepared/begun", "result"].map(isThere), [true, false, false, true, false, false]);
  assertSame();

  zenDev("start");
  const started = await zen();
  assert.deepEqual(await offer(started), stopped(folder));
  await until("it's on record that this popup came up", () => kept("told")?.name === basename(folder));
  await until("the copies are gone", () => !isThere("undo.new") && !isThere("prepared"));
  assert.deepEqual(readdirSync(folder).sort(), ["job", "journal", "log", "started", "update-helper.sh"]);
  await assertCleared(...earlier, folder);
  assert.equal(ends().length, 1, "it never came to an end");
  assertInstalled(old, started);
  started.close();
});

updateTest("the user only quits Zen once more: the release installs, Zen stays closed, and its next start has the new zenius", async () => {
  const before = await zen();
  const [folder] = runs().filter(each => !/^outcome=/m.test(readFileSync(join(each, "journal"), "utf8")));
  assert.deepEqual(await offer(before), stopped(folder));
  await quits(before);
  await assertEnds(2, "installed");
  assert.equal(run(process.env.ZENIUS_DEV, [NAME, "status"]).out, `${NAME} not running\n`);
  zenDev("start");
  const started = await zen();
  assertInstalled(next, started);
  await assertCleared();
  await until("it's on record that this one has run", () => kept("ran") === next.version);
  await quits(started);
  assert.deepEqual(runs(), [], "with no newer one, a quit installs nothing");
});

updateTest("the user goes back by hand: the new release is offered again, and their own quits leave it alone", async () => {
  byHand(old);
  zenDev("start");
  const back = await zen();
  assertInstalled(old, back);
  await offered(back);
  const assertSame = keep();
  await quits(back);
  assert.deepEqual([runs(), ends().length], [[], 2]);
  assertSame();
  zenDev("start");
  const again = await zen();
  assertInstalled(old, again);
  assert.equal(kept("ran"), next.version);
  again.close();
});

updateTest("Quit and update, and the new release's install fails: the old one is back, and Zen opens again with it", async () => {
  const before = await zen();
  await offered(before);
  const assertSame = keep();
  const was = MAC ? null : startedWith(before.pid);
  writeFileSync(join(home, "does.install-cli.sh"), "exit 1\n");
  await quits(before, { click: true });
  await assertEnds(3, "restored release install");
  const reopened = await zen();
  assert.notEqual(reopened.pid, before.pid);
  if (!MAC) {
    // By their names alone, whatever this computer has in its environment.
    const is = startedWith(reopened.pid);
    assert.deepEqual([...new Set([...was.keys(), ...is.keys()])].filter(name => was.get(name) !== is.get(name)), [], "it was started as the Zen that quit was, without what Gecko has added since");
  }
  assertSame();
  assertInstalled(old, reopened);
  const [folder, ...more] = runs();
  assert.deepEqual(more, []);
  const line = `zenius ${next.version} didn't install. Its installer failed, so the old release is still in place. Quit and update to try again. More in ${logOf(folder)}`;
  assert.deepEqual(await offer(reopened), { shown: "prompt", row: line, own: null });
  assert.match(readFileSync(join(folder, "log"), "utf8"), /the installer ended with 1$/m);
  await assertCleared(folder);
  await until("it's on record that this popup came up", () => kept("told")?.name === basename(folder));

  // From now on the user's own quits leave it at that, and the line stays, without a popup.
  await quits(reopened);
  assert.deepEqual(runs(), [folder]);
  zenDev("start");
  const again = await zen();
  assertInstalled(old, again);
  assert.deepEqual(await offer(again), { shown: "badge", row: line, own: null });
  assert.equal(ends().length, 3);
  again.close();
});

updateTest("Quit and update again, and it installs: Zen opens by itself with the new release", async () => {
  const before = await zen();
  rmSync(join(home, "does.install-cli.sh"));
  await quits(before, { click: true });
  await assertEnds(4, "installed");
  const reopened = await zen();
  assertInstalled(next, reopened);
  await assertCleared();
  assert.equal(existsSync(join(home, "curl.log")), false);
  await quits(reopened);
});

updateTest("the computer goes off with the new runtime in, and not the command yet: Zen's next start says so, and a click there puts the old release back", async () => {
  byHand(old);
  zenDev("start");
  const before = await zen();
  await offered(before);
  const assertSame = keep();
  const folder = await cutHalfway(before);
  zenDev("start");
  const mixed = await zen();
  assert.equal(mixed.version, next.version);
  assert.ok(run(join(home, ".local/bin/zenius"), ["--version"]).out.includes(old.version), "the old command");
  assert.deepEqual(await offer(mixed), cutOff(folder));
  // The user's own quits change nothing about it.
  await quits(mixed);
  zenDev("start");
  const still = await zen();
  assert.deepEqual(await offer(still), cutOff(folder));
  assert.equal(ends().length, 4);

  await quits(still, { click: "own" });
  await assertEnds(5, "restored outside put-back");
  const reopened = await zen();
  assert.notEqual(reopened.pid, still.pid);
  assertSame();
  assertInstalled(old, reopened);
  await assertCleared();
  await offered(reopened);
  // They have just taken that release back, so their own quits leave it alone from now on.
  await quits(reopened);
  assert.deepEqual([runs(), ends().length], [[], 5]);
  zenDev("start");
});

updateTest("the same again: the user opens Zen by hand while a click there finishes it, so that comes to nothing, and Zen says why at zenius's next look; the next click finishes it, with what's on this computer, and Zen opens by itself with the new release", async t => {
  const before = await zen();
  await offered(before);
  const folder = await cutHalfway(before);
  rmSync(join(home, "npm.log"));
  mock.requests.length = 0;
  zenDev("start");
  const mixed = await zen();
  assert.deepEqual(await offer(mixed), cutOff(folder));

  // The script has looked at the profile, and waits as it's about to run its installer, which looks again.
  const holding = join(home, "holding");
  writeFileSync(holding, "");
  await quits(mixed, { click: true });
  await until("it's about to run its installer", () => readFileSync(holding, "utf8").trim(), 120000);
  const from = Date.now();
  zenDev("start");
  const opened = await zen();
  t.diagnostic(`the Zen that the user opened meanwhile answered after ${Date.now() - from} ms`);
  assert.deepEqual([opened.version, ends().length], [next.version, 5], "with the runtime that was in by then, while the script still waits");
  rmSync(holding);
  const journal = () => readFileSync(join(folder, "journal"), "utf8");
  await until("the script gives up", () => /^reason=/m.test(journal()) && !alive(/^pid=(\d+)$/m.exec(journal())[1]), 120000);
  assert.match(journal(), /^step=restoring\nfault=outside\nreason=zen-open\nend=yes\n/m);
  assert.deepEqual(await offer(opened, { looks: true }), cutOff(folder, "Zen was open again."));
  await quits(opened, { click: true });
  await assertEnds(6, "installed");
  const reopened = await zen();
  assertInstalled(next, reopened);
  await assertCleared();
  assert.equal(await reopened.chrome(`return ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/updateprompt.sys.mjs").updatePrompt.kind;`), null, "nothing is left to tell");
  assert.deepEqual([mock.requests.length, existsSync(join(home, "npm.log")), existsSync(join(home, "curl.log"))], [0, false, false]);
  reopened.close();
});
