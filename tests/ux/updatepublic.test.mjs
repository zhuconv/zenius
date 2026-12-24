// The update prompt's public way (ui/updateprompt.sys.mjs): zenius's own
// daily check has a new x.y ready (modules/updatecheck.sys.mjs, whose schedule
// is the core suite's, tests/core/update-check.test.mjs). It takes the place
// that an installer's waiter offers its releases in
// (tests/ux/updateprompt.test.mjs): the doorhanger once for a new x.y and at
// most once a week, then Zen's update badge and the menu's row. Quit and
// update stubs the quit here (tests/core/update-quit-public.test.mjs quits
// for real), and a release that a click can't install gives its command to
// copy. One whose last install failed says so, in a popup once and in the menu's
// row, and one whose install didn't finish has a popup at each start. There's a
// button more in that, to put the old release back, and in the other one where
// neither a quit nor a click may ever do, to copy the command.
// A waiter's offer takes its place for good, and nothing else that calls
// zenius does. Every release is ready here as soon as GitHub names it
// (tests/core/update-ready.test.mjs is about that).
import assert from "node:assert/strict";
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { release, sha256, startReleases, updateHelper } from "../fixtures/releases.mjs";
import { IN_MENU } from "../lib/app-menu.mjs";
import { EARLIER, GONE, jobOf, makeRun, recordText } from "../lib/update-runs.mjs";
import { setup } from "./lib.mjs";

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const T0 = Date.now();
const CHECK = "zenius.update.check";
const DEV_URL = "zenius.dev.updateCheckURL";
// Zen's default restores the session; the dev profile's user.js says 0.
const PAGE = "browser.startup.page";
const PRE = `
const UC = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/updatecheck.sys.mjs");
const UP = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/updateprompt.sys.mjs");
const { AppMenuNotifications: AMN } = ChromeUtils.importESModule("resource://gre/modules/AppMenuNotifications.sys.mjs");
const P = UP.updatePrompt;
// \`win\` is the window that was in front last: this is the one the tests started in.
const first = P.__win ?? win;
const popup = (w = win) => w.document.getElementById("appMenu-zenius-update-notification");
${IN_MENU}
const ownButton = (w = win) => popup(w).querySelector("#zenius-update-own");
const panelOpen = () => win.PanelUI.notificationPanel.state === "open";
/** The check that the service starts on a release's install, on this home at the time \`at\`. */
const newCheck = ({ home, at, running = "0.3.0" }) => {
  const check = (P.__check = new UC.UpdateCheck({ home, running }));
  Object.assign(check, { firstMs: 0, now: () => at, zenUpdateWaits: async () => P.__zenWaits });
  Object.assign(check.release, { get: async () => {}, look: async version => P.__look(version), tidy: async () => {}, whyNoScript: async () => null });
  check.run.now = () => arg.at ?? Date.now();
  return check;
};
/** What the user sees of it: the doorhanger, or the badge, and the row in the app menu. */
const seen = async () => {
  if (P.state().shown === "prompt") await until(panelOpen);
  else await until(() => win.PanelUI.notificationPanel.state === "closed");
  return {
    kind: P.kind,
    doorhanger: panelOpen() && !popup().hidden ? popup().getAttribute("label") : null,
    badge: win.PanelUI.menuButton.getAttribute("badge-status"),
    row: row() && !row().hidden ? row().getAttribute("label") : null,
  };
};
const openWindow = async () => {
  const w = win.OpenBrowserWindow();
  await new Promise(r => w.addEventListener("load", r, { once: true }));
  await w.delayedStartupPromise;
  await w.gZenWorkspaces.promiseInitialized;
  await until(() => !!popup(w));
  await sleep(300);
  return w;
};
const closeWindow = async w => {
  const gone = new Promise(r => w.addEventListener("unload", r, { once: true }));
  w.close();
  await gone;
  first.focus();
  await sleep(300);
};
`;
const NOTHING = { kind: null, doorhanger: null, badge: null, row: null };
const rowFor = version => `zenius ${version} ready \u2014 quit and update`;
const doorhanger = version => ({ kind: "public", doorhanger: `zenius ${version} is ready`, badge: null, row: rowFor(version) });
const badge = version => ({ kind: "public", doorhanger: null, badge: "zenius-update", row: rowFor(version) });
/** The same, for a release that a click can't install. */
const commandRow = version => `zenius ${version} is out \u2014 copy install command`;
const commandDoorhanger = version => ({ kind: "public", doorhanger: `zenius ${version} is out`, badge: null, row: commandRow(version) });
const commandBadge = version => ({ kind: "public", doorhanger: null, badge: "zenius-update", row: commandRow(version) });

let h;
let mock;
let scratch;
let homes = 0;
const chrome = (code, arg = {}) => h.client.call("dev.evalChrome", { code: `${PRE}\n${code}`, arg });

