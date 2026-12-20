// zenius's watch across Zen's Space lock (runtime/JS/zenius/ui/watch.sys.mjs).
// Zen 1.27 (macOS and Windows, zen.spaces.lock.enabled) keeps a locked
// Space's tabs hidden until the user authenticates with their OS account: it
// selects its empty tab, turns any selection of the Space's tabs into it,
// and asks for the OS credentials when the user switches there. A watch begun
// there waits for that prompt: once the user unlocks, it begins on the tab
// Zen brings back, as it would have unlocked; a cancel, after which Zen goes
// back to the user's Space, ends it without a word. A lock during a watch
// (Lock Now, the screen lock, idle) suspends it: nothing of the watch shows
// over the lock, and after the unlock it resumes if the user is back on the
// task's tab, or ends as it always has. Where Zen has no Space lock (an older
// Zen, Linux, the pref off) the watch is as it always was.
//
// The lock goes on and off through Zen's own code: the Space menu's Lock
// (gZenWorkspaces.toggleSpaceLock), Lock Now (lockSpacesNow), the screen
// lock's observer topic, ZenSpaceLock's idle observer, and its "active" (the
// user is back), with Zen's own unlock and fallback after the prompt.
// The one stand-in is the OS: its re-authentication
// (@mozilla.org/security/osreauthenticator;1) would put the system's password
// or Touch ID sheet on the screen, so it's swapped for a stub that answers as
// each test says, as Gecko's MockRegistrar does, checked before anything is
// locked, and put back at the end. The file skips where Zen has no Space
// lock, and says why. Where Zen has it but the stub can't be swapped in,
// every test fails before anything locks.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { iso, setup } from "./lib.mjs";

const NAME = "UI watch lock";
const REAUTH = "@mozilla.org/security/osreauthenticator;1";
let h;
let task;
/** Tasks a test makes for itself, finished at the end whatever happened. */
const more = [];
/** Why the file skips: Zen has no Space lock here. Null where it has one. */
let skip = "not set up";
/** Why every test fails: Zen has the lock, but the stub didn't take. */
let broken = null;
let P;

/**
 * Whether test `t` runs: it skips where Zen has no Space lock, and fails at
 * once, before anything locks, where the stub didn't take (the real OS
 * sheet would come up).
 */
function ready(t) {
  if (skip) {
    t.skip(skip);
    return false;
  }
  if (broken) {
    assert.fail(broken);
  }
  return true;
}

/** Another task of the test's own, in the Agents Space, on a page. */
async function newTask(name) {
  const { id } = await h.createSpace({ name });
  more.push(id);
  await h.call("page.goto", { space: id, page: "p1", url: `${h.base}/` });
  return id;
}

