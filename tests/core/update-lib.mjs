// What the tests of zenius's own updates share, tests/core/update-*.test.mjs:
// a check for a new version (modules/updatecheck.sys.mjs) of the test's own in
// the dev Zen, on a zenius home of its own, against the tests' own GitHub on
// this machine (tests/fixtures/releases.mjs).
//
// Each file's before calls startUpdates(), which connects to the instance and
// starts that server; its beforeEach calls freshGitHub(), and its after
// stopUpdates(). `h`, `mock` and `scratch` are live bindings, set by
// startUpdates().
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { LATEST_PATH, release, startReleases } from "../fixtures/releases.mjs";
import { BOOT } from "../lib/update-runs.mjs";
import { setup } from "./lib.mjs";

export const DAY = 24 * 60 * 60 * 1000;
export const T0 = Date.now();
export const CHECK = "zenius.update.check";
export const DEV_URL = "zenius.dev.updateCheckURL";
/** A popup later than any here, so these tests get the badge alone and no doorhanger over the lane's Zen. */
export const QUIET = { popup: { series: "99.0", at: T0 } };
/** 0.4's popup has come up, and said that it installs when Zen quits: the badge alone too, and a quit without a click installs one of that series. */
export const TOLD = { popup: { series: "0.4", at: T0, how: "click" } };
const PRE = `
const UC = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/updatecheck.sys.mjs");
const UR = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/updateready.sys.mjs");
const US = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/updatesource.sys.mjs");
const P = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/updateprompt.sys.mjs").updatePrompt;
const told = () => ({ kind: P.kind, ...P.state(), badge: win.PanelUI.menuButton.getAttribute("badge-status") });
`;
/** What the app menu shows, as start() and look() give it. */
export const NOTHING = { kind: null, version: null, shown: "none", badge: null };
export const badge = version => ({ kind: "public", version, shown: "badge", badge: "zenius-update" });
/** The popup, in front of the user (inZen()). */
export const popup = version => ({ kind: "public", version, shown: "prompt", badge: null });
/** What the app menu's row says it does with a release: the click, or the command (row()). */
export const CLICK = version => `zenius ${version} ready \u2014 quit and update`;
export const COMMAND = version => `zenius ${version} is out \u2014 copy install command`;
/** And with one whose last install failed, for the reason in these words, or didn't finish. `byQuit`: a quit without a click tries it again too. `tried`: a click after it came to nothing, for this reason when it's known. `more` is the file that says more. */
export const FAILED = (version, why, { byClick = true, byQuit = false, more = null } = {}) =>
  [
    `zenius ${version} didn't install.`,
    why,
    byQuit ? "zenius tries again when Zen quits, or now with Quit and update." : byClick ? "Quit and update to try again." : "Copy its install command, for a terminal.",
    more && `More in ${more}`,
  ]
    .filter(Boolean)
    .join(" ");
export const CUT = (version, { byClick = true, tried = false, tryWasCut = false, more = null } = {}) =>
  [
    `${version ? `zenius ${version}` : "An update of zenius"} didn't finish installing.`,
    tryWasCut && "The last try was cut off.",
    tried && `The last try didn't work${tried === true ? "." : `: ${tried}`}`,
    byClick ? "Finish it, or put zenius 0.3.0 back: Zen quits, and opens again by itself." : "Copy the install command, for a terminal.",
    more && `More in ${more}`,
  ]
    .filter(Boolean)
    .join(" ");
/** The popup's buttons (buttons()): for a release or one whose install failed, and the same where neither a quit nor a click may ever do; for one whose install didn't finish; and by the command. */
export const BUTTONS = {
  install: ["Quit and update", "Not now"],
  withCommand: ["Quit and update", "Not now", "Copy its install command, for a terminal"],
  cut: ["Quit and finish", "Not now", "Quit and put zenius 0.3.0 back"],
  command: ["Copy command", "Not now"],
};

export let h;
export let mock;
/** A folder of this file's own, for its homes. */
export let scratch;
let homes = 0;
export const chrome = (code, arg = {}) => h.chrome(`${PRE}\n${code}`, arg);

/** The file's before. */
export async function startUpdates() {
  h = await setup();
  scratch = mkdtempSync(join(tmpdir(), "zenius-update-"));
  mock = await startReleases();
}

/** Before each test: GitHub as it is, with 0.4.0 the latest, and a check that may ask it. */
export async function freshGitHub() {
  mock.reset();
  mock.answer = release("0.4.0");
  // The dev profile turns the check off (scripts/dev/no-outside-traffic.js).
  await setPref(CHECK, true);
  await setPref(DEV_URL, mock.url);
}