/** Waits until `check` gives true, here and not in Zen. */
async function until(check, ms = 5000) {
  for (const end = Date.now() + ms; !(await check()); ) {
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${check}`);
    }
    await new Promise(r => setTimeout(r, 25));
  }
}

/** A zenius home of one case's own, with this check.json in it. */
function newHome(state = {}) {
  const home = join(scratch, `home-${++homes}`);
  mkdirSync(join(home, "update"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, "update", "check.json"), JSON.stringify(state), { mode: 0o600 });
  return home;
}
const kept = home => JSON.parse(readFileSync(join(home, "update", "check.json"), "utf8"));
/** The popup's record, written as the doorhanger comes up. It's one with the click, unless `how` says that it was the command's. */
const popped = async (home, { how = "click", ...popup }) => {
  const want = { ...popup, how };
  await until(() => JSON.stringify(kept(home).popup) === JSON.stringify(want)).catch(() => {});
  assert.deepEqual(kept(home).popup, want);
};
/** The names of the files that mark a click, one for each. */
const markers = home => readdirSync(join(home, "update")).filter(name => /^click-[0-9a-f]{8}\.json$/.test(name));
/**
 * What the click's marker holds beside its own name, or null without one, and
 * its mode. There's one at most here, and never the waiter's, which isn't this
 * way's. The prompt can take the marker away at any moment, so all of it comes
 * from the file as it was opened. One that's still being written counts as none.
 */
const marker = home => {
  assert.equal(existsSync(join(home, "update", "quit.json")), false, "no marker for a waiter");
  const names = markers(home);
  assert.ok(names.length <= 1, names.join(", "));
  let fd;
  try {
    fd = names.length ? openSync(join(home, "update", names[0])) : null;
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  if (!fd) {
    return null;
  }
  try {
    const text = readFileSync(fd, "utf8");
    if (!text) {
      return null;
    }
    const { click, ...holds } = JSON.parse(text);
    assert.equal(`${click}.json`, names[0], "the marker names itself");
    return { ...holds, mode: (fstatSync(fd).mode & 0o777).toString(8) };
  } finally {
    closeSync(fd);
  }
};
/**
 * No click counts any more: its marker is gone, or goes in a moment. It has to
 * have been written by now. A click can also be over before that, with its file
 * still to come: there holdMarker makes the order certain.
 */
const assertForgotten = async (home, why) => {
  await until(() => markers(home).length === 0).catch(() => {});
  assert.deepEqual(markers(home), [], why);
};
const seconds = at => Math.floor(at / 1000);

/**
 * Zen starts, as zenius 0.3.0 on this home at the time `at`: everything of
 * an earlier start goes, and the check makes its first pass. Then what the
 * user sees.
 */
const start = (home, at = T0, running = "0.3.0") =>
  chrome(
    `P.__check?.stop();
     P.uninstall();
     P.home = arg.home;
     await newCheck(arg).start();
     return seen();`,
    { home, at, running }
  );
/** GitHub names `version` now, and Zen runs on to `at`. */
const check = (version, at) => {
  mock.answer = release(version);
  return chrome(`P.__check.now = () => arg; await P.__check.look(); return seen();`, at);
};
/** The user presses one of the doorhanger's buttons: Zen's two, or zenius's "own". */
const press = which => chrome(`await until(panelOpen); (arg === "own" ? ownButton() : popup()[arg]).click(); return seen();`, which);
/** How the quit goes from here on: true and false as Zen answers, "throws", or "asks" for a question that stays up until settle(). */
const quits = how =>
  chrome(
    `P.__quits = [];
     P.__answer = null;
     P.quitZen = w => {
       P.__quits.push(w === first ? "first window" : "second window");
       if (arg === "throws") throw new Error("a test's quit throws");
       if (arg !== "asks") return arg;
       Services.tm.spinEventLoopUntil("zenius's test: a question is up", () => P.__answer !== null);
       return P.__answer;
     };`,
    how
  );
/** The windows whose quit was asked for so far. */
const asked = () => chrome(`return P.__quits;`);
/** Every copied command so far. */
const copied = () => chrome(`return P.__copied;`);
/**
 * The first write of a click's marker waits from here on until the test lets it
 * go, with P.__held(). Once P.__written is true, the file has been made.
 */
const holdMarker = async t => {
  await chrome(
    `const io = Cu.getGlobalForObject(UC.UpdateCheck).IOUtils;
     const write = io.write;
     P.__written = false;
     P.__held = null;
     P.__unhold = () => (io.write = write);
     io.write = (path, ...rest) => {
       if (!PathUtils.filename(path).startsWith("click-")) return write(path, ...rest);
       io.write = write;
       return new Promise(resolve => (P.__held = resolve)).then(() => write(path, ...rest)).finally(() => (P.__written = true));
     };`
  );
  t.after(() => chrome(`P.__unhold(); P.__held?.();`));
};

before(async () => {
  h = await setup();
  scratch = mkdtempSync(join(tmpdir(), "zenius-public-"));
  mock = await startReleases();
  await chrome(
    `P.__win = win;
     P.__home = P.home;
     P.__quitZen = P.quitZen;
     P.__copy = P.copy;
     P.__page = Services.prefs.prefHasUserValue(arg.page) ? Services.prefs.getIntPref(arg.page) : null;
     Services.prefs.setIntPref(arg.page, 3);
     Services.prefs.setStringPref(arg.url, arg.to);
     win.focus();
     await sleep(300);`,
    { url: DEV_URL, to: mock.url, page: PAGE }
  );
});
beforeEach(async () => {
  mock.reset();
  mock.answer = release("0.4.0");
  // What a test that failed may have left: a question, a window over Zen's,
  // where no doorhanger opens, one more of Zen's own, or the stand-in for
  // Zen's update.
  await chrome(`
    P.__answer = false;
    P.__front?.close();
    delete P.__front;
    for (const other of Services.wm.getEnumerator("navigator:browser")) {
      if (other !== P.__win) other.close();
    }
    AMN.removeNotification("update-restart");
  `);
  await chrome(
    `if (Services.focus.activeWindow !== win) {
       win.focus();
       await until(() => Services.focus.activeWindow === win);
     }
     P.__copied = [];
     P.copy = text => P.__copied.push(text);
     P.__zenWaits = false;
     P.__usualLook = version => ({ version, how: "click", node: "/node/bin" });
     P.__look = P.__usualLook;
     Services.prefs.setBoolPref(arg, true);`,
    CHECK
  );
  await quits(false);
});
after(async () => {
  await chrome(
    `P.__answer = false;
     P.__check?.stop();
     P.uninstall();
     AMN.removeNotification("update-restart");
     P.__front?.close();
     if (P.__home) P.home = P.__home;
     if (P.__quitZen) P.quitZen = P.__quitZen;
     if (P.__copy) P.copy = P.__copy;
     if (P.__page === null) Services.prefs.clearUserPref(arg.page);
     else if (P.__page !== undefined) Services.prefs.setIntPref(arg.page, P.__page);
     // Off again, as the dev profile has it (scripts/dev/no-outside-traffic.js).
     Services.prefs.setBoolPref(arg.check, false);
     Services.prefs.clearUserPref(arg.url);
     for (const p of win.document.querySelectorAll("panel, menupopup")) if (p.state === "open" || p.state === "showing") p.hidePopup();`,
    { check: CHECK, url: DEV_URL, page: PAGE }
  ).catch(() => {});
  await mock?.close();
  await h?.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** The words as they're drawn: the doorhanger's, and the row's on both of Zen's looks. */
const words = () =>
  chrome(`
    const pn = popup();
    const r = row();
    return {
      title: pn.getAttribute("label"),
      text: pn.querySelector("#zenius-update-description").textContent,
      main: [pn.button.getAttribute("label") ?? pn.button.label, pn.getAttribute("buttonaccesskey")],
      second: [pn.secondaryButton.getAttribute("label") ?? pn.secondaryButton.label, pn.getAttribute("secondarybuttonaccesskey")],
      row: r.getAttribute("label"),
      nova: [r.querySelector(".appMenu-update-banner-title").textContent, r.querySelector(".appMenu-update-banner-description").textContent],
    };
  `);

test("a new x.y comes up as the doorhanger, with the managed offer's layout, words that hold for it, and Zen's update icon", async () => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  const drawn = {
    title: "zenius 0.4.0 is ready",
    text: "It installs when Zen quits. Quit now, and Zen opens again by itself once that's done, with your tabs and windows.",
    main: ["Quit and update", "Q"],
    second: ["Not now", "N"],
    row: rowFor("0.4.0"),
    nova: ["Quit to update zenius", "Zen reopens by itself, with your tabs."],
  };
  assert.deepEqual(await words(), drawn);
  assert.match(await chrome(`return win.getComputedStyle(popup().querySelector(".popup-notification-icon")).backgroundImage;`), /update-badge\.svg/);
  await popped(home, { series: "0.4", at: T0 });

  // The tabs only where Zen's setting brings them back.
  await chrome(`Services.prefs.setIntPref(arg, 1);`, PAGE);
  try {
    await start(newHome());
    assert.deepEqual(await words(), { ...drawn, text: "It installs when Zen quits. Quit now, and Zen opens again by itself once that's done.", nova: ["Quit to update zenius", "Zen reopens by itself."] });
  } finally {
    await chrome(`Services.prefs.setIntPref(arg, 3);`, PAGE);
  }
});

test("a patch shows nothing: no doorhanger, no badge and no row", async () => {
  mock.answer = release("0.3.1");
  assert.deepEqual(await start(newHome()), NOTHING);
  assert.equal(mock.requests.length, 1);
});

test("Not now leaves the badge and the row, also after a restart; a newer patch only changes their words", async () => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  assert.deepEqual(await press("secondaryButton"), badge("0.4.0"));
  await popped(home, { series: "0.4", at: T0 });
  assert.deepEqual(await start(home, T0 + 1000), badge("0.4.0"), "a restart");
  assert.equal(mock.requests.length, 1, "with no request");
  assert.deepEqual(await check("0.4.2", T0 + DAY), badge("0.4.2"));
  assert.deepEqual(await check("0.4.3", T0 + 30 * DAY), badge("0.4.3"), "a month later too");
  assert.deepEqual(await start(home, T0 + 30 * DAY + 1), badge("0.4.3"));
  assert.deepEqual(await start(home, T0 + 30 * DAY + 2, "0.4.0"), NOTHING, "once the user runs that series");
  assert.deepEqual(await asked(), [], "none of it quits Zen");
  assert.equal(marker(home), null, "and nothing passes for a click");
});

test("Quit and update leaves the click's marker, then quits; a quit that's called off takes it back, and the next click asks again", async () => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  const left = { version: "0.4.0", at: seconds(T0), reopen: true, mode: "600" };
  const click = async how => {
    await quits(how);
    await chrome(`AMN.callMainAction(win, P.current, false);`);
    await until(async () => (await asked()).length === 1);
  };
  const calledOff = async why => {
    await until(() => marker(home) === null);
    assert.deepEqual(await chrome(`return seen();`), badge("0.4.0"), why);
  };
  // Called off at once, by the popup's own button.
  assert.deepEqual(await press("button"), badge("0.4.0"));
  await until(async () => (await asked()).length === 1);
  assert.deepEqual(await asked(), ["first window"], "the quit gets the click's window");
  await calledOff("a quit that's refused");
  await click("throws");
  await calledOff("a quit that throws");
  // Only a question leaves time to see the marker.
  await click("asks");
  assert.deepEqual(marker(home), left, "while the quit isn't settled");
  await chrome(`P.__answer = false;`);
  await calledOff("a question the user answers so that Zen stays open");
  // Quitting.
  await click(true);
  await new Promise(r => setTimeout(r, 300));
  assert.deepEqual(marker(home), left, "it stays for the install");
});

test("the app menu's row does what Quit and update does, and closes the menu", async () => {
  const home = newHome({ attemptedAt: T0, latest: "0.4.0", popup: { series: "0.4", at: T0 } });
  assert.deepEqual(await start(home), badge("0.4.0"));
  const shown = await chrome(`
    return inMenu(win, async () => {
      const shown = { connected: row().isConnected, hidden: row().hidden, label: row().getAttribute("label") };
      row().click();
      await until(() => win.PanelUI.panel.state === "closed");
      return shown;
    });
  `);
  assert.deepEqual(shown, { connected: true, hidden: false, label: rowFor("0.4.0") });
  await until(async () => (await asked()).length === 1);
  await until(() => marker(home) === null);
  assert.deepEqual(await chrome(`return seen();`), badge("0.4.0"));
});

test("one click at a time, from whatever window: another asks nothing of Zen until the first one's quit is settled", async () => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  await quits("asks");
  // A double press on the button, while the doorhanger is still there.
  await chrome(`await until(panelOpen); popup().button.click(); popup().button.click();`);
  await until(async () => (await asked()).length === 1);
  // The badge, the row and the doorhanger's own action, in both windows.
  await chrome(`
    P.__second = await openWindow();
    for (const w of [first, P.__second]) {
      await inMenu(w, async () => row(w).click());
      AMN.callMainAction(w, P.current, true);
      await sleep(100);
    }
  `);
  assert.deepEqual(await asked(), ["first window"]);
  assert.deepEqual(marker(home), { version: "0.4.0", at: seconds(T0), reopen: true, mode: "600" }, "the first click still counts");

  // Called off, it's forgotten, and a click in the other window asks again.
  await chrome(`P.__answer = false;`);
  await until(() => marker(home) === null);
  await quits("asks");
  await chrome(`await inMenu(P.__second, async () => row(P.__second).click());`);
  await until(async () => (await asked()).length === 1);
  assert.deepEqual(await asked(), ["second window"]);
  // This time Zen quits, and no later click counts either.
  await chrome(`P.__answer = true; await sleep(300); AMN.callMainAction(first, P.current, true); await sleep(300); await closeWindow(P.__second); delete P.__second;`);
  assert.equal((await asked()).length, 1);
  assert.notEqual(marker(home), null);
});

test("while a click is under way, a check changes nothing on offer; afterwards it does", async () => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  await popped(home, { series: "0.4", at: T0 });
  await chrome(`P.__tidied = []; P.__check.release.tidy = async kept => P.__tidied.push(kept);`);
  await quits("asks");
  await chrome(`await until(panelOpen); popup().button.click();`);
  await until(async () => (await asked()).length === 1);
  assert.deepEqual(await check("0.4.1", T0 + DAY), badge("0.4.0"));
  assert.equal(kept(home).attemptedAt, T0 + DAY, "the check did ask");
  assert.deepEqual(await chrome(`return P.__tidied;`), [], "and leaves the files that the quit installs");
  await chrome(`P.__answer = false;`);
  await until(() => marker(home) === null);
  assert.deepEqual(await check("0.4.1", T0 + 2 * DAY), badge("0.4.1"));
  assert.deepEqual(await chrome(`return P.__tidied;`), ["0.4.1"]);
});

test("a click looks again whether a quit would install the release: if not, Zen stays open, and the offer goes or gives the command", async () => {
  // Its files are gone, or changed.
  let home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  await chrome(`P.__look = () => null;`);
  await chrome(`popup().button.click();`);
  await until(async () => (await chrome(`return P.kind;`)) === null);
  assert.deepEqual(await chrome(`return seen();`), NOTHING);
  await assertForgotten(home);

  // Zen's own update came first.
  home = newHome();
  await chrome(`P.__look = version => ({ version, how: "click", node: "/node/bin" });`);
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  await chrome(`P.__zenWaits = true; popup().button.click();`);
  await until(async () => (await chrome(`return P.kind;`)) === null);
  await assertForgotten(home);

  // Its Node is gone.
  home = newHome();
  await chrome(`P.__zenWaits = false;`);
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  await popped(home, { series: "0.4", at: T0 });
  await chrome(`P.__look = version => ({ version, how: "command", why: "a test" }); popup().button.click();`);
  await until(async () => (await chrome(`return P.state().shown === "prompt" && popup().getAttribute("label");`)) === "zenius 0.4.0 is out");
  assert.deepEqual(await chrome(`return seen();`), commandDoorhanger("0.4.0"));
  await assertForgotten(home);
  await chrome(`await sleep(200);`);
  assert.equal(kept(home).popup.how, "click", "they have been told that a quit installs it, for when one can again");
  assert.deepEqual(await asked(), []);
  assert.deepEqual(await copied(), [], "that click copied nothing");
});

test("a click that finds a waiter's file quits nothing: the offer goes, and the check is over", async () => {
  for (const name of ["pending.json", "prompted.json"]) {
    mock.answer = release("0.4.0");
    mock.requests.length = 0;
    const home = newHome();
    assert.deepEqual(await start(home), doorhanger("0.4.0"));
    await popped(home, { series: "0.4", at: T0 });
    // An installer's waiter begins, and hasn't called Zen yet.
    writeFileSync(join(home, "update", name), JSON.stringify({ version: "0.3.1", since: 1 }));
    await chrome(`popup().button.click(); await until(() => !P.quitting);`);
    assert.deepEqual(await chrome(`return seen();`), NOTHING, name);
    assert.deepEqual(await asked(), [], name);
    await assertForgotten(home, name);
    assert.deepEqual(await check("0.5.0", T0 + DAY), NOTHING, `${name}: a day later too`);
    assert.equal(mock.requests.length, 1, `${name}: with no further request`);
  }
});

test("a click whose look the switch ends, off or off and on again, changes nothing, whatever that look says in the end", async () => {
  for (const found of ["nothing", "a click", "the command"]) {
    for (const again of [false, true]) {
      const which = `${found}, ${again ? "off and on again" : "off"}`;
      const home = newHome();
      await chrome(`P.__look = P.__usualLook;`);
      assert.deepEqual(await start(home), doorhanger("0.4.0"), which);
      await popped(home, { series: "0.4", at: T0 });
      await quits(true);
      await chrome(`
        P.__held = null;
        P.__look = () => new Promise(resolve => (P.__held = resolve));
        popup().button.click();
        await until(() => P.__held);
      `);
      assert.equal(await chrome(`return P.quitting;`), true, which);
      await chrome(`P.__look = P.__usualLook; Services.prefs.setBoolPref(arg, false); await until(() => !P.quitting);`, CHECK);
      assert.deepEqual(await chrome(`return seen();`), NOTHING, `${which}: that click is over at once`);
      const up = again ? badge("0.4.0") : NOTHING;
      if (again) {
        await chrome(`Services.prefs.setBoolPref(arg, true); await P.__check.look();`, CHECK);
        assert.deepEqual(await chrome(`return seen();`), up, which);
      }
      await chrome(`P.__held(${{ nothing: "null", "a click": `P.__usualLook("0.4.0")`, "the command": `{ version: "0.4.0", how: "command", why: "a test" }` }[found]}); await sleep(200);`);
      assert.deepEqual(await chrome(`return seen();`), up, `${which}: its look's answer comes too late`);
      assert.deepEqual(await asked(), [], which);
      await assertForgotten(home, which);
      await chrome(`Services.prefs.setBoolPref(arg, true);`, CHECK);
    }
  }
});