before(async () => {
  h = await setup();
  // Zen's Space lock: its API (Zen 1.27), and the platform and pref it needs.
  const lock = await h.chrome(`
    const zw = gZenWorkspaces;
    if (typeof zw.isSpaceLocked !== "function" || typeof zw.toggleSpaceLock !== "function") {
      return { reason: "Zen " + Services.appinfo.version + " has no Space lock (gZenWorkspaces.isSpaceLocked)" };
    }
    const { ZenSpaceLock } = ChromeUtils.importESModule("resource:///modules/zen/ZenSpaceLock.sys.mjs");
    if (!ZenSpaceLock.supported) {
      return { reason: "Zen's Space lock isn't supported here (" + Services.appinfo.OS + ", zen.spaces.lock.enabled " + Services.prefs.getBoolPref("zen.spaces.lock.enabled", false) + ")" };
    }
    return { reason: null };
  `);
  if (lock.reason) {
    skip = lock.reason;
    return;
  }
  skip = null;
  // A tab of the user's own to come back to, as watch.test.mjs has.
  await h.chrome(`
    const t = win.gBrowser.addTab(${JSON.stringify(`${h.base}/?watch-lock-user`)}, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    t.setAttribute("zen-ux-watch-lock-user", "true");
    win.gBrowser.selectedTab = t;
    return true;
  `);
  const userView = await h.call("dev.viewState");
  ({ id: task } = await h.createSpace({ name: NAME }));
  await h.call("page.goto", { space: task, page: "p1", url: `${h.base}/` });
  // The stub, before anything is locked. A lookup made before the swap and
  // a fresh one must both reach it: else ZenSpaceLock might reach the real
  // sheet, and nothing here locks.
  const stub = await h.chrome(`
    const contract = ${JSON.stringify(REAUTH)};
    const Ci_ = Components.interfaces;
    const registrar = Components.manager.QueryInterface(Ci_.nsIComponentRegistrar);
    const early = Components.classes[contract];
    const S = {
      calls: [],
      mode: "no",
      pending: null,
      events: [],
      idle: Services.prefs.prefHasUserValue("zen.spaces.lock.idle-minutes") ? Services.prefs.getIntPref("zen.spaces.lock.idle-minutes") : null,
    };
    const stub = {
      QueryInterface: ChromeUtils.generateQI(["nsIOSReauthenticator"]),
      asyncReauthenticateUser(prompt, caption) {
        S.calls.push({ prompt: String(prompt), caption: String(caption), at: Date.now() });
        if (S.mode === "hold") {
          return new Promise(resolve => {
            S.pending = ok => {
              S.pending = null;
              resolve([ok, false]);
            };
          });
        }
        return Promise.resolve([S.mode === "yes", false]);
      },
    };
    stub.wrappedJSObject = stub;
    S.factory = { createInstance: iid => stub.QueryInterface(iid), QueryInterface: ChromeUtils.generateQI(["nsIFactory"]) };
    S.originalCID = registrar.contractIDToCID(contract);
    S.cid = Services.uuid.generateUUID();
    registrar.registerFactory(S.cid, "watch-lock.test.mjs: OS reauthentication stub", contract, S.factory);
    win.__zuLock = S;
    const reaches = c => {
      try {
        return c.getService(Ci_.nsIOSReauthenticator).wrappedJSObject === stub;
      } catch {
        return false;
      }
    };
    // The window's watch changes, as the agent sidebar hears them.
    S.onWatch = e => S.events.push(e.detail ?? null);
    win.addEventListener("zenius-watch", S.onWatch);
    // Zen's idle lock goes off for the file: the machine's own idle time
    // would lock in the middle of a test.
    Services.prefs.setIntPref("zen.spaces.lock.idle-minutes", 0);
    return { early: reaches(early), fresh: reaches(Components.classes[contract]) };
  `);
  if (!stub.early || !stub.fresh) {
    // A failure, not a skip: Zen has the lock here, and a lane that reports
    // these tests skipped would run none of them. Nothing was locked.
    broken = `the OS re-authentication couldn't be swapped for the stub (${JSON.stringify(stub)}), so nothing was locked`;
    return;
  }
  P = `
    const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;
    const { ZenSpaceLock: ZL } = ChromeUtils.importESModule("resource:///modules/zen/ZenSpaceLock.sys.mjs");
    const S = win.__zuLock;
    const zw = gZenWorkspaces;
    const doc = win.document;
    const sleep = ms => new Promise(r => win.setTimeout(r, ms));
    const until = async (fn, ms = 5000) => {
      const end = Date.now() + ms;
      while (!fn()) {
        if (Date.now() > end) throw new Error("timed out: " + fn);
        await sleep(25);
      }
    };
    const rec = ctx.spaces.peek(${task});
    const agents = rec.uuid;
    const taskTab = () => ctx.resolvePage({ space: ${task}, page: "p1" }).tab;
    const userSpace = ${JSON.stringify(userView.windows[0].activeWorkspace)};
    const userTab = doc.querySelector(".tabbrowser-tab[zen-ux-watch-lock-user]");
    const atUser = () => zw.activeWorkspace === userSpace && gBrowser.selectedTab === userTab;
    const strip = doc.getElementById("zenius-agents-strip");
    const chip = () => doc.getElementById("zenius-watch-pill");
    // The agent sidebar's mark of the watched task, for the task it lists:
    // its feed read as the sidebar reads it, as when the user picks the task
    // there.
    const sidebarUid = () => {
      const service = win.ucAgentSidebar?.AgentService;
      service?.externalTasks?.()?.sync();
      return service?.taskOfSpace?.(${task})?.uid ?? null;
    };
    // What the window shows of the task and of the watch.
    const view = () => {
      const t = gBrowser.selectedTab;
      return {
        space: zw.activeWorkspace === agents ? "agents" : zw.activeWorkspace === userSpace ? "user" : "other",
        tab: t === taskTab() ? "task" : t === userTab ? "user" : t.hasAttribute("zen-empty-tab") ? "empty" : "other",
        locked: zw.isSpaceLocked(agents),
        watching: UI.watching(win) === ${task} ? "task" : UI.watching(win),
        strip: strip?.getAttribute("watching") ?? null,
        stripName: strip?.getAttribute("watching") ? (strip.querySelector(".zenius-strip-name")?.textContent ?? null) : null,
        chip: !!chip() && !chip().hidden,
        chipName: !!chip() && !chip().hidden ? (chip().querySelector(".zenius-watch-name")?.textContent ?? null) : null,
        // Whether the strip names the task anywhere: its words, tooltip or label.
        stripNames: [strip?.textContent, strip?.getAttribute("title"), strip?.getAttribute("aria-label")].some(s => (s ?? "").includes(${JSON.stringify(NAME)})),
        sidebar: doc.documentElement.getAttribute("data-zenius-watching"),
      };
    };
    // Whether the strip or the chip names a task anywhere: words, tooltip or
    // label.
    const names = name => [strip?.textContent, strip?.getAttribute("title"), strip?.getAttribute("aria-label"), chip() && !chip().hidden ? chip().textContent : ""].some(s => (s ?? "").includes(name));
    // The user's Ctrl+Tab, down and up, from chrome (trusted).
    const key = type => win.dispatchEvent(new win.KeyboardEvent(type, { key: "Tab", code: "Tab", keyCode: 9, ctrlKey: true, bubbles: true, cancelable: true }));
    const ctrlTab = () => {
      const stopped = !key("keydown");
      key("keyup");
      return stopped;
    };
    const backToUser = async () => {
      if (UI.watching(win) !== null || UI.watchingDone(win) !== null) await UI.stopWatching(win, { back: false });
      if (zw.activeWorkspace !== userSpace) await zw.changeWorkspaceWithID(userSpace);
      if (gBrowser.selectedTab !== userTab) gBrowser.selectedTab = userTab;
      await until(atUser);
    };
    // Zen's own unlock with the user's yes, from wherever the window is.
    const unlockAll = async () => {
      S.mode = "yes";
      await ZL.unlock(win);
      S.mode = "no";
    };
    // Lock the Agents Space as the user would: its menu's Lock, once (which
    // leaves it open until the next lock), then Lock Now.
    const lockNow = async () => {
      if (!zw.getWorkspaceFromId(agents).locked) {
        const here = zw.activeWorkspace;
        await zw.changeWorkspaceWithID(agents);
        await zw.toggleSpaceLock();
        if (here !== agents) await zw.changeWorkspaceWithID(here);
      }
      zw.lockSpacesNow();
      await until(() => zw.isSpaceLocked(agents));
    };
    const sidebarCollapsed = async collapsed => {
      Services.prefs.setBoolPref("zen.view.sidebar-expanded", !collapsed);
      await until(() => (doc.documentElement.getAttribute("zen-sidebar-expanded") === "true") === !collapsed);
      await sleep(400);
    };
  `;
});

