// What Zen's quit starts of a public release that's on offer
// (modules/updaterun.sys.mjs, called by updatecheck.sys.mjs at the quit), and
// the records it goes by: the script of the release itself, with a job that
// says all it needs, once, and only when nothing speaks against it. Then what
// those records say afterwards: whether a quit may start another install and an
// older release may go from disk, and whether the records themselves may go. The
// cases of that are the installer's too (tests/lib/update-runs.mjs). Last, what
// the app menu says of them at Zen's next start: of an install that failed, or
// that was cut off halfway, which a click finishes or takes back.
//
// Zen runs on here: each case calls what the quit calls. The real quits are
// update-quit-public.test.mjs's. The release's script is a stand-in that notes
// how it was started (tests/fixtures/releases.mjs).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { release, releaseFiles, sha256, updateHelper } from "../fixtures/releases.mjs";
import { BOOT, EARLIER, GONE, JOB_LINES, makeRun, RECORDS, recordText, RUNS, THERE, theRun } from "../lib/update-runs.mjs";
import {
  badge,
  BUTTONS,
  buttons,
  CHECK,
  chrome,
  CLICK,
  clickOf,
  COMMAND,
  CUT,
  DAY,
  endProgram,
  FAILED,
  freshGitHub,
  h,
  helpers,
  inUnit,
  inZen,
  KDE_SERVICE,
  kept,
  linesIn,
  look,
  mock,
  namesOf,
  newHome,
  NOTHING,
  popup,
  putNodeBack,
  record,
  row,
  runs,
  scratch,
  script,
  setPref,
  start,
  startUpdates,
  stopUpdates,
  systemctl,
  T0,
  TOLD,
  unmark,
} from "./update-lib.mjs";

const HELPER = updateHelper({ waits: false });
const PACKAGE = "zenius-0.4.0.tar.gz";
const UPDATE_RUN = `const { UpdateRun } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/updaterun.sys.mjs");`;
const mode = path => statSync(path).mode & 0o777;
const inUpdate = (home, ...names) => join(home, "update", ...names);
/** The release's folder in this home. */
const folderOf = (home, version = "0.4.0") => readdirSync(inUpdate(home)).filter(name => new RegExp(`^${version.replaceAll(".", "\\.")}-[0-9a-f]{8}$`).test(name)).map(name => inUpdate(home, name))[0];
/** All that's at a path and below it, links not followed: kinds and modes, and bytes or a link's target. */
function picture(path) {
  const at = lstatSync(path, { throwIfNoEntry: false });
  if (!at) {
    return null;
  }
  const kind = at.isSymbolicLink() ? "link" : at.isDirectory() ? "folder" : "file";
  const holds = { link: () => null, folder: () => Object.fromEntries(readdirSync(path).sort().map(name => [name, picture(join(path, name))])), file: () => sha256(readFileSync(path)) }[kind]();
  return [kind, (at.mode & 0o777).toString(8), at.ino, holds];
}

before(async () => {
  await startUpdates();
  await chrome(`P.__quitZen = P.quitZen;`);
});
beforeEach(async () => {
  await freshGitHub();
  onGitHub("0.4.0");
  await quits("goes");
});
after(async () => {
  await chrome(`P.__stay = true; P.quitZen = P.__quitZen;`).catch(() => {});
  await stopUpdates();
});

/**
 * How the quits go that a click asks for from here on. "goes": Zen quits, for
 * all that the click can tell. "asks": a question is up until stay(), and then
 * Zen stays open.
 */
const quits = how =>
  chrome(
    `P.__asked = 0;
     P.__stay = false;
     P.quitZen = () => {
       P.__asked++;
       if (arg === "asks") Services.tm.spinEventLoopUntil("zenius's test: a question is up", () => P.__stay);
       return arg === "goes";
     };`,
    how
  );
/** How many quits Zen was asked for since. */
const asked = () => chrome(`return P.__asked;`);
const stay = () => chrome(`P.__stay = true;`);
/** The user presses Quit and update, in the popup or the menu, or zenius's own button in the popup: it puts the old release back, or copies the install command. */
const press = () => chrome(`ChromeUtils.importESModule("resource://gre/modules/AppMenuNotifications.sys.mjs").AppMenuNotifications.callMainAction(win, P.current, false);`);
const pressOwn = () => chrome(`win.document.getElementById("zenius-update-own").click();`);
/** No click is under way any more, and each marker that had to go is gone. */
async function settled() {
  await h.until(async () => !(await chrome(`return P.quitting;`)), 15000);
  await chrome(`await P.__check.run.forgotten;`);
}

/** A home where 0.4.0 is on offer for a click, and has had its popup. */
async function offered(home = newHome(TOLD)) {
  assert.deepEqual(await start({ home }), badge("0.4.0"));
  assert.equal(await row(), CLICK("0.4.0"));
  return home;
}
/** The same, with a script that runs on for a while: it waits for this Zen to end. */
async function offeredWaiting(t) {
  mock.files.set("0.4.0", releaseFiles("0.4.0", { inside: { "scripts/update-helper.sh": updateHelper() } }));
  const home = await offered();
  t.after(async () => {
    for (const { pid } of helpers(home)) {
      await endProgram(pid);
    }
  });
  return home;
}
/** The user presses Quit and update, or the button that `which` presses, and Zen goes through with it, but for its end. @returns {Promise<string>} the click's name */
async function clicked(home, which = press) {
  const before = namesOf(home, "click");
  await quits("goes");
  await which();
  await h.until(async () => (await asked()) === 1, 15000);
  const [name, ...more] = namesOf(home, "click").filter(each => !before.includes(each));
  assert.deepEqual(more, []);
  return name.slice(0, -".json".length);
}
/** What Zen's quit does once it's final. The check is over then, as Zen is. */
const quit = async () => {
  logged = updateLog().length;
  await chrome(`await P.__check.atQuit(); return true;`);
};
const updateLog = () => h.instanceLog(/update: /);
let logged = 0;
/** What zenius logged after these words since the last quit began, or undefined. */
const said = words => updateLog().slice(logged).find(line => line.includes(words))?.split(words)[1];
/** Why that quit installed nothing by intent, and why its start of an install failed. */
const reason = () => said("doesn't install at this quit, since ");
const failure = () => said("didn't start: ");
/** What's left of a start that failed: one record, which names itself, with this version and reason. */
function assertOnRecord(home, { version = "0.4.0", click, reason = "not-started", error = failure() } = {}, what) {
  const names = namesOf(home, "failed");
  assert.equal(names.length, 1, what);
  const { at, ...says } = JSON.parse(readFileSync(inUpdate(home, names[0]), "utf8"));
  assert.deepEqual(says, { failed: names[0].slice(0, -".json".length), version, ...(click && { click }), reason, error }, what);
  assert.ok(Math.abs(Date.now() / 1000 - at) < 60, `${at}`);
  assert.equal(mode(inUpdate(home, names[0])), 0o600, what);
}
/** All that's in zenius's folder here but for that. */
const besides = home => readdirSync(inUpdate(home)).filter(name => !namesOf(home, "failed").includes(name));
/** The one install that was started in this home, with what its script noted. */
async function started(home) {
  await h.until(() => helpers(home).length > 0, 10000).catch(() => {});
  const all = helpers(home);
  assert.deepEqual(all.map(({ run }) => run), namesOf(home, "run"), "each folder's script ran, once");
  assert.equal(all.length, 1);
  return all[0];
}
/** No install was started in this home. */
function assertNone(home, what) {
  assert.deepEqual(namesOf(home, "run"), [], what);
  assert.deepEqual(helpers(home), [], what);
}
/** Another start of Zen, with what's on disk as it is. */
const nextStart = home => start({ home, at: T0 + 1 });

test("a quit with a release on offer starts its script once, apart from Zen, with a job that says all it needs; Zen stays closed after it", async () => {
  const home = await offered();
  const others = readdirSync(inUpdate(home));
  await quit();
  const { run, job, args, pid, parent, group } = await started(home);
  const zen = await chrome(`return { pid: Services.appinfo.processID, profile: PathUtils.profileDir, exe: Services.dirsvc.get("XREExeF", Ci.nsIFile).path };`);
  const [installer, pkg] = Object.values(mock.filesOf("0.4.0"));
  const folder = folderOf(home);
  assert.ok(Math.abs(Date.now() / 1000 - job.at) < 60, job.at);
  assert.deepEqual(job, {
    format: "1",
    run,
    version: "0.4.0",
    at: job.at,
    reopen: "no",
    script_sha256: sha256(HELPER),
    package: join(folder, PACKAGE),
    package_sha256: sha256(pkg),
    installer: join(folder, "install.sh"),
    installer_sha256: sha256(installer),
    home,
    node: "/node/bin",
    pid: String(zen.pid),
    boot: BOOT,
    profile: zen.profile,
    default_profile: "no",
    ...(process.platform === "darwin" ? { app: dirname(dirname(dirname(zen.exe))) } : { bin: zen.exe }),
    end: "yes",
  });
  assert.equal(args, 1, "it's told of its job, and nothing else");
  assert.equal(group, pid, "a process group of its own, which Zen's end sends nothing");
  assert.notEqual(parent, zen.pid);
  // Its folder is new, private, and holds these alone.
  assert.equal(mode(inUpdate(home, run)), 0o700);
  assert.deepEqual(readdirSync(inUpdate(home, run)).sort(), ["job", "started", "update-helper.sh"]);
  for (const name of ["job", "started", "update-helper.sh"]) {
    assert.equal(mode(inUpdate(home, run, name)), 0o600, name);
  }
  assert.deepEqual(record(readFileSync(inUpdate(home, run, "started"), "utf8")), { pid: String(pid), boot: BOOT, end: "yes" }, "which process it is");
  assert.equal(readFileSync(inUpdate(home, run, "update-helper.sh"), "utf8"), HELPER, "the script's very bytes");
  assert.deepEqual(readdirSync(inUpdate(home)).sort(), [...others, run].sort(), "nothing else is new");
});

test("nohup starts the script, and where that starts nothing, the script starts without it: its process is the one on record, leads a group, has whole arguments, and outlives a hangup", async t => {
  // It notes how it was started, and then writes to "beats" in the home, for a minute at most.
  const beating = `${HELPER}for ((i = 0; i < 600; i++)); do echo . >>"$(of home)/beats"; sleep 0.1; done\n`;
  // What nohup does with what it's given, which it writes down. null: there's none.
  const works = [`trap "" HUP`, `exec "$@"`];
  const ways = {
    "nohup works": works,
    "nohup refuses, as macOS's does where it can't detach from the console": [`echo "nohup: can't detach from console" >&2`, "exit 127"],
    "the PATH has no nohup": null,
  };
  let folders = 0;
  for (const [what, nohup] of Object.entries(ways)) {
    await t.test(what, async t => {
      const folder = join(scratch, `nohup ${++folders}`);
      const given = join(folder, "nohup.given");
      if (nohup) {
        script(join(folder, "nohup"), `printf '%s\\n' "$*" >>"$0.given"`, ...nohup);
      } else {
        // The other programs that zenius and this script use, and these alone.
        mkdirSync(folder);
        for (const name of ["cat", "ps", "sed", "sleep"]) {
          symlinkSync(execFileSync("/bin/sh", ["-c", 'command -v "$1"', "sh", name], { encoding: "utf8" }).trim(), join(folder, name));
        }
      }
      mock.files.set("0.4.0", releaseFiles("0.4.0", { inside: { "scripts/update-helper.sh": beating } }));
      // A shell takes this name apart wherever it isn't quoted.
      const plain = newHome(TOLD);
      const home = `${plain}, it's  my *home`;
      renameSync(plain, home);
      await offered(home);
      t.after(async () => {
        for (const { pid } of helpers(home)) {
          await endProgram(pid);
        }
      });
      const usual = await chrome(`return Services.env.get("PATH");`);
      t.after(() => chrome(`Services.env.set("PATH", arg);`, usual));
      await chrome(`Services.env.set("PATH", arg);`, nohup ? `${folder}:${usual}` : folder);

      await quit();
      const { run, args, pid, group } = await started(home);
      assert.equal(record(readFileSync(inUpdate(home, run, "started"), "utf8")).pid, String(pid), "the process on record is the script's");
      assert.equal(group, pid, "it leads a group of its own");
      assert.equal(args, 1);
      const command = `/bin/bash ${inUpdate(home, run, "update-helper.sh")} ${inUpdate(home, run, "job")}`;
      assert.equal(linesIn(given).includes(command), nohup === works, "nohup starts it where it can");

      const beats = () => linesIn(join(home, "beats")).length;
      await h.until(() => beats() > 0);
      assert.equal(runs(pid), true);
      process.kill(pid, "SIGHUP");
      const before = beats();
      // One more may have been under way.
      await h.until(() => beats() > before + 3);
    });
  }
});

test("after Not now it's the same", async () => {
  const home = newHome({});
  await inZen();
  assert.deepEqual(await start({ home }), popup("0.4.0"));
  await notNow();
  assert.deepEqual(await chrome(`return told();`), badge("0.4.0"));
  await quit();
  assert.equal((await started(home)).job.reopen, "no");
});

test("after the user's click the job names that click, and Zen opens again", async () => {
  const home = await offered();
  const click = await clicked(home);
  await quit();
  const { job, args, how } = await started(home);
  assert.deepEqual([job.reopen, job.click, args, how], ["yes", click, 1, "install"]);
  assert.deepEqual(namesOf(home, "click"), [`${click}.json`], "its marker stays until that install has ended");
  assert.equal(mode(inUpdate(home, `${click}.json`)), 0o600);
});

test("a click that the switch ended, whose marker is still being written, takes nothing from the next click: one quit, that one's marker alone, and Zen opens again", async t => {
  const home = await offered();
  // The first write of a click's marker waits here until the test lets it go.
  await chrome(
    `const io = Cu.getGlobalForObject(UC.UpdateCheck).IOUtils;
     const write = io.write;
     P.__held = null;
     P.__unhold = () => (io.write = write);
     io.write = (path, ...rest) => {
       if (!PathUtils.filename(path).startsWith("click-")) return write(path, ...rest);
       io.write = write;
       return new Promise(resolve => (P.__held = resolve)).then(() => write(path, ...rest));
     };`
  );
  t.after(() => chrome(`P.__unhold(); P.__held?.();`));
  await press();
  await h.until(() => chrome(`return !!P.__held;`), 15000);
  await setPref(CHECK, false);
  await h.until(async () => !(await chrome(`return P.quitting;`)));
  await setPref(CHECK, true);
  assert.deepEqual(await look(T0 + 1), badge("0.4.0"));

  const second = await clicked(home);
  assert.deepEqual(namesOf(home, "click"), [`${second}.json`], "the first one's isn't there yet");
  await chrome(`P.__held(); await P.__check.run.forgotten;`);
  assert.deepEqual(namesOf(home, "click"), [`${second}.json`], "it came, and went again by itself");
  assert.equal(clickOf(home).version, "0.4.0");
  assert.equal(await asked(), 1, "and asked for no quit");
  assert.equal(await chrome(`return P.quitting;`), true, "the second click counts");
  await quit();
  const { job } = await started(home);
  assert.deepEqual([job.reopen, job.click, job.node], ["yes", second, "/node/bin"]);
});

