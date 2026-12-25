// The tests' user, who presses Ctrl+Tab quickly, with Zen's recently used
// order (tests/ux/ctrltab.test.mjs, tests/core/restart-ctrltab.test.mjs).

/** Zen's setting, off by default. */
export const RECENTLY_USED = "browser.ctrlTab.sortByRecentlyUsed";

/**
 * Chrome-side helpers, put before dev.evalChrome code. Windows go by
 * number, the oldest first. A tab goes by a name, the same for every
 * window's copy of it: the one a test gave it, else its page's.
 *
 * @param {string} home  the user's own Space, by uuid
 */
export const ctrlTabHelpers = home => `
  const home = ${JSON.stringify(home)};
  const Win = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/windows.sys.mjs");
  const { setTimeout: later } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  const sleep = ms => new Promise(r => later(r, ms));
  const until = async (fn, ms = 10000) => {
    for (const end = Date.now() + ms; !(await fn()); ) {
      if (Date.now() > end) throw new Error("timed out waiting for " + fn);
      await sleep(25);
    }
  };
  const nth = n => [...Services.wm.getEnumerator("navigator:browser")][n];
  const nameTab = (tab, name) => {
    tab.setAttribute("zenius-test-name", name);
    return tab;
  };
  const givenName = tab => Win.copiesOf(tab).map(t => t.getAttribute("zenius-test-name")).find(Boolean) ?? null;
  const nameOf = tab => {
    const page = givenName(tab) ? null : ctx.service.lookup(tab)?.page;
    return givenName(tab) ?? (page ? page.label + " of task " + page.spaceId : "another tab");
  };
  const tabNamed = (name, n = 0) => nth(n).gZenWorkspaces.allStoredTabs.find(t => !t.closing && nameOf(t) === name) ?? null;
  // Zen's list in window n, by name, or null while the setting is off.
  const list = (n = 0) => nth(n).ctrlTab._recentlyUsedTabs?.map(nameOf).filter(name => name !== "another tab") ?? null;
  const at = (n = 0) => nameOf(nth(n).gBrowser.selectedTab) + (nth(n).gZenWorkspaces.activeWorkspace === home ? ", at home" : ", away");
  // Until window n is where it goes: the same tab for 300 ms, and no Space
  // switch under way, at whose end Zen builds the list anew.
  const settled = async (n = 0) => {
    for (let last = at(n), since = Date.now(); Date.now() - since < 300; await sleep(25)) {
      if (at(n) !== last || nth(n).gZenWorkspaces.isChangingWorkspace) {
        last = at(n);
        since = Date.now();
      }
    }
    return at(n);
  };
  const show = async (n, uuid) => {
    if (nth(n).gZenWorkspaces.activeWorkspace !== uuid) await nth(n).gZenWorkspaces.changeWorkspaceWithID(uuid);
    await settled(n);
  };
  // The user goes from tab to tab in the Space window n shows.
  const visitIn = async (n, ...names) => {
    for (const name of names) {
      nth(n).gBrowser.selectedTab = tabNamed(name, n);
      // Zen also orders tabs by lastAccessed, in ms.
      await sleep(25);
    }
    await settled(n);
  };
  const visit = (...names) => visitIn(0, ...names);
  // A quick Ctrl+Tab in window n, with trusted keys: where the window goes.
  const ctrlTab = async (n = 0) => {
    const w = nth(n);
    w.gBrowser.selectedBrowser.focus();
    await sleep(80);
    const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    if (!tip.beginInputTransactionForTests(w)) throw new Error("no input transaction");
    const send = (type, key, code, keyCode) => tip[type](new w.KeyboardEvent("", { key, code, keyCode }));
    send("keydown", "Control", "ControlLeft", 17);
    send("keydown", "Tab", "Tab", 9);
    send("keyup", "Tab", "Tab", 9);
    await sleep(40);
    send("keyup", "Control", "ControlLeft", 17);
    return settled(n);
  };
`;
