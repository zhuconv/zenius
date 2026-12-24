// Gets a new x.y of zenius ready before zenius offers it (the user's decision,
// 2026-12-24). What may fail is tried while Zen still runs: before the offer,
// and again at the click on Quit and update, just before it quits Zen
// (UpdateCheck). A release is ready when
// - its two files are on disk, in a folder of <home>/update/ that this made,
//   with the sizes and SHA-256s that GitHub gives for that release. The
//   installer takes that very package, and both are of that version;
// - this computer has what the install needs: the Node and npm that the last
//   install recorded, the release that runs, in zenius's home, to go back to,
//   a mark that tells this start of the computer from any other, for the
//   update's records, and on Linux no systemd service around Zen that would end
//   the update's script along with it.
// Nothing of the new release runs here.

import { download, INSTALLER, packageOf, releaseFiles } from "chrome://userscripts/content/zenius/modules/updatesource.sys.mjs";
import {
  clearTimeout,
  devProfile,
  ensurePrivateDir,
  log,
  setTimeout,
} from "chrome://userscripts/content/zenius/modules/util.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, { Subprocess: "resource://gre/modules/Subprocess.sys.mjs" });

/**
 * The update's script in a release's package, and the job it takes: its
 * JOB_FORMAT line. updaterun.sys.mjs writes this one, and a release that takes
 * another is updated to by the command. It's the new release that reads what
 * the install left on record, so one that writes another job has to know this
 * one's records too.
 */
export const SCRIPT = "scripts/update-helper.sh";
export const JOB_FORMAT = 1;
/** What runs it. */
export const BASH = "/bin/bash";
/** The release's own installers, in its package and in <home>/release/ once it's installed. */
const INSTALLERS = ["scripts/install.sh", "scripts/install-cli.sh"];

/**
 * A dev profile's stand-in for the text about Zen's own systemd unit: a test's
 * file. A bounded run of the tests is a service itself, with every Zen in it.
 */
const DEV_CGROUP_PREF = "zenius.dev.updateCgroup";
/** What asks the user's systemd about a service, found on Zen's PATH, and how: that service's name comes last. */
const SYSTEMCTL = "systemctl";
const ASK_EXIT_TYPE = ["--user", "show", "--property=ExitType", "--value", "--"];
/** It usually answers in a few hundredths of a second. */
const SYSTEMCTL_TIMEOUT_MS = 5000;

/**
 * The name of a folder that the updater makes in <home>/update/ for a release:
 * its version, then a part that's new each time. The updater's record that it
 * made one is a file beside it, of the same name with .json after it. Each is
 * made once and never written again.
 */
const FOLDER = /^(\d+\.\d+\.\d+)-[0-9a-f]{8}$/;
/** In a release's folder: when it was downloaded, and what GitHub said of its two files. It's written last, so there's no release without it. */
const READY = "ready.json";
/** So many downloads of one version that aren't whole any more, and it isn't downloaded again: something here spoils them, and nothing removes them. */
const MAX_SPOILED = 3;

/** A slow line gets this long for each file. */
const FILE_TIMEOUT_MS = 10 * 60 * 1000;
/** The Node on record and its npm get this long together. */
const TOOLS_TIMEOUT_MS = 20 * 1000;
/** One that's told to end then gets this long before it's killed. */
const TOOLS_KILL_MS = 2000;
/** The longest that a timer takes, 24 days. */
const NEVER_MS = 2 ** 31 - 1;

/**
 * Prints the mark that this start of the computer has, and no other one, as
 * boot_mark in scripts/release-install.sh does: UNKNOWN when it can't be read.
 */
export const BOOT = "cat /proc/sys/kernel/random/boot_id 2>/dev/null || /usr/sbin/sysctl -n kern.bootsessionuuid 2>/dev/null || echo unknown";
export const UNKNOWN = "unknown";
/**
 * Where the Node named by $1 is, or the one that the link there names when $2
 * is "link": prints that mark, then the Node's folder, and the npm that goes
 * with it once that folder is first on PATH, as the update's script has it.
 */
