// scripts/release.sh, and the one-command installer it builds from
// scripts/release-install.sh, run offline: the package is built from HEAD,
// with a movie attached, then installed from a file:// URL into a fake HOME,
// with a fake Zen app folder and profile. Nothing reaches the network or the
// real ~/.zenius.
// The package holds HEAD's files (git archive), not the working tree's:
// commit a change to the scripts before running this.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { before, describe, it } from "node:test";
import { gunzipSync } from "node:zlib";
import { makeCuts } from "../../tests/lib/cuts.mjs";
import { BOOT, EARLIER, GONE, gone, jobOf, makeRun, RUNS, theRun, type Run } from "../../tests/lib/update-runs.mjs";
import { hideMark, installed, MAC, machine as anyMachine, PATH, REPO, run, scratch, sha256, tree, until, type Machine } from "./release-lib.ts";

/** The working folder's shared cases (tests/fixtures/working-folder.json): here, its hand-edited configs. */
const FIXTURE = JSON.parse(readFileSync(join(REPO, "tests/fixtures/working-folder.json"), "utf8")) as {
  configs: { unreadable: { name: string; text: string }[] };
};
/** config.json as the installers write it. */
const naming = (folder: string) => `{\n  "workingFolder": "${folder}"\n}\n`;

const version = JSON.parse(readFileSync(join(REPO, "sdk/package.json"), "utf8")).version as string;
const name = `zenius-${version}`;
// What the installers record from RELEASE, as from a checkout: git's short hash.
const short = run("git", ["rev-parse", "--short", "HEAD"]).out.trim();

/** Where the sidebar reads its agents: AgentService's DEFAULT_CONFIG under the home folder. The installer's check must look in the same place, so the tests put config.json there. */
const sidebarConfig = (home: string) => {
  const parts = readFileSync(join(REPO, "runtime/JS/agent-sidebar/AgentService.sys.mjs"), "utf8").match(/^const DEFAULT_CONFIG = (\[.*\]);$/m)?.[1];
  assert.ok(parts, "AgentService.sys.mjs has no one-line DEFAULT_CONFIG");
  return join(home, ...(JSON.parse(parts) as string[]));
};

// A movie as ffmpeg writes it with -map_metadata -1 -fflags +bitexact, which
// scripts/media-check.pl passes: zero times and an empty udta/meta, built byte
// by byte as in tests/core/media-check.test.mjs. `t` sets its creation and
// modification times.
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const latin1 = (text: string) => Buffer.from(text, "latin1");
const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(8 + body.length), latin1(type), body]);
};
const full = (type: string, flags: number, ...parts: Buffer[]) => box(type, u32(flags), ...parts);
function movie(t = 0): Buffer {
  const times = Buffer.concat([u32(t), u32(t)]);
  return Buffer.concat([
    box("ftyp", latin1("isom"), u32(512), latin1("isomiso2avc1mp41")),
    box("free"),
    box("mdat", Buffer.from([1, 2, 3, 4])),
    box(
      "moov",
      full("mvhd", 0, times, u32(1000), u32(1000), Buffer.alloc(80)),
      box(
        "trak",
        full("tkhd", 3, times, u32(1), Buffer.alloc(72)),
        box("mdia", full("mdhd", 0, times, u32(1000), u32(1000), Buffer.alloc(4)), box("minf", box("dinf", full("dref", 0, u32(1), full("url ", 1))))),
      ),
      box("udta", full("meta", 0, full("hdlr", 0, u32(0), latin1("mdirappl"), Buffer.alloc(9)), box("ilst"))),
    ),
  ]);
}

let assets = "";
let demo = "";
let built = { code: 0 as number | null, out: "" };
before(() => {
  const dir = scratch("zenius-release-");
  assets = join(dir, "assets");
  demo = join(dir, "demo.mp4");
  writeFileSync(demo, movie());
  built = run("bash", [join(REPO, "scripts/release.sh"), "--out", assets, "--url", `file://${assets}`, "--attach", demo, "--test-build"]);
});

/** A fake machine (release-lib.ts) for this release's installer. */
const machine = (options: Parameters<typeof anyMachine>[1] = {}) => anyMachine(() => join(assets, "install.sh"), options);

/**
 * The release's installer for a package with the sidebar's agents: the
 * package itself when it holds runtime/agents, else a copy of it with two
 * stand-in files, and an installer with that copy's SHA-256.
 */
let agentsRelease: { script: string; url: string } | undefined;
function withAgents(): { script: string; url: string } {
  if (agentsRelease) return agentsRelease;
  const pkg = join(assets, `${name}.tar.gz`);
  if (run("tar", ["-tzf", pkg]).out.split("\n").includes(`${name}/runtime/agents/package-lock.json`)) {
    return (agentsRelease = { script: join(assets, "install.sh"), url: `file://${pkg}` });
  }
  const dir = scratch("zenius-release-agents-");
  assert.equal(run("tar", ["-xzf", pkg, "-C", dir]).code, 0);
  const agents = join(dir, name, "runtime/agents");
  mkdirSync(agents);
  writeFileSync(join(agents, "package.json"), '{ "private": true, "dependencies": { "@agentclientprotocol/claude-agent-acp": "0.107.0" } }\n');
  writeFileSync(join(agents, "package-lock.json"), '{ "lockfileVersion": 3, "packages": {} }\n');
  const copy = join(dir, `${name}.tar.gz`);
  assert.equal(run("tar", ["-czf", copy, name], {}, dir).code, 0);
  const script = join(dir, "install.sh");
  writeFileSync(script, readFileSync(join(assets, "install.sh"), "utf8").replace(/^SHA256='[0-9a-f]{64}'$/m, `SHA256='${sha256(copy)}'`));
  return (agentsRelease = { script, url: `file://${copy}` });
}

