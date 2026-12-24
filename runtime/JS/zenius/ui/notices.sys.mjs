// Notices in an agent tab: the takeover prompt, "You're in control", the
// agent's handoff and permission messages. One design: a compact floating
// pill with a status dot, a short title, muted detail (which can count down)
// and up to two buttons.
//
// The pill is drawn in chrome, in a layer inside the tab's .browserStack
// like the agent cursor. So the page can't see it, content screenshots
// don't include it, and it shows only while its tab is on screen: a notice
// can wait in a hidden agent tab without ever appearing over the user's
// Space (I1). Showing one never moves focus.
//
// A pill floats over the page, at the bottom center. A hold pill (the
// `movable` option: the agent's hand-off, the user's Take over) stays up
// while the user acts on the page, which keeps its whole height, so the
// user can drag it off whatever it covers, such as a dialog's Save (issue
// #14). It drags from anywhere on it but its
// controls, and arrow keys move it while one of those has the keyboard's
// focus (watchDrag). It stays 8 px inside the content area, and comes back
// in when that shrinks. Every hold opens at the bottom center: a move lasts
// while that pill shows, and nothing is remembered. Only the user moves it:
// it's chrome, which pages and the agent's input (synthesized in the page's
// own process) never reach, and the press of a drag presses nothing,
// wherever it starts or ends.
//
// Keyboard and screen readers: a pill is a group named by its text, which a
// screen reader reads as the user Tabs to its buttons (Tab from the page,
// Shift+Tab from the address bar). It isn't a live region: zenius announces
// the moments that need the user itself (ZeniusUI's #announce). A pill that
// goes while it holds the user's focus hands it back to where it came from.
//
// Firefox's notification bar isn't used: its buttons ignore the first click
// after the window gains focus (notificationbox.js restarts its click-jacking
// delay on every window focus), so a user coming back from another window
// had to click "Hand back" (now "Resume agent") twice.

import { ensureStyles } from "chrome://userscripts/content/zenius/ui/styles.sys.mjs";
import { isTabVisible } from "chrome://userscripts/content/zenius/ui/visibility.sys.mjs";
import { isOneIsolate, partsText } from "chrome://userscripts/content/zenius/ui/text.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  setInterval: "resource://gre/modules/Timer.sys.mjs",
  clearInterval: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";
/**
 * Clicks this soon after a pill appears are ignored: the second click of a
 * double click on "Take over" mustn't land on the "Resume agent" that replaces
 * it. Unlike Firefox's delay, it doesn't restart when the window gains focus.
 */
const ARM_MS = 400;
/**
 * While the user is on one of a pill's buttons, its description (the
 * pill's text) changes at most this often: a screen reader may read each
 * change of the focused button's description, every second of a countdown.
 */
const DESC_FOCUSED_MS = 30_000;
/** A moved pill's margin from its content area's edges. */
const EDGE = 8;
/** How far a press on a movable pill moves before it's a drag: one that stays put is a click. */
const DRAG_SLOP = 3;
/** How far an arrow key moves a movable pill whose control has the keyboard's focus; with Shift, four times that. */
const KEY_STEP = 16;
/** Arrow keys, as the steps they move a movable pill. */
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** A movable pill's controls: a press on one works as before and never starts a drag. */
const CONTROLS = ".zenius-card-button, .zenius-card-toggle, .zenius-card-more";

/**
 * A note's words: text, or text with the names of buttons in it
 * (text.sys.mjs's labelParts), each set like a button's label.
 *
 * @typedef {string|Array<string|{label: string}>} NoticeText
 */

/**
 * @typedef {object} NoticeButton
 * @property {string} label
 * @property {boolean} [primary]  the filled button
 * @property {() => void} onClick  the notice closes after it runs, unless
 *   the button `stays`
 * @property {boolean} [stays]  the notice stays after a click
 * @property {"close"} [icon]  drawn as a ✕, the label its name
 *
 * @typedef {object} NoticeToggle
 * @property {string} label
 * @property {boolean} checked  as the caller knows it: the box shows this
 *   again once its onChange returns, so a change the caller refused
 *   doesn't stay ticked
 * @property {boolean} [fixed]  shown, but not the user's to change now:
 *   drawn dimmed
 * @property {string} [sign]  who set it, when that makes it theirs for
 *   good ("set by the agent"): the box keeps its full look, as it is, with
 *   this as a small sign after its label, and a click changes nothing. A
 *   dimmed box would read as off or unavailable, the opposite of what it
 *   says.
 * @property {(on: boolean, event: Event) => void} onChange  the user's own
 *   click or Space, once the pill has armed; the caller shows the pill
 *   again with what it made of it
 *
 * @typedef {object} NoticeOptions
 * @property {string} title  short, e.g. "Agent paused"
 * @property {string} [detail]  muted text; with `until`, "{s}" becomes the
 *   countdown's whole seconds left, and "{t}" its time left in minutes from
 *   a minute up ("10 min"), else in seconds. Without it the text shows as
 *   it is: a detail holding someone else's words stays inert
 * @property {boolean} [named]  the detail is the task's name as the user
 *   sees it, which no client may hear (noticeText's `name`)
 * @property {string} [site]  the site the user is on, after the detail and
 *   never cut (the hold cards: Zen's compact mode may hide the URL bar)
 * @property {number} [until]  epoch ms the countdown runs to
 * @property {"agent"|"user"|"attention"} [tone]  the dot's color
 * @property {NoticeText} [note]  a line under the title row, cut off at one
 *   line with a '?' that opens the rest
 * @property {NoticeText} [more]  more of the note, behind its '?' at any width
 * @property {NoticeText} [after]  zenius's own last line, under the note on
 *   a line of its own: shown whole, up to two lines, with the rest behind
 *   the '?' (the hold cards' line after Resume agent, which the user must
 *   read before the press that closes the pill)
 * @property {NoticeButton[]} [buttons]
 * @property {NoticeToggle} [toggle]  a checkbox in the buttons' row,
 *   drawn before them, reached after them
 * @property {boolean} [stacked]  the buttons go under the note, not beside
 *   the title: for a long title line. A card with a note and three buttons
 *   always does, since they don't fit beside a title in the pill's width.
 * @property {boolean|number} [movable]  the user can drag it off what it
 *   covers, and move it with the arrow keys from its controls (watchDrag):
 *   the hold pills, which stay up while the user acts on the page. Shown
 *   again with another value, it's another hold's, which opens where the
 *   layer puts it: a move lasts for one value
 */