after(async () => {
  // The lock's mark off, in Zen's memory and in its session file. A run ends
  // with a kill (zen-dev.sh stop), which skips Zen's own save, so a lane that
  // keeps its profile would start its next run with the Agents Space locked
  // whenever a periodic save caught the mark, and that run's first switch
  // there would bring up the real OS sheet. Saved and read back, as
  // tests/core/lib.mjs does for the Spaces it removes. Every step runs, and
  // the ones that failed are named. Null where nothing could be locked.
  const unlocked =
    h && P
      ? await h
          .chrome(
            `${P}
        const failed = [];
        const step = async (what, fn) => {
          try {
            await fn();
          } catch (e) {
            failed.push(what + ": " + e);
          }
        };
        S.mode = "yes";
        S.pending?.(true);
        if (win.__zuAnnounce) {
          win.A11yUtils.announce = win.__zuAnnounce;
          delete win.__zuAnnounce;
        }
        await step("the watch's end", () => UI.stopWatching(win, { back: false }));
        // The lock off without a prompt: open, as the menu's Lock leaves a
        // Space it just locked, then the field gone (its own "off" step).
        await step("the lock's mark", async () => {
          const sp = zw.getWorkspaceFromId(agents);
          ZL.markUnlocked(agents);
          if (sp) {
            delete sp.locked;
            await zw.saveWorkspace(sp);
          }
          ZL.updateWindow(win);
        });
        Services.prefs.clearUserPref("zen.view.sidebar-expanded");
        Services.prefs.clearUserPref("zen.spaces.lock.enabled");
        let saved = null;
        await step("Zen's session file", async () => {
          const { SessionSaver } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs");
          await SessionSaver.run();
          const file = PathUtils.join(PathUtils.profileDir, "zen-sessions.jsonlz4");
          for (const end = Date.now() + 10000; Date.now() < end; await sleep(50)) {
            const data = await IOUtils.readJSON(file, { decompress: true }).catch(() => null);
            saved = (data?.spaces ?? []).find(s => s.uuid === agents) ?? null;
            if (saved && !saved.locked) break;
          }
        });
        await step("the way back to the user's tab", () => backToUser());
        return {
          memory: !zw.getWorkspaceFromId(agents)?.locked && !zw.isSpaceLocked(agents),
          file: saved ? !saved.locked : "the Space isn't in it",
          failed,
        };
      `
          )
          .catch(e => `the cleanup didn't run: ${e}`)
      : null;
  // The OS's re-authentication back, and the idle lock's pref, whenever the
  // stub went in, the tests run or not: null with no stub, else whether the
  // contract is the original's again. And the user's tab goes, as
  // watch.test.mjs's does.
  const restored = await h
    ?.chrome(
      `
      const userTab = win.document.querySelector(".tabbrowser-tab[zen-ux-watch-lock-user]");
      if (userTab) win.gBrowser.removeTab(userTab, { animate: false });
      const S = win.__zuLock;
      if (!S) return null;
      delete win.__zuLock;
      win.removeEventListener("zenius-watch", S.onWatch);
      if (S.idle === null) Services.prefs.clearUserPref("zen.spaces.lock.idle-minutes");
      else Services.prefs.setIntPref("zen.spaces.lock.idle-minutes", S.idle);
      const contract = ${JSON.stringify(REAUTH)};
      const registrar = Components.manager.QueryInterface(Components.interfaces.nsIComponentRegistrar);
      registrar.unregisterFactory(S.cid, S.factory);
      registrar.registerFactory(S.originalCID, "", contract, null);
      return registrar.contractIDToCID(contract).equals(S.originalCID);
    `
    )
    .catch(e => String(e));
  // The tests' own tasks have finished already, unless a test failed first.
  for (const space of [task, ...more]) {
    if (space !== undefined) {
      await h?.call("spaces.finish", { space, keep: [] }).catch(() => {});
    }
  }
  await h?.close();
  if (h) {
    assert.ok(restored === null || restored === true, `the OS re-authentication is back: ${restored}`);
    if (unlocked !== null) {
      assert.deepEqual(unlocked, { memory: true, file: true, failed: [] }, "the lock's mark is off, in Zen's memory and in its session file, and every step of the cleanup went through");
    }
  }
});

