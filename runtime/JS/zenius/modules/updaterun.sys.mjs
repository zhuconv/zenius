// The install of a public release at Zen's quit, with the release ready on
// this computer by then (modules/updateready.sys.mjs). Once the quit is final,
// the check (modules/updatecheck.sys.mjs) has this start the release's own
// script. The script waits until Zen has ended and runs that release's
// installer. It opens Zen again only when the quit was the user's click on
// Quit and update.
//
// All of it is in <home>/update/, each under a new name:
// - click-<8 hex digits>.json, the marker of one click: from the click until
//   its install has ended, or its quit was called off;
// - run-<8 hex digits>/, one for each install that was started: the script,
//   its job, which process it is, and what the script writes there (the top of
//   scripts/update-helper.sh): its journal, and its result once it has ended,
//   however it went;
// - failed-<8 hex digits>.json, one for each install that couldn't be started
//   at the quit, with the reason.
//
// These say what may go from disk, and whether a quit may start another
// install (stateOf). So a marker and a job name themselves in what they hold,
// and a job, a journal and a result end in a line that says that all of it is
// there. The script gets its name last, right before its start, so an install
// without one never started. A process is on record by its id and the
// computer's start that it's from, and the job has that start too: once the
// computer has started again, the script is gone, whatever became of the other
// records.
//
// Whether an install holds anything up and whether its records may go are two
// questions. One that may be at work, or was cut off halfway, holds up the
// quits without a click, and the release that it takes stays on disk. Once it
// has ended it holds nothing, but its records go only when they say how it
// ended, or when all of them can be read and it had changed nothing. Any others
// stay, with the marker of a click that may have asked for that install. zenius
// writes over nothing here, and only what a record says is the updater's own
// goes.
//
// They also say what the app menu tells the user (left): an install that was
// cut off halfway, which a click finishes or takes back (goOn), and the last one
// when that failed. And they say what a quit without a click leaves alone: a
// release that failed by its own fault, and the series of one that the user has
// gone back from. What the menu and the quits go by stays until a later install
// takes its place, or a newer release, and the last failure with its log until
// an update has worked.

import {
  BASH,
  BOOT,
  createPrivate,
  isHere,
  isThere,
  JOB_FORMAT,
  json,
  recordedFolders,
  SCRIPT,
  sha256,
  UNKNOWN,
  unpack,
} from "chrome://userscripts/content/zenius/modules/updateready.sys.mjs";
import { compareSeries, compareVersions, isVersion } from "chrome://userscripts/content/zenius/modules/updatesource.sys.mjs";
import { clearTimeout, ensurePrivateDir, log, setTimeout } from "chrome://userscripts/content/zenius/modules/util.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { Subprocess: "resource://gre/modules/Subprocess.sys.mjs" });

/** The install command of README's "Updating", for a release that a click can't install here. */
export const INSTALL_COMMAND = "curl -fsSL https://github.com/zhuconv/zenius/releases/latest/download/install.sh | bash";

/** The names of a click, of an install, and of one that couldn't be started. The first and the last are files, with .json after that name. */
const CLICK = /^click-[0-9a-f]{8}$/;
const RUN = /^run-[0-9a-f]{8}$/;
const UNSTARTED = /^failed-[0-9a-f]{8}$/;
/** In a run's folder. The script has another name until its start. */
const HELPER = SCRIPT.split("/").at(-1);
const NOT_YET = `${HELPER}.new`;
const JOB = "job";
const STARTED = "started";
const JOURNAL = "journal";
const RESULT = "result";
const LOG = "log";
/** The last such click's marker, once Zen's quit has started the script again to go on with an install that didn't finish. When that settled it, this folder goes. */
const TRIED = "tried";
/**
 * Why a click like that came to nothing, where another one can help: always the
 * fault of something outside the release. Each release's script says it in these
 * words (the top of scripts/update-helper.sh).
 */
const TRY_AGAIN = ["zen-open", "zen-running", "busy", "stopped"];
/** zenius's own word for one whose script was cut off itself, by a power cut or as the computer went off. Another can help then too. */
const CUT_OFF = "cut-off";
/** The words for a failure where npm didn't get through. It may in a terminal, which can have a proxy that Zen's programs don't, so the user gets the install command too. */
const NPM_IS_WHY = ["network", "slow"];
/**
 * The script's folders there: what it installs from, and its copies of what
 * that replaces, which have their name only once they're whole. Those come right
 * before its first change, and from that one on there's a file in the first
 * folder too: with either of the two, it may have changed something.
 */
const PREPARED = "prepared";
const UNDO = "undo";
const FOLDERS = [PREPARED, `${UNDO}.new`, UNDO];
const BEGUN = "begun";
/**
 * All that a run's folder may hold (drop_run in scripts/release-install.sh has
 * the same), in the order in which it goes: the script first, so an install
 * without one is over then too, and last the job, which says whose all of it is.
 */
const IN_RUN = [HELPER, NOT_YET, ...FOLDERS, "prepare.out", LOG, `${JOURNAL}.new`, JOURNAL, STARTED, `${RESULT}.new`, RESULT, TRIED, JOB];
/** The last line of a job, a journal and a result. */
const WHOLE = "end=yes";
const PATH = /^\//;
const SUM = /^[0-9a-f]{64}$/;
const YES_NO = /^(yes|no)$/;
/** What a job says, by the names of its lines: those that each has, and those that go with some. */
const ALWAYS = {
  __proto__: null,
  format: new RegExp(`^${JOB_FORMAT}$`),
  run: RUN,
  version: /^\d+\.\d+\.\d+$/,
  at: /^\d+$/,
  reopen: YES_NO,
  script_sha256: SUM,
  package: PATH,
  package_sha256: SUM,
  installer: PATH,
  installer_sha256: SUM,
  home: PATH,
  node: PATH,
  pid: /^[1-9]\d*$/,
  boot: /^\S+$/,
  profile: PATH,
  default_profile: YES_NO,
};
const SOMETIMES = { __proto__: null, click: CLICK, bin_dir: PATH, cli_dir: PATH, skill_dirs: PATH, app: PATH, bin: PATH };
/**
 * What a result says of an install that's over: the new release is in, the old
 * one is back, or nothing was changed. The script writes none when it can't put
 * the old one back, since the release's files are needed still. With the last
 * two it says whose fault that was, the release's own or something else's, by
 * these two words for good: a later release's script may give reasons that
 * this zenius doesn't know.
 */
