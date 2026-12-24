// The update prompt (ui/updateprompt.sys.mjs, methods/update.sys.mjs): the
// installer's waiter offers a release, and Zen's app menu shows it the way Zen
// shows its own pending update. An offer is refused unless the waiter's
// pending.json names that release; Not now leaves Zen's update badge and the
// menu's row; the doorhanger comes back after a day; Quit and update leaves
// the marker, then quits as the app menu's Quit does: here a stub, never
// Zen's own quit (tests/core/update-quit.test.mjs quits for real), and after
// the waiter stopped, the click takes the offer away instead. The words
// promise the tabs only when Zen's setting brings them back. uninstall()
// takes every part out again, as after() does. A release from zenius's own
// check comes in the same place (tests/ux/updatepublic.test.mjs).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { setup } from "./lib.mjs";

const VERSION = "99.0.0"; // newer than any runtime
const DAY = 24 * 60 * 60 * 1000;
// Zen's default restores the session; the dev profile's user.js says 0.
const PAGE = "browser.startup.page";
const PRE = `
const UP = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/updateprompt.sys.mjs");
const { AppMenuNotifications: AMN } = ChromeUtils.importESModule("resource://gre/modules/AppMenuNotifications.sys.mjs");
const P = UP.updatePrompt;
const sleep = ms => new Promise(r => win.setTimeout(r, ms));
const popup = (w = win) => w.document.getElementById("appMenu-zenius-update-notification");
const row = (w = win) => w.document.getElementById("appMenu-zenius-update-banner") ?? w.PanelUI.mainView.querySelector("#appMenu-zenius-update-banner");
const until = async (check, ms = 5000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error("timed out: " + check); await sleep(50); } };
`;

let h;
let home;
/** The session prefs with user values before the tests. */
let sessionPrefs;
const chrome = (code, arg = {}) => h.client.call("dev.evalChrome", { code: `${PRE}\n${code}`, arg: { home, ...arg } });
const offer = version => h.call("update.offer", { version });
const pending = version =>
  chrome(
    `
    const dir = PathUtils.join(arg.home, "update");
    await IOUtils.makeDirectory(dir, { createAncestors: true, permissions: 0o700 });
    const file = PathUtils.join(dir, "pending.json");
    if (arg.version) await IOUtils.writeJSON(file, { version: arg.version, since: 1 });
    else await IOUtils.remove(file, { ignoreAbsent: true });
  `,
    { version },
  );
const state = () =>
  chrome(`
    const pn = popup();
    const r = row();
    const icon = pn?.querySelector(".popup-notification-icon");
    return {
      ...P.state(),
      panel: win.PanelUI.notificationPanel.state,
      popup: pn && !pn.hidden ? {
        label: pn.getAttribute("label"), button: pn.getAttribute("buttonlabel"), secondary: pn.getAttribute("secondarybuttonlabel"),
        text: pn.querySelector("#zenius-update-description")?.textContent, icon: icon ? win.getComputedStyle(icon).backgroundImage : null,
      } : null,
      badge: win.PanelUI.menuButton.getAttribute("badge-status"),
      row: r ? { hidden: r.hidden, label: r.getAttribute("label") } : null,
    };
  `);
const readFile = name => chrome(`try { return await IOUtils.readJSON(PathUtils.join(arg.home, "update", arg.name)); } catch { return null; }`, { name });
/** As after a start of Zen, with no record of an earlier prompt: the next offer is the first. A test's quit that Zen went through with is over, too. */
const fresh = () => chrome(`P.uninstall(); P.now = P.__now; await IOUtils.remove(PathUtils.join(arg.home, "update", "prompted.json"), { ignoreAbsent: true });`);
/** Presses one of the doorhanger's buttons, as the user's click does. */
const press = which => chrome(`await until(() => win.PanelUI.notificationPanel.state === "open"); popup()[arg.which].click(); await sleep(300);`, { which });

before(async () => {
  h = await setup();
  home = await h.chrome(`return service.paths.home;`);
  sessionPrefs = await h.chrome(`return Services.prefs.getChildList("browser.sessionstore.").filter(n => Services.prefs.prefHasUserValue(n));`);
  await chrome(`
    P.__quit = P.quitZen;
    P.__now = P.now;
    P.__page = Services.prefs.prefHasUserValue(arg.page) ? Services.prefs.getIntPref(arg.page) : null;
    Services.prefs.setIntPref(arg.page, 3);
    win.focus();
    await sleep(300);
  `, { page: PAGE });
});