const PATHS = `set -e
${BOOT}
node=$1
if [ "$2" = link ]; then node=$(readlink "$1"); fi
dir=$(dirname "$node")
PATH=$dir:$PATH
[ "$(command -v node)" = "$dir/node" ]
echo "$dir"
command -v npm`;

/**
 * One release at a time, made ready and kept so. Each download gets a new
 * folder, and nothing that's there already is ever written to, whoever put it
 * there: a release that anything was done to stays as it is, and is downloaded
 * again beside it.
 *
 * @typedef {import("./updatesource.sys.mjs").ReleaseFile} ReleaseFile
 * @typedef {{folder: string, version: string, at: number, installer: ReleaseFile, package: ReleaseFile, job: number|null, sandboxNode: number|null}} Ready
 * @typedef {{signal?: AbortSignal, mayGoOn: () => boolean}} Work  what a look
 *   is for, a pass or a click (UpdateCheck): `mayGoOn`, asked after each wait,
 *   says whether it still is, and `signal` ends the program that the look runs
 */
export class ReadyRelease {
  /**
   * @param {string} home  zenius's home
   * @param {string} running  the version that runs
   */
  constructor(home, running) {
    this.home = home;
    this.running = running;
    // Seams the tests replace; nothing else does.
    this.bash = BASH;
    this.newFolder = version => `${version}-${Services.uuid.generateUUID().toString().slice(1, 9)}`;
    this.fileTimeoutMs = FILE_TIMEOUT_MS;
    this.toolsTimeoutMs = TOOLS_TIMEOUT_MS;
    this.toolsKillMs = TOOLS_KILL_MS;
    this.cgroup = ownCgroup;
    this.systemctl = SYSTEMCTL;
    this.systemctlTimeoutMs = SYSTEMCTL_TIMEOUT_MS;
    this.tools = signal => this.#recordedTools(signal);
  }

  /** @type {ReturnType<typeof askTools>|null} the look at the Node on record that isn't over yet */
  #asking = null;

