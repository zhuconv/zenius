// Watching an agent's task: the window shows the task's tabs, remembers
// where the user was, and ⌃Tab goes back there.
// Every way the user goes to an agent's task is a watch (ZeniusUI.watch):
// the tasks panel's Open, a notification, the agent sidebar's live card and
// directory.
//
// While a window watches, its strip says so, with the key as a keycap:
// "Watching <task> [⌃Tab]". Where the strip can't be read (compact mode, a
// collapsed sidebar), a chip in the shown page's top left corner says the
// same. Both are hints, not controls: the user rejected a Back button left
// in the session, and one over the page sits where a site's links do, so
// every click goes through the chip to the page.
//
// ⌃Tab means "back" only while the window watches; everywhere else it is
// Zen's. Picking a tab outside the task, or another Space, ends the watch
// where the user went. A watch's listeners are in only while it lasts.
//
// The task's end doesn't end it: the user reaches for ⌃Tab right then. The
// window stays where it is, on the task's page, which waits until the user
// leaves it (SPEC §3.5); the hints say "Task done, [⌃Tab] back to your
// tabs"; ⌃Tab goes back until the user goes elsewhere themselves. Nothing
// moves by itself.
//
// Zen's Space lock (Zen 1.27 on macOS and Windows, zen.spaces.lock.enabled)
// hides a locked Space's tabs until the user authenticates with their OS
// account: Zen keeps the Space's empty tab selected, turns any selection of
// its tabs into that, and asks for the credentials when the window comes to
// the Space, or when the user is back after Lock Now, the screen lock or
// idle. The strip and the chip sit outside the Space, so over the lock they
// would name the task the lock hides. So a watch neither shows past the lock
// nor ends because of it:
// - A Watch of a task whose Space is locked waits for Zen's prompt. Once the
//   user unlocks, it begins on the tab Zen brings back, as on an open Space.
//   If the window goes elsewhere first (a cancel, after which Zen goes back
//   to the Space the user was in), it ends without having begun: nothing
//   showed, and nothing is said.
// - A lock during a watch suspends it: the hints say nothing until the Space
//   is open again. Then it goes on if the window is back on the task's tab,
//   or ends where the user went, as it always has.
// Where Zen has no Space lock (an older Zen, Linux, the pref off), none of
// this runs: there's no gZenWorkspaces.isSpaceLocked, or it's always false.

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";
import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { setStripWatching, stripSeen } from "chrome://userscripts/content/zenius/ui/panel.sys.mjs";
import { isolate } from "chrome://userscripts/content/zenius/ui/text.sys.mjs";

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const CHIP_ID = "zenius-watch-pill";
/** The key that goes back, as the hints show it. */
export const BACK_KEY = AppConstants.platform === "macosx" ? "⌃Tab" : "Ctrl+Tab";
/** The same key, as a screen reader should say it. */
export const BACK_KEY_WORDS = "Control Tab";
/**
 * The ⌃Tab press that ended a watch goes no further: its repeats, and a copy
 * the page sends back, would move a tab. Presses this soon after are its.
 */
const SWALLOW_MS = 500;
/** The key's listeners wait this long at most for that press to end. */
const KEYS_KEPT_MS = 5000;
/** Zen slides its compact sidebar in and out over 0.15 to 0.25 s. */
const SETTLE_MS = 300;
/**
 * In the system group, at the window, so it comes before Zen's own ⌃Tab (the
 * tab box's and ctrlTab's listeners, on the document in that group), which
 * it stops.
 */
const KEY_OPTIONS = { capture: true, mozSystemGroup: true };

/**
 * @typedef {object} WatchHooks
 * @property {(id: number, tab: Element) => boolean} isTaskTab  one of the
 *   task's tabs, or a window's copy of one
 * @property {(id: number) => string} nameOf  the task's name now
 * @property {(win: Window, change: WatchChange) => void} changed  the
 *   window began, moved or ended a watch, or its task ended
 *
 * @typedef {object} WatchChange
 * @property {number|null} space  the task the window watches now, else null
 * @property {boolean} done  the task the window watched ended, and ⌃Tab
 *   still goes back
 * @property {string} name  that task's name
 *
 * @typedef {object} Place  where the user was
 * @property {string|null} workspace  their Space
 * @property {Element|null} tab  their tab there; null: the one Zen
 *   remembers for that Space
 */

export class Watches {
  /** @type {WeakMap<Window, object>} */
  #windows = new WeakMap();

