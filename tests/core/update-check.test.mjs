// zenius's check for a new version (modules/updatecheck.sys.mjs), against the
// tests' own GitHub on this machine (tests/fixtures/releases.mjs): what it
// asks and how often, which answers it takes, where it never runs, and what
// it keeps across a real restart of Zen. How a new x.y is made ready is
// tests/core/update-ready.test.mjs's, and what the app menu shows is the UI
// suite's (tests/ux/updatepublic.test.mjs).
//
// Each case runs a check of its own in the dev Zen, on a home of its own and
// as zenius 0.3.0, or another version it names. The last tests restart Zen
// with an install record, so there the service starts the check itself, and
// Zen's quit starts the install of what's on offer for a click.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { filePath, keptPath, LATEST_PATH, release, send, tagPath } from "../fixtures/releases.mjs";
import { sleep } from "./lib.mjs";
import {
  asked,
  badge,
  CHECK,
  chrome,
  DAY,
  DEV_URL,
  freshGitHub,
  h,
  installs,
  inUnit,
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
  putRelease,
  QUIET,
  requestsDuring,
  scratch,
  setPref,
  start,
  startUpdates,
  stopUpdates,
  systemctl,
  T0,
  TOLD,
} from "./update-lib.mjs";

before(startUpdates);
beforeEach(freshGitHub);
after(stopUpdates);

test("only a newer x.y is told, by its newest patch: a patch, the same release and an older one show nothing, no badge either", async () => {
  for (const [running, latest, tells] of [
    ["0.3.0", "0.4.0", true],
    ["0.3.0", "0.4.2", true],
    ["0.3.0", "1.0.0", true],
    ["0.9.5", "0.10.0", true],
    ["0.99.9", "1.0.0", true],
    ["0.3.0", "0.3.1", false],
    ["0.3.0", "0.3.0", false],
    ["0.3.0", "0.2.13", false],
    ["0.10.0", "0.9.5", false],
    ["1.0.0", "0.99.9", false],
  ]) {
    mock.answer = release(latest);
    const home = newHome();
    assert.deepEqual(await start({ home, running }), tells ? badge(latest) : NOTHING, `${latest} from ${running}`);
    assert.deepEqual(kept(home), { attemptedAt: T0, latest, ran: running, ...QUIET }, "the state file holds the time, both versions and the popup's record");
  }
});

test("each start of zenius notes the newest version of it that has run here", async () => {
  const home = newHome();
  for (const [running, ran] of [["0.3.0", "0.3.0"], ["0.9.1", "0.9.1"], ["0.9.0", "0.9.1"], ["0.3.0", "0.9.1"], ["0.10.0", "0.10.0"]]) {
    await start({ home, running });
    assert.equal(kept(home).ran, ran, `after ${running}`);
  }
});

test("a later answer changes the offer in place, and one with no newer series takes it away", async () => {
  const home = newHome();
  assert.deepEqual(await start({ home }), badge("0.4.0"));
  mock.answer = release("0.4.1");
  assert.deepEqual(await look(T0 + DAY), badge("0.4.1"));
  mock.answer = release("0.3.2");
  assert.deepEqual(await look(T0 + 2 * DAY), NOTHING);
  assert.equal(asked(), 3);
});