/**
 * @typedef {object} Shown
 * @property {Element} el
 * @property {NoticeOptions} opts
 * @property {string} key  renderKey(opts) as last shown
 * @property {number} shownAt
 * @property {number} timer  countdown interval
 * @property {Element|null} [focusFrom]  where the user's focus was before it
 *   came to the pill
 * @property {Element} [desc]  the buttons' description: the pill's text
 * @property {string} [label]  the pill's text now, which `desc` may lag
 *   while the user is on a button
 * @property {number} [descAt]  when `desc` last changed
 * @property {ResizeObserver|null} [noteWatch]  tells whether the note or
 *   the line after it is cut off (watchNote)
 * @property {ResizeObserver|null} [siteWatch]  picks where the site and the
 *   buttons go (watchSite)
 * @property {{x: number, y: number}|null} [at]  where the user moved a
 *   movable pill: its top left in its layer's px, as it showed then; null
 *   while it sits where the layer puts it (place)
 * @property {{x: number, y: number}|null} [spot]  where it shows now: `at`,
 *   kept inside the layer as the layer is now
 * @property {{id: number, x: number, y: number, from: {x: number, y: number}, moved: boolean}|null} [drag]
 *   the user's press on it, which turns into a drag once it moves
 * @property {boolean} [dragEnded]  a drag just ended: the click its release
 *   makes presses nothing
 * @property {boolean|number|undefined} [movableAs]  the `movable` that `at`
 *   is for
 */

/** @type {WeakMap<Element, Map<string, Shown>>} keyed by tab */
const shown = new WeakMap();
/** @type {WeakMap<Element, Shown>} keyed by pill */
const entries = new WeakMap();
/** @type {WeakMap<Element, ResizeObserver>} keyed by layer: keeps its moved pills inside it (watchLayer) */
const layerWatches = new WeakMap();
/** For each pill's id, unique across windows: its buttons' description is under it. */
let cardSeq = 0;

/**
 * Show a notice of type `value` in `tab`, or update the one already there
 * in place. Notices survive navigations; remove them with removeNotice.
 *
 * @param {Element} tab
 * @param {string} value  notice type, one per tab (e.g. "zenius-takeover")
 * @param {NoticeOptions} opts
 * @returns {Element|null} the pill
 */
export function showNotice(tab, value, opts) {
  const browser = tab?.linkedBrowser;
  const stack = browser?.parentElement;
  if (!stack || tab.closing) {
    return null;
  }
  let notices = shown.get(tab);
  if (!notices) {
    notices = new Map();
    shown.set(tab, notices);
  }
  const existing = notices.get(value);
  if (existing?.el.isConnected && existing.el.closest(".browserStack") === stack) {
    existing.opts = opts;
    // An update that changes nothing shown leaves the pill be: a refill
    // replaces its buttons, and would lose a press under way (the handed
    // page asks again at each of its frames' loads). The buttons call the
    // latest opts' handlers.
    const key = renderKey(opts);
    if (existing.key !== key) {
      existing.key = key;
      fill(existing, tab, value);
      // One that stopped being movable goes back where the layer puts it.
      place(existing);
    }
    return existing.el;
  }
  if (existing) {
    drop(existing);
  }
  const win = stack.ownerDocument.defaultView;
  ensureStyles(win);
  const layer = layerFor(stack);
  const el = stack.ownerDocument.createElementNS(XHTML_NS, "div");
  el.className = "zenius-card";
  el.id = `zenius-card-${++cardSeq}`;
  el.setAttribute("role", "group");
  el.dataset.value = value;
  /** @type {Shown} */
  const entry = { el, opts, key: renderKey(opts), shownAt: Date.now(), timer: 0, focusFrom: null, at: null, spot: null, drag: null, dragEnded: false };
  entries.set(el, entry);
  el.addEventListener("focusin", event => {
    const from = event.relatedTarget;
    if (from && !el.contains(from)) {
      entry.focusFrom = from;
    }
  });
  el.addEventListener("focusout", event => {
    // Only a move to somewhere else: the window losing focus, or a button
    // replaced under the focus, keeps the way back.
    const to = event.relatedTarget;
    if (to?.isConnected && !el.contains(to)) {
      entry.focusFrom = null;
    }
    // The description catches up once the user has left the buttons.
    if (!el.contains(to) && entry.desc && entry.desc.textContent !== entry.label) {
      entry.desc.textContent = entry.label;
      entry.descAt = Date.now();
    }
  });
  watchDrag(entry);
  notices.set(value, entry);
  fill(entry, tab, value);
  layer.append(el);
  // A new pill under a moved one moves where the layer puts that one.
  watchLayer(el);
  return el;
}