test("a Watch or Show tab begun while the task's Space is locked waits for Zen's unlock prompt, showing nothing; once the user authenticates it begins on the task's tab Zen brings back, as it would have unlocked: the strip or the chip, the agent sidebar's mark, and Ctrl+Tab back to the user's tab", async t => {
  if (!ready(t)) {
    return;
  }
  const out = await h.chrome(`${P}
    const res = {};
    // The agent sidebar's Watch, with the strip in view; the tasks panel's
    // Open (goToTask), with the sidebar collapsed, where the chip says it.
    for (const [entry, collapsed] of [["watch", false], ["goToTask", true]]) {
      await backToUser();
      await sidebarCollapsed(collapsed);
      await lockNow();
      const r = (res[entry] = { locked: view(), uid: sidebarUid() });
      S.events.length = 0;
      S.calls.length = 0;
      S.mode = "hold";
      let settled = null;
      const begun = (entry === "watch" ? UI.watch(rec, win, { tab: null }) : UI.goToTask(rec, null, win)).then(v => (settled = v));
      await until(() => S.calls.length === 1);
      await sleep(300);
      r.asking = { ...view(), settled, events: S.events.length };
      S.pending(true);
      S.mode = "no";
      await until(() => settled !== null);
      await sleep(collapsed ? 600 : 300);
      r.unlocked = { ...view(), settled, events: [...S.events], prompts: S.calls.length };
      r.back = { stopped: ctrlTab() };
      await until(atUser, 3000).catch(() => {});
      r.back.view = view();
      await begun;
    }
    await sidebarCollapsed(false);
    return res;
  `);
  for (const [entry, r] of Object.entries(out)) {
    const mode = entry === "watch" ? "strip" : "chip";
    assert.deepEqual(
      { space: r.locked.space, tab: r.locked.tab, locked: r.locked.locked },
      { space: "user", tab: "user", locked: true },
      `${entry}: the premise: the Agents Space is locked and the user is on their own tab`
    );
    assert.deepEqual(
      { space: r.asking.space, tab: r.asking.tab, watching: r.asking.watching, strip: r.asking.strip, stripNames: r.asking.stripNames, chip: r.asking.chip, settled: r.asking.settled, events: r.asking.events },
      { space: "agents", tab: "empty", watching: null, strip: null, stripNames: false, chip: false, settled: null, events: 0 },
      `${entry}: while Zen asks, the window is on the locked Space's empty tab, and the watch hasn't begun: nothing shows of it`
    );
    assert.equal(r.unlocked.settled, true, `${entry}: it resolves once the user unlocks: the window shows the task`);
    assert.equal(r.unlocked.prompts, 1, `${entry}: one prompt, Zen's`);
    assert.deepEqual(
      { space: r.unlocked.space, tab: r.unlocked.tab, locked: r.unlocked.locked, watching: r.unlocked.watching, strip: r.unlocked.strip, chip: r.unlocked.chip },
      { space: "agents", tab: "task", locked: false, watching: "task", strip: "true", chip: mode === "chip" },
      `${entry}: after the unlock: the task's tab, watched, and the ${mode} says so`
    );
    if (mode === "strip") {
      assert.equal(r.unlocked.stripName, iso(NAME), `${entry}: the strip names the task`);
    } else {
      assert.match(r.unlocked.chipName ?? "", new RegExp(NAME), `${entry}: the chip names the task`);
    }
    assert.deepEqual(r.unlocked.events, [{ space: task, done: false }], `${entry}: the window tells of the watch once, as an unlocked Watch does`);
    if (r.uid) {
      assert.equal(r.asking.sidebar, null, `${entry}: while Zen asks, the agent sidebar marks nothing`);
      assert.equal(r.unlocked.sidebar, r.uid, `${entry}: the agent sidebar marks the task as watched`);
    } else {
      t.diagnostic(`${entry}: the agent sidebar lists no task for it, so its mark isn't checked`);
    }
    assert.equal(r.back.stopped, true, `${entry}: Ctrl+Tab is the watch's`);
    assert.deepEqual(
      { space: r.back.view.space, tab: r.back.view.tab, watching: r.back.view.watching, strip: r.back.view.strip, chip: r.back.view.chip },
      { space: "user", tab: "user", watching: null, strip: null, chip: false },
      `${entry}: Ctrl+Tab goes back to the user's tab, where they were before`
    );
  }
});