  /** @param {WatchHooks} hooks */
  constructor(hooks) {
    this.hooks = hooks;
  }

  /**
   * The task `win` watches: its Space id, else null.
   *
   * @param {Window} win
   * @returns {number|null}
   */
  of(win) {
    return this.#windows.get(win)?.id ?? null;
  }

  /**
   * The task `win` watched until it ended, while ⌃Tab still goes back: its
   * Space id, else null.
   *
   * @param {Window} win
   * @returns {number|null}
   */
  doneOf(win) {
    return this.#windows.get(win)?.done?.id ?? null;
  }

  /**
   * Watch task `id` in `win`. `show` switches the window to the task, and
   * the selections that makes end nothing. A window that already watches,
   * or still has the way back from a task that ended, keeps its way back to
   * where the user first was; otherwise it's `from`.
   *
   * Where Zen's Space lock hides the task's Space, this resolves once the
   * user has answered Zen's prompt (#waitForUnlock).
   *
   * @param {Window} win
   * @param {number} id
   * @param {Place} from  where the user is now
   * @param {() => Promise<void>} show
   * @returns {Promise<boolean>} whether the window shows the task
   */
  async begin(win, id, from, show) {
    const w = this.#state(win);
    // A Watch while another waits for Zen's unlock replaces it, and keeps its
    // way back: the window is on the locked Space now, not where the user was.
    const back = active(w) ? w.back : (w.pending?.back ?? from);
    this.#settlePending(win, w, false);
    const before = win.gBrowser.selectedTab;
    w.switching++;
    try {
      await show();
    } finally {
      w.switching--;
    }
    if (win.closed) {
      return false;
    }
    const tab = win.gBrowser.selectedTab;
    if (!this.hooks.isTaskTab(id, tab)) {
      // The task's tabs went meanwhile, or Zen's Space lock hides them. A
      // watch that this switch took the window away from ends here: another
      // task's, or an ended task's, on its page.
      const stays = w.id !== null ? this.hooks.isTaskTab(w.id, tab) : tab === before;
      if (active(w) && !stays) {
        this.#end(win, w);
      }
      if (lockedHere(win)) {
        return this.#waitForUnlock(win, w, id, back, show);
      }
      return false;
    }
    const moved = w.id !== id;
    this.#unsuspend(win, w);
    w.id = id;
    w.done = null;
    w.back = back;
    this.#listen(win, w);
    this.#texts(win, w);
    this.#updateChip(win, w);
    if (moved) {
      this.hooks.changed(win, { space: id, done: false, name: this.hooks.nameOf(id) ?? "" });
    }
    return true;
  }

  /**
   * End `win`'s watch. With `back` (⌃Tab), the window goes back to where the
   * user was: their Space, and their tab if it's still open.
   *
   * @param {Window} win
   * @param {{back?: boolean}} [options]
   * @returns {Promise<boolean>} whether a watch ended
   */
  async end(win, { back = true } = {}) {
    const w = this.#windows.get(win);
    if (!w || !active(w)) {
      return false;
    }
    const place = w.back;
    this.#end(win, w);
    if (back && place && !win.closed) {
      w.switching++;
      try {
        await goTo(win, place);
      } catch (e) {
        console.error("[zenius] going back to the user's tabs failed", e);
      } finally {
        w.switching--;
      }
    }
    return true;
  }