after(async () => {
  await chrome(`
    P.uninstall();
    if (P.__quit) P.quitZen = P.__quit;
    if (P.__now) P.now = P.__now;
    if (P.__page === null) Services.prefs.clearUserPref(arg.page);
    else if (P.__page !== undefined) Services.prefs.setIntPref(arg.page, P.__page);
    AMN.removeNotification("update-restart");
    for (const name of ["pending.json", "prompted.json", "quit.json"]) await IOUtils.remove(PathUtils.join(arg.home, "update", name), { ignoreAbsent: true });
    for (const p of win.document.querySelectorAll("panel, menupopup")) if (p.state === "open" || p.state === "showing") p.hidePopup();
  `, { page: PAGE }).catch(() => {});
  await h?.close();
});

test("an offer is refused unless the waiter waits to install that release, and it's newer", async () => {
  await pending(null);
  await assert.rejects(offer(VERSION), { code: "ZEN_INVALID_ARGUMENT", message: /isn't waiting to install 99\.0\.0/ });
  await pending("98.0.0");
  await assert.rejects(offer(VERSION), { code: "ZEN_INVALID_ARGUMENT", message: /isn't waiting to install 99\.0\.0/ });
  await pending("0.0.1");
  await assert.rejects(offer("0.0.1"), { code: "ZEN_INVALID_ARGUMENT", message: /isn't older than 0\.0\.1/ });
  await assert.rejects(offer("soon"), { code: "ZEN_INVALID_ARGUMENT", message: /needs a version x\.y\.z/ });
  const s = await state();
  assert.equal(s.shown, "none");
  assert.equal(s.badge, null);
});

test("the first offer puts the doorhanger up, with zenius's words and Zen's update icon", async () => {
  await pending(VERSION);
  assert.deepEqual(await offer(VERSION), { shown: "prompt" });
  await chrome(`await until(() => win.PanelUI.notificationPanel.state === "open");`);
  const s = await state();
  assert.equal(s.shown, "prompt");
  assert.deepEqual(
    { label: s.popup?.label, button: s.popup?.button, secondary: s.popup?.secondary, text: s.popup?.text },
    {
      label: "zenius 99.0.0 is ready",
      button: "Quit and update",
      secondary: "Not now",
      text: "It installs when Zen quits. Quit now, and Zen opens again by itself in a few seconds, with your tabs and windows.",
    },
  );
  assert.match(s.popup.icon, /update-badge\.svg/);
  assert.equal(s.row?.hidden, false, "the menu's row is there while the notification is up");
  assert.deepEqual(await offer(VERSION), { shown: "prompt" }, "offered again, it stays as it is");
});

test("Not now leaves Zen's update badge and the menu's row, and the prompt waits a day", async () => {
  const before = Date.now();
  await press("secondaryButton");
  const s = await state();
  assert.equal(s.shown, "badge");
  assert.notEqual(s.panel, "open");
  assert.equal(s.badge, "zenius-update");
  assert.deepEqual(s.row, { hidden: false, label: "zenius 99.0.0 ready — quit and update" });
  const prompted = await readFile("prompted.json");
  assert.equal(prompted?.version, VERSION);
  assert.ok(prompted.at >= before && prompted.at <= Date.now(), JSON.stringify(prompted));
  assert.deepEqual(await offer(VERSION), { shown: "badge" }, "within the day, the badge only");
  await chrome(`P.now = () => Date.now() + arg.later;`, { later: DAY + 60_000 });
  assert.deepEqual(await offer(VERSION), { shown: "prompt" }, "a day later, the doorhanger again");
  await chrome(`P.now = P.__now;`);
  await press("secondaryButton");
});

test("never over another prompt in the app menu, such as Zen's own update", async () => {
  await fresh();
  await chrome(`
    AMN.showNotification("update-restart", { callback() {} }, { callback() {}, dismiss: true });
    await until(() => win.PanelUI.notificationPanel.state === "open");
  `);
  assert.deepEqual(await offer(VERSION), { shown: "badge" }, "due, but Zen's own prompt is up");
  const own = await chrome(`
    const n = AMN.notifications.find(x => x.id === "update-restart");
    const r = { dismissed: n?.dismissed, open: win.PanelUI.notificationPanel.state };
    AMN.removeNotification("update-restart");
    return r;
  `);
  assert.deepEqual(own, { dismissed: false, open: "open" }, "Zen's own prompt stays up");
});

test("Quit and update leaves the marker, then quits as the app menu's Quit does; a cancelled quit takes it back", async () => {
  // Cancelled: Zen's quit checks said no.
  await fresh();
  await chrome(`
    P.calls = [];
    P.quitZen = w => { P.calls.push({ window: w === win }); return false; };
  `);
  assert.deepEqual(await offer(VERSION), { shown: "prompt" });
  await press("button");
  const cancelled = await chrome(`
    await until(() => P.calls.length === 1);
    await sleep(200);
    return {
      calls: P.calls,
      marker: await IOUtils.exists(PathUtils.join(arg.home, "update", "quit.json")),
      shown: P.state().shown,
    };
  `);
  assert.deepEqual(cancelled.calls, [{ window: true }], "the quit gets the window");
  assert.equal(cancelled.marker, false, "the marker is taken back");
  assert.equal(cancelled.shown, "badge", "the badge stays");

  // Quitting: the marker for the waiter, in the form it reads with sed.
  await fresh();
  await chrome(`
    P.calls = [];
    P.quitZen = () => { P.calls.push(1); return true; };
  `);
  assert.deepEqual(await offer(VERSION), { shown: "prompt" });
  const at = Math.floor(Date.now() / 1000);
  await press("button");
  const quitting = await chrome(`
    await until(() => P.calls.length === 1);
    const file = PathUtils.join(arg.home, "update", "quit.json");
    const text = await IOUtils.readUTF8(file);
    await IOUtils.remove(file);
    return { text, prefs: Services.prefs.getChildList("browser.sessionstore.").filter(n => Services.prefs.prefHasUserValue(n) && !arg.before.includes(n)) };
  `, { before: sessionPrefs });
  const marker = JSON.parse(quitting.text);
  assert.equal(marker.version, VERSION);
  assert.ok(marker.at >= at - 1 && marker.at <= Math.floor(Date.now() / 1000) + 1, quitting.text);
  assert.match(quitting.text, /^\{"version":"99\.0\.0","at":\d+\}$/, "compact, as the waiter's sed reads it");
  assert.deepEqual(quitting.prefs, [], "no session pref changes: Zen's own setting decides what comes back");
});

test("the user calls their own quit off while a click looks, and clicks again: what the first look finds at last changes nothing", async () => {
  await fresh();
  await chrome(`
    P.calls = [];
    P.quitZen = () => { P.calls.push(1); return true; };
  `);
  assert.deepEqual(await offer(VERSION), { shown: "prompt" });
  const r = await chrome(`
    const { pending } = P;
    let find;
    P.pending = () => new Promise(resolve => (find = resolve));
    try {
      AMN.callMainAction(win, P.current, false);
      await until(() => find);
    } finally {
      P.pending = pending;
    }
    // "Quit Zen?", and they say no.
    const request = Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool);
    Services.obs.notifyObservers(request, "quit-application-requested");
    request.data = true;
    await until(() => !P.quitting);
    AMN.callMainAction(win, P.current, false);
    await until(() => P.calls.length);
    find(null); // as once the waiter has stopped
    await sleep(200);
    const file = PathUtils.join(arg.home, "update", "quit.json");
    const { version } = await IOUtils.readJSON(file);
    await IOUtils.remove(file);
    return { calls: P.calls.length, shown: P.state().shown, quitting: P.quitting, marker: version };
  `);
  assert.deepEqual(r, { calls: 1, shown: "badge", quitting: true, marker: VERSION }, "the second click's quit goes on, and so does the offer");
});

test("Quit and update after the waiter stopped takes the offer away, and Zen stays open", async () => {
  // The waiter took its pending.json away but couldn't reach Zen to withdraw.
  await fresh();
  await chrome(`
    P.calls = [];
    P.quitZen = () => { P.calls.push(1); return true; };
  `);
  assert.deepEqual(await offer(VERSION), { shown: "prompt" });
  await pending(null);
  try {
    await press("button");
    const r = await chrome(`
      await until(() => P.state().shown === "none");
      // The click left it first of all, and takes it away once it's over.
      const file = PathUtils.join(arg.home, "update", "quit.json");
      for (const end = Date.now() + 5000; (await IOUtils.exists(file)) && Date.now() < end; ) await sleep(50);
      return {
        calls: P.calls.length,
        marker: await IOUtils.exists(file),
        badge: win.PanelUI.menuButton.getAttribute("badge-status"),
        row: row()?.hidden,
      };
    `);
    assert.deepEqual(r, { calls: 0, marker: false, badge: null, row: true });
  } finally {
    await pending(VERSION);
  }
});

test("the words promise the tabs only when Zen's setting brings them back", async () => {
  const words = () =>
    chrome(`
      const r = row();
      return { text: popup()?.querySelector("#zenius-update-description")?.textContent, nova: r?.querySelector(".appMenu-update-banner-description")?.textContent };
    `);
  assert.deepEqual(await words(), { text: "It installs when Zen quits. Quit now, and Zen opens again by itself in a few seconds, with your tabs and windows.", nova: "Zen reopens by itself, with your tabs." });
  // Zen keeps only pinned tabs at start unless browser.startup.page is 3.
  await chrome(`Services.prefs.setIntPref(arg.page, 1);`, { page: PAGE });
  try {
    await offer(VERSION);
    assert.deepEqual(await words(), { text: "It installs when Zen quits. Quit now, and Zen opens again by itself in a few seconds.", nova: "Zen reopens by itself." });
  } finally {
    await chrome(`Services.prefs.setIntPref(arg.page, 3);`, { page: PAGE });
  }
  await offer(VERSION);
  assert.deepEqual((await words()).nova, "Zen reopens by itself, with your tabs.");
});

test("the app menu's row does what Quit and update does, and closes the menu", async () => {
  const r = await chrome(`
    P.calls = [];
    P.quitZen = () => { P.calls.push(1); return false; };
    await until(() => P.state().shown === "badge");
    // The menu's views wait in a template, outside the document, until the
    // menu first opens: a click there goes nowhere. Zen's default layout on
    // the Mac hides the menu button, so it shows here while the menu opens.
    const PREF = "zen.view.mac.show-three-dot-menu";
    const had = Services.prefs.prefHasUserValue(PREF) ? Services.prefs.getBoolPref(PREF) : null;
    Services.prefs.setBoolPref(PREF, true);
    try {
      await win.PanelUI.show();
      await until(() => win.PanelUI.panel.state === "open");
      const shown = { connected: row().isConnected, hidden: row().hidden };
      row().click();
      await until(() => P.calls.length === 1);
      await until(() => win.PanelUI.panel.state === "closed");
      await sleep(200);
      return { shown, calls: P.calls.length, state: P.state().shown };
    } finally {
      if (had === null) Services.prefs.clearUserPref(PREF);
      else Services.prefs.setBoolPref(PREF, had);
    }
  `);
  assert.deepEqual(r, { shown: { connected: true, hidden: false }, calls: 1, state: "badge" });
});

test("a window opened later gets the prompt's doorhanger, badge and row", async () => {
  const later = await chrome(`
    const w2 = win.OpenBrowserWindow();
    await new Promise(r => w2.addEventListener("load", r, { once: true }));
    await w2.delayedStartupPromise;
    await w2.gZenWorkspaces.promiseInitialized;
    await until(() => !!popup(w2));
    await sleep(300);
    const r = { popup: !!popup(w2), badge: w2.PanelUI.menuButton.getAttribute("badge-status"), row: row(w2) ? { hidden: row(w2).hidden, label: row(w2).getAttribute("label") } : null };
    const gone = new Promise(res => w2.addEventListener("unload", res, { once: true }));
    w2.close();
    await gone;
    win.focus();
    await sleep(300);
    return r;
  `);
  assert.deepEqual(later, { popup: true, badge: "zenius-update", row: { hidden: false, label: "zenius 99.0.0 ready — quit and update" } });
});

test("withdraw takes the prompt, the badge and the row away", async () => {
  assert.deepEqual(await h.call("update.withdraw", {}), { removed: true });
  const s = await state();
  assert.equal(s.shown, "none");
  assert.equal(s.badge, null);
  assert.equal(s.row?.hidden, true);
  assert.deepEqual(await h.call("update.withdraw", {}), { removed: false });
});

test("uninstall takes the doorhanger and the row out of every window, and a later offer brings them back", async () => {
  await offer(VERSION);
  const gone = await chrome(`
    P.uninstall();
    await sleep(200);
    return { popup: !!popup(), row: !!row(), shown: P.state().shown, badge: win.PanelUI.menuButton.getAttribute("badge-status") };
  `);
  assert.deepEqual(gone, { popup: false, row: false, shown: "none", badge: null });
  await offer(VERSION);
  const back = await state();
  assert.notEqual(back.shown, "none");
  assert.equal(back.row?.hidden, false, "the row is made again");
  await chrome(`P.uninstall();`);
});