describe("scripts/release.sh", () => {
  it("builds the package from HEAD, its SHA-256 and the installer that checks it", () => {
    assert.equal(built.code, 0, built.out);
    const pkg = join(assets, `${name}.tar.gz`);
    const hash = sha256(pkg);
    assert.equal(readFileSync(`${pkg}.sha256`, "utf8"), `${hash}  ${name}.tar.gz\n`);
    assert.match(built.out, new RegExp(`SHA-256 for the release notes: ${hash}  ${name}\\.tar\\.gz`));
    assert.match(built.out, /a test build: never publish these assets/);

    const listing = run("tar", ["-tzf", pkg]).out.split("\n");
    for (const path of [
      "RELEASE",
      "LICENSE",
      "THIRD_PARTY.md",
      "runtime/JS/zenius.uc.js",
      "runtime/vendor/fx-autoconfig/program/config.js",
      "sdk/bin/zenius",
      "sdk/dist/zenius.mjs",
      "sdk/dist/guide.md",
      "sdk/sandbox/launcher.sh",
      "skill/zenius/SKILL.md",
      "scripts/install.sh",
      "scripts/install-cli.sh",
      "scripts/working-folder.sh",
      "scripts/update-helper.sh",
    ]) {
      assert.ok(listing.includes(`${name}/${path}`), `the package has no ${path}`);
    }
    assert.deepEqual(listing.filter((path) => /\/(node_modules|sdk\/test)\//.test(path)), [], "no build tools or tests");

    const release = run("tar", ["-xOzf", pkg, `${name}/RELEASE`]).out;
    assert.match(short, /^[0-9a-f]{7,}$/);
    assert.equal(release, `version=${version}\ncommit=${short}\n`);

    const installer = readFileSync(join(assets, "install.sh"), "utf8");
    assert.ok(installer.includes(`VERSION='${version}'`));
    assert.ok(installer.includes(`SHA256='${hash}'`));
    assert.ok(installer.includes(`'file://${assets}/${name}.tar.gz'`));
    assert.doesNotMatch(installer, /@[A-Z0-9]+@/);

    assert.deepEqual(readFileSync(join(assets, "demo.mp4")), readFileSync(demo), "the --attach file, as it was given");
    assert.ok(built.out.includes(`\n  ${assets}/install.sh\n  ${assets}/demo.mp4 (0 KiB)\n`), built.out);
  });

  it("names no one in the package, and a commit always builds the same bytes: uid and gid 0, the commit's time, modes 644 and 755 whatever the umask, sorted entries, no name or time in the gzip header", () => {
    assert.equal(built.code, 0, built.out);
    const pkg = readFileSync(join(assets, `${name}.tar.gz`));
    assert.equal(pkg[3] & 0x08, 0, "gzip -n: no file name");
    assert.equal(pkg.readUInt32LE(4), 0, "gzip -n: no time");

    const when = Number(run("git", ["show", "-s", "--format=%ct", "HEAD"]).out.trim());
    const tar = gunzipSync(pkg);
    const text = (header: Buffer, at: number, length: number) => header.subarray(at, at + length).toString("latin1").replace(/\0[\s\S]*$/, "");
    const number = (header: Buffer, at: number, length: number) => parseInt(text(header, at, length).trim() || "0", 8);
    const entries: { path: string; type: string; mode: number }[] = [];
    for (let at = 0; at + 512 <= tar.length; ) {
      const header = tar.subarray(at, at + 512);
      if (header.every((byte) => byte === 0)) break;
      const prefix = text(header, 345, 155);
      const path = `${prefix ? `${prefix}/` : ""}${text(header, 0, 100)}`;
      assert.equal(text(header, 257, 6), "ustar", `${path}: a plain ustar header, no pax or GNU one`);
      assert.equal(number(header, 108, 8), 0, `${path}: uid 0`);
      assert.equal(number(header, 116, 8), 0, `${path}: gid 0`);
      assert.match(text(header, 265, 32), /^(root)?$/, `${path}: no user's name`);
      assert.match(text(header, 297, 32), /^(root)?$/, `${path}: no group's name`);
      assert.equal(number(header, 136, 12), when, `${path}: the commit's time`);
      entries.push({ path, type: text(header, 156, 1) || "0", mode: number(header, 100, 8) });
      at += 512 + Math.ceil(number(header, 124, 12) / 512) * 512;
    }
    assert.ok(entries.length > 100, `${entries.length} entries`);
    for (const { path, type, mode } of entries) {
      if (type === "5") {
        assert.equal(mode, 0o755, `${path}: a folder, 755`);
      } else {
        assert.equal(type, "0", `${path}: a plain file`);
        assert.ok(mode === 0o644 || mode === 0o755, `${path}: 644 or 755, not ${mode.toString(8)}`);
      }
    }
    const mode = (path: string) => entries.find((entry) => entry.path === `${name}/${path}`)?.mode;
    assert.equal(mode("sdk/bin/zenius"), 0o755);
    assert.equal(mode("scripts/install.sh"), 0o755);
    assert.equal(mode("LICENSE"), 0o644);
    assert.equal(mode("sdk/dist/zenius.mjs"), 0o644);
    // A folder's entry ends in "/"; the order is by its name without it.
    const paths = entries.map((entry) => entry.path.replace(/\/$/, ""));
    assert.deepEqual(paths, [...paths].sort(), "entries in byte order");

    // Again under umask 077, which made 0600 and 0700 before.
    const again = join(scratch("zenius-release-again-"), "assets");
    const rebuilt = run("bash", ["-c", 'umask 077 && exec bash "$@"', "release", join(REPO, "scripts/release.sh"), "--out", again, "--url", `file://${assets}`, "--test-build"]);
    assert.equal(rebuilt.code, 0, rebuilt.out);
    assert.ok(readFileSync(join(again, `${name}.tar.gz`)).equals(pkg), "a second build of the commit makes the same package, byte for byte");
    assert.equal(readFileSync(join(again, "install.sh"), "utf8"), readFileSync(join(assets, "install.sh"), "utf8"));
  });

  it("runs the header check (scripts/package-check.pl) on its own package, and keeps no assets when it finds more than the files", () => {
    const dir = scratch("zenius-release-headers-");
    const bin = join(dir, "bin");
    mkdirSync(bin);
    // A perl whose package check always finds something, as with a tar that
    // ignores the owner options; every other script goes to the real perl.
    writeFileSync(join(bin, "perl"), '#!/bin/sh\ncase "$1" in */package-check.pl) echo "$2: an entry owned by uid 1000"; exit 1 ;; esac\nexec /usr/bin/perl "$@"\n');
    chmodSync(join(bin, "perl"), 0o755);
    const out = join(dir, "assets");
    const result = run("bash", [join(REPO, "scripts/release.sh"), "--out", out, "--test-build"], { PATH: `${bin}:${PATH}` });
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, new RegExp(`/${name}\\.tar\\.gz: an entry owned by uid 1000\\n`));
    assert.match(result.out, /the package's headers hold more than its files \(above\), so it's removed, and --out holds no assets/);
    assert.deepEqual(readdirSync(out), []);
  });

  it("packs only its list (git's files, the build's two outputs, RELEASE), and stops at any other file in the staged tree, by name, with no assets", () => {
    const dir = scratch("zenius-release-stray-");
    const bin = join(dir, "bin");
    mkdirSync(bin);
    // A node whose build leaves a stray file beside the bundle, as a
    // platform's own metadata would; every other run is the real node's.
    writeFileSync(join(bin, "node"), `#!/bin/sh\n${JSON.stringify(process.execPath)} "$@" || exit\ncase "$1" in build.mjs) : >dist/.DS_Store ;; esac\n`);
    chmodSync(join(bin, "node"), 0o755);
    const out = join(dir, "assets");
    const result = run("bash", [join(REPO, "scripts/release.sh"), "--out", out, "--test-build"], { PATH: `${bin}:${PATH}` });
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /the staged package holds files that aren't in its list/);
    assert.deepEqual(result.out.split("\n").filter((line) => line.startsWith("  ")), [`  ${name}/sdk/dist/.DS_Store`]);
    assert.match(result.out, /the staged package doesn't match its list \(above\), so no assets were made/);
    assert.ok(!existsSync(out), "no assets");
  });

  it("checks each file --attach names before building anything, and stops at one that holds more than its frames, isn't a picture or a movie, or can't be an asset's name", () => {
    const dir = scratch("zenius-release-attach-");
    const out = join(dir, "assets");
    const release = (...files: string[]) =>
      run("bash", [join(REPO, "scripts/release.sh"), "--out", out, "--test-build", ...files.flatMap((file) => ["--attach", file])]);
    writeFileSync(join(dir, "dated.mp4"), movie(1));
    writeFileSync(join(dir, "notes.txt"), "notes\n");
    writeFileSync(join(dir, "install.sh"), movie());
    writeFileSync(join(dir, "my demo.mp4"), movie());
    mkdirSync(join(dir, "other"));
    writeFileSync(join(dir, "other/demo.mp4"), movie());

    let result = release(demo, join(dir, "dated.mp4"));
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /^dated\.mp4: besides its pixels, it has a creation or modification time; save it without them$/m);
    assert.match(result.out, /an --attach file must hold only its pixels or frames/);
    assert.doesNotMatch(result.out, /^demo\.mp4:/m);
    result = release(join(dir, "notes.txt"));
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /^notes\.txt: a format this check can't read/m);

    assert.match(release(demo, join(dir, "other/demo.mp4")).out, /the release already has an asset named demo\.mp4/);
    assert.match(release(join(dir, "install.sh")).out, /the release already has an asset named install\.sh/);
    assert.match(release(join(dir, "my demo.mp4")).out, /an asset's name takes only letters, digits, dots, dashes and underscores/);
    assert.match(release(join(dir, "missing.mp4")).out, /--attach \S*missing\.mp4: no such file/);
    assert.ok(!existsSync(out), "nothing built");
  });

  it("refuses an output folder that isn't empty, and a version that isn't x.y.z", () => {
    const busy = scratch("zenius-release-busy-");
    writeFileSync(join(busy, "left"), "");
    assert.match(run("bash", [join(REPO, "scripts/release.sh"), "--out", busy, "--test-build"]).out, /must be an empty folder/);
    assert.match(run("bash", [join(REPO, "scripts/release.sh"), "--out", join(busy, "new"), "--version", "1.2", "--test-build"]).out, /must look like 1\.2\.3/);
  });
});

describe("the release's install.sh", () => {
  it("installs zen(ius) into the profile Zen opens, the zenius command and its skill, from the checked package", () => {
    const m = machine();
    const result = m.installer();
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /SHA-256 matches/);
    assert.match(result.out, /is installed\. Open Zen/);
    // The fake HOME's ~/.local/bin isn't on this PATH: one note says so, with what to do.
    assert.deepEqual(
      result.out.split("\n").filter((line) => /is not on PATH|isn't on your PATH/.test(line)),
      [`note     ${join(m.home, ".local/bin")} is not on PATH: add it, so your shell and agents find the zenius command`],
    );
    assert.ok(existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "the runtime is in the profile");
    assert.ok(existsSync(join(m.home, ".zenius/release/RELEASE")), "the release stays for --uninstall");
    const cli = m.command(join(m.home, ".local/bin/zenius"), ["--version"]);
    assert.equal(cli.code, 0, cli.out);
    assert.ok(cli.out.includes(version), cli.out);
    // The package has no git, and the fake HOME sits in no repo: the commit is RELEASE's.
    for (const record of [join(m.home, ".zenius/cli/install.json"), join(m.profile, "chrome/JS/zenius/install.json")]) {
      assert.equal(JSON.parse(readFileSync(record, "utf8")).commit, short, record);
    }
    // So the runtime looks for new versions: a checkout's install never does.
    assert.equal(JSON.parse(readFileSync(join(m.profile, "chrome/JS/zenius/install.json"), "utf8")).from, "release");
    for (const dir of [".claude/skills", ".agents/skills"]) {
      assert.ok(lstatSync(join(m.home, dir, "zenius")).isSymbolicLink(), `${dir}/zenius links to the skill`);
    }
  });

  it("keeps a copy of the skill that npx skills put there, and links the other", () => {
    const m = machine();
    mkdirSync(join(m.home, ".claude/skills/zenius"), { recursive: true });
    writeFileSync(join(m.home, ".claude/skills/zenius/SKILL.md"), "---\nname: zenius\ndescription: npx's copy\n---\n");
    const result = m.installer();
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /keeping .*\.claude\/skills\/zenius, a copy of the skill installed another way/);
    assert.ok(lstatSync(join(m.home, ".claude/skills/zenius")).isDirectory());
    assert.match(readFileSync(join(m.home, ".claude/skills/zenius/SKILL.md"), "utf8"), /npx's copy/);
    assert.ok(lstatSync(join(m.home, ".agents/skills/zenius")).isSymbolicLink());
  });

  it("keeps what npx skills put there for all of a user's projects, a copy in one folder and a link to that in the other, at an install and at an update", () => {
    const m = machine();
    const copy = join(m.home, ".agents/skills/zenius");
    mkdirSync(copy, { recursive: true });
    writeFileSync(join(copy, "SKILL.md"), "---\nname: zenius\ndescription: npx's copy\n---\n");
    writeFileSync(join(m.home, ".agents/.skill-lock.json"), "{}\n");
    mkdirSync(join(m.home, ".claude/skills"), { recursive: true });
    symlinkSync("../../.agents/skills/zenius", join(m.home, ".claude/skills/zenius"));
    const skills = () => [tree(join(m.home, ".agents")), tree(join(m.home, ".claude"))];
    const before = skills();
    for (const what of ["an install", "an update"]) {
      const result = m.installer();
      assert.equal(result.code, 0, `${what}: ${result.out}`);
      assert.match(result.out, /keeping .*\.claude\/skills\/zenius, a link to the skill installed another way/, what);
      assert.match(result.out, /keeping .*\.agents\/skills\/zenius, a copy of the skill installed another way/, what);
      assert.deepEqual(skills(), before, what);
      assert.equal(m.command(join(m.home, ".local/bin/zenius"), ["--version"]).code, 0, what);
    }
  });

  it("installs in a home with a space in its name: the skill goes in both folders, and in the free one alone when npx skills left a link in the other", () => {
    for (const taken of [false, true]) {
      const m = machine({ user: "jo smith" });
      const [claude, agents] = [".claude", ".agents"].map((dir) => join(m.home, dir, "skills/zenius"));
      const npx = "../../.agents/skills/zenius";
      if (taken) {
        mkdirSync(dirname(claude), { recursive: true });
        symlinkSync(npx, claude);
      }
      const result = m.installer();
      assert.equal(result.code, 0, result.out);
      const skill = join(m.home, ".zenius/cli/skill/zenius");
      assert.equal(readlinkSync(claude), taken ? npx : skill);
      assert.equal(readlinkSync(agents), skill);
      for (const dir of [claude, agents]) assert.ok(existsSync(join(dir, "SKILL.md")), `${dir} leads to the skill`);
      // It ran in the home: a path that was split at the space would be in one of these.
      assert.ok(!existsSync(join(m.home, "smith")));
      assert.deepEqual(readdirSync(dirname(m.home)), ["jo smith"]);
      assert.equal(m.command(join(m.home, ".local/bin/zenius"), ["--version"]).code, 0);
      assert.ok(!("skillDirs" in JSON.parse(readFileSync(join(m.home, ".zenius/install.json"), "utf8"))), "the defaults aren't on record");
      const uninstalled = m.installer(["--uninstall"]);
      assert.equal(uninstalled.code, 0, uninstalled.out);
      assert.ok(!lstatSync(agents, { throwIfNoEntry: false }), "its link is gone");
    }
  });

  it("refuses a skill folder with a tab or a line break in it before anything changes", () => {
    for (const odd of ["\t", "\n"]) {
      const m = machine();
      const result = m.installer([], { ZENIUS_SKILL_DIRS: join(m.home, `a${odd}b`) });
      assert.equal(result.code, 1, result.out);
      assert.match(result.out, /ZENIUS_SKILL_DIRS has a tab, a line break or another control character in it/);
      assert.match(result.out, /nothing has changed/);
      assert.ok(!existsSync(join(m.home, ".zenius")), "nothing in ~/.zenius");
      assert.ok(!existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "the profile is untouched");
    }
  });

  it("installs nothing from a package whose SHA-256 doesn't match", () => {
    const m = machine();
    const tampered = join(scratch("zenius-release-tampered-"), `${name}.tar.gz`);
    copyFileSync(join(assets, `${name}.tar.gz`), tampered);
    appendFileSync(tampered, "x");
    const result = m.installer([], { ZENIUS_RELEASE_URL: `file://${tampered}` });
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /SHA-256 is [0-9a-f]{64}, not the release's [0-9a-f]{64}: not installing it/);
    assert.ok(!existsSync(join(m.home, ".zenius/release")), "nothing unpacked");
    assert.ok(!existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "the profile is untouched");
  });

  it("leaves Zen's app to the user: without fx-autoconfig's two files there, it installs, prints the commands and exits 3", () => {
    const m = machine({ app: false });
    const result = m.installer();
    assert.equal(result.code, 3, result.out);
    assert.ok(existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "the profile part is installed");
    const vendor = join(m.home, ".zenius/release/runtime/vendor/fx-autoconfig/program");
    assert.ok(result.out.includes(`cp ${vendor}/config.js ${m.appdir}/`), result.out);
    assert.ok(result.out.includes(`cp ${vendor}/defaults/pref/config-prefs.js ${m.appdir}/defaults/pref/`), result.out);
    assert.match(result.out, /A Zen update replaces its app folder and drops these two files/);
    assert.ok(!existsSync(join(m.appdir, "config.js")), "it never copies them itself");
  });

  it("--uninstall takes it all out again and keeps the backups", () => {
    const m = machine();
    writeFileSync(join(m.profile, "chrome/JS/user.uc.js"), "// the user's own script\n");
    assert.equal(m.installer().code, 0);
    const result = m.installer(["--uninstall"]);
    assert.equal(result.code, 0, result.out);
    assert.ok(!existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "the runtime is out of the profile");
    assert.equal(readFileSync(join(m.profile, "chrome/JS/user.uc.js"), "utf8"), "// the user's own script\n", "the user's script stays");
    assert.ok(!existsSync(join(m.home, ".local/bin/zenius")), "the command is gone");
    assert.ok(!existsSync(join(m.home, ".claude/skills/zenius")), "the skill link is gone");
    assert.ok(!existsSync(join(m.home, ".zenius/release")), "the release is gone");
    assert.ok(existsSync(join(m.home, ".zenius/backups")), "the backups stay");
  });

  it("installs the sidebar's agents with npm ci from the release's lock, without install scripts or optional binaries, and links the node it found", () => {
    const m = machine();
    const release = withAgents();
    const result = m.installer([], { ZENIUS_RELEASE_URL: release.url }, release.script);
    assert.equal(result.code, 0, result.out);
    const agents = join(m.home, ".zenius/agents");
    assert.match(result.out, new RegExp(`installing the sidebar's agents \\(the ACP adapters for Claude Code and Codex\\) into ${agents}`));
    assert.equal(readFileSync(m.npmLog, "utf8"), `${agents}.new\nci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund --no-update-notifier --loglevel=error\n`);
    for (const file of ["package.json", "package-lock.json"]) {
      assert.equal(readFileSync(join(agents, file), "utf8"), readFileSync(join(m.home, ".zenius/release/runtime/agents", file), "utf8"), file);
    }
    assert.equal(readlinkSync(join(agents, "node")), join(dirname(process.execPath), "node"));

    const uninstalled = m.installer(["--uninstall"], {}, release.script);
    assert.equal(uninstalled.code, 0, uninstalled.out);
    assert.ok(!existsSync(agents), "the agents are gone");
  });

  it("links the sidebar's agents to the Node that fnm's link for the installing shell leads to, so they still have it after a logout; another link, such as Homebrew's, stays as it is", () => {
    const m = machine();
    const release = withAgents();
    const nodeHome = realpathSync(dirname(dirname(process.execPath)));
    const node = join(m.home, ".zenius/agents/node");
    /** Installs from a shell whose PATH has Node through this link to its folder. */
    const installThrough = (link: string) => {
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(nodeHome, link);
      // The stand-in for npm stays the first one: that folder has the real one.
      const path = `${join(m.home, "fake-bin")}:${link}/bin:/usr/bin:/bin`;
      assert.equal(run("bash", ["-c", "command -v npm; command -v node"], { PATH: path }).out, `${join(m.home, "fake-bin/npm")}\n${link}/bin/node\n`);
      const result = m.installer([], { ZENIUS_RELEASE_URL: release.url, PATH: path }, release.script);
      assert.equal(result.code, 0, result.out);
      return readlinkSync(node);
    };
    // As fnm 1.39.0 does it on Linux: one for each shell, in the folder that the system removes at the logout.
    const runtimeFolder = join(m.home, "run");
    assert.equal(installThrough(join(runtimeFolder, "fnm_multishells/4242_1766570000000")), join(nodeHome, "bin/node"));
    rmSync(runtimeFolder, { recursive: true });
    assert.equal(run(node, ["-p", "process.version"]).out, `${process.version}\n`, "it runs after the logout");
    // Homebrew's leads to the next version after an upgrade.
    const opt = join(m.home, "opt/node@24");
    assert.equal(installThrough(opt), join(opt, "bin/node"));
  });

  it("says what's left when npm ci fails for the sidebar's agents, and exits 1", () => {
    const m = machine();
    const release = withAgents();
    const result = m.installer([], { ZENIUS_RELEASE_URL: release.url, NPM_FAIL: "1" }, release.script);
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /zen\(ius\) is installed, but not the sidebar's agents: npm ci failed \(above\)\. Run this again to retry/);
    assert.ok(existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "zen(ius) itself is installed");
  });

  it("puts new agents in the old ones' place only once they're complete: when npm ci fails halfway, those stay as they are", () => {
    const m = machine();
    const release = withAgents();
    const install = (more = {}) => m.installer([], { ZENIUS_RELEASE_URL: release.url, ...more }, release.script);
    assert.equal(install().code, 0);
    const agents = join(m.home, ".zenius/agents");
    writeFileSync(join(agents, "node_modules/installed-first"), "");
    const before = tree(agents);
    writeFileSync(m.npmDoes, 'mkdir -p node_modules/half; echo "npm error the stand-in stops halfway" >&2; exit 1\n');
    const failed = install();
    assert.equal(failed.code, 1, failed.out);
    assert.deepEqual(tree(agents), before);
    assert.ok(!existsSync(`${agents}.new`), "the half is gone");
    rmSync(m.npmDoes);
    assert.equal(install().code, 0);
    assert.ok(!existsSync(join(agents, "node_modules/installed-first")), "the new ones are there");
  });

  // The launcher's line for the folder scripts may also read, as install-cli.sh
  // writes it: the folder as given, quoted for sh. The launcher resolves it at
  // each start and grants both forms, so on a Mac, where tmpdir() is under
  // /var (a link to /private/var), the resolved path isn't in the text.
  const readDirLine = (dir: string) => `READ_DIR='${dir.replace(/'/g, "'\\''")}'`;
  // The sandbox's Node major, as install-cli.sh has it.
  const sandboxNode = readFileSync(join(REPO, "scripts/install-cli.sh"), "utf8").match(/^SANDBOX_NODE_MAJOR=(\d+)$/m)?.[1];

  it("an update keeps the sandboxed launcher and the folder it may read, with no flag", (t) => {
    if (process.versions.node.split(".")[0] !== sandboxNode) return t.skip(`the sandbox runs on Node ${sandboxNode}, and this is ${process.versions.node}`);
    if (!MAC && !existsSync("/usr/bin/bwrap")) return t.skip("no bubblewrap here for the sandbox");
    const m = machine();
    assert.equal(m.installer().code, 0);
    // The user's choice, made once with the release's own install-cli.sh: the
    // launcher holds it from then on.
    const downloads = join(m.home, "Downloads");
    mkdirSync(downloads);
    const chosen = m.command(join(m.home, ".zenius/release/scripts/install-cli.sh"), ["--sandbox", "--read-dir", downloads]);
    assert.equal(chosen.code, 0, chosen.out);
    const launcher = join(m.home, ".local/bin/zenius");
    assert.match(readFileSync(launcher, "utf8").split("\n")[1], /\(zenius-sandbox-launcher /);

    const update = m.installer();
    assert.equal(update.code, 0, update.out);
    assert.match(update.out, /is the sandboxed launcher, and this install keeps it/);
    const kept = readFileSync(launcher, "utf8");
    assert.match(kept.split("\n")[1], /\(zenius-sandbox-launcher /);
    assert.ok(kept.split("\n").includes(readDirLine(downloads)), "the launcher still lets scripts read ~/Downloads");
  });

  it("with a sandboxed launcher, stops before it changes anything when the sandbox's Node isn't first on PATH", () => {
    const m = machine();
    const launcher = join(m.home, ".local/bin/zenius");
    mkdirSync(dirname(launcher), { recursive: true });
    const text = "#!/bin/sh -p\n# zenius, sandboxed (zenius-sandbox-launcher 1). scripts/install-cli.sh wrote it.\nexit 0\n";
    writeFileSync(launcher, text, { mode: 0o755 });
    // A node that says it's 22, as a Mac's PATH gives without Homebrew's
    // node@24 in front; anything else goes to this test's own node.
    writeFileSync(
      join(m.home, "fake-bin/node"),
      `#!/bin/sh\nif [ "$1" = -p ] && [ "$2" = process.versions.node ]; then echo 22.12.0; exit 0; fi\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
      { mode: 0o755 },
    );
    const result = m.installer();
    assert.equal(result.code, 1, result.out);
    assert.ok(
      result.out.includes(`${launcher} is the sandboxed launcher, which this release keeps, and it needs Node ${sandboxNode} first on PATH; node is 22.12.0`),
      result.out,
    );
    assert.match(result.out, /then run this again: nothing has changed/);
    // The hint holds on either Mac: Homebrew's prefix is /opt/homebrew on
    // Apple silicon and /usr/local on Intel, and brew prints the right one.
    assert.ok(result.out.includes(`Put Node ${sandboxNode} first (with Homebrew, "$(brew --prefix node@${sandboxNode})/bin"), then`), result.out);
    assert.ok(!existsSync(join(m.home, ".zenius/release")), "nothing unpacked into ~/.zenius");
    assert.ok(!existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "the profile is untouched");
    assert.equal(readFileSync(launcher, "utf8"), text, "the launcher is untouched");
  });

  it("with a plain linked CLI, Node 22 first stops nothing: the check is the sandbox's alone", () => {
    const m = machine();
    assert.equal(m.installer().code, 0);
    assert.ok(lstatSync(join(m.home, ".local/bin/zenius")).isSymbolicLink(), "the plain CLI is a link");
    writeFileSync(
      join(m.home, "fake-bin/node"),
      `#!/bin/sh\nif [ "$1" = -p ] && [ "$2" = process.versions.node ]; then echo 22.12.0; exit 0; fi\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
      { mode: 0o755 },
    );
    const update = m.installer();
    assert.equal(update.code, 0, update.out);
    assert.doesNotMatch(update.out, /is the sandboxed launcher/);
    assert.ok(lstatSync(join(m.home, ".local/bin/zenius")).isSymbolicLink(), "still the plain CLI");
  });

  const IPV6_OFF = 'user_pref("network.dns.disableIPv6", true);';

  it("a first install takes the user's three choices: --sandbox and --read-dir for the CLI, --disable-ipv6 for Zen, and an update keeps them", (t) => {
    if (process.versions.node.split(".")[0] !== sandboxNode) return t.skip(`the sandbox runs on Node ${sandboxNode}, and this is ${process.versions.node}`);
    if (!MAC && !existsSync("/usr/bin/bwrap")) return t.skip("no bubblewrap here for the sandbox");
    const m = machine();
    const downloads = join(m.home, "Downloads");
    mkdirSync(downloads);
    const result = m.installer(["--sandbox", "--read-dir", downloads, "--disable-ipv6"]);
    assert.equal(result.code, 0, result.out);
    const launcher = join(m.home, ".local/bin/zenius");
    const text = readFileSync(launcher, "utf8");
    assert.match(text.split("\n")[1], /\(zenius-sandbox-launcher /);
    assert.ok(text.split("\n").includes(readDirLine(downloads)), "the launcher lets scripts read the folder");
    assert.ok(readFileSync(join(m.profile, "user.js"), "utf8").split("\n").includes(IPV6_OFF), "user.js turns IPv6 lookups off");

    const update = m.installer();
    assert.equal(update.code, 0, update.out);
    assert.equal(readFileSync(launcher, "utf8"), text, "the update keeps the launcher and its folder");
    assert.ok(readFileSync(join(m.profile, "user.js"), "utf8").split("\n").includes(IPV6_OFF), "and the user.js line");
  });

  it("--disable-ipv6 reaches scripts/install.sh without the sandbox too", () => {
    const m = machine();
    const result = m.installer(["--disable-ipv6"]);
    assert.equal(result.code, 0, result.out);
    assert.ok(readFileSync(join(m.profile, "user.js"), "utf8").split("\n").includes(IPV6_OFF), "user.js turns IPv6 lookups off");
    assert.ok(lstatSync(join(m.home, ".local/bin/zenius")).isSymbolicLink(), "the CLI is the plain link");
  });

  it("checks the CLI's choices with install-cli.sh before anything changes: --sandbox without the sandbox's Node stops it", () => {
    const m = machine();
    writeFileSync(
      join(m.home, "fake-bin/node"),
      `#!/bin/sh\nif [ "$1" = -p ] && [ "$2" = process.versions.node ]; then echo 22.12.0; exit 0; fi\nexec ${JSON.stringify(process.execPath)} "$@"\n`,
      { mode: 0o755 },
    );
    const result = m.installer(["--sandbox", "--disable-ipv6"]);
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /error {4}--sandbox: /, "install-cli.sh's own reason");
    assert.match(result.out, /nothing has changed/);
    assert.doesNotMatch(result.out, /would /, "none of the dry run's plan");
    assert.ok(!existsSync(join(m.home, ".zenius")), "nothing in ~/.zenius");
    assert.ok(!existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "the profile is untouched");
    assert.ok(!existsSync(join(m.profile, "user.js")), "no user.js");
    assert.ok(!existsSync(join(m.home, ".local/bin/zenius")), "no CLI");
  });

  it("a first install sets the working folder for Zen and the zenius command alike, ~/zenius-files unless --working-dir says, and an update keeps it", () => {
    const m = machine();
    const config = join(m.home, ".zenius/config.json");
    const files = join(m.home, "zenius-files");
    const first = m.installer();
    assert.equal(first.code, 0, first.out);
    for (const line of [`  set the working folder: ${files}, in ${config}`, `  made ${files}, readable only by you`, `ok       the working folder: ${files}`]) {
      assert.ok(first.out.split("\n").includes(line), `${line} in:\n${first.out}`);
    }
    assert.equal(readFileSync(config, "utf8"), naming(files));
    assert.equal(lstatSync(files).mode & 0o777, 0o700);
    writeFileSync(join(files, "report.pdf"), "a download");

    const work = join(m.home, "work");
    const chosen = m.installer(["--working-dir", work]);
    assert.equal(chosen.code, 0, chosen.out);
    for (const line of [`  set the working folder: ${work}, in ${config}`, `  made ${work}, readable only by you`, `ok       the working folder: ${work}`]) {
      assert.ok(chosen.out.split("\n").includes(line), `${line} in:\n${chosen.out}`);
    }
    assert.equal(readFileSync(config, "utf8"), naming(work));
    assert.equal(readFileSync(join(files, "report.pdf"), "utf8"), "a download", "changing it moves no files");

    const update = m.installer();
    assert.equal(update.code, 0, update.out);
    for (const line of [`  the working folder stays ${work} (${config})`, `ok       the working folder: ${work}`]) {
      assert.ok(update.out.split("\n").includes(line), `${line} in:\n${update.out}`);
    }
    assert.equal(readFileSync(config, "utf8"), naming(work));
  });

  it("--working-dir reaches install-cli.sh's own checks, which stop the install before anything changes", () => {
    const m = machine();
    // Only install-cli.sh keeps the working folder out of the zenius command's node.
    const tools = join(m.home, "tools");
    mkdirSync(tools);
    symlinkSync(process.execPath, join(tools, "node"));
    const folder = join(tools, "files");
    const result = m.installer(["--working-dir", folder], { PATH: `${tools}:${m.env.PATH}` });
    assert.equal(result.code, 1, result.out);
    assert.ok(result.out.includes(`error    the working folder can't be ${folder}: it's inside ${realpathSync(tools)}, which the agent's scripts must not reach\n`), result.out);
    assert.match(result.out, /nothing has changed/);
    assert.ok(!existsSync(join(m.home, ".zenius")), "nothing in ~/.zenius");
    assert.ok(!existsSync(folder), "no folder made");
    assert.ok(!existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "the profile is untouched");
  });

  it("a working folder the rules refuse, or a config.json edited so it doesn't name one as the installers write it, stops the install with the reason before anything changes, and never falls back to ~/zenius-files", () => {
    const m = machine();
    mkdirSync(join(m.home, ".ssh"));
    const ssh = join(m.home, ".ssh/work");
    const refused = m.installer(["--working-dir", ssh]);
    assert.equal(refused.code, 1, refused.out);
    assert.ok(refused.out.includes(`error    the working folder can't be ${ssh}: it's inside ${join(realpathSync(m.home), ".ssh")}, which the agent's scripts must not reach\n`), refused.out);
    assert.match(refused.out, /nothing has changed/);
    assert.ok(!existsSync(join(m.home, ".zenius")), "nothing in ~/.zenius");

    const config = join(m.home, ".zenius/config.json");
    mkdirSync(join(m.home, ".zenius"));
    const work = join(m.home, "work");
    const reason = `error    ${config} doesn't name the working folder on a line of its own, as the installer writes it: pass --working-dir <folder> to write it again\n`;
    for (const name of ["on one line", "named on two lines", "a relative path", "an escaped quote in the path"]) {
      const c = FIXTURE.configs.unreadable.find((entry) => entry.name === name);
      assert.ok(c, name);
      const text = c.text.replaceAll("{folder}", work);
      writeFileSync(config, text);
      const result = m.installer();
      assert.equal(result.code, 1, `${name}: ${result.out}`);
      assert.ok(result.out.includes(reason), `${name}: ${result.out}`);
      assert.match(result.out, /nothing has changed/, name);
      assert.equal(readFileSync(config, "utf8"), text, `${name}: config.json is as it was`);
      assert.ok(!existsSync(join(m.home, "zenius-files")), `${name}: no ~/zenius-files`);
      assert.ok(!existsSync(join(m.home, ".zenius/release")), `${name}: nothing unpacked`);
      assert.ok(!existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), `${name}: the profile is untouched`);
    }
    const fixed = m.installer(["--working-dir", work]);
    assert.equal(fixed.code, 0, fixed.out);
    assert.equal(readFileSync(config, "utf8"), naming(work));
    assert.ok(!existsSync(join(m.home, "zenius-files")), "never ~/zenius-files");
  });

  it("with ZENIUS_HOME anywhere but ~/.zenius there's no default working folder: the install stops without --working-dir, before anything changes, and installs with it", () => {
    const m = machine();
    const zhome = join(m.home, "zhome");
    const result = m.installer([], { ZENIUS_HOME: zhome });
    assert.equal(result.code, 2, result.out);
    assert.ok(result.out.endsWith(`zen(ius): there's no default working folder: ZENIUS_HOME is ${zhome}, not ~/.zenius, and it holds no config.json: pass --working-dir <folder>\n`), result.out);
    assert.ok(!existsSync(zhome), "nothing in ZENIUS_HOME");
    assert.ok(!existsSync(join(m.home, "zenius-files")), "no ~/zenius-files");
    assert.ok(!existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "the profile is untouched");
    const work = join(m.home, "work");
    const given = m.installer(["--working-dir", work], { ZENIUS_HOME: zhome });
    assert.equal(given.code, 0, given.out);
    assert.equal(readFileSync(join(zhome, "config.json"), "utf8"), naming(work));
    assert.ok(!existsSync(join(m.home, "zenius-files")), "never ~/zenius-files");
  });

  it("a wrong choice is a wrong argument (exit 2), and nothing changes", () => {
    const m = machine();
    const cases: [string[], RegExp][] = [
      [["--uninstall", "--sandbox"], /go with an install, not --uninstall/],
      [["--disable-ipv6", "--uninstall"], /go with an install, not --uninstall/],
      [["--sandbox", "--read-dir"], /--read-dir takes a folder/],
      [["--sandbox", "--read-dir", "Downloads"], /--read-dir takes an absolute path/],
      [["--read-dir", join(m.home, "Downloads")], /--read-dir goes with --sandbox/],
      [["--working-dir"], /--working-dir takes a folder/],
      [["--working-dir", "zenius-files"], /--working-dir takes an absolute path/],
      [["--uninstall", "--working-dir", join(m.home, "work")], /go with an install, not --uninstall/],
      [["--output-dir", join(m.home, "out")], /--output-dir is gone: scripts write their files in the working folder, which --working-dir sets \(~\/zenius-files by default\)/],
      [["--sandbox", "--output-dir", join(m.home, "out")], /--output-dir is gone/],
      [["--prepare"], /--prepare takes a folder's absolute path/],
      [["--prepared", "here"], /--prepared takes a folder's absolute path/],
      [["--uninstall", "--prepare", join(m.home, "prepared")], /go with an install, not --uninstall/],
    ];
    for (const [args, reason] of cases) {
      const result = m.installer(args);
      assert.equal(result.code, 2, `${args.join(" ")}: ${result.out}`);
      assert.match(result.out, reason, args.join(" "));
      assert.ok(!existsSync(join(m.home, ".zenius")), `${args.join(" ")}: nothing in ~/.zenius`);
      assert.ok(!existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), `${args.join(" ")}: the profile is untouched`);
    }
  });

  // `curl … | bash` runs the script while bash is still reading it from the
  // pipe. Run as it came, a download cut short ran the part that arrived, and
  // a stop before the end left curl writing into a closed pipe ("curl: (23)
  // Failed writing body", the rehearsal of v0.1.1's --uninstall on the Linux server).
  it("piped into bash, runs nothing of a download cut short", () => {
    const m = machine();
    assert.equal(m.installer().code, 0);
    const text = readFileSync(join(assets, "install.sh"));
    for (const cut of [0.5, 0.75, 0.95]) {
      const part = text.subarray(0, Math.floor(text.length * cut));
      const result = spawnSync("bash", ["-s", "--", "--uninstall"], { cwd: m.home, input: part, encoding: "utf8", env: { ...process.env, ...m.env } });
      const at = `cut at ${cut * 100}% of ${text.length} bytes`;
      assert.doesNotMatch(`${result.stdout}${result.stderr}`, /^zen\(ius\): /m, `${at}: nothing ran`);
      assert.ok(existsSync(join(m.home, ".zenius/release/scripts/install.sh")), `${at}: the release is still there`);
      assert.ok(existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), `${at}: zen(ius) is still in the profile`);
    }
  });

  it("adds no adapters for the sidebar's built-in agents when the user's own config.json names its agents, which win over them", () => {
    const m = machine();
    const config = sidebarConfig(m.home);
    mkdirSync(dirname(config), { recursive: true });
    writeFileSync(config, '{ "default": "codex", "agents": { "codex": { "command": "codex-acp" } } }\n');
    const release = withAgents();
    const result = m.installer([], { ZENIUS_RELEASE_URL: release.url }, release.script);
    assert.equal(result.code, 0, result.out);
    assert.ok(
      result.out.includes(`not installing the sidebar's built-in agents: ${config} names its agents, and they win over the built-in ones`),
      result.out,
    );
    assert.ok(!existsSync(m.npmLog), "npm never ran");
    assert.ok(!existsSync(join(m.home, ".zenius/agents")), "no adapters");
    assert.ok(existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "zen(ius) itself is installed");
  });

  it("still updates the adapters an earlier install put there, with or without config.json", () => {
    const m = machine();
    const release = withAgents();
    assert.equal(m.installer([], { ZENIUS_RELEASE_URL: release.url }, release.script).code, 0);
    rmSync(m.npmLog);
    const config = sidebarConfig(m.home);
    mkdirSync(dirname(config), { recursive: true });
    writeFileSync(config, '{ "default": "codex", "agents": { "codex": { "command": "codex-acp" } } }\n');
    const result = m.installer([], { ZENIUS_RELEASE_URL: release.url }, release.script);
    assert.equal(result.code, 0, result.out);
    assert.ok(existsSync(m.npmLog), "npm ci ran again in ~/.zenius/agents");
  });

  it("adds fx-autoconfig's loader to a profile that has none, and --uninstall takes it out again", () => {
    const m = machine({ loader: false });
    const result = m.installer();
    assert.equal(result.code, 0, result.out);
    assert.ok(existsSync(join(m.profile, "chrome/utils/boot.sys.mjs")), "the loader is in the profile");
    assert.ok(existsSync(join(m.profile, "chrome/JS/zenius.uc.js")));
    const uninstalled = m.installer(["--uninstall"]);
    assert.equal(uninstalled.code, 0, uninstalled.out);
    assert.ok(!existsSync(join(m.profile, "chrome/utils/boot.sys.mjs")), "the loader zen(ius) added is gone");
  });

  // What zenius's own update does by itself, in two parts (scripts/update-helper.sh).

  it("--prepare does all that can fail in a folder of its own and changes nothing else, and --prepared installs from there without network, as the one-step install does", () => {
    const release = withAgents();
    const plain = machine();
    assert.equal(plain.installer([], { ZENIUS_RELEASE_URL: release.url }, release.script).code, 0);

    const m = machine();
    const folder = join(m.home, "prepared");
    const home = () => Object.fromEntries(Object.entries(tree(m.home)).filter(([path]) => !/^(prepared|npm\.log)(\/|$)/.test(path)));
    const before = home();
    const prepared = m.installer(["--prepare", folder], { ZENIUS_RELEASE_URL: release.url }, release.script);
    assert.equal(prepared.code, 0, prepared.out);
    assert.deepEqual(home(), before);
    assert.deepEqual(readdirSync(folder).sort(), ["agents", "package.tar.gz", "ready"]);
    assert.match(readFileSync(m.npmLog, "utf8"), new RegExp(`^${folder}/agents\nci `), "npm ran in there");

    const offline = { ZENIUS_RELEASE_URL: "file:///nowhere/at/all", NPM_FAIL: "1" };
    // It may be cut off, and then does all of it again.
    for (const time of ["first", "second"]) {
      const result = m.installer(["--prepared", folder], offline, release.script);
      assert.equal(result.code, 0, `${time}: ${result.out}`);
      assert.deepEqual(installed(m), installed(plain), time);
      assert.deepEqual(readdirSync(folder).sort(), ["agents", "begun", "package.tar.gz", "ready"], time);
    }
  });

  it("a preparation that fails leaves everything as it was, and one that isn't whole, or of another release, isn't installed from", () => {
    const release = withAgents();
    const m = machine();
    assert.equal(m.installer([], { ZENIUS_RELEASE_URL: release.url }, release.script).code, 0);
    const before = installed(m);
    const folder = join(m.home, "prepared");
    const part = (args: string[], more = {}) => m.installer(args, { ZENIUS_RELEASE_URL: release.url, ...more }, release.script);

    const failed = part(["--prepare", folder], { NPM_FAIL: "1" });
    assert.equal(failed.code, 1, failed.out);
    assert.match(failed.out, /npm ci failed \(above\): nothing has changed/);
    const again = part(["--prepare", folder]);
    assert.equal(again.code, 1, again.out);
    assert.match(again.out, /--prepare takes the path of a folder that isn't there yet/);
    const unready = part(["--prepared", folder]);
    assert.equal(unready.code, 1, unready.out);
    assert.match(unready.out, /doesn't hold zen\(ius\) .* as --prepare leaves it: nothing has changed/);
    writeFileSync(join(folder, "ready"), `version=${version} sha256=${"0".repeat(64)}\n`);
    assert.match(part(["--prepared", folder]).out, /doesn't hold zen\(ius\) .* as --prepare leaves it: nothing has changed/);
    assert.ok(!existsSync(join(folder, "begun")));
    assert.deepEqual(installed(m), before);
  });
});

describe("one install at a time (~/.zenius/install.lock)", () => {
  const lockOf = (m: Machine) => join(m.home, ".zenius/install.lock");
  /** A machine whose lock is there, a link that says `text`. */
  function locked(text: string) {
    const m = machine();
    mkdirSync(join(m.home, ".zenius"));
    symlinkSync(text, lockOf(m));
    return m;
  }

  it("a run stops before anything, the download too, while another process has the lock, and names that one", () => {
    const m = locked(`${process.pid} ${BOOT}`);
    const before = tree(m.home);
    for (const args of [[], ["--uninstall"]]) {
      const result = m.installer(args, { ZENIUS_RELEASE_URL: "file:///nowhere/at/all" });
      assert.equal(result.code, 1, result.out);
      assert.equal(result.out, `zen(ius): another install of zen(ius) is under way (process ${process.pid}, in ${lockOf(m)}): nothing has changed. Run this again once that one is done\n`);
      assert.deepEqual(tree(m.home), before);
    }
  });

  it("two at once: the second one stops, and the first goes through", async () => {
    const m = machine();
    const release = withAgents();
    const go = join(m.home, "go");
    writeFileSync(m.npmDoes, `i=0; while [ ! -e "${go}" ] && [ "$i" -lt 1200 ]; do i=$((i + 1)); /bin/sleep 0.05; done\n`);
    const first = m.installs([], { ZENIUS_RELEASE_URL: release.url }, release.script);
    await until(() => existsSync(m.npmLog), "the first one doesn't come to npm");
    const second = m.installer();
    assert.equal(second.code, 1, second.out);
    const [pid, mark] = readlinkSync(lockOf(m)).split(" ");
    assert.equal(mark, BOOT);
    assert.match(second.out, new RegExp(`is under way \\(process ${pid}, in `));
    writeFileSync(go, "");
    const { code, out } = await first;
    assert.equal(code, 0, out);
    assert.ok(!lstatSync(lockOf(m), { throwIfNoEntry: false }), "the lock is gone with it");
  });

  /** Whether an install takes the lock that says `text`. It names that process otherwise, and leaves the lock. */
  function isFree(text: string, change: (m: Machine) => void = () => {}) {
    const m = locked(text);
    change(m);
    const { code, out } = m.installer();
    const left = lstatSync(lockOf(m), { throwIfNoEntry: false });
    if (code === 0) {
      assert.ok(!left, text);
      return true;
    }
    assert.match(out, new RegExp(`is under way \\(process ${text.split(" ")[0]}, in .*nothing has changed`), text);
    assert.equal(readlinkSync(lockOf(m)), text);
    return false;
  }

  it("the lock of a process that has ended, or that's from before the computer's last start, is free", () => {
    for (const text of [`${gone()} ${BOOT}`, `${process.pid} ${EARLIER}`, `${gone()} unknown`]) assert.ok(isFree(text), text);
    assert.ok(!isFree(`${process.pid} unknown`), "one that couldn't tell its start of the computer is there as long as its process is");
  });

  it("where this start of the computer can't be told from another one, only a process that has ended frees the lock", { skip: MAC && "nothing takes the place of macOS's sysctl" }, () => {
    for (const mark of [BOOT, EARLIER, "unknown"]) {
      assert.ok(!isFree(`${process.pid} ${mark}`, hideMark), mark);
      assert.ok(isFree(`${gone()} ${mark}`, hideMark), mark);
    }
  });

  it("two that find the same old lock: the one whose new lock the other has replaced stops", () => {
    const m = locked(`${gone()} ${BOOT}`);
    // The other one comes between, in the second that this one waits before it looks again.
    writeFileSync(join(m.home, "fake-bin/sleep"), `#!/bin/sh\nln -sfn "${process.pid} ${BOOT}" "${lockOf(m)}"\n`, { mode: 0o755 });
    const result = m.installer();
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, new RegExp(`is under way \\(process ${process.pid}, in .*nothing has changed`));
    assert.equal(readlinkSync(lockOf(m)), `${process.pid} ${BOOT}`);
    assert.deepEqual(readdirSync(join(m.home, ".zenius")), ["install.lock"]);
  });

  it("something else at the lock's name stops an install before the download, and an uninstall, and stays as it is", () => {
    const odd: Record<string, (at: string) => void> = {
      "a link to somewhere": (at) => symlinkSync("/opt/somebody-else", at),
      "an id without a mark": (at) => symlinkSync(`${process.pid}`, at),
      "no id": (at) => symlinkSync(`0 ${BOOT}`, at),
      "more than the two": (at) => symlinkSync(`${gone()} ${BOOT} more`, at),
      "two ids": (at) => symlinkSync(`${gone()}\n${gone()} ${BOOT}`, at),
      "two marks": (at) => symlinkSync(`${gone()} ${BOOT}\n${BOOT}`, at),
      "a file": (at) => writeFileSync(at, `${gone()} ${BOOT}`),
      "a folder": (at) => mkdirSync(at),
    };
    for (const [what, put] of Object.entries(odd)) {
      const m = machine();
      mkdirSync(join(m.home, ".zenius"));
      put(lockOf(m));
      const before = tree(m.home);
      for (const args of [[], ["--uninstall"]]) {
        const result = m.installer(args, { ZENIUS_RELEASE_URL: "file:///nowhere/at/all" });
        assert.equal(result.code, 1, `${what}: ${result.out}`);
        assert.equal(result.out, `zen(ius): ${lockOf(m)} isn't an install's, and it's where one keeps others out of its way: nothing has changed. Look at what it is, move it away, then run this again\n`, what);
        assert.deepEqual(tree(m.home), before, `${what} ${args}`);
      }
    }
  });

  it("an install that was cut off between the two moves of a swap leaves the old folder beside it, which the next run starts from", () => {
    const release = withAgents();
    const m = machine();
    const install = (args: string[] = [], more = {}) => m.installer(args, { ZENIUS_RELEASE_URL: release.url, ...more }, release.script);
    assert.equal(install().code, 0);
    const before = installed(m);
    const cuts = makeCuts(join(m.home, "cuts"));
    for (const [folder, next] of [["agents", ["an install", [], { NPM_FAIL: "1" }]], ["release", ["an uninstall", ["--uninstall"], {}]]] as const) {
      const path = join(m.home, ".zenius", folder);
      const cut = install([], { PATH: `${cuts.path}:${m.env.PATH}`, TMPDIR: m.home, ...cuts.env({ before: `mv ${path}.new ${path}` }) });
      assert.equal(cut.code, null, cut.out);
      assert.ok(cuts.wasCut(), "it came to that move");
      assert.ok(!existsSync(path) && existsSync(`${path}.old`), folder);
      const [what, args, more] = next;
      const result = install([...args], more);
      assert.equal(result.code, what === "an install" ? 1 : 0, `${what}: ${result.out}`);
      if (what === "an install") assert.deepEqual(installed(m).agents, before.agents, "npm failed, and the old agents are back");
      else assert.ok(!existsSync(join(m.profile, "chrome/JS/zenius.uc.js")), "the release that was put aside took zen(ius) out");
      assert.ok(!existsSync(`${path}.old`), folder);
    }
  });
});

describe("what zenius's own updates keep in ~/.zenius/update", () => {
  const read = (file: string) => Object.fromEntries(readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => [line.split("=", 1)[0], line.slice(line.indexOf("=") + 1)]));
  /** What an update has there for its install, and to go back. */
  const FOLDERS = ["prepared", "undo.new", "undo"];
  let runs = 0;
  /** One install on record, with what `put` leaves beside its job and its script: a case of tests/lib/update-runs.mjs. */
  function anUpdate(m: Machine, put: (run: Run) => void, of = version) {
    const at = join(m.home, ".zenius/update", `run-${(++runs).toString(16).padStart(8, "0")}`);
    put(makeRun(at, jobOf(of)));
    return at;
  }
  /** One of each case, and what it is on this machine. */
  const oneOfEach = (m: Machine, unmarked: boolean) =>
    RUNS.map((each) => {
      const at = anUpdate(m, each.put);
      return { at, what: each.what, is: unmarked ? each.unmarked : each.is, before: tree(at), elsewhere: elsewhere(at) };
    });
  /** What a link in it leads to, or one with its name. */
  const elsewhere = (at: string) => ["moved", "job", "journal", "result"].map((name) => tree(`${at}-${name}`));
  const isThere = (at: string) => lstatSync(at, { throwIfNoEntry: false }) !== undefined;
  /** What an install can write to: its job says which release it was, and no link has the place of a record. */
  const canSettle = (at: string) => readFileSync(join(at, "job"), "utf8") !== "" && !lstatSync(join(at, "journal"), { throwIfNoEntry: false })?.isSymbolicLink();
  /** One whose job can't be read loses its folders alone. */
  const withoutFolders = (before: Record<string, string>) => Object.fromEntries(Object.entries(before).filter(([path]) => !FOLDERS.includes(path.split("/")[0])));
  /** An install by hand settled it: its result says so, and its journal in the same words, and its folders are gone. */
  function assertSettled(at: string, of: string, end: Record<string, string>, what: string) {
    const said = { format: "1", run: basename(at), version: of, ...end, reason: "by-hand", end: "yes" };
    assert.deepEqual(read(join(at, "result")), said, what);
    const { pid, boot, step, ...journal } = read(join(at, "journal"));
    assert.deepEqual(journal, said, `${what}: its journal says it too`);
    assert.deepEqual(readdirSync(at).filter((name) => FOLDERS.includes(name) || name.endsWith(".new")), [], what);
    assert.equal(lstatSync(join(at, "result")).mode & 0o777, 0o600, what);
  }

  for (const unmarked of MAC ? [false] : [false, true]) {
    const where = unmarked ? "; this start of the computer can't be told from another one" : "";

    it(`an install by hand settles each one that was cut off halfway, and leaves any other as it is${where}`, () => {
      const m = machine();
      if (unmarked) hideMark(m);
      const all = oneOfEach(m, unmarked);
      const { put } = theRun("cut: its process is gone");
      const [older, newer] = [anUpdate(m, put, "0.0.1"), anUpdate(m, put, "99.0.0")];
      const result = m.installer();
      assert.equal(result.code, 0, result.out);
      for (const { at, what, is, before, elsewhere: led } of all) {
        if (is !== "cut") assert.deepEqual(tree(at), before, what);
        else if (canSettle(at)) assertSettled(at, version, { outcome: "installed" }, what);
        else assert.deepEqual(tree(at), withoutFolders(before), what);
        assert.deepEqual(elsewhere(at), led, what);
      }
      assertSettled(older, "0.0.1", { outcome: "unchanged", fault: "outside" }, "an older one");
      assertSettled(newer, "99.0.0", { outcome: "unchanged", fault: "outside" }, "a newer one");
    });

    it(`an uninstall takes each one away, but for one that may be at work, or whose records it can't read${where}`, () => {
      const m = machine();
      assert.equal(m.installer().code, 0);
      if (unmarked) hideMark(m);
      const all = oneOfEach(m, unmarked);
      const result = m.installer(["--uninstall"]);
      assert.equal(result.code, 0, result.out);
      for (const { at, what, is, before, elsewhere: led } of all) {
        assert.deepEqual(elsewhere(at), led, what);
        if (["none", "other", "open", "unread"].includes(is)) assert.deepEqual(tree(at), before, what);
        else if (is === "cut" && !what.includes("its records are empty")) assert.ok(!isThere(at), what);
        else if (is === "cut") assert.deepEqual(tree(at), withoutFolders(before), what);
        else assert.ok(!isThere(at), what);
      }
    });
  }

  it("cut off as it settles one, its journal says already that it's over, whatever is left of its copies", () => {
    const m = machine();
    const at = anUpdate(m, theRun("cut: its process is gone").put);
    const cuts = makeCuts(join(m.home, "cuts"));
    const cut = m.installer([], { PATH: `${cuts.path}:${m.env.PATH}`, TMPDIR: m.home, ...cuts.env({ before: `rm -rf ${at}/prepared *` }) });
    assert.equal(cut.code, null, cut.out);
    assert.ok(cuts.wasCut(), "it came to that");
    const { outcome, reason, end } = read(join(at, "journal"));
    assert.deepEqual([outcome, reason, end, existsSync(join(at, "undo")), existsSync(join(at, "result"))], ["installed", "by-hand", "yes", true, false]);
    const before = tree(at);
    assert.equal(m.installer().code, 0);
    assert.deepEqual(tree(at), before, "the next install has nothing to settle");
    assert.equal(m.installer(["--uninstall"]).code, 0);
    assert.ok(!isThere(at));
  });

  it("an uninstall takes the downloads and the clicks too, and the check's own file, but nothing that isn't certainly theirs", () => {
    const m = machine();
    assert.equal(m.installer().code, 0);
    const updates = join(m.home, ".zenius/update");
    const withMore = anUpdate(m, (r) => r.started(GONE).empty("log", "prepare.out", "journal.new", "result.new", "tried").result({ outcome: "installed" }).write("notes.txt", "someone's own"));
    /** A release that the updater downloaded, with its record. */
    const downloaded = (folder: string, more: string[] = []) => {
      mkdirSync(join(updates, folder));
      for (const file of ["install.sh", `zenius-${folder.split("-")[0]}.tar.gz`, "ready.json", ...more]) writeFileSync(join(updates, folder, file), "");
      writeFileSync(join(updates, `${folder}.json`), JSON.stringify({ folder }));
    };
    downloaded("0.4.0-0123abcd");
    downloaded("0.5.0-0123abcd", ["notes.txt"]);
    mkdirSync(join(updates, "0.6.0-0123abcd"));
    writeFileSync(join(updates, "0.6.0-0123abcd.json"), JSON.stringify({ folder: "another" }));
    writeFileSync(join(updates, "check.json"), "{}");
    writeFileSync(join(updates, "click-0123abcd.json"), JSON.stringify({ click: "click-0123abcd", version: "0.4.0", at: 1, reopen: true }));
    writeFileSync(join(updates, "click-ffffffff.json"), "someone's own");
    // Of an install that couldn't be started, and of one on a full disk, where the click's marker took that name.
    writeFileSync(join(updates, "failed-0123abcd.json"), JSON.stringify({ failed: "failed-0123abcd", version: "0.4.0", at: 1, reason: "not-started", error: "why" }));
    writeFileSync(join(updates, "failed-11111111.json"), JSON.stringify({ click: "click-11111111", version: "0.4.0", at: 1, reopen: true }));
    writeFileSync(join(updates, "failed-22222222.json"), JSON.stringify({ failed: "failed-0123abcd", version: "0.4.0", at: 1, reason: "not-started", error: "why" }));
    writeFileSync(join(updates, "failed-ffffffff.json"), "someone's own");
    writeFileSync(join(updates, "prompted.json"), "{}");

    const result = m.installer(["--uninstall"]);
    assert.equal(result.code, 0, result.out);
    const left = ["0.5.0-0123abcd", "0.5.0-0123abcd.json", "0.6.0-0123abcd", "0.6.0-0123abcd.json", "click-ffffffff.json", "failed-22222222.json", "failed-ffffffff.json", "prompted.json", basename(withMore)];
    assert.deepEqual(readdirSync(updates).sort(), left.sort());
    assert.deepEqual(readdirSync(join(updates, "0.5.0-0123abcd")), ["notes.txt"]);
    assert.deepEqual(readdirSync(withMore), ["notes.txt"]);
  });
});
