// zenius under Zen's browser toolbars (Zen 1.27). On a local page
// (localhost, 127.0.0.1 or ::1) Zen puts its developer toolbar, 40 px, above
// the page, in the tab's stack, and the first time, a callout under the
// toolbar's mark, over the page's top left, until the user leaves the tab or
// presses one of its buttons. In a split it puts its split toolbar, 34 px,
// above each pane's page, on any page, whenever its single toolbar shows (the
// sidebar expanded, compact mode included). One pref turns both on, and dev
// profiles turn it off (scripts/zen-dev.sh): the callout takes the tests'
// simulated user clicks there. This file turns it on, watches an agent's task
// on loopback pages, and checks what zenius does and draws there: the agent's
// click and typing land on a field under the callout, its cursor is drawn at
// the click, its hand-off pill and the watch chip sit below the toolbar, on
// the page's part of the stack (the pill in its band, under the page's end),
// and once the user has pressed the callout's Keep It On, the toolbar stays
// and their own click reaches the field it covered. In a split, each pane has
// its toolbar, the agent's click in a pane lands where it aims, its hand-off
// pill sits inside that pane, and in compact mode the chip sits below the
// selected pane's toolbar. On a Zen without the toolbars (1.25) the same
// checks run on the pages alone.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { untilTakesInput } from "../lib/user-input.mjs";
import { prelude, setup } from "./lib.mjs";

const TOOLBAR = "zen.browser-toolbar.enabled";
const CALLOUT = "zen.developer-mode.show-callout";
const UNLOCKED = "zen.developer-mode.unlocked";
// A field at the page's top left, under the callout, and one low on the page.
const PAGE = `<!doctype html><meta charset=utf-8><title>developer toolbar</title>
<style>
  body { margin: 0; font: 16px sans-serif; }
  input { position: absolute; box-sizing: border-box; width: 200px; height: 28px; }
  #top { left: 20px; top: 20px; }
  #low { left: 20px; top: 420px; }
</style>
<input id=top><input id=low>
<script>
  window.heard = [];
  for (const type of ["mousedown", "click", "keydown"]) {
    addEventListener(type, e => heard.push(type + ":" + (e.target.id || e.target.localName)), true);
  }
</script>`;

let h;
let server;
let url;
let space;
let P;