  #path(...parts) {
    return PathUtils.join(this.home, "update", ...parts);
  }

  /** The names of the folders in <home>/update/ that are named as the updater names a release's, whoever made them: this version's, or all. */
  async #folders(version = null) {
    const paths = await IOUtils.getChildren(this.#path(), { ignoreAbsent: true });
    return paths
      .filter(path => isHere(path, "isDirectory"))
      .map(path => PathUtils.filename(path))
      .filter(name => FOLDER.test(name) && (!version || name.startsWith(`${version}-`)));
  }

  /** Whether the updater's record says that it made this folder. */
  async #isOwn(name) {
    const path = this.#path(`${name}.json`);
    return isHere(path, "isFile") && (await IOUtils.readJSON(path).catch(() => null))?.folder === name;
  }

  /**
   * Gets the release from GitHub and checks it. Throws when anything of it
   * isn't as it should be, and then leaves nothing of it on disk.
   *
   * @param {import("./updatesource.sys.mjs").Source} source
   * @param {string} version
   * @param {import("./updatesource.sys.mjs").Limits} limits
   */
  async get(source, version, limits) {
    const told = await releaseFiles(source, version, limits);
    const { newest, spoiled } = await this.#onDisk(version);
    if (newest?.installer.sha256 === told.installer.sha256 && newest.package.sha256 === told.package.sha256) {
      return;
    }
    if (spoiled >= MAX_SPOILED) {
      throw new Error(`v${version} isn't downloaded again, since ${spoiled} downloads of it that aren't whole are on disk`);
    }
    const slow = { ...limits, timeoutMs: this.fileTimeoutMs };
    const installer = await download(source, version, told.installer, slow);
    const bytes = await download(source, version, told.package, slow);
    for (const [file, got] of [[told.installer, installer], [told.package, bytes]]) {
      if (sha256(got) !== file.sha256) {
        throw new Error(`v${version}'s ${file.name} doesn't have the SHA-256 that GitHub gives`);
      }
    }
    const inside = await inspect(version, installer, bytes, told.package.sha256);
    // After the one it replaces, whatever the clock has done since.
    const at = Math.max(Date.now(), newest ? newest.at + 1 : 0);
    await ensurePrivateDir(this.#path(), this.home);
    await this.#keep(this.newFolder(version), [
      [INSTALLER, installer],
      [packageOf(version), bytes],
      [READY, json({ version, at, ...told, ...inside })],
    ]);
    log(`update: zenius ${version} is on disk, checked`);
  }

  /**
   * Makes a folder of this name, puts its record beside it, then these files
   * in it. Throws when anything of a name is there already. What this has made
   * by then goes again, and only that: on a full disk it would add up, day by
   * day. A record's name that's taken, by a link to nothing even, stays with
   * whoever took it: the folder has no record then, and nothing removes it.
   */
  async #keep(name, files) {
    const folder = this.#path(name);
    const made = [];
    const put = async (path, bytes) => {
      await createPrivate(path, bytes);
      made.push(path);
    };
    try {
      await IOUtils.makeDirectory(folder, { createAncestors: false, ignoreExisting: false, permissions: 0o700 });
      made.push(folder);
      await put(`${folder}.json`, json({ folder: name })).catch(e => log(`update: ${name} goes without a record:`, e.message));
      for (const [file, bytes] of files) {
        await put(PathUtils.join(folder, file), bytes);
      }
    } catch (e) {
      for (const path of made.reverse()) {
        // The folder too, once it's empty.
        await IOUtils.remove(path).catch(() => {});
      }
      throw e;
    }
  }

  /**
   * The release on disk: this version's newest download that's still as GitHub
   * described it, byte for byte. Null without one. What's in a folder tells,
   * not its record: without that, a release would be downloaded anew each day.
   *
   * @returns {Promise<Ready|null>}
   */
  async files(version) {
    return (await this.#onDisk(version)).newest;
  }

  /** files(), and how many folders of this version hold no whole release. */
  async #onDisk(version) {
    let newest = null;
    let spoiled = 0;
    for (const name of await this.#folders(version)) {
      const ready = await this.#readyIn(name);
      if (!ready) {
        spoiled++;
      } else if (!newest || ready.at > newest.at) {
        newest = ready;
      }
    }
    return { newest, spoiled };
  }

  /** The release in this folder, or null when it isn't whole. Its time belongs to that, since it tells the newest download from an older one. */
  async #readyIn(name) {
    const [, version] = FOLDER.exec(name);
    const ready = await IOUtils.readJSON(this.#path(name, READY)).catch(() => null);
    if (ready?.version !== version || !Number.isSafeInteger(ready.at) || ready.installer?.name !== INSTALLER || ready.package?.name !== packageOf(version)) {
      return null;
    }
    for (const { name: file, size, sha256: sum } of [ready.installer, ready.package]) {
      const bytes = await IOUtils.read(this.#path(name, file)).catch(() => null);
      if (bytes?.length !== size || sha256(bytes) !== sum) {
        return null;
      }
    }
    return { ...ready, folder: this.#path(name) };
  }

  /**
   * How the release can be installed on this computer: with a click, for
   * which `node` is the folder of the Node to use and `boot` the mark of this
   * start of the computer, or by the command alone, for the reason `why`. With
   * `late` that holds for this look only: the Node on record may answer the
   * next one. Null when the release isn't ready, and when `work` may not go on,
   * in which case this starts no program.
   *
   * @param {string} version
   * @param {Work} [work]
   * @returns {Promise<{version: string, how: "click", node: string, boot: string}|{version: string, how: "command", why: string, late?: true}|null>}
   */
  async look(version, work = { mayGoOn: () => true }) {
    const ready = await this.files(version);
    const folders = await recordedFolders(this.home);
    if (!ready || !work.mayGoOn()) {
      return null;
    }
    const byCommand = why => {
      log(`update: zenius ${version} takes the command here, not a click: ${why}`);
      return { version, how: "command", why };
    };
    if (ready.job !== JOB_FORMAT) {
      return byCommand("its update script takes another job than this zenius writes");
    }
    if (!(await this.#hasOwnRelease())) {
      return byCommand(`zenius's home has no release ${this.running} to go back to`);
    }
    const odd = Object.keys(folders).find(name => !fitsJob(folders[name]));
    if (odd) {
      return byCommand(`the ${odd} that the last install recorded can't go in a job`);
    }
    const noScript = await this.whyNoScript(work.signal);
    if (!work.mayGoOn()) {
      return null;
    }
    if (noScript) {
      return byCommand(noScript);
    }
    const tools = await this.tools(work.signal);
    if (!work.mayGoOn()) {
      return null;
    }
    if (tools === "late") {
      return { ...byCommand("the Node that the last install recorded didn't answer in time"), late: true };
    }
    if (!tools) {
      return byCommand("the Node that the last install recorded isn't there with its npm");
    }
    const [major, minor] = tools.version.split(".").map(Number);
    if (!(major > 22 || (major === 22 && minor >= 3)) || (tools.sandboxed && major !== ready.sandboxNode)) {
      return byCommand(`the Node that the last install recorded is ${tools.version}`);
    }
    if (!tools.boot) {
      return byCommand("this start of the computer has no mark that tells it from another one");
    }
    return { version, how: "click", node: tools.dir, boot: tools.boot };
  }

  /**
   * Why no update's script can do its work on this computer once Zen has
   * ended, whichever release it's from, or null.
   *
   * @param {AbortSignal} [signal]  a Work's: ends the program that this runs
   */
  async whyNoScript(signal) {
    if (!canRun(this.bash)) {
      return `there's no ${this.bash} to run its update script`;
    }
    const service = serviceOf(await this.cgroup());
    if (!service) {
      return null;
    }
    const how = { systemctl: this.systemctl, timeoutMs: this.systemctlTimeoutMs, signal };
    const outlivesZen = service.isUsers && (await exitTypeOf(service.name, how)) === "cgroup";
    return outlivesZen ? null : "Zen runs as a systemd service, which would end the script with it";
  }

  /** Whether the release that runs is in <home>/release/: if an install fails, its own installers put it back. */
  async #hasOwnRelease() {
    const folder = PathUtils.join(this.home, "release");
    const text = await IOUtils.readUTF8(PathUtils.join(folder, "RELEASE")).catch(() => "");
    return text.split("\n").includes(`version=${this.running}`) && INSTALLERS.every(path => canRun(PathUtils.join(folder, ...path.split("/"))));
  }

  /**
   * askTools()'s answer. One look at a time: another one meanwhile gets the
   * same answer. After the limit that's "late", until the program that was too
   * slow has exited, so that Nodes that hang don't pile up.
   */
  #recordedTools(signal) {
    if (!this.#asking || this.#asking.signal !== signal) {
      // One from before the check was turned off and on again was killed then: this one waits until it has exited.
      this.#asking = askTools(this.home, { timeoutMs: this.toolsTimeoutMs, killMs: this.toolsKillMs, signal, after: this.#asking?.over });
    }
    const asking = this.#asking;
    asking.over.then(() => {
      if (this.#asking === asking) {
        this.#asking = null;
      }
    });
    return asking.answer;
  }

  /**
   * Removes the releases on disk but the newest of `kept`, for when no install
   * may still need one (UpdateRun's isUnsettled). Only what's certainly the
   * updater's own goes: a folder on record that holds a whole release and
   * nothing else. Anything else in <home>/update/ stays as it is, a download
   * that was cut off too.
   *
   * @param {string|null} kept  a version
   */
  async tidy(kept) {
    const inUse = kept && (await this.files(kept))?.folder;
    for (const name of await this.#folders()) {
      const folder = this.#path(name);
      // The largest first, should Zen end in the middle of it.
      const files = [packageOf(FOLDER.exec(name)[1]), INSTALLER, READY].map(file => PathUtils.join(folder, file));
      const asMade = files.every(file => isHere(file, "isFile")) && (await IOUtils.getChildren(folder)).length === files.length;
      if (folder !== inUse && asMade && (await this.#isOwn(name)) && (await this.#readyIn(name))) {
        // Each by its name, so that the folder has to be empty by then.
        for (const path of [...files, folder, `${folder}.json`]) {
          await IOUtils.remove(path);
        }
        log(`update: ${name} is gone from disk, since nothing needs it any more`);
      }
    }
  }
}

export const json = value => new TextEncoder().encode(JSON.stringify(value));

/**
 * Makes a file of these bytes that only this user can read, and has it on disk
 * for good, since a computer may be switched off right after Zen's quit.
 * Throws when anything is at that name already, a link to nothing even, which
 * stays as it is.
 */
export async function createPrivate(path, bytes) {
  await IOUtils.write(path, new Uint8Array(), { mode: "create" });
  try {
    await IOUtils.setPermissions(path, 0o600);
    await IOUtils.write(path, bytes, { flush: true });
  } catch (e) {
    await IOUtils.remove(path).catch(() => {});
    throw e;
  }
}

/** Whether a folder or a file ("isDirectory", "isFile") is at this very path, and not a link to one. */
export function isHere(path, kind) {
  const file = fileAt(path);
  try {
    return !file.isSymlink() && file[kind]();
  } catch {
    return false;
  }
}

/** Whether anything is at this very path, a link to nothing even. */
export function isThere(path) {
  const file = fileAt(path);
  try {
    return file.isSymlink() || file.exists();
  } catch {
    return false;
  }
}

/** Whether the file at this path, or that a link there leads to, is a program. */
function canRun(path) {
  const file = fileAt(path);
  try {
    return file.exists() && file.isFile() && file.isExecutable();
  } catch {
    return false;
  }
}

function fileAt(path) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  return file;
}

