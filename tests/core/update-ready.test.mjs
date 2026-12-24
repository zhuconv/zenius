// How a new x.y is made ready before zenius offers it
// (modules/updateready.sys.mjs): both of the release's files are on disk,
// exactly as GitHub describes them, and it's known whether this computer can
// install them with a click. Anything that isn't right means no offer, and
// nothing of a release runs here. GitHub is the tests' own, and so are the
// releases, which install nothing (tests/fixtures/releases.mjs).
import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { gzipSync } from "node:zlib";

import { filePath, keptPath, LATEST_PATH, release, releaseFiles, send, sha256, tagPath } from "../fixtures/releases.mjs";
import { BOOT, jobOf, makeRun, THERE } from "../lib/update-runs.mjs";
import {
  asked,
  badge,
  CHECK,
  chrome,
  CLICK,
  COMMAND,
  DAY,
  endProgram,
  freshGitHub,
  h,
  handNode,
  inUnit,
  inZen,
  KDE_SERVICE,
  kept,
  knowing,
  look,
  mock,
  namesOf,
  newHome,
  nodeFolder,
  NOTHING,
  paths,
  popup,
  QUIET,
  requestsDuring,
  row,
  runs,
  scratch,
  script,
  start,
  startUpdates,
  stopUpdates,
  systemctl,
  T0,
  unmark,
} from "./update-lib.mjs";

const INSTALLER = "install.sh";
const PACKAGE = "zenius-0.4.0.tar.gz";
const mode = path => statSync(path).mode & 0o777;
/** A release's folder, and its record beside it, by the version and the part of the name that's new each time. */
const FOLDER = /^(\d+\.\d+\.\d+)-[0-9a-f]{8}(\.json)?$/;
/** What's in a home's update folder besides the check's own file, with the new part of a release's names left out. */
const inUpdate = home =>
  readdirSync(join(home, "update"))
    .filter(name => name !== "check.json")
    .map(name => name.replace(FOLDER, "$1$2"))
    .sort();
/** The paths of a version's folders in there. */
const foldersOf = (home, version) =>
  readdirSync(join(home, "update"))
    .filter(name => FOLDER.exec(name)?.[1] === version && !name.endsWith(".json"))
    .map(name => join(home, "update", name));
/** All that's at a path and below it as it is, links not followed: kinds, modes, times, and bytes or a link's target. Null when nothing is. */
function picture(path) {
  const all = {};
  const add = (at, name) => {
    const { mode, mtimeMs } = lstatSync(at);
    const link = (mode & 0o170000) === 0o120000;
    const folder = (mode & 0o170000) === 0o040000;
    all[name] = [mode.toString(8), mtimeMs, link ? readlinkSync(at) : folder ? "" : sha256(readFileSync(at))];
    for (const child of folder ? readdirSync(at) : []) {
      add(join(at, child), `${name}/${child}`);
    }
  };
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    return null;
  }
  add(path, "");
  return all;
}

before(startUpdates);
beforeEach(freshGitHub);
after(stopUpdates);

test("a new x.y is offered once both its files are on disk, byte for byte and private, and nothing of it has run", async () => {
  const home = newHome();
  assert.deepEqual(await start({ home }), badge("0.4.0"));
  const [folder] = foldersOf(home, "0.4.0");
  assert.deepEqual(readdirSync(join(home, "update")).sort(), [basename(folder), `${basename(folder)}.json`, "check.json"]);
  // One that had run would have left a file beside itself.
  assert.deepEqual(readdirSync(folder).sort(), [INSTALLER, "ready.json", PACKAGE]);
  const told = {};
  for (const [name, bytes] of Object.entries(mock.filesOf("0.4.0"))) {
    assert.ok(readFileSync(join(folder, name)).equals(bytes), name);
    told[name] = { name, size: bytes.length, sha256: sha256(bytes) };
  }
  const { at, ...ready } = JSON.parse(readFileSync(join(folder, "ready.json"), "utf8"));
  assert.ok(at >= T0 && at <= Date.now(), String(at));
  assert.deepEqual(ready, { version: "0.4.0", installer: told[INSTALLER], package: told[PACKAGE], job: 1, sandboxNode: 24 });
  assert.deepEqual(JSON.parse(readFileSync(`${folder}.json`, "utf8")), { folder: basename(folder) }, "the updater's record that it made the folder");
  // Not by the umask, which leaves others in here.
  assert.equal(mode(folder), 0o700);
  for (const path of [`${folder}.json`, ...readdirSync(folder).map(name => join(folder, name))]) {
    assert.equal(mode(path), 0o600, path);
  }
});

/** GitHub's answer for v0.4.0, with these fields of it changed. */
const tagged = changes => () => (mock.tag = mock.released("0.4.0", changes));
/** The same, with these fields of one file's entry changed; null takes the entry out. */
const listed = (name, changes) => () => {
  const answer = mock.released("0.4.0");
  mock.tag = { ...answer, assets: answer.assets.flatMap(a => (a.name !== name ? [a] : changes ? [{ ...a, ...changes }] : [])) };
};
/** One file's address, or the host that keeps it, answers this way, and the other file's as usual. */
const answers = (host, name, answer) => () => {
  mock[host] = (req, res) => {
    const its = req.url.includes(`/${name}`);
    if (its) {
      answer(res);
    }
    return its;
  };
};
const status = code => res => res.writeHead(code).end();
/** The right bytes, but not as an answer that holds the file: only the status tells. */
const statusWith = (code, name) => res => res.writeHead(code).end(mock.filesOf("0.4.0")[name]);
const redirect = to => res => res.writeHead(302, { location: to() }).end();
const keeps = (name, change) => answers("kept", name, res => res.writeHead(200).end(change(Buffer.from(mock.filesOf("0.4.0")[name]))));
const flipped = bytes => {
  bytes[bytes.length >> 1] ^= 1;
  return bytes;
};
/** The release's files are made this way, and GitHub describes them truly. */
const made = changes => () => mock.files.set("0.4.0", releaseFiles("0.4.0", changes));

/** Another package of 0.4.0 comes in place of the release's own: as valid, and as long. */
const swapped = () => {
  const of = text => releaseFiles("0.4.0", { inside: { "README.md": text }, level: 0 });
  const [own, other] = [of("its own\n"), of("another\n")];
  assert.equal(other[PACKAGE].length, own[PACKAGE].length);
  assert.ok(!other[PACKAGE].equals(own[PACKAGE]));
  mock.files.set("0.4.0", own);
  keeps(PACKAGE, () => other[PACKAGE])();
};
/** A byte of its first line, which zenius doesn't read. */
const firstLine = bytes => {
  bytes[bytes.indexOf("\n") - 1] ^= 1;
  return bytes;
};
const NOT_PUBLISHED = /it's no published release with the tag v0\.4\.0$/;
const not = name => new RegExp(`v0\\.4\\.0 has no ${name.replaceAll(".", "\\.")} with a SHA-256$`);
const sum = name => new RegExp(`v0\\.4\\.0's ${name.replaceAll(".", "\\.")} doesn't have the SHA-256 that GitHub gives$`);
const OTHERS = /v0\.4\.0's install\.sh is for another version or package$/;