before(async () => {
  h = await setup();
  server = createServer((req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}/`;
  ({ id: space } = await h.createSpace({ name: "UI developer toolbar" }));
  await h.call("page.goto", { space, page: "p1", url });
  // A helper that reads a page takes its <browser>: the task's p1 unless
  // given another, as a pane of the split below.
  P = `${prelude(space)}
    const doc = win.document;
    const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;
    // Whether this Zen has the browser toolbars, and whether it should: Zen
    // 1.27 brought them.
    let zenHasToolbar = true;
    try {
      ChromeUtils.importESModule("resource:///modules/zen/browsertoolbar/ZenBrowserToolbar.sys.mjs");
    } catch {
      zenHasToolbar = false;
    }
    const [major, minor] = Services.appinfo.version.split(".").map(n => parseInt(n, 10));
    const zenShouldHaveToolbar = major > 1 || (major === 1 && minor >= 27);
    const box = el => {
      if (!el || el.hidden) return null;
      const r = el.getBoundingClientRect();
      return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) };
    };
    // Zen's toolbar above a page, in its tab's stack, there for a reason:
    // "developer" (a local page) or "split" (a pane of a split).
    const toolbar = (b = browser, reason = "developer") => b.parentElement.querySelector(":scope > .zen-browser-toolbar[" + reason + "]");
    const callout = () => {
      const c = doc.getElementById("feature-callout");
      return c?.state === "open" ? c : null;
    };
    const chip = () => doc.getElementById("zenius-watch-pill");
    // Where a click at a point lands, by the window's hit test (which skips
    // pointer-events: none): a page (its <browser>), the chip, or chrome.
    const landsOn = (x, y) => {
      const el = doc.elementFromPoint(x, y);
      return !el ? "nothing" : el.localName === "browser" ? "page" : el.closest?.("#zenius-watch-pill") ? "chip" : el.className?.toString?.().split(" ")[0] || el.localName;
    };
    const inBox = ([x, y], b) => !!b && x >= b.l && x <= b.r && y >= b.t && y <= b.b;
    const inPage = (code, b = browser) => ctx.content(b.browsingContext, "dev#evalContent", { code });
    // What the page heard at #top since the last look, and what has focus.
    const heard = async (b = browser) => {
      const all = await inPage("return { heard: window.heard.splice(0), focused: document.activeElement?.id || null, value: document.getElementById('top').value };", b);
      return { ...all, heard: all.heard.filter(e => e.endsWith(":top")) };
    };
    // The middle of #top in the window, by the page's <browser>.
    const field = async (b = browser) => {
      const [x, y] = await inPage("const r = document.getElementById('top').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2];", b);
      const r = b.getBoundingClientRect();
      return [r.left + x, r.top + y];
    };
    // The agent's drawn cursor in a page's tab: its layer, and its tip in the
    // window, from the layer and the cursor's transform.
    const cursorIn = (b = browser) => {
      const el = b.parentElement.querySelector(":scope > .zenius-cursor-layer > .zenius-cursor");
      const m = el?.style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
      const layer = el?.parentElement ?? null;
      const r = layer?.getBoundingClientRect();
      return { layer, tip: m ? [r.left + Number(m[1]), r.top + Number(m[2])] : null };
    };
    // The user's own click at a window point, through the parent as the OS's.
    const userClickAt = ([x, y]) => {
      for (const type of ["mousedown", "mouseup"]) {
        win.synthesizeMouseEvent(type, x, y, { button: 0, buttons: type === "mousedown" ? 1 : 0, clickCount: 1 }, { isDOMEventSynthesized: false });
      }
    };
  `;
  await h.chrome(`
    Services.prefs.setBoolPref(${JSON.stringify(CALLOUT)}, true);
    Services.prefs.setBoolPref(${JSON.stringify(TOOLBAR)}, true);
    return true;
  `);
});

after(async () => {
  await h
    ?.chrome(`
      const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;
      await UI.stopWatching(win, { back: true });
      Services.prefs.setBoolPref("zen.view.sidebar-expanded", true);
      // Off again, as scripts/zen-dev.sh sets it, for the files after this one.
      Services.prefs.setBoolPref(${JSON.stringify(TOOLBAR)}, false);
      Services.prefs.clearUserPref(${JSON.stringify(CALLOUT)});
      Services.prefs.clearUserPref(${JSON.stringify(UNLOCKED)});
      return true;
    `)
    .catch(() => {});
  await h?.close();
  server?.close();
});

test("on a local page under Zen's developer toolbar and its callout, the agent's click and typing land on the field under the callout, its cursor is drawn at the click, and its hand-off pill sits below the toolbar, in its band under the page's end", async () => {
  const view = await h.chrome(`${P}
    await UI.openSpace(rec);
    await until(() => UI.watching(win) === ${space}, 5000);
    if (zenHasToolbar) await until(() => toolbar() && callout(), 5000);
    ${untilTakesInput("browser.browsingContext")}
    await heard();
    const at = await field();
    return {
      zenHasToolbar,
      zenShouldHaveToolbar,
      watching: UI.watching(win) === ${space},
      // The premise on a Zen with the toolbar: it is above the page, and the
      // callout covers the field the agent clicks. (Zen's toolbar box is
      // 41 px tall over the page's 40 px inset: its last row overlaps the
      // page's first.)
      pageBelowToolbar: zenHasToolbar ? box(browser).t >= box(toolbar())?.b - 1 : null,
      fieldUnderCallout: zenHasToolbar ? inBox(at, box(callout())) : null,
      at,
    };
  `);
  assert.equal(view.zenHasToolbar, view.zenShouldHaveToolbar, "Zen 1.27 and later have the developer toolbar, earlier ones don't");
  if (!view.zenHasToolbar) {
    console.log("# this Zen has no developer toolbar: the checks below ran on the page alone");
  }
  const premise = view.zenHasToolbar ? { pageBelowToolbar: true, fieldUnderCallout: true } : { pageBelowToolbar: null, fieldUnderCallout: null };
  assert.deepEqual({ watching: view.watching, pageBelowToolbar: view.pageBelowToolbar, fieldUnderCallout: view.fieldUnderCallout }, { watching: true, ...premise });

  await h.call("page.click", { space, page: "p1", target: "#top", options: {} });
  await h.call("page.keyboard", { space, page: "p1", action: "type", text: "abc", options: {} });
  const agent = await h.chrome(`${P}
    const page = await heard();
    const { layer, tip } = cursorIn();
    const at = ${JSON.stringify(view.at)};
    return {
      page,
      cursorAtClick: !!tip && Math.abs(tip[0] - at[0]) <= 2 && Math.abs(tip[1] - at[1]) <= 2,
      cursorLayerIsPage: JSON.stringify(box(layer)) === JSON.stringify(box(browser)),
      calloutStill: zenHasToolbar ? !!callout() : null,
      tip,
    };
  `);
  assert.deepEqual(agent.page, { heard: ["mousedown:top", "click:top", "keydown:top", "keydown:top", "keydown:top"], focused: "top", value: "abc" }, "the agent's click and keys reached #top");
  assert.equal(agent.cursorAtClick, true, `the cursor is drawn at the click (${JSON.stringify(agent.tip)} for ${JSON.stringify(view.at)})`);
  assert.equal(agent.cursorLayerIsPage, true, "the cursor's layer covers the page, below the toolbar");
  assert.equal(agent.calloutStill, view.zenHasToolbar ? true : null, "the callout was still over the field the agent clicked");

  await h.call("spaces.handOff", { space, reason: "login" });
  const card = await h.chrome(`${P}
    const layer = () => browser.parentElement.querySelector(":scope > .zenius-card-layer");
    await until(() => layer()?.querySelector(".zenius-card"), 5000);
    await sleep(400);
    // The hand-off's pill is a hold pill: it keeps a band, so the page ends
    // above it, and the layer runs on from the page's top, below the
    // toolbar, to the stack's end (notices.sys.mjs, syncBand).
    const page = box(browser);
    const stack = box(browser.parentElement);
    const pill = box(layer().querySelector(":scope > .zenius-card[band]"));
    const cards = [...layer().querySelectorAll(".zenius-card")].map(box).filter(Boolean);
    return {
      layerIsPageAndBand: JSON.stringify(box(layer())) === JSON.stringify({ ...page, b: stack.b }),
      pillInBand: !!pill && pill.l >= page.l && pill.r <= page.r && pill.t >= page.b && pill.b <= stack.b,
      cardsBelowToolbar: cards.length > 0 && cards.every(c => c.l >= page.l && c.t >= page.t && c.r <= page.r && c.b <= stack.b),
      boxes: { page, stack, layer: box(layer()), cards },
    };
  `);
  const { boxes, ...where } = card;
  assert.deepEqual(where, { layerIsPageAndBand: true, pillInBand: true, cardsBelowToolbar: true }, `the hand-off's pill sits below the toolbar, in its band under the page's end (${JSON.stringify(boxes)})`);
});

test("the watch chip sits in the page's corner below the toolbar, clicks go through it to the page, and once the user has pressed the callout's Keep It On, the toolbar stays and their own click reaches the field it covered", async () => {
  const out = await h.chrome(`${P}
    const res = { zenHasToolbar };
    try {
      // Where the strip can't be read, the chip says what the window shows.
      Services.prefs.setBoolPref("zen.view.sidebar-expanded", false);
      await until(() => doc.documentElement.getAttribute("zen-sidebar-expanded") !== "true");
      await until(() => chip() && !chip().hidden, 5000);
      await sleep(500);
      const c = box(chip());
      const page = box(browser);
      res.chip = {
        inCorner: c.l - page.l >= 0 && c.l - page.l < 20 && c.t - page.t >= 0 && c.t - page.t < 20,
        belowToolbar: zenHasToolbar ? c.t >= box(toolbar()).b : null,
        onChip: landsOn((c.l + c.r) / 2, (c.t + c.b) / 2),
      };
    } finally {
      Services.prefs.setBoolPref("zen.view.sidebar-expanded", true);
      await until(() => doc.documentElement.getAttribute("zen-sidebar-expanded") === "true");
      await sleep(500);
    }
    if (zenHasToolbar) {
      // The user presses the callout's Keep It On, then clicks the field.
      const keep = callout()?.querySelector("button.secondary");
      res.keepFound = !!keep;
      if (keep) {
        const k = keep.getBoundingClientRect();
        userClickAt([k.left + k.width / 2, k.top + k.height / 2]);
        await until(() => !callout(), 5000);
        await sleep(300);
      }
      res.calloutAfter = !!callout();
      res.calloutComesBack = Services.prefs.getBoolPref(${JSON.stringify(CALLOUT)});
      // Which button it was: Turn Off for This Site, the other one, closes
      // the callout for good too, but takes the toolbar off the site's pages.
      res.toolbarAfter = !!toolbar();
    }
    ${untilTakesInput("browser.browsingContext")}
    await heard();
    userClickAt(await field());
    await sleep(300);
    const { heard: user, focused } = await heard();
    res.user = { heard: user, focused };
    return res;
  `);
  assert.deepEqual(out.chip, { inCorner: true, belowToolbar: out.zenHasToolbar ? true : null, onChip: "page" }, "the chip is on the page, below Zen's toolbar, and a click there reaches the page");
  if (out.zenHasToolbar) {
    assert.deepEqual({ keepFound: out.keepFound, calloutAfter: out.calloutAfter, calloutComesBack: out.calloutComesBack, toolbarAfter: out.toolbarAfter }, { keepFound: true, calloutAfter: false, calloutComesBack: false, toolbarAfter: true }, "Keep It On closed the callout for good and kept the toolbar");
  }
  assert.deepEqual(out.user, { heard: ["mousedown:top", "click:top"], focused: "top" }, "the user's click reached the field");
});

test("in a split of the task's pages, under Zen's split toolbar over each pane (the same pref), the agent's click lands where it aims, its hand-off pill sits inside its pane, and in compact mode the watch chip sits below the selected pane's toolbar", async () => {
  // A task of its own, so this test runs alone too, with two pages to split.
  const { id: s } = await h.createSpace({ name: "UI split toolbar" });
  await h.call("page.goto", { space: s, page: "p1", url });
  await h.call("pages.new", { space: s, url });
  const S = `${P}
    const task = ctx.resolvePage({ space: ${s}, page: "p1" }).space;
    const panes = ["p1", "p2"].map(page => ctx.resolvePage({ space: ${s}, page }).browser);
    const which = b => (b === panes[0] ? "p1" : b === panes[1] ? "p2" : "another page");
    const site = Services.io.newURI(${JSON.stringify(url)});
  `;
  try {
    const split = await h.chrome(`${S}
      if (zenHasToolbar) {
        // The pages are local, where Zen shows its developer toolbar too.
        // Turned off for their site, as the callout's Turn Off for This Site
        // does, each pane keeps the split toolbar alone, as on any other site.
        ChromeUtils.importESModule("resource:///modules/zen/browsertoolbar/ZenBrowserToolbar.sys.mjs").setDeveloperModeAllowed(site, false);
      }
      await UI.openSpace(task);
      await until(() => UI.watching(win) === ${s}, 5000);
      gZenViewSplitter.splitTabs(panes.map(b => gBrowser.getTabForBrowser(b)), "vsep", 0);
      await until(() => doc.querySelectorAll('.browserSidebarContainer[zen-split="true"]').length === 2, 5000);
      gBrowser.selectedTab = gBrowser.getTabForBrowser(panes[0]);
      await until(() => gBrowser.selectedBrowser === panes[0]);
      if (zenHasToolbar) await until(() => panes.every(b => toolbar(b, "split")), 5000);
      await sleep(400);
      ${untilTakesInput("panes[1].browsingContext")}
      await heard(panes[1]);
      return {
        zenHasToolbar,
        zenShouldHaveToolbar,
        watching: UI.watching(win) === ${s},
        singleToolbar: zenHasToolbar ? doc.documentElement.hasAttribute("zen-single-toolbar") : null,
        panes: panes.map(b => {
          const t = toolbar(b, "split");
          return { toolbar: !!t, developer: t ? t.hasAttribute("developer") : null, pageBelowToolbar: t ? box(b).t >= box(t).b - 1 : null };
        }),
        boxes: panes.map(b => ({ page: box(b), toolbar: box(toolbar(b, "split")) })),
      };
    `);
    assert.equal(split.zenHasToolbar, split.zenShouldHaveToolbar, "Zen 1.27 and later have the split toolbar, earlier ones don't");
    if (!split.zenHasToolbar) {
      console.log("# this Zen has no split toolbar: the checks below ran on the panes alone");
    }
    const pane = split.zenHasToolbar ? { toolbar: true, developer: false, pageBelowToolbar: true } : { toolbar: false, developer: null, pageBelowToolbar: null };
    assert.deepEqual(
      { watching: split.watching, singleToolbar: split.singleToolbar, panes: split.panes },
      { watching: true, singleToolbar: split.zenHasToolbar ? true : null, panes: [pane, pane] },
      `each pane has Zen's split toolbar above its page (${JSON.stringify(split.boxes)})`
    );

    // The agent works in the pane the user didn't pick.
    await h.call("page.click", { space: s, page: "p2", target: "#top", options: {} });
    await h.call("page.keyboard", { space: s, page: "p2", action: "type", text: "abc", options: {} });
    const agent = await h.chrome(`${S}
      const page = await heard(panes[1]);
      const at = await field(panes[1]);
      const { layer, tip } = cursorIn(panes[1]);
      return {
        page,
        cursorAtClick: !!tip && Math.abs(tip[0] - at[0]) <= 2 && Math.abs(tip[1] - at[1]) <= 2,
        cursorLayerIsPage: JSON.stringify(box(layer)) === JSON.stringify(box(panes[1])),
        tip,
        at,
      };
    `);
    assert.deepEqual(agent.page, { heard: ["mousedown:top", "click:top", "keydown:top", "keydown:top", "keydown:top"], focused: "top", value: "abc" }, "the agent's click and keys reached #top in its pane");
    assert.equal(agent.cursorAtClick, true, `the cursor is drawn at the click (${JSON.stringify(agent.tip)} for ${JSON.stringify(agent.at)})`);
    assert.equal(agent.cursorLayerIsPage, true, "the cursor's layer covers the pane's page, below its toolbar");

    await h.call("spaces.handOff", { space: s, reason: "login" });
    const card = await h.chrome(`${S}
      const N = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
      const pillOf = b => N.noticeElement(gBrowser.getTabForBrowser(b), "zenius-control");
      await until(() => panes.some(pillOf), 5000);
      await sleep(400);
      // A hold pill keeps its band: the pane's page ends above it, and it
      // sits under the page's end, in the pane's own stack (notices.sys.mjs,
      // syncBand).
      const b = panes.find(pillOf);
      const page = box(b);
      const stack = box(b.parentElement);
      const pill = box(pillOf(b));
      return {
        on: which(b),
        band: pillOf(b).hasAttribute("band"),
        pillInPane: pill.l >= page.l && pill.r <= page.r && pill.t >= page.b && pill.b <= stack.b,
        boxes: { page, stack, pill },
      };
    `);
    const { boxes: cardBoxes, ...cardWhere } = card;
    assert.deepEqual(cardWhere, { on: "p2", band: true, pillInPane: true }, `the hand-off's pill sits inside the agent's pane, in its band under the page's end (${JSON.stringify(cardBoxes)})`);

    const look = await h.chrome(`${S}
      const compact = win.gZenCompactModeManager;
      const wasCompact = compact.preference;
      try {
        // The user picks the pane the agent handed them.
        gBrowser.selectedTab = gBrowser.getTabForBrowser(panes[1]);
        await until(() => gBrowser.selectedBrowser === panes[1]);
        // Compact mode keeps the sidebar out of the window, so the strip
        // can't be read and the chip shows, and keeps Zen's single toolbar,
        // so the panes keep theirs.
        compact.preference = true;
        await until(() => compact.preference && !doc.documentElement.hasAttribute("zen-compact-animating"), 5000);
        await until(() => chip() && !chip().hidden, 5000);
        await sleep(800);
        const sel = gBrowser.selectedBrowser;
        const c = box(chip());
        const page = box(sel);
        const t = toolbar(sel, "split");
        return {
          watching: UI.watching(win) === ${s},
          selected: which(sel),
          toolbar: zenHasToolbar ? !!t : null,
          inCorner: c.l - page.l >= 0 && c.l - page.l < 20 && c.t - page.t >= 0 && c.t - page.t < 20,
          belowToolbar: t ? c.t >= box(t).b : null,
          onChip: landsOn((c.l + c.r) / 2, (c.t + c.b) / 2),
          boxes: { chip: c, page, toolbar: box(t) },
        };
      } finally {
        compact.preference = wasCompact;
        Services.prefs.clearUserPref("zen.view.compact.enable-at-startup");
        await until(() => compact.preference === wasCompact && !doc.documentElement.hasAttribute("zen-compact-animating"), 5000).catch(() => {});
      }
    `);
    const { boxes: chipBoxes, ...chipWhere } = look;
    assert.deepEqual(
      chipWhere,
      { watching: true, selected: "p2", toolbar: split.zenHasToolbar ? true : null, inCorner: true, belowToolbar: split.zenHasToolbar ? true : null, onChip: "page" },
      `in compact mode the chip sits in the corner of the pane the user picked, below its toolbar, and a click there reaches the page (${JSON.stringify(chipBoxes)})`
    );
  } finally {
    await h
      .chrome(`${S}
        try {
          gZenViewSplitter.unsplitCurrentView();
        } catch {}
        if (zenHasToolbar) Services.perms.removeFromPrincipal(Services.scriptSecurityManager.createContentPrincipal(site, {}), "zen-developer-mode");
        // The hold ends as the tasks panel's Stop ends it: spaces.finish,
        // which close() calls, refuses a task the user holds.
        UI.stopByUser(task);
        await sleep(300);
        return true;
      `)
      .catch(() => {});
  }
});