test("the user calls their own quit off while a click looks, and clicks again: what the first look finds at last changes nothing, and the second click's install has its Node", async t => {
  // The second look finds that a click installs it, with its Node.
  const finds = { "nothing ready": null, "the command": { version: "0.4.0", how: "command", why: "a test" } };
  for (const [what, found] of Object.entries(finds)) {
    await t.test(`the first look finds ${what}`, async () => {
      const home = await offered();
      await chrome(
        `const { release } = P.__check;
         P.__held = null;
         release.look = () => {
           delete release.look;
           return new Promise(resolve => (P.__held = resolve));
         };`
      );
      await press();
      await h.until(() => chrome(`return !!P.__held;`), 15000);
      // "Quit Zen?", and they say no.
      await chrome(
        `const request = Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool);
         Services.obs.notifyObservers(request, "quit-application-requested");
         request.data = true;`
      );
      await settled();
      assert.deepEqual(namesOf(home, "click"), [], "the first click is forgotten");
      assert.equal(await asked(), 0);

      const second = await clicked(home);
      await chrome(`P.__held(arg); await new Promise(resolve => win.setTimeout(resolve, 300));`, found);
      assert.deepEqual(await chrome(`return told();`), badge("0.4.0"));
      assert.equal(await row(), CLICK("0.4.0"), "a click still installs it");
      await quit();
      const { job } = await started(home);
      assert.deepEqual([job.reopen, job.click, job.node], ["yes", second, "/node/bin"]);
    });
  }
});

test("with nothing on offer for a click, a quit starts nothing", async t => {
  await t.test("nothing newer", async () => {
    mock.answer = release("0.3.1");
    const home = newHome();
    assert.deepEqual(await start({ home }), NOTHING);
    await quit();
    assertNone(home);
  });
  await t.test("a release that takes the command here", async () => {
    mock.files.set("0.4.0", releaseFiles("0.4.0", { inside: { "scripts/update-helper.sh": HELPER.replace("JOB_FORMAT=1", "JOB_FORMAT=2") } }));
    const home = newHome();
    assert.deepEqual(await start({ home }), badge("0.4.0"));
    assert.equal(await row(), COMMAND("0.4.0"));
    await quit();
    assertNone(home);
  });
  await t.test("the check turned off since", async () => {
    const home = await offered();
    await chrome(`Services.prefs.setBoolPref(arg, false);`, CHECK);
    await quit();
    assertNone(home);
  });
});

// Each with what changed since the last pass, which would have taken the offer
// away. The quit looks for itself.
const HOLDS = {
  "a restart": ["Zen starts again by itself", () => chrome(`P.__check.restarting = () => true;`)],
  "a waiter's first offer on record": ["an installer's waiter brings this home its releases", home => writeFileSync(inUpdate(home, "prompted.json"), "{}")],
  "a waiter's release on its way": ["an installer's waiter brings this home its releases", home => writeFileSync(inUpdate(home, "pending.json"), "{}")],
};
for (const [what, [why, change]] of Object.entries(HOLDS)) {
  test(`${what}: the quit starts nothing, by itself or after the click, and the click is forgotten`, async () => {
    for (const byClick of [false, true]) {
      const which = byClick ? "after the click" : "by itself";
      const home = await offered();
      if (byClick) {
        await clicked(home);
      }
      const files = picture(folderOf(home));
      await change(home);
      await quit();
      assertNone(home, which);
      assert.equal(reason(), why, which);
      assert.deepEqual(namesOf(home, "click"), [], which);
      assert.deepEqual(picture(folderOf(home)), files, `${which}: the release's files are left to the next pass`);
    }
  });
}

test("Zen's own update waiting for its next start holds up a quit without a click, and not the one that the user was promised", async () => {
  for (const byClick of [false, true]) {
    const home = await offered();
    if (byClick) {
      await clicked(home);
    }
    await chrome(`P.__check.zenUpdateWaits = async () => true;`);
    await quit();
    if (byClick) {
      assert.equal((await started(home)).job.reopen, "yes");
    } else {
      assertNone(home);
      assert.equal(reason(), "Zen's own update waits for its next start");
    }
  }
});

test("the files are checked again as Zen quits: with a byte changed, nothing is started, and one record is left that says so", async t => {
  const flip = path => {
    const bytes = readFileSync(path);
    bytes[bytes.length >> 1] ^= 1;
    writeFileSync(path, bytes);
  };
  for (const name of ["install.sh", PACKAGE]) {
    await t.test(name, async () => {
      const home = await offered();
      flip(join(folderOf(home), name));
      const others = readdirSync(inUpdate(home));
      await quit();
      assertNone(home);
      assert.equal(failure(), "its files aren't whole any more");
      assertOnRecord(home, { reason: "files" });
      assert.deepEqual(besides(home), others);
    });
  }
  await t.test("the package, once that check is over: the script comes from the bytes that are checked", async () => {
    const home = await offered();
    const others = readdirSync(inUpdate(home));
    await chrome(
      `const { release } = P.__check;
       const files = release.files;
       release.files = async version => {
         const ready = await files.call(release, version);
         const path = PathUtils.join(ready.folder, ready.package.name);
         const bytes = await IOUtils.read(path);
         bytes[bytes.length >> 1] ^= 1;
         await IOUtils.write(path, bytes);
         return ready;
       };`
    );
    await quit();
    assertNone(home);
    assert.equal(failure(), "the package on disk isn't the one that was checked");
    assertOnRecord(home, { reason: "files" });
    assert.deepEqual(besides(home), others);
  });
});