test("a click that the switch ends while its marker is still being written: no quit comes of it, no marker stays, and the offer is there again", async t => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  await popped(home, { series: "0.4", at: T0 });
  await quits(true);
  await holdMarker(t);
  await chrome(`popup().button.click(); await until(() => P.__held);`);
  assert.equal(await chrome(`return P.quitting;`), true);
  await chrome(`Services.prefs.setBoolPref(arg, false); await until(() => !P.quitting);`, CHECK);
  assert.deepEqual(await chrome(`return seen();`), NOTHING, "that click is over at once");
  await chrome(`Services.prefs.setBoolPref(arg, true); await P.__check.look();`, CHECK);
  assert.deepEqual(await chrome(`return seen();`), badge("0.4.0"), "and the offer is up again, with the write still waiting");
  assert.deepEqual(markers(home), []);

  await chrome(`P.__held(); await until(() => P.__written); await sleep(500);`);
  assert.deepEqual(await asked(), [], "no quit comes of that click");
  await assertForgotten(home);
  assert.deepEqual(await chrome(`return seen();`), badge("0.4.0"));
  // And a click on the offer that's there now is one like any other.
  await chrome(`AMN.callMainAction(win, P.current, false); await until(() => P.__quits.length);`);
  assert.equal(marker(home).version, "0.4.0");
});