test("each request is a GET with zenius's fixed headers and nothing about the user: the daily one, and a new x.y's", async t => {
  // A cookie of the server's origin, from a page, and a language of the
  // user's own: what a request could give away.
  const before = await chrome(
    `const old = Services.prefs.prefHasUserValue("intl.accept_languages") ? Services.prefs.getStringPref("intl.accept_languages") : null;
     Services.prefs.setStringPref("intl.accept_languages", "de-AT,de");
     return old;`
  );
  try {
    const loadPage = () =>
      h.chrome(
        `const tab = gBrowser.addTab(arg, { inBackground: true, triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
         for (const end = Date.now() + 10000; tab.linkedBrowser.contentTitle !== "who" && Date.now() < end; ) await new Promise(r => win.setTimeout(r, 25));
         gBrowser.removeTab(tab, { animate: false });
         return Services.cookies.getCookiesFromHost("127.0.0.1", {}).map(c => c.name);`,
        `${mock.base}/page`
      );
    assert.deepEqual(await loadPage(), ["who"]);
    await loadPage();
    assert.deepEqual(mock.pageCookies, [null, "who=me"], "a page's own request does carry the cookie");

    assert.deepEqual(await start({ home: newHome() }), badge("0.4.0"));
    // GitHub's three hosts, the third by the redirect alone: here the mock's
    // own address, and "localhost" for the one that keeps the files.
    const { host } = new URL(mock.base);
    const keeper = new URL(mock.keeper).host;
    const api = "application/vnd.github+json";
    const file = name => [
      ["GET", host, filePath("0.4.0", name), "*/*"],
      ["GET", keeper, keptPath("0.4.0", name), "*/*"],
    ];
    assert.deepEqual(
      mock.requests.map(({ method, path, headers }) => [method, headers.host, path, headers.accept]),
      [["GET", host, LATEST_PATH, api], ["GET", host, tagPath("0.4.0"), api], ...file("install.sh"), ...file("zenius-0.4.0.tar.gz")]
    );
    // What else Gecko sends, each with all it may say. A new name, or a value
    // that says more, needs a look before it's allowed.
    const usual = {
      host: /./,
      accept: /./,
      "user-agent": /^zenius$/,
      // Not the user's languages.
      "accept-language": /^\*$/,
      "accept-encoding": /^[a-z]+(, [a-z]+)*$/,
      connection: /^keep-alive$/,
      "cache-control": /^no-cache$/,
      pragma: /^no-cache$/,
      // Global Privacy Control, which Zen sends every site.
      "sec-gpc": /^1$/,
      // How urgent the request is (RFC 9218), from 0 to 7, and i for an answer
      // that's of use in parts. Zen 1.25.1b sends it here, 1.27.1b doesn't.
      priority: /^u=[0-7](, i)?$/,
    };
    for (const { path, headers } of mock.requests) {
      t.diagnostic(`as sent for ${path}: ${JSON.stringify(headers)}`);
      assert.ok(headers["user-agent"] && headers["accept-language"], path);
      assert.deepEqual(Object.entries(headers).filter(([name, value]) => !usual[name]?.test(value)), [], path);
    }
    const cookies = await h.chrome(`return ["127.0.0.1", "localhost"].flatMap(name => Services.cookies.getCookiesFromHost(name, {})).map(c => c.name);`);
    assert.deepEqual(cookies, ["who"], "the cookies its answers set aren't kept");
  } finally {
    await chrome(
      `if (arg === null) Services.prefs.clearUserPref("intl.accept_languages");
       else Services.prefs.setStringPref("intl.accept_languages", arg);
       Services.cookies.removeCookiesWithOriginAttributes("{}", "127.0.0.1");`,
      before
    );
  }
});

test("one attempt a day, counted from the last over starts and passes alike, and a last attempt in the future counts as due", async () => {
  const home = newHome();
  await start({ home });
  await look(T0 + 1000);
  await start({ home, at: T0 + DAY / 2 });
  await look(T0 + DAY - 1);
  assert.equal(asked(), 1, "within the day");
  await look(T0 + DAY);
  assert.equal(asked(), 2, "a day after the first");
  assert.equal(kept(home).attemptedAt, T0 + DAY);
  await look(T0 + 2 * DAY - 1);
  assert.equal(asked(), 2, "the day counts from the second");
  await start({ home, at: T0 - DAY });
  assert.equal(asked(), 3, "the clock went back");
  assert.equal(kept(home).attemptedAt, T0 - DAY);
});

test("the first attempt waits after the start, and the next one comes by itself once its day is over", async () => {
  const home = newHome();
  const began = Date.now();
  assert.deepEqual(await start({ home, firstMs: 1500, tickMs: 100 }), NOTHING);
  await h.until(() => asked() === 1, 10000);
  // By the server's own time: however late the answers above came, no request came sooner.
  const waited = mock.requests[0].at - began;
  assert.ok(waited >= 1500, `after ${waited} ms`);
  await sleep(600);
  assert.equal(asked(), 1, "its passes within the day ask nothing");
  await chrome(`P.__check.now = () => arg;`, T0 + DAY);
  await h.until(() => asked() === 2, 10000);
  await h.until(() => kept(home).attemptedAt === T0 + DAY);
});