/**
 * @param {Element} tab
 * @param {string} value
 * @param {{refocus?: boolean}} [options]  refocus: false leaves the focus
 *   alone, for a pill that moves to another window's copy of its tab
 */
export function removeNotice(tab, value, { refocus = true } = {}) {
  const notices = shown.get(tab);
  const entry = notices?.get(value);
  if (!entry) {
    return;
  }
  notices.delete(value);
  const hadFocus = entry.el.contains(entry.el.ownerDocument.activeElement);
  drop(entry);
  if (hadFocus && refocus) {
    returnFocus(tab, entry.focusFrom);
  }
}

/**
 * Show `from`'s notice `value` on `to` instead, as it is: window sync moved
 * the tab's page to its copy `to` in another window. Its buttons must not
 * act on `from` itself. The focus stays where it is, and the pill arms
 * again there, as a new one would.
 *
 * @param {Element} from
 * @param {Element} to
 * @param {string} value
 * @returns {boolean} whether there was one to move
 */
export function moveNotice(from, to, value) {
  const entry = from === to ? null : shown.get(from)?.get(value);
  if (!entry) {
    return false;
  }
  removeNotice(from, value, { refocus: false });
  return !!showNotice(to, value, entry.opts);
}

/**
 * The user's focus was on a pill that went: they pressed one of its buttons,
 * or it was answered elsewhere or timed out under them. Hand the focus back
 * to where it came from (the page, the address bar), else to the page of the
 * tab, if it's still on screen, rather than leave it on nothing. Only a
 * focus the user put on the pill moves.
 *
 * @param {Element} tab
 * @param {Element|null} from
 */
function returnFocus(tab, from) {
  if (from?.isConnected && from.ownerDocument === tab.ownerDocument) {
    from.focus();
    return;
  }
  if (tab.isConnected && !tab.closing && isTabVisible(tab)) {
    tab.linkedBrowser.focus();
  }
}

/**
 * The notice's text as shown, or null: its title and its detail, which the
 * card sets apart, then the site as the card writes it ("Agent paused ·
 * resumes in 8 s", "Agent needs you · <task> on <site>").
 *
 * @param {Element} tab
 * @param {string} value
 * @param {string} [name]  for a client: the task's own name, which goes
 *   where the card has the one the user sees (`named`)
 */
export function noticeText(tab, value, name) {
  const entry = shown.get(tab)?.get(value);
  if (!entry?.el.isConnected) {
    return null;
  }
  const { opts } = entry;
  const detail = opts.named && name !== undefined ? name : detailText(opts);
  const text = [opts.title, detail].filter(Boolean).join(" · ");
  return opts.site ? `${text} on ${opts.site}` : text;
}

/**
 * The pill element, for tests and screenshots.
 *
 * @param {Element} tab
 * @param {string} value
 */
export function noticeElement(tab, value) {
  const el = shown.get(tab)?.get(value)?.el;
  return el?.isConnected ? el : null;
}

/** @param {Element} stack */
function layerFor(stack) {
  let layer = stack.querySelector(":scope > .zenius-card-layer");
  if (!layer) {
    layer = stack.ownerDocument.createElementNS(XHTML_NS, "div");
    layer.className = "zenius-card-layer";
    stack.append(layer);
  }
  return layer;
}

/**
 * Render `entry.opts` into its pill, reusing the pill so an update (a new
 * countdown, the typed state) doesn't replay the entrance.
 *
 * @param {Shown} entry
 * @param {Element} tab
 * @param {string} value
 */