test("Zen is asked to quit while a click looks, and nothing comes of it: the click is over within moments, and its look asks for no quit later", async () => {
  // Called off by whoever asked, as a program that hears of it may; asked for
  // by someone who then doesn't quit Zen; or for a restart, which isn't the click's quit.
  const requests = { "called off": [true, ""], "nothing follows": [false, ""], "a restart": [false, "restart"] };
  for (const [what, [no, how]] of Object.entries(requests)) {
    const home = newHome();
    await chrome(`P.__look = P.__usualLook;`);
    assert.deepEqual(await start(home), doorhanger("0.4.0"), what);
    await popped(home, { series: "0.4", at: T0 });
    await quits(true);
    await chrome(`
      P.__held = null;
      P.__look = () => new Promise(resolve => (P.__held = resolve));
      popup().button.click();
      await until(() => P.__held);
    `);
    assert.equal(marker(home).version, "0.4.0", what);
    const took = await chrome(
      `const request = Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool);
       const from = Date.now();
       Services.obs.notifyObservers(request, "quit-application-requested", arg.how);
       request.data = arg.no;
       await until(() => !P.quitting);
       return Date.now() - from;`,
      { no, how }
    );
    // A request has a second for its question or its quit to come.
    assert.ok(what === "nothing follows" ? took >= 1000 : took < 1000, `${what}: ${took} ms`);
    await assertForgotten(home, what);
    await chrome(`P.__held(P.__usualLook("0.4.0")); await sleep(300);`);
    assert.deepEqual(await asked(), [], what);
    assert.deepEqual(await chrome(`return seen();`), badge("0.4.0"), `${what}: the release stays on offer`);
  }
});

test("a click whose marker can't be written doesn't quit Zen, and the next one can", async () => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  await popped(home, { series: "0.4", at: T0 });
  await quits(true);
  // zenius writes through no link in its own folder.
  const [update, elsewhere] = [join(home, "update"), join(home, "elsewhere")];
  renameSync(update, elsewhere);
  symlinkSync(elsewhere, update);
  await chrome(`popup().button.click(); await until(() => !P.quitting);`);
  assert.deepEqual(await asked(), []);
  assert.deepEqual(await chrome(`return seen();`), badge("0.4.0"));
  assert.deepEqual(readdirSync(elsewhere), ["check.json"]);
  rmSync(update);
  renameSync(elsewhere, update);
  await chrome(`AMN.callMainAction(win, P.current, false); await until(() => P.__quits.length);`);
  assert.equal(marker(home).version, "0.4.0");
});

test("a tab that can't be asked whether its page waits for an answer ends the click: no quit comes of it, nothing of it stays, and the next one quits Zen", async t => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  await popped(home, { series: "0.4", at: T0 });
  await quits(true);
  await holdMarker(t);
  // As one without a frame would be.
  await chrome(
    `const browser = win.gBrowser.selectedBrowser;
     P.__askable = () => delete browser.getInPermitUnload;
     browser.getInPermitUnload = () => { throw new Error("a test's tab can't be asked"); };`
  );
  t.after(() => chrome(`P.__askable();`));
  const observers = () => chrome(`return [...Services.obs.enumerateObservers("quit-application-requested")].length;`);
  const before = await observers();
  // That click is over at once, with its marker still to be written.
  await chrome(`popup().button.click(); await until(() => P.__held && !P.quitting);`);
  assert.deepEqual(markers(home), []);
  await chrome(`P.__held(); await until(() => P.__written);`);
  assert.deepEqual(await asked(), []);
  await assertForgotten(home);
  assert.deepEqual(await chrome(`return seen();`), badge("0.4.0"), "the release stays on offer");
  assert.equal(await observers(), before, "nothing listens for quits any more");
  await chrome(`P.__askable(); AMN.callMainAction(win, P.current, false); await until(() => P.__quits.length);`);
  assert.equal(marker(home).version, "0.4.0");
});

test("a command given because the Node on record was late lasts until the next look, by a pass or a click; any other lasts until a popup may come", async () => {
  /** The check's look from here on: the click, the command, or the command for a Node that was late. Each is counted. */
  const says = found =>
    chrome(
      `P.__looks = 0;
       P.__look = version => {
         P.__looks++;
         return arg === "click" ? P.__usualLook(version) : { version, how: "command", why: "a test", ...(arg === "late" ? { late: true } : {}) };
       };`,
      found
    );
  /** A pass that isn't due for an attempt, as each hour's: what the user sees after it, and how many looks it took. */
  const pass = () => chrome(`await P.__check.look(); return [await seen(), P.__looks];`);
  await says("late");
  assert.deepEqual(await start(newHome({ attemptedAt: T0, latest: "0.4.0", popup: { series: "0.4", at: T0 } })), commandBadge("0.4.0"));
  await says("late");
  assert.deepEqual(await pass(), [commandBadge("0.4.0"), 1], "a pass looks again");
  await says("click");
  assert.deepEqual(await pass(), [badge("0.4.0"), 1]);
  assert.deepEqual(await pass(), [badge("0.4.0"), 1], "and once a click can install it, no pass does");

  await says("late");
  await chrome(`AMN.callMainAction(win, P.current, false); await until(() => !P.quitting);`);
  assert.deepEqual(await chrome(`return seen();`), commandDoorhanger("0.4.0"), "a click finds it late");
  await says("click");
  assert.deepEqual(await pass(), [doorhanger("0.4.0"), 1]);

  await says("command");
  assert.deepEqual(await start(newHome({ attemptedAt: T0, latest: "0.4.0", popup: { series: "0.4", at: T0 } })), commandBadge("0.4.0"));
  await says("click");
  assert.deepEqual(await pass(), [commandBadge("0.4.0"), 0]);
  assert.deepEqual(await asked(), []);
});

test("a release that a click can't install here gives its command: the button and the row copy it, and Zen stays open", async () => {
  await chrome(`P.__look = version => ({ version, how: "command", why: "a test" });`);
  const home = newHome();
  assert.deepEqual(await start(home), commandDoorhanger("0.4.0"));
  await popped(home, { series: "0.4", at: T0, how: "command" });
  assert.deepEqual(await words(), {
    title: "zenius 0.4.0 is out",
    text: "zenius can't install it by itself on this computer. Copy the command, paste it in a terminal, then quit Zen and run it.",
    main: ["Copy command", "C"],
    second: ["Not now", "N"],
    row: commandRow("0.4.0"),
    nova: ["zenius 0.4.0 is out", "Copy its install command, for a terminal."],
  });
  const command = "curl -fsSL https://github.com/zhuconv/zenius/releases/latest/download/install.sh | bash";
  assert.ok(readFileSync(new URL("../../README.md", import.meta.url), "utf8").includes(`\n${command}\n`), "the README's own");
  assert.deepEqual(await press("button"), commandBadge("0.4.0"));
  assert.deepEqual(await copied(), [command]);
  await chrome(`await inMenu(win, async () => { row().click(); await until(() => win.PanelUI.panel.state === "closed"); });`);
  assert.deepEqual(await copied(), [command, command]);
  assert.deepEqual(await asked(), []);
  assert.equal(marker(home), null);
  // Once a click can install it, the same offer says so, without a second popup.
  await chrome(`P.__look = version => ({ version, how: "click", node: "/node/bin" });`);
  assert.deepEqual(await start(home, T0 + 1), badge("0.4.0"));
  await popped(home, { series: "0.4", at: T0, how: "command" });
});

const SCRIPT = updateHelper({ waits: false });
/**
 * An install of 0.4.0 that a click asked for in this home, as it was left: what
 * came of it is up to `put`. Its script only notes what it's started for.
 *
 * @param {string} home
 * @param {(run: ReturnType<typeof makeRun>) => unknown} put
 * @param {{run?: string, at?: number}} [its]  its name, and when it was asked for if that wasn't last
 * @returns {string} its folder
 */
function putInstall(home, put, { run = "run-0123abcd", ...job } = {}) {
  const at = join(home, "update", run);
  put(makeRun(at, { ...jobOf("0.4.0"), home, script_sha256: sha256(SCRIPT), ...job }, SCRIPT));
  return at;
}
/** zenius's row in the open app menu: its words as this Zen draws them for its user, and whether all of those are in sight, and the title and the text that Zen's newer look would draw. */
const inTheMenu = () =>
  chrome(`
    return inMenu(win, async () => {
      const menu = win.PanelUI.panel.getBoundingClientRect();
      const shown = [...row().querySelectorAll("label")].filter(text => text.getBoundingClientRect().height > 0);
      const button = row().getBoundingClientRect();
      const isInside = text => {
        const words = win.document.createRange();
        words.selectNodeContents(text);
        const box = words.getBoundingClientRect();
        return box.left >= button.left && box.right <= button.right && box.top >= button.top && box.bottom <= button.bottom;
      };
      return {
        words: shown.map(text => text.textContent),
        inSight: button.left >= menu.left && button.right <= menu.right && button.bottom <= menu.bottom && shown.every(isInside),
        newer: ["title", "description"].map(part => row().querySelector(".appMenu-update-banner-" + part).textContent),
      };
    });
  `);