/**
 * Whether Zen's own update waits for Zen's next start. That start drops
 * fx-autoconfig's two files from Zen's app, and zenius with them until the
 * user copies them again, so zenius holds its own offer until then.
 */
export async function zenUpdateWaits() {
  try {
    const { STATE_STAGING, STATE_PENDING, STATE_SWAP } = Ci.nsIApplicationUpdateService;
    const service = Cc["@mozilla.org/updates/update-service;1"].getService(Ci.nsIApplicationUpdateService);
    await service.init();
    return [STATE_STAGING, STATE_PENDING, STATE_SWAP].includes(service.currentState);
  } catch (e) {
    log("update: Zen's own update can't be asked about:", e.message);
    return false;
  }
}

/**
 * The systemd service that this text of /proc/self/cgroup puts the process in,
 * or null. Some desktops start each app as one, and what the app leaves behind
 * may end with it (exitTypeOf). In a scope, which others use, that lives on.
 *
 * @param {string} text  empty where there's no such file, as on a Mac
 * @returns {{name: string, isUsers: boolean}|null}  `name` as it's in there,
 *   with "\x2d" for a "-" in the app's: systemctl takes it like that. `isUsers`:
 *   the user's own systemd runs it, and not the computer's
 */
export function serviceOf(text) {
  const path = (/^\d+:name=systemd:(\/.*)$/m.exec(text) ?? /^0::(\/.*)$/m.exec(text))?.[1] ?? "";
  const parts = path.split("/");
  const at = parts.findLastIndex(part => /\.(service|scope)$/.test(part));
  // user@<uid>.service holds all of a user's units, and lives as long as their session.
  const isManager = part => /^user@\d+\.service$/.test(part);
  return parts[at]?.endsWith(".service") && !isManager(parts[at]) ? { name: parts[at], isUsers: parts.slice(0, at).some(isManager) } : null;
}