function fill(entry, tab, value) {
  const { el, opts } = entry;
  const doc = el.ownerDocument;
  el.setAttribute("tone", opts.tone ?? "agent");
  const parts = [];
  const dot = doc.createElementNS(XHTML_NS, "span");
  dot.className = "zenius-card-dot";
  const title = doc.createElementNS(XHTML_NS, "span");
  title.className = "zenius-card-title";
  title.textContent = opts.title;
  parts.push(dot, title);
  const detail = doc.createElementNS(XHTML_NS, "span");
  detail.className = "zenius-card-detail";
  detail.textContent = detailText(opts);
  // One text alone (a state text, a host) takes its own direction, so a
  // clipped right-to-left one keeps its start. A line with zenius's words in
  // it ("<name>, closes when you leave this tab") stays left to right.
  if (isOneIsolate(detail.textContent)) {
    detail.dir = "auto";
  }
  parts.push(detail);
  // The site the user is on: after the detail, which gives way first.
  if (opts.site) {
    const site = doc.createElementNS(XHTML_NS, "span");
    site.className = "zenius-card-site";
    site.textContent = opts.site;
    parts.push(site);
  }
  el.toggleAttribute("has-site", !!opts.site);
  // One line of small text under the title row, cut off with a '?' that
  // opens the rest. `more` waits behind the '?' at any width. `after` goes
  // under it, whole up to two lines (zenius-ux.css), so a long source can't
  // grow the pill past that.
  let note = null;
  let after = null;
  if (opts.note || opts.after) {
    const row = doc.createElementNS(XHTML_NS, "span");
    row.className = "zenius-card-noterow";
    // The note's line, its '?' after it; with no note, the line after Resume
    // agent takes its place.
    const line = doc.createElementNS(XHTML_NS, "span");
    line.className = "zenius-card-noteline";
    if (opts.note) {
      note = doc.createElementNS(XHTML_NS, "span");
      note.className = "zenius-card-note";
      note.append(...noteNodes(doc, opts.note));
      if (opts.more) {
        const more = doc.createElementNS(XHTML_NS, "span");
        more.className = "zenius-card-note-more";
        more.append(...noteNodes(doc, opts.more));
        note.append(" ", more);
      }
    }
    if (opts.after) {
      after = doc.createElementNS(XHTML_NS, "span");
      after.className = "zenius-card-after";
      after.append(...noteNodes(doc, opts.after));
    }
    line.append(note ?? after, moreIcon(el));
    row.append(line);
    if (note && after) {
      row.append(after);
    }
    parts.push(row);
    el.setAttribute("has-note", "true");
  } else {
    el.removeAttribute("has-note");
  }
  el.toggleAttribute("has-more", !!opts.note && !!opts.more);
  const buttons = opts.buttons ?? [];
  if (buttons.length || opts.toggle) {
    const box = doc.createElementNS(XHTML_NS, "span");
    box.className = "zenius-card-buttons";
    for (const [i, b] of buttons.entries()) {
      const button = doc.createElementNS(XHTML_NS, "button");
      button.className = "zenius-card-button";
      if (b.icon === "close") {
        // A ✕, drawn: its label stays its name, for a screen reader and
        // Voice Control, out of sight.
        const label = doc.createElementNS(XHTML_NS, "span");
        label.className = "zenius-card-button-label";
        label.textContent = b.label;
        button.setAttribute("icon", "close");
        button.append(closeIcon(doc), label);
      } else {
        button.textContent = b.label;
      }
      // VoiceOver reads a focused button's own name, not its group's. So
      // the pill's text, countdown included, is each button's description,
      // which VoiceOver reads after the button. The button keeps its short
      // name, for Voice Control.
      button.setAttribute("aria-describedby", `${el.id}-desc`);
      if (b.primary) {
        button.setAttribute("primary", "true");
      }
      button.addEventListener("click", event => {
        if (Date.now() - entry.shownAt < ARM_MS) {
          return;
        }
        // The same button in the latest opts, which an unchanged update
        // brought without a refill.
        const now = entry.opts.buttons?.[i] ?? b;
        try {
          // The click itself, for an action only the user's own click may
          // take (Add to allowlist).
          now.onClick(event);
        } catch (e) {
          console.error("[zenius] notice button failed", e);
        }
        if (!now.stays && shown.get(tab)?.get(value) === entry) {
          removeNotice(tab, value);
        }
      });
      box.append(button);
    }
    // After the buttons, so the keyboard's first stop is the main one,
    // though it's drawn before them (zenius-ux.css).
    if (opts.toggle) {
      box.append(toggleFor(entry, opts.toggle));
    }
    parts.push(box);
  }
  // The description: a hidden copy of the pill's name, which a screen
  // reader reads from it all the same. Its own element, so it can lag the
  // name while the user is on a button (DESC_FOCUSED_MS).
  const desc = doc.createElementNS(XHTML_NS, "span");
  desc.className = "zenius-card-desc";
  desc.id = `${el.id}-desc`;
  desc.hidden = true;
  desc.style.display = "none";
  parts.push(desc);
  el.toggleAttribute("stacked", !!(opts.note || opts.after) && (buttons.length > 0 || !!opts.toggle) && (!!opts.stacked || buttons.length >= 3));
  el.toggleAttribute("movable", !!opts.movable);
  if (opts.movable !== entry.movableAs) {
    // Another hold's pill now, or a permission hold's, which doesn't move:
    // where the layer puts pills, with no drag under way (place).
    entry.movableAs = opts.movable;
    entry.at = null;
    entry.drag = null;
    el.removeAttribute("dragging");
  }
  // An update keeps the user's focus on the button it was on, or on the
  // pill's first one. One on the toggle stays there: a Space that ticks it
  // shows the pill again, and the next Space must not land on a button. A
  // toggle that became fixed can't hold it, so it goes back where it came
  // from, never to a button.
  const active = el.contains(doc.activeElement) ? doc.activeElement : null;
  const onToggle = !!active?.closest(".zenius-card-toggle");
  const focused = active ? active.textContent : null;
  el.replaceChildren(...parts);
  if (active) {
    const box = el.querySelector(".zenius-card-toggle > input:not(:disabled)");
    const again = [...el.querySelectorAll("button")];
    const to = onToggle ? box : (again.find(b => b.textContent === focused) ?? again[0] ?? box);
    if (to) {
      to.focus();
    } else {
      returnFocus(tab, entry.focusFrom);
    }
  }
  entry.label = labelFor(opts, detail.textContent);
  el.setAttribute("aria-label", entry.label);
  desc.textContent = entry.label;
  entry.desc = desc;
  entry.descAt = Date.now();
  watchNote(entry, note, after);
  watchSite(entry);

  lazy.clearInterval(entry.timer);
  entry.timer = 0;
  if (opts.until && /\{[st]\}/.test(opts.detail ?? "")) {
    entry.timer = lazy.setInterval(() => {
      if (!el.isConnected) {
        lazy.clearInterval(entry.timer);
        return;
      }
      const next = detailText(opts);
      if (next !== detail.textContent) {
        detail.textContent = next;
        // A screen reader names the pill by what it shows now, not the
        // countdown it started with.
        entry.label = labelFor(opts, next);
        el.setAttribute("aria-label", entry.label);
        // Its buttons' description follows, but not every second under the
        // user's focus.
        const now = Date.now();
        if (!el.contains(doc.activeElement) || now - entry.descAt >= DESC_FOCUSED_MS) {
          desc.textContent = entry.label;
          entry.descAt = now;
        }
      }
    }, 250);
  }
}

