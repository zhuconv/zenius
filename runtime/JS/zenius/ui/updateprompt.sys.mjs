// zenius's update prompt (the user's ask, 2026-11-30): Zen's app menu shows a
// release that's ready to install the way Zen shows its own pending update.
// Firefox's AppMenuNotifications puts the doorhanger up at the menu button,
// and after Not now Zen's update badge stays on that button and a row sits at
// the top of the app menu.
//
// A release comes in one of two ways, never in both at once:
// - managed: an installer's waiter offers each release (update.offer), the
//   one it names in <home>/update/pending.json;
// - public: zenius's own daily check has a new x.y ready
//   (modules/updatecheck.sys.mjs; the user's decision, 2026-12-24). A waiter's
//   offer takes its place, and it doesn't come back in this process.
//
// Either installs when Zen quits. Quit and update quits Zen the way the app
// menu's Quit does, after a marker is left for whoever installs the release,
// who then opens Zen again. A quit that's called off takes the marker back.
// Zen saves its session as at any quit, and its own setting decides what
// comes back: the words promise the tabs only when it keeps them
// (restoresTabs). A public release that can't install itself on this computer
// gives its command to copy instead.
//
// A public release whose last install failed says so there, with why and what to
// do. Where neither a quit nor a click may ever do, it also has the install
// command to copy: the proxy that npm needs may be set in a terminal alone, and a
// second failure in a row may be the first one again. One whose install didn't
// finish can be finished once Zen has quit, or the old release goes back. Zen's
// doorhanger answers its own two buttons alone, and nothing else closes it, so
// such a third way is a button of zenius's in its text. The menu's row has room for
// no choice: where there's one, it brings the doorhanger back.
//
// Nothing else here quits Zen, and one click counts at a time, from whatever
// window: until its quit is settled, another asks nothing of Zen, so a
// question that Zen or a page asks stays up until the user has answered it.
// The click first looks whether a quit would still install the release, so
// Zen never closes for nothing. A program that can call zenius can neither put
// up a prompt with nothing to install behind it, nor take the public one away.

import { AppMenuNotifications } from "resource://gre/modules/AppMenuNotifications.sys.mjs";
import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";
import { compareVersions } from "chrome://userscripts/content/zenius/modules/updatesource.sys.mjs";
import { ensurePrivateDir, log, now, RUNTIME_VERSION, setTimeout, writePrivateJSON, zeniusHome } from "chrome://userscripts/content/zenius/modules/util.sys.mjs";

/** The notification's id. Zen's panel looks up `appMenu-<id>-notification`. */
export const UPDATE_ID = "zenius-update";
const POPUP_ID = `appMenu-${UPDATE_ID}-notification`;
const ROW_ID = `appMenu-${UPDATE_ID}-banner`;
const DESCRIPTION_ID = `${UPDATE_ID}-description`;
/** The doorhanger's third button, zenius's own. */
const OWN_ID = `${UPDATE_ID}-own`;
/** Zen is asked to quit, by whoever it is. Its subject says no once someone has called the quit off. */
const QUIT_REQUESTED = "quit-application-requested";
/**
 * A request that no question and no quit has followed for this long is given
 * up, once this many looks in a row have found nothing. The time alone would
 * tell too little: a question can't come up while Zen is busy, as it can be
 * for longer at a quit, and then nothing looks either.
 */
const NOTHING_FOLLOWS_MS = 1000;
const NOTHING_FOLLOWS_LOOKS = 20;
/**
 * A page that was being asked and isn't any more has its answer. After "Leave"
 * comes the next page, or the quit, but Gecko can take other events in between,
 * and quitGoes's looks with them. So it's a "Stay" only once this many looks in
 * a row have found nothing asked and no quit.
 */
const STAYED_LOOKS = 10;
/** The doorhanger comes back at most once a day while a release waits. */
export const PROMPT_EVERY_MS = 24 * 60 * 60 * 1000;
const VERSION_RE = /^\d+\.\d+\.\d+$/;

/**
 * Whether Zen's next start brings every tab back. Zen 1.25b always reopens
 * its windows, but keeps their unpinned tabs only when browser.startup.page
 * is 3 (its default) or Zen itself was just updated (ZenSessionManager), and
 * Firefox's resume_session_once doesn't change that.
 */
export function restoresTabs() {
  return Services.prefs.getIntPref("browser.startup.page", 1) === 3 && !PrivateBrowsingUtils.permanentPrivateBrowsing;
}

/**
 * zenius's words for one release that installs when Zen quits.
 *
 * @param {string} version
 * @param {object} [opts]
 * @param {boolean} [opts.tabs]  whether Zen's next start brings the tabs back
 * @param {boolean} [opts.managed]  the waiter has its release built by then.
 *   A public one's installer also fetches the sidebar's agents, and how long
 *   that takes is the network's to say.
 */
export function updateText(version, { tabs = true, managed = true } = {}) {
  return {
    title: `zenius ${version} is ready`,
    body: `It installs when Zen quits. Quit now, and Zen opens again by itself ${managed ? "in a few seconds" : "once that's done"}${tabs ? ", with your tabs and windows" : ""}.`,
    main: "Quit and update",
    mainKey: "Q",
    secondary: "Not now",
    secondaryKey: "N",
    row: `zenius ${version} ready — quit and update`,
    // Zen's nova look shows a title and a line instead of the row's label.
    novaTitle: "Quit to update zenius",
    novaBody: tabs ? "Zen reopens by itself, with your tabs." : "Zen reopens by itself.",
  };
}