/**
 * Asks systemd for the ExitType of a service of the user's. With "main", the
 * default, the service is over once its main process has ended, and systemd
 * ends the rest of it then. With "cgroup" it lasts until its last process has
 * ended: KDE's launcher sets that for each app, and systemd itself for what
 * opens at login. Only the word tells. systemctl exits with 0 as well for a
 * service that the user's systemd doesn't know, with "main", and with no word
 * where systemd is older than the setting, which came with version 250.
 *
 * @param {string} service  its name
 * @param {object} how
 * @param {string} how.systemctl
 * @param {number} how.timeoutMs  then the program is killed: it only asks
 * @param {AbortSignal} [how.signal]  as is one that still runs when this comes, as Zen quits or the check is turned off
 * @returns {Promise<string|null>}  null without an answer
 */
async function exitTypeOf(service, { systemctl, timeoutMs, signal }) {
  const { promise: ended, reject } = Promise.withResolvers();
  let isOver = false;
  const end = why => {
    isOver = true;
    reject(new Error(why));
  };
  const timer = setTimeout(() => end(`no answer in ${timeoutMs / 1000} s`), timeoutMs);
  const onAbort = () => end("Zen quits, or the check is off");
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) {
    onAbort();
  }
  const start = async () => {
    // Zen's search ends at a part that isn't a whole path, such as an empty one or ".".
    const PATH = Services.env.get("PATH").split(":").filter(dir => dir.startsWith("/")).join(":");
    const command = await lazy.Subprocess.pathSearch(systemctl, { PATH });
    if (isOver) {
      throw new Error("it isn't started any more");
    }
    return lazy.Subprocess.call({ command, arguments: [...ASK_EXIT_TYPE, service] });
  };
  const starting = start();
  const answer = async () => {
    const program = await starting;
    program.stdin.close().catch(() => {});
    let text = "";
    for (let part; (part = await program.stdout.readString().catch(() => "")); ) {
      text += part;
    }
    const { exitCode } = await program.wait();
    if (exitCode !== 0) {
      throw new Error(`systemctl failed (${exitCode})`);
    }
    return text.trim();
  };
  try {
    return await Promise.race([answer(), ended]);
  } catch (e) {
    log(`update: systemd doesn't say when ${service} ends:`, e.message);
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    // Also one that's only just being started. One that has exited gets no signal.
    starting.then(program => program.kill(0), () => {});
  }
}