/** Which of its two looks this Zen has for its user: its own builds lock the pref of the newer one off. */
const userLook = () => chrome(`return { nova: Services.prefs.getBoolPref("browser.nova.enabled"), locked: Services.prefs.prefIsLocked("browser.nova.enabled") };`);
/**
 * The row has these words as this Zen draws it for its user: in one line, or in
 * the newer look as a title and a text. Where that look is locked off, as in
 * Zen 1.25.1b and 1.27.1b, no user has it, and an open window doesn't switch to
 * it. The words for it are in the row all the same.
 */
async function assertInTheMenu([title, text]) {
  const { nova } = await userLook();
  assert.deepEqual(await inTheMenu(), { words: nova ? [title, text] : [`${title}. ${text}`], inSight: true, newer: [title, text] });
}
/** The user opens the app menu and clicks zenius's row there. */
const clickRow = () => chrome(`await inMenu(win, async () => { row().click(); await until(() => win.PanelUI.panel.state === "closed"); });`);
/** The doorhanger as it's drawn: its words, those on each of its buttons, and whether all of them are in sight, with no button over another. One that takes new words while it's up may need a moment for its new size. */
const inThePopup = async () => {
  for (const end = Date.now() + 2000; ; await new Promise(r => setTimeout(r, 50))) {
    const drawn = await popupNow();
    if (drawn.inSight || Date.now() > end) {
      return drawn;
    }
  }
};
const popupNow = () =>
  chrome(`
    await until(panelOpen);
    const pn = popup();
    const description = pn.querySelector("#zenius-update-description");
    const shown = [ownButton(), pn.secondaryButton, pn.button].filter(each => each.getBoundingClientRect().height > 0);
    await Promise.all(shown.map(each => each.updateComplete));
    const wordsOn = each => each.shadowRoot.querySelector(".text");
    const boxOf = node => {
      const words = win.document.createRange();
      words.selectNodeContents(node);
      return words.getBoundingClientRect();
    };
    const isInside = (box, other) => box.width > 0 && box.left >= other.left - 1 && box.right <= other.right + 1 && box.top >= other.top - 1 && box.bottom <= other.bottom + 1;
    const isApart = (box, other) => box.right <= other.left || box.left >= other.right || box.bottom <= other.top || box.top >= other.bottom;
    const panel = win.PanelUI.notificationPanel.getBoundingClientRect();
    const text = boxOf(description);
    const boxes = shown.map(each => each.getBoundingClientRect());
    return {
      title: pn.getAttribute("label"),
      text: description.textContent,
      buttons: shown.map(each => wordsOn(each).textContent),
      inSight: isInside(text, panel) && boxes.every((box, i) => isInside(box, panel) && isInside(boxOf(wordsOn(shown[i])), box) && [text, ...boxes.slice(0, i)].every(other => isApart(box, other))),
    };
  `);
/** The words on each of the doorhanger's buttons and its access key, on the real button inside Zen's: that's where Zen moves the key to (moz-button.mjs). */
const keys = () =>
  chrome(`
    const its = [ownButton(), popup().secondaryButton, popup().button];
    await Promise.all(its.map(each => each.updateComplete));
    return its.flatMap(({ buttonEl }) => [buttonEl.querySelector(".text").textContent, buttonEl.accessKey]);
  `);
/** The page in front has a dialog up, as Zen marks it (TabDialogBox in browser.js): Zen closes the doorhanger without putting it away, as it does in full screen, and opens it again after that. */
async function behindDialog(act) {
  const shows = is => chrome(`win.gBrowser.selectedBrowser.toggleAttribute("tabDialogShowing", arg); win.UpdatePopupNotificationsVisibility(); await until(() => panelOpen() !== arg);`, is);
  await shows(true);
  try {
    await act();
  } finally {
    await shows(false);
  }
}
/** Zen without its menu button, as its default layout is on a Mac (zen-tabs.css): neither the badge nor the row can be seen there. */
async function withoutMenuButton(act) {
  const look = style => chrome(`Object.assign(win.document.getElementById("PanelUI-button").style, arg);`, style);
  await look({ position: "absolute", opacity: "0", pointerEvents: "none" });
  try {
    await act();
  } finally {
    await look({ position: "", opacity: "", pointerEvents: "" });
  }
}

test("a release whose last install failed says so at Zen's next start: once in a popup, and from then on in the app menu's row, with why, what to do and its log, all of it in sight; a click there tries again", async t => {
  const { nova, locked } = await userLook();
  t.diagnostic(`the app menu's row as this Zen's user sees it: the ${nova ? "newer" : "usual"} look, ${locked ? "locked by" : "by default in"} this build`);
  const home = newHome({ attemptedAt: T0, latest: "0.4.0" });
  const at = putInstall(home, r => r.started(GONE).result({ outcome: "restored", fault: "release", reason: "install" }).write("log", "what happened\n"));
  const title = "zenius 0.4.0 didn't install";
  const text = `Its installer failed, so the old release is still in place. Quit and update to try again. More in ${join(at, "log")}`;
  const line = { kind: "public", doorhanger: null, badge: "zenius-update", row: `${title}. ${text}` };
  assert.deepEqual(await start(home), { ...line, doorhanger: title, badge: null });
  assert.deepEqual(await inThePopup(), { title, text, buttons: ["Not now", "Quit and update"], inSight: true });
  await until(() => kept(home).told);
  assert.deepEqual([kept(home).told, kept(home).popup], [{ name: "run-0123abcd" }, undefined], "it isn't the popup of its series");
  assert.deepEqual(await press("secondaryButton"), line);
  assert.deepEqual(await start(home), line, "the start after that has no popup");
  await assertInTheMenu([title, text]);

  await quits("asks");
  await clickRow();
  await until(async () => (await asked()).length === 1);
  assert.equal(marker(home).version, "0.4.0");
  await chrome(`P.__answer = false;`);
  await assertForgotten(home, "the user stays");
  assert.deepEqual(await chrome(`return seen();`), line);

  // Where a click can't, it copies the command.
  await chrome(`P.__look = version => ({ version, how: "command", why: "a test" });`);
  const byCommand = text.replace("Quit and update to try again.", "Copy its install command, for a terminal.");
  assert.deepEqual(await start(home), { ...line, row: `${title}. ${byCommand}` });
  await assertInTheMenu([title, byCommand]);
  await clickRow();
  assert.deepEqual([(await copied()).length, (await asked()).length], [1, 1]);

  // The menu names a file of the user's own folder as they would.
  assert.equal(
    await chrome(`return UP.failedText("0.4.0", { byClick: true, reason: "network", about: Services.dirsvc.get("Home", Ci.nsIFile).path + "/.zenius/update/run-0123abcd/log" }).body;`),
    "npm couldn't reach its registry. Quit and update to try again. More in ~/.zenius/update/run-0123abcd/log"
  );
});

test("after a failure for a reason outside the release, the popup and the row say that a quit tries again too, all of it in sight", async () => {
  const home = newHome({ attemptedAt: T0, latest: "0.4.0" });
  const at = putInstall(home, r => r.started(GONE).result({ outcome: "unchanged", fault: "outside", reason: "zen-open" }).write("log", "what happened\n"));
  const title = "zenius 0.4.0 didn't install";
  const text = `Zen was open again. zenius tries again when Zen quits, or now with Quit and update. More in ${join(at, "log")}`;
  const line = { kind: "public", doorhanger: null, badge: "zenius-update", row: `${title}. ${text}` };
  assert.deepEqual(await start(home), { ...line, doorhanger: title, badge: null });
  assert.deepEqual(await inThePopup(), { title, text, buttons: ["Not now", "Quit and update"], inSight: true });
  await popped(home, { series: "0.4", at: 0 });
  assert.deepEqual(await press("secondaryButton"), line);
  assert.deepEqual(await start(home), line, "and the row says so at the next start");
  await assertInTheMenu([title, text]);
});

