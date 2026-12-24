// What zenius's own installs can leave in ~/.zenius/update, a folder each, of
// every kind, and what becomes of it. Two programs read these folders, by the
// same questions in the same order, and the tests of both go through the cases
// here:
// - zenius, at its start and before a quit without a click (stateOf in
//   runtime/JS/zenius/modules/updaterun.sys.mjs; tests/core/update-run.test.mjs);
// - a release's installer, once it has installed and as it uninstalls (state_of
//   in scripts/release-install.sh; sdk/test/release.test.ts).
// The update's script asks only whether another one is half done
// (is_other_half_done in scripts/update-helper.sh; sdk/test/update-helper.test.ts).
//
//   for (const { what, is, put } of RUNS) put(makeRun(join(update, newName()), job));

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

/** The mark of this start of the computer, as the records have it. */
export const BOOT =
  process.platform === "darwin"
    ? execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8" }).trim()
    : readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
/** That of an earlier one. */
export const EARLIER = "01234567-89ab-cdef-0123-456789abcdef";
/** The id of a process that has ended. */
export const gone = () => spawnSync("true").pid;

/** A script's process on record: one that's there, this test's own; one that has ended; and one of an earlier start, whose id another process has by now. */
export const THERE = { pid: process.pid, boot: BOOT };
export const GONE = { pid: gone(), boot: BOOT };
const BEFORE = { pid: process.pid, boot: EARLIER };

/** The text of a record: a line for each value, but for null, and the last one, wherever that is among them. */
export const recordText = ({ end: _end, ...values }) =>
  Object.entries({ ...values, end: "yes" })
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([name, value]) => `${name}=${value}\n`)
    .join("");

/**
 * The lines of a job that zenius 0.3.1 wrote after a click, on Linux. Its jobs
 * outlive it, so this file never changes: the script of each later release has
 * to take such a job from 0.3.1, and each later zenius has to read what the
 * install left, and to clear it.
 */
export const JOB_LINES = readFileSync(new URL("../fixtures/update-job-0.3.1.txt", import.meta.url), "utf8")
  .split("\n")
  .filter(line => line && line !== "end=yes")
  .map(line => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]);
/**
 * What zenius 0.3.1 goes by in the script of each later release, with every word
 * that it decides by. This file never changes either: a later script that says it
 * in another way would leave 0.3.1 without a word for the user, or with a wrong
 * one, and its own tests may well change along with it.
 * As lines: its journal while it's at work (`atWork`), once a finish or a
 * put-back has come to nothing (`inVain`), and once the install is `over`, its
 * `result`, and the result once the user has had the old release put back
 * (`putBack`). Then the `outcomes`, the first of which is that the release is in,
 * the `faults`, what in a run's folder says that it's `halfDone`, the reasons that
 * another try `helps` with, and the two `ways` in which 0.3.1 starts that script to
 * go on with an install.
 */
export const RECORDS = JSON.parse(readFileSync(new URL("../fixtures/update-records-0.3.1.json", import.meta.url), "utf8"));
/** Such a job for this version, from this start of the computer, whose Zen has ended. */
export const jobOf = version => ({ ...Object.fromEntries(JOB_LINES), version, pid: GONE.pid, boot: BOOT });

/**
 * Puts one install on record in the new folder `at`, with its script and its
 * job whole. What else is there is up to a case, by what this returns.
 *
 * @param {string} at
 * @param {Record<string, string|number|null>} job  its values, but for its run
 * @param {string} [script]
 */