/**
 * Where that text is. Only a dev profile reads the file that its pref names.
 *
 * @param {boolean} dev
 * @param {string} named
 */
export const cgroupFile = (dev, named) => (dev && named) || "/proc/self/cgroup";

async function ownCgroup() {
  const file = cgroupFile(devProfile(), Services.prefs.getStringPref(DEV_CGROUP_PREF, ""));
  // A /proc file's size reads as 0, so it's read up to a bound.
  const bytes = await IOUtils.read(file, { maxBytes: 16384 }).catch(() => new Uint8Array());
  return new TextDecoder().decode(bytes);
}

/**
 * Asks the Node that the last install of zenius recorded, and its npm, for
 * their versions. It's the Node that a sandboxed zenius command runs on, whose
 * major version the next install needs too, or else the one that the link
 * beside the sidebar's agents names. The first of these programs reads the mark
 * of the computer's start too.
 *
 * Zen starts each program itself, one after the other, and signals one through
 * its own object for it alone: a program of Zen's is in Zen's process group,
 * where a signal to more than that one could end Zen. What such a program has
 * started in turn, as a version manager's node may, is out of reach.
 *
 * @param {string} home
 * @param {object} limits
 * @param {number} limits.timeoutMs  for all of it, until the last program has exited
 * @param {number} limits.killMs  from the signal that asks a program to end to the one that kills it
 * @param {AbortSignal} [limits.signal]  ends it as Zen quits or the check is
 *   turned off. The program is killed then: nothing is left of Zen to do it later
 * @param {Promise<void>} [limits.after]  an earlier one's `over`, to wait for first
 * @returns {{answer: Promise<{dir: string, version: string, sandboxed: boolean, boot: string|null}|"late"|null>, over: Promise<void>, signal?: AbortSignal}}
 *   `answer`: `dir` is the folder of both, and `boot` that mark, null when it
 *   can't be read. The answer is null when there's no such Node, or
 *   it doesn't run with its npm. "late" once it's ended, without waiting for
 *   the program that runs then: Zen can take long to hear that it has exited,
 *   when something that it started lives on.
 *   `over`: once Zen has heard that, and nothing holds its output open.
 */
