// An agent's tabs in Zen's recently used order for Ctrl+Tab
// (browser.ctrlTab.sortByRecentlyUsed, off by default).
//
// With that setting on, each window's ctrlTab keeps a list of its tabs, and
// a quick Ctrl+Tab goes to the second one. Zen puts every new tab second:
// right for a tab the user opens, but an agent's would take the user's next
// Ctrl+Tab away from their own tabs, and the window to the Agents Space. So
// a tab an agent opens gives way: it's out of the list of a window that
// shows another Space, and last in the list of one that shows its own.
//
// Zen lists a tab as it opens, in the Space the window shows, before zenius
// moves it to its own. So the code that adds and moves it calls
// noteAgentTab() right after the move, in the same run: no key press comes
// between. A promise job queued at TabOpen wouldn't do: when an agent's call
// comes straight from the socket, as pages.new does, Gecko runs the job
// inside addTab, before the move.
//
// Zen also builds the whole list anew, by lastAccessed: as the setting goes
// on, once a window's session is restored, and after each Space switch. For
// a tab nobody has selected that's when it opened, so an agent's latest tab
// would come second again. The agents' tabs the user hasn't used
// (UNUSED_KEY) go last again then, but not after a switch to the Agents
// Space: a user who goes there by hand goes between its latest tabs.
//
// This loads with the first tab an agent opens, or with a window that
// registers once the method modules have loaded, as at the start when the
// last session left agent work. Before any agent connects, nothing of it
// runs (I4).

import { isUnused, setUnused } from "chrome://userscripts/content/zenius/modules/pages.sys.mjs";
import { copiesOf, workspaceWindows } from "chrome://userscripts/content/zenius/modules/windows.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  ZeniusService: "chrome://userscripts/content/zenius/modules/service.sys.mjs",
});

/** The tabs that gave way, each one window's copy: noteMoved() keeps the list right as they move. */
const gaveWay = new WeakSet();

/**
 * Take a tab, one window's copy of it, out of the way of the next Ctrl+Tab
 * in its window.
 *
 * @param {Element} tab
 */
export function giveWay(tab) {
  gaveWay.add(tab);
  try {
    const { ctrlTab, gBrowser } = tab.ownerDocument.defaultView;
    // With the setting off there's no list, and Zen's two methods throw.
    if (!ctrlTab?._recentlyUsedTabs || tab.selected) {
      return;
    }
    // gBrowser.tabs has the tabs of the Space the window shows, as Zen's list has when it's built.
    if (gBrowser.tabs.includes(tab)) {
      // With no position, it goes last.
      ctrlTab.attachTab(tab);
    } else {
      ctrlTab.detachTab(tab);
    }
  } catch (e) {
    console.error("[zenius] a tab's place in Ctrl+Tab's order didn't change", e);
  }
}

/**
 * An agent opened `tab`, and it's in its Space now.
 *
 * @param {Element} tab
 */
export function noteAgentTab(tab) {
  setUnused(tab, true);
  copiesOf(tab).forEach(giveWay);
}

/**
 * Window sync has opened or moved copies of `tab`, perhaps out of the Space
 * their window shows, or into it, as when the user moves an agent's tab to
 * their own Space in another window. Zen lists a tab only as it opens and as
 * it builds the list. So a tab that gave way comes into the list, last, with
 * the Space shown. It leaves with it too, until the user has been on it:
 * from then on its place in the list is Zen's, which leaves it there.
 *
 * @param {Element} tab
 */
export function noteMoved(tab) {
  if (isUnused(tab)) {
    // Zen has given a new tab its sync id by now: the note names it.
    setUnused(tab, true);
  }
  for (const copy of copiesOf(tab)) {
    const { ctrlTab, gBrowser } = copy.ownerDocument.defaultView;
    const listed = !!ctrlTab?._recentlyUsedTabs?.includes(copy);
    if (gaveWay.has(copy) && (gBrowser.tabs.includes(copy) ? !listed : listed && isUnused(copy))) {
      giveWay(copy);
    }
  }
}

/** The agents' tabs in `win`'s list that the user hasn't used go last. */
function unusedGiveWay(win) {
  [...(win.ctrlTab?._recentlyUsedTabs ?? [])].filter(isUnused).forEach(giveWay);
}

/** Does `win` show the agents' own Space: the Agents Space, or one a task of an earlier version made? */
function showsAgentsSpace(win) {
  const { spaces } = lazy.ZeniusService;
  const uuid = win.gZenWorkspaces.activeWorkspace;
  return spaces.isAgentsSpace(uuid) || spaces.peekUuid(uuid)?.createdBy === "agent";
}

/** The windows whose ctrlTab has zenius's part in it. */
const followed = new WeakSet();

/**
 * Zen builds a window's list in one method of its ctrlTab, each time. No
 * event comes after it on a Space switch (Zen's change listeners run before
 * it), so zenius's part follows it there. A Zen without the method, or without
 * ctrlTab, keeps its own order: Zen can update before zenius does, and agents
 * open tabs all the same.
 *
 * @param {Window} win
 */
function followBuilds(win) {
  const { ctrlTab, gZenWorkspaces } = win;
  const build = ctrlTab?._initRecentlyUsedTabs;
  if (typeof build !== "function" || followed.has(win)) {
    return;
  }
  followed.add(win);
  ctrlTab._initRecentlyUsedTabs = function zeniusInitRecentlyUsedTabs() {
    build.apply(this, arguments);
    try {
      if (!gZenWorkspaces.isChangingWorkspace || !showsAgentsSpace(win)) {
        unusedGiveWay(win);
      }
    } catch (e) {
      console.error("[zenius] agents' tabs didn't go last in Ctrl+Tab's order", e);
    }
  };
  win.addEventListener("unload", () => (ctrlTab._initRecentlyUsedTabs = build), { once: true });
}

/**
 * A window registers: its list, which Zen has built by now, and each one
 * Zen builds later.
 *
 * @param {Window} win
 */
export function followCtrlTab(win) {
  followBuilds(win);
  unusedGiveWay(win);
}

// The windows open as this loads.
workspaceWindows().forEach(followBuilds);