  /**
   * Task `id` ended. A window that watched it stays where it is: on the
   * task's page, whose close waits until the user leaves it (SPEC §3.5), or
   * on a page the task kept. Its hints say the task is done, and ⌃Tab still
   * goes back, until the user goes elsewhere themselves.
   *
   * @param {number} id
   */
  forget(id) {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const w = this.#windows.get(win);
      if (w?.id === id && !win.closed) {
        const name = this.hooks.nameOf(id) ?? "";
        w.id = null;
        w.done = { id, name };
        this.#texts(win, w);
        this.#updateChip(win, w);
        // Over Zen's Space lock, the window says the task is done without
        // naming it (#suspend).
        this.hooks.changed(win, { space: null, done: true, name: w.suspended ? "" : name });
      }
    }
  }

  /** The hints follow a task's new name. */
  refresh() {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const w = this.#windows.get(win);
      if (w && w.id !== null && !win.closed) {
        this.#texts(win, w);
      }
    }
  }

  #state(win) {
    let w = this.#windows.get(win);
    if (!w) {
      w = {
        id: null,
        /** @type {{id: number, name: string}|null} the task that ended while watched */
        done: null,
        back: null,
        switching: 0,
        listening: false,
        keys: false,
        swallowUntil: 0,
        keysTimer: 0,
        settleTimer: 0,
        chip: null,
        layout: null,
        sizes: null,
        /** @type {Element|null} the page whose box `sizes` follows */
        sized: null,
        onKey: null,
        onTabSelect: null,
        recheck: null,
        /** @type {{id: number, back: Place, show: () => Promise<void>, resolve: (shown: boolean) => void, space: string}|null} a Watch waiting for Zen's unlock */
        pending: null,
        onPending: null,
        onUnload: null,
        /** @type {{tab: Element, space: string}|null} the watch under Zen's Space lock, and the tab it hid */
        suspended: null,
        onLock: null,
        onSpace: null,
      };
      this.#windows.set(win, w);
    }
    return w;
  }

  /**
   * Zen's Space lock hides task `id`'s Space: the watch waits for Zen's
   * prompt, and shows nothing meanwhile. Once the user unlocks, Zen brings
   * back the Space's tab, and the watch begins as it would have on an open
   * Space: `show` again (the task's tab, its prompts), the hints, and a word
   * to the agent sidebar. If the window goes elsewhere first, or a newer
   * Watch comes, it ends without a word.
   *
   * @param {Window} win
   * @param {object} w
   * @param {number} id
   * @param {Place} back
   * @param {() => Promise<void>} show
   * @returns {Promise<boolean>} whether the window shows the task
   */
  #waitForUnlock(win, w, id, back, show) {
    // Two Watches whose switches overlap (a double click on Open) both get
    // past begin()'s settle before either waits: the later replaces the
    // earlier, which resolves false rather than never.
    this.#settlePending(win, w, false);
    return new Promise(resolve => {
      w.pending = { id, back, show, resolve, space: win.gZenWorkspaces.activeWorkspace };
      // Zen tells of the unlock before it brings back the Space's tab: look
      // once it has.
      w.onPending ??= () => Promise.resolve().then(() => this.#pendingCheck(win, w));
      w.onUnload ??= () => this.#settlePending(win, w, false);
      win.addEventListener("ZenSpaceLockChanged", w.onPending);
      win.addEventListener("TabSelect", w.onPending);
      win.addEventListener("unload", w.onUnload);
      this.#followSpaces(win, w);
    });
  }

  #pendingCheck(win, w) {
    const p = w.pending;
    if (!p) {
      return;
    }
    if (win.closed || win.gZenWorkspaces.activeWorkspace !== p.space) {
      this.#settlePending(win, w, false);
      return;
    }
    if (win.gZenWorkspaces.isSpaceLocked(p.space)) {
      // Zen still asks, or waits for the user to unlock. A tab the lock
      // doesn't hide (an Essential) is the user going elsewhere.
      if (!lockedHere(win)) {
        this.#settlePending(win, w, false);
      }
      return;
    }
    this.#settlePending(win, w, null);
    this.begin(win, p.id, p.back, p.show).then(p.resolve, e => {
      console.error("[zenius] the watch after Zen's unlock failed", e);
      p.resolve(false);
    });
  }

  /**
   * The waiting Watch is over: it resolves to `result`, or, with null, to
   * the begin that follows.
   */
  #settlePending(win, w, result) {
    const p = w.pending;
    if (!p) {
      return;
    }
    w.pending = null;
    win.removeEventListener("ZenSpaceLockChanged", w.onPending);
    win.removeEventListener("TabSelect", w.onPending);
    win.removeEventListener("unload", w.onUnload);
    this.#unfollowSpaces(win, w);
    if (result !== null) {
      p.resolve(result);
    }
  }

  /**
   * Zen's Space lock took the window off the watched tab (Lock Now, the
   * screen lock, idle): the watch is suspended, not ended. The hints say
   * nothing while the lock covers the task. The agent sidebar isn't told,
   * and ⌃Tab still goes back. Once the Space is open again, #afterLock
   * decides.
   *
   * @param {Window} win
   * @param {object} w
   * @param {Element} tab  the tab the lock hid
   */
  #suspend(win, w, tab) {
    w.suspended = { tab, space: win.gZenWorkspaces.activeWorkspace };
    if (w.chip) {
      w.chip.hidden = true;
    }
    setStripWatching(win, null);
    // Zen tells of the unlock before it brings back the Space's tab: look
    // once it has.
    w.onLock ??= () => Promise.resolve().then(() => this.#afterLock(win, w));
    win.addEventListener("ZenSpaceLockChanged", w.onLock);
    this.#followSpaces(win, w);
  }

  /**
   * A suspended watch, once the lock no longer covers the window: it goes on
   * if the window is back on the task's tab, as Zen brings back the tab it
   * hid, and otherwise ends where the user went, as leaving a watched task
   * always has.
   */
  #afterLock(win, w) {
    const s = w.suspended;
    if (!s || win.closed) {
      return;
    }
    if (lockedHere(win) && win.gZenWorkspaces.activeWorkspace === s.space) {
      return;
    }
    const tab = win.gBrowser.selectedTab;
    if (!(w.id !== null ? this.hooks.isTaskTab(w.id, tab) : tab === s.tab)) {
      this.#end(win, w);
      return;
    }
    this.#unsuspend(win, w);
    this.#texts(win, w);
    this.#updateChip(win, w);
  }

  #unsuspend(win, w) {
    if (!w.suspended) {
      return;
    }
    w.suspended = null;
    win.removeEventListener("ZenSpaceLockChanged", w.onLock);
    this.#unfollowSpaces(win, w);
  }

  /**
   * Zen's Space switches, while a watch waits under the lock: one to another
   * Space ends it. Zen selects nothing new when both Spaces show its empty
   * tab (another locked Space, or one with no tabs), so TabSelect can't tell.
   */
  #followSpaces(win, w) {
    if (w.onSpace) {
      return;
    }
    w.onSpace = ({ workspace } = {}) => {
      // Zen calls its listeners in the middle of the switch: this one
      // neither throws nor waits.
      try {
        if (w.switching) {
          return;
        }
        const space = workspace?.uuid ?? null;
        if (w.pending && w.pending.space !== space) {
          this.#settlePending(win, w, false);
        }
        if (w.suspended && w.suspended.space !== space) {
          this.#end(win, w);
        }
      } catch (e) {
        console.error("[zenius] following Zen's Space switch failed", e);
      }
    };
    win.gZenWorkspaces.addChangeListeners?.(w.onSpace);
  }

  #unfollowSpaces(win, w) {
    if (!w.onSpace || w.pending || w.suspended) {
      return;
    }
    win.gZenWorkspaces?.removeChangeListeners?.(w.onSpace);
    w.onSpace = null;
  }

  #end(win, w) {
    this.#unsuspend(win, w);
    w.id = null;
    w.done = null;
    w.back = null;
    this.#unlisten(win, w);
    if (w.chip) {
      w.chip.hidden = true;
    }
    setStripWatching(win, null);
    this.hooks.changed(win, { space: null, done: false, name: "" });
  }

  #listen(win, w) {
    if (!w.keys) {
      w.onKey ??= event => this.#onKey(win, w, event);
      for (const type of ["keydown", "keyup"]) {
        win.addEventListener(type, w.onKey, KEY_OPTIONS);
      }
      w.keys = true;
    }
    clearTimeout(w.keysTimer);
    if (w.listening) {
      return;
    }
    w.listening = true;
    w.onTabSelect ??= event => {
      if (w.switching) {
        return;
      }
      if (w.suspended) {
        this.#afterLock(win, w);
        return;
      }
      const previous = event.detail?.previousTab;
      if (w.id !== null) {
        if (!this.hooks.isTaskTab(w.id, win.gBrowser.selectedTab)) {
          if (hiddenByLock(win, previous)) {
            this.#suspend(win, w, previous);
          } else {
            this.#end(win, w);
          }
          return;
        }
        // Another of the task's tabs, or another pane of a split: the chip
        // goes to the page shown now.
        this.#updateChip(win, w);
        return;
      }
      // An ended task's way back lasts until the user goes elsewhere
      // themselves. The tab Zen picks when the one shown closes (its pill's
      // Close, ⌘W) isn't a place they picked. Firefox picks it before it
      // marks that tab closing, in the same call, so look once that's over:
      // a page the user left closes later (the core's closeLeft, a tick on).
      const done = w.done;
      if (done && hiddenByLock(win, previous)) {
        this.#suspend(win, w, previous);
        return;
      }
      if (done) {
        Promise.resolve().then(() => {
          if (w.done === done && !w.switching && !(previous && (previous.closing || !previous.isConnected))) {
            this.#end(win, w);
          } else if (w.done === done) {
            this.#updateChip(win, w);
          }
        });
      }
    };
    win.addEventListener("TabSelect", w.onTabSelect);
    // Whether the strip can be read changes with Zen's layout: compact mode
    // and its hover, the sidebar's width, the window's size. Checked once
    // Zen's slide is over.
    w.recheck ??= () => {
      clearTimeout(w.settleTimer);
      w.settleTimer = setTimeout(() => this.#updateChip(win, w), SETTLE_MS);
    };
    w.layout = new win.MutationObserver(w.recheck);
    w.layout.observe(win.document.documentElement, { attributes: true });
    const toolbox = win.document.getElementById("navigator-toolbox");
    if (toolbox) {
      w.layout.observe(toolbox, { attributes: true });
    }
    win.addEventListener("resize", w.recheck);
    win.addEventListener("ZenCompactMode:LayoutUpdate", w.recheck);
  }

  #unlisten(win, w) {
    if (w.listening) {
      w.listening = false;
      win.removeEventListener("TabSelect", w.onTabSelect);
      win.removeEventListener("resize", w.recheck);
      win.removeEventListener("ZenCompactMode:LayoutUpdate", w.recheck);
      w.layout?.disconnect();
      w.layout = null;
      w.sizes?.disconnect();
      w.sizes = null;
      w.sized = null;
      clearTimeout(w.settleTimer);
    }
    if (!w.swallowUntil) {
      this.#dropKeys(win, w);
      return;
    }
    // The press that ended the watch is still down: the key's listeners stay
    // until it comes up.
    clearTimeout(w.keysTimer);
    w.keysTimer = setTimeout(() => {
      w.swallowUntil = 0;
      if (!active(w)) {
        this.#dropKeys(win, w);
      }
    }, KEYS_KEPT_MS);
  }

  #dropKeys(win, w) {
    clearTimeout(w.keysTimer);
    if (w.keys) {
      w.keys = false;
      for (const type of ["keydown", "keyup"]) {
        win.removeEventListener(type, w.onKey, KEY_OPTIONS);
      }
    }
  }

  #onKey(win, w, event) {
    // Only the user's own keys move the window.
    if (!event.isTrusted || event.key !== "Tab") {
      return;
    }
    if (event.type === "keyup") {
      w.swallowUntil = 0;
      if (!active(w)) {
        this.#dropKeys(win, w);
      }
      return;
    }
    if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) {
      return;
    }
    if (!active(w)) {
      if (w.swallowUntil && (event.repeat || Date.now() < w.swallowUntil)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    w.swallowUntil = Date.now() + SWALLOW_MS;
    this.end(win);
  }

  /** What the hints say: the task watched, or that it's done. */
  #hint(w) {
    if (w.id === null) {
      return { name: w.done?.name ?? "", done: true };
    }
    return { name: this.hooks.nameOf(w.id) ?? "", done: false };
  }

  #texts(win, w) {
    // Over Zen's Space lock the hints say nothing (#suspend).
    if (w.suspended) {
      return;
    }
    const { name, done } = this.#hint(w);
    setStripWatching(win, { name, done, key: BACK_KEY, words: BACK_KEY_WORDS });
    if (w.chip) {
      setChipText(w.chip, name, done);
    }
  }

  /** The chip shows only while the strip's words can't be read. */
  #updateChip(win, w) {
    if (!active(w) || w.suspended || win.closed || stripSeen(win)) {
      if (w.chip) {
        w.chip.hidden = true;
      }
      return;
    }
    if (!w.chip?.isConnected) {
      w.chip = makeChip(win);
      if (!w.chip) {
        return;
      }
    }
    const { name, done } = this.#hint(w);
    setChipText(w.chip, name, done);
    w.chip.hidden = false;
    // It follows the shown page's box, which the window's size, a split's
    // panes and a toolbar Zen puts above the page in its tab all change.
    const page = win.gBrowser.selectedBrowser;
    if (page && w.sized !== page) {
      w.sizes ??= new win.ResizeObserver(() => w.chip && !w.chip.hidden && placeChip(win, w.chip));
      if (w.sized) {
        w.sizes.unobserve(w.sized);
      }
      w.sizes.observe(page);
      w.sized = page;
    }
    placeChip(win, w.chip);
  }
}