test("Show tab (goToTask) or a Watch while the task's Space is locked: when the user cancels Zen's prompt, Zen goes back to the user's Space and the watch ends without having begun: no strip, no chip, no word to the agent sidebar, and a later unlock begins nothing", async t => {
  if (!ready(t)) {
    return;
  }
  const out = await h.chrome(`${P}
    const res = {};
    for (const entry of ["goToTask", "watch"]) {
      await backToUser();
      await lockNow();
      S.events.length = 0;
      S.calls.length = 0;
      S.mode = "hold";
      let settled = null;
      // AgentService.showHandOffTab's call: the task's front tab, by its id.
      const shown = (entry === "watch" ? UI.watch(rec, win, { tab: null }) : UI.goToTask(rec, ctx.service.pages.tabId(ctx.service.pages.frontTab(rec)), win)).then(v => (settled = v));
      await until(() => S.calls.length === 1);
      await sleep(300);
      const r = (res[entry] = { uid: sidebarUid(), asking: { ...view(), settled } });
      S.pending(false);
      S.mode = "no";
      await until(() => settled !== null);
      await sleep(300);
      r.cancelled = { ...view(), settled, events: [...S.events] };
      // The user unlocks later, from their own Space: nothing begins.
      await unlockAll();
      await sleep(300);
      r.laterUnlock = { ...view(), events: [...S.events] };
      await shown;
    }
    return res;
  `);
  for (const [entry, r] of Object.entries(out)) {
    assert.deepEqual(
      { space: r.asking.space, tab: r.asking.tab, watching: r.asking.watching, strip: r.asking.strip, stripNames: r.asking.stripNames, chip: r.asking.chip, settled: r.asking.settled },
      { space: "agents", tab: "empty", watching: null, strip: null, stripNames: false, chip: false, settled: null },
      `${entry}: while Zen asks, nothing of the watch shows`
    );
    assert.equal(r.cancelled.settled, false, `${entry}: a cancel: the window doesn't show the task`);
    assert.deepEqual(
      { space: r.cancelled.space, tab: r.cancelled.tab, locked: r.cancelled.locked, watching: r.cancelled.watching, strip: r.cancelled.strip, chip: r.cancelled.chip },
      { space: "user", tab: "user", locked: true, watching: null, strip: null, chip: false },
      `${entry}: Zen goes back to the user's tab, the Space still locked, and no watch`
    );
    assert.deepEqual(r.cancelled.events, [], `${entry}: no watch began or ended: the agent sidebar hears nothing`);
    assert.equal(r.cancelled.sidebar, null, `${entry}: the agent sidebar marks nothing`);
    assert.deepEqual(
      { space: r.laterUnlock.space, tab: r.laterUnlock.tab, locked: r.laterUnlock.locked, watching: r.laterUnlock.watching, events: r.laterUnlock.events },
      { space: "user", tab: "user", locked: false, watching: null, events: [] },
      `${entry}: a later unlock moves nothing and begins no watch`
    );
  }
});