function askTools(home, { timeoutMs, killMs, signal, after }) {
  const { promise: late, resolve: giveUp } = Promise.withResolvers();
  let ended = false;
  let endProgram = () => {};
  const end = ({ now }) => {
    ended = true;
    endProgram(now);
    giveUp("late");
  };
  const timer = setTimeout(() => {
    log(`update: the Node that the last install recorded didn't answer in ${timeoutMs / 1000} s, so zenius ends it`);
    end({ now: false });
  }, timeoutMs);
  signal?.addEventListener("abort", () => end({ now: true }), { once: true });

  /** The lines a program prints. They count only once it has exited, which can be long after its output has closed. */
  const run = async (command, args, environment = {}) => {
    if (ended) {
      throw new Error("it was ended");
    }
    const program = await lazy.Subprocess.call({ command, arguments: args, environment, environmentAppend: true });
    let killed = false;
    let killTimer = null;
    endProgram = now => {
      // Killed once at most: its id may be another program's later on.
      if (killed) {
        return;
      }
      clearTimeout(killTimer);
      if (now) {
        killed = true;
        program.kill(0);
      } else {
        // Zen's own second signal never comes: this one does, unless a quit is first.
        program.kill(NEVER_MS);
        killTimer = setTimeout(() => endProgram(true), killMs);
      }
    };
    if (ended) {
      // While it was being started.
      endProgram(true);
    }
    program.stdin.close().catch(() => {});
    let text = "";
    for (let part; (part = await program.stdout.readString().catch(() => "")); ) {
      text += part;
    }
    const { exitCode } = await program.wait();
    clearTimeout(killTimer);
    endProgram = () => {};
    if (ended || exitCode !== 0) {
      throw new Error(ended ? "it was ended, and has exited" : `${command} failed`);
    }
    return text.split("\n");
  };
  const ask = async () => {
    await after;
    const command = await sandboxedCommand(home);
    const [path, kind] = command ? [command, ""] : [PathUtils.join(home, "agents", "node"), "link"];
    const [boot, dir, npm] = await run("/bin/sh", ["-c", PATHS, "zenius", path, kind]);
    // npm writes no log for this: one would push out the oldest of the few it keeps.
    const environment = { PATH: `${dir}:${Services.env.get("PATH")}`, npm_config_logs_max: "0" };
    const [version] = await run(PathUtils.join(dir, "node"), ["-p", "process.versions.node"], environment);
    const [npmVersion] = await run(npm, ["--version"], environment);
    if (![version, npmVersion].every(text => /^\d+\.\d+\.\d+/.test(text))) {
      throw new Error("it doesn't say its version, or npm doesn't");
    }
    return { dir, version, sandboxed: !!command, boot: /^\S+$/.test(boot) && boot !== UNKNOWN ? boot : null };
  };
  const asked = ask().catch(e => {
    log("update: no answer from the Node that the last install recorded:", e.message);
    return null;
  });
  return { answer: Promise.race([asked, late]), over: asked.then(() => clearTimeout(timer)), signal };
}

/**
 * The folders that the last install in this home was told to use, by their
 * names in its record: only those that it was. The next one has to use them too.
 *
 * @returns {Promise<{binDir?: string, cliDir?: string, skillDirs?: string}>}  `skillDirs`: with a space between two
 */
export async function recordedFolders(home) {
  const { binDir, cliDir, skillDirs } = (await IOUtils.readJSON(PathUtils.join(home, "install.json")).catch(() => null)) ?? {};
  return Object.fromEntries(Object.entries({ binDir, cliDir, skillDirs }).filter(([, folder]) => (folder ?? null) !== null));
}

/** Whether this is a path that a line of a job holds as it is. */
export const fitsJob = path => typeof path === "string" && /^\/.*$/.test(path);