test("a pass that fails is followed by another", async () => {
  const home = await knowing("0.4.0", T0);
  const failed = () => h.instanceLog(/update check: a pass failed: a test's pass fails$/).length;
  const already = failed();
  await chrome(
    `const check = P.__check;
     check.tickMs = 100;
     P.__passes = 0;
     check.zenUpdateWaits = async () => {
       if (++P.__passes === 1) throw new Error("a test's pass fails");
       return false;
     };
     await check.look();`
  );
  assert.equal(failed(), already + 1);
  await h.until(async () => (await chrome(`return P.__passes;`)) > 2, 20000);
  assert.equal(failed(), already + 1);
  assert.deepEqual(await chrome(`return told();`), badge("0.4.0"), "and what's on offer stays");
  assert.equal(asked(), 0);
  assert.equal(kept(home).attemptedAt, T0);
});

/** A port of this machine that nothing listens on. */
async function closedPort() {
  const server = http.createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

test("a failure changes nothing but the attempt's time", async t => {
  /** How many connections the server saw closed that it had left without an answer. */
  let closed = 0;
  const failures = {
    refused: { url: `http://127.0.0.1:${await closedPort()}${LATEST_PATH}`, asks: 0 },
    "no answer in time": { timeoutMs: 400, answer: (_req, res) => res.on("close", () => closed++) },
    "an answer that stops halfway": {
      answer: (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.write(JSON.stringify(release("0.5.0")).slice(0, -1), () => res.destroy());
      },
    },
    "HTTP 404": { answer: (_req, res) => send(res, 404, release("0.5.0")) },
    "HTTP 500": { answer: (_req, res) => send(res, 500, release("0.5.0")) },
    "HTTP 203": { answer: (_req, res) => send(res, 203, release("0.5.0")) },
    "over 1 MiB": { answer: release("0.5.0", { body: "x".repeat(1024 * 1024) }) },
    "a new x.y that can't be made ready": { answer: release("0.5.0"), tag: (_req, res) => send(res, 404, "{}") },
  };
  for (const [name, { url = mock.url, asks = 1, answer, tag = null, timeoutMs = 30000 }] of Object.entries(failures)) {
    /** So many requests came; where they have only a moment, no more than that, since a busy computer can be too slow to send one. */
    const came = (n, why) => (timeoutMs < 30000 ? assert.ok(asked() <= n, `${asked()} requests`) : assert.equal(asked(), n, why));
    await t.test(name, async () => {
      // An offer is up from an earlier answer.
      const known = await knowing("0.4.0", T0 - DAY);
      closed = 0;
      await setPref(DEV_URL, url);
      Object.assign(mock, { answer: answer ?? release("0.5.0"), tag });
      assert.deepEqual(await start({ home: known, timeoutMs }), badge("0.4.0"), "the offer stays as it was");
      assert.deepEqual(kept(known), { attemptedAt: T0, latest: "0.4.0", ran: "0.3.0", ...QUIET });
      came(asks);
      // Nothing is known yet.
      const empty = newHome(null);
      assert.deepEqual(await start({ home: empty, timeoutMs }), NOTHING);
      assert.deepEqual(kept(empty), { attemptedAt: T0, ran: "0.3.0" });
      await look(T0 + DAY - 1);
      came(2 * asks, "the next attempt waits its day");
      if (timeoutMs < 30000) {
        await h.until(() => closed === asked(), 20000);
      }
    });
  }
  await t.test("the same answers count when nothing is wrong with them", async () => {
    mock.answer = release("0.5.0", { body: "x".repeat(1000 * 1000) });
    assert.deepEqual(await start({ home: newHome() }), badge("0.5.0"), "just under 1 MiB");
  });
});

test("a body is cut off once it passes 1 MiB, not read on", async () => {
  // It passes 1 MiB, then no more comes and it doesn't end. The check's own
  // time limit is far off, so only the size can end the request, however fast
  // the server sends or Zen reads.
  let closed = false;
  mock.answer = (_req, res) => {
    res.on("close", () => (closed = true));
    res.writeHead(200, { "content-type": "application/json" });
    res.write(`{"tag_name":"v0.5.0","body":"${"x".repeat(1024 * 1024)}`);
  };
  const shown = start({ home: newHome(), timeoutMs: DAY });
  // When the size doesn't end it, the next test's start does.
  shown.catch(() => {});
  await h.until(() => closed, 20000);
  assert.deepEqual(await shown, NOTHING);
});

test("an answer counts only with a published release's tag, v<x>.<y>.<z>", async () => {
  const bad = {
    "not JSON": "<!doctype html><title>Busy</title>",
    empty: "",
    null: "null",
    "a list": [release("0.4.0")],
    "no tag_name": release("0.4.0", { tag_name: undefined }),
    "a tag_name that isn't text": release("0.4.0", { tag_name: ["v0.4.0"] }),
    "a draft": release("0.4.0", { draft: true }),
    "a prerelease": release("0.4.0", { prerelease: true }),
    "no word on whether it's a draft": release("0.4.0", { draft: undefined }),
    "a redirect": (_req, res) => res.writeHead(302, { location: `${mock.base}/moved` }).end(),
  };
  for (const tag of ["0.4.0", "v0.4", "v0.4.0.0", "v0.4.0-rc.1", "v00.4.0", "v0.04.0", "v0.4.0 ", " v0.4.0", "v0.4.0\n", "V0.4.0", "v10000.0.0", "v0.10000.0", "v-0.4.0", "v0x1.4.0", "latest"]) {
    bad[`the tag ${JSON.stringify(tag)}`] = release("0.4.0", { tag_name: tag });
  }
  for (const [name, answer] of Object.entries(bad)) {
    mock.requests.length = 0;
    mock.answer = answer;
    const home = newHome(null);
    assert.deepEqual(await start({ home }), NOTHING, name);
    assert.deepEqual(kept(home), { attemptedAt: T0, ran: "0.3.0" }, name);
    assert.deepEqual(paths(), [LATEST_PATH], `${name}: one request, nothing followed`);
  }
  for (const version of ["0.4.0", "9999.9999.9999"]) {
    mock.answer = release(version);
    assert.deepEqual(await start({ home: newHome() }), badge(version));
  }
});

test("nothing else of an answer is kept", async () => {
  mock.answer = release("0.4.0", { name: "Buy now", html_url: "https://example.com/", body: "Buy now" });
  const home = newHome(null);
  await start({ home });
  await h.until(() => kept(home)?.latest === "0.4.0");
  const { popup, ...rest } = kept(home);
  assert.deepEqual(rest, { attemptedAt: T0, latest: "0.4.0", ran: "0.3.0" });
  assert.ok(popup === undefined || popup.series === "0.4", JSON.stringify(popup));
});

test("a dev profile never asks GitHub: only a server on this machine that its pref names, over http, and no one without it", async () => {
  // The watch works: it sees a request to the mock.
  mock.answer = release("0.3.0");
  assert.deepEqual(await requestsDuring(() => start({ home: newHome() })), [mock.url]);
  // Everything is on offer here, and an attempt is due.
  const home = await knowing("0.4.0", T0 - DAY);
  const state = kept(home);
  const { port } = new URL(mock.base);
  for (const url of [
    null,
    "",
    "https://api.github.com/repos/zhuconv/zenius/releases/latest",
    `https://127.0.0.1:${port}${LATEST_PATH}`,
    "http://example.com/latest",
    `http://127.0.0.1.example.com:${port}/latest`,
    `http://example.com:${port}/127.0.0.1`,
    "http://192.0.2.1/latest",
    "http://0.0.0.0/latest",
    "file:///etc/hosts",
    "data:application/json,{}",
    "127.0.0.1",
  ]) {
    if (url === null) {
      await h.chrome(`Services.prefs.clearUserPref(arg);`, DEV_URL);
    } else {
      await setPref(DEV_URL, url);
    }
    assert.deepEqual(await requestsDuring(async () => assert.deepEqual(await start({ home }), NOTHING, String(url))), [], String(url));
    assert.deepEqual(kept(home), state, `${url}: nothing kept`);
  }
  const addresses = await chrome(
    `const all = (dev, url) => {
       const { latest, tag, file, keeper } = US.updateSource(dev, url);
       return [latest, tag("0.4.0"), file("0.4.0", "install.sh"), keeper];
     };
     return { daily: [all(false, ""), all(false, arg)], dev: [arg, "http://localhost:1/x", "http://[::1]:1/x"].map(url => all(true, url)) };`,
    mock.url
  );
  const usual = [
    "https://api.github.com/repos/zhuconv/zenius/releases/latest",
    "https://api.github.com/repos/zhuconv/zenius/releases/tags/v0.4.0",
    "https://github.com/zhuconv/zenius/releases/download/v0.4.0/install.sh",
    "https://release-assets.githubusercontent.com",
  ];
  const standIn = (origin, path) => [`${origin}${path}`, `${origin}${path.replace(/[^/]*$/, "")}tags/v0.4.0`, `${origin}/zhuconv/zenius/releases/download/v0.4.0/install.sh`, `http://localhost:${new URL(origin).port}`];
  assert.deepEqual(addresses, {
    daily: [usual, usual],
    dev: [standIn(mock.base, LATEST_PATH), standIn("http://localhost:1", "/x"), standIn("http://[::1]:1", "/x")],
  });
});

test("with the pref off it asks nothing, keeps nothing and shows nothing; turned on, it checks when that's due", async () => {
  await setPref(CHECK, false);
  const home = newHome(null);
  assert.deepEqual(await start({ home }), NOTHING);
  assert.deepEqual(await look(T0 + DAY), NOTHING);
  assert.equal(asked(), 0);
  assert.equal(kept(home), null);

  await setPref(CHECK, true);
  const known = await knowing("0.4.0", T0);
  await setPref(CHECK, false);
  assert.deepEqual(await start({ home: known }), NOTHING, "a version it knew already doesn't show");

  // Turned on within the day: the offer comes back, with no request.
  await setPref(CHECK, true);
  assert.deepEqual(await look(T0 + 1), badge("0.4.0"));
  assert.equal(asked(), 0);
  // Off takes it away at once.
  assert.deepEqual(await chrome(`Services.prefs.setBoolPref(arg, false); return told();`, CHECK), NOTHING);
  // On again a day later: it asks by itself.
  mock.answer = release("0.4.3");
  await chrome(`P.__check.now = () => arg.at; Services.prefs.setBoolPref(arg.pref, true);`, { at: T0 + DAY, pref: CHECK });
  await h.until(() => kept(known).latest === "0.4.3");
  assert.equal(asked(), 1);
  assert.deepEqual(await look(T0 + DAY + 1), badge("0.4.3"));
});

test("turned off while GitHub answers, the request ends and its answer counts for nothing", async () => {
  let closed = false;
  const home = await knowing("0.4.0", T0 - DAY);
  mock.answer = (_req, res) => res.on("close", () => (closed = true));
  const started = start({ home });
  await h.until(() => asked() === 1);
  assert.deepEqual(await chrome(`return told();`), badge("0.4.0"), "what it knew shows while it asks");
  assert.deepEqual(await chrome(`Services.prefs.setBoolPref(arg, false); return told();`, CHECK), NOTHING);
  assert.deepEqual(await started, NOTHING);
  await h.until(() => closed);
  assert.deepEqual(kept(home), { attemptedAt: T0, latest: "0.4.0", ran: "0.3.0", ...QUIET });
});

test("a home with an installer's waiter is never checked: its files end the check, also when they come later", async () => {
  for (const name of ["prompted.json", "pending.json"]) {
    const home = await knowing("0.4.0", T0 - DAY);
    const state = kept(home);
    writeFileSync(join(home, "update", name), JSON.stringify({ version: "0.3.1", at: 1 }));
    assert.deepEqual(await start({ home }), NOTHING, name);
    assert.deepEqual(await look(T0 + DAY), NOTHING, name);
    assert.deepEqual(kept(home), state, `${name}: the state file stays as it was`);
  }
  assert.equal(asked(), 0);

  const home = newHome();
  assert.deepEqual(await start({ home }), badge("0.4.0"));
  writeFileSync(join(home, "update", "pending.json"), JSON.stringify({ version: "0.3.1", since: 1 }));
  assert.deepEqual(await look(T0 + 1), NOTHING, "the offer goes");
  rmSync(join(home, "update", "pending.json"));
  assert.deepEqual(await look(T0 + DAY), NOTHING, "and doesn't come back in this process");
  assert.equal(asked(), 1);
});

test("a waiter's offer that comes while GitHub answers keeps the answer from showing, and ends the check", async () => {
  // The waiter's files are in the prompt's own home, so that here only its
  // call can end the check; and it has just been offered, so as the badge.
  const waiter = newHome(null);
  writeFileSync(join(waiter, "update", "pending.json"), JSON.stringify({ version: "99.0.0", since: 1 }));
  writeFileSync(join(waiter, "update", "prompted.json"), JSON.stringify({ version: "99.0.0", at: Date.now() }));
  const usual = await chrome(`const usual = P.home; P.home = arg; return usual;`, waiter);
  try {
    let answer;
    mock.answer = (_req, res) => (answer = () => send(res, 200, release("0.4.0")));
    const home = newHome(null);
    const started = start({ home });
    await h.until(() => answer);
    const managed = { kind: "managed", version: "99.0.0", shown: "badge", badge: "zenius-update" };
    assert.deepEqual(await h.call("update.offer", { version: "99.0.0" }), { shown: "badge" });
    answer();
    assert.deepEqual(await started, managed);
    assert.deepEqual(kept(home), { attemptedAt: T0, ran: "0.3.0" });
    assert.deepEqual(await look(T0 + DAY), managed);
    assert.deepEqual(await h.call("update.withdraw", {}), { removed: true });
    assert.deepEqual(await look(T0 + 2 * DAY), NOTHING, "nor once the waiter has taken its release away");
    assert.equal(asked(), 1, "and there is no further check");
  } finally {
    await chrome(`P.home = arg;`, usual);
  }
});

test("a call to take the waiter's release away, with none up, stops no check", async () => {
  let answer;
  mock.answer = (_req, res) => (answer = () => send(res, 200, release("0.4.0")));
  const home = newHome();
  const started = start({ home });
  await h.until(() => answer);
  assert.deepEqual(await h.call("update.withdraw", {}), { removed: false });
  answer();
  assert.deepEqual(await started, badge("0.4.0"));
  mock.answer = release("0.4.1");
  assert.deepEqual(await look(T0 + DAY), badge("0.4.1"));
});

test("the state file is private, and one that's broken counts as none", async () => {
  for (const broken of ["", "{", "null", "7", "[]"]) {
    mock.requests.length = 0;
    mock.answer = release("0.3.0");
    const home = newHome(broken);
    assert.deepEqual(await start({ home, at: T0 + 1 }), NOTHING, JSON.stringify(broken));
    assert.equal(asked(), 1, `${JSON.stringify(broken)}: no attempt is known, so one is due`);
    assert.deepEqual(kept(home), { attemptedAt: T0 + 1, latest: "0.3.0", ran: "0.3.0" }, JSON.stringify(broken));
    assert.equal(statSync(join(home, "update", "check.json")).mode & 0o777, 0o600);
    assert.equal(statSync(join(home, "update")).mode & 0o777, 0o700);
  }
});

test("a field of the state file that isn't as zenius writes it counts as none, and the others count all the same", async t => {
  const popup = { series: "0.4", at: 1766558000000, how: "click" };
  const whole = { attemptedAt: T0, latest: "0.4.0", popup, told: { name: "run-0123abcd", command: "0.4" }, ran: "0.3.5" };
  // Text only: a number or a list reads as a version or a series too, and then can't be compared.
  const odd = {
    attemptedAt: ["today", null, [1766558000000]],
    latest: ["v0.4.0", "0.4", 0.4, ["0.4.0"]],
    popup: ["0.4", null, [], [popup], { ...popup, series: "0.4.0" }, { ...popup, at: undefined }, { ...popup, series: 0.4 }, { ...popup, series: ["0.4"] }],
    told: ["run-0123abcd", 7, null, {}, { command: "0.4" }, { name: 7 }, { name: "run-0123abcd", command: "0.4.0" }, { name: "run-0123abcd", command: 0.4 }],
    ran: ["0.3", 0.3, null, ["0.3.5"]],
  };
  for (const [name, values] of Object.entries(odd)) {
    for (const value of values) {
      await t.test(`${name}: ${JSON.stringify(value)}`, async () => {
        const home = newHome({ ...whole, [name]: value });
        const isAsked = name === "attemptedAt";
        await start({ home, running: "0.3.6", at: T0 + 1 });
        assert.equal(asked(), isAsked ? 1 : 0, "without the time of an attempt, one is due");
        const { [name]: _, ...others } = whole;
        assert.deepEqual(kept(home), { ...others, ...(isAsked && { attemptedAt: T0 + 1 }), ran: "0.3.6" });
      });
    }
  }
});

test("an attempt that can't be written down isn't made", async () => {
  const home = join(scratch, "no-update-folder");
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(home, "update"), "not a folder");
  assert.deepEqual(await start({ home }), NOTHING);
  assert.equal(asked(), 0);
});

test("nor is one on a full disk, where it's tried again each hour: each time nothing of it stays", async t => {
  const home = newHome();
  const file = join(home, "update", "check.json");
  // A part of its state file finds room, and then there's none.
  await chrome(
    `const io = Cu.getGlobalForObject(UC.UpdateCheck).IOUtils;
     const write = io.write;
     P.__room = () => (io.write = write);
     io.write = (path, bytes, ...rest) =>
       path.startsWith(arg) && bytes.length ? write(path, bytes.subarray(0, 5), ...rest).then(() => { throw new Error("a test's disk is full"); }) : write(path, bytes, ...rest);`,
    file
  );
  t.after(() => chrome(`P.__room();`));
  assert.deepEqual(await start({ home }), NOTHING);
  assert.deepEqual(await look(T0 + DAY / 24), NOTHING);
  assert.equal(asked(), 0);
  assert.deepEqual(readdirSync(join(home, "update")), ["check.json"]);
  assert.deepEqual(kept(home), QUIET);
  await chrome(`P.__room();`);
  assert.deepEqual(await look(T0 + DAY / 12), badge("0.4.0"), "with room again, it's made");
});

// The service's own check, over real restarts. ZENIUS_INSTALLED=1 has
// zen-dev.sh run the runtime that's in the profile, here this checkout's from
// the lane's last start, with an install record beside it and its version
// changed, as an update changes both.

const INSTALLED = { env: { ZENIUS_INSTALLED: "1" } };
/** A new service check starts at idle; wait for it, as `service.updateCheck`. */
const SERVICE_CHECK = `
for (const end = Date.now() + 20000; !service.updateCheck && Date.now() < end; ) await new Promise(r => win.setTimeout(r, 50));
const check = service.updateCheck;
`;

test("over restarts: a release's install checks, and the badge and row come back from its state file with no request before the day is up", async t => {
  const home = await h.chrome(`return service.paths.home;`);
  const profile = await h.chrome(`return PathUtils.profileDir;`);
  const file = join(home, "update", "check.json");
  const record = join(profile, "chrome/JS/zenius/install.json");
  const util = join(profile, "chrome/JS/zenius/modules/util.sys.mjs");
  const install = (version, from) => {
    const source = readFileSync(util, "utf8");
    const changed = source.replace(/^(export const RUNTIME_VERSION = ").*(";)$/m, `$1${version}$2`);
    assert.ok(changed.includes(`export const RUNTIME_VERSION = "${version}";`));
    writeFileSync(util, changed);
    writeFileSync(record, JSON.stringify({ runtimeVersion: version, protocol: 1, commit: "0123456", from, installedAt: "2026-12-24T00:00:00Z", profile }));
  };
  // What an install needs is the test's own too: the text about Zen's systemd
  // unit, and the Node that the last install recorded.
  const cgroup = join(scratch, "cgroup");
  const CGROUP = "zenius.dev.updateCgroup";
  const unit = name => writeFileSync(cgroup, inUnit(name));
  // Zen finds what asks systemd on its PATH, past parts of that which aren't whole paths.
  const asks = systemctl("systemd 255");
  const WITH_SYSTEMD = { env: { ...INSTALLED.env, PATH: `~/bin::${dirname(asks.path)}:${process.env.PATH}` } };
  const link = join(home, "agents", "node");
  const recordNode = () => {
    mkdirSync(join(home, "agents"), { recursive: true, mode: 0o700 });
    symlinkSync(join(nodeFolder("24.22.2"), "node"), link);
  };
  const prefs = { [CHECK]: true, [DEV_URL]: mock.url, [CGROUP]: cgroup };
  /** What the app menu shows, with its row's words, and why it's the command when it is. */
  const seen = async (code, arg) => ({
    ...(await chrome(
      `${SERVICE_CHECK}
       ${code}
       const row = win.document.getElementById("appMenu-zenius-update-banner") ?? win.PanelUI.mainView.querySelector("#appMenu-zenius-update-banner");
       return { told: told(), row: { hidden: row?.hidden, label: row?.getAttribute("label") } };`,
      arg
    )),
    why: h.instanceLog(/takes the command here, not a click: /).map(line => line.split("not a click: ")[1]),
  });
  const byCommand = why => ({ told: badge("0.4.0"), row: { hidden: false, label: "zenius 0.4.0 is out \u2014 copy install command" }, why: [why] });
  const byClick = { told: badge("0.4.0"), row: { hidden: false, label: "zenius 0.4.0 ready \u2014 quit and update" }, why: [] };
  t.after(async () => {
    // The checkout's runtime again, for the tests after this one.
    await h.restart();
    await h.chrome(`Services.prefs.clearUserPref(arg);`, CGROUP);
    rmSync(file, { force: true });
    for (const name of readdirSync(join(home, "update")).filter(name => /^(0\.4\.0-[0-9a-f]{8}(\.json)?|run-[0-9a-f]{8})$/.test(name))) {
      rmSync(join(home, "update", name), { recursive: true });
    }
    for (const name of readdirSync(home).filter(name => /^(helpers|release|run-[0-9a-f]{8}\.job)$/.test(name))) {
      rmSync(join(home, name), { recursive: true });
    }
    rmSync(link, { force: true });
  });
  mkdirSync(join(home, "update"), { recursive: true, mode: 0o700 });
  for (const name of ["prompted.json", "pending.json"]) {
    rmSync(join(home, "update", name), { force: true });
  }
  writeFileSync(file, JSON.stringify(TOLD), { mode: 0o600 });
  putRelease(home, "0.3.0");

  await t.test("a release's install starts the check, and the first request waits; a Zen in a systemd service that ends with it gets the command", async () => {
    install("0.3.0", "release");
    unit("app-zen@1f2e.service");
    recordNode();
    await h.restart(prefs, WITH_SYSTEMD);
    const first = await chrome(`${SERVICE_CHECK} await check.look(); return { running: check.running, home: check.home, waits: check.firstMs, told: told() };`);
    assert.deepEqual(first, { running: "0.3.0", home, waits: 120000, told: NOTHING });
    assert.equal(asked(), 0);
    assert.deepEqual(await seen(`check.firstMs = 0; await check.look();`), byCommand("Zen runs as a systemd service, which would end the script with it"));
    assert.equal(asked(), 1, "its wait over, it asks");
    assert.equal(kept(home).latest, "0.4.0");
    assert.deepEqual([...new Set(asks.asked())], ["--user show --property=ExitType --value -- app-zen@1f2e.service"], "what systemd was asked");
  });

  await t.test("the next start shows the badge and the row, and asks nothing; with no Node on record it's the command", async () => {
    unit("app-gnome-zen-4242.scope");
    rmSync(link);
    await h.restart(prefs, INSTALLED);
    assert.deepEqual(await seen(`check.firstMs = 0; await check.look();`), byCommand("the Node that the last install recorded isn't there with its npm"));
    assert.equal(asked(), 0);
  });

  await t.test("and with a Node on record it's the click, also in the service that KDE makes for it", async () => {
    unit(KDE_SERVICE);
    recordNode();
    await h.restart(prefs, WITH_SYSTEMD);
    assert.deepEqual(await seen(`check.firstMs = 0; await check.look();`), byClick);
    assert.equal(asked(), 0);
    assert.deepEqual(namesOf(home, "run"), [], "no quit so far had a release for a click");
    assert.equal(await h.chrome(`return Cu.isESModuleLoaded("chrome://userscripts/content/zenius/modules/updaterun.sys.mjs");`), false, "what installs it loads as Zen quits");
  });

  await t.test("that quit installs it, and Zen stays closed after it; still zenius 0.3.0, the next start asks again once the day is over", async () => {
    unit("app-gnome-zen-4242.scope");
    await h.restart(prefs, INSTALLED);
    assert.deepEqual(await installs(home), [{ version: "0.4.0", reopen: false }]);
    assert.deepEqual(await seen(`check.firstMs = 0; await check.look();`), byClick);
    assert.equal(asked(), 0);
    assert.deepEqual(await seen(`const later = Date.now() + arg; check.now = () => later; await check.look();`, DAY), byClick);
    assert.equal(asked(), 1, "a day later it does");
  });

  await t.test("a start as that series shows nothing", async () => {
    install("0.4.0", "release");
    writeFileSync(file, JSON.stringify({ ...QUIET, attemptedAt: Date.now(), latest: "0.4.0" }));
    await h.restart(prefs, INSTALLED);
    assert.deepEqual(await chrome(`${SERVICE_CHECK} check.firstMs = 0; await check.look(); return { running: check.running, told: told() };`), {
      running: "0.4.0",
      told: NOTHING,
    });
    assert.equal(asked(), 0);
  });

  await t.test("a checkout's install never checks, and loads none of it", async () => {
    install("0.3.0", "checkout");
    writeFileSync(file, JSON.stringify({ ...QUIET, latest: "0.4.0" }));
    await h.restart(prefs, INSTALLED);
    const checkout = await h.chrome(
      // Past the idle task that would have started it: the hub's is queued just before it.
      `for (const end = Date.now() + 20000; !service.hubServer && Date.now() < end; ) await new Promise(r => win.setTimeout(r, 50));
       await new Promise(r => Services.tm.idleDispatchToMainThread(r, 10000));
       return {
         hub: !!service.hubServer,
         check: service.updateCheck,
         loaded: Cu.isESModuleLoaded("chrome://userscripts/content/zenius/modules/updatecheck.sys.mjs"),
         install: service.install,
         listed: Services.prefs.getDefaultBranch("").getBoolPref(arg, false),
       };`,
      CHECK
    );
    assert.deepEqual(checkout, {
      hub: true,
      check: null,
      loaded: false,
      install: { commit: "0123456", installedAt: "2026-12-24T00:00:00Z" },
      listed: true,
    });
    assert.equal(asked(), 0);
  });
});