export function makeRun(at, job, script = "#!/bin/bash\n") {
  const run = basename(at);
  const its = { ...job, run };
  const about = { format: its.format, run, version: its.version };
  const usual = text => text;
  const write = (name, text) => writeFileSync(join(at, name), text, { mode: 0o600 });
  mkdirSync(at, { recursive: true, mode: 0o700 });
  write("job", recordText(its));
  write("update-helper.sh", script);
  const r = {
    at,
    run,
    // Each of the four records: with these values changed, and its text by `cut`.
    job: (changes, cut = usual) => (write("job", cut(recordText({ ...its, ...changes }))), r),
    started: (owner, cut = usual) => (write("started", cut(recordText(owner))), r),
    journal: (values, cut = usual) => (write("journal", cut(recordText({ ...about, ...GONE, step: "preparing", ...values }))), r),
    result: (values, cut = usual) => (write("result", cut(recordText({ ...about, ...values }))), r),
    write: (name, text) => (write(name, text), r),
    empty: (...names) => (names.forEach(name => write(name, "")), r),
    /** This file is from a minute ago. */
    aged: name => (utimesSync(join(at, name), Date.now() / 1000 - 60, Date.now() / 1000 - 60), r),
    without: (...names) => (names.forEach(name => rmSync(join(at, name), { recursive: true, force: true })), r),
    /** Folders of the script's, with something in each. */
    folder(...names) {
      for (const name of names) {
        mkdirSync(join(at, name, "release/scripts"), { recursive: true });
        writeFileSync(join(at, name, "release/RELEASE"), "version=0.3.0\n");
        symlinkSync("/node/bin/node", join(at, name, "node"));
      }
      return r;
    },
    /** The installer's own mark that it had begun. */
    begun: () => (r.folder("prepared"), write("prepared/begun", ""), r),
    /** This file is elsewhere, and a link to it has its name. */
    linked: name => (renameSync(join(at, name), `${at}-${name}`), symlinkSync(join("..", `${run}-${name}`), join(at, name)), r),
    /** A folder has this file's name. */
    asFolder: name => (r.without(name), mkdirSync(join(at, name)), r),
  };
  return r;
}

const withoutEnd = text => text.replace(/end=yes\n$/, "");
const INSTALLED = { step: "installed", outcome: "installed" };
/** Words of a release that this one doesn't know. */
const ODD = { outcome: "unchanged", fault: "nobody" };