/** The node of this home's sandboxed zenius command (scripts/install-cli.sh --sandbox), or null when the command isn't one. */
async function sandboxedCommand(home) {
  const { binDir } = await recordedFolders(home);
  const folder = binDir ?? PathUtils.join(Services.dirsvc.get("Home", Ci.nsIFile).path, ".local", "bin");
  const text = await IOUtils.readUTF8(PathUtils.join(folder, "zenius")).catch(() => "");
  if (!text.split("\n", 2)[1]?.includes("(zenius-sandbox-launcher ")) {
    return null;
  }
  const value = name => new RegExp(`^${name}='(.*)'$`, "m").exec(text)?.[1].replaceAll("'\\''", "'");
  return value("ZHOME") === realPath(home) ? value("NODE") : null;
}

/** `path` with its links resolved, as install-cli.sh writes it. */
function realPath(path) {
  const file = fileAt(path);
  file.normalize();
  return file.path;
}

/** @param {Uint8Array} bytes  @returns {string} in hex */
export function sha256(bytes) {
  const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hash.init(Ci.nsICryptoHash.SHA256);
  hash.update(bytes, bytes.length);
  return Array.from(hash.finish(false), byte => byte.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

/**
 * What only a look inside the two files tells. Throws unless both are of
 * `version` and the installer takes this very package.
 *
 * @returns {Promise<{job: number|null, sandboxNode: number|null}>} the job
 *   the update's script takes, and the Node major that a sandboxed zenius
 *   command needs
 */
async function inspect(version, installer, bytes, packageSum) {
  const one = (text, pattern) => {
    const found = [...text.matchAll(pattern)];
    return found.length === 1 ? found[0][1] : null;
  };
  const decoder = new TextDecoder();
  const script = decoder.decode(installer);
  if (one(script, /^VERSION='([^']*)'$/gm) !== version || one(script, /^SHA256='([^']*)'$/gm) !== packageSum) {
    throw new Error(`v${version}'s ${INSTALLER} is for another version or package`);
  }
  const top = `zenius-${version}`;
  const files = await unpack(bytes, [`${top}/RELEASE`, `${top}/${SCRIPT}`, `${top}/scripts/install-cli.sh`]);
  const read = path => decoder.decode(files.get(`${top}/${path}`) ?? new Uint8Array());
  if (one(read("RELEASE"), /^version=(.*)$/gm) !== version) {
    throw new Error(`v${version}'s package holds another version`);
  }
  const number = text => (text === null ? null : Number(text));
  return {
    job: number(one(read(SCRIPT), /^JOB_FORMAT=(\d+)$/gm)),
    sandboxNode: number(one(read("scripts/install-cli.sh"), /^SANDBOX_NODE_MAJOR=(\d+)$/gm)),
  };
}

/**
 * These files of a release's package, by their paths in it: the plain ones
 * among them that it has. scripts/release.sh packs it as gzipped ustar.
 *
 * @param {Uint8Array} bytes
 * @param {string[]} paths
 * @returns {Promise<Map<string, Uint8Array>>}
 */
export async function unpack(bytes, paths) {
  const unzipped = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const all = await new Response(unzipped).arrayBuffer().catch(() => null);
  if (!all) {
    throw new Error("the package isn't gzip, or not to its end");
  }
  const tar = new Uint8Array(all);
  const decoder = new TextDecoder();
  // A header's text fields end at their first NUL, or fill the field.
  const text = (at, length) => decoder.decode(tar.subarray(at, at + length)).split("\0", 1)[0];
  const found = new Map();
  // Each file has a header of 512 bytes, then its own, in blocks of 512. Two empty blocks end it.
  for (let at = 0; at + 512 <= tar.length && tar[at]; ) {
    const size = parseInt(text(at + 124, 12), 8);
    if (text(at + 257, 6) !== "ustar" || !(size >= 0)) {
      throw new Error("the package isn't a tar that scripts/release.sh makes");
    }
    const prefix = text(at + 345, 155);
    const path = `${prefix ? `${prefix}/` : ""}${text(at, 100)}`;
    if (paths.includes(path) && ["0", ""].includes(text(at + 156, 1))) {
      found.set(path, tar.slice(at + 512, at + 512 + size));
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return found;
}