const FAILED = ["restored", "unchanged"];
const FAULTS = ["release", "outside"];
/** How an install ended that had changed nothing when its process went, as at a shutdown. */
const STOPPED = { outcome: "unchanged", fault: "outside", reason: "stopped" };
/** And one that Zen's end cut off before its start. */
const NEVER_STARTED = { outcome: "unchanged", fault: "outside", reason: "never-started" };
/** One that couldn't be started, unless its record has a better word for why. The next quit would meet that too, whatever it was. */
const NOT_STARTED = { outcome: "unchanged", fault: "release", reason: "not-started" };
/**
 * What the user did about an install since, which is no failure to tell them
 * of: they had the old release put back, by the popup's button for that, or an
 * install by hand has settled one that was cut off.
 */
const BY_USER = ["put-back", "by-hand"];

/** A process on record, by its id and the mark of the computer's start that it's from, as the installer's lock names one too. */
const PID = ALWAYS.pid;
const MARK = ALWAYS.boot;
/**
 * Starts bash with these arguments, prints its process id, and ends at once, so
 * that nothing of Zen's holds the new process or is held by it. Job control
 * (set -m) gives it a process group of its own: Zen's quit sends that nothing,
 * and macOS has no setsid command. It's the one start in the updater that does
 * so. The Node that updateready.sys.mjs asks has to end along with Zen.
 *
 * nohup has to show first that it can start anything here. macOS's starts
 * nothing where it "can't detach from console", and a PATH may have none. The id
 * is printed by then, and this ends well all the same, so zenius would take the
 * script for started. Where nohup fails, the script starts without it, and
 * ignores a hangup, since the shell that becomes it does. Each way is an exec, so
 * the script's id is the printed one.
 */
const LAUNCH = `set -m; (nohup true && exec nohup ${BASH} "$@"; trap "" HUP; exec ${BASH} "$@") </dev/null >/dev/null 2>&1 3>&- & echo "$!"`;
/** Prints the mark of this start of the computer, and then the id and the state of each of these processes that's there, as runs_still in scripts/release-install.sh has it. */
const LOOK = `${BOOT}
for id in "$@"; do
  state=$(ps -o stat= -p "$id" 2>/dev/null)
  if [ -n "$state" ] || kill -0 "$id" 2>/dev/null; then echo "$id $state"; fi
done`;
/** That takes no time, so it isn't waited for any longer than this. */
const LOOK_MS = 10 * 1000;

/** @typedef {{name: string, version: string, written: Promise<void>}} Marker  one click's: what has this name is its own, and nothing else is */
/**
 * @typedef {{outcome: string, fault?: string, reason?: string}} End  how an install has ended
 * @typedef {{folder: string, job: Record<string, string>|null, end: End|null, holds: "runs"|"cut"|null}} Install
 *   one on record, whose `job` is null unless that's certainly one which
 *   start() made. `holds`: it may be at work, or it was cut off halfway. With
 *   an `end` its records may go. One with neither has ended, and stays on
 *   record, since not all of that can be read
 * @typedef {{path: string, isRun: boolean, version: string, at: number, byClick: boolean, end: End|null, about: string|null, before?: Try|null}} Try
 *   an install that a quit asked for, and when. `byClick`: the user did, by a
 *   click for it or a later one that was to go on with it. `path` is its
 *   folder, or without one (`isRun`) the file that says that it couldn't be
 *   started, and `about` is the file that says more, for people. `before` is
 *   the one right before it
 * @typedef {{version: string|null, back: string|null, how: "click"|"command", tried: boolean, reason: string|null, about: string|null}} CutOff
 *   an install that didn't finish: it was cut off halfway, or it failed and the
 *   old release couldn't be put back. Its release, and the one that it
 *   replaces, are null when that isn't known. `how`: whether a click can go on
 *   with it, by what's on record. `tried`: the last such click came to nothing,
 *   and `reason` is why, when another one can help (TRY_AGAIN or CUT_OFF)
 * @typedef {{name: string, version: string, reason?: string, isOutside: boolean, hasCommand: boolean, wasClicked: boolean, about: string|null}} Failure
 *   an install that failed. `name` is its record's, which no other one has.
 *   `isOutside`: for a reason outside its release. `hasCommand`: its popup has the
 *   install command beside the click. `wasClicked`: after a click, as a Try's
 *   `byClick`
 */

export class UpdateRun {
  #forgotten = Promise.resolve();
  /** The names of this process's own clicks, one of which may be under way: forget() sees to their markers. */
  #own = new Set();

  /** @param {string} home  zenius's home */
  constructor(home) {
    this.home = home;
    // Seams the tests replace; nothing else does.
    this.now = () => Date.now();
    this.newName = kind => `${kind}-${Services.uuid.generateUUID().toString().slice(1, 9)}`;
  }