/**
 * The pill's checkbox, drawn before its buttons. Only the user's own click or
 * Space, once the pill has armed, reaches onChange: the pill is chrome,
 * which the agent's input never reaches, and a click meant for the page
 * that lands on a pill just shown stays unticked.
 *
 * @param {Shown} entry
 * @param {NoticeToggle} toggle
 */
function toggleFor(entry, toggle) {
  const doc = entry.el.ownerDocument;
  const label = doc.createElementNS(XHTML_NS, "label");
  label.className = "zenius-card-toggle";
  const input = doc.createElementNS(XHTML_NS, "input");
  input.type = "checkbox";
  input.checked = !!toggle.checked;
  input.disabled = !!toggle.fixed && !toggle.sign;
  if (toggle.sign) {
    label.setAttribute("signed", "");
  }
  // Read after the box's own name, as the buttons' is.
  input.setAttribute("aria-describedby", `${entry.el.id}-desc`);
  input.addEventListener("click", event => {
    // The latest opts' toggle, which an unchanged update brought without
    // a refill.
    const now = entry.opts.toggle ?? toggle;
    if (!event.isTrusted || Date.now() - entry.shownAt < ARM_MS || now.sign) {
      event.preventDefault();
      return;
    }
    try {
      now.onChange(input.checked, event);
    } catch (e) {
      console.error("[zenius] notice toggle failed", e);
    }
    // What the caller made of it: a refill replaced this box, else it shows
    // the caller's state again, a refusal's included.
    if (input.isConnected) {
      input.checked = !!(entry.opts.toggle ?? now).checked;
    }
  });
  const text = doc.createElementNS(XHTML_NS, "span");
  text.className = "zenius-card-toggle-label";
  text.textContent = toggle.label;
  label.append(input, text);
  if (toggle.sign) {
    const sign = doc.createElementNS(XHTML_NS, "span");
    sign.className = "zenius-card-toggle-sign";
    sign.textContent = toggle.sign;
    label.append(sign);
  }
  return label;
}

/** A ✕ for a close button, centred in its 14 px box. */
function closeIcon(doc) {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("aria-hidden", "true");
  const cross = doc.createElementNS(SVG_NS, "path");
  cross.setAttribute("d", "M3.5 3.5l7 7M10.5 3.5l-7 7");
  cross.setAttribute("class", "zenius-card-close-mark");
  svg.append(cross);
  return svg;
}

/**
 * The '?' at the end of a note cut off at its line: a click opens the
 * rest, and another closes it. An icon drawn centred in its 14 px circle:
 * a text glyph sits off-centre at that size.
 *
 * It's for the pointer alone, so it's hidden from a screen reader and out
 * of the tab order: a screen reader reads the whole note in the pill's
 * name and in each button's description, and the note opens whenever the
 * keyboard's focus is in the pill (CSS :has(:focus-visible); a mouse press
 * on a button focuses it too, and a pill that reflowed under the pointer
 * would lose the click). The main button stays the first stop.
 *
 * @param {Element} el  the pill
 */
