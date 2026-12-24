// What the tests of a release's installers share (release.test.ts and
// update-helper.test.ts): a fake machine to install on, with a HOME, a Zen and
// a profile of its own, and looks at what's on its disk. Nothing here reaches
// the network or the real ~/.zenius.
//
// A file that imports this loses all its scratch folders once its tests are
// over, and each stand-in of Zen that's still open is ended then.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { guardHome } from "../../tests/lib/scratch-home.mjs";

export const REPO = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
export const VENDOR = join(REPO, "runtime/vendor/fx-autoconfig");
/** curl, tar, sha256sum and git from the system; node from this test's own. */
export const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
export const MAC = process.platform === "darwin";

const temporary: string[] = [];
const zens: { end(): Promise<void> }[] = [];
after(async () => {
  for (const zen of zens) await zen.end();
  for (const dir of temporary) rmSync(dir, { recursive: true, force: true });
});
export function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temporary.push(dir);
  return dir;
}

type Env = Record<string, string | undefined>;
export type Result = { code: number | null; out: string };

export function run(command: string, args: string[], env: Env = {}, cwd = REPO): Result {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env: { ...process.env, PATH, ...env } });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

/** run(), without holding up the other tests of the file. `code` is null for a program that was killed. `started` gets its process id. */
export function runBeside(command: string, args: string[], env: Env = {}, cwd = REPO, started: (pid: number) => void = () => {}): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, PATH, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid) started(child.pid);
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (text: string) => (out += text));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out }));
  });
}

