// An agent's clicks on links open in its task, never in the user's view
// (the input layer; I1).
//
// A click on a link with modifiers held opens it somewhere else. Firefox's
// ClickHandler opens a tab for Ctrl (Cmd on the Mac) and a window for
// Shift, and openLinkIn raises its window first, even for a tab in the
// background. Zen's own handler opens, as its prefs say, a Glance over the
// window's selected tab, a split view that selects a new tab, or a little
// window (1.25b: Shift, Alt, Ctrl+Alt); 1.24.x has the Glance alone, on
// Alt. From a tab the agent drives, each of those reached the user: their
// view changed, a new window took their keyboard, or Zen came in front of
// the app they were in.
//
// So from a tab the agent drives, a message that would open a link opens it
// as a new page of the task instead, in the background, as the agent's
// middle click does (openLinksInTask). The actors' other messages are
// dropped: Zen's Escape, which closes the Glance open in that window, its
// click records, and any name LINK_ACTORS doesn't list, so a message a
// later Zen adds is dropped rather than let through. A plain click on a
// link, which opens nothing here, goes on to Firefox's. While the user
// holds the tab, their own clicks do what they do in their own tabs. Each
// guard wraps a parent actor's receiveMessage, so every frame and process
// is covered. tests/input/links.test.mjs pins the actors' classes and
// message names, so a Zen that moves them fails there first.

import { log } from "chrome://userscripts/content/zenius/modules/util.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserUtils: "resource://gre/modules/BrowserUtils.sys.mjs",
  checkAgentLoad: "chrome://userscripts/content/zenius/observe/webcontent.sys.mjs",
  E10SUtils: "resource://gre/modules/E10SUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  URILoadingHelper: "resource:///modules/URILoadingHelper.sys.mjs",
});

// openLinkIn's referrer for a link that has none.
const ReferrerInfo = Components.Constructor("@mozilla.org/referrer-info;1", "nsIReferrerInfo", "init");

const PATCHED = Symbol("zenius.links");

/**
 * The parent actors whose messages open links, and what each message does
 * from a tab the agent drives: "open" opens message.data.url as a page of
 * the task; "click", Firefox's Content:Click, opens its link as a page of
 * the task unless the click opens nothing; "drop" goes nowhere. A name not
 * listed is dropped. Exported for tests/input/links.test.mjs.
 */
export const LINK_ACTORS = Object.freeze({
  // Zen 1.25b: a Glance, a split view and a little window, each on the
  // modifiers its pref names (zen.glance.activation-modifiers and the like).
  ZenContentHandler: {
    parentModule: "resource:///actors/ZenContentHandlerParent.sys.mjs",
    parentClass: "ZenContentHandlerParent",
    childModule: "resource:///actors/ZenContentHandlerChild.sys.mjs",
    messages: {
      "ZenContentHandler:OpenGlance": "open",
      "ZenContentHandler:OpenSplit": "open",
      "ZenContentHandler:OpenLittleWindow": "open",
      "ZenContentHandler:CloseGlance": "drop",
      "ZenContentHandler:RecordLinkClickData": "drop",
    },
  },
  // Zen 1.24.x: the Glance alone, on Alt.
  ZenGlance: {
    parentModule: "resource:///actors/ZenGlanceParent.sys.mjs",
    parentClass: "ZenGlanceParent",
    childModule: "resource:///actors/ZenGlanceChild.sys.mjs",
    messages: {
      "ZenGlance:OpenGlance": "open",
      "ZenGlance:CloseGlance": "drop",
      "ZenGlance:RecordLinkClickData": "drop",
    },
  },
  // Firefox's, for every click on a link, a plain one included.
  ClickHandler: {
    parentModule: "resource:///actors/ClickHandlerParent.sys.mjs",
    parentClass: "ClickHandlerParent",
    childModule: "resource:///actors/ClickHandlerChild.sys.mjs",
    messages: { "Content:Click": "click" },
  },
});

/** @type {{isAgentDriven: (browser: Element) => boolean} | null} */
let host = null;