/** A watch, or the way back from a task that ended while watched. */
function active(w) {
  return w.id !== null || w.done !== null;
}

/**
 * Whether Zen's Space lock hides the window's Space now: it's locked, and
 * Zen shows its empty tab. False where Zen has no Space lock.
 *
 * @param {Window} win
 */
function lockedHere(win) {
  const spaces = win.gZenWorkspaces;
  const space = spaces?.activeWorkspace;
  return !!space && typeof spaces.isSpaceLocked === "function" && !!spaces.isSpaceLocked(space) && !!win.gBrowser.selectedTab?.hasAttribute("zen-empty-tab");
}

/**
 * Whether the selection just left `tab` for Zen's lock: the window's Space
 * is locked now, and `tab` was one of its tabs.
 *
 * @param {Window} win
 * @param {Element|null|undefined} tab  the tab selected before
 */
function hiddenByLock(win, tab) {
  return !!tab && lockedHere(win) && tab.getAttribute("zen-workspace-id") === win.gZenWorkspaces.activeWorkspace;
}

/**
 * "Watching <task> [⌃Tab]", or "Task done, [⌃Tab] back to your tabs", over
 * the page area; hidden until placed.
 */
function makeChip(win) {
  const doc = win.document;
  const host = doc.getElementById("tabbrowser-tabbox") ?? doc.getElementById("browser");
  if (!host) {
    return null;
  }
  const make = (tag, className = "", text = "") => {
    const el = doc.createElementNS(XHTML_NS, tag);
    if (className) {
      el.className = className;
    }
    if (text) {
      el.textContent = text;
    }
    return el;
  };
  const chip = make("div");
  chip.id = CHIP_ID;
  chip.hidden = true;
  const key = make("span", "zenius-watch-key");
  key.append(make("kbd", "", BACK_KEY));
  // Once the task is done there's room for where ⌃Tab goes. That's cut
  // first, never the key.
  const rest = make("span", "zenius-watch-rest");
  rest.hidden = true;
  chip.append(make("span", "zenius-watch-eye"), make("span", "zenius-watch-name"), key, rest);
  host.append(chip);
  return chip;
}