test("after a failure where npm didn't get through, or a second one in a row for whatever reason outside the release, the popup has the install command too, all of it in sight: that copies it and quits nothing, and after Not now the menu's row brings the popup back", async t => {
  const title = "zenius 0.4.0 didn't install";
  const buttons = ["Copy its install command, for a terminal", "Not now", "Quit and update"];
  const command = "curl -fsSL https://github.com/zhuconv/zenius/releases/latest/download/install.sh | bash";
  /** A home where that has happened, or with `twice` two times in a row, what the popup and the row say for each way there is, and what's on record there. */
  const failed = (reason, why, { twice = false } = {}) => {
    const home = newHome({ attemptedAt: T0, latest: "0.4.0" });
    const put = r => r.started(GONE).result({ outcome: "unchanged", fault: "outside", reason }).write("log", "what happened\n");
    if (twice) {
      putInstall(home, put, { run: "run-00000001", at: 1 });
    }
    const at = putInstall(home, put);
    const says = what => `${why} ${what} More in ${join(at, "log")}`;
    const text = {
      byQuit: says("zenius tries again when Zen quits, or now with Quit and update."),
      byClick: says("Quit and update to try again."),
      byCommand: says("Copy its install command, for a terminal."),
    };
    const line = words => ({ kind: "public", doorhanger: null, badge: "zenius-update", row: `${title}. ${words}` });
    const records = () => readdirSync(join(home, "update")).sort();
    return { home, text, line, up: words => ({ ...line(words), doorhanger: title, badge: null }), records, own: records() };
  };
  /** The menu's row brings the popup back, with these words. */
  const bringBack = async (words, { up }) => {
    await clickRow();
    await until(() => chrome(`return P.state().shown === "prompt";`));
    assert.deepEqual(await chrome(`return seen();`), up(words));
    assert.deepEqual(await inThePopup(), { title, text: words, buttons, inSight: true });
  };

  for (const [reason, why, twice] of [
    ["network", "npm couldn't reach its registry."],
    ["slow", "Getting it ready took too long."],
    ["stopped", "Something ended it before it began.", true],
  ]) {
    await t.test(twice ? `${reason}, the second one in a row` : reason, async () => {
      const its = failed(reason, why, { twice });
      const { home, text, line, up } = its;
      assert.deepEqual(await start(home), up(text.byQuit));
      assert.deepEqual(await inThePopup(), { title, text: text.byQuit, buttons, inSight: true });
      assert.deepEqual(await keys(), [buttons[0], "C", "Not now", "N", "Quit and update", "Q"]);
      assert.deepEqual(await press("secondaryButton"), line(text.byQuit));
      await assertInTheMenu([title, text.byQuit]);
      await bringBack(text.byQuit, its);
      assert.deepEqual([await asked(), await copied()], [[], []], "the row quits nothing");

      await press("own");
      await until(async () => (await chrome(`return seen();`)).row === line(text.byClick).row).catch(() => {});
      assert.deepEqual(await chrome(`return seen();`), line(text.byClick), "that popup goes, and the words promise nothing of a quit");
      assert.deepEqual([await asked(), await copied()], [[], [command]]);
      await assertInTheMenu([title, text.byClick]);
      await bringBack(text.byClick, its);
      await chrome(`await P.__check.atQuit();`);
      assert.deepEqual(its.records(), its.own, "nor does the quit do anything that the command needs");
    });
  }
  for (const [what, after] of [
    ["a quit then does nothing", async ({ records, own }) => {
      await chrome(`await P.__check.atQuit();`);
      assert.deepEqual(records(), own);
    }],
    ["a page's dialog hides it from the next look, whose words still promise nothing of a quit, and that does nothing", async ({ text, line, records, own }) => {
      await behindDialog(async () => {
        const hidden = await chrome(`P.__check.now = () => arg; await P.__check.look(); return { ...P.state(), open: panelOpen(), row: row().getAttribute("label") };`, T0 + 2 * DAY);
        assert.deepEqual(hidden, { version: "0.4.0", shown: "prompt", open: false, row: line(text.byClick).row });
        await chrome(`await P.__check.atQuit();`);
        assert.deepEqual(records(), own);
      });
    }],
    ["the next look finds it up, and its words say from then on that a quit does it", async ({ home, text, up }) => {
      assert.deepEqual(await check("0.4.0", T0 + 2 * DAY), up(text.byQuit));
      assert.deepEqual(await inThePopup(), { title, text: text.byQuit, buttons, inSight: true });
      await popped(home, { series: "0.4", at: 0 });
    }],
  ]) {
    await t.test(`it came up while only the command would do, and the row brings it back once a click works: ${what}`, async () => {
      const its = failed("network", "npm couldn't reach its registry.");
      const { home, text, line, up } = its;
      await chrome(`P.__look = version => ({ version, how: "command", why: "a test" });`);
      assert.deepEqual(await start(home), up(text.byCommand));
      assert.deepEqual((await inThePopup()).buttons, ["Not now", "Copy command"]);
      assert.deepEqual(await press("secondaryButton"), line(text.byCommand));
      await chrome(`P.__look = P.__usualLook;`);
      assert.deepEqual(await check("0.4.0", T0 + DAY), line(text.byClick));
      await bringBack(text.byClick, its);
      await after(its);
    });
  }
});

test("an install that didn't finish has a popup at each start, with three ways out, also where Zen hides its menu button: finish it, put the old release back, or Not now", async t => {
  const title = "zenius 0.4.0 didn't finish installing";
  const text = "Finish it, or put zenius 0.3.0 back: Zen quits, and opens again by itself.";
  const own = "Quit and put zenius 0.3.0 back";
  const cut = () => {
    const home = newHome({ attemptedAt: T0, latest: "0.4.0" });
    putInstall(home, r => r.started(GONE).journal({ step: "installing" }).folder("undo").begun());
    return home;
  };
  const line = { kind: "public", doorhanger: null, badge: "zenius-update", row: `${title}. ${text}` };
  const up = { ...line, doorhanger: title, badge: null };
  for (const [which, how] of [["button", "finish"], ["own", "restore"]]) {
    await t.test(how, () =>
      withoutMenuButton(async () => {
        const home = cut();
        assert.deepEqual(await start(home), up);
        assert.deepEqual(await inThePopup(), { title, text, buttons: [own, "Not now", "Quit and finish"], inSight: true });
        await quits(false);
        assert.deepEqual(await press(which), line, "that popup goes with the click");
        await until(async () => (await asked()).length === 1);
        await assertForgotten(home, "the user stays");

        assert.deepEqual(await start(home), up, "the next start has it again");
        await quits(true);
        await press(which);
        await until(async () => (await asked()).length === 1);
        assert.equal(marker(home).version, "0.4.0");
        await chrome(`await P.__check.atQuit();`);
        const notes = () => (existsSync(join(home, "helpers")) ? readFileSync(join(home, "helpers"), "utf8") : "");
        await until(() => notes().endsWith("\n"));
        const zen = await chrome(`return Services.appinfo.processID;`);
        assert.match(notes(), new RegExp(`^run-0123abcd started: 3 .* ${how} ${zen}\n$`));
        assert.deepEqual(markers(home), []);
        // That script is a stand-in, which settles nothing.
        const said = `${title}. The last try didn't work. Copy the install command, for a terminal.`;
        assert.deepEqual(await start(home), { ...up, row: said });
        assert.deepEqual((await inThePopup()).buttons, ["Not now", "Copy command"]);
        // The release's own says in its journal why, where another try can help. Or it was cut off itself, before the computer's last start.
        const whys = [
          [{ step: "waiting", fault: "outside", reason: "stopped" }, "The last try didn't work: something ended it before it began."],
          [{ step: "installing", boot: EARLIER }, "The last try was cut off."],
        ];
        for (const [its, why] of whys) {
          writeFileSync(join(home, "update/run-0123abcd/journal"), recordText({ format: 1, run: "run-0123abcd", version: "0.4.0", ...GONE, ...its }));
          const again = `${why} ${text}`;
          assert.deepEqual(await start(home), { ...up, row: `${title}. ${again}` });
          assert.deepEqual(await inThePopup(), { title, text: again, buttons: [own, "Not now", "Quit and finish"], inSight: true });
        }
      })
    );
  }
  await t.test("not now", () =>
    withoutMenuButton(async () => {
      const home = cut();
      assert.deepEqual(await start(home), up);
      assert.deepEqual(await press("secondaryButton"), line);
      assert.deepEqual(await asked(), []);
      assert.deepEqual(await start(home), up, "the next start has it again");
      assert.equal(kept(home).popup, undefined, "it isn't the popup of its series");
    })
  );
  await t.test("after Not now, its row in the app menu brings the popup back, and quits nothing by itself", async () => {
    const home = cut();
    assert.deepEqual(await start(home), up);
    assert.deepEqual(await press("secondaryButton"), line);
    await assertInTheMenu([title, text]);
    await clickRow();
    await until(() => chrome(`return P.state().shown === "prompt";`));
    assert.deepEqual(await chrome(`return seen();`), up);
    assert.deepEqual(await inThePopup(), { title, text, buttons: [own, "Not now", "Quit and finish"], inSight: true });
    assert.deepEqual([await asked(), markers(home)], [[], []]);
  });
  await t.test("its records can't be read, as after a power cut: the popup comes all the same, with the command and no way that can't work", async () => {
    const home = newHome({ attemptedAt: T0, latest: "0.4.0" });
    putInstall(home, r => r.empty("job", "update-helper.sh", "started", "journal").folder("undo"));
    const says = { title: "An update of zenius didn't finish installing", text: "Copy the install command, for a terminal." };
    assert.deepEqual(await start(home), { ...up, doorhanger: says.title, row: `${says.title}. ${says.text}` });
    assert.deepEqual(await inThePopup(), { ...says, buttons: ["Not now", "Copy command"], inSight: true });
    await press("button");
    assert.deepEqual([(await copied()).length, await asked()], [1, []]);
  });
  await t.test("a window that opens later, and a waiter's offer, which has two buttons", async () => {
    const home = cut();
    assert.deepEqual(await start(home), up);
    const later = await chrome(`
      const w2 = await openWindow();
      const its = [popup(w2).getAttribute("label"), ownButton(w2).hidden ? null : ownButton(w2).getAttribute("label"), row(w2).hidden ? null : row(w2).getAttribute("label")];
      await closeWindow(w2);
      return its;
    `);
    assert.deepEqual(later, [title, own, line.row]);
    waits(home, "99.0.0");
    assert.deepEqual(await h.call("update.offer", { version: "99.0.0" }), { shown: "prompt" });
    assert.deepEqual(await chrome(`return [row().getAttribute("label"), ownButton().hidden];`), [rowFor("99.0.0"), true]);
  });
});