/**
 * zenius's words for a public release that can't install itself on this
 * computer. The command goes in the terminal before Zen quits: what Zen put
 * on the clipboard can go with it.
 *
 * @param {string} version
 */
export function commandText(version) {
  return {
    title: `zenius ${version} is out`,
    body: "zenius can't install it by itself on this computer. Copy the command, paste it in a terminal, then quit Zen and run it.",
    main: "Copy command",
    mainKey: "C",
    secondary: "Not now",
    secondaryKey: "N",
    row: `zenius ${version} is out — copy install command`,
    novaTitle: `zenius ${version} is out`,
    novaBody: "Copy its install command, for a terminal.",
  };
}

/**
 * Why an install failed, by the reason on record: those of the update's script
 * (the top of scripts/update-helper.sh), and zenius's own (updaterun.sys.mjs).
 * A later release's script may give others, which go without a word here.
 */
const WHY = {
  __proto__: null,
  "zen-open": "Zen was open again.",
  "zen-running": "Zen took too long to quit.",
  busy: "Another install was under way.",
  unfinished: "An earlier update hadn't finished.",
  network: "npm couldn't reach its registry.",
  slow: "Getting it ready took too long.",
  node: "The Node.js that zenius was installed with is gone.",
  "old-release": "There was no old release to go back to.",
  stopped: "Something ended it before it began.",
  "never-started": "Zen ended before it could begin.",
  "not-started": "Its script couldn't start.",
  files: "Its files on this computer had changed.",
  prepare: "Its installer couldn't get ready.",
  install: "Its installer failed, so the old release is still in place.",
  broke: "Its script failed.",
};

/** The same after a colon, where only a name keeps its capital. */
const afterColon = why => why.replace(/^(?!Zen )./, first => first.toLowerCase());