function moreIcon(el) {
  const doc = el.ownerDocument;
  const more = doc.createElementNS(XHTML_NS, "span");
  more.className = "zenius-card-more";
  more.setAttribute("aria-hidden", "true");
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  // A question mark whose ink box is centred on (7, 7): the hook's bowl
  // (r 1.75 about 7, 5.22) and its 1.5 stroke reach up to y 2.72, the dot
  // down to 11.25, and x runs 4.5 to 9.5.
  const hook = doc.createElementNS(SVG_NS, "path");
  hook.setAttribute("d", "M5.25 5.25a1.75 1.75 0 1 1 2.6 1.5c-.55.3-.85.7-.85 1.3");
  hook.setAttribute("class", "zenius-card-more-hook");
  const dot = doc.createElementNS(SVG_NS, "circle");
  dot.setAttribute("cx", "7");
  dot.setAttribute("cy", "10.4");
  dot.setAttribute("r", ".85");
  dot.setAttribute("class", "zenius-card-more-dot");
  svg.append(hook, dot);
  more.append(svg);
  more.addEventListener("click", () => el.toggleAttribute("note-open"));
  return more;
}

/**
 * Whether the note is cut off at its one line (note-cut), or the line after
 * it at its two (after-cut): either shows the '?'. Measured as the pill lays
 * out and whenever their boxes change size (a narrower window, a new text).
 * An open note, or one the focus opened, keeps the last answer, so its '?'
 * stays to close it.
 *
 * @param {Shown} entry
 * @param {Element|null} note
 * @param {Element|null} after
 */
function watchNote(entry, note, after) {
  entry.noteWatch?.disconnect();
  entry.noteWatch = null;
  const { el } = entry;
  if (!note) {
    el.removeAttribute("note-cut");
  }
  if (!after) {
    el.removeAttribute("after-cut");
  }
  if (!note && !after) {
    el.removeAttribute("note-open");
    return;
  }
  const measure = () => {
    if (!(note ?? after).isConnected || el.hasAttribute("note-open") || el.matches(":has(:focus-visible)")) {
      return;
    }
    if (note) {
      el.toggleAttribute("note-cut", note.scrollWidth > note.clientWidth + 1);
    }
    if (after) {
      el.toggleAttribute("after-cut", after.scrollHeight > after.clientHeight + 1);
    }
  };
  const win = el.ownerDocument.defaultView;
  if (win?.ResizeObserver) {
    entry.noteWatch = new win.ResizeObserver(measure);
    for (const box of [note, after]) {
      if (box) {
        entry.noteWatch.observe(box);
      }
    }
  }
  measure();
}

/** The buttons' margin and gap, and the pill's widest, as zenius-ux.css sets them. */
const BUTTONS_MARGIN = 6;
const BUTTONS_GAP = 4;
const CARD_MAX = 560;

/**
 * Whether the title row holds the site whole: the user always sees where
 * they are. When the buttons can't sit beside the title and the site (a
 * long registrable domain, a narrow page), they go under the note, or
 * under the title row with no note (site-stacked). When even the title
 * and the site can't share a row, the site takes a row of its own under
 * it, and wraps there (site-alone). Measured from the parts' own one-line
 * widths and the gaps every layout has, so the answer doesn't change with
 * the layout it picks, and can't flip back and forth.
 *
 * @param {Shown} entry
 */
function watchSite(entry) {
  entry.siteWatch?.disconnect();
  entry.siteWatch = null;
  const { el } = entry;
  const site = el.querySelector(":scope > .zenius-card-site");
  // Read the site's width on one line again, for its new text.
  el.removeAttribute("site-alone");
  if (!site) {
    el.removeAttribute("site-stacked");
    return;
  }
  const box = el.querySelector(":scope > .zenius-card-buttons");
  const win = el.ownerDocument.defaultView;
  let layer = null;
  let oneLine = 0;
  const px = value => parseFloat(value) || 0;
  // Layout widths: the pill's entrance moves it, never scales it.
  const width = node => node?.getBoundingClientRect().width ?? 0;
  const measure = () => {
    if (!site.isConnected) {
      return;
    }
    // The room is the layer's, which a wider page gives back.
    if (!layer && el.parentElement) {
      layer = el.parentElement;
      entry.siteWatch?.observe(layer);
    }
    if (!el.hasAttribute("site-alone")) {
      oneLine = site.scrollWidth;
    }
    const cs = win.getComputedStyle(el);
    const gap = px(cs.columnGap) || 8;
    // The dot, the title and the task's name: two gaps. The site follows the
    // name after a word's space of its own (" on ", zenius-ux.css).
    const row =
      px(cs.paddingInlineStart) +
      px(cs.paddingInlineEnd) +
      px(cs.borderInlineStartWidth) +
      px(cs.borderInlineEndWidth) +
      width(el.querySelector(":scope > .zenius-card-dot")) +
      (el.querySelector(":scope > .zenius-card-title")?.scrollWidth ?? 0) +
      oneLine +
      2 * gap;
    const buttons = box
      ? gap + BUTTONS_MARGIN + [...box.children].reduce((sum, b) => sum + width(b), 0) + BUTTONS_GAP * Math.max(0, box.children.length - 1)
      : 0;
    const ls = layer ? win.getComputedStyle(layer) : null;
    const room = Math.min(CARD_MAX, layer ? layer.clientWidth - px(ls.paddingInlineStart) - px(ls.paddingInlineEnd) : CARD_MAX);
    el.toggleAttribute("site-stacked", !!box && row + buttons > room + 0.5);
    el.toggleAttribute("site-alone", row > room + 0.5);
  };
  if (win?.ResizeObserver) {
    entry.siteWatch = new win.ResizeObserver(measure);
    entry.siteWatch.observe(el);
  }
  measure();
}