/** "Watching <b>task</b>", or "Task done," and where ⌃Tab goes. */
function setChipText(chip, name, done) {
  const label = chip.querySelector(".zenius-watch-name");
  const rest = chip.querySelector(".zenius-watch-rest");
  if (!label || !rest) {
    return;
  }
  chip.toggleAttribute("done", done);
  rest.hidden = !done;
  // Empty while hidden: the chip's text is what it shows.
  const where = done ? "back to your tabs" : "";
  if (rest.textContent !== where) {
    rest.textContent = where;
  }
  if (done) {
    if (label.textContent !== "Task done," || label.firstElementChild) {
      label.textContent = "Task done,";
    }
    return;
  }
  let b = label.querySelector("b");
  if (!b) {
    b = chip.ownerDocument.createElementNS(XHTML_NS, "b");
    label.replaceChildren("Watching ", b);
  }
  const text = isolate(name) || "a task";
  if (b.textContent !== text) {
    b.textContent = text;
  }
}

/**
 * In the shown page's top left corner, small: never over the page's top
 * middle, where its search and sign-in fields sit, and at most 280 px or
 * 40 % of the page wide (a long name is cut). The page is the selected
 * tab's <browser>, not the tab panels: a toolbar Zen puts above the page in
 * the tab (Zen 1.27's developer toolbar on a local page) is inside the
 * panels' box, and in a split the panels hold every pane.
 */
function placeChip(win, chip) {
  const host = chip.parentNode;
  const area = win.gBrowser.selectedBrowser;
  if (!host || !area) {
    return;
  }
  const h = host.getBoundingClientRect();
  const a = area.getBoundingClientRect();
  chip.style.left = `${a.left - h.left + 8}px`;
  chip.style.top = `${a.top - h.top + 8}px`;
  chip.style.maxWidth = `${Math.round(Math.max(120, Math.min(280, a.width * 0.4)))}px`;
}

/** @param {Window} win @param {Place} place */
async function goTo(win, { workspace, tab }) {
  const spaces = win.gZenWorkspaces;
  if (workspace && spaces && spaces.activeWorkspace !== workspace) {
    await spaces.changeWorkspaceWithID(workspace);
  }
  if (tab?.isConnected && !tab.closing && win.gBrowser.selectedTab !== tab) {
    win.gBrowser.selectedTab = tab;
  }
  win.gBrowser.selectedBrowser?.focus();
}