const stats = {
  /** The actors LINK_ACTORS names that this build has, each guarded. */
  guarded: [],
  /** The ones looked for that it hasn't. */
  absent: [],
  /** Links opened as task pages, and ones page.goto couldn't load. */
  opened: 0,
  refused: 0,
  /** Messages dropped, by name. */
  dropped: {},
};

/**
 * Open links as new pages of the task the browser's tab is in, in the
 * background, with what Firefox's ClickHandlerParent gives a user's click
 * (the document's principals, the link's referrer and policy container;
 * Zen's messages carry neither, so those links send no referrer). Its
 * openerBrowser makes the wrapped addTab adopt each tab into the task as a
 * popup, so the click's receipt lists it, as Ego's does (receipt.popups).
 * Only what page.goto may load opens: never a mail client or a local file.
 *
 * It does what openLinkIn does for a tab, but for one thing: openLinkIn
 * raises its window first (w.focus(), even for a background tab), which
 * brings Zen in front of the app the user is in (I1). So the same window,
 * the same principals and the same addTab, and no focus.
 *
 * @param {Element} browser  the tab's <browser>
 * @param {WindowGlobalParent|null} wgp  the clicked document's; the tab's if null
 * @param {{href: string, referrerInfo?: string, policyContainer?: string|null}[]} links
 * @returns {number} how many opened
 */
export function openLinksInTask(browser, wgp, links) {
  wgp ??= browser.browsingContext?.currentWindowGlobal;
  const from = browser.ownerDocument?.defaultView;
  // openLinkIn's window for a tab: this one, unless it's a popup window.
  const win = from && lazy.URILoadingHelper.getTargetWindow(from, { skipPopups: true, skipTaskbarTabs: true });
  if (!wgp || !win?.gBrowser) {
    return 0;
  }
  const principal = wgp.documentPrincipal;
  const userContextId = principal?.originAttributes?.userContextId || undefined;
  // openLinkIn's updatePrincipals: the target window's private browsing and
  // container for a content principal.
  const withOA = p =>
    p?.isContentPrincipal
      ? Services.scriptSecurityManager.principalWithOA(p, {
          userContextId,
          privateBrowsingId: lazy.PrivateBrowsingUtils.isWindowPrivate(win) ? 1 : 0,
          firstPartyDomain: p.originAttributes.firstPartyDomain,
        })
      : p;
  let opened = 0;
  for (const link of links) {
    try {
      lazy.checkAgentLoad(Services.io.newURI(link.href), "page.click");
    } catch {
      continue;
    }
    win.gBrowser.addTab(link.href, {
      referrerInfo: lazy.E10SUtils.deserializeReferrerInfo(link.referrerInfo) ?? new ReferrerInfo(Ci.nsIReferrerInfo.EMPTY, true, null),
      charset: browser.characterSet,
      // Never the user's view: the tab joins the task's Space, unselected.
      inBackground: true,
      userContextId,
      originPrincipal: withOA(principal),
      originStoragePrincipal: withOA(wgp.documentStoragePrincipal),
      triggeringPrincipal: withOA(principal),
      allowInheritPrincipal: true,
      triggeringRemoteType: wgp.domProcess?.remoteType,
      policyContainer: link.policyContainer ? lazy.E10SUtils.deserializePolicyContainer(link.policyContainer) : null,
      focusUrlBar: false,
      openerBrowser: browser,
      hasValidUserGestureActivation: true,
    });
    opened++;
  }
  return opened;
}

/** Open one link of a message as a task page; false if none opened. */
function openFrom(actor, browser, link) {
  let wgp = null;
  try {
    wgp = actor.manager;
  } catch {}
  const opened = openLinksInTask(browser, wgp, [link]) > 0;
  opened ? stats.opened++ : stats.refused++;
  return opened;
}

/**
 * What a message from a guarded actor does: Firefox's or Zen's own handling
 * unless the agent drives the tab, else as LINK_ACTORS says. A tab the check
 * fails for counts as the agent's: its link opens in the background, or not
 * at all, rather than in the user's view.
 */
