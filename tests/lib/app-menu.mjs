/**
 * Chrome code for tests of zenius's part of Zen's app menu, to go before a
 * test's own: `inFront(w)` brings the window `w` to the front, and
 * `inMenu(w, act)` opens the menu there, as the user does, runs `act` and
 * closes it again. The menu's views wait in a template, outside the document,
 * until the menu first opens, so a click there goes nowhere before. Zen's
 * default layout on the Mac hides the menu's button; it shows here meanwhile.
 * The timers aren't a window's: those stand still while a question in a
 * window of its own is up.
 *
 * Zen closes every open popup when it lays a window out, another window's too
 * (ZenVerticalTabsManager). The user would open the menu again, and so does
 * inMenu, with a line in zenius's log each time. When it can't, its error says
 * what the menu went through, which window was in front, and what each window
 * showed: Zen moves a tab's page to the window that comes to the front.
 */
export const IN_MENU = `
const { setTimeout: later } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const sleep = ms => new Promise(r => later(r, ms));
const until = async (check, ms = 5000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error("timed out: " + check); await sleep(50); } };
const row = (w = win) => w.document.getElementById("appMenu-zenius-update-banner") ?? w.PanelUI.mainView.querySelector("#appMenu-zenius-update-banner");
const browserWindows = () => [...Services.wm.getEnumerator("navigator:browser")];
const windowName = w => (browserWindows().includes(w) ? "window " + (browserWindows().indexOf(w) + 1) : w ? "the window " + w.location.href : "none");
const windowFacts = () => {
  const shows = w => {
    const tab = w.gBrowser?.selectedTab;
    if (!tab) return "no tab";
    return tab.linkedBrowser.currentURI.spec + (tab.hasAttribute("zen-empty-tab") ? " (Zen's empty tab)" : tab._zenContentsVisible ? ", its page there" : ", its page in another window");
  };
  return "in front: " + windowName(Services.focus.activeWindow) + "; " + browserWindows().map(w => windowName(w) + " shows " + shows(w)).join("; ");
};
const inFront = async w => {
  w.focus();
  await until(() => Services.focus.activeWindow === w).catch(e => {
    throw new Error(e.message + ". " + windowName(w) + " didn't come to the front; " + windowFacts());
  });
};
const openMenu = async w => {
  const EVENTS = ["popupshowing", "popupshown", "popuphiding", "popuphidden"];
  for (let tries = 1; ; tries++) {
    const { panel } = w.PanelUI;
    const went = [];
    // The view's own popuphidden comes when the menu is called off before it opens.
    const note = event => {
      if (event.target === panel || event.target.localName === "panelmultiview") went.push(event.type);
    };
    const facts = () => "the app menu of " + windowName(w) + " is " + panel.state + " after " + (went.join(", ") || "no event of its own") + "; " + windowFacts();
    for (const type of EVENTS) panel.addEventListener(type, note);
    try {
      await w.PanelUI.show();
      await until(() => panel.state === "open" || went.includes("popuphidden"));
      if (panel.state === "open") return;
      if (tries === 3) throw new Error("something closed it each time");
      ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/util.sys.mjs").log("test: opening the app menu again: " + facts());
    } catch (e) {
      throw new Error(e.message + ". " + facts());
    } finally {
      for (const type of EVENTS) panel.removeEventListener(type, note);
    }
  }
};
const inMenu = async (w, act) => {
  const PREF = "zen.view.mac.show-three-dot-menu";
  const had = Services.prefs.prefHasUserValue(PREF) ? Services.prefs.getBoolPref(PREF) : null;
  Services.prefs.setBoolPref(PREF, true);
  try {
    await openMenu(w);
    return await act();
  } finally {
    w.PanelUI.hide();
    await until(() => w.PanelUI.panel.state === "closed");
    if (had === null) Services.prefs.clearUserPref(PREF);
    else Services.prefs.setBoolPref(PREF, had);
  }
};
`;