test("a lock during a watch (Lock Now, idle) suspends it: over Zen's lock the strip and the chip show nothing of the task, the agent sidebar keeps its mark, and once the user unlocks, back on the task's tab, the watch resumes with its way back", async t => {
  if (!ready(t)) {
    return;
  }
  const out = await h.chrome(`${P}
    await backToUser();
    // The Space marked locked, then open, whatever ran before: each test
    // runs alone too (--test-name-pattern).
    await lockNow();
    await unlockAll();
    const res = {};
    for (const collapsed of [false, true]) {
      await backToUser();
      await sidebarCollapsed(collapsed);
      S.events.length = 0;
      S.calls.length = 0;
      res[collapsed ? "chip" : "strip"] = await (async () => {
        const r = { uid: sidebarUid() };
        r.shown = await UI.watch(rec, win, { tab: null });
        await sleep(collapsed ? 600 : 200);
        r.watching = view();
        // With the window on the task: Lock Now from the Space menu, with
        // the strip in view; the idle lock, with the chip.
        if (collapsed) {
          ZL.observe(null, "idle");
        } else {
          zw.lockSpacesNow();
        }
        await until(() => zw.isSpaceLocked(agents));
        await sleep(collapsed ? 600 : 200);
        r.locked = view();
        r.eventsLocked = [...S.events];
        // The user is back: Zen asks (ZenSpaceLock's "active"), and they
        // authenticate.
        S.mode = "yes";
        ZL.observe(null, "active");
        await until(() => !zw.isSpaceLocked(agents));
        S.mode = "no";
        await sleep(collapsed ? 600 : 300);
        r.unlocked = view();
        r.events = [...S.events];
        r.prompts = S.calls.length;
        r.back = { stopped: ctrlTab() };
        await until(atUser, 3000).catch(() => {});
        r.back.view = view();
        return r;
      })();
    }
    await sidebarCollapsed(false);
    return res;
  `);
  for (const [mode, r] of Object.entries(out)) {
    const lock = mode === "strip" ? "Lock Now" : "idle";
    assert.equal(r.shown, true, `${mode}: the premise: the Watch begins on the unlocked Space`);
    assert.deepEqual(
      { tab: r.watching.tab, watching: r.watching.watching, strip: r.watching.strip, chip: r.watching.chip },
      { tab: "task", watching: "task", strip: "true", chip: mode === "chip" },
      `${mode}: the premise: the window watches the task, the ${mode} says so`
    );
    assert.deepEqual(
      { space: r.locked.space, tab: r.locked.tab, locked: r.locked.locked, watching: r.locked.watching, strip: r.locked.strip, stripNames: r.locked.stripNames, chip: r.locked.chip },
      { space: "agents", tab: "empty", locked: true, watching: "task", strip: null, stripNames: false, chip: false },
      `${mode}: over Zen's lock (${lock}) the watch is suspended, not ended, and neither the strip nor the chip names the task`
    );
    assert.deepEqual(r.eventsLocked, [{ space: task, done: false }], `${mode}: the lock ended nothing: the agent sidebar heard only the Watch`);
    if (r.uid) {
      assert.deepEqual([r.watching.sidebar, r.locked.sidebar, r.unlocked.sidebar], [r.uid, r.uid, r.uid], `${mode}: the agent sidebar keeps its mark through the lock`);
    } else {
      t.diagnostic(`${mode}: the agent sidebar lists no task for it, so its mark isn't checked`);
    }
    assert.equal(r.prompts, 1, `${mode}: one prompt, Zen's`);
    assert.deepEqual(
      { space: r.unlocked.space, tab: r.unlocked.tab, locked: r.unlocked.locked, watching: r.unlocked.watching, strip: r.unlocked.strip, chip: r.unlocked.chip },
      { space: "agents", tab: "task", locked: false, watching: "task", strip: "true", chip: mode === "chip" },
      `${mode}: after the unlock, back on the task's tab, the watch resumes and the ${mode} says so again`
    );
    if (mode === "strip") {
      assert.equal(r.unlocked.stripName, iso(NAME), `${mode}: the strip names the task again`);
    } else {
      assert.match(r.unlocked.chipName ?? "", new RegExp(NAME), `${mode}: the chip names the task again`);
    }
    assert.deepEqual(r.events, [{ space: task, done: false }], `${mode}: the watch went on through the lock`);
    assert.equal(r.back.stopped, true, `${mode}: Ctrl+Tab is still the watch's`);
    assert.deepEqual({ space: r.back.view.space, tab: r.back.view.tab, watching: r.back.view.watching }, { space: "user", tab: "user", watching: null }, `${mode}: Ctrl+Tab goes back to where the user was before the Watch`);
  }
});

test("a lock during a watch (the screen lock), then the user goes to their own Space: the watch ends, as leaving a watched task always has, and the unlock later begins nothing", async t => {
  if (!ready(t)) {
    return;
  }
  const out = await h.chrome(`${P}
    await backToUser();
    // The Space marked locked, then open, whatever ran before: each test
    // runs alone too (--test-name-pattern).
    await lockNow();
    await unlockAll();
    S.events.length = 0;
    S.calls.length = 0;
    const res = { uid: sidebarUid() };
    res.shown = await UI.watch(rec, win, { tab: null });
    await sleep(200);
    Services.obs.notifyObservers(null, "screen_lock_notification");
    await until(() => zw.isSpaceLocked(agents));
    await sleep(200);
    res.locked = view();
    // Zen's switcher, to the user's Space, while the Agents Space is locked.
    await zw.changeWorkspaceWithID(userSpace);
    if (gBrowser.selectedTab !== userTab) gBrowser.selectedTab = userTab;
    await sleep(300);
    res.left = { ...view(), events: [...S.events] };
    await unlockAll();
    await sleep(300);
    res.laterUnlock = { ...view(), events: [...S.events] };
    return res;
  `);
  assert.equal(out.shown, true, "the premise: the Watch begins on the unlocked Space");
  assert.deepEqual(
    { tab: out.locked.tab, locked: out.locked.locked, watching: out.locked.watching, strip: out.locked.strip, stripNames: out.locked.stripNames, chip: out.locked.chip },
    { tab: "empty", locked: true, watching: "task", strip: null, stripNames: false, chip: false },
    "the premise: the screen lock suspends the watch"
  );
  assert.deepEqual(
    { space: out.left.space, tab: out.left.tab, watching: out.left.watching, strip: out.left.strip, chip: out.left.chip, sidebar: out.left.sidebar, events: out.left.events },
    {
      space: "user",
      tab: "user",
      watching: null,
      strip: null,
      chip: false,
      sidebar: null,
      events: [
        { space: task, done: false },
        { space: null, done: false },
      ],
    },
    "going elsewhere ends the watch, and the agent sidebar hears it end"
  );
  assert.deepEqual(
    { space: out.laterUnlock.space, tab: out.laterUnlock.tab, watching: out.laterUnlock.watching, events: out.laterUnlock.events.length },
    { space: "user", tab: "user", watching: null, events: 2 },
    "the unlock later moves nothing and begins nothing"
  );
});

