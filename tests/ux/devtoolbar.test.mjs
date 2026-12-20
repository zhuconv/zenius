// zenius under Zen's developer toolbar (Zen 1.27). On a local page
// (localhost, 127.0.0.1 or ::1) Zen puts a 40 px toolbar above the page, in
// the tab's stack, and the first time, a callout under the toolbar's mark,
// over the page's top left, until the user leaves the tab or presses one of
// its buttons. Dev profiles turn the toolbar off (scripts/zen-dev.sh): the
// callout takes the tests' simulated user clicks there. This file turns it
// on, watches an agent's task on a loopback page, and checks what zenius does
// and draws there: the agent's click and typing land on a field under the
// callout, its cursor is drawn at the click, its hand-off pill and the watch
// chip sit below the toolbar, on the page's part of the stack (the pill in
// its band, under the page's end), and once the user has pressed the
// callout's Keep It On, their own click reaches the field it covered. On a
// Zen without the toolbar (1.25) the same checks run on the page alone.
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
let space;
let P;

before(async () => {
  h = await setup();
  server = createServer((req, res) => res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  ({ id: space } = await h.createSpace({ name: "UI developer toolbar" }));
  await h.call("page.goto", { space, page: "p1", url: `http://127.0.0.1:${server.address().port}/` });
  P = `${prelude(space)}
    const doc = win.document;
    const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;
    // Whether this Zen has the developer toolbar, and whether it should:
    // Zen 1.27 brought it.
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
    const toolbar = () => browser.parentElement.querySelector(":scope > .zen-browser-toolbar[developer]");
    const callout = () => {
      const c = doc.getElementById("feature-callout");
      return c?.state === "open" ? c : null;
    };
    const inBox = ([x, y], b) => !!b && x >= b.l && x <= b.r && y >= b.t && y <= b.b;
    const inPage = code => ctx.content(browser.browsingContext, "dev#evalContent", { code });
    // What the page heard at #top since the last look, and what has focus.
    const heard = async () => {
      const all = await inPage("return { heard: window.heard.splice(0), focused: document.activeElement?.id || null, value: document.getElementById('top').value };");
      return { ...all, heard: all.heard.filter(e => e.endsWith(":top")) };
    };
    // The middle of #top in the window, by the page's <browser>.
    const field = async () => {
      const [x, y] = await inPage("const r = document.getElementById('top').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2];");
      const b = browser.getBoundingClientRect();
      return [b.left + x, b.top + y];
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
    // The drawn cursor's tip, from its layer and its transform.
    const el = browser.parentElement.querySelector(":scope > .zenius-cursor-layer > .zenius-cursor");
    const m = el?.style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
    const layer = el && el.parentElement.getBoundingClientRect();
    const tip = m ? [layer.left + Number(m[1]), layer.top + Number(m[2])] : null;
    const at = ${JSON.stringify(view.at)};
    return {
      page,
      cursorAtClick: !!tip && Math.abs(tip[0] - at[0]) <= 2 && Math.abs(tip[1] - at[1]) <= 2,
      cursorLayerIsPage: JSON.stringify(box(el?.parentElement)) === JSON.stringify(box(browser)),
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

test("the watch chip sits in the page's corner below the toolbar, clicks go through it to the page, and once the user has pressed the callout's Keep It On, their own click reaches the field it covered", async () => {
  const out = await h.chrome(`${P}
    const chip = () => doc.getElementById("zenius-watch-pill");
    const landsOn = (x, y) => {
      const el = doc.elementFromPoint(x, y);
      return !el ? "nothing" : el.localName === "browser" ? "page" : el.closest?.("#zenius-watch-pill") ? "chip" : el.className?.toString?.().split(" ")[0] || el.localName;
    };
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
      }
      res.calloutAfter = !!callout();
      res.calloutComesBack = Services.prefs.getBoolPref(${JSON.stringify(CALLOUT)});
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
    assert.deepEqual({ keepFound: out.keepFound, calloutAfter: out.calloutAfter, calloutComesBack: out.calloutComesBack }, { keepFound: true, calloutAfter: false, calloutComesBack: false }, "Keep It On closed the callout for good");
  }
  assert.deepEqual(out.user, { heard: ["mousedown:top", "click:top"], focused: "top" }, "the user's click reached the field");
});