/**
 * The pill's name for a screen reader: its title, detail and note, then the
 * line after the note, as one line, in the order an open pill shows them.
 *
 * @param {NoticeOptions} opts
 * @param {string} detail  as the pill shows it now
 */
function labelFor(opts, detail) {
  const label = `${detail ? `${opts.title}, ${detail}` : opts.title}${opts.site ? `, on ${opts.site}` : ""}`;
  const small = [opts.note, opts.note && opts.more, opts.after].filter(Boolean).map(partsText).join(" ");
  return small ? `${label}. ${small}` : label;
}

/**
 * A note's words as nodes: each button's name in a span of its own, set
 * like the pill's own button labels (.zenius-card-label), so it doesn't
 * read as more of the note's words. A screen reader reads it as text.
 *
 * @param {Document} doc
 * @param {NoticeText} text
 * @returns {Array<string|Element>}
 */
function noteNodes(doc, text) {
  return (typeof text === "string" ? [text] : text).map(part => {
    if (typeof part === "string") {
      return part;
    }
    const name = doc.createElementNS(XHTML_NS, "span");
    name.className = "zenius-card-label";
    name.textContent = part.label;
    return name;
  });
}

/**
 * Everything of `opts` a pill shows, to tell an update that changes it.
 *
 * @param {NoticeOptions} opts
 */
function renderKey(opts) {
  return JSON.stringify([
    opts.tone ?? "agent",
    opts.title,
    opts.detail ?? "",
    opts.site ?? "",
    opts.until ?? 0,
    opts.note ?? "",
    (opts.buttons ?? []).map(b => [b.label, !!b.primary, !!b.stays, b.icon ?? ""]),
    opts.more ?? "",
    opts.after ?? "",
    !!opts.stacked,
    opts.toggle ? [opts.toggle.label, !!opts.toggle.checked, !!opts.toggle.fixed, opts.toggle.sign ?? null] : null,
    opts.movable ?? false,
  ]);
}

/** @param {NoticeOptions} opts */
function detailText(opts) {
  const detail = opts.detail ?? "";
  if (typeof opts.until !== "number" || !/\{[st]\}/.test(detail)) {
    return detail;
  }
  const s = Math.max(0, Math.ceil(((opts.until ?? Date.now()) - Date.now()) / 1000));
  const t = s >= 60 ? `${Math.ceil(s / 60)} min` : `${s} s`;
  return detail.replaceAll("{s}", String(s)).replaceAll("{t}", t);
}

/** @param {Shown} entry */
function drop(entry) {
  lazy.clearInterval(entry.timer);
  entry.noteWatch?.disconnect();
  entry.noteWatch = null;
  entry.siteWatch?.disconnect();
  entry.siteWatch = null;
  entry.drag = null;
  const layer = entry.el.parentElement;
  layerWatches.get(layer)?.unobserve(entry.el);
  entry.el.remove();
  if (layer && !layer.children.length) {
    layerWatches.get(layer)?.disconnect();
    layerWatches.delete(layer);
    layer.remove();
  } else if (layer) {
    // A pill that went from under a moved one moves where the layer puts
    // that one.
    placeAll(layer);
  }
}

/**
 * Keep the moved pills of `el`'s layer where the user put them, inside the
 * layer (placeAll): when the layer's size changes (a smaller window, a
 * split, Zen's developer toolbar), and when any pill there comes, goes or
 * changes size, which moves where the layer puts the others. One watch per
 * layer, for every pill in it.
 *
 * @param {Element} el  a pill, in its layer
 */
function watchLayer(el) {
  const layer = el.parentElement;
  const win = el.ownerDocument.defaultView;
  if (!layer || !win?.ResizeObserver) {
    return;
  }
  let watch = layerWatches.get(layer);
  if (!watch) {
    watch = new win.ResizeObserver(() => placeAll(layer));
    watch.observe(layer);
    layerWatches.set(layer, watch);
  }
  // Its first look comes before the next paint, so a moved pill never
  // shows out of place.
  watch.observe(el);
}

/** @param {Element} layer */
function placeAll(layer) {
  for (const el of layer.children) {
    const entry = entries.get(el);
    if (entry?.at) {
      place(entry);
    }
  }
}

/**
 * Show a movable pill where the user moved it (entry.at), 8 px inside its
 * layer, the content area, at the layer's size now: the user's place stays
 * theirs, so a window that grows again gives it back. Drawn as an offset
 * (the `translate` property) from where the layer puts it, the bottom center
 * above any pill under it, so the pill keeps the size and layout the layer
 * gives it, and its entrance (a transform) runs as ever. Rounded to whole
 * px, which keep its text sharp. With no `at`, it sits where the layer puts
 * it. Read from layout boxes (offsetLeft, offsetWidth), which the offset and
 * the entrance never change.
 *
 * @param {Shown} entry
 */