test("with zen.spaces.lock.enabled false, a Space marked locked hides nothing, and Watch begins at once, as it always has, with no prompt", async t => {
  if (!ready(t)) {
    return;
  }
  const out = await h.chrome(`${P}
    await backToUser();
    await lockNow();
    Services.prefs.setBoolPref("zen.spaces.lock.enabled", false);
    try {
      S.events.length = 0;
      S.calls.length = 0;
      S.mode = "hold";
      const res = { marked: !!zw.getWorkspaceFromId(agents).locked, locked: zw.isSpaceLocked(agents) };
      res.shown = await UI.watch(rec, win, { tab: null });
      await sleep(200);
      res.view = view();
      res.prompts = S.calls.length;
      res.events = [...S.events];
      await backToUser();
      return res;
    } finally {
      S.pending?.(false);
      S.mode = "no";
      Services.prefs.clearUserPref("zen.spaces.lock.enabled");
    }
  `);
  assert.deepEqual({ marked: out.marked, locked: out.locked }, { marked: true, locked: false }, "the premise: the Space is marked locked, and with the pref off Zen locks nothing");
  assert.equal(out.shown, true);
  assert.deepEqual(
    { space: out.view.space, tab: out.view.tab, watching: out.view.watching, strip: out.view.strip },
    { space: "agents", tab: "task", watching: "task", strip: "true" },
    "the Watch is today's: the task's tab, watched"
  );
  assert.equal(out.prompts, 0, "no prompt");
  assert.deepEqual(out.events, [{ space: task, done: false }]);
});

test("Ctrl+Tab while a watch is suspended under Zen's lock is still the watch's: it goes back to the user's tab and ends the watch, the agent sidebar hears it end, the Agents Space stays locked with no prompt, and the unlock later begins nothing", async t => {
  if (!ready(t)) {
    return;
  }
  const out = await h.chrome(`${P}
    await backToUser();
    await lockNow();
    await unlockAll();
    S.events.length = 0;
    S.calls.length = 0;
    const res = {};
    res.shown = await UI.watch(rec, win, { tab: null });
    await sleep(200);
    zw.lockSpacesNow();
    await until(() => zw.isSpaceLocked(agents));
    await sleep(200);
    res.locked = view();
    res.back = { stopped: ctrlTab() };
    await until(atUser, 3000).catch(() => {});
    await sleep(200);
    res.back.view = view();
    res.back.events = [...S.events];
    res.back.prompts = S.calls.length;
    await unlockAll();
    await sleep(300);
    res.laterUnlock = { ...view(), events: [...S.events] };
    return res;
  `);
  assert.equal(out.shown, true, "the premise: the Watch begins on the unlocked Space");
  assert.deepEqual(
    { tab: out.locked.tab, locked: out.locked.locked, watching: out.locked.watching, strip: out.locked.strip, chip: out.locked.chip },
    { tab: "empty", locked: true, watching: "task", strip: null, chip: false },
    "the premise: Lock Now suspends the watch"
  );
  assert.equal(out.back.stopped, true, "Ctrl+Tab over the lock is the watch's, not Zen's");
  assert.deepEqual(
    { space: out.back.view.space, tab: out.back.view.tab, locked: out.back.view.locked, watching: out.back.view.watching, strip: out.back.view.strip, chip: out.back.view.chip, sidebar: out.back.view.sidebar },
    { space: "user", tab: "user", locked: true, watching: null, strip: null, chip: false, sidebar: null },
    "it goes back to the user's tab and ends the watch, and the Agents Space stays locked"
  );
  assert.deepEqual(
    out.back.events,
    [
      { space: task, done: false },
      { space: null, done: false },
    ],
    "the agent sidebar hears the watch begin, then end"
  );
  assert.equal(out.back.prompts, 0, "going back asks nothing");
  assert.deepEqual(
    { space: out.laterUnlock.space, tab: out.laterUnlock.tab, watching: out.laterUnlock.watching, events: out.laterUnlock.events.length },
    { space: "user", tab: "user", watching: null, events: 2 },
    "the unlock later moves nothing and begins nothing"
  );
});