/** What a folder is, by the questions' order, and each case of it. */
const KINDS = {
  // Not an install: what has its name isn't a folder.
  none: {
    "a link to a whole one elsewhere": r => {
      r.started(GONE).result({ outcome: "installed" });
      renameSync(r.at, `${r.at}-moved`);
      symlinkSync(`${r.run}-moved`, r.at);
    },
    "a file": r => {
      rmSync(r.at, { recursive: true });
      writeFileSync(r.at, "someone's own");
    },
  },
  // Its records say how it ended: its result, or its journal before that.
  over: {
    "installed, and its process is there to open Zen": r => r.started(THERE).journal({ ...THERE, ...INSTALLED }).result({ outcome: "installed" }),
    "restored, by the release's fault": r => r.started(GONE).result({ outcome: "restored", fault: "release", reason: "install" }),
    "restored, by another one's": r => r.started(GONE).result({ outcome: "restored", fault: "outside", reason: "zen-open" }),
    "unchanged, by the release's fault": r => r.started(GONE).result({ outcome: "unchanged", fault: "release", reason: "files" }),
    "unchanged, since its script broke before its first change, by its journal alone": r => r.started(GONE).journal({ step: "preparing", outcome: "unchanged", fault: "release", reason: "broke" }).folder("prepared"),
    "unchanged, by another one's, for a reason of a later release": r => r.started(GONE).result({ outcome: "unchanged", fault: "outside", reason: "as it likes", more: "=" }),
    "it was cut off as it cleaned up after itself": r => r.started(GONE).journal(INSTALLED).folder("undo"),
    "the same, with an empty result, as a power cut may leave it": r => r.started(GONE).journal(INSTALLED).folder("undo").empty("result"),
    "the same, with a part of its result": r => r.started(GONE).journal(INSTALLED).folder("undo").result({ outcome: "installed" }, withoutEnd),
    "it was cut off as its records were taken away": r => r.without("update-helper.sh").started(GONE).journal(INSTALLED).folder("undo"),
    "the computer has started again since": r => r.job({ boot: EARLIER }).started(BEFORE).journal({ ...BEFORE, ...INSTALLED }).result({ outcome: "installed" }),
  },
  // No script, and nothing that one leaves once it may have changed something.
  unbegun: {
    "nothing is in it": r => r.without("job", "update-helper.sh"),
    "an empty job": r => r.empty("job").without("update-helper.sh"),
    "a part of its job": r => r.job({}, text => text.slice(0, 100)).without("update-helper.sh"),
    "a few letters of its job": r => r.job({}, text => text.slice(0, 15)).without("update-helper.sh"),
    "its job alone": r => r.without("update-helper.sh"),
    "its job, and a part of its script by another name": r => r.without("update-helper.sh").write("update-helper.sh.new", "#!/bin"),
    "it had ended, and a part of its records was taken away": r => r.without("update-helper.sh").started(GONE).journal({ step: "copying" }).folder("prepared", "undo.new"),
  },
  // The same, but it isn't certainly the updater's: what's there for its job is no part of one.
  other: {
    "a link to a job": r => r.without("update-helper.sh").linked("job"),
    "a link to nothing for its job": r => (r.without("job", "update-helper.sh"), symlinkSync("nowhere", join(r.at, "job"))),
    "a folder for its job": r => r.without("update-helper.sh").asFolder("job"),
    "someone's own text": r => r.without("update-helper.sh").write("job", "someone's own"),
    "a text that begins with empty lines": r => r.without("update-helper.sh").write("job", "\n\nsomeone's own\n"),
    "a text that only begins as a job does": r => r.without("update-helper.sh").write("job", "format=1\n\nsomeone's own\n"),
    "empty lines alone": r => r.without("update-helper.sh").write("job", "\n\n"),
    "zero bytes, as a power cut may leave them": r => r.without("update-helper.sh").write("job", "\0".repeat(200)),
    "what isn't text at all": r => r.without("update-helper.sh").write("job", Buffer.from([0xff, 0xfe, 0x0a])),
    "another install's job": r => r.without("update-helper.sh").job({ run: "run-ffffffff" }),
    "a part of another install's job": r => r.without("update-helper.sh").job({ run: "run-ffffffff" }, text => text.slice(0, 100)),
    "a file more, and no job": r => r.without("job", "update-helper.sh").write("notes.txt", "someone's own"),
  },
  // Of this start of the computer, without a whole result, and its process is there or isn't known.
  open: {
    "its process is there": r => r.started(THERE),
    "its process is there, by its journal alone": r => r.journal(THERE),
    "its process is there, and couldn't read the mark of its start": r => r.job({ boot: EARLIER }).journal({ ...THERE, boot: "unknown" }),
    "it installs": r => r.started(THERE).journal({ ...THERE, step: "installing" }).folder("undo").begun(),
    "another process goes on with it": r => r.started(GONE).journal({ ...THERE, step: "installing" }).folder("undo").begun(),
    "the same, after the computer has started again": r => r.job({ boot: EARLIER }).started(BEFORE).journal(THERE).folder("undo").begun(),
    "the same, and that one couldn't read the mark of its start": r => r.job({ boot: EARLIER }).started(BEFORE).journal({ ...THERE, boot: "unknown" }).folder("undo").begun(),
    "its process is there, and a part of a result": r => r.started(THERE).result({ outcome: "installed" }, withoutEnd),
    "its process is there, and its job can't be read": r => r.empty("job").started(THERE),
    "nothing says which process it is": () => {},
    "the same, with its copies": r => r.folder("undo"),
    "an empty record of its process": r => r.empty("started"),
    "a part of that record": r => r.started(GONE, withoutEnd),
    "a process without an id": r => r.started({ ...GONE, pid: null }),
    "an id that isn't one": r => r.started({ ...GONE, pid: "x1" }),
    "a process without a mark": r => r.started({ ...GONE, boot: null }),
    "two ids": r => r.started(GONE, text => `pid=${GONE.pid}\n${text}`),
    "an empty journal": r => r.started(GONE).empty("journal"),
    "a part of its journal": r => r.started(GONE).journal({}, withoutEnd),
    "a journal that names no process": r => r.started(GONE).journal({ pid: null }),
    "another install's journal": r => r.started(GONE).journal({ run: "run-ffffffff" }),
    "a link to its journal": r => r.started(GONE).journal({}).linked("journal"),
    "a folder for its journal": r => r.started(GONE).asFolder("journal"),
  },
  // What a script leaves once it may have changed something.
  cut: {
    "its process is gone": r => r.started(GONE).journal({ step: "installing" }).folder("undo").begun(),
    "its installer hadn't begun": r => r.started(GONE).journal({ step: "copying" }).folder("prepared", "undo"),
    "its installer had, and its copies are gone": r => r.started(GONE).journal({ step: "installing" }).begun(),
    "it has no journal": r => r.started(GONE).folder("undo"),
    "its script is gone": r => r.without("update-helper.sh").started(GONE).journal({ step: "installing" }).folder("undo").begun(),
    "a click that was to go on with it came to nothing": r => r.started(GONE).journal({ step: "installing" }).aged("journal").folder("undo").begun().write("tried", "{}"),
    "the same, for a reason that its journal has, without an outcome": r => r.write("tried", "{}").started(GONE).journal({ step: "waiting", fault: "outside", reason: "zen-open" }).folder("undo").begun(),
    "a click like that, whose script was cut off itself before the computer's last start": [r => r.write("tried", "{}").job({ boot: EARLIER }).started(BEFORE).journal({ ...BEFORE, step: "installing" }).folder("undo").begun(), "open"],
    "the same, but its script is of this start": [r => r.write("tried", "{}").job({ boot: EARLIER }).started(BEFORE).journal({ step: "installing" }).folder("undo").begun(), "open"],
    "it failed, and the old release couldn't be put back, for such a reason": r => r.started(GONE).journal({ step: "restoring", fault: "outside", reason: "zen-open" }).folder("undo").begun(),
    "the same, by the release's own fault": r => r.started(GONE).journal({ step: "restoring", fault: "release", reason: "install" }).folder("undo").begun(),
    "a result that says no fault that's known": r => r.started(GONE).result(ODD).folder("undo"),
    "the same, and its process is there": r => r.started(THERE).result(ODD).folder("undo"),
    "the computer has started again since": [r => r.job({ boot: EARLIER }).started(BEFORE).folder("undo"), "open"],
    "the same, and nothing says which process it was": [r => r.job({ boot: EARLIER }).folder("undo"), "open"],
    "the same, with an empty journal": [r => r.job({ boot: EARLIER }).empty("journal").folder("undo"), "open"],
    "the same, with a link to its journal": [r => r.job({ boot: EARLIER }).started(BEFORE).journal(BEFORE).linked("journal").folder("undo"), "open"],
    "another process went on with it then, which couldn't read the mark of its start, and is gone": [r => r.job({ boot: EARLIER }).started(BEFORE).journal({ ...GONE, boot: "unknown" }).folder("undo"), "open"],
    "its records are empty, as a power cut may leave them": [r => r.empty("job", "update-helper.sh", "started", "journal").folder("undo"), "open"],
  },
  // It had changed nothing, and all that's there says so.
  ended: {
    "it never wrote a word": r => r.started(GONE),
    "only its journal says which process it was": r => r.journal({}),
    "its process couldn't read the mark of its start, and is gone": r => r.job({ boot: EARLIER }).journal({ ...GONE, boot: "unknown" }),
    "it was preparing": r => r.started(GONE).journal({}).folder("prepared").empty("prepare.out", "log", "journal.new"),
    "it was in the middle of its copies": r => r.started(GONE).journal({ step: "copying" }).folder("prepared", "undo.new"),
    "a fault and a reason in its journal, without an outcome": r => r.started(GONE).journal({ fault: "outside", reason: "stopped" }),
    "the computer has started again since": [r => r.job({ boot: EARLIER }).started(BEFORE).journal(BEFORE), "open"],
    "the same, and nothing says which process it was": [r => r.job({ boot: EARLIER }), "open"],
  },
  // The same, but for something there that doesn't.
  unread: {
    "its records are empty, as a power cut may leave them": [r => r.empty("job", "update-helper.sh", "started", "journal"), "open"],
    "a fault that isn't known": r => r.started(GONE).result(ODD),
    "the same, and its process is there": r => r.started(THERE).result(ODD),
    "the same, before the computer's last start": r => r.job({ boot: EARLIER }).started(BEFORE).result(ODD),
    "the same, by its journal alone": r => r.started(GONE).journal(ODD),
    "a failure that's nobody's fault": r => r.started(GONE).result({ outcome: "restored" }),
    "an outcome that isn't known": r => r.started(GONE).result({ outcome: "unknown" }),
    "an empty outcome": r => r.started(GONE).result({ outcome: "" }),
    "no outcome": r => r.started(GONE).result({}),
    "a result in another format": r => r.started(GONE).result({ format: 99, outcome: "installed" }),
    "a result that doesn't say its format": r => r.started(GONE).result({ format: null, outcome: "installed" }),
    "another version's result": r => r.started(GONE).result({ version: "0.4.1", outcome: "installed" }),
    "a result without a version": r => r.started(GONE).result({ version: null, outcome: "installed" }),
    "another install's result": r => r.started(GONE).result({ run: "run-ffffffff", outcome: "installed" }),
    "a result that doesn't say whose it is": r => r.started(GONE).result({ run: null, outcome: "installed" }),
    "an empty result": r => r.started(GONE).empty("result"),
    "a result without its last line": r => r.started(GONE).result({ outcome: "installed" }, withoutEnd),
    "a result cut off in its last line": r => r.started(GONE).result({ outcome: "installed" }, text => text.slice(0, -1)),
    "a result with more after its last line": r => r.started(GONE).result({ outcome: "installed" }, text => `${text}more=1\n`),
    "a line in it that says nothing": r => r.started(GONE).result({ outcome: "installed" }, text => `\n${text}`),
    "a result that says one thing twice": r => r.started(GONE).result({ outcome: "installed" }, text => `outcome=restored\n${text}`),
    "a link to its result": r => r.started(GONE).result({ outcome: "installed" }).linked("result"),
    "a folder for its result": r => r.started(GONE).asFolder("result"),
    "a part of the record of its process": r => r.started(GONE, withoutEnd).journal({}),
    "an empty journal, before the computer's last start": [r => r.job({ boot: EARLIER }).started(BEFORE).empty("journal"), "open"],
    "an empty job": r => r.empty("job").started(GONE),
    "a part of its job, and a result": r => r.job({}, withoutEnd).started(GONE).result({ outcome: "installed" }),
    "another install's job, and a result": r => r.job({ run: "run-ffffffff" }).started(GONE).result({ outcome: "installed" }),
    "a job without a version": r => r.job({ version: null }).started(GONE),
    "a job without a mark": r => r.job({ boot: null }).started(GONE),
    "a link to its job": r => r.linked("job").started(GONE),
  },
};

/**
 * Every case. `is` is its kind, one of KINDS, and `unmarked` that where the mark
 * of this start of the computer can't be read: then nothing tells it from an
 * earlier one, and the ids of the processes alone say what's there.
 *
 * @type {{is: string, unmarked: string, what: string, put: (run: ReturnType<typeof makeRun>) => void}[]}
 */
export const RUNS = Object.entries(KINDS).flatMap(([is, cases]) =>
  Object.entries(cases).map(([what, each]) => {
    const [put, unmarked = is] = [each].flat();
    return { is, unmarked, what: `${is}: ${what}`, put };
  })
);

/** The case of these words: `<kind>: <what's there>`. */
export function theRun(what) {
  const found = RUNS.find(each => each.what === what);
  if (!found) {
    throw new Error(`no such case: ${what}`);
  }
  return found;
}