function place(entry) {
  const { el } = entry;
  const layer = el.parentElement;
  if (!entry.at || !layer) {
    entry.spot = null;
    if (el.hasAttribute("moved")) {
      el.removeAttribute("moved");
      el.style.removeProperty("translate");
    }
    return;
  }
  const x = Math.round(Math.max(EDGE, Math.min(entry.at.x, layer.clientWidth - el.offsetWidth - EDGE)));
  const y = Math.round(Math.max(EDGE, Math.min(entry.at.y, layer.clientHeight - el.offsetHeight - EDGE)));
  entry.spot = { x, y };
  const offset = `${x - el.offsetLeft}px ${y - el.offsetTop}px`;
  if (el.style.getPropertyValue("translate") !== offset) {
    el.style.setProperty("translate", offset);
  }
  if (!el.hasAttribute("moved")) {
    el.setAttribute("moved", "");
  }
}

/**
 * The user moved the pill's top left to (x, y), in its layer's px. It keeps
 * what shows: a move past an edge stops there, and leaves nothing past it
 * for a later move to work off.
 *
 * @param {Shown} entry
 * @param {number} x
 * @param {number} y
 */
function moveTo(entry, x, y) {
  entry.at = { x, y };
  place(entry);
  entry.at = entry.spot;
}

/**
 * Where the pill's top left shows now, in its layer's px.
 *
 * @param {Shown} entry
 */
function spotOf(entry) {
  return entry.spot ?? { x: entry.el.offsetLeft, y: entry.el.offsetTop };
}

/**
 * A movable pill (NoticeOptions.movable) drags from anywhere on it but its
 * controls: a press there with the main button that moves 3 px is a drag,
 * and the pill follows the pointer, held by its pointer capture, until the
 * release. Arrow keys move it 16 px while one of its controls has the
 * keyboard's focus (64 px with Shift), which shows nothing new: arrows do
 * nothing else on a button or a checkbox.
 *
 * Only the user's own input moves it. A page's events stay in its process,
 * and so does the agent's input, synthesized there (content/input.sys.mjs),
 * which the core refuses anyway while the user holds the task. It takes
 * trusted events only, as a second line: only the browser's own code makes
 * those.
 *
 * A drag never presses anything, wherever it starts or ends. A press on a
 * control starts none, so it works as before (or, released elsewhere,
 * presses nothing, as ever). The click a drag makes, which the pointer
 * capture sends to the pill wherever the pointer ended, is stopped before
 * anything hears it (the click listener below says which). ARM_MS still
 * holds for the pill's buttons and box.
 *
 * @param {Shown} entry
 */
function watchDrag(entry) {
  const { el } = entry;
  el.addEventListener("pointerdown", event => {
    if (!entry.opts.movable || !event.isTrusted || event.button !== 0 || entry.drag || !el.parentElement || event.target.closest?.(CONTROLS)) {
      return;
    }
    entry.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, from: spotOf(entry), moved: false };
    el.setPointerCapture(event.pointerId);
  });
  // A press that may drag keeps Gecko's own drag and drop out: its default
  // lets the move start a dragstart at the pill's words, which goes up
  // through Zen's window to handlers of its own, such as the split view's
  // for moving panes. (The keyboard's focus stays where it was either way:
  // the pill takes none.)
  el.addEventListener("mousedown", event => {
    if (entry.opts.movable && event.isTrusted && event.button === 0 && !event.target.closest?.(CONTROLS)) {
      event.preventDefault();
    }
  });
  el.addEventListener("pointermove", event => {
    const drag = entry.drag;
    if (!drag || event.pointerId !== drag.id || !event.isTrusted) {
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_SLOP) {
        return;
      }
      drag.moved = true;
      el.setAttribute("dragging", "");
    }
    moveTo(entry, drag.from.x + dx, drag.from.y + dy);
  });
  const end = event => {
    const drag = entry.drag;
    if (!drag || event.pointerId !== drag.id) {
      return;
    }
    entry.drag = null;
    el.removeAttribute("dragging");
    if (drag.moved) {
      // The click comes right after the release, in the same task.
      entry.dragEnded = true;
      lazy.setTimeout(() => {
        entry.dragEnded = false;
      }, 0);
    }
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("lostpointercapture", end);
  // The click a drag makes presses nothing: the one its release makes, and
  // one that comes while it's still on (its main button released while
  // another is down: pointerup waits for the last). Under the pointer
  // capture both go to the pill; Gecko's
  // dom.w3c_pointer_events.dispatch_click_on_pointer_capturing_element off,
  // they go where the pointer is, which may be the pill's Resume agent or box.
  el.addEventListener(
    "click",
    event => {
      if (entry.dragEnded || entry.drag?.moved) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    { capture: true }
  );
  el.addEventListener("keydown", event => {
    const step = ARROWS[event.key];
    if (!step || !entry.opts.movable || !event.isTrusted || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !event.target.closest?.(CONTROLS)) {
      return;
    }
    event.preventDefault();
    const by = event.shiftKey ? 4 * KEY_STEP : KEY_STEP;
    const from = spotOf(entry);
    moveTo(entry, from.x + step[0] * by, from.y + step[1] * by);
  });
}