test("a series that the user has gone back from has no popup, and one that's up goes when such a release takes its place", async () => {
  const home = newHome({ attemptedAt: T0, latest: "0.4.0", ran: "0.4.0" });
  assert.deepEqual(await start(home), badge("0.4.0"));
  // They clicked for it, and that failed. That popup is still up as a later patch comes out.
  putInstall(home, r => r.started(GONE).result({ outcome: "unchanged", fault: "outside", reason: "network" }));
  assert.equal((await start(home, T0 + 1)).doorhanger, "zenius 0.4.0 didn't install");
  assert.deepEqual(await check("0.4.1", T0 + DAY), badge("0.4.1"));
  assert.equal(kept(home).popup, undefined);
});

test("a popup that's up with the command takes the click's words once a click works, and says from then on that a quit installs the release", async () => {
  const home = newHome();
  await chrome(`P.__look = version => ({ version, how: "command", why: "a test" });`);
  assert.deepEqual(await start(home), commandDoorhanger("0.4.0"));
  await popped(home, { series: "0.4", at: T0, how: "command" });
  await chrome(`P.__look = P.__usualLook;`);
  assert.deepEqual(await check("0.4.0", T0 + DAY), doorhanger("0.4.0"));
  await popped(home, { series: "0.4", at: T0 + DAY });
});

test("so does the popup of an install that failed, which then says that a quit tries again, and that's on record", async () => {
  const home = newHome({ attemptedAt: T0, latest: "0.4.0" });
  putInstall(home, r => r.started(GONE).result({ outcome: "unchanged", fault: "outside", reason: "network" }));
  const title = "zenius 0.4.0 didn't install";
  const says = what => `npm couldn't reach its registry. ${what}`;
  const up = text => ({ kind: "public", doorhanger: title, badge: null, row: `${title}. ${text}` });
  await chrome(`P.__look = version => ({ version, how: "command", why: "a test" });`);
  assert.deepEqual(await start(home), up(says("Copy its install command, for a terminal.")));
  await until(() => kept(home).told);
  assert.equal(kept(home).popup, undefined);
  await chrome(`P.__look = P.__usualLook;`);
  const text = says("zenius tries again when Zen quits, or now with Quit and update.");
  assert.deepEqual(await check("0.4.0", T0 + DAY), up(text));
  assert.deepEqual(await inThePopup(), { title, text, buttons: ["Copy its install command, for a terminal", "Not now", "Quit and update"], inSight: true });
  await popped(home, { series: "0.4", at: 0 });
});

test("a series that comes within a week of the last popup shows as the badge at once, and pops up once the week is over", async () => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  assert.deepEqual(await press("secondaryButton"), badge("0.4.0"));
  await popped(home, { series: "0.4", at: T0 });
  assert.deepEqual(await check("0.5.0", T0 + DAY), badge("0.5.0"));
  assert.deepEqual(await start(home, T0 + WEEK - 2), badge("0.5.0"), "a start within the week");
  assert.deepEqual(await start(home, T0 + WEEK), doorhanger("0.5.0"), "a start after it, with no request needed");
  await popped(home, { series: "0.5", at: T0 + WEEK });
  assert.deepEqual(await press("secondaryButton"), badge("0.5.0"));
  // And without a restart: the next check brings it.
  assert.deepEqual(await check("0.6.0", T0 + WEEK + 2 * DAY), badge("0.6.0"));
  assert.deepEqual(await check("0.6.1", T0 + 2 * WEEK - DAY), badge("0.6.1"));
  assert.deepEqual(await check("0.6.1", T0 + 2 * WEEK), doorhanger("0.6.1"));
  await popped(home, { series: "0.6", at: T0 + 2 * WEEK });
  assert.deepEqual(await start(home, T0 + 2 * WEEK + 1), badge("0.6.1"), "once per series");
});

test("a doorhanger that's still up takes the newer version's words, as that series' popup", async () => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  assert.deepEqual(await check("0.4.1", T0 + DAY), doorhanger("0.4.1"));
  await popped(home, { series: "0.4", at: T0 });
  assert.deepEqual(await check("0.5.0", T0 + 2 * DAY), doorhanger("0.5.0"));
  assert.match(await chrome(`return popup().querySelector(".popup-notification-description").textContent;`), /zenius 0\.5\.0 is ready/, "as drawn, too");
  await popped(home, { series: "0.5", at: T0 + 2 * DAY });
  // The click is for the version it names by then.
  await quits("asks");
  await chrome(`popup().button.click();`);
  await until(async () => (await asked()).length === 1);
  assert.equal(marker(home).version, "0.5.0");
  await chrome(`P.__answer = false;`);
  await until(() => marker(home) === null);
  assert.deepEqual(await check("0.5.1", T0 + 20 * DAY), badge("0.5.1"));
});

test("a popup counts only once the user has seen it", async () => {
  const home = newHome();
  // Another window is in front, as another app would be: Firefox keeps the
  // doorhanger back until the user comes to Zen's window, and shows the badge.
  const away = await chrome(
    `P.__check?.stop();
     P.uninstall();
     P.__front = win.openDialog("about:blank", "_blank", "chrome,width=200,height=100");
     await until(() => P.__front.document.readyState === "complete");
     P.__front.focus();
     await until(() => Services.focus.activeWindow === P.__front);
     await newCheck(arg).start();
     await sleep(300);
     return { ...P.state(), open: panelOpen(), badge: win.PanelUI.menuButton.getAttribute("badge-status") };`,
    { home, at: T0 }
  );
  assert.deepEqual(away, { version: "0.4.0", shown: "prompt", open: false, badge: "zenius-update" });
  assert.deepEqual(kept(home), { attemptedAt: T0, latest: "0.4.0", ran: "0.3.0" }, "no popup is on record");
  const back = await chrome(
    `P.__check.now = () => arg;
     P.__front.close();
     delete P.__front;
     win.focus();
     return seen();`,
    T0 + 5000
  );
  assert.deepEqual(back, doorhanger("0.4.0"));
  await popped(home, { series: "0.4", at: T0 + 5000 });
});

test("never over another doorhanger, such as Zen's own update: the badge, and the popup waits for the next start", async () => {
  await chrome(`
    P.__check?.stop();
    P.uninstall();
    AMN.showNotification("update-restart", { callback() {} }, { callback() {}, dismiss: true });
    await until(panelOpen);
  `);
  const home = newHome();
  const r = await chrome(
    `await newCheck(arg).start();
     await sleep(200);
     const own = AMN.notifications.find(x => x.id === "update-restart");
     const r = { shown: P.state().shown, row: row()?.hidden, own: own?.dismissed, panel: win.PanelUI.notificationPanel.state, zenius: popup()?.hidden };
     AMN.removeNotification("update-restart");
     return { ...r, after: await seen() };`,
    { home, at: T0 }
  );
  assert.deepEqual(r, { shown: "badge", row: false, own: false, panel: "open", zenius: true, after: badge("0.4.0") });
  assert.equal(kept(home).popup, undefined);
  assert.deepEqual(await start(home, T0 + 1), doorhanger("0.4.0"));
  await popped(home, { series: "0.4", at: T0 + 1 });
});