/** The file's after. */
export async function stopUpdates() {
  await chrome(
    `P.__check?.stop();
     P.uninstall();
     Services.prefs.setBoolPref(arg[0], false);
     Services.prefs.clearUserPref(arg[1]);`,
    [CHECK, DEV_URL]
  ).catch(() => {});
  await mock?.close();
  await h?.close();
  if (scratch) {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export const setPref = (name, value) => h.chrome(`Services.prefs[typeof arg.value === "string" ? "setStringPref" : "setBoolPref"](arg.name, arg.value);`, { name, value });

/** A zenius home of one case's own, with this check.json in it (an object, or a file's text; null for none). */
export function newHome(state = QUIET) {
  const home = join(scratch, `home-${++homes}`);
  mkdirSync(join(home, "update"), { recursive: true, mode: 0o700 });
  if (state !== null) {
    writeFileSync(join(home, "update", "check.json"), typeof state === "string" ? state : JSON.stringify(state), { mode: 0o600 });
  }
  return home;
}

/** Puts the release that runs in its home, as scripts/release-install.sh does: an update that fails goes back to it. */
export function putRelease(home, version) {
  const at = join(home, "release");
  mkdirSync(join(at, "scripts"), { recursive: true });
  writeFileSync(join(at, "RELEASE"), `version=${version}\ncommit=0123456\n`);
  for (const name of ["install.sh", "install-cli.sh"]) {
    writeFileSync(join(at, "scripts", name), "#!/bin/bash\n", { mode: 0o755 });
  }
}

/** A home's check.json, or null without one. */
export function kept(home) {
  const file = join(home, "update", "check.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

/** What /proc/self/cgroup says of a program in this unit of the user's. */
export const inUnit = name => `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${name}\n`;
/** The service that KDE's launcher makes for a zen-browser, by its name in there: systemd writes the "-" in the app's as \x2d. */
export const KDE_SERVICE = "app-zen\\x2dbrowser@1f2e.service";

/** What a look finds of the Node where an install has what it needs. */
const NODE = { dir: "/node/bin", version: "24.22.2", sandboxed: false, boot: BOOT };

/**
 * Starts a check as the service does on a release's install, as zenius 0.3.0
 * or `running`, at the time `at`, and waits for its first pass, which asks
 * when that's due (the first attempt's wait is 0 here). Returns what the app
 * menu shows. The check before it stops, and takes along what it showed.
 * The home holds the release that runs. This computer has what an install
 * needs, whatever it has, or `tools`: "late" for a Node that doesn't answer in
 * time, and null for one that's gone. With `ownTools`, it's only the Node that
 * this home's own record names. `cgroup` is what /proc/self/cgroup says of Zen.
 * `seams` go in the check, and `files` in what makes a release ready for it.
 */
export const start = ({ home, running = "0.3.0", at = T0, ownTools = false, tools = NODE, cgroup = "", files = {}, ...seams }) => {
  putRelease(home, running);
  return chrome(
    `P.__check?.stop();
     P.uninstall();
     const check = (P.__check = new UC.UpdateCheck({ home: arg.home, running: arg.running }));
     Object.assign(check, { firstMs: 0, now: () => arg.at }, arg.seams);
     check.release.cgroup = async () => arg.cgroup;
     if (!arg.ownTools) check.release.tools = async () => arg.tools;
     Object.assign(check.release, arg.files);
     await check.start();
     return told();`,
    { home, running, at, ownTools, tools, cgroup, files, seams }
  );
};

/** This computer has what an install needs from now on, for a check that began with its `ownTools`, or with other `tools`. */
export const putNodeBack = () => chrome(`P.__check.release.tools = async () => arg;`, NODE);

/** Another pass of the same check, at the time `at`. */
export const look = at =>
  chrome(
    `P.__check.now = () => arg.at;
     await P.__check.look();
     return told();`,
    { at }
  );

/** The words of the app menu's row for the release on offer, or null without one. */
export const row = () =>
  chrome(
    `const id = "appMenu-zenius-update-banner";
     const row = win.document.getElementById(id) ?? win.PanelUI.mainView.querySelector("#" + id);
     return row && !row.hidden ? row.getAttribute("label") : null;`
  );
/** The words on the popup's buttons: the main one, the other one of Zen's, and zenius's own, when that shows. */
export const buttons = () =>
  chrome(
    `const popup = win.document.getElementById("appMenu-zenius-update-notification");
     const own = popup.querySelector("#zenius-update-own");
     return [popup.getAttribute("buttonlabel"), popup.getAttribute("secondarybuttonlabel"), ...(own.hidden ? [] : [own.getAttribute("label")])];`
  );
/** The user is in Zen, where its popups come up. */
export const inZen = () =>
  chrome(
    `if (Services.focus.activeWindow !== win) win.focus();
     for (const end = Date.now() + 5000; Services.focus.activeWindow !== win; ) {
       if (Date.now() > end) throw new Error("Zen's window didn't come to the front");
       await new Promise(r => win.setTimeout(r, 25));
     }`
  );

/** A home where a check found this version at the time `at`, and has it ready. */
export async function knowing(version, at) {
  const home = newHome();
  mock.answer = release(version);
  assert.deepEqual(await start({ home, at }), badge(version));
  mock.requests.length = 0;
  return home;
}

/** How often zenius asked for the latest release, and every path it asked for. */
export const asked = () => mock.requests.filter(r => r.path === LATEST_PATH).length;
export const paths = () => mock.requests.map(r => r.path);

/** Runs `fn`, and returns the address of every request that Zen opened meanwhile as zenius's, wherever it went. */
export async function requestsDuring(fn) {
  await chrome(
    `P.__opened = [];
     P.__watcher = {
       observe(channel) {
         if (channel.QueryInterface(Ci.nsIHttpChannel).getRequestHeader("User-Agent") === "zenius") P.__opened.push(channel.URI.spec);
       },
     };
     Services.obs.addObserver(P.__watcher, "http-on-opening-request");`
  );
  try {
    await fn();
  } finally {
    await chrome(`Services.obs.removeObserver(P.__watcher, "http-on-opening-request");`);
  }
  return chrome(`return P.__opened;`);
}

/** The lines of a job or a result, name=value, as an object. */
export const record = text => Object.fromEntries(text.split("\n").filter(Boolean).map(line => [line.split("=", 1)[0], line.slice(line.indexOf("=") + 1)]));

/** The names in a home's update folder that a click's marker has, an install's folder, or the record of one that couldn't be started ("click", "run", "failed"). */
export function namesOf(home, kind) {
  const folder = join(home, "update");
  const name = { click: /^click-[0-9a-f]{8}\.json$/, run: /^run-[0-9a-f]{8}$/, failed: /^failed-[0-9a-f]{8}\.json$/ }[kind];
  return existsSync(folder) ? readdirSync(folder).filter(each => name.test(each)).sort() : [];
}

/**
 * What the marker of a home's click holds, or null without one. There's one at
 * most, and it names itself. zenius can make it or take it away at any moment:
 * one that's still being written counts as none yet.
 */
export function clickOf(home) {
  const names = namesOf(home, "click");
  assert.ok(names.length <= 1, names.join(", "));
  let text = "";
  try {
    text = names.length ? readFileSync(join(home, "update", names[0]), "utf8") : "";
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (!text) {
    return null;
  }
  const { click, ...holds } = JSON.parse(text);
  assert.equal(`${click}.json`, names[0], "the marker names itself");
  return holds;
}

/**
 * The installs that quits of Zen have started in this home, in their order, as
 * the mock release's script noted them (tests/fixtures/releases.mjs): the
 * folder's name, its job, how many arguments the script had, its process and
 * that one's parent and group, its umask, what it was to do ("install",
 * "finish" or "restore"), the Zen it waits for, and whether it saw that one
 * end. The folder itself may be gone by now.
 */
export function helpers(home) {
  const notes = existsSync(join(home, "helpers")) ? readFileSync(join(home, "helpers"), "utf8").split("\n") : [];
  return notes.flatMap(note => {
    const [, run, facts] = /^(run-\S+) started: (.*)$/.exec(note) ?? [];
    if (!run) {
      return [];
    }
    const [args, pid, parent, group, umask, how, zen] = facts.split(" ");
    const job = record(readFileSync(join(home, `${run}.job`), "utf8"));
    return [
      { run, job, args: Number(args), pid: Number(pid), parent: Number(parent), group: Number(group), umask, how, zen: Number(zen), sawZenEnd: notes.includes(`${run} saw Zen end`) },
    ];
  });
}

/**
 * What Zen's quit, which is over, installs in this home: each release, and
 * whether Zen opens again after it. Every install that zenius started has its
 * script, and that script outlived Zen.
 */
export async function installs(home) {
  const started = namesOf(home, "run");
  const outlived = () => helpers(home).filter(each => each.sawZenEnd).map(({ run }) => run);
  await h.until(() => started.every(run => outlived().includes(run)), 20000).catch(() => {});
  const all = helpers(home);
  // Zen's next start may have cleared one whose script was over by then.
  const runs = [...new Set([...started, ...all.map(({ run }) => run)])];
  assert.deepEqual(outlived().sort(), runs.sort(), "each script that was started ran, and outlived Zen");
  return all.map(({ job }) => ({ version: job.version, reopen: job.reopen === "yes" }));
}

/**
 * The mark of this start of the computer can't be read any more, until the test
 * `t` is over: the programs with which zenius reads it look elsewhere.
 */
export async function unmark(t) {
  await chrome(
    `const { SubprocessImpl } = ChromeUtils.importESModule("resource://gre/modules/subprocess/subprocess_unix.sys.mjs");
     const usual = SubprocessImpl.call;
     P.__marked = () => (SubprocessImpl.call = usual);
     const hidden = text => text.replaceAll("/proc/sys/kernel/random/boot_id", "/nowhere").replaceAll("/usr/sbin/sysctl", "/nowhere");
     SubprocessImpl.call = opts => usual.call(SubprocessImpl, { ...opts, arguments: opts.arguments.map(hidden) });
     if (SubprocessImpl.call === usual) throw new Error("the mark would be read as usual");`
  );
  t.after(() => chrome(`P.__marked();`));
}

/** A script at `path`, whose lines these are. */
export function script(path, ...lines) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, ["#!/bin/sh", ...lines, ""].join("\n"), { mode: 0o755 });
}
let folders = 0;
/** A folder with a node of this version, and an npm that needs it first on PATH. */
export function nodeFolder(version, { npm = "echo 11.6.2" } = {}) {
  const dir = join(scratch, `it's node ${++folders}`, "bin");
  script(join(dir, "node"), `[ "$*" = "-p process.versions.node" ] && echo ${version}`);
  script(join(dir, "npm"), `[ "$*" = --version ] && [ "$(command -v node)" = "$(dirname "$0")/node" ] || exit 1`, npm);
  return dir;
}

/**
 * What the real systemctl does when it's asked for a service's ExitType, by
 * the systemd that's there to answer.
 */
const SYSTEMCTLS = {
  // It has KDE_SERVICE. One that it doesn't know, or not any more, is "main" as well, and no error.
  "systemd 255": [`case $6 in '${KDE_SERVICE}') echo cgroup ;; *) echo main ;; esac`],
  // From before the setting.
  "systemd 249": [],
  "no systemd of the user's": ['echo "Failed to connect to bus: No medium found" >&2', "exit 1"],
  "one that hangs": ["exec sleep 120"],
};
/** A systemctl of the test's own, in a folder of its own, that does as this one of SYSTEMCTLS. It writes down each start, and what it was given. */
export function systemctl(which) {
  const path = join(scratch, `systemctl ${++folders}`, "systemctl");
  script(path, 'echo $$ >>"$0.starts"', `printf '%s\\n' "$*" >>"$0.asked"`, `[ "$1 $2 $3 $4 $5" = "--user show --property=ExitType --value --" ] || exit 64`, ...SYSTEMCTLS[which]);
  const starts = () => linesIn(`${path}.starts`).map(Number);
  return {
    path,
    /** The process ids of its starts so far. */
    starts,
    /** The arguments of each start, as one line. */
    asked: () => linesIn(`${path}.asked`),
    /** After a test, whatever came of it: ends what zenius should have ended by now. */
    async end() {
      for (const pid of starts()) {
        await endProgram(pid);
      }
    },
  };
}

/** The lines of a file that a stand-in writes, none until it has. */
export const linesIn = file => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);

/** Whether the process with this id runs. It has to be one process's own: 0, 1 and less stand for more than one. */
export function runs(pid) {
  assert.ok(Number.isInteger(pid) && pid > 1, `a process's id: ${pid}`);
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** Ends a program of the test's own, and waits until it's gone, for 5 s at most. */
export async function endProgram(pid) {
  if (runs(pid)) {
    process.kill(pid, "SIGKILL");
    await h.until(() => !runs(pid)).catch(() => {});
  }
}

/**
 * The Node on record of a home, in the test's hand. Asked for its version, it
 * counts that start and does what `lines` say, until answers() has its next
 * ones answer. What `lines` start or wait for has to end by itself some day,
 * in case all else fails.
 */
export function handNode(home, ...lines) {
  const node = join(nodeFolder("24.22.2"), "node");
  script(node, 'echo $$ >>"$0.starts"', 'if [ -e "$0.answers" ]; then echo 24.22.2; exit; fi', ...lines);
  mkdirSync(join(home, "agents"));
  symlinkSync(node, join(home, "agents", "node"));
  const ids = name => linesIn(`${node}.${name}`).map(Number);
  return {
    /** The process ids of its starts so far. */
    starts: () => ids("starts"),
    /** That of a program which `lines` started, and wrote to "$0.second". */
    second: () => ids("second"),
    /** Its next starts answer. "$0.answers" is there from now on, which `lines` can wait for. */
    answers: () => writeFileSync(`${node}.answers`, ""),
    /** After a test, whatever came of it: ends what zenius should have ended by now, and what it can't. */
    async end() {
      for (const pid of [...ids("starts"), ...ids("second")]) {
        await endProgram(pid);
      }
    },
  };
}