test("a task that ends while its watch is suspended under Zen's lock is said done without its name, 'Task done.', and nothing over the lock names it", async t => {
  if (!ready(t)) {
    return;
  }
  const B = "UI watch lock B";
  await h.chrome(`${P}
    await backToUser();
    await lockNow();
    await unlockAll();
    return true;
  `);
  const b = await newTask(B);
  const premise = await h.chrome(`${P}
    const recB = ctx.spaces.peek(${b});
    S.events.length = 0;
    S.calls.length = 0;
    const res = { sameSpace: recB.uuid === agents };
    res.shown = await UI.watch(recB, win, { tab: null });
    await sleep(200);
    zw.lockSpacesNow();
    await until(() => zw.isSpaceLocked(agents));
    await sleep(200);
    res.locked = { tab: view().tab, watching: UI.watching(win), strip: view().strip, chip: view().chip };
    // What a screen reader hears from here on.
    win.__zuSaid = [];
    win.__zuAnnounce = win.A11yUtils.announce;
    win.A11yUtils.announce = o => win.__zuSaid.push(o.raw);
    return res;
  `);
  // The agent finishes the task, keeping nothing, while the lock hides it.
  await h.call("spaces.finish", { space: b, keep: [] });
  const out = await h.chrome(`${P}
    const { announcementsOut } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs");
    try {
      await until(() => UI.watchingDone(win) === ${b});
      await announcementsOut(win);
      return {
        done: UI.watchingDone(win),
        locked: zw.isSpaceLocked(agents),
        tab: view().tab,
        strip: view().strip,
        chip: view().chip,
        names: names(${JSON.stringify(B)}),
        said: [...win.__zuSaid],
        events: [...S.events],
      };
    } finally {
      win.A11yUtils.announce = win.__zuAnnounce;
      delete win.__zuAnnounce;
      delete win.__zuSaid;
      await unlockAll();
      await backToUser();
    }
  `);
  assert.equal(premise.sameSpace, true, "the premise: the task's tabs are in the Agents Space");
  assert.equal(premise.shown, true, "the premise: the Watch begins on the unlocked Space");
  assert.deepEqual(premise.locked, { tab: "empty", watching: b, strip: null, chip: false }, "the premise: Lock Now suspends the watch");
  assert.deepEqual(
    { done: out.done, locked: out.locked, tab: out.tab, strip: out.strip, chip: out.chip, names: out.names },
    { done: b, locked: true, tab: "empty", strip: null, chip: false, names: false },
    "the task's end keeps the way back, and over the lock neither the strip nor the chip says anything of it"
  );
  assert.ok(
    out.said.some(s => s.includes("Task done. Control Tab goes back to your tabs.")),
    `a screen reader hears "Task done." without the task's name: ${JSON.stringify(out.said)}`
  );
  assert.ok(!out.said.some(s => s.includes(B) || s.includes("Task done:")), `nothing it hears names the task: ${JSON.stringify(out.said)}`);
  assert.deepEqual(
    out.events,
    [
      { space: b, done: false },
      { space: null, done: true },
    ],
    "the agent sidebar hears the watch begin, then its task end"
  );
});

test("a done watch under Zen's lock is suspended too, showing nothing of the task; its page closes under the lock, as in v0.2.11 (the core closes a page its user left), so after the unlock the way back ends", async t => {
  if (!ready(t)) {
    return;
  }
  const C = "UI watch lock C";
  await h.chrome(`${P}
    await backToUser();
    await lockNow();
    await unlockAll();
    return true;
  `);
  const c = await newTask(C);
  await h.chrome(`${P}
    S.events.length = 0;
    S.calls.length = 0;
    await UI.watch(ctx.spaces.peek(${c}), win, { tab: null });
    win.__zuShown = gBrowser.selectedTab;
    return true;
  `);
  // The agent finishes the task while the window watches it: its page waits
  // until the user leaves it.
  const receipt = await h.call("spaces.finish", { space: c, keep: [] });
  const out = await h.chrome(`${P}
    const page = win.__zuShown;
    delete win.__zuShown;
    const res = {};
    await until(() => UI.watchingDone(win) === ${c});
    await sleep(300);
    res.done = { done: UI.watchingDone(win), onPage: gBrowser.selectedTab === page, waits: page.isConnected && !page.closing, strip: view().strip };
    zw.lockSpacesNow();
    await until(() => zw.isSpaceLocked(agents));
    await sleep(300);
    res.locked = { done: UI.watchingDone(win), tab: view().tab, strip: view().strip, chip: view().chip, names: names(${JSON.stringify(C)}), events: [...S.events] };
    await until(() => !page.isConnected || page.closing).catch(() => {});
    res.pageGone = !page.isConnected || page.closing;
    // The user is back: Zen asks, and they authenticate.
    S.mode = "yes";
    ZL.observe(null, "active");
    await until(() => !zw.isSpaceLocked(agents));
    S.mode = "no";
    await sleep(300);
    res.unlocked = { done: UI.watchingDone(win), watching: UI.watching(win), space: view().space, tab: view().tab, events: [...S.events], prompts: S.calls.length };
    await backToUser();
    return res;
  `);
  assert.ok(receipt.pendingCloseCount >= 1, `the premise: the page the user watches waits to close (${JSON.stringify(receipt)})`);
  assert.deepEqual(out.done, { done: c, onPage: true, waits: true, strip: "done" }, "the premise: a done watch, on its page, which waits for the user to leave it");
  assert.deepEqual(
    out.locked,
    {
      done: c,
      tab: "empty",
      strip: null,
      chip: false,
      names: false,
      events: [
        { space: c, done: false },
        { space: null, done: true },
      ],
    },
    "over Zen's lock the done watch is suspended, not ended: nothing names the task, and the agent sidebar hears nothing new"
  );
  assert.equal(out.pageGone, true, "its page closes under the lock, which took the user off it");
  assert.equal(out.unlocked.prompts, 1, "one prompt, Zen's");
  assert.deepEqual(
    { done: out.unlocked.done, watching: out.unlocked.watching, ended: out.unlocked.events.at(-1) },
    { done: null, watching: null, ended: { space: null, done: false } },
    "after the unlock Zen can't bring the page back, so the way back ends, and the agent sidebar hears it"
  );
  t.diagnostic(`after the unlock the window is on ${out.unlocked.space}'s ${out.unlocked.tab} tab`);
});