test("the folders that the last install recorded go in the job as they are, whatever is in their names", async () => {
  // The home's own path is as odd as a path can be on one line.
  const top = mkdtempSync(join(tmpdir(), "zenius run "));
  try {
    const home = join(top, `it's a "home" $HOME \\n = \u00e9`);
    mkdirSync(inUpdate(home), { recursive: true, mode: 0o700 });
    cpSync(inUpdate(newHome(TOLD), "check.json"), inUpdate(home, "check.json"));
    const folders = { binDir: "/opt/a b/bin", cliDir: "/opt/it's=1", skillDirs: "/s/one /s/two" };
    writeFileSync(join(home, "install.json"), JSON.stringify({ runtimeVersion: "0.3.0", ...folders, cli: 7 }));
    await offered(home);
    await quit();
    const { job } = await started(home);
    assert.deepEqual([job.home, job.bin_dir, job.cli_dir, job.skill_dirs], [home, ...Object.values(folders)]);
    assert.equal(job.package, join(folderOf(home), PACKAGE));
    // The same lines as in a job of zenius 0.3.1's, in their order, but for those of a click.
    const lines = JOB_LINES.map(([name]) => name).filter(name => name !== "click");
    assert.deepEqual(Object.keys(job), [...lines.with(-1, process.platform === "darwin" ? "app" : "bin"), "end"]);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test("a folder on record that a job can't hold: the release takes the command, and one that comes later starts nothing at the quit", async t => {
  const odd = { "a line break": { cliDir: "/opt/a\nreopen=yes" }, "a relative one": { binDir: "bin" }, "none at all": { skillDirs: "" }, "no text": { cliDir: 7 } };
  for (const [what, folders] of Object.entries(odd)) {
    await t.test(what, async () => {
      const recorded = home => writeFileSync(join(home, "install.json"), JSON.stringify(folders));
      const before = newHome();
      recorded(before);
      assert.deepEqual(await start({ home: before }), badge("0.4.0"));
      assert.equal(await row(), COMMAND("0.4.0"), "Zen doesn't close for nothing");
      await quit();
      assertNone(before);

      const since = await offered();
      recorded(since);
      const others = readdirSync(inUpdate(since));
      await quit();
      assertNone(since);
      assert.match(failure(), /^its job can't hold one of these: /);
      assertOnRecord(since);
      assert.deepEqual(besides(since), others);
    });
  }
});

test("zenius's folder turned into a link: nothing is started, and nothing is written where that leads", async () => {
  const home = await offered();
  const elsewhere = join(home, "elsewhere");
  renameSync(inUpdate(home), elsewhere);
  symlinkSync(elsewhere, inUpdate(home));
  const before = picture(elsewhere);
  await quit();
  assertNone(home);
  assert.match(failure(), /is a link, and zenius follows none in its own folder$/);
  assert.deepEqual(picture(elsewhere), before);
});

/**
 * Zen's next start of bash, which starts the script, does what this chrome
 * code says instead, with the install's folder in `folder`. Subprocess itself
 * is frozen, and an assignment to it does nothing without a word. So this
 * takes the place of what it calls, whose arguments begin with the program.
 */
const startsAs = code =>
  chrome(
    `const { SubprocessImpl } = ChromeUtils.importESModule("resource://gre/modules/subprocess/subprocess_unix.sys.mjs");
     const usual = SubprocessImpl.call;
     SubprocessImpl.call = async opts => {
       if (opts.command !== "/bin/bash") return usual.call(SubprocessImpl, opts);
       SubprocessImpl.call = usual;
       const folder = PathUtils.parent(opts.arguments.find(each => each.endsWith("/update-helper.sh")));
       ${code}
     };
     if (SubprocessImpl.call === usual) throw new Error("the next start would be the usual one");`
  );

/** From here on the disk is full for zenius, until makeRoom(): a part of each file still finds room. */
const fillDisk = () =>
  chrome(
    `const io = Cu.getGlobalForObject(UC.UpdateCheck).IOUtils;
     const write = io.write;
     P.__room = () => (io.write = write);
     io.write = (path, bytes, ...rest) => write(path, bytes.subarray(0, 100), ...rest).then(size => { if (bytes.length) throw new Error("a test's disk is full"); return size; });`
  );
const makeRoom = () => chrome(`P.__room();`);

test("a start that fails takes away what it made, and only when nothing else is there, and leaves one record that says why", async t => {
  await t.test("bash can't be started", async () => {
    const home = await offered();
    const others = readdirSync(inUpdate(home));
    await startsAs(`throw new Error("a test's start fails");`);
    await quit();
    assertNone(home);
    assert.equal(failure(), "a test's start fails");
    assertOnRecord(home);
    assert.deepEqual(besides(home), others);
  });
  await t.test("the same after the click: that has the click's name, and its marker is gone", async () => {
    const home = await offered();
    const others = readdirSync(inUpdate(home));
    const click = await clicked(home);
    await startsAs(`throw new Error("a test's start fails");`);
    await quit();
    assertNone(home);
    assertOnRecord(home, { click });
    assert.deepEqual(besides(home), others);
  });
  await t.test("the same, with a file that isn't zenius's in the folder", async () => {
    const home = await offered();
    await startsAs(`await IOUtils.writeUTF8(PathUtils.join(folder, "notes.txt"), "someone's own"); throw new Error("a test's start fails");`);
    await quit();
    const [run, ...more] = namesOf(home, "run");
    assert.deepEqual(more, []);
    assert.deepEqual(readdirSync(inUpdate(home, run)).sort(), ["job", "notes.txt"], "the folder stays, without the script: it never started");
    assert.deepEqual(helpers(home), []);
    assert.equal(await holds(home), false);
  });
  await t.test("the disk is full", async () => {
    for (const name of ["job", "update-helper.sh.new"]) {
      const home = await offered();
      const others = readdirSync(inUpdate(home));
      await chrome(
        `const io = Cu.getGlobalForObject(UC.UpdateCheck).IOUtils;
         const write = io.write;
         io.write = (path, bytes, ...rest) => {
           if (PathUtils.filename(path) !== arg || !bytes.length) return write(path, bytes, ...rest);
           io.write = write;
           return write(path, bytes.subarray(0, 100), ...rest).then(() => { throw new Error("a test's disk is full"); });
         };`,
        name
      );
      await quit();
      assertNone(home, name);
      assert.equal(failure(), "a test's disk is full", name);
      assertOnRecord(home, {}, name);
      assert.deepEqual(besides(home), others, `${name}: nothing of it stays`);
    }
  });
  await t.test("the disk stays full: after the click its marker takes the record's name, and else nothing is written", async () => {
    for (const byClick of [true, false]) {
      const home = await offered();
      const others = readdirSync(inUpdate(home));
      const click = byClick ? await clicked(home) : null;
      const marker = byClick ? readFileSync(inUpdate(home, `${click}.json`), "utf8") : null;
      await fillDisk();
      try {
        await quit();
      } finally {
        await makeRoom();
      }
      assertNone(home);
      assert.equal(failure(), "a test's disk is full");
      assert.deepEqual(besides(home), others);
      const records = namesOf(home, "failed");
      assert.deepEqual(records.map(name => readFileSync(inUpdate(home, name), "utf8")), byClick ? [marker] : []);
      assert.deepEqual(records.map(name => mode(inUpdate(home, name))), byClick ? [0o600] : []);
      assert.equal(said("that can't be written down: "), byClick ? undefined : "a test's disk is full");
    }
  });
  await t.test("bash doesn't say which process it is: that one may run, so its folder stays, and it's no failure", async () => {
    const starts = {
      "nothing printed": [`return { stdout: { readString: async () => "" }, wait: async () => ({ exitCode: 0 }) };`, "0"],
      "its output can't be read": [`return { stdout: { readString: async () => { throw new Error("a test's pipe broke"); } }, wait: async () => ({ exitCode: 0 }) };`, "a test's pipe broke"],
    };
    for (const [what, [code, how]] of Object.entries(starts)) {
      const home = await offered();
      await startsAs(code);
      await quit();
      assert.deepEqual([failure(), said("whether its script runs isn't known: bash ended with ")], [undefined, how], what);
      assert.deepEqual(namesOf(home, "failed"), [], what);
      const [run, ...more] = namesOf(home, "run");
      assert.deepEqual(more, []);
      assert.deepEqual(readdirSync(inUpdate(home, run)).sort(), ["job", "update-helper.sh"]);
      assert.equal(await holds(home), true, what);
    }
  });
  await t.test("the folder's name is taken", async () => {
    const takes = {
      "a folder": path => mkdirSync(path, { mode: 0o755 }),
      "a file": path => writeFileSync(path, "someone's own"),
      "a link to nothing": path => symlinkSync(join(dirname(path), "nowhere"), path),
    };
    for (const [what, take] of Object.entries(takes)) {
      const home = await offered();
      const taken = inUpdate(home, "run-0123abcd");
      take(taken);
      const before = picture(taken);
      await chrome(`P.__check.run.newName = kind => kind + "-0123abcd";`);
      await quit();
      assert.deepEqual(picture(taken), before, what);
      assert.deepEqual(helpers(home), [], what);
      assert.ok(failure(), what);
    }
  });
});

test("a start that hangs holds Zen's quit up no longer than its limit, and stays on record", async () => {
  const home = await offered();
  await startsAs(`return new Promise(() => {});`);
  const took = await chrome(`P.__check.quitMs = 500; const from = Date.now(); await P.__check.atQuit(); return Date.now() - from;`);
  assert.ok(took >= 450 && took < 5000, `${took} ms`);
  assert.equal(h.instanceLog(/doesn't wait any longer for the install of zenius 0\.4\.0 to start/).length, 1);
  assert.equal(namesOf(home, "run").length, 1);
  assert.equal(await holds(home), true);
});

// The records. An install that was started for real gives the job and the script
// of each case.

/** Whether an install on record in this home holds up a quit without a click, and keeps the releases on disk. */
const holds = home => chrome(`${UPDATE_RUN} return new UpdateRun(arg).isUnsettled();`, home);
/** What Zen's next start does with the records in this home once 0.4.0 runs: nobody has to hear any more that it failed once. */
const clearEnded = home => chrome(`${UPDATE_RUN} await new UpdateRun(arg).clearEnded("0.4.0"); return true;`, home);
/** What earlier quits left for the app menu and the next quit, as this zenius reads it. */
const left = (home, running = "0.3.0") => chrome(`${UPDATE_RUN} return new UpdateRun(arg.home).left(arg.running);`, { home, running });
const RUN = "run-0123abcd";
const MARKER = "click-0123abcd";
/** The marker of that click, as zenius writes one. */
const markerText = (changes = {}) => JSON.stringify({ click: MARKER, version: "0.4.0", at: 1766558000, reopen: true, ...changes });
let real = null;
/** The job and the script that a real start left, after a click. */
async function realRun() {
  if (!real) {
    const home = await offered();
    await clicked(home);
    await quit();
    const { run, job } = await started(home);
    real = { job, script: readFileSync(inUpdate(home, run, "update-helper.sh"), "utf8") };
  }
  return real;
}
/**
 * Puts an install on record in this home: what's there beside its job and its
 * script is up to `put`, as in a case of RUNS. It's the click MARKER's, whose
 * marker is there too, or that of a quit without one. Its folder is RUN, but
 * for one with another `id`.
 */
async function putRun(home, put, { byClick = true, id = "0123abcd", ...job } = {}) {
  const real = await realRun();
  const click = byClick ? `click-${id}` : null;
  put(makeRun(inUpdate(home, `run-${id}`), { ...real.job, home, reopen: byClick ? "yes" : "no", click, ...job }, real.script));
  if (byClick) {
    writeFileSync(inUpdate(home, `${click}.json`), markerText({ click, version: job.version ?? "0.4.0" }), { mode: 0o600 });
  }
}
/** A home with such an install on record. */
async function onRecord(put, opts) {
  const home = newHome();
  await putRun(home, put, opts);
  return home;
}
/** It ended well, or so. */
const ended = r => r.started(GONE).result({ outcome: "installed" });
const endedAs = (outcome, fault, reason) => r => r.started(GONE).journal({ step: outcome, outcome, fault, reason }).result({ outcome, fault, reason }).write("log", "what happened\n");

for (const unmarked of [false, true]) {
  test(`each folder that an install can leave: whether it holds up quits, and whether Zen's next start takes it away${unmarked ? "; this start of the computer can't be told from another one" : ""}`, async t => {
    if (unmarked) {
      await unmark(t);
    }
    for (const each of RUNS) {
      const is = unmarked ? each.unmarked : each.is;
      await t.test(each.what, async () => {
        const home = await onRecord(each.put);
        if (is === "none") {
          // Nothing has that click.
          rmSync(inUpdate(home, `${MARKER}.json`));
        }
        const [before, its] = [picture(home), picture(inUpdate(home, RUN))];
        const from = updateLog().length;
        assert.equal(await holds(home), ["open", "cut"].includes(is));
        await clearEnded(home);
        const isOver = ["over", "unbegun", "other", "ended"].includes(is);
        if (is === "other") {
          assert.deepEqual(picture(inUpdate(home, RUN)), its, "its folder stays as it is");
          assert.deepEqual(namesOf(home, "click"), [], "but that click is over");
        } else if (isOver) {
          assert.deepEqual(readdirSync(inUpdate(home)), ["check.json"], "its folder is gone, and its click's marker");
        } else {
          assert.deepEqual(picture(home), before);
        }
        assert.equal(updateLog().slice(from).filter(line => line.includes(RUN)).length, isOver ? 1 : 0, "it's logged only once it's over");
      });
    }
  });
}

/** Jobs that are whole, and that start() never writes. */
const ODD_JOBS = {
  "another format": { format: 99 },
  "it opens Zen again and names no click": { click: null },
  "it names no click right": { click: "click-0123" },
  "it names a click and doesn't open Zen again": { reopen: "no" },
  "no package": { package: null },
  "no process of Zen's": { pid: null },
  "a line that zenius never writes": { other: "x" },
};

test("a job that zenius never writes counts as one that can't be read: the records stay, and hold up quits only while its script may run", async t => {
  for (const [what, changes] of Object.entries(ODD_JOBS)) {
    await t.test(what, async () => {
      for (const [put, isHeld] of [[r => ended(r).job(changes), false], [r => r.started(THERE).job(changes), true]]) {
        const home = await onRecord(put);
        const before = picture(home);
        assert.equal(await holds(home), isHeld);
        await clearEnded(home);
        assert.deepEqual(picture(home), before);
      }
    });
  }
});

test("an install that comes to its end while zenius looks at it has ended as it says, not as one that was stopped", async () => {
  const home = await onRecord(r => r.started(GONE));
  // Its result is there once zenius has heard that its process is gone.
  await chrome(
    `const { SubprocessImpl } = ChromeUtils.importESModule("resource://gre/modules/subprocess/subprocess_unix.sys.mjs");
     const usual = SubprocessImpl.call;
     SubprocessImpl.call = async opts => {
       SubprocessImpl.call = usual;
       const program = await usual.call(SubprocessImpl, opts);
       await IOUtils.writeUTF8(arg.path, arg.text);
       return program;
     };`,
    { path: inUpdate(home, RUN, "result"), text: recordText({ format: 1, run: RUN, version: "0.4.0", outcome: "restored", fault: "release", reason: "install" }) }
  );
  await clearEnded(home);
  assert.ok(updateLog().at(-1).endsWith(`has ended (restored, install), and ${RUN} is gone from disk`), updateLog().at(-1));
});

test("an earlier install that may be at work, or that was cut off halfway, holds up a quit without a click, and one at work never a click's; one that has ended holds up neither", async t => {
  const cases = [
    "none: a link to a whole one elsewhere",
    "none: a file",
    "over: restored, by another one's",
    "unbegun: its job, and a part of its script by another name",
    "open: its process is there",
    "open: nothing says which process it is",
    "open: the same, and that one couldn't read the mark of its start",
    "cut: its process is gone",
    "cut: a result that says no fault that's known",
    "cut: its records are empty, as a power cut may leave them",
    "unread: its records are empty, as a power cut may leave them",
    "unread: a fault that isn't known",
    "unread: the same, before the computer's last start",
  ].map(theRun);
  // Before the homes below, since it has one on offer too.
  await realRun();
  for (const { what, is, put } of cases) {
    const isHeld = ["open", "cut"].includes(is);
    // A click goes on with one that was cut off: see the last tests.
    for (const byClick of is === "cut" ? [false] : [false, true]) {
      await t.test(`${what}: ${byClick ? "the click" : "a quit without one"}`, async () => {
        const home = await offered();
        await putRun(home, put);
        const earlier = picture(inUpdate(home, RUN));
        if (byClick) {
          if (isHeld) {
            assert.deepEqual(await nextStart(home), badge("0.4.0"));
            assert.equal(await row(), CLICK("0.4.0"), "the release stays on offer meanwhile, for a click");
          }
          await clicked(home);
        }
        await quit();
        if (isHeld && !byClick) {
          assert.equal(reason(), "an earlier install may not be over yet");
          assert.deepEqual([namesOf(home, "run"), helpers(home)], [[RUN], []]);
        } else {
          await h.until(() => helpers(home).length > 0, 10000);
          assert.deepEqual(helpers(home).map(({ job }) => job.reopen), [byClick ? "yes" : "no"]);
        }
        assert.deepEqual(picture(inUpdate(home, RUN)), earlier, "what it left stays as it is");
      });
    }
  }
});

test("an install that has ended leaves its folder whole when there's something else in it", async t => {
  const changes = {
    "a file more": folder => writeFileSync(join(folder, "notes.txt"), "someone's own"),
    "another script": folder => appendFileSync(join(folder, "update-helper.sh"), "# more\n"),
    "a folder where a file belongs": folder => mkdirSync(join(folder, "log")),
    "a link where a folder belongs": folder => symlinkSync(join(folder, "..", ".."), join(folder, "undo")),
  };
  for (const [what, change] of Object.entries(changes)) {
    await t.test(what, async () => {
      const home = await onRecord(r => change(ended(r).at));
      const before = picture(inUpdate(home, RUN));
      await clearEnded(home);
      assert.deepEqual(picture(inUpdate(home, RUN)), before);
      assert.deepEqual(namesOf(home, "click"), [], "that click is over all the same");
      assert.equal(await holds(home), false);
    });
  }
  await t.test("a file more beside one that never started", async () => {
    const home = await onRecord(r => r.without("update-helper.sh").write("notes.txt", "someone's own"));
    const before = picture(inUpdate(home, RUN));
    await clearEnded(home);
    assert.deepEqual(picture(inUpdate(home, RUN)), before);
    assert.equal(await holds(home), false);
  });
});

test("a click that no install was started for is over at Zen's next start, unless a job that can't be read may be its own; anything else at such a name stays", async t => {
  const other = "click-ffffffff";
  const putOther = home => writeFileSync(inUpdate(home, `${other}.json`), markerText({ click: other }));
  await t.test("no install at all, as after a crash", async () => {
    const home = await offered();
    writeFileSync(inUpdate(home, `${MARKER}.json`), markerText());
    assert.equal(await holds(home), false, "a click alone holds nothing");
    assert.deepEqual(await nextStart(home), badge("0.4.0"), "the release stays on offer");
    assert.deepEqual(namesOf(home, "click"), []);
    assert.equal(h.instanceLog(/a click for zenius 0\.4\.0 never came to an install/).length > 0, true);
  });
  await t.test("another click's install is under way", async () => {
    const home = await onRecord(r => r.started(THERE));
    putOther(home);
    await clearEnded(home);
    assert.deepEqual(namesOf(home, "click"), [`${MARKER}.json`]);
    assert.deepEqual(namesOf(home, "run"), [RUN]);
  });
  await t.test("a job that can't be read beside it, of a script that may run, or that has ended", async () => {
    const puts = [
      ...["open: its process is there, and its job can't be read", "unread: its records are empty, as a power cut may leave them", "unread: an empty job", "unread: a link to its job"].map(what => theRun(what).put),
      ...Object.values(ODD_JOBS).flatMap(changes => [r => ended(r).job(changes), r => r.started(THERE).job(changes)]),
    ];
    for (const [i, put] of puts.entries()) {
      const home = await onRecord(put);
      putOther(home);
      const before = picture(home);
      await clearEnded(home);
      assert.deepEqual(picture(home), before, `the ${i + 1}. of them`);
    }
  });
  await t.test("a marker that zenius didn't write", async t => {
    const path = home => inUpdate(home, `${MARKER}.json`);
    const contents = {
      "nothing": "",
      "a part of it": markerText().slice(0, -1),
      "another click's": markerText({ click: other }),
      "no version": markerText({ version: undefined }),
      "a time that isn't one": markerText({ at: "soon" }),
      "something more": markerText({ note: "someone's own" }),
      "not an object": "7",
    };
    const puts = {
      ...Object.fromEntries(Object.entries(contents).map(([what, holds]) => [what, home => writeFileSync(path(home), holds)])),
      "a link to such a marker": home => (writeFileSync(join(home, "elsewhere.json"), markerText()), symlinkSync(join(home, "elsewhere.json"), path(home))),
      "a link to nothing": home => symlinkSync(join(home, "nowhere"), path(home)),
      "a folder": home => mkdirSync(path(home)),
    };
    for (const [what, put] of Object.entries(puts)) {
      await t.test(what, async () => {
        const home = newHome();
        put(home);
        const before = picture(home);
        await clearEnded(home);
        assert.deepEqual(picture(home), before);
      });
    }
  });
});

test("a click beside an earlier one whose install is still under way: only its own marker comes and goes, and once that install has ended, the earlier one's go too", async t => {
  const home = await offeredWaiting(t);
  const earlier = await clicked(home);
  await quit();
  const { run } = await started(home);
  assert.deepEqual(await nextStart(home), badge("0.4.0"));
  const evidence = () => [picture(inUpdate(home, `${earlier}.json`)), picture(inUpdate(home, run))];
  const before = evidence();

  await quits("asks");
  await press();
  await h.until(async () => (await asked()) === 1, 15000);
  assert.equal(namesOf(home, "click").length, 2, "the new click has a marker of its own");
  assert.deepEqual(evidence(), before);
  await stay();
  await settled();
  assert.deepEqual(namesOf(home, "click"), [`${earlier}.json`], "the user stays: only the new one goes");
  assert.deepEqual(evidence(), before);

  // A newer release comes, and the earlier one's files stay for its install.
  mock.answer = release("0.5.0");
  assert.deepEqual(await look(T0 + DAY), badge("0.5.0"));
  assert.ok(folderOf(home, "0.4.0") && folderOf(home, "0.5.0"));
  assert.deepEqual(evidence(), before);

  const { format, version } = record(readFileSync(inUpdate(home, run, "job"), "utf8"));
  writeFileSync(inUpdate(home, run, "result"), recordText({ format, run, version, outcome: "restored", fault: "release" }), { mode: 0o600 });
  assert.deepEqual(await start({ home, at: T0 + DAY + 1 }), badge("0.5.0"));
  assert.deepEqual([namesOf(home, "click"), namesOf(home, "run")], [[], []], "that install has ended");
  assert.deepEqual(await look(T0 + 2 * DAY), badge("0.5.0"));
  assert.equal(folderOf(home, "0.4.0"), undefined, "and nothing needs its release any more");
});

test("a click never writes over what's at its marker's name, and takes back only its own", async t => {
  const names = `P.__check.run.newName = kind => kind + "-0123abcd";`;
  const path = home => inUpdate(home, `${MARKER}.json`);
  const others = {
    "an earlier click's marker": at => writeFileSync(at, markerText({ version: "0.3.9" })),
    "a file that isn't zenius's": at => writeFileSync(at, "someone's own"),
    "a link to nothing": at => symlinkSync(join(dirname(at), "nowhere"), at),
    "a folder": at => mkdirSync(at),
  };
  for (const [what, put] of Object.entries(others)) {
    await t.test(`${what} is there before the click: Zen isn't asked to quit`, async () => {
      const home = await offered();
      put(path(home));
      const before = picture(path(home));
      await chrome(names);
      await press();
      await settled();
      assert.equal(await asked(), 0);
      assert.deepEqual(picture(path(home)), before);
      assert.deepEqual(await chrome(`return told();`), badge("0.4.0"), "and the release stays on offer");
    });
    await t.test(`${what} takes its marker's place while Zen asks: the user stays, and it does too`, async () => {
      const home = await offered();
      await chrome(names);
      await quits("asks");
      await press();
      await h.until(async () => (await asked()) === 1, 15000);
      assert.equal(clickOf(home)?.version, "0.4.0");
      unlinkSync(path(home));
      put(path(home));
      const before = picture(path(home));
      await stay();
      await settled();
      assert.deepEqual(picture(path(home)), before);
    });
  }
});

test("while an install may be under way, no release goes from disk; once it has ended one does, though its click's marker is still there", async t => {
  const home = await offeredWaiting(t);
  const click = await clicked(home);
  await quit();
  const { run } = await started(home);
  mock.answer = release("0.5.0");
  assert.deepEqual(await start({ home, at: T0 + DAY }), badge("0.5.0"));
  assert.ok(folderOf(home, "0.4.0"));
  writeFileSync(inUpdate(home, run, "result"), recordText({ format: 1, run, version: "0.4.0", outcome: "installed" }));
  assert.deepEqual(await look(T0 + 2 * DAY), badge("0.5.0"));
  assert.equal(folderOf(home, "0.4.0"), undefined);
  assert.ok(existsSync(join(folderOf(home, "0.5.0"), "ready.json")));
  assert.deepEqual([namesOf(home, "click"), namesOf(home, "run")], [[`${click}.json`], [run]], "its records go at Zen's next start");
});

// What Zen shows of earlier installs at its next start, and what a click there
// does. The words are also ../ux/updatepublic.test.mjs's.

/**
 * What Zen shows once it has started again, with the user in it: the popup, or
 * the badge alone, and the words of the app menu's row. What check.json keeps of
 * that popup is on disk by then. One of an install that didn't finish has none.
 */
async function atNextStart(home, opts) {
  await inZen();
  const noted = () => JSON.stringify([kept(home)?.popup, kept(home)?.told]);
  const before = noted();
  const shown = await start({ home, at: T0 + 1, ...opts });
  const words = await row();
  if (shown.shown === "prompt" && !words.includes("didn't finish")) {
    await h.until(() => noted() !== before);
  }
  return { ...shown, row: words };
}
const asPopup = row => ({ ...popup("0.4.0"), row });
const asBadge = row => ({ ...badge("0.4.0"), row });
/** What Zen shows while another of its popups is up: the row alone, since there's no badge as long as that is. */
const asRow = row => ({ ...asBadge(row), badge: null });
/** Another of Zen's popups is in front from here on, until the end of `doing`. */
async function behindAnother(doing) {
  const zens = `const { AppMenuNotifications } = ChromeUtils.importESModule("resource://gre/modules/AppMenuNotifications.sys.mjs");`;
  await inZen();
  await chrome(`${zens} P.uninstall(); AppMenuNotifications.showNotification("update-restart", { callback() {} }, { callback() {}, dismiss: true });`);
  try {
    await doing();
  } finally {
    await chrome(`${zens} AppMenuNotifications.removeNotification("update-restart");`);
  }
}
const NO_OFFER = { ...NOTHING, row: null };
/** The user presses Not now. */
const notNow = () => chrome(`ChromeUtils.importESModule("resource://gre/modules/AppMenuNotifications.sys.mjs").AppMenuNotifications.callSecondaryAction(win, P.current);`);
const log = home => inUpdate(home, RUN, "log");
/** Why a quit without a click leaves 0.4.0 alone: it has failed by its own fault, or no popup has said that a quit installs it. */
const HELD = "its last install failed, and only a click installs it now";
const NOT_TOLD = "no popup has told the user yet that it would";
const COPIED = "the user has copied the install command, and only a click installs it now";
const INSTALL = "Its installer failed, so the old release is still in place.";
const NETWORK = "npm couldn't reach its registry.";
const ZEN_OPEN = "Zen was open again.";
const STOPPED = "Something ended it before it began.";
/** An install that's at work. */
const atWork = theRun("open: it installs").put;
/** One whose process is gone, and whose installer had begun. */
const cutOff = theRun("cut: its process is gone").put;
const withLog = r => cutOff(r).write("log", "what happened\n");
/** A home where 0.4.0 is ready, and hasn't had its popup. */
async function unseen() {
  const home = await offered();
  writeFileSync(inUpdate(home, "check.json"), JSON.stringify({ attemptedAt: T0, latest: "0.4.0" }));
  return home;
}
/** GitHub has this release from now on. */
function onGitHub(version) {
  mock.answer = release(version);
  mock.files.set(version, releaseFiles(version, { inside: { "scripts/update-helper.sh": HELPER } }));
}
/** The same, and zenius finds it a day later, once the user has put off what was up. */
async function newer(version) {
  onGitHub(version);
  await notNow();
  assert.deepEqual(await look(T0 + DAY), badge(version));
  assert.equal(await row(), CLICK(version));
}
/** The releases that this home's quits have installed, and whether Zen opened again after each. */
async function installed(home, count = 1) {
  await h.until(() => helpers(home).length >= count, 10000);
  return helpers(home).map(({ job }) => [job.version, job.reopen]);
}

/** The cases of RUNS that have failed: the reason on record, and whose fault it was. */
const HAS_FAILED = {
  "over: restored, by the release's fault": ["install", "release"],
  "over: restored, by another one's": ["zen-open", "outside"],
  "over: unchanged, by the release's fault": ["files", "release"],
  "over: unchanged, since its script broke before its first change, by its journal alone": ["broke", "release"],
  "over: unchanged, by another one's, for a reason of a later release": ["as it likes", "outside"],
  "unbegun: its job alone": ["never-started", "outside"],
  "unbegun: its job, and a part of its script by another name": ["never-started", "outside"],
  "unbegun: it had ended, and a part of its records was taken away": ["never-started", "outside"],
};
/** Those that didn't finish, where something else is known of one than of the others. */
const IS_CUT = {
  "cut: its installer had, and its copies are gone": { back: null },
  "cut: its script is gone": { how: "command" },
  "cut: a click that was to go on with it came to nothing": { how: "command", tried: true },
  "cut: the same, for a reason that its journal has, without an outcome": { tried: true, reason: "zen-open" },
  "cut: a click like that, whose script was cut off itself before the computer's last start": { tried: true, reason: "cut-off" },
  "cut: the same, but its script is of this start": { how: "command", tried: true },
  "cut: its records are empty, as a power cut may leave them": { version: null, how: "command" },
};

for (const byClick of [true, false]) {
  test(`each folder that an install can leave, after ${byClick ? "a click" : "a quit without one"}: what there is to tell of it at Zen's next start, and whether the next quit without a click installs that release`, async t => {
    for (const { what, is, put } of RUNS) {
      await t.test(what, async () => {
        const home = await onRecord(put, { byClick });
        const [reason, fault] = HAS_FAILED[what] ?? (is === "ended" ? ["stopped", "outside"] : []);
        const about = what === "ended: it was preparing" ? inUpdate(home, RUN, "log") : null;
        const isRelease = fault === "release";
        assert.deepEqual(await left(home), {
          isUnsettled: ["open", "cut"].includes(is),
          cut: is === "cut" ? { version: "0.4.0", back: "0.3.0", how: "click", tried: false, reason: null, about: null, ...IS_CUT[what] } : null,
          failed: reason && (isRelease || byClick) ? { name: RUN, version: "0.4.0", reason, isOutside: !isRelease, hasCommand: false, wasClicked: byClick, about } : null,
          held: isRelease ? "0.4.0" : null,
          // With it in, and an older one running.
          back: is === "over" && !reason ? "0.4.0" : null,
        });
        // Nothing is left to tell once that release runs, by whatever way it came, but of one that didn't finish.
        const { cut, failed, held, back } = await left(home, "0.4.0");
        assert.deepEqual([!!cut, failed, held, back], [is === "cut", null, null, null]);
      });
    }
  });
}

test("an install that ended without installing has a popup at Zen's next start, once, and its line in the menu from then on, with why, what to do and its log: after a click always, and after one quit without any only when the release itself was why", async t => {
  await realRun();
  const ends = [
    ["restored", "release", "install", INSTALL],
    ["unchanged", "release", "prepare", "Its installer couldn't get ready."],
    ["unchanged", "release", "broke", "Its script failed."],
    ["restored", "outside", "zen-open", ZEN_OPEN],
    ["unchanged", "outside", "stopped", STOPPED],
    ["unchanged", "outside", "network", NETWORK],
    ["unchanged", "outside", "slow", "Getting it ready took too long."],
    ["unchanged", "outside", "as a later release has it", ""],
  ];
  for (const [outcome, fault, reason, why] of ends) {
    // A click would only run a script that broke again. And only a terminal may have the proxy that npm needs.
    const way = { broke: "command", network: "withCommand", slow: "withCommand" }[reason] ?? "install";
    for (const byClick of [true, false]) {
      await t.test(`${outcome} ${fault} ${reason}, after ${byClick ? "a click" : "a quit without one"}`, async () => {
        const home = await offered();
        await putRun(home, endedAs(outcome, fault, reason), { byClick });
        const its = picture(inUpdate(home, RUN));
        await quits("goes");
        const isTold = byClick || fault === "release";
        const line = isTold ? FAILED("0.4.0", why, { byClick: way !== "command", byQuit: fault === "outside", more: log(home) }) : CLICK("0.4.0");
        assert.deepEqual(await atNextStart(home), isTold ? asPopup(line) : asBadge(line));
        assert.deepEqual(await buttons(), BUTTONS[isTold ? way : "install"]);
        assert.deepEqual(picture(inUpdate(home, RUN)), its, "its record stays, whatever becomes of this Zen: the line goes by it, or the next such quit's");
        assert.deepEqual(namesOf(home, "click"), [], "the click is over");
        assert.deepEqual(await atNextStart(home), asBadge(line), "the popup comes once");
        assert.deepEqual([await asked(), helpers(home)], [0, []], "none of it quits Zen, or starts anything");
      });
    }
  }
});

test("a click to go on with an install that a quit without one began is that install's click from then on: how it ends is told at the next start", async t => {
  await realRun();
  /** A home where such a click finished it, or had the old release put back, and that's how it ended. */
  const tried = async (fault, reason) => {
    const home = await offered();
    await putRun(home, r => endedAs("restored", fault, reason)(r).write("tried", "{}"), { byClick: false });
    return home;
  };
  await t.test("the Node.js that it needs is gone: the popup says so, with the command", async () => {
    const home = await tried("outside", "node");
    const line = FAILED("0.4.0", "The Node.js that zenius was installed with is gone.", { byClick: false, more: log(home) });
    assert.deepEqual(await atNextStart(home, { ownTools: true }), asPopup(line));
    assert.deepEqual(await buttons(), BUTTONS.command);
    assert.deepEqual(await atNextStart(home, { ownTools: true }), asBadge(line), "once, and the row from then on");
  });
  await t.test("another reason, and a click works", async () => {
    const home = await tried("outside", "zen-open");
    assert.deepEqual(await atNextStart(home), asPopup(FAILED("0.4.0", ZEN_OPEN, { byQuit: true, more: log(home) })));
    assert.deepEqual(await buttons(), BUTTONS.install);
  });
  await t.test("they had the old release put back, which is what they asked for: the usual offer", async () => {
    assert.deepEqual(await atNextStart(await tried("outside", "put-back")), asBadge(CLICK("0.4.0")));
  });
});

test("the script of each later release leaves its records as zenius 0.3.1 reads them: this one goes by them, and by each word of theirs", async () => {
  const text = lines => lines.map(line => `${line}\n`).join("");
  /** These lines, with these values. */
  const having = (lines, values) => lines.map(line => line.split("=", 1)[0]).map((name, i) => (name in values ? `${name}=${values[name]}` : lines[i]));
  /** Such a journal, once a click has asked that script to go on with an install. */
  const after = async journal => (await left(await onRecord(r => cutOff(r).write("tried", "{}").write("journal", text(journal))))).cut;
  const cut = { version: "0.4.0", back: "0.3.0", how: "click", tried: true, about: null };
  assert.equal(RECORDS.helps.length, 4);
  for (const reason of RECORDS.helps) {
    assert.deepEqual(await after(having(RECORDS.inVain, { reason })), { ...cut, reason });
  }
  assert.deepEqual(await after(RECORDS.atWork), { ...cut, reason: "cut-off" }, "it was cut off, and the computer has started since");

  /** What there is to tell of an install that's over by this record of it: whether it isn't over all the same, why it failed, and the versions that failed by their own fault and that the user has gone back from. */
  const says = async (name, lines) => {
    const { cut: open, failed, held, back } = await left(await onRecord(r => cutOff(r).write(name, text(lines))));
    return [!!open, failed?.reason ?? null, held, back];
  };
  const [isIn, ...failures] = RECORDS.outcomes;
  const [release, outside] = RECORDS.faults;
  assert.equal(failures.length, 2);
  for (const [name, lines] of [["journal", RECORDS.over], ["result", RECORDS.result]]) {
    for (const outcome of failures) {
      assert.deepEqual(await says(name, having(lines, { outcome, fault: release })), [false, "install", "0.4.0", null], `${name} ${outcome}`);
      assert.deepEqual(await says(name, having(lines, { outcome, fault: outside })), [false, "install", null, null], `${name} ${outcome}`);
    }
    const isInAs = having(lines, { outcome: isIn }).filter(line => !/^(fault|reason)=/.test(line));
    assert.deepEqual(await says(name, isInAs), [false, null, null, "0.4.0"], `${name}: it was in, and an older one runs`);
  }
  assert.deepEqual(await says("result", RECORDS.putBack), [false, null, null, "0.4.0"], "that's what the user asked for, and no failure");
  for (const name of RECORDS.halfDone) {
    const home = await onRecord(r => mkdirSync(join(r.started(GONE).at, name), { recursive: true }));
    assert.deepEqual([!!(await left(home)).cut, await holds(home)], [true, true], name);
  }
});

/** Another pass, with the words of the app menu's row. */
const pass = async at => ({ ...(await look(at)), row: await row() });

test("after a failure for a reason outside the release, its popup says that a quit tries again too, and a quit does: that counts as its series' popup, but the next series' waits no week after it", async t => {
  await realRun();
  const failed = endedAs("unchanged", "outside", "network");
  /** As its popup is on record, which had the command too. */
  const its = (series = "0.4") => ({ name: RUN, command: series });
  /** A home where 0.4.0 has failed so, and its popup has come up while only the command would do. */
  const byCommand = async () => {
    const home = await unseen();
    await putRun(home, failed);
    assert.deepEqual(await atNextStart(home, { ownTools: true }), asPopup(FAILED("0.4.0", NETWORK, { byClick: false, more: log(home) })));
    assert.deepEqual([kept(home).told, kept(home).popup], [its(), undefined]);
    return home;
  };
  await t.test("after a click on the row, within a week of another series' popup", async () => {
    onGitHub("0.5.0");
    const home = newHome(TOLD);
    assert.deepEqual(await start({ home }), badge("0.5.0"));
    await putRun(home, failed, { version: "0.5.0" });
    const line = FAILED("0.5.0", NETWORK, { byQuit: true, more: log(home) });
    assert.deepEqual(await atNextStart(home, { at: T0 + 5 * DAY }), { ...popup("0.5.0"), row: line });
    assert.deepEqual([kept(home).told, kept(home).popup], [its("0.5"), { ...TOLD.popup, series: "0.5" }]);
    await notNow();
    await quit();
    assert.deepEqual(await installed(home), [["0.5.0", "no"]]);
    onGitHub("0.6.0");
    assert.deepEqual(await start({ home, at: T0 + 7 * DAY }), popup("0.6.0"), "a week after 0.4's");
  });
  await t.test("with no popup before it", async () => {
    const home = await unseen();
    await putRun(home, failed);
    const line = FAILED("0.4.0", NETWORK, { byQuit: true, more: log(home) });
    assert.deepEqual(await atNextStart(home), asPopup(line));
    assert.deepEqual([kept(home).told, kept(home).popup], [its(), { series: "0.4", at: 0, how: "click" }]);
    assert.deepEqual(await atNextStart(home), asBadge(line), "the row says so from then on");
    await quit();
    assert.deepEqual(await installed(home), [["0.4.0", "no"]]);
    // That script, a stand-in, ends without a result: the second in a row to come to nothing.
    await h.until(async () => !(await holds(home)), 10000);
    assert.deepEqual(await atNextStart(home, { at: T0 + 8 * DAY }), asBadge(FAILED("0.4.0", STOPPED, { byQuit: true })), "its series has had its popup for that");
    for (const name of namesOf(home, "run")) {
      rmSync(inUpdate(home, name), { recursive: true });
    }
    assert.deepEqual(await atNextStart(home, { at: T0 + 8 * DAY }), asBadge(CLICK("0.4.0")), "and with no failure on record, its own as well");
  });
  await t.test("another of Zen's popups is in front from the start until the quit: the row says so all the same, and the quit does it", async () => {
    const home = await unseen();
    await putRun(home, failed);
    await behindAnother(async () => {
      assert.deepEqual(await atNextStart(home), asRow(FAILED("0.4.0", NETWORK, { byQuit: true, more: log(home) })));
      assert.deepEqual([kept(home).told, kept(home).popup], [undefined, undefined], "its own hasn't come up");
      await quit();
      assert.deepEqual(await installed(home), [["0.4.0", "no"]]);
    });
  });
  await t.test("it came up while only the command would do, and is up still once a click works: it says so from then on, which is on record, and a quit does it", async () => {
    const home = await byCommand();
    await putNodeBack();
    assert.deepEqual(await pass(T0 + DAY + 1), asPopup(FAILED("0.4.0", NETWORK, { byQuit: true, more: log(home) })));
    await h.until(() => kept(home).popup).catch(() => {});
    assert.deepEqual(kept(home).popup, { series: "0.4", at: 0, how: "click" });
    await quit();
    assert.deepEqual(await installed(home), [["0.4.0", "no"]]);
  });
  await t.test("the user has put that one off before a click works: the row says nothing of a quit, and no quit does it, in this Zen or the next", async () => {
    const home = await byCommand();
    await notNow();
    await putNodeBack();
    const line = asBadge(FAILED("0.4.0", NETWORK, { more: log(home) }));
    assert.deepEqual(await pass(T0 + DAY + 1), line);
    for (const when of ["this one", "the next"]) {
      await quit();
      assert.deepEqual([helpers(home), reason(), kept(home).popup], [[], NOT_TOLD, undefined], when);
      assert.deepEqual(await atNextStart(home, { at: T0 + DAY + 2 }), line);
    }
  });
  await t.test("a full disk, where check.json can't say that it came up: this Zen knows it, so the row says so still, and the quit does it", async () => {
    const home = await unseen();
    await putRun(home, failed);
    const line = FAILED("0.4.0", NETWORK, { byQuit: true, more: log(home) });
    await inZen();
    await fillDisk();
    try {
      assert.deepEqual({ ...(await start({ home, at: T0 + 1 })), row: await row() }, asPopup(line));
      await h.until(() => chrome(`return win.PanelUI.notificationPanel.state === "open";`));
      await notNow();
    } finally {
      await makeRoom();
    }
    assert.deepEqual(await pass(T0 + 2), asBadge(line));
    assert.deepEqual([kept(home).told, kept(home).popup], [undefined, undefined]);
    await quit();
    assert.deepEqual(await installed(home), [["0.4.0", "no"]]);
  });
  await t.test("nor after a failure by the release's own fault, which a quit leaves alone", async () => {
    const home = await unseen();
    await putRun(home, endedAs("restored", "release", "install"));
    assert.deepEqual(await atNextStart(home), asPopup(FAILED("0.4.0", INSTALL, { more: log(home) })));
    assert.deepEqual([kept(home).told, kept(home).popup], [{ name: RUN }, undefined]);
    await quit();
    assert.deepEqual([helpers(home), reason()], [[], HELD]);
  });
});

test("an install that comes to nothing while Zen is open again has its popup at the next pass, whatever GitHub answers, and only once", async t => {
  await realRun();
  const fails = endedAs("restored", "outside", "zen-open");
  const failed = home => FAILED("0.4.0", ZEN_OPEN, { byQuit: true, more: log(home) });
  const ends = {
    "it fails": [fails, failed],
    "it fails, the second in a row after quits without a click": [fails, failed, { byClick: false, at: 2 }],
    "it's cut off": [withLog, home => CUT("0.4.0", { more: log(home) })],
  };
  for (const [what, [put, line, its = {}]] of Object.entries(ends)) {
    for (const isFull of [false, true]) {
      await t.test(isFull ? `${what}, on a full disk, where check.json can't say that it came up` : what, async () => {
        // The user clicked, or only quit Zen, and has opened it by hand since, while the script is at work.
        const home = await offered();
        if (its.byClick === false) {
          await putRun(home, fails, { ...its, id: "00000001", at: 1 });
        }
        await putRun(home, atWork, its);
        assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")), "nothing to tell yet");
        rmSync(inUpdate(home, RUN), { recursive: true });
        await putRun(home, put, its);
        mock.answer = (_req, res) => res.writeHead(503).end();
        if (isFull) {
          await fillDisk();
        }
        try {
          assert.deepEqual(await pass(T0 + DAY + 1), asPopup(line(home)));
          await h.until(() => chrome(`return win.PanelUI.notificationPanel.state === "open";`));
          await notNow();
          assert.deepEqual(await pass(T0 + DAY + 2), asBadge(line(home)));
        } finally {
          if (isFull) {
            await makeRoom();
          }
        }
      });
    }
  }
});

test("the version that runs isn't noted as one that has run while an install is at work: its runtime may be in before the rest, and the old release may still go back", async () => {
  await realRun();
  const home = await offered();
  await putRun(home, atWork);
  await atNextStart(home, { running: "0.4.0" });
  assert.equal(kept(home).ran, "0.3.0");
  // It does, and the user hasn't gone back from anything: their next quit tries again.
  await putRun(home, endedAs("restored", "outside", "zen-open"));
  assert.deepEqual(await atNextStart(home), asPopup(FAILED("0.4.0", ZEN_OPEN, { byQuit: true, more: log(home) })));
  assert.equal(kept(home).ran, "0.3.0");
  await quit();
  assert.deepEqual(await installed(home), [["0.4.0", "no"]]);
});

test("a quit without a click installs a release only once a popup of its series has said so", async t => {
  await t.test("within a week of the last series' popup it installs nothing, and once its own has come up, it does", async () => {
    onGitHub("0.5.0");
    const home = newHome(TOLD);
    assert.deepEqual(await start({ home }), badge("0.5.0"));
    await quit();
    assertNone(home);
    assert.equal(reason(), NOT_TOLD);
    await inZen();
    assert.deepEqual(await start({ home, at: T0 + 7 * DAY }), popup("0.5.0"));
    await quit();
    assert.deepEqual(await installed(home), [["0.5.0", "no"]]);
  });
  await t.test("its popup gave only the command, and then a click works: no second popup comes, a quit installs nothing, and a click does", async () => {
    const home = newHome(null);
    // Nothing says yet which Node installed zenius here.
    assert.deepEqual(await atNextStart(home, { at: T0, ownTools: true }), asPopup(COMMAND("0.4.0")));
    assert.deepEqual(kept(home).popup, { series: "0.4", at: T0, how: "command" });
    for (const at of [T0 + 1, T0 + 8 * DAY]) {
      assert.deepEqual(await atNextStart(home, { at }), asBadge(CLICK("0.4.0")));
      await quit();
      assertNone(home);
      assert.equal(reason(), NOT_TOLD);
    }
    await atNextStart(home, { at: T0 + 8 * DAY + 1 });
    await clicked(home);
    await quit();
    assert.deepEqual(await installed(home), [["0.4.0", "yes"]]);
  });
});

/** Where the user has gone back from 0.4.0 to 0.3.0, by each way there is. */
const WAYS_BACK = {
  "by a click, which had the old one put back": home => putRun(home, endedAs("restored", "outside", "put-back"), { at: 1 }),
  "by such a click, for an install that no click had asked for": home => putRun(home, endedAs("restored", "outside", "put-back"), { byClick: false, at: 1 }),
  "by hand, over an install that didn't finish": home => putRun(home, endedAs("unchanged", "outside", "by-hand"), { at: 1 }),
  "by hand, once the new one was in, and before it could note that it ran": home => putRun(home, ended, { at: 1 }),
  "by hand, once the new one had run": home => start({ home, running: "0.4.0", at: T0 + 1 }),
};
const WENT_BACK = "the user has gone back from zenius 0.4.0, and only a click installs it now";

test("once the user has gone back from a release, no quit without a click installs one of its series, and no popup comes for one; a click does, and a newer series installs as usual", async t => {
  await realRun();
  for (const [what, goBack] of Object.entries(WAYS_BACK)) {
    await t.test(what, async () => {
      const home = await unseen();
      await goBack(home);
      const installsNothing = async why => {
        await quit();
        assert.deepEqual([helpers(home), reason()], [[], WENT_BACK], why);
      };
      for (const which of ["the next quit", "the one after it"]) {
        // The badge, though 0.4 never had its popup.
        assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")), which);
        assert.deepEqual([kept(home).ran, namesOf(home, "run"), namesOf(home, "click")], ["0.4.0", [], []], `${which}: check.json says it, and no other record has to`);
        await installsNothing(which);
      }
      onGitHub("0.4.1");
      for (const at of [T0 + DAY, T0 + DAY + 1]) {
        assert.deepEqual(await start({ home, at }), badge("0.4.1"));
      }
      await installsNothing("a later patch");

      onGitHub("0.5.0");
      assert.deepEqual(await start({ home, at: T0 + 2 * DAY }), popup("0.5.0"), "a newer series has its popup");
      await quit();
      assert.deepEqual(await installed(home), [["0.5.0", "no"]]);
    });
    await t.test(`${what}; then a click`, async () => {
      const home = await unseen();
      await goBack(home);
      await atNextStart(home);
      await clicked(home);
      await quit();
      assert.deepEqual(await installed(home), [["0.4.0", "yes"]]);
      // That script, a stand-in, ends without a result, so the older one still runs.
      await h.until(async () => !(await holds(home)), 10000);
      assert.deepEqual(await atNextStart(home), asPopup(FAILED("0.4.0", STOPPED)));
      assert.equal(kept(home).popup, undefined, "it says nothing of a quit");
      await quit();
      assert.deepEqual([helpers(home).length, reason()], [1, WENT_BACK]);
    });
  }
  await t.test("check.json can't say it, on a full disk: the install's record stays until it can, and does the same", async () => {
    const home = await unseen();
    await putRun(home, ended, { at: 1 });
    await fillDisk();
    try {
      assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")));
    } finally {
      await makeRoom();
    }
    assert.deepEqual([kept(home).ran, namesOf(home, "run")], [undefined, [RUN]]);
    await quit();
    assert.deepEqual([helpers(home), reason()], [[], WENT_BACK]);
    await atNextStart(home);
    assert.deepEqual([kept(home).ran, namesOf(home, "run")], ["0.4.0", []]);
  });
});

test("a newer zenius wrote check.json its own way before the user went back: this one loses only what it can't read, and still leaves that series to clicks", async t => {
  const written = {
    "the popup's series as a whole version": { series: "0.4.0", at: T0, how: "click" },
    "popups as a list": [TOLD.popup],
    "something more in the popup": { ...TOLD.popup, words: 2 },
  };
  for (const [what, its] of Object.entries(written)) {
    await t.test(what, async () => {
      const home = await offered();
      writeFileSync(inUpdate(home, "check.json"), JSON.stringify({ format: 2, attemptedAt: T0, latest: "0.4.0", popup: its, ran: "0.4.0" }));
      assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")));
      assert.equal(kept(home).ran, "0.4.0");
      await quit();
      assert.deepEqual([helpers(home), reason()], [[], WENT_BACK]);
    });
  }
});

test("check.json as zenius 0.3.1 writes it, which each later one has to read: this one goes by it, and writes the same", async () => {
  const text = readFileSync(new URL("../fixtures/update-check-0.3.1.json", import.meta.url), "utf8");
  const home = newHome(text);
  assert.deepEqual(await start({ home }), badge("0.4.0"));
  await quit();
  assert.deepEqual([helpers(home), reason()], [[], WENT_BACK]);

  // What it tells of: 0.4's popup, a click's install that came to nothing, and 0.4.0 that ran at last.
  await realRun();
  const own = newHome(null);
  assert.deepEqual(await atNextStart(own, { at: T0 }), asPopup(CLICK("0.4.0")));
  await putRun(own, endedAs("unchanged", "outside", "network"));
  assert.deepEqual(await atNextStart(own), asPopup(FAILED("0.4.0", NETWORK, { byQuit: true, more: log(own) })));
  await start({ home: own, running: "0.4.0", at: T0 + 2 });
  const says = JSON.parse(text);
  assert.deepEqual(kept(own), { ...says, attemptedAt: T0, popup: { ...says.popup, at: T0 } });
});

test("the popup and the line come before anything goes from disk", async () => {
  await realRun();
  const home = await offered();
  await putRun(home, endedAs("unchanged", "outside", "network"), { id: "00000001", at: 1 });
  await putRun(home, endedAs("restored", "release", "install"), { at: 2 });
  const from = updateLog().length;
  assert.deepEqual(await atNextStart(home), asPopup(FAILED("0.4.0", INSTALL, { more: log(home) })));
  const [shown, gone] = [/ is offered as the prompt, for a click, after an install that failed$/, /run-00000001 is gone from disk$/].map(line => updateLog().slice(from).findIndex(each => line.test(each)));
  assert.ok(shown >= 0 && gone > shown, updateLog().slice(from).join("\n"));
  assert.deepEqual(namesOf(home, "run"), [RUN]);
});

test("only the last install counts: a later one that went in, or that's still at work, leaves nothing to tell of an earlier failure, at any later start either", async t => {
  await realRun();
  const quiet = { byClick: false };
  const failed = [endedAs("restored", "release", "install"), { ...quiet, id: "00000001", at: 1 }];
  const assertUsual = async (home, folders) => {
    for (const which of ["the next start", "the one after it"]) {
      assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")), which);
      assert.deepEqual(namesOf(home, "run"), folders, which);
    }
  };
  await t.test("Zen was open again within ten seconds of a quit, and the next quit installed: no line, and nothing is left", async () => {
    const home = await offered();
    await putRun(home, endedAs("unchanged", "outside", "zen-open"), { ...quiet, id: "00000001", at: 1 });
    await assertUsual(home, ["run-00000001"]);
    await putRun(home, ended, { ...quiet, at: 2 });
    assert.deepEqual(await atNextStart(home, { running: "0.4.0" }), NO_OFFER);
    assert.deepEqual(namesOf(home, "run"), []);
  });
  await t.test("a click installed it after a failure: the same", async () => {
    const home = await offered();
    await putRun(home, ...failed);
    await putRun(home, ended, { at: 2 });
    assert.deepEqual(await atNextStart(home, { running: "0.4.0" }), NO_OFFER);
    assert.deepEqual([namesOf(home, "run"), namesOf(home, "click")], [[], []]);
  });
  await t.test("the same by hand, with no record of it", async () => {
    const home = await offered();
    await putRun(home, ...failed);
    assert.deepEqual(await atNextStart(home, { running: "0.4.0" }), NO_OFFER);
    assert.deepEqual(namesOf(home, "run"), []);
  });
  await t.test("a click installed it after a failure, and the user has gone back by hand: the usual offer, and nothing is left", async () => {
    const home = await offered();
    await putRun(home, ...failed);
    await putRun(home, ended, { at: 2 });
    await assertUsual(home, []);
  });
  await t.test("the user had the old release put back after a failure: the usual offer, and the failure's log stays until a release is in", async () => {
    const home = await offered();
    await putRun(home, ...failed);
    await putRun(home, endedAs("restored", "outside", "put-back"), { at: 2 });
    await assertUsual(home, ["run-00000001", RUN]);
    await atNextStart(home, { running: "0.4.0" });
    assert.deepEqual(namesOf(home, "run"), []);
  });
  await t.test("one that Zen's end cut off before its start, after the click: that's told, and the release is still left to clicks", async () => {
    const home = await offered();
    await putRun(home, ...failed);
    await putRun(home, r => r.without("update-helper.sh"), { at: 2 });
    assert.deepEqual(await atNextStart(home), asPopup(FAILED("0.4.0", "Zen ended before it could begin.")));
    assert.equal((await left(home)).held, "0.4.0");
    assert.deepEqual(namesOf(home, "run"), ["run-00000001", RUN]);
  });
  await t.test("the last one is still at work: nothing to tell yet", async () => {
    const home = await offered();
    await putRun(home, ...failed);
    await putRun(home, r => r.started(THERE), { at: 2 });
    assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")));
  });
});

/** Why a try of 0.4.0 came to nothing for a reason outside the release: what it leaves, and the app menu's words. The first two are npm's, and come with the command from the first time on. */
const CAUSES = {
  network: [endedAs("unchanged", "outside", "network"), NETWORK],
  slow: [endedAs("unchanged", "outside", "slow"), "Getting it ready took too long."],
  "zen-open": [endedAs("unchanged", "outside", "zen-open"), ZEN_OPEN],
  // Its script was told to end along with everything else, and the computer has started since.
  stopped: [r => theRun("ended: the computer has started again since").put(r).write("log", "told to end\n"), STOPPED],
  // Then Zen ended before that script could start.
  "never-started": [r => r.without("update-helper.sh"), "Zen ended before it could begin."],
};
const nthNames = (...nths) => nths.map(nth => `run-0000000${nth}`);
/** What the `nth` try in this home has left, that of a quit without a click unless `byClick` says so. */
const nthTry = (home, nth, put, job) => putRun(home, put, { byClick: false, id: `0000000${nth}`, at: nth, ...job });
/** What the app menu's row says of it. */
function nthLine(home, nth, why, { version = "0.4.0", byQuit = true } = {}) {
  const more = inUpdate(home, ...nthNames(nth), "log");
  return FAILED(version, why, { byQuit, more: existsSync(more) ? more : null });
}

test("two tries in a row come to nothing for reasons outside the release: the next start tells of it, and each pass after that, with the install command beside the click, and with one popup that has it for their x.y, whoever asked for them; a click's own failure has its popup each time", async t => {
  await realRun();
  // Who asked for each try and what came of it, and after which of them there's a popup: after those of quits, one at most.
  const rows = {
    "quit network, quit network, quit network, quit network": [2],
    "quit stopped, quit stopped, quit stopped, quit stopped": [2],
    "quit never-started, quit never-started, quit never-started, quit never-started": [2],
    "quit zen-open, quit zen-open, quit network, quit network": [2],
    "quit network, quit zen-open, quit network, quit network": [2],
    "quit network, quit slow, quit zen-open, quit stopped": [2],
    "quit network, quit network, click network, quit network, quit network, quit network": [2, 3],
    "click network, quit network, quit network, quit network": [1],
    "click stopped, click stopped, click stopped": [1, 2, 3],
    // A click's first one, for a reason that isn't npm's, comes without the command.
    "click zen-open, quit network, quit network, quit network": [1, 2],
    "click stopped, quit network, quit network": [1, 2],
    "click stopped, quit stopped, quit stopped": [1, 2],
    "click zen-open, quit zen-open, quit stopped": [1, 2],
  };
  for (const [row, popups] of Object.entries(rows)) {
    await t.test(row, async () => {
      const home = await offered();
      for (const [i, [who, cause]] of row.split(", ").map(each => each.split(" ")).entries()) {
        const nth = i + 1;
        const [put, why] = CAUSES[cause];
        const isUp = popups.includes(nth);
        const isTold = who === "click" || nth > 1;
        const hasCommand = nth > 1 || (isTold && ["network", "slow"].includes(cause));
        const itsButtons = BUTTONS[hasCommand ? "withCommand" : "install"];
        await nthTry(home, nth, put, { byClick: who === "click" });
        const words = isTold ? nthLine(home, nth, why) : CLICK("0.4.0");
        assert.deepEqual(await atNextStart(home), isUp ? asPopup(words) : asBadge(words), `try ${nth}`);
        assert.deepEqual(await buttons(), itsButtons, `try ${nth}`);
        assert.deepEqual(await pass(T0 + 2), isUp ? asPopup(words) : asBadge(words), `try ${nth}, the next pass`);
        assert.deepEqual(await atNextStart(home), asBadge(words), `try ${nth}, the next start`);
        assert.deepEqual(await buttons(), itsButtons, `try ${nth}, the next start`);
        assert.deepEqual(namesOf(home, "run"), nthNames(nth - 1, nth).slice(i ? 0 : 1), "the last two stay on record");
      }
      assert.deepEqual([kept(home).told, kept(home).popup], [{ name: nthNames(popups.at(-1))[0], command: "0.4" }, TOLD.popup]);
      await quit();
      assert.deepEqual(await installed(home), [["0.4.0", "no"]], "each quit tries again all the same");
    });
  }
  for (const cause of ["network", "zen-open"]) {
    const [put, why] = CAUSES[cause];
    /** A home where the second of two quits has come to nothing for this reason, and Zen hasn't started since. */
    const twice = async () => {
      const home = await offered();
      await nthTry(home, 1, put);
      assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")));
      await nthTry(home, 2, put);
      return home;
    };
    /** The next pass brings the popup. */
    const brings = async home => {
      assert.equal(kept(home).told, undefined, "it hasn't come up yet");
      assert.deepEqual(await pass(T0 + 3), asPopup(nthLine(home, 2, why)));
      assert.deepEqual(await buttons(), BUTTONS.withCommand);
      await h.until(() => kept(home).told).catch(() => {});
      assert.deepEqual(kept(home).told, { name: nthNames(2)[0], command: "0.4" });
    };
    await t.test(`quit ${cause}, quit ${cause}, with another of Zen's popups in front at that start: the row says so, and the first pass after that one has gone brings the popup`, async () => {
      const home = await twice();
      await behindAnother(async () => {
        const words = asRow(nthLine(home, 2, why));
        assert.deepEqual(await atNextStart(home), words);
        assert.deepEqual(await pass(T0 + 2), words);
      });
      await brings(home);
    });
    await t.test(`quit ${cause}, quit ${cause}, with the Node.js late at that start: the same, by the command until then`, async () => {
      const home = await twice();
      assert.deepEqual(await atNextStart(home, { tools: "late" }), asBadge(FAILED("0.4.0", why, { byClick: false, more: inUpdate(home, ...nthNames(2), "log") })));
      await putNodeBack();
      await brings(home);
    });
  }
  await t.test("click zen-open, quit network, where the first one's popup had the command alone, since this computer's Node.js was gone: there's no other one for the command", async () => {
    const home = await offered();
    await nthTry(home, 1, CAUSES["zen-open"][0], { byClick: true });
    assert.deepEqual(await atNextStart(home, { tools: null }), asPopup(FAILED("0.4.0", ZEN_OPEN, { byClick: false, more: inUpdate(home, ...nthNames(1), "log") })));
    assert.deepEqual(kept(home).told, { name: nthNames(1)[0], command: "0.4" });
    await nthTry(home, 2, CAUSES.network[0]);
    assert.deepEqual(await atNextStart(home), asBadge(nthLine(home, 2, NETWORK)));
  });
});

test("such a row goes on through the patches of its x.y, and past a start of Zen with the next one on offer; a newer x.y, a failure by the release's own fault and an install that works each end it", async t => {
  await realRun();
  const { network } = CAUSES;
  const shows = (version, isUp, words) => ({ ...(isUp ? popup : badge)(version), row: words });
  /** Zen starts at the time `at`, once GitHub has had this version for a while, and then once more. */
  const finds = async (home, version, at) => {
    onGitHub(version);
    for (const when of [at, at + 1]) {
      assert.deepEqual({ ...(await start({ home, at: when })), row: await row() }, shows(version, false, CLICK(version)), version);
    }
  };
  await t.test("a later patch each time, and Zen starts again once that's on offer: one quit for each of 0.4.0 to 0.4.3", async () => {
    const home = await offered();
    for (const [i, version] of ["0.4.0", "0.4.1", "0.4.2", "0.4.3"].entries()) {
      const nth = i + 1;
      const at = T0 + i * 7 * DAY;
      if (i) {
        await finds(home, version, at);
      }
      await nthTry(home, nth, network[0], { version });
      const words = nth > 1 ? nthLine(home, nth, NETWORK, { version }) : CLICK(version);
      assert.deepEqual(await atNextStart(home, { at: at + 2 }), shows(version, nth === 2, words), version);
    }
    assert.deepEqual(kept(home).told, { name: nthNames(2)[0], command: "0.4" });
  });
  await t.test("the next x.y counts anew: what's on record of the last one goes, and 0.4's popup isn't 0.5's", async () => {
    const home = await offered(newHome({ popup: { series: "0.5", at: T0, how: "click" }, told: { name: "run-ffffffff", command: "0.4" } }));
    await nthTry(home, 1, network[0]);
    assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")));
    await finds(home, "0.5.0", T0 + DAY);
    assert.deepEqual(namesOf(home, "run"), []);
    for (const nth of [2, 3]) {
      await nthTry(home, nth, network[0], { version: "0.5.0" });
      const words = nth === 3 ? nthLine(home, nth, NETWORK, { version: "0.5.0" }) : CLICK("0.5.0");
      assert.deepEqual(await atNextStart(home, { at: T0 + DAY + 2 }), shows("0.5.0", nth === 3, words), `try ${nth}`);
    }
    assert.deepEqual(kept(home).told, { name: nthNames(3)[0], command: "0.5" });
  });
  await t.test("a release that fails by its own fault has its popup, and isn't one of the two; what was told before that still counts", async () => {
    const home = await offered();
    const own = [endedAs("restored", "release", "install"), INSTALL];
    let nth = 0;
    let at = T0 + 1;
    const goes = async (version, [put, why], { isTold = true, isUp = isTold } = {}) => {
      await nthTry(home, ++nth, put, { version });
      const words = isTold ? nthLine(home, nth, why, { version, byQuit: why !== INSTALL }) : CLICK(version);
      assert.deepEqual(await atNextStart(home, { at }), shows(version, isUp, words), `${version}, try ${nth}`);
    };
    await goes("0.4.0", network, { isTold: false });
    await goes("0.4.0", own);
    assert.deepEqual(kept(home).told, { name: nthNames(2)[0] });
    await finds(home, "0.4.1", (at += DAY));
    await goes("0.4.1", network, { isTold: false });
    await goes("0.4.1", network);
    await finds(home, "0.4.2", (at += DAY));
    await goes("0.4.2", own);
    assert.deepEqual(kept(home).told, { name: nthNames(5)[0], command: "0.4" });
    await finds(home, "0.4.3", (at += DAY));
    await goes("0.4.3", network, { isTold: false });
    await goes("0.4.3", network, { isUp: false });
  });
  // The user may also have opened Zen again at once, while that quit's install is at work.
  for (const isAtWork of [false, true]) {
    await t.test(`one that couldn't be started lies between a click's failure, whose log stays, and a quit's first one for a patch${isAtWork ? ", which is still at work as Zen starts" : ""}: that isn't the second in a row, nor does a later pass take it for that`, async () => {
      const home = await offered();
      await nthTry(home, 1, CAUSES["zen-open"][0], { byClick: true });
      assert.deepEqual(await atNextStart(home), asPopup(nthLine(home, 1, ZEN_OPEN)));
      const record = inUpdate(home, "failed-00000002.json");
      writeFileSync(record, JSON.stringify({ failed: "failed-00000002", version: "0.4.0", at: 2, reason: "not-started", error: "a test's" }), { mode: 0o600 });
      assert.deepEqual(await atNextStart(home), asPopup(FAILED("0.4.0", "Its script couldn't start.", { more: record })));
      await finds(home, "0.4.1", T0 + DAY);
      const usual = shows("0.4.1", false, CLICK("0.4.1"));
      if (isAtWork) {
        await nthTry(home, 3, atWork, { version: "0.4.1" });
        assert.deepEqual(await atNextStart(home, { at: T0 + DAY + 2 }), usual, "nothing to tell yet");
        rmSync(inUpdate(home, ...nthNames(3)), { recursive: true });
      }
      await nthTry(home, 3, network[0], { version: "0.4.1" });
      assert.deepEqual(await (isAtWork ? pass(T0 + DAY + 2) : atNextStart(home, { at: T0 + DAY + 2 })), usual);
      assert.deepEqual(await pass(T0 + DAY + 3), usual, "the next pass");
      assert.deepEqual(await atNextStart(home, { at: T0 + DAY + 4 }), usual, "the next start");
      await nthTry(home, 4, network[0], { version: "0.4.1" });
      assert.deepEqual(await atNextStart(home, { at: T0 + DAY + 5 }), shows("0.4.1", true, nthLine(home, 4, NETWORK, { version: "0.4.1" })));
    });
  }
  await t.test("the second one installs: nothing is told of the first, and nothing of it is left", async () => {
    const home = await offered();
    await nthTry(home, 1, network[0]);
    assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")));
    await nthTry(home, 2, ended);
    assert.deepEqual(await atNextStart(home, { running: "0.4.0" }), NO_OFFER);
    assert.deepEqual([namesOf(home, "run"), kept(home).told], [[], undefined]);
  });
});

const INSTALL_COMMAND = "curl -fsSL https://github.com/zhuconv/zenius/releases/latest/download/install.sh | bash";
/** What the user copies as this is pressed. */
async function copiedBy(pressing) {
  await chrome(`P.__copy = P.copy; P.__copied = []; P.copy = text => P.__copied.push(text);`);
  try {
    await pressing();
    return await chrome(`return P.__copied;`);
  } finally {
    await chrome(`P.copy = P.__copy;`);
  }
}

test("once the user has copied the install command, no quit without a click installs anything in this run of Zen, whichever release is on offer by then: that command finds nothing at work. A click still does, and from Zen's next start on so do the quits", async t => {
  await realRun();
  const line = (home, why, byQuit = false) => FAILED("0.4.0", why, { byQuit, more: log(home) });
  /** A home where a click's install has failed for this reason, and its popup's own button has copied the command. */
  const copied = async (cause = "network") => {
    const [put, why] = CAUSES[cause];
    const home = await offered();
    await putRun(home, put, { at: 1 });
    assert.deepEqual(await atNextStart(home), asPopup(line(home, why, true)));
    assert.deepEqual(await buttons(), BUTTONS.withCommand);
    await quits("goes");
    assert.deepEqual(await copiedBy(pressOwn), [INSTALL_COMMAND]);
    await h.until(async () => (await row()) === line(home, why)).catch(() => {});
    assert.deepEqual({ ...(await chrome(`return told();`)), row: await row() }, asBadge(line(home, why)), "the popup goes, and the words promise nothing of a quit");
    assert.equal(await asked(), 0, "Zen stays open");
    return home;
  };
  const installsNothing = async home => {
    await quit();
    assert.deepEqual([helpers(home), reason()], [[], COPIED]);
  };
  for (const cause of ["network", "slow"]) {
    await t.test(`${cause}: the quit after it, and the one after Zen's next start`, async () => {
      const home = await copied(cause);
      await installsNothing(home);
      assert.deepEqual(await atNextStart(home), asBadge(line(home, CAUSES[cause][1], true)));
      await quit();
      assert.deepEqual(await installed(home), [["0.4.0", "no"]]);
    });
  }
  await t.test("a later patch is on offer by the time Zen quits", async () => {
    const home = await copied();
    onGitHub("0.4.1");
    assert.deepEqual(await pass(T0 + DAY + 1), { ...badge("0.4.1"), row: CLICK("0.4.1") });
    await installsNothing(home);
  });
  await t.test("a click after it", async () => {
    const home = await copied();
    await clicked(home);
    await quit();
    assert.deepEqual(await installed(home), [["0.4.0", "yes"]]);
  });
  await t.test("the command was all there was, as this computer's Node.js was gone, and a click works by the time Zen quits", async () => {
    const home = newHome(TOLD);
    assert.deepEqual({ ...(await start({ home, ownTools: true })), row: await row() }, asBadge(COMMAND("0.4.0")));
    assert.deepEqual(await copiedBy(press), [INSTALL_COMMAND]);
    await putNodeBack();
    assert.deepEqual(await pass(T0 + DAY + 1), asBadge(CLICK("0.4.0")));
    await installsNothing(home);
  });
});

test("of an install that has ended and stays on record, what it was to install from and its copies go at Zen's next start, unless there's something else in its folder", async t => {
  await realRun();
  const copying = r => theRun("ended: it was in the middle of its copies").put(r).write("log", "what happened\n");
  const cleaning = r => r.started(GONE).journal({ step: "restored", outcome: "restored", fault: "release", reason: "install" }).folder("prepared", "undo").write("log", "what happened\n");
  const cases = {
    "it was stopped as it copied, after a quit without a click": [copying, false, () => asBadge(CLICK("0.4.0"))],
    "the same after a click": [copying, true, home => asPopup(FAILED("0.4.0", STOPPED, { byQuit: true, more: log(home) }))],
    "it had failed, and was stopped as it cleaned up after itself": [cleaning, false, home => asPopup(FAILED("0.4.0", INSTALL, { more: log(home) }))],
  };
  const inside = home => readdirSync(inUpdate(home, RUN)).sort();
  for (const [what, [put, byClick, shows]] of Object.entries(cases)) {
    await t.test(what, async () => {
      const home = await offered();
      await putRun(home, put, { byClick });
      const before = inside(home);
      const stays = before.filter(name => !/^(prepared|undo)/.test(name));
      assert.equal(before.length - stays.length, 2, before.join());
      for (const which of ["the next start", "the one after it"]) {
        const { row: words } = await atNextStart(home);
        assert.equal(words, shows(home).row, which);
        assert.deepEqual(inside(home), stays, which);
      }
    });
  }
  await t.test("a file more in it", async () => {
    const home = await offered();
    await putRun(home, r => copying(r).write("notes.txt", "someone's own"), { byClick: false });
    const its = picture(inUpdate(home, RUN));
    assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")));
    assert.deepEqual(picture(inUpdate(home, RUN)), its);
  });
});

test("after a failure of the release's own, a quit without a click leaves it at that, and the line stays; a click installs, and a newer release starts afresh", async t => {
  await realRun();
  const line = home => FAILED("0.4.0", INSTALL, { more: log(home) });
  const failed = async () => {
    const home = await offered();
    await putRun(home, endedAs("restored", "release", "install"), { byClick: false, at: 1 });
    assert.deepEqual(await atNextStart(home), asPopup(line(home)));
    return home;
  };
  await t.test("a quit without a click, and then the click", async () => {
    const home = await failed();
    await quit();
    assert.deepEqual([helpers(home), namesOf(home, "run")], [[], [RUN]]);
    assert.equal(reason(), HELD);
    assert.deepEqual(await atNextStart(home), asBadge(line(home)));

    const click = await clicked(home);
    await quit();
    assert.deepEqual(await installed(home), [["0.4.0", "yes"]]);
    const [{ run, job }] = helpers(home);
    assert.equal(job.click, click);
    // That script, a stand-in, ends without a result: the click's is the last one now, and it was no fault of the release's.
    await h.until(async () => !(await holds(home)), 10000);
    assert.deepEqual(await atNextStart(home), asPopup(FAILED("0.4.0", STOPPED, { byQuit: true })));
    assert.deepEqual(namesOf(home, "run").sort(), [RUN, run].sort(), "the last log of a failure stays");
    await quit();
    assert.deepEqual((await installed(home, 2))[1], ["0.4.0", "no"], "a quit without a click installs again");
  });
  await t.test("a newer release, a patch of the same series too", async () => {
    const home = await failed();
    await newer("0.4.1");
    assert.deepEqual(await start({ home, at: T0 + DAY + 1 }), badge("0.4.1"));
    assert.equal(await row(), CLICK("0.4.1"));
    assert.deepEqual(namesOf(home, "run"), [RUN], "its log stays until a release is in");
    await quit();
    assert.deepEqual(await installed(home), [["0.4.1", "no"]]);
  });
});

test("after a failure for another reason, the next quit without a click installs that release, after a click and without one", async t => {
  await realRun();
  for (const byClick of [true, false]) {
    await t.test(byClick ? "after a click" : "after a quit without one", async () => {
      const home = await offered();
      await putRun(home, endedAs("unchanged", "outside", "zen-open"), { byClick, at: 1 });
      assert.deepEqual(await atNextStart(home), byClick ? asPopup(FAILED("0.4.0", ZEN_OPEN, { byQuit: true, more: log(home) })) : asBadge(CLICK("0.4.0")));
      await quit();
      assert.deepEqual(await installed(home), [["0.4.0", "no"]]);
    });
  }
});

test("an install that couldn't be started is told of at Zen's next start, and a click whose Zen crashed before it quit isn't", async t => {
  const couldnt = home => FAILED("0.4.0", "Its script couldn't start.", { more: inUpdate(home, namesOf(home, "failed")[0]) });
  for (const byClick of [true, false]) {
    await t.test(byClick ? "after a click, beside the marker of another one" : "after a quit without one", async () => {
      const home = await offered();
      if (byClick) {
        await clicked(home);
      }
      await startsAs(`throw new Error("a test's start fails");`);
      await quit();
      writeFileSync(inUpdate(home, `${MARKER}.json`), markerText());
      assert.deepEqual(await atNextStart(home), asPopup(couldnt(home)));
      const [record, ...others] = namesOf(home, "failed");
      assert.deepEqual([namesOf(home, "click"), !!record, others], [[], true, []], "that one goes, and the record stays");
      await quit();
      assertNone(home, "a quit without a click tries it no more");
      assert.equal(reason(), HELD);
      assert.deepEqual(await atNextStart(home), asBadge(couldnt(home)));
      await clicked(home);
      await quit();
      const { run, job } = await started(home);
      assert.equal(job.reopen, "yes");
      // That script, a stand-in, ends without a result.
      await h.until(async () => !(await holds(home)), 10000);
      assert.deepEqual(await atNextStart(home), asPopup(FAILED("0.4.0", STOPPED, { byQuit: true })), "once a click has started an install, that one counts");
      const both = () => [namesOf(home, "run"), namesOf(home, "failed")];
      assert.deepEqual(both(), [[run], [record]], "the record right before it stays beside it");
      assert.deepEqual(await atNextStart(home), asBadge(FAILED("0.4.0", STOPPED, { byQuit: true })));
      assert.deepEqual(both(), [[run], [record]], "for as long as it does");
      assert.deepEqual(await atNextStart(home, { running: "0.4.0" }), NO_OFFER);
      assert.deepEqual(both(), [[], []], "and goes with it");
    });
  }
  await t.test("that click alone", async () => {
    const home = await offered();
    writeFileSync(inUpdate(home, `${MARKER}.json`), markerText());
    assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")));
    assert.deepEqual(namesOf(home, "click"), []);
    await quit();
    assert.equal((await started(home)).job.reopen, "no", "and the next quit installs");
  });
  await t.test("on a full disk, where the click's marker is all there is", async () => {
    const home = await offered();
    writeFileSync(inUpdate(home, "failed-0123abcd.json"), markerText(), { mode: 0o600 });
    assert.deepEqual(await atNextStart(home), asPopup(FAILED("0.4.0", "Its script couldn't start.")));
    assert.equal((await left(home)).held, "0.4.0");
  });
  await t.test("once a newer release is on offer, the record goes", async () => {
    const home = await offered();
    await startsAs(`throw new Error("a test's start fails");`);
    await quit();
    assert.deepEqual(await atNextStart(home), asPopup(couldnt(home)));
    await newer("0.5.0");
    assert.equal(namesOf(home, "failed").length, 1);
    assert.deepEqual(await start({ home, at: T0 + DAY + 1 }), badge("0.5.0"));
    assert.deepEqual(namesOf(home, "failed"), []);
  });
  await t.test("and once that release runs", async () => {
    const home = await offered();
    await startsAs(`throw new Error("a test's start fails");`);
    await quit();
    assert.deepEqual(await atNextStart(home, { running: "0.4.0" }), NO_OFFER);
    assert.deepEqual(namesOf(home, "failed"), []);
  });
  await t.test("anything else at such a name says nothing, and stays", async () => {
    const own = { failed: "failed-0123abcd", version: "0.4.0", at: 1766558000, reason: "not-started", error: "why" };
    const path = home => inUpdate(home, "failed-0123abcd.json");
    const contents = {
      nothing: "",
      "a part of it": JSON.stringify(own).slice(0, -1),
      "another one's": JSON.stringify({ ...own, failed: "failed-ffffffff" }),
      "no version": JSON.stringify({ ...own, version: undefined }),
      "a time that isn't one": JSON.stringify({ ...own, at: "soon" }),
      "a click that isn't one": JSON.stringify({ ...own, click: "mine" }),
      "no reason": JSON.stringify({ ...own, reason: undefined }),
      "something more": JSON.stringify({ ...own, note: "someone's own" }),
      "not an object": "7",
    };
    const puts = {
      ...Object.fromEntries(Object.entries(contents).map(([what, holds]) => [what, home => writeFileSync(path(home), holds)])),
      "a link to such a record": home => (writeFileSync(join(home, "elsewhere.json"), JSON.stringify(own)), symlinkSync(join(home, "elsewhere.json"), path(home))),
      "a link to nothing": home => symlinkSync(join(home, "nowhere"), path(home)),
      "a folder": home => mkdirSync(path(home)),
    };
    for (const [what, put] of Object.entries(puts)) {
      const home = newHome();
      put(home);
      const before = picture(home);
      assert.deepEqual(await left(home), { isUnsettled: false, cut: null, failed: null, held: null, back: null }, what);
      await clearEnded(home);
      assert.deepEqual(picture(home), before, what);
    }
  });
});

test("the release's files had changed as Zen quit: nothing is on offer then, so the popup gives the command, and a click tries again once the next check has them", async () => {
  const home = await offered();
  const path = join(folderOf(home), PACKAGE);
  writeFileSync(path, readFileSync(path).subarray(1));
  await quit();
  const more = inUpdate(home, namesOf(home, "failed")[0]);
  const why = "Its files on this computer had changed.";
  assert.deepEqual(await atNextStart(home), asPopup(FAILED("0.4.0", why, { byClick: false, more })));
  assert.deepEqual(await buttons(), BUTTONS.command);
  await quits("goes");
  assert.deepEqual(await copiedBy(press), [INSTALL_COMMAND]);
  assert.equal(await asked(), 0);
  assert.deepEqual(await look(T0 + DAY + 1), badge("0.4.0"));
  assert.equal(await row(), FAILED("0.4.0", why, { more }));
});

/** What the script of that install leaves in its journal when a click to go on with it comes to nothing: why, without an outcome. */
const gaveUp = (home, { step = "waiting", fault = "outside", ...why }) =>
  writeFileSync(inUpdate(home, RUN, "journal"), recordText({ format: 1, run: RUN, version: "0.4.0", ...GONE, step, fault, ...why }), { mode: 0o600 });
/** The installer of a release has settled that install by hand (scripts/release-install.sh). */
function settleByHand(home) {
  for (const name of ["prepared", "undo"]) {
    rmSync(inUpdate(home, RUN, name), { recursive: true });
  }
  writeFileSync(inUpdate(home, RUN, "result"), recordText({ format: 1, run: RUN, version: "0.4.0", outcome: "unchanged", fault: "outside", reason: "by-hand" }));
}

test("an install that didn't finish has its popup at each start, whichever version runs, with both ways to go on: a click finishes it, and a quit without one does nothing", async t => {
  await realRun();
  for (const running of ["0.3.0", "0.4.0"]) {
    await t.test(`zenius ${running} runs`, async () => {
      const home = await offered();
      await putRun(home, withLog);
      const its = [picture(inUpdate(home, RUN)), namesOf(home, "click")];
      await quits("goes");
      for (const which of ["the next start", "the one after it", "one more, for the click"]) {
        assert.deepEqual(await atNextStart(home, { running }), asPopup(CUT("0.4.0", { more: log(home) })), which);
        assert.deepEqual(await buttons(), BUTTONS.cut);
        if (which !== "one more, for the click") {
          await quit();
          assert.deepEqual([await asked(), helpers(home)], [0, []], "a quit without a click");
        }
      }
      assert.deepEqual([picture(inUpdate(home, RUN)), namesOf(home, "click")], its);
      assert.deepEqual([kept(home).ran, kept(home).popup], ["0.3.0", TOLD.popup], "the new one isn't in yet, though it may run, and none of these was the popup of its series");

      const click = await clicked(home);
      assert.deepEqual(namesOf(home, "click"), [...its[1], `${click}.json`].sort());
      await quit();
      await h.until(() => helpers(home).length > 0, 10000);
      const pid = await chrome(`return Services.appinfo.processID;`);
      assert.deepEqual(helpers(home).map(({ run, args, how, zen }) => [run, args, how, zen]), [[RUN, 3, "finish", pid]]);
      assert.deepEqual([namesOf(home, "run"), namesOf(home, "click")], [[RUN], its[1]]);
      assert.equal(JSON.parse(readFileSync(inUpdate(home, RUN, "tried"), "utf8")).click, click, "that it was tried is on record there, under the click's own marker");
    });
  }
  await t.test("put off, it stays away until the next start, past an answer from GitHub too", async () => {
    const home = await offered();
    await putRun(home, cutOff);
    assert.deepEqual(await atNextStart(home), asPopup(CUT("0.4.0")));
    await notNow();
    assert.deepEqual({ ...(await look(T0 + DAY + 1)), row: await row() }, asBadge(CUT("0.4.0")));
    assert.equal(kept(home).attemptedAt, T0 + DAY + 1);
    assert.deepEqual(await atNextStart(home, { at: T0 + DAY + 2 }), asPopup(CUT("0.4.0")));
  });
  await t.test("a cancelled quit leaves it as it was", async () => {
    const home = await offered();
    await putRun(home, cutOff);
    const its = [picture(inUpdate(home, RUN)), namesOf(home, "click")];
    assert.deepEqual(await atNextStart(home), asPopup(CUT("0.4.0")));
    await quits("stays");
    await press();
    await h.until(async () => (await asked()) === 1, 15000);
    await settled();
    assert.deepEqual({ ...(await look(T0 + 2)), row: await row() }, asBadge(CUT("0.4.0")));
    await quit();
    assert.deepEqual([helpers(home), picture(inUpdate(home, RUN)), namesOf(home, "click")], [[], ...its]);
  });
  await t.test("that click's quit is a restart: nothing goes on, and every file stays", async () => {
    const home = await offered();
    await putRun(home, cutOff);
    writeFileSync(inUpdate(home, "undefined.json"), "someone's own");
    const all = () => [namesOf(home, "click"), ...["undefined.json", `${MARKER}.json`, RUN].map(name => picture(inUpdate(home, name)))];
    const its = all();
    await atNextStart(home);
    await clicked(home);
    await chrome(`P.__check.restarting = () => true;`);
    await quit();
    assert.equal(reason(), "Zen starts again by itself");
    assert.deepEqual([helpers(home), all()], [[], its]);
  });
  await t.test("an install by hand settles it before the click: Zen isn't asked to quit, and the usual offer is back at the next look", async () => {
    const home = await offered();
    await putRun(home, cutOff);
    assert.deepEqual(await atNextStart(home), asPopup(CUT("0.4.0")));
    settleByHand(home);
    await quits("goes");
    await press();
    await settled();
    assert.equal(await asked(), 0);
    assert.deepEqual({ ...(await chrome(`return told();`)), row: await row() }, NO_OFFER);
    assert.deepEqual({ ...(await look(T0 + 2)), row: await row() }, asBadge(CLICK("0.4.0")));
  });
});

test("when nothing comes of a click that was to go on with it, the next start's popup says so, with the log, and has the command alone", async t => {
  await realRun();
  const tries = {
    "its script ends without a result": ["finish"],
    "the same, for a click that was to put the old release back": ["restore"],
    "its script can't be started as Zen quits": ["finish", "a test's start fails"],
  };
  for (const [what, [how, error]] of Object.entries(tries)) {
    await t.test(what, async () => {
      const home = await offered();
      await putRun(home, withLog);
      await atNextStart(home);
      await clicked(home, how === "restore" ? pressOwn : press);
      if (error) {
        await startsAs(`throw new Error(${JSON.stringify(error)});`);
      }
      await quit();
      assert.equal(failure(), error);
      assert.deepEqual(namesOf(home, "failed"), []);
      const begun = error ? [] : [how];
      await h.until(() => helpers(home).length === begun.length, 10000);
      const line = CUT("0.4.0", { byClick: false, tried: true, more: log(home) });
      for (const which of ["the next start", "the one after it"]) {
        assert.deepEqual(await atNextStart(home), asPopup(line), which);
        assert.deepEqual(await buttons(), BUTTONS.command);
        await quit();
      }
      assert.deepEqual(helpers(home).map(each => each.how), begun, "a quit without a click does nothing");
      settleByHand(home);
      assert.deepEqual(await atNextStart(home), asBadge(CLICK("0.4.0")));
      assert.deepEqual(namesOf(home, "run"), [], "an install by hand ends that, and nothing of it stays");
    });
  }
  for (const [what, put, tried] of [
    ["the first such click", withLog, false],
    ["one after another, whose reason is still in the journal", r => theRun("cut: the same, for a reason that its journal has, without an outcome").put(r).write("log", "what happened\n"), ZEN_OPEN],
  ]) {
    await t.test(`the disk has no room for the click's marker: Zen isn't asked to quit for nothing, and the popup says so at once; ${what}`, async () => {
      const home = await offered();
      await putRun(home, put);
      const its = [picture(inUpdate(home, RUN)), namesOf(home, "click")];
      await atNextStart(home);
      await quits("goes");
      await fillDisk();
      try {
        await press();
        await settled();
      } finally {
        await makeRoom();
      }
      assert.equal(await asked(), 0);
      assert.deepEqual({ ...(await chrome(`return told();`)), row: await row() }, asPopup(CUT("0.4.0", { byClick: false, tried: true, more: log(home) })));
      assert.deepEqual(await buttons(), BUTTONS.command);
      assert.deepEqual([picture(inUpdate(home, RUN)), namesOf(home, "click")], its);
      // With room again, the next look finds that a click works.
      assert.deepEqual({ ...(await look(T0 + 2)), row: await row() }, asPopup(CUT("0.4.0", { tried, more: log(home) })));
    });
  }
});

test("when a click that was to go on with it comes to nothing for a reason that another one can help with, the next start's popup says why, and has all three ways again", async t => {
  await realRun();
  const CUT_SHORT = "its script was cut off, and the computer has started since";
  /** What the journal has then, and what the popup says. */
  const WHY = {
    "zen-open": [{ reason: "zen-open" }, { tried: "Zen was open again." }],
    "zen-running": [{ reason: "zen-running" }, { tried: "Zen took too long to quit." }],
    busy: [{ reason: "busy" }, { tried: "another install was under way." }],
    stopped: [{ reason: "stopped" }, { tried: "something ended it before it began." }],
    [CUT_SHORT]: [{ step: "installing", fault: null, boot: EARLIER }, { tryWasCut: true }],
  };
  /** A home where such a click has come to nothing, for what the journal says. */
  const inVain = async (which, why) => {
    const home = await offered();
    await putRun(home, withLog);
    await atNextStart(home);
    await clicked(home, which);
    await quit();
    await h.until(() => helpers(home).length === 1, 10000);
    gaveUp(home, why);
    return home;
  };
  const [finish, restore] = RECORDS.ways;
  for (const [what, how] of [["zen-open", finish], ["zen-open", restore], ["zen-running", finish], ["busy", restore], ["stopped", finish], [CUT_SHORT, finish], [CUT_SHORT, restore]]) {
    await t.test(`${what}, after a click to ${how}`, async () => {
      const which = how === finish ? press : pressOwn;
      const [why, words] = WHY[what];
      const home = await inVain(which, why);
      const more = log(home);
      for (const at of ["the next start", "the one after it", "one more, for the click"]) {
        assert.deepEqual(await atNextStart(home), asPopup(CUT("0.4.0", { ...words, more })), at);
        assert.deepEqual(await buttons(), BUTTONS.cut);
        if (at !== "one more, for the click") {
          await quit();
          assert.equal(helpers(home).length, 1, "a quit without a click does nothing");
        }
      }
      const click = await clicked(home, which);
      await quit();
      await h.until(() => helpers(home).length === 2, 10000);
      assert.deepEqual(helpers(home).map(each => each.how), [how, how]);
      assert.deepEqual([JSON.parse(readFileSync(inUpdate(home, RUN, "tried"), "utf8")).click, namesOf(home, "click")], [click, [`${MARKER}.json`]], "its marker takes the place of the first one's");
      // This time the script, a stand-in, leaves no word: what the journal says is of the click before.
      assert.deepEqual(await atNextStart(home), asPopup(CUT("0.4.0", { byClick: false, tried: true, more })));
      assert.deepEqual(await buttons(), BUTTONS.command);
    });
  }
  const others = {
    "no reason, and the computer hasn't started since, as when its script breaks each time": { step: "installing", fault: null },
    "the same, where the journal doesn't know of which start it is": { step: "installing", fault: null, boot: "unknown" },
    "a reason outside the release that no other click can help with": { reason: "node" },
    "the release's own, as when its installer fails and the old release can't be put back": { step: "restoring", fault: "release", reason: "install" },
    "the same, and the computer has started since": { step: "restoring", fault: "release", reason: "install", boot: EARLIER },
    "its script broke, and says so": { step: "installing", fault: "release", reason: "broke" },
    "the same once the computer has started since, which must not make it one that was cut off": { step: "installing", fault: "release", reason: "broke", boot: EARLIER },
    "one of those four as the release's own": { fault: "release", reason: "busy" },
    "one of the four without whose fault that was, and the computer has started since": { fault: null, reason: "busy", boot: EARLIER },
    "a word of a later release": { reason: "as it likes" },
    "one of the four beside an outcome that isn't known": { outcome: "unknown", reason: "busy" },
    "one of the four in another release's journal": { version: "0.4.1", reason: "busy" },
  };
  for (const [what, why] of Object.entries(others)) {
    await t.test(`${what}: the command alone, and the popup doesn't say why`, async () => {
      const home = await inVain(press, why);
      assert.deepEqual(await atNextStart(home), asPopup(CUT("0.4.0", { byClick: false, tried: true, more: log(home) })));
      assert.deepEqual(await buttons(), BUTTONS.command);
    });
  }
  await t.test("no reason, and the computer's own mark can't be read: the command alone, and the popup doesn't say why", async t => {
    const home = await inVain(press, { step: "installing", fault: null, boot: EARLIER });
    await unmark(t);
    assert.deepEqual(await atNextStart(home), asPopup(CUT("0.4.0", { byClick: false, tried: true, more: log(home) })));
  });
  await t.test("another file at the place of the click's marker stays", async () => {
    const home = await inVain(press, { reason: "busy" });
    writeFileSync(inUpdate(home, RUN, "tried"), "someone's own");
    gaveUp(home, { reason: "busy" });
    await atNextStart(home);
    await clicked(home);
    await quit();
    await h.until(() => helpers(home).length === 2, 10000);
    assert.equal(readFileSync(inUpdate(home, RUN, "tried"), "utf8"), "someone's own");
  });
});

test("an install that didn't finish takes the command where no click can go on with it, with no other button", async t => {
  await realRun();
  const usual = { cgroup: "", bash: "/bin/bash" };
  const cases = {
    "its records are empty": [theRun("cut: its records are empty, as a power cut may leave them").put, usual, null],
    "its script is gone": [theRun("cut: its script is gone").put, usual, "0.4.0"],
    "its script is another one": [r => (cutOff(r), appendFileSync(join(r.at, "update-helper.sh"), "# more\n")), usual, "0.4.0"],
    "Zen is in a systemd service that ends with it": [cutOff, { ...usual, cgroup: inUnit("app-zen@1f2e.service"), asks: systemctl("systemd 255").path }, "0.4.0"],
    "there's no bash": [cutOff, { ...usual, bash: "/nowhere/bash" }, "0.4.0"],
  };
  for (const [what, [put, has, version]] of Object.entries(cases)) {
    await t.test(what, async () => {
      const home = await offered();
      await putRun(home, put);
      await inZen();
      assert.deepEqual(await start({ home, at: T0 + 1 }), popup(version));
      await chrome(`Object.assign(P.__check.release, { cgroup: async () => arg.cgroup, bash: arg.bash, systemctl: arg.asks });`, has);
      assert.deepEqual(await look(T0 + 2), popup(version));
      assert.deepEqual([await row(), await buttons()], [CUT(version, { byClick: false }), BUTTONS.command]);
      await quit();
      assert.deepEqual([helpers(home), namesOf(home, "run")], [[], [RUN]]);
    });
  }
});

test("an install that didn't finish, in a Zen that KDE has started in a service of its own: the click, since that service lasts until the script is done", async () => {
  await realRun();
  const home = await offered();
  await putRun(home, cutOff);
  await inZen();
  const asks = systemctl("systemd 255");
  assert.deepEqual(await start({ home, at: T0 + 1, cgroup: inUnit(KDE_SERVICE), files: { systemctl: asks.path } }), popup("0.4.0"));
  assert.deepEqual([await row(), await buttons()], [CUT("0.4.0"), BUTTONS.cut]);
  assert.equal(asks.asked().length, 1);
});

test("the check is turned off while systemd is asked for an install that didn't finish: what asks it is killed, and nothing shows", async t => {
  await realRun();
  const home = await offered();
  await putRun(home, cutOff);
  const asks = systemctl("one that hangs");
  t.after(asks.end);
  // Its own limit is far off.
  const started = start({ home, at: T0 + 1, cgroup: inUnit(KDE_SERVICE), files: { systemctl: asks.path, systemctlTimeoutMs: 5 * 60 * 1000 } });
  await h.until(() => asks.starts().length === 1, 20000);
  await setPref(CHECK, false);
  assert.deepEqual(await started, NOTHING);
  const [pid] = asks.starts();
  await h.until(() => !runs(pid), 10000).catch(() => {});
  assert.equal(runs(pid), false);
});

test("the records go while a click is under way, and its own marker stays", async () => {
  const home = await onRecord(ended);
  const names = await chrome(
    `${UPDATE_RUN}
     const run = new UpdateRun(arg);
     const marker = run.remember("0.5.0");
     await marker.written;
     await run.clearEnded("0.4.0");
     return [marker.name];`,
    home
  );
  assert.deepEqual([namesOf(home, "click"), namesOf(home, "run")], [names.map(name => `${name}.json`), []]);
});