export const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** Waits until `check` gives something true, and returns that. Fails after `ms`. */
export async function until<T>(check: () => T, what: string, ms = 60_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ; ) {
    const got = check();
    if (got) return got;
    assert.ok(Date.now() < end, `${what}, for ${ms / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** What the process with this id runs, or "" without one. */
const argsOf = (pid: number) => spawnSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();

/**
 * A fake HOME holding Zen's app (with fx-autoconfig's two files unless
 * `app: false`) and the profile Zen opens, per profiles.ini (with
 * fx-autoconfig's loader unless `loader: false`), where this platform's
 * installers look: a Zen.app (ZEN_APP) and ~/Library/Application Support/zen
 * on macOS, an app folder (ZEN_BIN) and ~/.zen on Linux. ZENIUS_APP_BIN
 * points install.sh's look for other running Zens at that app, not the
 * machine's own. With `user`, that's the name of the HOME folder.
 *
 * Its npm is a stand-in that logs its folder and arguments to `npmLog` and
 * makes the two adapters' folders, or fails with NPM_FAIL=1, so no test
 * reaches the registry. Before that it runs the lines of the file `npmDoes`,
 * once a test has written one.
 *
 * Its Zen is one too (see `zen`).
 *
 * @param script  the installer that installer() and installs() run
 */
export function machine(script: () => string, options: { app?: boolean; loader?: boolean; user?: string } = {}) {
  const home = options.user ? join(scratch("zenius-release-home-"), options.user) : scratch("zenius-release-home-");
  const fakeBin = join(home, "fake-bin");
  const npmLog = join(home, "npm.log");
  const npmDoes = join(home, "npm.does");
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(
    join(fakeBin, "npm"),
    [
      "#!/bin/sh",
      '[ -z "$NPM_FAIL" ] || { echo "npm ERR! the stand-in fails" >&2; exit 1; }',
      `printf '%s\\n%s\\n' "$PWD" "$*" >>${JSON.stringify(npmLog)}`,
      `[ ! -e ${JSON.stringify(npmDoes)} ] || . ${JSON.stringify(npmDoes)}`,
      "mkdir -p node_modules/@agentclientprotocol/claude-agent-acp node_modules/@agentclientprotocol/codex-acp",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  // The app folder is where fx-autoconfig's two files go: Zen.app's Resources on macOS.
  const app = join(home, "Zen.app");
  const appdir = MAC ? join(app, "Contents/Resources") : join(home, "zen-app");
  const bin = MAC ? join(app, "Contents/MacOS/zen") : join(appdir, "zen");
  mkdirSync(join(appdir, "defaults/pref"), { recursive: true });
  mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(join(appdir, "application.ini"), "[App]\nName=Zen\n");
  if (options.app !== false) {
    copyFileSync(join(VENDOR, "program/config.js"), join(appdir, "config.js"));
    copyFileSync(join(VENDOR, "program/defaults/pref/config-prefs.js"), join(appdir, "defaults/pref/config-prefs.js"));
  }
  const zenData = MAC ? join(home, "Library/Application Support/zen") : join(home, ".zen");
  const profile = join(zenData, "Profiles/test.Default");
  mkdirSync(join(profile, "chrome/JS"), { recursive: true });
  if (options.loader !== false) cpSync(join(VENDOR, "profile/chrome/utils"), join(profile, "chrome/utils"), { recursive: true });
  writeFileSync(join(zenData, "profiles.ini"), "[Profile0]\nName=Default\nIsRelative=1\nPath=Profiles/test.Default\nDefault=1\n\n[General]\nStartWithLastProfile=1\nVersion=2\n");
  const env: Env = { HOME: home, PATH: `${fakeBin}:${PATH}`, ZEN_APP: MAC ? app : undefined, ZEN_BIN: MAC ? undefined : bin, ZENIUS_APP_BIN: bin, ZENIUS_HOME: join(home, ".zenius"), ZENIUS_CLI_DIR: undefined, ZENIUS_BIN_DIR: undefined, ZENIUS_SKILL_DIRS: undefined, ZENIUS_RELEASE_URL: undefined, ZENIUS_INSTALL_NO_BUILD: undefined, NPM_FAIL: undefined };
  const guarded = (more: Env) => {
    guardHome({ ...process.env, ...env, ...more }, "a test of a release's installers");
    return { ...env, ...more };
  };
  const installer = (args: string[] = [], more: Env = {}, file = script()) => run("bash", [file, ...args], guarded(more), home);
  /** installer(), without holding up the other tests of the file. */
  const installs = (args: string[] = [], more: Env = {}, file = script()) => runBeside("bash", [file, ...args], guarded(more), home);
  /** Runs a command the install put in the fake HOME, such as ~/.local/bin/zenius. */
  const command = (file: string, args: string[] = []) => run(file, args, guarded({}), home);
  const zen = fakeZen(home, bin, profile);
  return { home, app, appdir, bin, profile, npmLog, npmDoes, installer, installs, command, env, guarded, zen };
}
export type Machine = ReturnType<typeof machine>;

/**
 * The mark of this start of the computer can't be read on that machine any more.
 * Not on a Mac, where nothing takes the place of the system's own sysctl.
 */
export function hideMark(m: Machine) {
  const lines = ["#!/bin/sh", '[ "$*" != /proc/sys/kernel/random/boot_id ] || exit 1', 'exec /bin/cat "$@"', ""];
  writeFileSync(join(m.home, "fake-bin/cat"), lines.join("\n"), { mode: 0o755 });
}

/**
 * Zen's stand-in, at `bin`. Started, it notes its process and arguments, and
 * its environment and umask. Then it has the profile open as Zen has, the one
 * that --profile names or its own, for two minutes or until a test ends it. The
 * link that says its process is Linux's: no Zen makes one on a Mac.
 */
function fakeZen(home: string, bin: string, profile: string) {
  const log = join(home, "zen.log");
  const environment = join(home, "zen.env");
  writeFileSync(
    bin,
    [
      "#!/bin/bash",
      `profile=${JSON.stringify(profile)} args="$*"`,
      'while (($#)); do if [[ $1 == --profile ]]; then profile=$2; fi; shift; done',
      `{ env; echo "umask=$(umask)"; } >${JSON.stringify(environment)}`,
      `echo "$$ $args" >>${JSON.stringify(log)}`,
      'exec 9>"$profile/.parentlock"',
      ...(MAC ? [] : ['/bin/ln -sfn "127.0.1.1:+$$" "$profile/lock"']),
      "exec /bin/sleep 120",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const zen = {
    /** Every start so far: the process, and the arguments as one text. */
    starts: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => ({ pid: Number(line.split(" ", 1)[0]), args: line.slice(line.indexOf(" ") + 1) }))
        : [],
    /** The environment of the last start, by its names, and its umask as `umask`. */
    env: (): Record<string, string> => Object.fromEntries(readFileSync(environment, "utf8").split("\n").map((line) => [line.split("=", 1)[0], line.slice(line.indexOf("=") + 1)])),
    /**
     * Opens it, as the user does. Its parent waits for its end, so that it's
     * gone right after that, and no zombie: this process may be busy for a
     * while before it asks what became of a program of its own.
     *
     * @returns its process id
     */
    async open(args: string[] = []) {
      const before = zen.starts().length;
      spawn("/bin/bash", ["-c", '"$0" "$@" & wait', bin, ...args], { env: { PATH }, stdio: "ignore" }).unref();
      await until(() => zen.starts().length > before && zen.hasProfile(), "Zen's stand-in doesn't open");
      return zen.starts().at(-1)?.pid as number;
    },
    /** Whether one has the profile open: it's `sleep` only once it has. */
    hasProfile: () => {
      const link = join(profile, "lock");
      const names = (pid: number) => MAC || (lstatSync(link, { throwIfNoEntry: false }) !== undefined && readlinkSync(link).endsWith(`+${pid}`));
      return zen.starts().some(({ pid }) => argsOf(pid) === "/bin/sleep 120" && names(pid));
    },
    /** Ends each that's open: only ones that are certainly these stand-ins. */
    async end() {
      for (const { pid } of zen.starts()) {
        if (argsOf(pid) === "/bin/sleep 120") {
          process.kill(pid, "SIGKILL");
          await until(() => argsOf(pid) !== "/bin/sleep 120", "Zen's stand-in doesn't end");
        }
      }
    },
  };
  zens.push(zen);
  return zen;
}

/**
 * Everything at `path` and below it, by its paths from there: what it is, its
 * mode, and what a file holds or where a link leads. `reads` may change a
 * file's text before that counts.
 */
export function tree(path: string, reads: (name: string, text: string) => string = (_name, text) => text): Record<string, string> {
  const all: Record<string, string> = {};
  const add = (at: string, name: string) => {
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (!stat) return;
    const mode = (stat.mode & 0o777).toString(8);
    if (stat.isSymbolicLink()) {
      all[name] = `link ${reads(name, readlinkSync(at))}`;
    } else if (stat.isDirectory()) {
      all[name] = `folder ${mode}`;
      for (const each of readdirSync(at).sort()) add(join(at, each), join(name, each));
    } else {
      all[name] = `file ${mode} ${createHash("sha256").update(reads(name, readFileSync(at, "latin1"))).digest("hex")}`;
    }
  };
  add(path, ".");
  return all;
}

/**
 * All that an install changes on this machine, to compare: the release, its
 * agents and the zenius command in zenius's home, that command's link and the
 * skill's, the profile's scripts and loader, and zenius's records. What
 * differs from one run to the next is left out: times, the folder of the last
 * backup, and the machine's own path.
 */
export function installed(m: Machine, { cli = join(m.home, ".zenius/cli"), bin = join(m.home, ".local/bin"), skills = [join(m.home, ".claude/skills"), join(m.home, ".agents/skills")] } = {}) {
  const same = (name: string, text: string) => {
    const here = text.replaceAll(m.home, "~");
    return basename(name) === "install.json" ? here.replace(/"installedAt": "[^"]*"/, '"installedAt": ""').replace(/^ {2}"backup": .*\n/m, "") : here;
  };
  const zenius = join(m.home, ".zenius");
  return {
    release: tree(join(zenius, "release"), same),
    agents: tree(join(zenius, "agents"), same),
    cli: tree(cli, same),
    bin: tree(bin, same),
    skills: skills.map((dir) => tree(dir, same)),
    profile: tree(join(m.profile, "chrome"), same),
    // Each by its own name: from its path, a file's is ".".
    records: ["install.json", "components.prior", "config.json", "loader.added"].map((name) => tree(join(zenius, name), (_path, text) => same(name, text))),
  };
}