/** A file, as the app menu names it: from the user's own folder on. */
function shortPath(path) {
  const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** The same words in each place where a line may show: the row has all of them in one. */
function lineText(title, sentences, buttons) {
  const body = sentences.filter(Boolean).join(" ");
  return { title, body, ...buttons, secondary: "Not now", secondaryKey: "N", row: `${title}. ${body}`, novaTitle: title, novaBody: body };
}
const COPY = { main: "Copy command", mainKey: "C" };

/**
 * zenius's words for a public release whose last install failed.
 *
 * @param {string} version
 * @param {object} opts
 * @param {boolean} opts.byClick  whether a click tries again. If not, it copies the command
 * @param {boolean} [opts.byQuit]  whether a quit without one does too
 * @param {string} [opts.reason]  the word for why, as it's on record
 * @param {boolean} [opts.hasCommand]  whether it has the install command beside the
 *   click, for a failure that each later try may have too
 * @param {string|null} [opts.about]  the file that says more
 */
export function failedText(version, { byClick, byQuit, reason, hasCommand, about }) {
  const again = byQuit ? "zenius tries again when Zen quits, or now with Quit and update." : "Quit and update to try again.";
  return {
    ...lineText(
      `zenius ${version} didn't install`,
      [WHY[reason], byClick ? again : "Copy its install command, for a terminal.", about && `More in ${shortPath(about)}`],
      byClick ? { main: "Quit and update", mainKey: "Q" } : COPY
    ),
    own: byClick && hasCommand ? { label: "Copy its install command, for a terminal", key: "C" } : null,
  };
}

/**
 * And for one whose install didn't finish: it was cut off halfway, or it failed
 * and the old release couldn't be put back.
 *
 * @param {string|null} version  null when that isn't known
 * @param {object} opts
 * @param {boolean} opts.byClick  whether a click finishes it. If not, it copies the command
 * @param {string|null} [opts.back]  the old release, which another click puts back
 * @param {boolean} [opts.tried]  whether one of those clicks came to nothing
 * @param {string|null} [opts.reason]  the word for why it did, when another one
 *   can help: one of WHY's, or "cut-off"
 * @param {string|null} [opts.about]  the file that says more
 */
export function cutText(version, { byClick, back, tried, reason, about }) {
  const choice = back ? `Finish it, or put zenius ${back} back` : "Finish it";
  const why = WHY[reason] ? `: ${afterColon(WHY[reason])}` : ".";
  const lastTry = reason === "cut-off" ? "The last try was cut off." : `The last try didn't work${why}`;
  return {
    ...lineText(
      `${nameOf(version)} didn't finish installing`,
      [tried && lastTry, byClick ? `${choice}: Zen quits, and opens again by itself.` : "Copy the install command, for a terminal.", about && `More in ${shortPath(about)}`],
      byClick ? { main: "Quit and finish", mainKey: "F" } : COPY
    ),
    own: byClick && back ? { label: `Quit and put zenius ${back} back`, key: "P" } : null,
  };
}
const nameOf = version => (version ? `zenius ${version}` : "An update of zenius");

// Zen's own update styles match only Firefox's update ids, so the prompt's
// icon, the badge and the row's icon copy them for zenius's id. The last
// rule: Firefox shows its large sign-in promo at the top of the app menu only
// when no update row is there (panelUI-shared.css names #appMenu-update-banner
// alone), and zenius's row takes that place the same way.
const SHEET = `
/* A file's path has no spaces to break at. */
#${DESCRIPTION_ID},
#${ROW_ID} > .toolbarbutton-text,
#${ROW_ID} .appMenu-update-banner-description {
  overflow-wrap: anywhere;
}
/* As wide as the text, below it. */
#${OWN_ID} {
  width: auto;
  margin-block-start: var(--space-medium);
}
.popup-notification-icon[popupid="${UPDATE_ID}"] {
  background: url(chrome://browser/skin/update-badge.svg) no-repeat center;
  -moz-context-properties: fill;
  fill: var(--panel-banner-item-update-supported-bgcolor);
}
#PanelUI-menu-button[badge-status="${UPDATE_ID}"] > .toolbarbutton-badge-stack > .toolbarbutton-badge {
  box-shadow: none;
  margin: -5px 0 0 !important;
  margin-inline-end: -3px !important;
  min-width: var(--icon-size-xsmall);
  min-height: var(--icon-size-xsmall);
  -moz-context-properties: fill;
  background: url(chrome://browser/skin/notification-fill-12.svg) no-repeat center;
  background-size: var(--icon-size-xsmall);
  fill: var(--panel-banner-item-update-supported-bgcolor);
}
.panel-banner-item[notificationid="${UPDATE_ID}"] > .toolbarbutton-icon {
  background-image: url(chrome://browser/skin/update-badge.svg);
  background-repeat: no-repeat;
  background-position: center;
  -moz-context-properties: fill;
  fill: var(--panel-banner-item-update-supported-bgcolor);
}
@media -moz-pref("browser.nova.enabled") {
  #${ROW_ID} {
    position: relative;
    align-items: flex-start;
    > .appMenu-update-banner-pulse-ring {
      --border-color: var(--panel-banner-item-icon-color);
      display: block;
      position: absolute;
      width: var(--icon-size-small);
      height: var(--icon-size-small);
      inset-inline-start: var(--promo-padding);
      inset-block-start: var(--space-large);
      border: 4px solid var(--border-color);
      border-radius: var(--border-radius-circle);
      opacity: 0;
      pointer-events: none;
    }
    > .toolbarbutton-text {
      display: none;
    }
    .appMenu-update-banner-text {
      display: flex;
    }
  }
  #appMenu-mainView > .panel-subview-body > #${ROW_ID} {
    margin-inline: var(--panel-separator-padding-inline);
    margin-block: 0 var(--panel-separator-padding-block);
  }
}
#appMenu-mainView:has(#${ROW_ID}:not([hidden])) #appMenu-fxa-sign-in-promo {
  display: none !important;
}
:root[fxastatus="not_configured"]:not([fxadisabled="true"], [fxasignedout], [fxa-sign-in-promo-dismissed])
  #appMenu-mainView:not([showing-fxa-menu-message], [showing-default-cta-menu-message]):has(#${ROW_ID}:not([hidden]))
  #appMenu-fxa-status2 {
  display: flex !important;
}
`;
const SHEET_URI = `data:text/css;charset=utf-8,${encodeURIComponent(SHEET)}`;

/**
 * What the app menu says of a release, and does at a click.
 *
 * @typedef {object} Offer
 * @property {string|null} version  null only for one that was cut off and whose
 *   records can't be read
 * @property {"click"|"command"} how  whether a click has it done once Zen has
 *   quit. If not, the click copies the command
 * @property {(Partial<import("../modules/updaterun.sys.mjs").Failure> & {byQuit?: boolean})|null} [failed]
 *   its last install failed. `byQuit`: a quit without a click tries it again too
 * @property {{back: string|null, tried?: boolean, reason?: string|null, about?: string|null}|null} [cut]
 *   its install didn't finish, and `back` is the release that was there before.
 *   `tried`: a click that was to go on with it came to nothing, for this `reason`
 */

/**
 * What the click on Quit and update needs, on each way a release comes. The
 * first two are called at the press, before any wait, so whatever ends the
 * click from then on ends it. A click has a marker of its own, and only that
 * one is ever taken back for it.
 *
 * @typedef {{written: Promise<void>}} Marker  with what its way needs besides
 * @typedef {object} UpdateWay
 * @property {(version: string) => Marker} remember  leaves the click's marker:
 *   a quit from now on is the user's click, and Zen opens again after it
 * @property {(version: string, marker: Marker, isUnderWay: () => boolean) => Promise<boolean>} waits
 *   whether a quit would still install this release, once the marker is there.
 *   When not, the offer has changed to say so. Once `isUnderWay` says no, that
 *   click is over, and what its look still finds changes nothing.
 * @property {(marker: Marker) => Promise<void>} forget  takes that marker back,
 *   once it's written
 * @property {() => string} [command]  the public way's: the install command.
 *   It's asked for as the user copies it, and quits go by that from then on
 */

/**
 * The prompt, once per process: Firefox's AppMenuNotifications is one per
 * process too, and each window's PanelUI draws its notifications. It holds
 * one release at a time.
 */
export class UpdatePrompt {
  /** @type {Set<Window>} */
  #windows = new Set();
  /** @type {Offer|null} the release that's up */
  #offer = null;
  /** @type {"managed"|"public"|null} the way it came */
  #kind = null;
  /** @type {UpdateWay|null} */
  #way = null;
  /** @type {UpdateWay|null} what the click for the old release needs */
  #backWay = null;
  /** @type {object|null} the AppMenuNotifications notification */
  #notification = null;
  /** Whether an installer's waiter offered a release in this process. */
  #waiter = false;
  /** @type {{version: string, way: UpdateWay, marker: Marker}|null} the click on Quit and update that isn't settled yet, or whose quit is Zen's last */
  #click = null;
  /** The waiter knows one marker by its name: what's done to it follows what was done before. */
  #waitersMarker = Promise.resolve();
  /** @type {((offer: Offer) => void)|null} the check's: the doorhanger is in front of the user, with this offer */
  #cameUp = null;
  #observer = { observe: () => this.#refreshRows() };
  #observing = false;
  // Windows join at their delayed startup, as zenius's UI attaches them.
  #windowObserver = { observe: subject => this.addWindow(subject) };
  #tracking = false;

  /**
   * @param {object} [opts]
   * @param {string} [opts.home]  zenius's home, where the waiter's files are
   * @param {string} [opts.running]  this runtime's version
   */
  constructor({ home = zeniusHome(), running = RUNTIME_VERSION } = {}) {
    this.home = home;
    this.running = running;
    // Seams the tests replace; nothing else does.
    this.now = () => Date.now();
    this.quitZen = quitLikeAppMenu;
    this.copy = text => Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
    this.pending = () => readJSON(PathUtils.join(this.#dir, "pending.json"));
  }

  get #dir() {
    return PathUtils.join(this.home, "update");
  }

  /** Whether zenius's notification is up, as the prompt or as the badge. */
  get current() {
    const n = this.#notification;
    return n && AppMenuNotifications.notifications.includes(n) ? n : null;
  }

  /** The way the release that's up came, or null. */
  get kind() {
    return this.current ? this.#kind : null;
  }

  /** Whether an installer's waiter offered a release in this process: the check ends then. */
  get waiter() {
    return this.#waiter;
  }

  /** Whether a click on Quit and update is under way: what's on offer stays as it is until its quit is settled. */
  get quitting() {
    return !!this.#click;
  }

  /**
   * Whether its doorhanger is open, in front of the user. One that's up isn't
   * always: Firefox keeps it back in full screen, in a minimized window, behind a
   * page's dialog, or until the user comes to Zen, and opens it after that.
   */
  get isOpen() {
    const n = this.current;
    return !!n && !n.dismissed && [...this.#windows].some(win => win.PanelUI?.isNotificationPanelOpen);
  }

  /** The state, for update.offer's answer and the tests. */
  state() {
    const n = this.current;
    return { version: n ? this.#offer.version : null, shown: n ? (n.dismissed ? "badge" : "prompt") : "none" };
  }

  /**
   * The waiter's: shows its release, the doorhanger on the first offer and
   * again a day after the last one was shown or put off, the badge and row
   * otherwise. Throws (ZenError codes as messages for the method) when the
   * waiter isn't waiting to install that release.
   *
   * @param {string} version  x.y.z
   * @returns {Promise<"prompt"|"badge">}
   */
  async offer(version) {
    if (typeof version !== "string" || !VERSION_RE.test(version)) {
      throw new OfferError("update.offer needs a version x.y.z");
    }
    if (compareVersions(version, this.running) <= 0) {
      throw new OfferError(`zenius ${this.running} runs already, which isn't older than ${version}`);
    }
    const pending = await this.pending();
    if (pending?.version !== version) {
      throw new OfferError(`the installer isn't waiting to install ${version}`);
    }
    // From here on no public release shows, not even from a check that ends
    // while the file below is read.
    this.#waiter = true;
    this.#prepare();
    const last = await readJSON(PathUtils.join(this.#dir, "prompted.json"));
    const due = !(last?.version === version && typeof last.at === "number" && this.now() - last.at < PROMPT_EVERY_MS);
    const n = this.current;
    if (n && this.#kind === "managed" && this.#offer.version === version && (!n.dismissed || !due)) {
      return n.dismissed ? "badge" : "prompt";
    }
    const asPrompt = due && !otherPrompt();
    this.#put("managed", { version, how: "click" }, { way: this.#waiterWay, asPrompt });
    if (asPrompt) {
      await this.#prompted(version);
    }
    this.#refreshRows();
    log(`update: zenius ${version} offered, as the ${asPrompt ? "prompt" : "badge"}`);
    return asPrompt ? "prompt" : "badge";
  }

  /**
   * The check's: shows a public release that's ready
   * (modules/updatecheck.sys.mjs, which decides when). One that's up already
   * takes the new words where it is: only `popUp` brings the doorhanger back.
   * Nothing once an installer's waiter has offered one.
   *
   * @param {Offer} release
   * @param {object} opts
   * @param {UpdateWay} opts.way
   * @param {UpdateWay} [opts.backWay]  that of the click for the old release,
   *   for an install that didn't finish
   * @param {boolean} [opts.popUp]  whether the doorhanger comes up; else only the badge and row
   * @param {boolean} [opts.quiet]  whether one that's up goes too, for a
   *   release that installs by a click alone: the words say that a quit does it
   * @param {(offer: Offer) => void} [opts.cameUp]  told each time the
   *   doorhanger is drawn in front of the user, at once or when they next
   *   come to Zen, and when an open one takes new words
   */
  showPublic({ version, how, failed = null, cut = null }, { way, backWay = null, popUp = false, quiet = false, cameUp = null }) {
    if (this.#waiter) {
      return;
    }
    this.#prepare();
    const offer = { version, how, failed, cut };
    const said = `${how === "click" ? "for a click" : "by its command"}${failed ? ", after an install that failed" : ""}${cut ? ", since its install didn't finish" : ""}`;
    const n = this.current;
    const asPrompt = popUp && !otherPrompt();
    if (n && (n.dismissed ? !asPrompt : !quiet)) {
      this.#cameUp = cameUp;
      if (JSON.stringify(this.#offer) !== JSON.stringify(offer)) {
        this.#offer = offer;
        this.#way = way;
        this.#backWay = backWay;
        this.#label();
        this.#refreshRows();
        log(`update: the offer is ${nameOf(version)} now, ${said}`);
        if (this.isOpen) {
          cameUp?.(offer);
        }
      }
      return;
    }
    this.#put("public", offer, { way, backWay, asPrompt, cameUp });
    this.#refreshRows();
    log(`update: ${nameOf(version)} is offered as the ${asPrompt ? "prompt" : "badge"}, ${said}`);
  }

  /** The check's: takes a public release away, and leaves a waiter's alone. */
  clearPublic() {
    if (this.#kind === "public") {
      this.#remove();
      log("update: the offer went");
    }
  }

  /**
   * The waiter's: takes its release away. Any program that can call zenius
   * can call this, so a public one stays, and so does the check that shows it.
   *
   * @returns {boolean} whether the waiter's was up
   */
  withdraw() {
    if (this.kind !== "managed") {
      return false;
    }
    this.#remove();
    log("update: the offer was withdrawn");
    return true;
  }

  /** Puts one release in the slot, in place of what's there. */
  #put(kind, offer, { way, backWay = null, asPrompt, cameUp = null }) {
    this.#kind = kind;
    this.#offer = offer;
    this.#way = way;
    this.#backWay = backWay;
    this.#cameUp = cameUp;
    this.#label();
    this.#notification = AppMenuNotifications.showNotification(
      UPDATE_ID,
      // What the words say at the click: they may name a later release by then.
      { callback: win => (this.#offer.how === "click" ? this.#quitForUpdate(win, this.#way) : this.#copyCommand()), dismiss: true },
      { callback: () => this.#putOff(), dismiss: true },
      {
        dismissed: !asPrompt,
        // Firefox calls it as it draws the doorhanger, which it does only in
        // the window the user is in.
        onRefresh: () => {
          this.#label();
          this.#cameUp?.(this.#offer);
        },
      }
    );
  }

  /** Empties the slot. */
  #remove() {
    AppMenuNotifications.removeNotification(UPDATE_ID);
    this.#notification = null;
    this.#offer = null;
    this.#kind = null;
    this.#way = null;
    this.#backWay = null;
    this.#cameUp = null;
    this.#refreshRows();
  }

  /** A browser window opened, or was there at the first offer. @param {Window} win */
  addWindow(win) {
    if (!win.gBrowser || win.closed || this.#windows.has(win)) {
      return;
    }
    this.#windows.add(win);
    win.addEventListener("command", this.#onCommand, true);
    win.addEventListener("unload", () => this.#windows.delete(win), { once: true });
    if (this.#offer) {
      this.#ensure(win);
      // Its PanelUI may have looked for zenius's doorhanger before it was
      // there: this lets it draw the prompt or the badge again.
      if (this.current) {
        win.PanelUI?.updateNotifications?.(true);
      }
    }
  }

  /** @param {Window} win */
  removeWindow(win) {
    if (!this.#windows.delete(win)) {
      return;
    }
    win.removeEventListener("command", this.#onCommand, true);
    try {
      win.windowUtils.removeSheetUsingURIString(SHEET_URI, win.windowUtils.AUTHOR_SHEET);
    } catch {
      // Not loaded, or the window is closing.
    }
    win.document.getElementById(POPUP_ID)?.remove();
    rowOf(win)?.remove();
    sheeted.delete(win);
  }

  /** Everything away, as before the first offer: the UI suite's last test and its after(). */
  uninstall() {
    this.#remove();
    this.#waiter = false;
    this.#click = null;
    for (const win of [...this.#windows]) {
      this.removeWindow(win);
    }
    if (this.#observing) {
      Services.obs.removeObserver(this.#observer, "appMenu-notifications");
      this.#observing = false;
    }
    if (this.#tracking) {
      Services.obs.removeObserver(this.#windowObserver, "browser-delayed-startup-finished");
      this.#tracking = false;
    }
  }

  /** Every window's sheet, doorhanger and row, there for the first release shown. */
  #prepare() {
    this.#observe();
    this.#track();
    for (const win of this.#windows) {
      this.#ensure(win);
    }
  }

  /** From the first release on: nothing of this runs before one. */
  #track() {
    if (this.#tracking) {
      return;
    }
    this.#tracking = true;
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      this.addWindow(win);
    }
    Services.obs.addObserver(this.#windowObserver, "browser-delayed-startup-finished");
  }

  #observe() {
    if (!this.#observing) {
      // Another module may clear the app menu's notifications: the row follows.
      Services.obs.addObserver(this.#observer, "appMenu-notifications");
      this.#observing = true;
    }
  }

  /** The window's sheet, doorhanger and row, made once. @param {Window} win */
  #ensure(win) {
    const doc = win.document;
    if (!sheeted.has(win)) {
      win.windowUtils.loadSheetUsingURIString(SHEET_URI, win.windowUtils.AUTHOR_SHEET);
      sheeted.add(win);
    }
    if (!doc.getElementById(POPUP_ID) && win.PanelUI) {
      const pn = doc.createXULElement("popupnotification");
      pn.id = POPUP_ID;
      pn.setAttribute("popupid", UPDATE_ID);
      for (const a of ["closebuttonhidden", "dropmarkerhidden", "checkboxhidden", "buttonhighlight", "hasicon"]) {
        pn.setAttribute(a, "true");
      }
      pn.hidden = true;
      const content = doc.createXULElement("popupnotificationcontent");
      content.setAttribute("orient", "vertical");
      const desc = doc.createXULElement("description");
      desc.id = DESCRIPTION_ID;
      // The same button as Zen's two below it.
      const own = doc.createElementNS("http://www.w3.org/1999/xhtml", "moz-button");
      own.id = OWN_ID;
      own.addEventListener("click", () => this.#pressOwn(win));
      content.append(desc, own);
      pn.append(content);
      // The panel comes from a template on first use; Firefox makes it then.
      win.PanelUI.notificationPanel.append(pn);
    }
    if (!rowOf(win) && win.PanelUI) {
      const main = win.PanelUI.mainView;
      const row = doc.createXULElement("toolbarbutton");
      row.id = ROW_ID;
      row.className = "panel-banner-item subviewbutton";
      row.setAttribute("wrap", "true");
      row.setAttribute("notificationid", UPDATE_ID);
      // A window opened after the offer gets its row already showing: no
      // notification change comes to refresh it.
      row.hidden = !this.current;
      const ring = doc.createXULElement("box");
      ring.className = "appMenu-update-banner-pulse-ring";
      const text = doc.createXULElement("box");
      text.className = "appMenu-update-banner-text";
      text.setAttribute("orient", "vertical");
      const title = doc.createXULElement("label");
      title.className = "appMenu-update-banner-title text-box-trim-start";
      const line = doc.createXULElement("label");
      line.className = "appMenu-update-banner-description";
      text.append(title, line);
      row.append(ring, text);
      const zens = main?.querySelector("#appMenu-update-banner");
      if (zens) {
        zens.after(row);
      } else {
        main?.querySelector(".panel-subview-body")?.prepend(row);
      }
    }
    this.#label(win);
  }

  /** What's said of the offer. */
  get #text() {
    const { version, how, failed, cut } = this.#offer;
    const byClick = how === "click";
    if (cut) {
      return cutText(version, { ...cut, byClick });
    }
    if (failed) {
      return failedText(version, { ...failed, byClick });
    }
    return byClick ? updateText(version, { tabs: restoresTabs(), managed: this.#kind === "managed" }) : commandText(version);
  }

  /** The release's words in one window, or in all of them. */
  #label(only) {
    if (!this.#offer) {
      return;
    }
    const t = this.#text;
    for (const win of only ? [only] : this.#windows) {
      const doc = win.document;
      const pn = doc.getElementById(POPUP_ID);
      if (pn) {
        pn.setAttribute("label", t.title);
        pn.setAttribute("buttonlabel", t.main);
        pn.setAttribute("buttonaccesskey", t.mainKey);
        pn.setAttribute("secondarybuttonlabel", t.secondary);
        pn.setAttribute("secondarybuttonaccesskey", t.secondaryKey);
        const desc = pn.querySelector(`#${DESCRIPTION_ID}`);
        if (desc) {
          desc.textContent = t.body;
        }
        const own = pn.querySelector(`#${OWN_ID}`);
        if (own) {
          own.hidden = !t.own;
          own.setAttribute("label", t.own?.label ?? "");
          own.setAttribute("accesskey", t.own?.key ?? "");
        }
      }
      const row = rowOf(win);
      if (row) {
        row.setAttribute("label", t.row);
        row.querySelector(".appMenu-update-banner-title").textContent = t.novaTitle;
        row.querySelector(".appMenu-update-banner-description").textContent = t.novaBody;
      }
    }
  }

  /** The row shows whenever the notification is up: it's seen only in the open menu. */
  #refreshRows() {
    const up = !!this.current;
    for (const win of this.#windows) {
      const row = rowOf(win);
      if (row) {
        row.hidden = !up;
      }
    }
  }

  /** The row does what the main button does, as Zen's own row restarts Zen. For an install that didn't finish, and wherever the doorhanger has a button of zenius's own, it brings that back, with the choice there. */
  #onCommand = event => {
    if (event.target?.id !== ROW_ID) {
      return;
    }
    const n = this.current;
    if (!n) {
      return;
    }
    event.stopPropagation();
    // The window this listener is on. The row's own ownerGlobal is undefined:
    // it was made while the menu's views waited in their template.
    const win = event.currentTarget;
    const { panel } = win.PanelUI;
    win.PanelUI.hide();
    if (!this.#offer.cut && !this.#text.own) {
      AppMenuNotifications.callMainAction(win, n, false);
      return;
    }
    // Zen puts a doorhanger away while the menu is open.
    const bringBack = () => {
      if (this.current === n) {
        this.#put(this.#kind, this.#offer, { way: this.#way, backWay: this.#backWay, asPrompt: true, cameUp: this.#cameUp });
        this.#refreshRows();
      }
    };
    if (panel.state === "closed") {
      bringBack();
    } else {
      panel.addEventListener("popuphidden", function hidden(e) {
        if (e.target === panel) {
          panel.removeEventListener("popuphidden", hidden);
          bringBack();
        }
      });
    }
  };

  /** zenius's own button in the doorhanger: a click on Quit and update for the old release, or the install command. Zen doesn't know that button, so it's zenius that puts the doorhanger away. */
  #pressOwn(win) {
    if (this.#offer.cut) {
      this.#quitForUpdate(win, this.#backWay);
    } else {
      this.#copyCommand();
    }
    AppMenuNotifications.dismissNotification(UPDATE_ID);
  }

  async #prompted(version) {
    try {
      await ensurePrivateDir(this.#dir, this.home);
      await writePrivateJSON(PathUtils.join(this.#dir, "prompted.json"), { version, at: this.now() });
    } catch (e) {
      log(`update: couldn't record the prompt's time: ${e}`);
    }
  }

  #putOff() {
    log(`update: ${nameOf(this.#offer.version)} put off (Not now)`);
    if (this.#kind === "managed") {
      this.#prompted(this.#offer.version);
    }
  }

  #copyCommand() {
    log(`update: the install command is copied, on the user's click, for ${nameOf(this.#offer.version)}`);
    this.copy(this.#way.command());
  }

  /** The managed way: the waiter's files. */
  #waiterWay = {
    // A waiter that stopped without reaching Zen to withdraw still took its
    // file away. With no waiter the quit would leave Zen closed, with nothing
    // installed and no one to open it again.
    waits: async (version, { written }, isUnderWay) => {
      await written;
      const pending = await this.pending();
      if (!isUnderWay()) {
        return false;
      }
      if (pending?.version === version) {
        return true;
      }
      log(`update: the installer no longer waits to install zenius ${version}, so Zen stays open and the offer goes`);
      if (this.#kind === "managed" && this.#offer.version === version) {
        this.#remove();
      }
      return false;
    },
    remember: version => {
      // Compact JSON, epoch seconds: the waiter reads it with sed.
      const marker = { version, at: Math.floor(this.now() / 1000) };
      const written = this.#waitersMarker.then(async () => {
        await ensurePrivateDir(this.#dir, this.home);
        await writePrivateJSON(PathUtils.join(this.#dir, "quit.json"), marker);
      });
      this.#waitersMarker = written.catch(() => {});
      return { written };
    },
    forget: ({ written }) => {
      const gone = written.then(() => IOUtils.remove(PathUtils.join(this.#dir, "quit.json"), { ignoreAbsent: true }), () => {});
      this.#waitersMarker = gone.catch(() => {});
      return gone;
    },
  };

  /**
   * Quit and update, on either way: the marker, so whoever installs the
   * release knows that the quit is the user's click, then whether a quit would
   * still install it, then the app menu's Quit, so Zen saves its session as at
   * any quit. A quit that Zen's checks or a page call off ("Leave page?", a
   * download) takes the marker back and leaves the badge.
   *
   * Only one at a time, until its quit is settled, or it's over without one.
   * Zen can be asked to quit in another way meanwhile, as by the quit key while
   * the click is still looking. The click asks for no quit of its own then, and
   * that one's end is the click's: when Zen quits, it opens again after the
   * install, and when the user stays, the click is over about half a second
   * later, so their next quit isn't taken for it. The same goes for a quit
   * asked for while the click's own question is up. A restart isn't the click's
   * quit: nothing installs then, and the click is over too.
   */
  async #quitForUpdate(win, way) {
    if (this.#click) {
      log("update: a click on Quit and update is under way already, so this one does nothing");
      return;
    }
    const { version } = this.#offer;
    const marker = way.remember(version);
    const click = { version, way, marker };
    this.#click = click;
    let other = null;
    let quit = false;
    try {
      other = otherQuit();
      const looked = way.waits(version, marker, () => this.#click === click);
      if (await Promise.race([looked, other.goes])) {
        if (other.isUnderWay()) {
          log(`update: Zen is asked to quit already, so the click for zenius ${version} asks for no other quit`);
          quit = await other.goes;
        } else {
          other.stop();
          log(`update: quitting Zen for zenius ${version}, on the user's click`);
          quit = this.quitZen(win);
          if (!quit) {
            log("update: the quit was cancelled; the badge stays");
          }
        }
      }
    } catch (e) {
      log(`update: the click for zenius ${version} is over: ${e.message}`);
    } finally {
      other?.stop();
      // Zen may be quitting by then, whatever came of the look. Or it starts
      // again, by a restart whose notice didn't say so.
      quit = (quit || Services.startup.attemptingQuit) && !Services.startup.restarting;
      if (!quit) {
        // Another click can begin now, before this one's marker is gone.
        if (this.#click === click) {
          this.#click = null;
        }
        await way.forget(marker).catch(e => log(`update: the click's marker stays: ${e}`));
      }
    }
  }

  /**
   * What Zen's quit installs, asked once that quit is final: the release of the
   * click that's under way, after which Zen opens again, or else the one that's
   * on offer for a click, after Not now too. An install that was cut off
   * halfway is gone on with after a click only.
   *
   * @returns {{version: string|null, way: UpdateWay, marker: Marker|null}|null}  `marker`: the click's
   */
  dueAtQuit() {
    if (this.#click) {
      return this.#click;
    }
    const isDue = this.current && this.#offer.how === "click" && !this.#offer.cut;
    return isDue ? { version: this.#offer.version, way: this.#way, marker: null } : null;
  }
}

/** A refusal of update.offer: the method turns it into ZEN_INVALID_ARGUMENT. */
export class OfferError extends Error {}

/** @type {WeakSet<Window>} windows with the sheet */
const sheeted = new WeakSet();

/**
 * Whether another prompt is up in the app menu, such as Zen's own update: a
 * new doorhanger would put that one away, so zenius's stays a badge then.
 */
function otherPrompt() {
  return AppMenuNotifications.notifications.some(x => x.id !== UPDATE_ID && !x.dismissed && !x.options.badgeOnly);
}

/**
 * The app menu's row. The menu's views may still be in their template,
 * where PanelMultiView finds them too.
 *
 * @param {Window} win
 */
function rowOf(win) {
  return win.document.getElementById(ROW_ID) ?? win.PanelUI?.mainView?.querySelector?.(`#${ROW_ID}`) ?? null;
}

/**
 * The app menu's Quit (globalOverlay.js, goQuitApplication, which wants the
 * menu's event): Zen's quit checks, which may cancel, then the attempt, which
 * a window may refuse. Cmd-Q takes the same steps with the source
 * "shortcut", which adds the "Quit Zen?" question of
 * browser.warnOnQuitShortcut; the click on Quit and update has answered it.
 *
 * Gecko's quit() gives nothing back, so attemptingQuit answers. Gecko sets it
 * once every window has agreed to close: a page's "Stay" leaves it false. It
 * answers after a throw too, since quit() can throw when Zen is quitting
 * already (a window that hasn't closed yet).
 *
 * @param {Window} win
 * @param {nsIAppStartup} [startup]  a stand-in, for a test whose quit() throws
 * @returns {boolean} whether Zen is quitting
 */
export function quitLikeAppMenu(win, startup = Services.startup) {
  if (!win.canQuitApplication(undefined, "appmenu")) {
    return false;
  }
  try {
    startup.quit(Ci.nsIAppStartup.eAttemptQuit);
  } catch (e) {
    log(`update: the quit threw: ${e}`);
  }
  return startup.attemptingQuit;
}

/**
 * From a click on Quit and update on: the first quit that Zen is asked for in
 * another way, by the user or for a restart. One that a page is being asked
 * about as the click comes counts too. Zen would go at once on a second one,
 * without that page's answer and with what the user typed there: Firefox can't
 * ask a page twice ("permitUnload is already running for this tab",
 * browser-custom-element.mjs), and a window that fails to ask counts as one
 * that may close. A page that's asked since its tab is to close looks the same
 * from here.
 *
 * @returns {{goes: Promise<true>, isUnderWay: () => boolean, stop: () => void}}
 *   `goes`: Zen quits by it. Rejected once it's called off.
 */
function otherQuit() {
  const { promise: goes, resolve } = Promise.withResolvers();
  // The click can be over before that quit is.
  goes.catch(() => {});
  let followed = false;
  const follow = (request, how) => {
    if (!followed) {
      followed = true;
      resolve(quitGoes(request, how));
    }
  };
  const isUnderWay = () => {
    if (pageAsked()) {
      follow(null);
    }
    return followed;
  };
  // The tabs first: when asking them fails, no observer is left behind.
  isUnderWay();
  let observer = { observe: (request, _topic, how) => follow(request, how) };
  Services.obs.addObserver(observer, QUIT_REQUESTED);
  const stop = () => {
    if (observer) {
      Services.obs.removeObserver(observer, QUIT_REQUESTED);
      observer = null;
    }
  };
  return { goes, isUnderWay, stop };
}

/**
 * Follows a quit from its request to its end. Zen asks the user up to three
 * things in between: "Quit Zen?", over a window, at the quit key; about
 * downloads in progress, in a window of their own; and last whatever each page
 * asks before it's left, one page after another. A no to one of the first two
 * is noted in the request itself. Nothing tells of a page's "Stay".
 *
 * Between one question and the next, and before the quit, Zen can do other
 * things, and this looks then too. So one look that finds nothing asked and no
 * quit says little: it takes a number of them in a row. Once a page has been
 * asked, fewer will do. Only the next page or the quit can follow then, while
 * the window about downloads can be on its way for longer. A dialog that's up
 * starts the count anew, whatever it's about: opened after the page's question,
 * it holds the quit back until it's closed.
 *
 * @param {object|null} request  the notice's subject; null for a quit that a page is being asked about already
 * @param {string} [how]  the notice's data: "restart" when Zen starts again by itself
 * @returns {Promise<true>} once Zen quits. Throws when the quit is called off,
 *   and for a restart, which nobody quits Zen for.
 */
async function quitGoes(request, how) {
  if (how === "restart") {
    throw new Error("Zen was asked to start again");
  }
  let paged = false;
  let quietSince = now();
  let quietLooks = 0;
  while (!Services.startup.attemptingQuit) {
    const page = pageAsked();
    paged ||= page;
    if (page || dialogUp()) {
      quietSince = now();
      quietLooks = 0;
    } else {
      quietLooks++;
    }
    if ((paged && quietLooks >= STAYED_LOOKS) || (request instanceof Ci.nsISupportsPRBool && request.data)) {
      throw new Error("the user called their own quit off");
    }
    if (quietLooks >= NOTHING_FOLLOWS_LOOKS && now() - quietSince > NOTHING_FOLLOWS_MS) {
      throw new Error("Zen was asked to quit, and nothing came of it");
    }
    await new Promise(next => setTimeout(next, 50));
  }
  return true;
}

/** Whether Zen asks the user something over one of its windows, or in a window of its own. */
function dialogUp() {
  return [...Services.wm.getEnumerator(null)].some(win => win.gDialogBox?.isOpen || win.document.documentElement?.id === "commonDialogWindow");
}

/** Whether a page in any window is being asked whether it may go. */
function pageAsked() {
  let asked = false;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    for (const browser of win.gBrowser?.browsers ?? []) {
      // One that isn't loaded yet has no page to ask.
      if (browser.isConnected) {
        browser.getInPermitUnload(is => (asked ||= is));
      }
    }
  }
  return asked;
}

/** The JSON at path, or null if it's missing or unreadable. */
async function readJSON(path) {
  try {
    return await IOUtils.readJSON(path);
  } catch {
    return null;
  }
}

/** The one prompt (update.offer's, update.withdraw's and the check's), made at the first import. */
export const updatePrompt = new UpdatePrompt();