  #path(...parts) {
    return PathUtils.join(this.home, "update", ...parts);
  }

  #seconds() {
    return Math.floor(this.now() / 1000);
  }

  /**
   * The user clicked Quit and update. The quit itself goes by the prompt,
   * which keeps the click's marker. On disk it's for Zen's next start. An
   * earlier click's stays beside it: it may be all that tells of an update that
   * never ended.
   *
   * @param {string} version
   * @returns {Marker}
   */
  remember(version) {
    const name = this.newName("click");
    this.#own.add(name);
    const bytes = json({ click: name, version, at: this.#seconds(), reopen: true });
    const write = async () => {
      await ensurePrivateDir(this.#path(), this.home);
      await createPrivate(this.#path(`${name}.json`), bytes);
    };
    return { name, version, written: write() };
  }

  /**
   * That click's quit was called off, or installs nothing: its marker goes from
   * disk, once it's written.
   *
   * @param {Marker} marker
   */
  forget({ name, version, written }) {
    const gone = written.then(() => this.#removeMarker(name, version), () => {});
    this.#forgotten = Promise.allSettled([this.#forgotten, gone]);
    return gone;
  }

  /** Once every marker that had to go so far is gone, or can't be removed. */
  get forgotten() {
    return this.#forgotten;
  }

  /** Removes the marker of the click of this name, for this version. Whatever else is there stays. */
  async #removeMarker(name, version) {
    const marker = await this.#marker(name);
    if (marker && marker.version === version) {
      await IOUtils.remove(this.#path(`${name}.json`));
    }
  }

  /** What the marker of this name holds. Null unless it's certainly one that remember() made. */
  async #marker(name) {
    const marker = await jsonAt(this.#path(`${name}.json`));
    return isMarker(marker) && marker.click === name ? marker : null;
  }

  /**
   * Starts the release's script, in a new folder that only this user can
   * enter. The script comes out of the very bytes whose SHA-256 is checked
   * here. Throws when it can't be started.
   *
   * @param {import("./updateready.sys.mjs").Ready} ready
   * @param {object} opts
   * @param {string} opts.node  the folder of the Node to use
   * @param {string} opts.boot  the mark of this start of the computer
   * @param {Marker|null} opts.marker  the click's that asked for this quit: Zen
   *   opens again afterwards only for one
   */
  async start(ready, { node, boot, marker }) {
    const pkg = PathUtils.join(ready.folder, ready.package.name);
    const bytes = await IOUtils.read(pkg);
    if (sha256(bytes) !== ready.package.sha256 || ready.job !== JOB_FORMAT) {
      throw Object.assign(new Error("the package on disk isn't the one that was checked"), { reason: "files" });
    }
    const inside = `zenius-${ready.version}/${SCRIPT}`;
    const script = (await unpack(bytes, [inside])).get(inside);
    const run = this.newName("run");
    const { binDir, cliDir, skillDirs } = await recordedFolders(this.home);
    const job = recordText({
      format: JOB_FORMAT,
      run,
      version: ready.version,
      at: this.#seconds(),
      reopen: marker ? "yes" : "no",
      click: marker?.name,
      script_sha256: sha256(script),
      package: pkg,
      package_sha256: ready.package.sha256,
      installer: PathUtils.join(ready.folder, ready.installer.name),
      installer_sha256: ready.installer.sha256,
      home: this.home,
      node,
      bin_dir: binDir,
      cli_dir: cliDir,
      skill_dirs: skillDirs,
      pid: Services.appinfo.processID,
      boot,
      ...thisZen(),
    });
    if (!jobIn(job, run)) {
      throw new Error(`its job can't hold one of these: ${JSON.stringify(job)}`);
    }
    await ensurePrivateDir(this.#path(), this.home);
    const folder = this.#path(run);
    await IOUtils.makeDirectory(folder, { createAncestors: false, ignoreExisting: false, permissions: 0o700 });
    const at = name => PathUtils.join(folder, name);
    const made = [];
    let pid;
    try {
      for (const [name, data] of [[JOB, encoded(job)], [NOT_YET, script]]) {
        await createPrivate(at(name), data);
        made.push(name);
      }
      await IOUtils.move(at(NOT_YET), at(HELPER), { noOverwrite: true });
      made.push(HELPER);
      pid = await launch(at(HELPER), at(JOB));
    } catch (e) {
      // The script first: without it, this never started, whatever else stays.
      if (made.includes(HELPER)) {
        await IOUtils.remove(at(HELPER)).catch(() => {});
      }
      await removeFolder(folder, made).catch(() => {});
      throw e;
    }
    // From here on the script may run, so its folder stays.
    if (!pid) {
      return;
    }
    log(`update: zenius ${ready.version} installs once Zen has ended, and Zen ${marker ? "opens again" : "stays closed"} (${run}, process ${pid})`);
    // The script says it too, in its journal. This is for one that fails before that.
    await createPrivate(at(STARTED), encoded(recordText({ pid, boot }))).catch(e => log("update: which process that is can't be written down:", e.message));
  }

  /**
   * The install of this version couldn't be started at Zen's quit: that goes on
   * record for Zen's next start, in a file of its own with a new name, which
   * has the click's in it. With a full disk there may be no room for one. Then
   * the click's marker takes that name, and nothing says why.
   *
   * @param {string} version
   * @param {Marker|null} marker  the click's that asked for it
   * @param {Error & {reason?: string}} error  with the app menu's word for it, if it has a better one than NOT_STARTED's
   */
  async noteNotStarted(version, marker, { message, reason = NOT_STARTED.reason }) {
    const name = this.newName("failed");
    const path = this.#path(`${name}.json`);
    await ensurePrivateDir(this.#path(), this.home);
    try {
      await createPrivate(path, json({ failed: name, version, at: this.#seconds(), click: marker?.name, reason, error: message }));
    } catch (e) {
      await marker?.written.catch(() => {});
      if (!marker || (await this.#marker(marker.name))?.version !== version) {
        throw e;
      }
      await IOUtils.move(this.#path(`${marker.name}.json`), path, { noOverwrite: true });
      return;
    }
    // One that stays is of a click without an install, for the next start.
    await (marker && this.forget(marker))?.catch(() => {});
  }

  /**
   * Whether an install may be at work, or was cut off halfway. It may still
   * need the release that it takes, and what it leaves isn't settled.
   */
  async isUnsettled() {
    return (await this.#installs()).some(({ holds }) => holds);
  }

  /**
   * What earlier quits left for the app menu and the next quit, by what's on
   * record now:
   * - `isUnsettled()`'s answer;
   * - `cut`, an install that was cut off halfway, whichever version runs: the
   *   new zenius is in Zen's profile before the command and the sidebar's agents
   *   are in their place;
   * - `failed`, the last install when that failed, for a release newer than the
   *   one that runs. Any later one says more than an earlier one's failure;
   * - `held`, the version whose last install failed by the release's own fault;
   * - `back`, the newest one that the user has gone back from.
   *
   * @param {string} running  the version that runs
   * @returns {Promise<{isUnsettled: boolean, cut: CutOff|null, failed: Failure|null, held: string|null, back: string|null}>}
   */
  async left(running) {
    const installs = await this.#installs();
    const { failed, held, takenBack } = standingIn(await this.#tries(installs), running);
    return {
      isUnsettled: installs.some(({ holds }) => holds),
      cut: await cutOffIn(installs),
      failed: failed && failureOf(failed),
      held: held?.version ?? null,
      back: takenBack.map(({ version }) => version).sort(compareVersions).at(-1) ?? null,
    };
  }

  /** The install that was cut off halfway, as it's on record now. @returns {Promise<CutOff|null>} */
  async cutOff() {
    return cutOffIn(await this.#installs());
  }

  /**
   * Starts the script of the install that didn't finish, which goes on from
   * what's in its folder, without network, and opens Zen again whatever comes
   * of it. The click's marker goes into that folder: if the install still isn't
   * settled at Zen's next start, this came to nothing. It only changes its name,
   * since a disk without any room may be why, and takes the place of the last
   * such click's. Throws when the script can't be started.
   *
   * @param {"finish"|"restore"} how
   * @param {Marker} marker  the click's
   */
  async goOn(how, marker) {
    const cut = cutIn(await this.#installs());
    if (!cut?.job || !(await hasOwnScript(cut.folder, cut.job))) {
      throw new Error("no install that a click can go on with is on record any more");
    }
    const at = name => PathUtils.join(cut.folder, name);
    const noOverwrite = !isMarker(await jsonAt(at(TRIED)));
    await marker.written
      .then(() => IOUtils.move(this.#path(`${marker.name}.json`), at(TRIED), { noOverwrite }))
      .catch(e => log("update: that a click asked for this can't be written down:", e.message));
    const pid = await launch(at(HELPER), at(JOB), how, String(Services.appinfo.processID));
    const what = how === "finish" ? "is finished" : "is taken back";
    log(`update: the install of zenius ${cut.job.version} ${what} once Zen has ended, and Zen opens again (${cut.job.run}, process ${pid ?? "unknown"})`);
  }

  /**
   * At a start of Zen, once the app menu says what there is to say: takes away
   * the markers of the clicks whose installs have ended, and those installs'
   * records. These stay:
   * - what the menu and the quits go by of a failure (left), until a newer
   *   release is on offer;
   * - the last failure that has a log, for that: until an install goes in, or a
   *   release as new as that one runs;
   * - an install whose release the user has gone back from, until `ran` says so;
   * - the last one that has ended, when that came to nothing for a reason outside
   *   its release, until a newer x.y is on offer: a second one like it is told
   *   (hasFailed);
   * - with each that stays and came to nothing for such a reason, or isn't over
   *   yet and still may, the one right before it. Whether it's a second one goes
   *   by that, and each later pass has to say what this one did;
   * - while one of these does, the last install. Without it, the last of these
   *   would be the last install again, and the menu would tell of that.
   *
   * What stays of one that has ended is its record: what it was to install from
   * and its copies go, since the sidebar's agents are among them.
   *
   * The marker of a click that no install was started for goes too, as when Zen
   * crashed before it quit: start() writes the job before anything runs. With an
   * install here that stays, and whose job can't be read, nobody can tell which
   * click asked for that, so the markers without a job stay too.
   *
   * @param {string} running  the version that runs
   * @param {object} [known]  what check.json says, on disk
   * @param {string} [known.latest]  the latest release
   * @param {string} [known.ran]  the newest one that the user may have gone back from
   */
  async clearEnded(running, { latest, ran } = {}) {
    const installs = await this.#installs();
    const tries = await this.#tries(installs);
    const { failed, held, outside, logged, takenBack } = standingIn(tries, running);
    const isNewer = ({ version }, than) => !than || compareVersions(version, than) > 0;
    const staying = [failed, held].filter(each => each && (isNewer(each, latest) || each.version === latest));
    staying.push(...takenBack.filter(each => isNewer(each, ran)), ...(logged ? [logged] : []));
    if (outside && (!latest || compareSeries(outside.version, latest) >= 0)) {
      staying.push(outside);
    }
    if (staying.length > 0) {
      staying.push(tries.at(-1));
    }
    const kept = staying.flatMap(each => ((!each.end || isOutside(each)) && each.before ? [each.path, each.before.path] : [each.path]));
    for (const { path, isRun, version } of tries) {
      if (!isRun && !kept.includes(path)) {
        await IOUtils.remove(path);
        log(`update: ${PathUtils.filename(path)}, on an install of zenius ${version} that couldn't be started, is gone from disk`);
      }
    }
    for (const { folder, job, end } of installs) {
      if (!end) {
        continue;
      }
      // The marker first: one that's left alone would be of a click that no install was started for.
      if (job?.click) {
        await this.#removeMarker(job.click, job.version);
      }
      if (kept.includes(folder)) {
        await removeRun(folder, job, { staysOnRecord: true });
        continue;
      }
      const gone = await removeRun(folder, job);
      const what = job ? `the install of zenius ${job.version}` : "an install";
      const how = [end.outcome, end.reason].filter(Boolean).join(", ");
      log(`update: ${what} has ended (${how}), and ${PathUtils.filename(folder)} ${gone ? "is gone from disk" : "stays, since there's something else in it"}`);
    }
    if (installs.every(({ job, end }) => job || end)) {
      for (const name of await this.#named(CLICK)) {
        const marker = this.#own.has(name) ? null : await this.#marker(name);
        if (marker && !installs.some(({ job }) => job?.click === name)) {
          await this.#removeMarker(name, marker.version);
          log(`update: a click for zenius ${marker.version} never came to an install`);
        }
      }
    }
  }

  /** The names of this kind, CLICK or UNSTARTED, that a file here has, whatever is at that name. */
  async #named(kind) {
    const names = (await IOUtils.getChildren(this.#path(), { ignoreAbsent: true })).map(path => PathUtils.filename(path));
    return names.filter(name => name.endsWith(".json")).map(name => name.slice(0, -".json".length)).filter(name => kind.test(name));
  }

  /**
   * The installs that quits asked for, oldest first, and of the same second the
   * ones that were started last. One whose job can't be read isn't among them:
   * nobody can tell which release that was, or when.
   *
   * @param {Install[]} installs
   * @returns {Promise<Try[]>}
   */
  async #tries(installs) {
    const tries = [];
    for (const name of await this.#named(UNSTARTED)) {
      const path = this.#path(`${name}.json`);
      const record = notStartedIn(await jsonAt(path), name);
      if (record) {
        const { failed, version, at, click, reason = NOT_STARTED.reason } = record;
        // A click's marker that has this name says no more than that.
        tries.push({ path, isRun: false, version, at, byClick: !!click, end: { ...NOT_STARTED, reason }, about: failed ? path : null });
      }
    }
    for (const { folder, job, end } of installs.filter(each => each.job)) {
      tries.push({ path: folder, isRun: true, version: job.version, at: Number(job.at), byClick: !!job.click || wasTried(folder), end, about: logIn(folder) });
    }
    tries.sort((a, b) => a.at - b.at);
    return tries.map((each, i) => ({ ...each, before: tries[i - 1] ?? null }));
  }

  /**
   * Every install on record. A file or a link at the name of a run's folder
   * isn't one: the updater makes neither, and nothing here follows or touches
   * them.
   *
   * @returns {Promise<Install[]>}
   */
  async #installs() {
    const installs = [];
    for (const folder of await IOUtils.getChildren(this.#path(), { ignoreAbsent: true })) {
      const run = PathUtils.filename(folder);
      if (RUN.test(run) && isHere(folder, "isDirectory")) {
        const job = (await recordAt(PathUtils.join(folder, JOB), text => jobIn(text, run))) ?? null;
        installs.push({ folder, job, ...(await stateOf(folder, run, job)) });
      }
    }
    return installs;
  }
}

/**
 * Of these installs, oldest first, the ones that still say something. Only one
 * whose release is newer than the one that runs does.
 * - `failed`, the last one, when it has failed: any earlier failure says less;
 * - `held`, the last one that tried its release, when that was why it failed.
 *   One that Zen's end cut off before its start tried nothing;
 * - `outside`, the last one that has ended, when it came to nothing for a reason
 *   outside its release. A later one may be at work still, as when the user has
 *   Zen open again right after a quit;
 * - `logged`, the last failure that has a log, unless one has gone in since;
 * - `takenBack`, those whose release the user has gone back from. Whatever a
 *   click for that series came to since, the older one still runs.
 *
 * @param {Try[]} tries
 * @param {string} running
 * @returns {{failed: Try|null, held: Try|null, outside: Try|null, logged: Try|null, takenBack: Try[]}}
 */
function standingIn(tries, running) {
  const failure = each => (!!each && compareVersions(each.version, running) > 0 && hasFailed(each) ? each : null);
  const held = failure(tries.findLast(({ end }) => end !== NEVER_STARTED));
  const last = tries.findLast(({ end }) => end);
  return {
    failed: failure(tries.at(-1)),
    held: held?.end.fault === "release" ? held : null,
    outside: last && compareVersions(last.version, running) > 0 && isOutside(last) ? last : null,
    logged: failure(tries.findLast(each => isIn(each) || (each.isRun && !!each.about && hasFailed(each)))),
    takenBack: tries.filter(each => compareVersions(each.version, running) > 0 && wasTakenBack(each)),
  };
}

/**
 * Whether an install has failed, as the user has to hear: without the release
 * in, by the release's own fault, or by anything else after a click, since the
 * user asked for it. After a quit without one, what lies outside the release is
 * nothing to tell of when it happens once, since the next quit tries again. But
 * twice in a row it is: every quit may be like that, as where npm can't reach
 * its registry from Zen, or where the user quits Zen only by shutting the
 * computer down.
 *
 * @param {Try} tried
 */
const hasFailed = tried => isFailure(tried) && (tried.end.fault === "release" || tried.byClick || isRepeat(tried));

/** Whether it's the second in a row to come to nothing for a reason outside its release, both of the same x.y: another patch changes nothing of such a reason. @param {Try} tried */
const isRepeat = tried => !!tried.before && isOutside(tried.before) && isOutside(tried) && compareSeries(tried.before.version, tried.version) === 0;

/**
 * What there is to say of one. Where npm didn't get through, its popup has the
 * install command from the first time on, and for any other reason outside the
 * release from the second in a row on. Then no try may ever do, by a quit or by a
 * click, as on a computer that ends the script each time. A later release's script
 * that breaks before its first word looks just like that from here.
 *
 * @param {Try} tried
 * @returns {Failure}
 */
const failureOf = tried => ({
  name: PathUtils.filename(tried.path),
  version: tried.version,
  reason: tried.end.reason,
  isOutside: isOutside(tried),
  hasCommand: isRepeat(tried) || (isOutside(tried) && NPM_IS_WHY.includes(tried.end.reason)),
  wasClicked: tried.byClick,
  about: tried.about,
});

/** Whether an install came to nothing for a reason outside its release. @param {Try} tried */
const isOutside = tried => isFailure(tried) && tried.end.fault === "outside";

/** Whether an install ended without its release in, and not by what the user did. @param {Try} tried */
const isFailure = ({ end }) => FAILED.includes(end?.outcome) && !BY_USER.includes(end.reason);

/** Whether this one's release was in when it ended. @param {Try} tried */
const isIn = ({ end }) => end?.outcome === "installed";

/** Whether the user has gone back from this install's release, now that an older one runs: they did something about it, or it was in already. @param {Try} tried */
const wasTakenBack = tried => isIn(tried) || BY_USER.includes(tried.end?.reason);

/** Of these installs, the one that was cut off halfway. With two, one that a click can go on with. @param {Install[]} installs */
const cutIn = installs => installs.find(({ holds, job }) => holds === "cut" && job) ?? installs.find(({ holds }) => holds === "cut") ?? null;

/** What's known of that one, null without any. @param {Install[]} installs @returns {Promise<CutOff|null>} */
async function cutOffIn(installs) {
  const cut = cutIn(installs);
  if (!cut) {
    return null;
  }
  const { folder, job } = cut;
  const old = await IOUtils.readUTF8(PathUtils.join(folder, UNDO, "release", "RELEASE")).catch(() => "");
  const [, back] = /^version=(.*)$/m.exec(old) ?? [];
  const tried = wasTried(folder);
  const reason = tried ? await whyInVain(folder, job) : null;
  return {
    version: job?.version ?? null,
    back: isVersion(back) ? back : null,
    how: job && (!tried || reason) && (await hasOwnScript(folder, job)) ? "click" : "command",
    tried,
    reason,
    about: logIn(folder),
  };
}

/** Whether the user has clicked to go on with this install, or to have the old release back instead, and Zen's quit went to do that. */
const wasTried = folder => isHere(PathUtils.join(folder, TRIED), "isFile");

/**
 * Why the last such click came to nothing, by the journal that its script left,
 * where another one can help. Null where none can, or where that isn't known.
 * - The script has said why, with one of TRY_AGAIN.
 * - It hasn't, and the computer has started since: it was cut off itself
 *   (CUT_OFF). Without another start it may well have broken, and a later
 *   release's script may do so each time, so that the user would never get the
 *   command. The mark has to be the journal's own: the job's is of the quit that
 *   the install began at.
 *
 * A journal from before that click is an earlier try's, or the install's own:
 * this one's script never wrote a word, as when it couldn't be started.
 *
 * @param {string} folder
 * @param {Record<string, string>|null} job
 * @returns {Promise<string|null>}
 */
async function whyInVain(folder, job) {
  const at = name => PathUtils.join(folder, name);
  const written = name => IOUtils.stat(at(name)).then(({ lastModified }) => lastModified, () => NaN);
  const values = await recordAt(at(JOURNAL), valuesIn);
  const isLast = (await written(JOURNAL)) >= (await written(TRIED));
  if (!isLast || !isOf(values, job) || values.outcome !== undefined) {
    return null;
  }
  const { fault, reason } = values;
  if (fault === undefined && reason === undefined) {
    return (await isOfEarlierStart(ownerIn(values))) ? CUT_OFF : null;
  }
  return fault === "outside" && TRY_AGAIN.includes(reason) ? reason : null;
}

/** Whether this process on record is certainly from before the computer's last start: both marks have to be known. */
async function isOfEarlierStart(owner) {
  const { boot } = await lookAt([]);
  return !!boot && !!owner && ![boot, UNKNOWN].includes(owner.boot);
}

/** An install's log, null without one. */
function logIn(folder) {
  const path = PathUtils.join(folder, LOG);
  return isHere(path, "isFile") ? path : null;
}

/** Whether the script in this folder is the very one that its job names. */
async function hasOwnScript(folder, job) {
  const path = PathUtils.join(folder, HELPER);
  const bytes = isHere(path, "isFile") ? await IOUtils.read(path).catch(() => null) : null;
  return !!bytes && sha256(bytes) === job.script_sha256;
}

/**
 * What became of the install in this folder: the first of these that fits. The
 * installer goes by the same ones, in the same order (state_of in
 * scripts/release-install.sh), and tests/lib/update-runs.mjs has the cases of
 * both.
 * 1. Its result says how it ended, or its journal does, which comes first: a
 *    script may be cut off as it cleans up after itself.
 * 2. It has no script, and nothing that one leaves once it may have changed
 *    something: it never started.
 * 3. It may be at work (mayRun), so it has no whole result, whatever that says.
 * 4. It has what a script leaves once it may have changed something: it was cut
 *    off halfway.
 * 5. It has ended, and had changed nothing.
 *
 * @param {string} folder
 * @param {string} run  its name
 * @param {Record<string, string>|null} job  its own, when that's whole
 * @returns {Promise<Pick<Install, "end"|"holds">>}
 */
async function stateOf(folder, run, job) {
  const at = (...names) => PathUtils.join(folder, ...names);
  const result = await recordAt(at(RESULT), text => resultIn(text, job));
  const journal = await recordAt(at(JOURNAL), text => journalIn(text, run, job));
  const end = result?.end ?? journal?.end;
  if (end) {
    return { end, holds: null };
  }
  const isHalfDone = isThere(at(UNDO)) || isThere(at(PREPARED, BEGUN));
  if (!isThere(at(HELPER)) && !isHalfDone) {
    return { end: NEVER_STARTED, holds: null };
  }
  const started = await recordAt(at(STARTED), startedIn);
  if (!result && (await mayRun(job, journal, started))) {
    return { end: null, holds: "runs" };
  }
  if (result === undefined && isThere(at(RESULT))) {
    // It has come to its end since, and that process is gone by now.
    return stateOf(folder, run, job);
  }
  if (isHalfDone) {
    return { end: null, holds: "cut" };
  }
  const isRead = job && result === undefined && started !== null && (journal === undefined || (journal?.owner && journal.end === undefined));
  return { end: isRead ? STOPPED : null, holds: null };
}

/**
 * Whether the script of an install that has no whole result may be at work:
 * when it's of this start of the computer, and its process is there or isn't
 * known.
 * - Without a mark of this start, that can't be told from an earlier one, so
 *   every install counts as of this one, and the ids alone say. The same goes
 *   for a record that was written without a mark (UNKNOWN).
 * - An install without a mark in any of its records is of an earlier start: its
 *   job was whole before its script began, and only a power cut empties that.
 * - The process is the journal's, or without a journal the one that start()
 *   wrote down. A journal that doesn't say may be another one's, which goes on
 *   with an install that was cut off.
 *
 * @param {Record<string, string>|null} job
 * @param {ReturnType<typeof journalIn>|undefined} journal
 * @param {ReturnType<typeof startedIn>|undefined} started
 */
async function mayRun(job, journal, started) {
  const owners = [journal?.owner, started?.owner].filter(Boolean);
  const isKnown = !!(journal === undefined ? started : journal)?.owner;
  const { boot, runs } = await lookAt(owners);
  const isOfThisStart = !boot || [job, ...owners].some(each => each?.boot === boot || each?.boot === UNKNOWN);
  return isOfThisStart && (runs || !isKnown);
}

/**
 * The mark of this start of the computer, null when it can't be read, and
 * whether one of these processes on record is still there. When that can't be
 * told, one may be.
 *
 * @param {{pid: string, boot: string}[]} owners
 * @returns {Promise<{boot: string|null, runs: boolean}>}
 */
async function lookAt(owners) {
  try {
    const shell = await lazy.Subprocess.call({ command: "/bin/sh", arguments: ["-c", LOOK, "zenius", ...owners.map(({ pid }) => pid)] });
    const { promise: late, resolve } = Promise.withResolvers();
    const timer = setTimeout(() => {
      shell.kill(0);
      resolve({ exitCode: null, text: "" });
    }, LOOK_MS);
    const { exitCode, text } = await Promise.race([answerOf(shell), late]);
    clearTimeout(timer);
    if (exitCode !== 0) {
      throw new Error(`the look at them ended with ${exitCode}`);
    }
    const [mark, ...processes] = text.split("\n").filter(Boolean);
    // One that has ended, and that its parent hasn't asked about yet, is a zombie (Z).
    const there = processes.filter(line => !line.includes("Z")).map(line => line.split(" ")[0]);
    const isNow = boot => boot === mark || [boot, mark].includes(UNKNOWN);
    return { boot: mark === UNKNOWN ? null : mark, runs: owners.some(({ pid, boot }) => there.includes(pid) && isNow(boot)) };
  } catch (e) {
    log("update: whether an earlier install still runs can't be told:", e.message);
    return { boot: null, runs: true };
  }
}

/**
 * Starts an update's script apart from Zen. Throws when bash can't be started,
 * and then the script never was either.
 *
 * @param {...string} args  the script, and what it's told
 * @returns {Promise<string|null>} its process's id. Null when that can't be told: it may run all the same
 */
async function launch(...args) {
  const shell = await lazy.Subprocess.call({ command: BASH, arguments: ["-c", LAUNCH, "zenius", ...args] });
  const { exitCode, text } = await answerOf(shell).catch(e => ({ exitCode: e.message, text: "" }));
  const pid = text.trim();
  if (exitCode === 0 && PID.test(pid)) {
    return pid;
  }
  log(`update: whether its script runs isn't known: bash ended with ${exitCode}`);
  return null;
}

/** What a program of Zen's prints, and how it ends. */
async function answerOf(program) {
  let text = "";
  for (let part; (part = await program.stdout.readString()); ) {
    text += part;
  }
  const { exitCode } = await program.wait();
  return { exitCode, text };
}

/** What the JSON file at this very path holds. Null when there's none, or it can't be read. */
async function jsonAt(path) {
  return isHere(path, "isFile") ? IOUtils.readJSON(path).catch(() => null) : null;
}

/** Whether this is what remember() writes. */
function isMarker(value) {
  const { click, version, at, reopen } = value ?? {};
  return CLICK.test(click) && isVersion(version) && Number.isSafeInteger(at) && reopen === true && Object.keys(value).length === 4;
}

/** What noteNotStarted() has left in the file of this name: what it wrote, or the click's marker. Null for anything else. */
function notStartedIn(value, name) {
  if (isMarker(value)) {
    return value;
  }
  const { failed, version, at, click, reason, error } = value ?? {};
  const isIts =
    failed === name &&
    isVersion(version) &&
    Number.isSafeInteger(at) &&
    (click === undefined || CLICK.test(click)) &&
    [reason, error].every(text => typeof text === "string") &&
    Object.keys(value).length === (click === undefined ? 5 : 6);
  return isIts ? value : null;
}

const encoded = text => new TextEncoder().encode(text);

/**
 * A job: a line for each value there is, `name=value`, with the value as it is
 * up to the line's end. What the script writes has the same form.
 *
 * @param {Record<string, string|number|null|undefined>} values
 */
function recordText(values) {
  const lines = Object.entries(values)
    .filter(([, value]) => (value ?? null) !== null)
    .map(([name, value]) => `${name}=${value}`);
  return [...lines, WHOLE, ""].join("\n");
}

/** The values in such a text, by their names. Null unless it's there to its last line, and has each name once. */
function valuesIn(text) {
  const lines = text.split("\n");
  // Nothing follows the last line's end.
  if (lines.pop() !== "" || lines.pop() !== WHOLE) {
    return null;
  }
  const values = { __proto__: null };
  for (const line of lines) {
    const [, name, value] = /^([a-z0-9_]+)=(.*)$/.exec(line) ?? [];
    if (!name || name in values) {
      return null;
    }
    values[name] = value;
  }
  return values;
}

/** The job of this run in a text. Null unless it has every line that such a job needs, each as start() writes it, and no other. */
function jobIn(text, run) {
  const job = valuesIn(text);
  const right =
    job &&
    job.run === run &&
    Object.keys(ALWAYS).every(name => name in job) &&
    Object.keys(job).every(name => (ALWAYS[name] ?? SOMETIMES[name])?.test(job[name])) &&
    "click" in job === (job.reopen === "yes") &&
    "app" in job !== "bin" in job;
  return right ? job : null;
}

/** Whether what a script wrote is of this very job. */
const isOf = (values, job) => !!values && !!job && ["format", "run", "version"].every(name => values[name] === job[name]);

/** How the install of this job ended, by what its script wrote. Null when that isn't of this very job, or doesn't say it in words known here. */
function endIn(values, job) {
  const { outcome, fault, reason } = values;
  return isOf(values, job) && (outcome === "installed" || (FAILED.includes(outcome) && FAULTS.includes(fault))) ? { outcome, fault, reason } : null;
}

/** What a result says. The script writes it last, so with a whole one it's over, `end` or not. Null for any other text. */
function resultIn(text, job) {
  const values = valuesIn(text);
  return values && { end: endIn(values, job) };
}

/** What this run's journal says: which process its script is, null when it doesn't tell, and the install's end, once it has one. Null for any other text. */
function journalIn(text, run, job) {
  const values = valuesIn(text);
  return values?.run === run ? { owner: ownerIn(values), end: "outcome" in values ? endIn(values, job) : undefined } : null;
}

/** The process that start() wrote down. Null for any other text. */
function startedIn(text) {
  const owner = ownerIn(valuesIn(text) ?? {});
  return owner && { owner };
}

/** The process that a record names. Null unless it says both. */
const ownerIn = ({ pid = "", boot = "" }) => (PID.test(pid) && MARK.test(boot) ? { pid, boot } : null);

/** What `read` makes of the text of the file at this very path. Undefined when nothing is there, and null when that can't be read, or isn't a file. */
async function recordAt(path, read) {
  if (!isThere(path)) {
    return undefined;
  }
  const text = isHere(path, "isFile") ? await IOUtils.readUTF8(path).catch(() => null) : null;
  return text === null ? null : read(text);
}

/**
 * Removes the folder of an install that's over, unless something in it isn't
 * the updater's.
 *
 * @param {string} folder
 * @param {Record<string, string>|null} job  its own, when that's whole
 * @param {object} [opts]
 * @param {boolean} [opts.staysOnRecord]  only the script's folders in it go
 * @returns {Promise<boolean>} whether they're gone
 */
async function removeRun(folder, job, { staysOnRecord = false } = {}) {
  const at = name => PathUtils.join(folder, name);
  if (job) {
    return (!isThere(at(HELPER)) || (await hasOwnScript(folder, job))) && removeFolder(folder, IN_RUN, staysOnRecord ? FOLDERS : null);
  }
  // Zen's end cut start() off before the job was whole: there's a part of it at most. One that can't be read isn't an empty one.
  const part = isThere(at(JOB)) ? await IOUtils.readUTF8(at(JOB)).catch(() => null) : "";
  const begins = `format=${JOB_FORMAT}\nrun=${PathUtils.filename(folder)}\n`;
  return part !== null && (part.startsWith(begins) || begins.startsWith(part)) && removeFolder(folder, [JOB]);
}

/**
 * Removes a folder of the updater's own, with all that it holds of these: with
 * anything else in it, it stays whole.
 *
 * @param {string} folder
 * @param {string[]} names
 * @param {string[]|null} [only]  those of them that go. The folder stays then
 * @returns {Promise<boolean>} whether that's gone
 */
async function removeFolder(folder, names, only = null) {
  const inside = (await IOUtils.getChildren(folder)).map(path => PathUtils.filename(path));
  const path = name => PathUtils.join(folder, name);
  if (!inside.every(name => names.includes(name) && isHere(path(name), FOLDERS.includes(name) ? "isDirectory" : "isFile"))) {
    return false;
  }
  for (const name of (only ?? names).filter(each => inside.includes(each))) {
    await IOUtils.remove(path(name), { recursive: FOLDERS.includes(name) });
  }
  if (!only) {
    // By itself, so it has to be empty by now.
    await IOUtils.remove(folder);
  }
  return true;
}

/** This Zen, as the script opens it again: its profile, whether that's the one that Zen opens by itself, and on a Mac its .app, else its executable. */
function thisZen() {
  const exe = Services.dirsvc.get("XREExeF", Ci.nsIFile);
  const app = exe.parent.parent?.parent;
  const profile = PathUtils.profileDir;
  let own = null;
  try {
    const profiles = Cc["@mozilla.org/toolkit/profile-service;1"].getService(Ci.nsIToolkitProfileService);
    own = profiles.startWithLastProfile ? profiles.defaultProfile?.rootDir.path : null;
  } catch (e) {
    log("update: the profile that Zen opens by itself isn't known:", e.message);
  }
  return { profile, default_profile: own === profile ? "yes" : "no", ...(app?.leafName.endsWith(".app") ? { app: app.path } : { bin: exe.path }) };
}