test("what an install left has its popup at the next pass once another doorhanger has gone, with GitHub not answering, and once; a release's own waits on", async t => {
  const cases = {
    "it didn't finish": [r => r.started(GONE).journal({ step: "installing" }).folder("undo").begun(), "zenius 0.4.0 didn't finish installing"],
    "it failed": [r => r.started(GONE).result({ outcome: "unchanged", fault: "outside", reason: "network" }), "zenius 0.4.0 didn't install"],
    "there was none": [null, null],
  };
  const pass = at => chrome(`P.__check.now = () => arg; await P.__check.look(); return seen();`, at);
  for (const [what, [put, title]] of Object.entries(cases)) {
    await t.test(what, async () => {
      mock.requests.length = 0;
      mock.answer = (_req, res) => res.writeHead(503).end();
      const home = newHome({ attemptedAt: T0, latest: "0.4.0" });
      if (put) {
        putInstall(home, put);
      }
      const shown = await chrome(
        `P.__check?.stop();
         P.uninstall();
         AMN.showNotification("update-restart", { callback() {} }, { callback() {}, dismiss: true });
         await until(panelOpen);
         await newCheck(arg).start();
         await sleep(200);
         const { shown } = P.state();
         AMN.removeNotification("update-restart");
         return shown;`,
        { home, at: T0 }
      );
      assert.equal(shown, "badge");
      assert.equal((await pass(T0 + DAY + 1)).doorhanger, title);
      assert.equal(mock.requests.length, 1, "it asked GitHub, too");
      if (title) {
        await press("secondaryButton");
        assert.equal((await pass(T0 + DAY + 2)).doorhanger, null);
      }
    });
  }
});

/** The waiter waits to install this release, or none. */
const waits = (home, version) => {
  const file = join(home, "update", "pending.json");
  if (version) writeFileSync(file, JSON.stringify({ version, since: 1 }));
  else rmSync(file, { force: true });
};
/** All of what's up: seen(), the button's words, and how many notifications are zenius's. */
const everything = () =>
  chrome(`
    return {
      ...(await seen()),
      main: popup().getAttribute("buttonlabel"),
      text: popup().querySelector("#zenius-update-description").textContent,
      notifications: AMN.notifications.filter(n => n.id === "zenius-update").length,
      row: row().hidden ? null : row().getAttribute("label"),
    };
  `);
const managed = version => ({
  kind: "managed",
  doorhanger: `zenius ${version} is ready`,
  badge: null,
  row: rowFor(version),
  main: "Quit and update",
  text: "It installs when Zen quits. Quit now, and Zen opens again by itself in a few seconds, with your tabs and windows.",
  notifications: 1,
});

for (const [state, put] of [["the doorhanger", null], ["the badge and the row", "secondaryButton"]]) {
  for (const offered of ["99.0.0", "0.4.0"]) {
    const which = offered === "0.4.0" ? "the same version" : "another version";
    test(`a waiter's offer of ${which} takes the public one's place, from ${state}, and the public one doesn't come back in that process`, async () => {
      const home = newHome();
      assert.deepEqual(await start(home), doorhanger("0.4.0"));
      await popped(home, { series: "0.4", at: T0 });
      if (put) {
        assert.deepEqual(await press(put), badge("0.4.0"));
      }
      // The runtime's own version is newer than 0.4.0 one day: the prompt goes by the check's here.
      await chrome(`P.__running = P.running; P.running = "0.3.0";`);
      try {
        waits(home, offered);
        assert.deepEqual(await h.call("update.offer", { version: offered }), { shown: "prompt" });
        assert.deepEqual(await everything(), managed(offered));
        assert.equal(JSON.parse(readFileSync(join(home, "update", "prompted.json"), "utf8")).version, offered);
        assert.deepEqual(await h.call("update.offer", { version: offered }), { shown: "prompt" }, "offered again");
        // The click is the waiter's too.
        await quits("asks");
        await chrome(`await until(panelOpen); popup().button.click();`);
        await until(async () => (await asked()).length === 1);
        assert.deepEqual(markers(home), []);
        assert.equal(JSON.parse(readFileSync(join(home, "update", "quit.json"), "utf8")).version, offered);
        await chrome(`P.__answer = false;`);
        await until(() => !existsSync(join(home, "update", "quit.json")));

        // Neither a check nor the switch, which are the public way's, change it.
        const asBadge = { ...managed(offered), doorhanger: null, badge: "zenius-update" };
        await check("0.5.0", T0 + 30 * DAY);
        assert.deepEqual(await everything(), asBadge, "a check's time comes");
        assert.equal(mock.requests.length, 1, "and none is made");
        await chrome(`Services.prefs.setBoolPref(arg, false);`, CHECK);
        await chrome(`Services.prefs.setBoolPref(arg, true); await P.__check.look();`, CHECK);
        assert.deepEqual(await everything(), asBadge);

        assert.deepEqual(await h.call("update.withdraw", {}), { removed: true });
        assert.deepEqual(await chrome(`return { ...(await seen()), left: AMN.notifications.filter(n => n.id === "zenius-update").length };`), { ...NOTHING, left: 0 });
        assert.deepEqual(await check("0.6.0", T0 + 60 * DAY), NOTHING, "nothing comes back after the withdrawal");
        assert.deepEqual(await h.call("update.withdraw", {}), { removed: false });
        assert.equal(mock.requests.length, 1);
        assert.deepEqual(kept(home), { attemptedAt: T0, latest: "0.4.0", ran: "0.3.0", popup: { series: "0.4", at: T0, how: "click" } });
      } finally {
        await chrome(`P.running = P.__running;`);
      }
    });
  }
}

test("no call to zenius takes the public offer away, or puts another in its place, without a waiter's own file", async () => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  const refused = async want => {
    assert.deepEqual(await h.call("update.withdraw", {}), { removed: false });
    for (const version of ["99.0.0", "0.4.0", "soon", undefined, 7, ["99.0.0"]]) {
      await assert.rejects(h.call("update.offer", { version }), { code: "ZEN_INVALID_ARGUMENT" }, String(version));
    }
    assert.deepEqual(await chrome(`return seen();`), want);
  };
  await refused(doorhanger("0.4.0"));
  assert.deepEqual(await press("secondaryButton"), badge("0.4.0"));
  await refused(badge("0.4.0"));
  // The check goes on too.
  assert.deepEqual(await check("0.4.1", T0 + DAY), badge("0.4.1"));
  await chrome(`P.__check.stop(); P.uninstall();`);
  await start(newHome({ attemptedAt: T0 }));
  assert.deepEqual(await h.call("update.withdraw", {}), { removed: false }, "with nothing up");
  assert.deepEqual(await check("0.4.0", T0 + DAY), doorhanger("0.4.0"), "it doesn't keep one from coming");
});

test("the pref turned off takes the offer away at once, and it comes back from the state file when it's on again", async () => {
  const home = newHome();
  assert.deepEqual(await start(home), doorhanger("0.4.0"));
  await popped(home, { series: "0.4", at: T0 });
  assert.deepEqual(await chrome(`Services.prefs.setBoolPref(arg, false); const kind = P.kind; return { at: kind, later: await seen() };`, CHECK), {
    at: null,
    later: NOTHING,
  });
  assert.deepEqual(await chrome(`Services.prefs.setBoolPref(arg, true); await P.__check.look(); return seen();`, CHECK), badge("0.4.0"));
  assert.equal(mock.requests.length, 1);
});

test("a window opened later gets the offer's badge and row", async () => {
  const home = newHome({ attemptedAt: T0, latest: "0.4.0", popup: { series: "0.4", at: T0 } });
  assert.deepEqual(await start(home), badge("0.4.0"));
  const later = await chrome(`
    const w2 = await openWindow();
    const r = { title: popup(w2).getAttribute("label"), badge: w2.PanelUI.menuButton.getAttribute("badge-status"), row: row(w2) && !row(w2).hidden ? row(w2).getAttribute("label") : null };
    await closeWindow(w2);
    return r;
  `);
  assert.deepEqual(later, { title: "zenius 0.4.0 is ready", badge: "zenius-update", row: rowFor("0.4.0") });
});