// Each with how many requests it takes to see it (2 for GitHub's answers, then
// 2 for each file, at its address and at the host that keeps it), and what the
// log says, so that it's refused by the check it's here for.
const BAD = {
  "no such tag": [2, /HTTP 404$/, () => (mock.tag = (_req, res) => send(res, 404, "{}"))],
  "an answer that isn't JSON": [2, /JSON\.parse: /, () => (mock.tag = "<!doctype html>")],
  "a draft": [2, NOT_PUBLISHED, tagged({ draft: true })],
  "a prerelease": [2, NOT_PUBLISHED, tagged({ prerelease: true })],
  "no word on whether it's a draft": [2, NOT_PUBLISHED, tagged({ draft: undefined })],
  "another tag": [2, NOT_PUBLISHED, tagged({ tag_name: "v0.4.1" })],
  "no files": [2, not(INSTALLER), tagged({ assets: [] })],
  "a list of files that isn't one": [2, not(INSTALLER), tagged({ assets: { 0: "install.sh" } })],
  "no install.sh": [2, not(INSTALLER), listed(INSTALLER, null)],
  "no package": [2, not(PACKAGE), listed(PACKAGE, null)],
  "the package under another name": [2, not(PACKAGE), listed(PACKAGE, { name: "zenius.tar.gz" })],
  "two files of one name": [2, not(INSTALLER), () => (mock.tag = { ...mock.released("0.4.0"), assets: [...mock.released("0.4.0").assets, mock.released("0.4.0").assets[0]] })],
  "a file that's still being uploaded": [2, not(PACKAGE), listed(PACKAGE, { state: "new" })],
  "a file at another address": [2, not(PACKAGE), listed(PACKAGE, { browser_download_url: "http://192.0.2.1/zenius-0.4.0.tar.gz" })],
  "no digest": [2, not(INSTALLER), listed(INSTALLER, { digest: null })],
  "a digest of another kind": [2, not(PACKAGE), listed(PACKAGE, { digest: `sha512:${"0".repeat(128)}` })],
  "a digest with more after it": [2, not(PACKAGE), listed(PACKAGE, { digest: `sha256:${"0".repeat(64)}\n` })],
  "a file of no bytes": [2, /zenius-0\.4\.0\.tar\.gz can't have 0 bytes$/, listed(PACKAGE, { size: 0 })],
  "a size that isn't a number": [2, /zenius-0\.4\.0\.tar\.gz can't have 400 bytes$/, listed(PACKAGE, { size: "400" })],
  "a file over 64 MiB": [2, /zenius-0\.4\.0\.tar\.gz can't have 67108865 bytes$/, listed(PACKAGE, { size: 64 * 1024 * 1024 + 1 })],

  "install.sh isn't there": [3, /install\.sh: HTTP 404$/, answers("file", INSTALLER, statusWith(404, INSTALLER))],
  "the package isn't there": [5, /tar\.gz: HTTP 404$/, answers("file", PACKAGE, statusWith(404, PACKAGE))],
  "a redirect to another host": [5, /a redirect to http:\/\/192\.0\.2\.1, which/, answers("file", PACKAGE, redirect(() => `http://192.0.2.1${keptPath("0.4.0", PACKAGE)}`))],
  "a redirect to GitHub's own address": [5, /a redirect to http:\/\/127\.0\.0\.1:\d+, which/, answers("file", PACKAGE, redirect(() => `${mock.base}${keptPath("0.4.0", PACKAGE)}`))],
  "a redirect to another port of the host that keeps files": [5, /a redirect to http:\/\/localhost:1, which/, answers("file", PACKAGE, redirect(() => `http://localhost:1${keptPath("0.4.0", PACKAGE)}`))],
  "a redirect to a file on this computer": [5, /a redirect to null, which/, answers("file", PACKAGE, redirect(() => "file:///etc/hosts"))],
  "a redirect to nowhere": [5, /a redirect to http:\/\/127\.0\.0\.1:\d+, which/, answers("file", PACKAGE, status(302))],
  "a second redirect": [6, /NetworkError/, answers("kept", PACKAGE, redirect(() => `${mock.keeper}/again`))],
  "the host that keeps files refuses": [6, /tar\.gz: HTTP 403$/, answers("kept", PACKAGE, statusWith(403, PACKAGE))],
  "part of a file": [6, /tar\.gz: HTTP 206$/, answers("kept", PACKAGE, statusWith(206, PACKAGE))],

  "a byte of install.sh changed that zenius doesn't read": [6, sum(INSTALLER), keeps(INSTALLER, firstLine)],
  "a byte of install.sh changed that zenius reads": [6, sum(INSTALLER), keeps(INSTALLER, flipped)],
  "another package, valid and as long": [6, sum(PACKAGE), swapped],
  "the package with a byte changed": [6, sum(PACKAGE), keeps(PACKAGE, flipped)],
  "a digest of other bytes": [6, sum(PACKAGE), listed(PACKAGE, { digest: `sha256:${"0".repeat(64)}` })],
  "install.sh a byte short": [4, /install\.sh has \d+ bytes, not the \d+ its release says$/, keeps(INSTALLER, bytes => bytes.subarray(0, -1))],
  "the package a byte short": [6, /tar\.gz has \d+ bytes, not the \d+ its release says$/, keeps(PACKAGE, bytes => bytes.subarray(0, -1))],
  "the package a byte longer": [6, /the answer is over \d+ bytes$/, keeps(PACKAGE, bytes => Buffer.concat([bytes, Buffer.from("\n")]))],
  // Gecko says either that the answer broke off or that it's over.
  "the package stops halfway": [6, /./, answers("kept", PACKAGE, res => res.writeHead(200).write(mock.filesOf("0.4.0")[PACKAGE].subarray(0, 100), () => res.destroy()))],

  "install.sh installs another version": [6, OTHERS, made({ installer: text => text.replace("VERSION='0.4.0'", "VERSION='0.4.1'") })],
  "install.sh names two versions": [6, OTHERS, made({ installer: text => text.replace("VERSION='0.4.0'", "VERSION='0.4.0'\nVERSION='0.4.1'") })],
  "install.sh takes another package": [6, OTHERS, made({ installer: text => text.replace(/^SHA256='.*'$/m, `SHA256='${"0".repeat(64)}'`) })],
  "the package holds another version": [6, /package holds another version$/, made({ inside: { RELEASE: "version=0.4.1\ncommit=0123456\n" } })],
  "the package doesn't say its version": [6, /package holds another version$/, made({ inside: { RELEASE: null } })],
  "a package that isn't gzip": [6, /the package isn't gzip/, made({ pkg: Buffer.from("not a package") })],
  "a package with something else in the gzip": [6, /the package isn't a tar/, made({ pkg: gzipSync(Buffer.alloc(2048, "x")) })],
};

test("a release that isn't exactly as GitHub describes it, or not zenius's own, is never offered, and nothing of it stays", async t => {
  const refusals = () => h.instanceLog(/update check: no answer this time: /);
  for (const [name, [requests, why, spoil]] of Object.entries(BAD)) {
    await t.test(name, async () => {
      spoil();
      const home = newHome();
      const before = refusals().length;
      const opened = await requestsDuring(async () => assert.deepEqual(await start({ home }), NOTHING));
      assert.deepEqual(kept(home), { attemptedAt: T0, ran: "0.3.0", ...QUIET }, "it isn't the known version");
      assert.deepEqual(inUpdate(home), [], "nothing of it is on disk");
      const said = refusals().slice(before);
      assert.equal(said.length, 1);
      assert.match(said[0], why, "what refused it");
      const usual = [LATEST_PATH, tagPath("0.4.0"), ...[INSTALLER, PACKAGE].flatMap(file => [filePath("0.4.0", file), keptPath("0.4.0", file)])];
      assert.deepEqual(paths(), usual.slice(0, requests), "how far it went");
      const strange = opened.filter(url => ![mock.base, mock.keeper].includes(new URL(url).origin));
      assert.deepEqual(strange, [], "nothing else was asked, on this computer or elsewhere");
    });
  }
});

test("a release that couldn't be made ready is tried again a day later, and not before", async () => {
  mock.tag = (_req, res) => send(res, 500, "{}");
  assert.deepEqual(await start({ home: newHome() }), NOTHING);
  mock.tag = null;
  assert.deepEqual(await look(T0 + DAY - 1), NOTHING);
  assert.equal(asked(), 1);
  assert.deepEqual(await look(T0 + DAY), badge("0.4.0"));
});

test("a release that's on disk isn't downloaded again, unless a byte of it changed or GitHub describes other files", async () => {
  const home = await knowing("0.4.0", T0);
  let [folder] = foldersOf(home, "0.4.0");
  let day = 0;
  /** How many requests another day's check makes. The release is whole after it, in `folder`: a download gets a new one. */
  const requests = async () => {
    mock.requests.length = 0;
    const before = foldersOf(home, "0.4.0");
    assert.deepEqual(await look(T0 + ++day * DAY), badge("0.4.0"));
    [folder] = [...foldersOf(home, "0.4.0").filter(each => !before.includes(each)), folder];
    for (const [name, bytes] of Object.entries(mock.filesOf("0.4.0"))) {
      assert.ok(readFileSync(join(folder, name)).equals(bytes), name);
    }
    return mock.requests.length;
  };
  assert.equal(await requests(), 2);
  const spoiled = [];
  const spoil = act => {
    act(folder);
    spoiled.push([folder, picture(folder)]);
  };
  spoil(folder => appendFileSync(join(folder, PACKAGE), "\n"));
  assert.equal(await requests(), 6, "the package has a byte more");
  spoil(folder => rmSync(join(folder, INSTALLER)));
  assert.equal(await requests(), 6, "install.sh is gone");
  const replaced = folder;
  mock.files.set("0.4.0", releaseFiles("0.4.0", { inside: { "README.md": "published again\n" } }));
  assert.equal(await requests(), 6, "the release has other files now");
  assert.deepEqual([replaced, `${replaced}.json`].map(existsSync), [false, false], "the files it had before are the updater's own, and go");
  assert.equal(await requests(), 2);
  assert.deepEqual(spoiled.map(([folder]) => [folder, picture(folder)]), spoiled, "what was changed stays as it is");
});

test("a start offers only a release whose files are still on disk, byte for byte; else the next check gets them again, in a new folder", async () => {
  const spoiled = {
    "a byte of the package changed": folder => writeFileSync(join(folder, PACKAGE), flipped(readFileSync(join(folder, PACKAGE)))),
    "install.sh is gone": folder => rmSync(join(folder, INSTALLER)),
    "ready.json is gone": folder => rmSync(join(folder, "ready.json")),
    "ready.json is cut short": folder => writeFileSync(join(folder, "ready.json"), "{"),
    "ready.json is another version's": folder => writeFileSync(join(folder, "ready.json"), readFileSync(join(folder, "ready.json"), "utf8").replace('"version":"0.4.0"', '"version":"0.5.0"')),
  };
  for (const [name, spoil] of Object.entries(spoiled)) {
    const home = await knowing("0.4.0", T0);
    const [folder] = foldersOf(home, "0.4.0");
    assert.deepEqual(await start({ home, at: T0 + 1 }), badge("0.4.0"), `${name}: before`);
    spoil(folder);
    const before = picture(folder);
    assert.deepEqual(await start({ home, at: T0 + 2 }), NOTHING, name);
    assert.deepEqual(paths(), [], `${name}: within the day nothing is asked`);
    assert.deepEqual(await look(T0 + DAY), badge("0.4.0"), `${name}: a day later`);
    assert.equal(foldersOf(home, "0.4.0").length, 2, `${name}: from a new folder`);
    assert.deepEqual(picture(folder), before, `${name}: the old one is as it was`);
  }
});

test("a download that Zen's end cuts off stays as it is, and the next day's is offered, from a new folder", async t => {
  const home = newHome();
  // Zen ends here before it writes the package's bytes.
  await chrome(
    `const io = Cu.getGlobalForObject(UR.ReadyRelease).IOUtils;
     const write = io.write;
     P.__stalled = false;
     P.__unstall = () => (io.write = write);
     io.write = (path, bytes, ...rest) => {
       if (!path.endsWith(".tar.gz") || !bytes.length) return write(path, bytes, ...rest);
       P.__stalled = true;
       return new Promise(() => {});
     };
     P.__check?.stop();
     P.uninstall();
     P.__check = new UC.UpdateCheck({ home: arg.home, running: "0.3.0" });
     Object.assign(P.__check, { firstMs: 0, now: () => arg.at });
     P.__check.start();
     return true;`,
    { home, at: T0 }
  );
  t.after(() => chrome(`P.__unstall();`));
  await h.until(() => chrome(`return P.__stalled;`), 20000);
  await chrome(`P.__unstall();`);
  const [folder] = foldersOf(home, "0.4.0");
  assert.deepEqual(readdirSync(folder).sort(), [INSTALLER, PACKAGE], "install.sh is there, the package has no bytes yet, and there's no ready.json");
  const before = picture(folder);
  assert.deepEqual(await start({ home, at: T0 + 1 }), NOTHING, "Zen's next start");
  assert.deepEqual(await look(T0 + DAY), badge("0.4.0"));
  assert.equal(foldersOf(home, "0.4.0").length, 2);
  assert.deepEqual(picture(folder), before);
});

test("three downloads of a release that something here spoiled, and there's no fourth; a newer release is downloaded as usual", async () => {
  const home = await knowing("0.4.0", T0);
  const spoiled = [];
  for (let day = 1; day <= 3; day++) {
    const [folder] = foldersOf(home, "0.4.0").filter(each => !spoiled.includes(each));
    rmSync(join(folder, INSTALLER));
    // Unlike the others, one that isn't on record: its name counts.
    if (day === 2) {
      rmSync(`${folder}.json`);
    }
    spoiled.push(folder);
    mock.requests.length = 0;
    const last = day === 3;
    assert.deepEqual(await start({ home, at: T0 + day * DAY }), last ? NOTHING : badge("0.4.0"), `day ${day}`);
    assert.deepEqual(paths().length, last ? 2 : 6, `day ${day}`);
  }
  assert.match(h.instanceLog(/no answer this time/).at(-1), /v0\.4\.0 isn't downloaded again, since 3 downloads of it that aren't whole are on disk$/);
  mock.answer = release("0.5.0");
  assert.deepEqual(await look(T0 + 4 * DAY), badge("0.5.0"));
  assert.deepEqual(foldersOf(home, "0.4.0").sort(), spoiled.sort(), "and they stay");
});

test("a release's files stay until a newer one is ready, and go once none is newer", async () => {
  const home = await knowing("0.4.0", T0 - DAY);
  mock.answer = release("0.5.0");
  mock.tag = (_req, res) => send(res, 404, "{}");
  assert.deepEqual(await start({ home }), badge("0.4.0"));
  assert.deepEqual(inUpdate(home), ["0.4.0", "0.4.0.json"]);
  mock.tag = null;
  assert.deepEqual(await look(T0 + DAY), badge("0.5.0"));
  assert.deepEqual(inUpdate(home), ["0.5.0", "0.5.0.json"]);
  mock.answer = release("0.3.1");
  assert.deepEqual(await look(T0 + 2 * DAY), NOTHING);
  assert.deepEqual(inUpdate(home), []);
});

test("only what's certainly the updater's own goes: a folder on its record, with a whole release and nothing else in it", async () => {
  const home = await knowing("0.4.0", T0);
  const update = join(home, "update");
  const elsewhere = join(home, "elsewhere");
  mkdirSync(elsewhere);
  const [own] = foldersOf(home, "0.4.0");
  let made = 0;
  const nextName = () => `0.4.0-0000000${(++made).toString(16)}`;
  const recorded = (name, text = JSON.stringify({ folder: name })) => writeFileSync(join(update, `${name}.json`), text, { mode: 0o600 });
  /** One more folder like the updater's: whole, on record unless `record` says otherwise, and with `change` made to it. */
  const like = (change = () => {}, record = recorded) => {
    const name = nextName();
    cpSync(own, join(update, name), { recursive: true });
    record(name);
    change(join(update, name));
    return [name, `${name}.json`];
  };
  /** An entry of this name, with no part of the updater's in it. */
  const other = (name, put) => {
    put(join(update, name));
    return [name];
  };
  const linked = path => {
    const to = join(elsewhere, basename(path));
    renameSync(path, to);
    symlinkSync(to, path);
  };
  const goes = { "the release before": [basename(own), `${basename(own)}.json`], "another like it": like() };
  const stays = {
    "one that isn't on record": like(undefined, () => {}),
    "one whose record is of another folder": like(undefined, name => recorded(name, JSON.stringify({ folder: "0.4.0-ffffffff" }))),
    "one whose record is cut short": like(undefined, name => recorded(name, "{")),
    "one whose record is a link": like(folder => linked(`${folder}.json`)),
    "one with something else in it": like(folder => writeFileSync(join(folder, "notes.txt"), "the user's own")),
    "one with a file that a write left behind": like(folder => writeFileSync(join(folder, `${PACKAGE}.abcd1234.tmp`), "part")),
    "one that was cut off before ready.json": like(folder => rmSync(join(folder, "ready.json"))),
    "one with a byte of install.sh changed": like(folder => writeFileSync(join(folder, INSTALLER), flipped(readFileSync(join(folder, INSTALLER))))),
    "one whose ready.json is another version's": like(folder => writeFileSync(join(folder, "ready.json"), readFileSync(join(folder, "ready.json"), "utf8").replace('"version":"0.4.0"', '"version":"0.3.9"'))),
    "one with a link in place of the package": like(folder => linked(join(folder, PACKAGE))),
    "one that's a link itself": like(linked),
    "one that's empty": like(folder => (rmSync(folder, { recursive: true }), mkdirSync(folder, { mode: 0o755 }))),
    "a file with such a folder's name": like(folder => (rmSync(folder, { recursive: true }), writeFileSync(folder, "a file"))),
    "a name that's almost one": other("0.4.0-1234567", path => cpSync(own, path, { recursive: true })),
    "a version's folder with an install.sh": other("0.4.0", path => (mkdirSync(path, { mode: 0o755 }), writeFileSync(join(path, INSTALLER), "someone's own", { mode: 0o644 }))),
    "a version's folder that's empty": other("0.3.9", path => mkdirSync(path)),
    "a file named like a version": other("0.3.8", path => writeFileSync(path, "a file")),
    "a list of folders that the updater never wrote": other("folders.json", path => writeFileSync(path, JSON.stringify([basename(own)]))),
    "another folder": other("run-1", path => mkdirSync(path)),
  };
  const now = names => names.map(name => picture(join(update, name)));
  const before = Object.fromEntries(Object.entries(stays).map(([what, names]) => [what, now(names)]));
  const outside = picture(elsewhere);
  mock.answer = release("0.5.0");
  assert.deepEqual(await look(T0 + DAY), badge("0.5.0"));
  for (const [what, names] of Object.entries(goes)) {
    assert.deepEqual(now(names), [null, null], `${what} goes`);
  }
  for (const [what, names] of Object.entries(stays)) {
    assert.deepEqual(now(names), before[what], `${what} stays as it is`);
  }
  assert.deepEqual(picture(elsewhere), outside, "and so does what the links lead to");
});

test("while an install may still need a release, none goes", async () => {
  const home = await knowing("0.4.0", T0);
  const { at, run } = makeRun(join(home, "update", "run-0123abcd"), jobOf("0.4.0")).started(THERE);
  mock.answer = release("0.5.0");
  assert.deepEqual(await look(T0 + DAY), badge("0.5.0"));
  assert.deepEqual(inUpdate(home), ["0.4.0", "0.4.0.json", "0.5.0", "0.5.0.json", run]);
  rmSync(at, { recursive: true });
  assert.deepEqual(await look(T0 + 2 * DAY), badge("0.5.0"));
  assert.deepEqual(inUpdate(home), ["0.5.0", "0.5.0.json"]);
});

test("of two whole downloads of one version the newest counts, with a record or without; it alone stays", async () => {
  const home = await knowing("0.4.0", T0);
  const [older] = foldersOf(home, "0.4.0");
  // The clock was ahead when that one came.
  const ready = JSON.parse(readFileSync(join(older, "ready.json"), "utf8"));
  writeFileSync(join(older, "ready.json"), JSON.stringify({ ...ready, at: T0 + 365 * DAY }));
  // Published again, and Zen ended before the older one was removed.
  const { at } = makeRun(join(home, "update", "run-0123abcd"), jobOf("0.4.0")).started(THERE);
  mock.files.set("0.4.0", releaseFiles("0.4.0", { inside: { "README.md": "published again\n" } }));
  assert.deepEqual(await look(T0 + DAY), badge("0.4.0"));
  const [newer] = foldersOf(home, "0.4.0").filter(folder => folder !== older);
  const found = () => chrome(`return (await new UR.ReadyRelease(arg).files("0.4.0"))?.folder;`, home);
  assert.equal(await found(), newer);
  rmSync(`${newer}.json`);
  assert.equal(await found(), newer, "without its record");
  rmSync(at, { recursive: true });
  assert.deepEqual(await look(T0 + 2 * DAY), badge("0.4.0"));
  assert.deepEqual(foldersOf(home, "0.4.0"), [newer]);
});

test("a download whose time was damaged isn't a whole one, though its files are intact: it stays as it is, and the release published again is offered", async t => {
  const damage = { "no time": undefined, "null": null, "a time that's text": String(T0), "a time that isn't whole": T0 + 0.5 };
  for (const [what, at] of Object.entries(damage)) {
    await t.test(what, async () => {
      const home = await knowing("0.4.0", T0);
      const [damaged] = foldersOf(home, "0.4.0");
      const its = join(damaged, "ready.json");
      writeFileSync(its, JSON.stringify({ ...JSON.parse(readFileSync(its, "utf8")), at }));
      const now = () => [damaged, `${damaged}.json`].map(picture);
      const before = now();
      assert.deepEqual(await start({ home, at: T0 + 1 }), NOTHING, "it's never offered itself");
      mock.files.set("0.4.0", releaseFiles("0.4.0", { inside: { "README.md": "published again\n" } }));
      assert.deepEqual(await look(T0 + DAY), badge("0.4.0"));
      const [again, ...more] = foldersOf(home, "0.4.0").filter(folder => folder !== damaged);
      assert.deepEqual(more, []);
      for (const [name, bytes] of Object.entries(mock.filesOf("0.4.0"))) {
        assert.ok(readFileSync(join(again, name)).equals(bytes), name);
      }
      const time = JSON.parse(readFileSync(join(again, "ready.json"), "utf8")).at;
      assert.ok(Number.isSafeInteger(time) && time >= T0 && time <= Date.now(), String(time));
      mock.requests.length = 0;
      assert.deepEqual(await start({ home, at: T0 + 2 * DAY }), badge("0.4.0"), "Zen's next start, a day later");
      assert.equal(mock.requests.length, 2, "it isn't downloaded again");
      assert.deepEqual(foldersOf(home, "0.4.0").sort(), [damaged, again].sort());
      assert.deepEqual(now(), before, "the damaged one is as it was");
    });
  }
});

/** A home where the next download, a day after T0, goes to the folder of this name. */
async function nextDownloadIn(name) {
  const home = newHome({ attemptedAt: T0, ...QUIET });
  assert.deepEqual(await start({ home, at: T0 + 1 }), NOTHING);
  await chrome(`const usual = P.__check.release.newFolder; P.__check.release.newFolder = version => (version === "0.4.0" ? arg : usual(version));`, name);
  return home;
}
const taken = {
  "a file": path => writeFileSync(path, "someone's own", { mode: 0o644 }),
  "a folder": path => (mkdirSync(path, { mode: 0o755 }), writeFileSync(join(path, INSTALLER), "someone's own", { mode: 0o644 })),
  "a link to a file": path => symlinkSync(join(scratch, "someone's file"), path),
  "a link to nothing": path => symlinkSync(join(scratch, "nothing"), path),
};

test("a folder's name that's taken stays with whoever took it: that download is given up, and the next day's has a name of its own", async t => {
  writeFileSync(join(scratch, "someone's file"), "someone's own", { mode: 0o644 });
  const refusals = () => h.instanceLog(/update check: no answer this time/).length;
  for (const [what, take] of Object.entries(taken)) {
    await t.test(what, async () => {
      const home = await nextDownloadIn("0.4.0-00000000");
      const path = join(home, "update", "0.4.0-00000000");
      take(path);
      const before = [picture(path), picture(join(scratch, "someone's file"))];
      const refused = refusals();
      assert.deepEqual(await look(T0 + DAY), NOTHING);
      assert.equal(paths().length, 6, "it got as far as the folder");
      assert.equal(refusals(), refused + 1);
      assert.deepEqual([picture(path), picture(join(scratch, "someone's file"))], before);
      assert.deepEqual([`${path}.json`, join(scratch, "nothing")].map(existsSync), [false, false], "and nothing else is left");
      assert.deepEqual(await start({ home, at: T0 + 2 * DAY }), badge("0.4.0"));
      assert.deepEqual([picture(path), picture(join(scratch, "someone's file"))], before);
    });
  }
});

test("a record's name that's taken stays with whoever took it: the release is offered all the same, found by what's in its folder, and nothing removes that", async t => {
  writeFileSync(join(scratch, "someone's file"), "someone's own", { mode: 0o644 });
  for (const [what, take] of Object.entries(taken)) {
    await t.test(what, async () => {
      const home = await nextDownloadIn("0.4.0-00000000");
      const folder = join(home, "update", "0.4.0-00000000");
      take(`${folder}.json`);
      const before = [picture(`${folder}.json`), picture(join(scratch, "someone's file"))];
      const asBefore = () => {
        assert.deepEqual([picture(`${folder}.json`), picture(join(scratch, "someone's file"))], before);
        assert.equal(existsSync(join(scratch, "nothing")), false);
      };
      assert.deepEqual(await look(T0 + DAY), badge("0.4.0"));
      assert.match(h.instanceLog(/goes without a record/).at(-1), /update: 0\.4\.0-00000000 goes without a record: /);
      asBefore();
      mock.requests.length = 0;
      assert.deepEqual(await look(T0 + 2 * DAY), badge("0.4.0"));
      assert.equal(mock.requests.length, 2, "it isn't downloaded again");
      mock.answer = release("0.5.0");
      assert.deepEqual(await look(T0 + 3 * DAY), badge("0.5.0"));
      assert.equal(existsSync(folder), true, "a newer release doesn't remove it either");
      assert.deepEqual(readdirSync(folder).sort(), [INSTALLER, "ready.json", PACKAGE]);
      asBefore();
    });
  }
});

test("a file's name that's taken in the new folder stays with whoever took it, and only what the updater made there goes", async t => {
  const home = await nextDownloadIn("0.4.0-00000000");
  const folder = join(home, "update", "0.4.0-00000000");
  const file = join(folder, INSTALLER);
  // Someone's file comes into the folder just as that's made.
  await chrome(
    `const io = Cu.getGlobalForObject(UR.ReadyRelease).IOUtils;
     const makeDirectory = io.makeDirectory;
     P.__usual = () => (io.makeDirectory = makeDirectory);
     io.makeDirectory = async (path, ...rest) => {
       await makeDirectory(path, ...rest);
       if (path === arg.folder) {
         await IOUtils.writeUTF8(arg.file, "someone's own");
         await IOUtils.setPermissions(arg.file, 0o644, false);
       }
     };`,
    { folder, file }
  );
  t.after(() => chrome(`P.__usual();`));
  assert.deepEqual(await look(T0 + DAY), NOTHING);
  await chrome(`P.__usual();`);
  assert.equal(readFileSync(file, "utf8"), "someone's own");
  assert.equal(mode(file), 0o644);
  assert.deepEqual(inUpdate(home), ["0.4.0"], "with no record left");
  assert.deepEqual(readdirSync(folder), [INSTALLER]);
  assert.match(h.instanceLog(/no answer this time/).at(-1), /install\.sh/);
});

test("the check turned off while a file downloads ends the download, and nothing of it stays", async () => {
  let closed = false;
  mock.kept = (req, res) => {
    if (!req.url.includes(PACKAGE)) {
      return false;
    }
    res.on("close", () => (closed = true));
    res.writeHead(200);
    return res.write("x");
  };
  const home = newHome();
  const started = start({ home });
  await h.until(() => paths().includes(keptPath("0.4.0", PACKAGE)));
  await h.chrome(`Services.prefs.setBoolPref(arg, false);`, CHECK);
  assert.deepEqual(await started, NOTHING);
  await h.until(() => closed);
  assert.deepEqual(inUpdate(home), []);
});

test("a file that stops halfway, on a connection that stays open, is given up at the limit for a file", async () => {
  let closed = 0;
  mock.kept = (req, res) => {
    if (!req.url.includes(PACKAGE)) {
      return false;
    }
    res.on("close", () => closed++);
    res.writeHead(200).write(mock.filesOf("0.4.0")[PACKAGE].subarray(0, 100));
    return true;
  };
  const home = newHome();
  assert.deepEqual(await start({ home, files: { fileTimeoutMs: 2000 } }), NOTHING);
  assert.match(h.instanceLog(/no answer this time/).at(-1), /The operation was aborted/);
  assert.deepEqual(inUpdate(home), []);
  // A busy computer may have been too slow for the last of them.
  assert.ok(mock.requests.length <= 6, `${mock.requests.length} requests`);
  await h.until(() => closed === paths().filter(path => path === keptPath("0.4.0", PACKAGE)).length, 20000);
});

test("a click needs the Node and npm that the last install recorded; without them the offer is the command", async t => {
  const ready = async home => (await chrome(`return new UR.ReadyRelease(arg).tools();`, home)) ?? null;
  const linked = target => {
    const home = newHome(null);
    mkdirSync(join(home, "agents"));
    symlinkSync(target, join(home, "agents", "node"));
    return home;
  };
  /** A home whose zenius command, in a folder that's on record, is the sandboxed launcher of the home `of`, on this Node. */
  const sandboxed = (home, node, of = home) => {
    const quote = text => `'${text.replaceAll("'", "'\\''")}'`;
    const binDir = join(home, "bin");
    script(join(binDir, "zenius"), "# The zenius command, sandboxed (zenius-sandbox-launcher 1)", `ZHOME=${quote(realpathSync(of))}`, `NODE=${quote(join(node, "node"))}`);
    writeFileSync(join(home, "install.json"), JSON.stringify({ binDir }));
    return home;
  };
  const v24 = nodeFolder("24.22.2");
  const v23 = nodeFolder("23.1.0");
  assert.deepEqual(await ready(linked(join(v24, "node"))), { dir: v24, version: "24.22.2", sandboxed: false, boot: BOOT }, "the link beside the sidebar's agents");
  assert.equal(await ready(newHome(null)), null, "none on record");
  assert.equal(await ready(linked(join(scratch, "gone", "node"))), null, "a Node that's gone");
  assert.equal(await ready(linked(join(nodeFolder("24.22.2", { npm: "exit 1" }), "node"))), null, "an npm that doesn't run");
  assert.equal(await ready(linked(join(nodeFolder("24.22.2", { npm: "echo broken" }), "node"))), null, "an npm that says no version");
  assert.deepEqual(await ready(sandboxed(linked(join(v23, "node")), v24)), { dir: v24, version: "24.22.2", sandboxed: true, boot: BOOT }, "a sandboxed command's own Node");
  assert.deepEqual(
    await ready(sandboxed(linked(join(v23, "node")), v24, newHome(null))),
    { dir: v23, version: "23.1.0", sandboxed: false, boot: BOOT },
    "the command there is another home's"
  );
  await unmark(t);
  assert.deepEqual(await ready(linked(join(v24, "node"))), { dir: v24, version: "24.22.2", sandboxed: false, boot: null }, "a computer that gives its starts no mark");
});

/** How often zenius has ended a Node that was late, and how often one that it ended has exited, by its log. */
const ended = () => h.instanceLog(/the Node that the last install recorded didn't answer in .*, so zenius ends it$/).length;
const exited = () => h.instanceLog(/no answer from the Node that the last install recorded: it was ended, and has exited$/).length;
/** Zenius asks this home's Node on record itself, 10 s at most: a busy computer may need some of them to start it. */
const asks = home => ({ home, at: T0 + 1, ownTools: true, files: { toolsTimeoutMs: 10000 } });
/** From here on the Node gets its usual time: a busy computer may need it. */
const usualTime = () => chrome(`P.__check.release.toolsTimeoutMs = 20000;`);

test("a Node that never answers is ended at the limit, by zenius itself: the offer is the command, and Zen runs on", async t => {
  // As a version manager's may be, waiting for the network.
  const home = await knowing("0.4.0", T0);
  const node = handNode(home, "exec sleep 120");
  t.after(node.end);
  const zen = await chrome(`return Services.appinfo.processID;`);
  assert.deepEqual(await start(asks(home)), badge("0.4.0"));
  assert.equal(await row(), COMMAND("0.4.0"));
  assert.match(h.instanceLog(/takes the command here/).at(-1), /the Node that the last install recorded didn't answer in time$/);
  const [pid] = node.starts();
  await h.until(() => !runs(pid), 10000).catch(() => {});
  assert.equal(runs(pid), false, "zenius ended the very Node it started, which had two minutes to go");
  assert.equal(await chrome(`return Services.appinfo.processID;`), zen);
  assert.equal(node.starts().length, 1);
});

test("the command that a late Node leads to holds for that look alone: the next one asks again, and offers the click", async t => {
  const home = await knowing("0.4.0", T0);
  // It gives up by itself too, as soon as the test has it answer.
  const node = handNode(home, "n=0", 'while [ ! -e "$0.answers" ] && [ "$n" -lt 1200 ]; do sleep 0.1; n=$((n + 1)); done');
  t.after(node.end);
  const before = exited();
  assert.deepEqual(await start(asks(home)), badge("0.4.0"));
  assert.equal(await row(), COMMAND("0.4.0"));
  node.answers();
  await h.until(() => exited() > before, 10000);
  await usualTime();
  assert.deepEqual(await look(T0 + 2), badge("0.4.0"));
  assert.equal(await row(), CLICK("0.4.0"), "the next look asks again");
  assert.equal(node.starts().length, 2);
});

test("a late Node holds a popup back until the next pass, which brings it as things are by then: with the click, or with the command for a Node that never answers", async t => {
  const nodes = {
    "it never answers": ["exec sleep 120"],
    "it was late once": ["n=0", 'while [ ! -e "$0.answers" ] && [ "$n" -lt 1200 ]; do sleep 0.1; n=$((n + 1)); done'],
  };
  await inZen();
  for (const [what, lines] of Object.entries(nodes)) {
    await t.test(what, async t => {
      const home = await knowing("0.4.0", T0 - DAY);
      writeFileSync(join(home, "update", "check.json"), JSON.stringify({ attemptedAt: T0 - DAY, latest: "0.4.0" }));
      const node = handNode(home, ...lines);
      t.after(node.end);
      const before = ended() - exited();
      const answers = what === "it was late once";
      assert.deepEqual(await start({ ...asks(home), files: { toolsTimeoutMs: 1000 } }), badge("0.4.0"));
      assert.equal(asked(), 1, "the same pass has looked a second time, once GitHub had answered");
      assert.deepEqual([await row(), kept(home).popup], [COMMAND("0.4.0"), undefined]);
      if (answers) {
        node.answers();
        // No other one is started before.
        await h.until(() => ended() - exited() === before, 10000);
        await usualTime();
      }
      assert.deepEqual(await look(T0 + 2), popup("0.4.0"));
      assert.equal(await row(), answers ? CLICK("0.4.0") : COMMAND("0.4.0"));
      await h.until(() => kept(home).popup);
      assert.deepEqual(kept(home).popup, { series: "0.4", at: T0 + 2, how: answers ? "click" : "command" });
    });
  }
});

test("looks that come while the Node is being asked get the same answer, and start no other", async t => {
  const home = await knowing("0.4.0", T0);
  const node = handNode(home, "sleep 1", "echo 24.22.2");
  t.after(node.end);
  const found = await chrome(
    `const release = new UR.ReadyRelease(arg, "0.3.0");
     release.cgroup = async () => "";
     return Promise.all([release.look("0.4.0"), release.look("0.4.0"), release.look("0.4.0")]);`,
    home
  );
  assert.deepEqual(found.map(({ how }) => how), ["click", "click", "click"]);
  assert.equal(node.starts().length, 1);
});

test("a Node's version counts only once that Node has exited: the command at the limit, and no other is started before it has", async t => {
  const home = await knowing("0.4.0", T0);
  // It says its version, closes its output and stays, until the test has it
  // answer or two minutes are over. The first signal does nothing to it, and
  // the one that kills would come after five minutes.
  const node = handNode(home, "trap '' TERM", "echo 24.22.2", "exec >&-", "n=0", 'while [ ! -e "$0.answers" ] && [ "$n" -lt 1200 ]; do sleep 0.1; n=$((n + 1)); done');
  t.after(node.end);
  const before = exited();
  const { files, ...rest } = asks(home);
  const started = start({ ...rest, files: { ...files, toolsKillMs: 5 * 60 * 1000 } });
  await h.until(() => node.starts().length === 1, 20000);
  const [pid] = node.starts();
  assert.equal(await chrome(`return "back";`), "back");
  assert.equal(runs(pid), true, "Zen answers while that Node is still there");

  assert.deepEqual(await started, badge("0.4.0"));
  assert.equal(await row(), COMMAND("0.4.0"));
  await usualTime();
  assert.deepEqual(await look(T0 + 2), badge("0.4.0"));
  assert.equal(await row(), COMMAND("0.4.0"), "at once, for each look until it has exited");
  assert.equal(runs(pid), true);
  assert.equal(node.starts().length, 1, "so no other was started");

  node.answers();
  await h.until(() => exited() > before, 10000);
  assert.deepEqual(await look(T0 + 3), badge("0.4.0"));
  assert.equal(await row(), CLICK("0.4.0"), "once it has exited, a look asks again");
  assert.equal(node.starts().length, 2);
});

test("a program that the Node started is out of zenius's reach: until that one ends too, no other Node is started", async t => {
  // As a version manager's node that runs the real one, and waits for it.
  const home = await knowing("0.4.0", T0);
  const node = handNode(home, "sleep 120 &", 'echo $! >"$0.second"', "wait");
  t.after(node.end);
  const before = exited();
  assert.deepEqual(await start(asks(home)), badge("0.4.0"));
  assert.equal(await row(), COMMAND("0.4.0"));
  const [[pid], [second]] = [node.starts(), node.second()];
  await h.until(() => !runs(pid), 10000).catch(() => {});
  assert.deepEqual([runs(pid), runs(second)], [false, true], "zenius ended the one it started, and only that");
  node.answers();
  await usualTime();
  assert.deepEqual(await look(T0 + 2), badge("0.4.0"));
  assert.equal(await row(), COMMAND("0.4.0"));
  assert.equal(node.starts().length, 1);
  await endProgram(second);
  await h.until(() => exited() > before, 10000);
  assert.deepEqual(await look(T0 + 3), badge("0.4.0"));
  assert.equal(await row(), CLICK("0.4.0"));
  assert.equal(node.starts().length, 2);
});

const OFF = `Services.prefs.setBoolPref("${CHECK}", false);`;
const ON = `Services.prefs.setBoolPref("${CHECK}", true);`;
const ENDS = {
  "the check stops, as it does when Zen quits,": `P.__check.stop();`,
  "the check is turned off": OFF,
  "the check is turned off and on again": `${OFF} ${ON}`,
};

for (const [what, ends] of Object.entries(ENDS)) {
  // What a look waits for before it starts a program: Zen's own update, then the text about Zen's systemd unit.
  for (const seam of ["zenUpdateWaits", "cgroup"]) {
    test(`${what} while a look waits (${seam}): that look starts no program, and a later one gives its answer`, async t => {
      const home = await knowing("0.4.0", T0);
      const node = handNode(home);
      node.answers();
      t.after(node.end);
      await chrome(
        `P.__check?.stop();
         P.uninstall();
         const check = (P.__check = new UC.UpdateCheck({ home: arg.home, running: "0.3.0" }));
         Object.assign(check, { firstMs: 0, now: () => arg.at });
         check.release.cgroup = async () => "";
         // Each answer waits until the test lets it go.
         P.__held = [];
         const held = value => () => new Promise(resolve => P.__held.push(() => resolve(value)));
         if (arg.seam === "cgroup") check.release.cgroup = held("");
         else check.zenUpdateWaits = held(false);
         P.__old = check.start();
         return true;`,
        { home, at: T0 + 1, seam }
      );
      const waiting = count => h.until(() => chrome(`return P.__held.length === arg;`, count));
      await waiting(1);
      await chrome(ends);
      await chrome(`P.__held[0](); await P.__old;`);
      assert.deepEqual(node.starts(), [], "it's over, and started nothing");
      if (ends.startsWith(OFF)) {
        if (!ends.endsWith(ON)) {
          await chrome(ON);
        }
        await waiting(2);
        assert.deepEqual(node.starts(), []);
        await chrome(`P.__held[1]();`);
        await h.until(async () => (await row()) !== null, 20000);
      } else {
        // Zen's next start.
        await start({ home, at: T0 + 2, ownTools: true });
      }
      assert.equal(await row(), CLICK("0.4.0"));
      assert.equal(node.starts().length, 1);
    });
  }
}

test("a click whose look waits as the check is turned off and on again is over: it starts no program, and the offer that's up by then stays", async t => {
  const home = await knowing("0.4.0", T0);
  const node = handNode(home);
  node.answers();
  t.after(node.end);
  assert.deepEqual(await start({ home, at: T0 + 1, ownTools: true }), badge("0.4.0"));
  await chrome(
    `const { AppMenuNotifications } = ChromeUtils.importESModule("resource://gre/modules/AppMenuNotifications.sys.mjs");
     P.__quitZen = P.quitZen;
     P.__quits = 0;
     P.quitZen = () => (P.__quits++, false);
     const { release } = P.__check;
     const look = release.look;
     release.look = (...args) => {
       release.look = look;
       return (P.__old = look.apply(release, args));
     };
     // This look's text waits until the test lets it go, and a later one's doesn't.
     P.__held = null;
     release.cgroup = () => {
       release.cgroup = async () => "";
       return new Promise(resolve => (P.__held = () => resolve("")));
     };
     AppMenuNotifications.callMainAction(win, P.current, false);`
  );
  t.after(() => chrome(`P.quitZen = P.__quitZen; delete P.__quits;`));
  await h.until(() => chrome(`return !!P.__held;`));
  assert.deepEqual(await chrome(`${OFF} return told();`), NOTHING);
  await h.until(async () => !(await chrome(`return P.quitting;`)));
  assert.deepEqual(await chrome(`${ON} await P.__check.look(); return told();`), badge("0.4.0"));
  const starts = node.starts().length;
  assert.equal(await chrome(`P.__held(); return P.__old;`), null, "the click's look is over too now");
  assert.deepEqual(await chrome(`return told();`), badge("0.4.0"));
  assert.equal(await row(), CLICK("0.4.0"));
  assert.equal(node.starts().length, starts, "that look started no program");
  assert.equal(await chrome(`return P.__quits;`), 0);
  await h.until(() => namesOf(home, "click").length === 0).catch(() => {});
  assert.deepEqual(namesOf(home, "click"), []);
});

test("the check turned off while the Node is being asked kills that Node, whatever it makes of a gentler signal", async t => {
  const home = await knowing("0.4.0", T0);
  const node = handNode(home, "trap '' TERM", "exec sleep 120");
  t.after(node.end);
  const started = start({ home, at: T0 + 1, ownTools: true });
  await h.until(() => node.starts().length === 1, 20000);
  await chrome(OFF);
  assert.deepEqual(await started, NOTHING);
  const [pid] = node.starts();
  await h.until(() => !runs(pid), 10000).catch(() => {});
  assert.equal(runs(pid), false);
});

test("the check turned off while Zen is starting a program: that one is killed as soon as it's there, and none follows", async t => {
  for (const [which, command, starts] of [["the shell that works out where the Node is", "/sh", 0], ["the Node", "/node", 1]]) {
    const home = await knowing("0.4.0", T0);
    const node = handNode(home, "trap '' TERM", "exec sleep 120");
    t.after(node.end);
    // Zen looks at a program's file first, which waits here until the test lets it go.
    await chrome(
      `const { SubprocessImpl } = ChromeUtils.importESModule("resource://gre/modules/subprocess/subprocess_unix.sys.mjs");
       const usual = SubprocessImpl.isExecutableFile;
       P.__usual = () => (SubprocessImpl.isExecutableFile = usual);
       P.__held = null;
       SubprocessImpl.isExecutableFile = path => {
         if (!path.endsWith(arg)) return usual.call(SubprocessImpl, path);
         P.__usual();
         return new Promise(resolve => (P.__held = () => resolve(true)));
       };`,
      command
    );
    t.after(() => chrome(`P.__usual();`));
    const before = exited();
    const started = start({ home, at: T0 + 1, ownTools: true });
    await h.until(() => chrome(`return !!P.__held;`), 20000);
    await chrome(OFF);
    assert.deepEqual(await started, NOTHING, which);
    await chrome(`P.__held();`);
    await h.until(() => exited() > before, 10000).catch(() => {});
    assert.ok(exited() > before, `${which} has exited`);
    // Killed that early, the Node may not even have counted its start.
    assert.ok(node.starts().length <= starts, `${which}: ${node.starts().length} starts of the Node`);
    assert.deepEqual(node.starts().filter(runs), [], which);
    // On again for the next one, but for this check no more.
    await chrome(`P.__check.stop(); ${ON}`);
  }
});

test("off and on again while the Node is being asked: the new look waits until that one has exited, and then asks", async t => {
  const home = await knowing("0.4.0", T0);
  // Its second program keeps the first one's exit from being certain, for as long as the test has it.
  const node = handNode(home, "sleep 120 &", 'echo $! >"$0.second"', "wait");
  t.after(node.end);
  const started = start({ home, at: T0 + 1, ownTools: true });
  await h.until(() => node.second().length === 1, 20000);
  node.answers();
  await chrome(`${OFF} ${ON}`);
  assert.deepEqual(await started, NOTHING, "the old look");
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await row(), null, "the new one doesn't take it for a Node that hangs");
  assert.equal(node.starts().length, 1);
  await endProgram(node.second()[0]);
  await h.until(async () => (await row()) !== null, 20000);
  assert.equal(await row(), CLICK("0.4.0"));
  assert.equal(node.starts().length, 2);
});

/** How 0.4.0, once it's ready, would be installed on a computer that has what it takes, but for what the test says: "click" or "command". */
async function how({ version = "24.22.2", sandboxed = false, cgroup = inUnit("app-gnome-zen-4242.scope"), asks = "/nowhere/systemctl", none = false, inside, running = "0.3.0", bash = "/bin/bash", boot = BOOT, change = () => {} } = {}) {
  mock.files.set("0.4.0", releaseFiles("0.4.0", { inside }));
  const home = await knowing("0.4.0", T0);
  change(join(home, "release"));
  const found = await chrome(
    `const release = new UR.ReadyRelease(arg.home, arg.running);
     release.bash = arg.bash;
     release.cgroup = async () => arg.cgroup;
     release.systemctl = arg.asks;
     release.tools = async () => arg.none ? null : { dir: "/node/bin", version: arg.version, sandboxed: arg.sandboxed, boot: arg.boot };
     return release.look("0.4.0");`,
    { home, version, sandboxed, cgroup, asks, none, running, bash, boot }
  );
  assert.equal(found.version, "0.4.0");
  assert.deepEqual([found.node, found.boot, typeof found.why], found.how === "click" ? ["/node/bin", BOOT, "undefined"] : [undefined, undefined, "string"]);
  return found.how;
}
/** The reason that the log had last for the command in place of a click. */
const whyNoClick = () => h.instanceLog(/takes the command here, not a click: /).at(-1).split("not a click: ")[1];

test("a click or the command: by the Node's version, what the release's script takes, what runs that, the release to go back to, and the mark of the computer's start", async t => {
  assert.equal(await how(), "click");
  assert.equal(await how({ none: true }), "command");
  assert.equal(await how({ version: "22.3.0" }), "click");
  assert.equal(await how({ version: "22.2.9" }), "command");
  assert.equal(await how({ version: "18.20.0" }), "command");
  assert.equal(await how({ version: "26.0.0" }), "click");
  assert.equal(await how({ sandboxed: true }), "click");
  assert.equal(await how({ sandboxed: true, version: "26.0.0" }), "command", "a sandboxed command runs on the release's own major only");
  assert.equal(await how({ cgroup: "" }), "click", "no systemd");
  assert.equal(await how({ inside: { "scripts/update-helper.sh": "#!/bin/bash\nJOB_FORMAT=2\n" } }), "command");
  assert.equal(await how({ inside: { "scripts/update-helper.sh": null } }), "command");
  assert.equal(await how({ inside: { "scripts/update-helper.sh": "#!/bin/bash\nJOB_FORMAT=1\nJOB_FORMAT=1\n" } }), "command");

  // Zen doesn't close for a script that nothing can run, and the reason is in the log.
  const plain = join(scratch, "not-a-program");
  writeFileSync(plain, "#!/bin/sh\n", { mode: 0o644 });
  const closed = join(scratch, "closed");
  mkdirSync(closed, { mode: 0o000 });
  t.after(() => chmodSync(closed, 0o700));
  for (const bash of [join(scratch, "nowhere", "bash"), join(plain, "bash"), join(closed, "bash"), plain, scratch]) {
    assert.equal(await how({ bash }), "command", bash);
    assert.equal(whyNoClick(), `there's no ${bash} to run its update script`);
  }
  // Nor when nothing could tell a script that runs from one before the computer's last start.
  assert.equal(await how({ boot: null }), "command");
  assert.equal(whyNoClick(), "this start of the computer has no mark that tells it from another one");
  // Nor with no way back, should the install fail.
  assert.equal(await how({ running: "0.3.1" }), "command", "the home holds another release than the one that runs");
  for (const name of ["RELEASE", "scripts/install.sh", "scripts/install-cli.sh"]) {
    assert.equal(await how({ change: at => rmSync(join(at, name)) }), "command", `no ${name}`);
  }
  assert.equal(await how({ change: at => chmodSync(join(at, "scripts/install.sh"), 0o644) }), "command", "an installer that isn't a program");
  const shut = [];
  t.after(() => shut.forEach(at => chmodSync(at, 0o755)));
  assert.equal(await how({ change: at => (shut.push(at), chmodSync(at, 0o000)) }), "command", "a release that can't be read");
});

test("Zen in a systemd service: a click only where systemd says that the service lasts until its last process has ended", async t => {
  const given = name => `--user show --property=ExitType --value -- ${name}`;
  const IN_KDE = inUnit(KDE_SERVICE);
  await t.test("as KDE's launcher makes one: the click, and systemd is asked by the very name that the cgroup has", async () => {
    const asks = systemctl("systemd 255");
    assert.equal(await how({ cgroup: IN_KDE, asks: asks.path }), "click");
    assert.deepEqual(asks.asked(), [given(KDE_SERVICE)]);
  });
  const others = {
    "one with the default, and one that systemd doesn't know any more": [inUnit("app-zen@1f2e.service"), "systemd 255", null],
    "a systemd from before that setting": [IN_KDE, "systemd 249", null],
    "no systemd of the user's to ask": [IN_KDE, "no systemd of the user's", "systemctl failed (1)"],
    "a systemd that doesn't answer": [IN_KDE, "one that hangs", "no answer in 5 s"],
  };
  for (const [what, [cgroup, which, wrong]] of Object.entries(others)) {
    await t.test(`${what}: the command`, async t => {
      const asks = systemctl(which);
      t.after(asks.end);
      const before = h.instanceLog(/systemd doesn't say when /).length;
      assert.equal(await how({ cgroup, asks: asks.path }), "command");
      assert.equal(whyNoClick(), "Zen runs as a systemd service, which would end the script with it");
      const name = cgroup.trim().split("/").at(-1);
      assert.deepEqual(asks.asked(), [given(name)]);
      assert.deepEqual(
        h.instanceLog(/systemd doesn't say when /).slice(before).map(line => line.split("systemd doesn't say when ")[1]),
        wrong ? [`${name} ends: ${wrong}`] : []
      );
      const [pid] = asks.starts();
      await h.until(() => !runs(pid), 10000).catch(() => {});
      assert.equal(runs(pid), false, "nothing is left of what asked it");
    });
  }
  await t.test("no systemctl on the PATH: the command", async () => {
    assert.equal(await how({ cgroup: IN_KDE, asks: "zenius-has-no-such-program" }), "command");
    assert.match(h.instanceLog(/systemd doesn't say when /).at(-1), /Executable not found: zenius-has-no-such-program$/);
  });
  await t.test("a service of the computer's own: the command, and the user's systemd isn't asked", async () => {
    const asks = systemctl("systemd 255");
    assert.equal(await how({ cgroup: `0::/system.slice/${KDE_SERVICE}\n`, asks: asks.path }), "command", "though that one would say cgroup");
    assert.deepEqual(asks.asked(), []);
  });
});

for (const [what, ends] of [["the check stops, as it does when Zen quits,", `P.__check.stop();`], ["the check is turned off", OFF]]) {
  test(`${what} while systemd is asked about Zen's service: what asks it is killed, and nothing shows`, async t => {
    const home = await knowing("0.4.0", T0);
    const asks = systemctl("one that hangs");
    t.after(asks.end);
    // Its own limit is far off.
    const started = start({ home, at: T0 + 1, cgroup: inUnit(KDE_SERVICE), files: { systemctl: asks.path, systemctlTimeoutMs: 5 * 60 * 1000 } });
    await h.until(() => asks.starts().length === 1, 20000);
    await chrome(ends);
    assert.deepEqual(await started, NOTHING);
    const [pid] = asks.starts();
    await h.until(() => !runs(pid), 10000).catch(() => {});
    assert.equal(runs(pid), false);
    assert.equal(asks.starts().length, 1);
  });
}

test("which systemd service a process is in, by its cgroup's text, and whether the user's own systemd runs it", async () => {
  const user = "/user.slice/user-1000.slice";
  const texts = {
    [inUnit("app-gnome-zen-4242.scope")]: null,
    [inUnit("app-zen@1f2e.service")]: { name: "app-zen@1f2e.service", isUsers: true },
    [inUnit("app-zen@1f2e.service/tabs")]: { name: "app-zen@1f2e.service", isUsers: true },
    [inUnit(KDE_SERVICE)]: { name: KDE_SERVICE, isUsers: true },
    [`0::${user}/user@1000.service\n`]: null,
    [`0::${user}/user@1000.service/init.scope\n`]: null,
    [`0::${user}/session-3.scope\n`]: null,
    "0::/system.slice/zen.service\n": { name: "zen.service", isUsers: false },
    [`0::${user}/user@1000.service/user.slice/zen.service/run-1.scope\n`]: null,
    "0::/\n": null,
    "": null,
    [`12:cpuset:/\n1:name=systemd:${user}/user@1000.service/app.slice/zen.service\n0::/\n`]: { name: "zen.service", isUsers: true },
    [`12:cpuset:/zen.service\n1:name=systemd:${user}/session-3.scope\n`]: null,
  };
  assert.deepEqual(await chrome(`return arg.map(UR.serviceOf);`, Object.keys(texts)), Object.values(texts));
  // And what it's asked about is Zen's own.
  const own = await chrome(`return { pid: Services.appinfo.processID, text: await new UR.ReadyRelease("/").cgroup() };`);
  const file = `/proc/${own.pid}/cgroup`;
  assert.equal(own.text, existsSync(file) ? readFileSync(file, "utf8") : "");
  // A test's file stands in for it on a dev profile only.
  assert.deepEqual(await chrome(`return [[false, "/a/file"], [false, ""], [true, ""], [true, "/a/file"]].map(args => UR.cgroupFile(...args));`), [
    "/proc/self/cgroup",
    "/proc/self/cgroup",
    "/proc/self/cgroup",
    "/a/file",
  ]);
});

test("while Zen's own update waits for its next start, zenius offers nothing", async () => {
  const TOPICS = ["update-staged", "update-downloaded", "update-swap"];
  const home = await knowing("0.4.0", T0);
  for (const topic of TOPICS) {
    // Only the check hears it here: on a real one Zen's own prompt would come up too.
    const seen = await chrome(
      `P.__waits = true;
       P.__check.zenUpdateWaits = async () => P.__waits;
       P.__check.observe(null, arg, "");
       await P.__check.look();
       const held = told();
       P.__waits = false;
       await P.__check.look();
       return { held, later: told() };`,
      topic
    );
    assert.deepEqual(seen, { held: NOTHING, later: badge("0.4.0") }, topic);
  }
  // A new one is made ready meanwhile, and waits too.
  mock.answer = release("0.5.0");
  await chrome(`P.__waits = true;`);
  assert.deepEqual(await look(T0 + DAY), NOTHING);
  assert.deepEqual(inUpdate(home), ["0.5.0", "0.5.0.json"]);
  await chrome(`P.__waits = false;`);
  assert.deepEqual(await look(T0 + DAY + 1), badge("0.5.0"));
  // It listens to each topic while it runs, and no longer.
  const listeners = () => chrome(`return arg.map(topic => [...Services.obs.enumerateObservers(topic)].length);`, TOPICS);
  const running = await listeners();
  await chrome(`P.__check.stop();`);
  assert.deepEqual(await listeners(), running.map(count => count - 1));
});

test("Zen's own update waits by its update service's state", async () => {
  // This Zen's own service, then a stand-in in each of the interface's states.
  const waits = await chrome(
    `const CONTRACT = "@mozilla.org/updates/update-service;1";
     const found = { own: await UR.zenUpdateWaits() };
     const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
     const usual = registrar.contractIDToCID(CONTRACT);
     const id = Services.uuid.generateUUID();
     let begun = false;
     const service = { init: async () => (begun = true), currentState: 0, QueryInterface: ChromeUtils.generateQI(["nsIApplicationUpdateService"]) };
     const factory = { createInstance: iid => service.QueryInterface(iid), QueryInterface: ChromeUtils.generateQI(["nsIFactory"]) };
     registrar.registerFactory(id, "a test's update service", CONTRACT, factory);
     try {
       for (const name of arg) {
         begun = false;
         service.currentState = Ci.nsIApplicationUpdateService[name];
         const waits = await UR.zenUpdateWaits();
         found[name] = !begun ? "asked before its init()" : Number.isInteger(service.currentState) ? waits : "no such state";
       }
     } finally {
       registrar.unregisterFactory(id, factory);
       registrar.registerFactory(usual, "", CONTRACT, null);
     }
     return found;`,
    ["STATE_IDLE", "STATE_DOWNLOADING", "STATE_STAGING", "STATE_PENDING", "STATE_SWAP"]
  );
  assert.deepEqual(waits, { own: false, STATE_IDLE: false, STATE_DOWNLOADING: false, STATE_STAGING: true, STATE_PENDING: true, STATE_SWAP: true });
  assert.deepEqual(h.instanceLog(/Zen's own update can't be asked about/), []);
});