function guard(table, actor, msg, original) {
  let browser = null;
  try {
    browser = actor.browsingContext?.top?.embedderElement ?? null;
    if (browser && !host.isAgentDriven(browser)) {
      return original(msg);
    }
  } catch (e) {
    log("links: checking a tab failed, so it counts as the agent's:", e.message);
  }
  const name = String(msg?.name);
  const kind = Object.hasOwn(table.messages, name) ? table.messages[name] : "drop";
  const data = msg?.data ?? {};
  if (kind === "click" && typeof data.href === "string" && data.href) {
    // A plain click: the page follows its link itself, and Firefox's only
    // notes the visit for history.
    if (lazy.BrowserUtils.whereToOpenLink(data) === "current") {
      return original(msg);
    }
    if (browser) {
      openFrom(actor, browser, { href: data.href, referrerInfo: data.referrerInfo, policyContainer: data.policyContainer });
      return undefined;
    }
  } else if (kind === "open" && typeof data.url === "string" && data.url && browser) {
    openFrom(actor, browser, { href: data.url });
    return undefined;
  }
  stats.dropped[name] = (stats.dropped[name] ?? 0) + 1;
  log(`links: dropped ${name} from a tab the agent drives`);
  return undefined;
}

function wrap(Class, guardOf) {
  const proto = Class.prototype;
  if (Object.hasOwn(proto, PATCHED)) {
    return;
  }
  const original = proto.receiveMessage;
  proto.receiveMessage = function (msg) {
    return guardOf(this, msg, m => original.call(this, m));
  };
  proto[PATCHED] = true;
}

/**
 * Install once per parent process, with the first connection. Until a tab
 * is the agent's, each message costs a lookup.
 *
 * @param {{isAgentDriven: (browser: Element) => boolean}} h
 */
export function installLinkGuards(h) {
  host = h;
  for (const [name, table] of Object.entries(LINK_ACTORS)) {
    // A Zen has one of its two handlers, the newer listed first. Once one
    // is in, the other isn't looked for: a missing module logs a line.
    if (name.startsWith("Zen") && stats.guarded.some(n => n.startsWith("Zen"))) {
      continue;
    }
    let Class = null;
    try {
      Class = ChromeUtils.importESModule(table.parentModule)[table.parentClass];
    } catch {}
    if (typeof Class?.prototype?.receiveMessage !== "function") {
      stats.absent.push(name);
      continue;
    }
    wrap(Class, (actor, msg, original) => guard(table, actor, msg, original));
    stats.guarded.push(name);
  }
  if (!stats.guarded.some(name => name.startsWith("Zen"))) {
    // A Zen whose link handler moved: its messages go by unguarded until
    // LINK_ACTORS knows it (tests/input/links.test.mjs fails first).
    console.error(`[zenius] links: this Zen has no link handler zenius knows (${stats.absent.join(", ")} absent)`);
  }
  log(`links: guarded ${stats.guarded.join(", ") || "nothing"}${stats.absent.length ? `; looked for and not in this build: ${stats.absent.join(", ")}` : ""}`);
}

/** For tests: which actors are guarded, and what the guards did. */
export function linkGuardStats() {
  return JSON.parse(JSON.stringify(stats));
}

/**
 * For browser.health, so zenius doctor can warn: null until the guards are
 * installed (with the input layer, at the first connection), then the
 * actors they guard, Zen's link handler among them (null in a Zen whose
 * handler isn't one LINK_ACTORS knows) and whether Firefox's is. Without
 * one, an agent's click with a modifier held opens what that handler opens,
 * in the user's view.
 */
export function linkGuardsReport() {
  if (!host) {
    return null;
  }
  return {
    guarded: [...stats.guarded],
    zenHandler: stats.guarded.find(name => name.startsWith("Zen")) ?? null,
    clickHandler: stats.guarded.includes("ClickHandler"),
  };
}
