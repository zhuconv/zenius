// The hold pill's band (issue #14). While the hold pill of a hand-off or a
// Take over shows, the agent's page ends above it (notices.sys.mjs,
// syncBand), so a control at the page's bottom edge never sits under it.
// The report: after a secret hand-off, the pill hid a web app's Save at the
// bottom of its edit dialog; a click aimed at Save pressed Resume agent,
// which blanked the page with the edit unsaved, and on an unmarked step one
// ticked "Shows a secret".
//
// On an app's edit dialog whose Save sits at the bottom (a tall modal with
// its footer pinned, and a bar fixed to the bottom edge;
// fixtures/pages/edit-dialog.html), for a hand-off the agent marked secret,
// one the user marked with the pill's box, and one with no mark, at
// 1440x900 and on a page under 480 px wide, and with the pill's note
// opened there (it wraps, and the pill grows):
// - the window's hit test at Save's center finds the page's <browser>;
// - a person's click there saves, before Resume agent;
// - that click never presses Resume agent or ticks the box;
// - Resume agent still blanks a secret step's tab (about:blank, no
//   history), and leaves an unmarked step's page as it is;
// - the band goes with the pill: the page's viewport gets its height back.
// While the band holds, the pill sits 16 px above the content area's end,
// its layer keeps the whole stack, the agent's cursor stays on its page
// point, and the watch chip keeps the page area's corner.
//
// Clicks and keys are a person's: mouse events through the parent window
// (isDOMEventSynthesized false), as takeover.test.mjs's userClick sends
// them, here sent even where they'd land on the pill, and keys through a
// text input processor.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { prelude, setup } from "./lib.mjs";
import { untilTakesInput } from "../lib/user-input.mjs";

const WIDE = [1440, 900];
// Under 480 px of page beside Zen's expanded sidebar: the pill's container
// query stacks its parts.
const NARROW = [640, 600];
const LAYOUTS = ["modal", "bar"];
const TEXT = "Synthetic item one";
// Long enough that the pill's note is cut on the narrow page, with its '?'.
const MESSAGE = "Edit the synthetic item: give it the name from the brief, then save it and come back here";
// The layer's padding: the pill's margin from the content area's end, and
// the band's room above the pill (zenius-ux.css).
const GAP = 16;
const run = Date.now().toString(36).slice(-5);
let h;
let userWs;
let geometry;

// The page as its privileged actor reads it, two frames after any change:
// its viewport, Save's and the field's rects in its CSS px, and its saves.
const PAGE = `
  const win = actor.contentWindow;
  await new Promise(r => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));
  const doc = win.document;
  const root = doc.documentElement;
  const rect = el => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  };
  return {
    url: doc.location.href,
    viewport: [win.innerWidth, win.innerHeight],
    layout: root.dataset.layout ?? null,
    save: rect(doc.getElementById("save")),
    field: rect(doc.getElementById("name")),
    value: doc.getElementById("name")?.value ?? null,
    saves: Number(root.dataset.saves ?? 0),
    lastSave: root.dataset.lastSave ? JSON.parse(root.dataset.lastSave) : null,
    pressed: root.dataset.pressed ? JSON.parse(root.dataset.pressed) : [],
  };
`;
const SET_LAYOUT = `
  actor.contentWindow.document.documentElement.dataset.layout = arg;
  return arg;
`;

/** Chrome helpers for the task `space`'s page p1, after the suite's prelude. */
const P = space => `${prelude(space)}
  const UIM = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs");
  const UI = UIM.ZeniusUI;
  const N = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
  const Pages = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/pages.sys.mjs");
  const userWs = ${JSON.stringify(userWs)};
  const pill = () => N.noticeElement(tab, "zenius-control");
  const box = () => pill()?.querySelector(".zenius-card-toggle > input") ?? null;
  const stack = () => browser.parentElement;
  const holds = () => rec.ownership === "agentDelegatedToUser" && !rec.gone && !!pill();
  const mark = () => {
    const step = ctx.service.secretStepOf(rec);
    return { secret: !!step?.secret, by: step?.secretBy ?? null, box: box() ? box().checked : null };
  };
  const inPage = (code, arg) => ctx.content(browser.browsingContext, "dev#evalContent", { privileged: true, code, arg });
  const page = () => inPage(${JSON.stringify(PAGE)});
  const frames = () => new Promise(r => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));
  // What a person's click at a window point lands on, by the window's own
  // hit test: the task's page (its <browser>), or a part of the pill.
  const landsOn = (x, y) => {
    const el = win.document.elementFromPoint(x, y);
    if (el === browser) return "page";
    const card = el?.closest?.(".zenius-card");
    if (!card) return el ? el.localName + (el.id ? "#" + el.id : "") : "nothing";
    const button = el.closest(".zenius-card-button");
    if (button) return "the pill's " + button.textContent;
    if (el.closest(".zenius-card-toggle")) return "the pill's box";
    return "the pill";
  };
  // A person's click, through the parent as OS input comes, wherever it lands.
  const userClick = (x, y) => {
    for (const type of ["mousedown", "mouseup"]) {
      win.synthesizeMouseEvent(type, x, y, { button: 0, buttons: type === "mousedown" ? 1 : 0, clickCount: 1 }, { isDOMEventSynthesized: false });
    }
  };
  const typeText = text => {
    const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    tip.beginInputTransactionForTests(win);
    for (const key of text) {
      const ev = new win.KeyboardEvent("", { key });
      tip.keydown(ev);
      tip.keyup(ev);
    }
  };
  const center = el => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  // The window, the stack and the pill stay the same for three looks, its
  // entrance over; then the page's viewport is its <browser>'s size: the
  // content process has the band, or its end.
  const settle = async () => {
    let last = "";
    for (let i = 0, same = 0; i < 120 && same < 3; i++) {
      await frames();
      const el = pill();
      if (el) await Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {})));
      const b = browser.getBoundingClientRect();
      const c = el?.getBoundingClientRect();
      const now = [win.outerWidth, win.outerHeight, b.x, b.y, b.width, b.height, c?.y, c?.height, stack().style.getPropertyValue("--zenius-band")].join();
      same = now === last ? same + 1 : 0;
      last = now;
    }
    let seen = null;
    for (let i = 0; i < 100; i++) {
      seen = await page();
      const b = browser.getBoundingClientRect();
      const z = browser.fullZoom || 1;
      if (Math.abs(seen.viewport[0] * z - b.width) <= 1 && Math.abs(seen.viewport[1] * z - b.height) <= 1) return seen;
      await sleep(50);
    }
    throw new Error("the page's viewport " + JSON.stringify(seen?.viewport) + " never came to its browser's size " + JSON.stringify(browser.getBoundingClientRect()));
  };
  const resize = async ([w, hgt]) => {
    win.resizeTo(w, hgt);
    await until(() => win.outerWidth === w && win.outerHeight === hgt, 5000);
    return settle();
  };
  const setLayout = async layout => {
    await inPage(${JSON.stringify(SET_LAYOUT)}, layout);
    return settle();
  };
  // Where everything sits, in window px: the page's <browser>, its stack,
  // the pill and its layer, and the page's Save.
  // To a tenth of a px, and never -0.
  const px = v => Math.round(v * 10) / 10 + 0;
  const look = async () => {
    const pg = await settle();
    const b = browser.getBoundingClientRect();
    const s = stack().getBoundingClientRect();
    const el = pill();
    const c = el.getBoundingClientRect();
    const l = el.parentElement.getBoundingClientRect();
    const z = browser.fullZoom || 1;
    const save = { x: b.x + pg.save.x * z, y: b.y + pg.save.y * z, w: pg.save.w * z, h: pg.save.h * z };
    const at = { x: save.x + save.w / 2, y: save.y + save.h / 2 };
    return {
      band: stack().hasAttribute("zenius-band") ? parseFloat(stack().style.getPropertyValue("--zenius-band")) : null,
      page: { w: px(b.width), h: px(b.height) },
      // The stack's height below the page's top (Zen 1.27's developer
      // toolbar takes 40 px above it): the page's, without the band.
      room: px(s.bottom - b.top),
      toolbar: !!stack().querySelector(":scope > .zen-browser-toolbar"),
      viewport: pg.viewport,
      pill: { w: px(c.width), h: px(c.height), stacked: el.hasAttribute("stacked") },
      // The page's end to the pill's top, and the pill's end to the stack's.
      clear: px(c.top - b.bottom),
      margin: px(s.bottom - c.bottom),
      centered: Math.abs(c.x + c.width / 2 - (b.x + b.width / 2)) <= 1,
      // The layer keeps the stack: from the page's top (the toolbar's top
      // margin is on both) to the stack's end.
      layer: { top: px(l.top - b.top), end: px(s.bottom - l.bottom) },
      saveInPage: save.y >= b.top - 0.5 && save.y + save.h <= b.bottom + 0.5,
      at,
      hit: landsOn(at.x, at.y),
    };
  };
  const showTask = async () => {
    Pages.landOn(tab);
    await gZenWorkspaces.changeWorkspaceWithID(rec.uuid);
    await until(() => gBrowser.selectedTab === tab && !!pill(), 10000);
  };
  const backToUser = async () => {
    if (gZenWorkspaces.activeWorkspace !== userWs) await gZenWorkspaces.changeWorkspaceWithID(userWs);
  };
`;

before(async () => {
  h = await setup();
  const view = await h.call("dev.viewState");
  userWs = view.windows[0].activeWorkspace;
  geometry = await h.chrome(`return [win.screenX, win.screenY, win.outerWidth, win.outerHeight];`);
});

after(async () => {
  try {
    if (geometry) {
      await h.chrome(`
        win.resizeTo(${geometry[2]}, ${geometry[3]});
        win.moveTo(${geometry[0]}, ${geometry[1]});
        const end = Date.now() + 5000;
        while (Date.now() < end && (win.outerWidth !== ${geometry[2]} || win.outerHeight !== ${geometry[3]})) await new Promise(r => win.setTimeout(r, 50));
        if (gZenWorkspaces.activeWorkspace !== ${JSON.stringify(userWs)}) await gZenWorkspaces.changeWorkspaceWithID(${JSON.stringify(userWs)});
      `);
    }
  } finally {
    await h?.close();
  }
});

/**
 * A task on the edit dialog, handed to the user (the core's own calls), with
 * the window at WIDE and the page's viewport before the hold.
 *
 * @param {string} name
 * @param {{secret?: boolean}} [options]
 */
async function handOff(name, { secret = false } = {}) {
  const { id } = await h.createSpace({ name: `${name} ${run}` });
  await h.call("page.goto", { space: id, page: "p1", url: `${h.base}/zoo/edit-dialog.html` });
  const before = await h.chrome(`${P(id)}
    Pages.landOn(tab);
    await gZenWorkspaces.changeWorkspaceWithID(rec.uuid);
    await until(() => gBrowser.selectedTab === tab, 10000);
    win.resizeTo(${WIDE[0]}, ${WIDE[1]});
    await until(() => win.outerWidth === ${WIDE[0]} && win.outerHeight === ${WIDE[1]}, 5000);
    const pg = await settle();
    const b = browser.getBoundingClientRect();
    await backToUser();
    return { viewport: pg.viewport, page: { w: px(b.width), h: px(b.height) } };
  `);
  await h.call("spaces.setState", { space: id, text: MESSAGE });
  await h.call("spaces.handOff", { space: id, ...(secret ? { secret: true } : {}) });
  return { id, before };
}

/** End the task, its hold first if it's still on. */
async function end(id) {
  if (id === undefined) return;
  await h
    .chrome(`${P(id)}
      if (rec.ownership !== "agent") ctx.spaces.setOwnership(rec, "agent", { source: "user" });
      await backToUser();
    `)
    .catch(() => {});
  await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
}

for (const [kase, mark] of [
  ["the agent's secret mark", "agent"],
  ["the user's own mark", "user"],
  ["no mark", null],
]) {
  test(`a hand-off with ${kase}: Save at the page's bottom edge takes a person's click, at 1440x900 and on a narrow page, never the pill; Resume agent ${mark ? "still blanks the tab" : "leaves the page"}, and the page's viewport gets its height back`, async t => {
    let id;
    try {
      let before;
      ({ id, before } = await handOff(`UI hold band, ${kase}`, { secret: mark === "agent" }));
      const held = await h.chrome(`${P(id)}
        await showTask();
        const out = { rows: [], marked: null };
        // A person's click at Save's center, wherever it lands, and what came
        // of it: the page's saves and the press it saw, the hold, the mark.
        const clickSave = async row => {
          const was = await page();
          userClick(row.at.x, row.at.y);
          let now = was;
          for (let i = 0; i < 40 && holds() && now.saves === was.saves; i++) {
            await sleep(50);
            now = await page();
          }
          Object.assign(row, { saved: now.saves - was.saves, lastSave: now.lastSave, pressed: now.pressed.at(-1) ?? null, holds: holds(), mark: mark() });
          out.rows.push(row);
          return row.holds;
        };
        try {
          // The pill arms 400 ms after it shows, and Gecko takes a person's
          // input only some time after the page's load.
          await sleep(450);
          ${untilTakesInput("browser.browsingContext")}
          await settle();
          if (${JSON.stringify(mark)} === "user") {
            const at = center(box());
            out.boxHit = landsOn(at.x, at.y);
            userClick(at.x, at.y);
            await until(() => mark().by === "user" && mark().box === true, 5000);
          }
          out.marked = mark();
          // The person clicks into the field and types.
          const pg = await settle();
          const b = browser.getBoundingClientRect();
          userClick(b.x + pg.field.x + pg.field.w / 2, b.y + pg.field.y + pg.field.h / 2);
          await sleep(150);
          typeText(${JSON.stringify(TEXT)});
          for (let i = 0; i < 40 && (await page()).value !== ${JSON.stringify(TEXT)}; i++) await sleep(50);
          for (const size of [${JSON.stringify(WIDE)}, ${JSON.stringify(NARROW)}]) {
            await resize(size);
            for (const layout of ${JSON.stringify(LAYOUTS)}) {
              await setLayout(layout);
              if (!(await clickSave({ size: size.join("x"), layout, ...(await look()) }))) return out;
            }
          }
          // The pill's real height: its '?' opens the note, which wraps, and
          // the pill grows. A person's click on Save again, then on the '?'.
          const closed = await look();
          const q = () => pill().querySelector(".zenius-card-more");
          if (q()?.getClientRects().length) {
            let at = center(q());
            out.question = landsOn(at.x, at.y);
            userClick(at.x, at.y);
            await until(() => pill().hasAttribute("note-open"), 5000);
            const row = { size: "narrow, note open", layout: ${JSON.stringify(LAYOUTS.at(-1))}, ...(await look()) };
            if (!(await clickSave(row))) return out;
            at = center(q());
            userClick(at.x, at.y);
            await until(() => !pill().hasAttribute("note-open"), 5000);
            const shut = await look();
            out.reopened = { closed: closed.band, open: row.band, shut: shut.band, pageOpen: closed.page.h - row.page.h, pageShut: shut.page.h - closed.page.h };
          }
          // Resume agent, a person's click at its center, at the wide window.
          await resize(${JSON.stringify(WIDE)});
          out.saves = (await page()).saves;
          const resume = [...pill().querySelectorAll(".zenius-card-button")].find(b => b.textContent === "Resume agent");
          const at = center(resume);
          userClick(at.x, at.y);
          await until(() => rec.ownership === "agent" && !pill(), 15000);
          const url = () => tab.linkedBrowser.currentURI.spec;
          if (${JSON.stringify(!!mark)}) await until(() => url() === "about:blank" && !tab.linkedBrowser.canGoBack, 10000);
          await until(() => !stack().hasAttribute("zenius-band"), 5000);
          await frames();
          const b2 = browser.getBoundingClientRect();
          // The page's room: the stack below the page's top. Zen 1.27's
          // developer toolbar shows on a loopback page, not on about:blank.
          out.resumed = { ownership: rec.ownership, pill: !!pill(), url: url(), back: tab.linkedBrowser.canGoBack, band: stack().hasAttribute("zenius-band"), page: px(b2.height), room: px(stack().getBoundingClientRect().bottom - b2.top), width: px(b2.width) };
          return out;
        } finally {
          await backToUser();
        }
      `);
      // The page itself: an unmarked step's as the user left it; a secret
      // step's after the agent loads it again.
      if (mark && held.resumed?.url === "about:blank") {
        await h.call("page.goto", { space: id, page: "p1", url: `${h.base}/zoo/edit-dialog.html` });
      }
      const back = await h.chrome(`${P(id)}
        Pages.landOn(tab);
        await gZenWorkspaces.changeWorkspaceWithID(rec.uuid);
        await until(() => gBrowser.selectedTab === tab, 10000);
        try {
          const pg = await settle();
          return { viewport: pg.viewport, value: pg.value, url: pg.url };
        } finally {
          await backToUser();
        }
      `);

      // What the band was, for the run's log.
      t.diagnostic(
        held.rows.map(r => `${r.size} ${r.layout}: page ${r.page.w}x${r.page.h}, pill ${r.pill.w}x${r.pill.h}, band ${r.band}${r.toolbar ? ", Zen's toolbar above" : ""}`).join("; ") +
          `; before the hold ${before.page.w}x${before.page.h}`
      );
      if (mark === "user") {
        assert.equal(held.boxHit, "the pill's box", "the person ticks the pill's own box");
      }
      assert.deepEqual(held.marked, mark ? { secret: true, by: mark, box: true } : { secret: false, by: null, box: false }, "the step's mark as the hold begins");
      let saves = 0;
      for (const row of held.rows) {
        const where = `${row.size} ${row.layout}`;
        assert.equal(row.hit, "page", `${where}: the window's hit test at Save's center finds the page's <browser>`);
        assert.equal(row.saveInPage, true, `${where}: Save lies in the page's viewport`);
        assert.equal(row.pressed, "save", `${where}: the person's press reached Save`);
        assert.equal(row.saved, 1, `${where}: a person's click there saves, before Resume agent`);
        assert.deepEqual(row.lastSave, { value: TEXT, submitter: "save", trusted: true }, `${where}: Save sent it, with the person's text`);
        saves += row.saved;
        assert.equal(row.holds, true, `${where}: the click didn't press Resume agent`);
        assert.deepEqual(row.mark, held.marked, `${where}: the click didn't tick or untick the box`);
        // The band: the page ends 16 px above the pill, which keeps its place.
        assert.ok(row.clear >= GAP - 1 && row.clear <= GAP + 1, `${where}: the page ends ${GAP} px above the pill (${row.clear})`);
        assert.ok(Math.abs(row.margin - GAP) <= 0.5, `${where}: the pill ends ${GAP} px above the content area's end (${row.margin})`);
        assert.ok(Math.abs(row.band - (row.pill.h + 2 * GAP)) <= 1, `${where}: the band is the pill's height and its margins (${row.band}, the pill ${row.pill.h})`);
        assert.equal(row.centered, true, `${where}: the pill is centered on the page`);
        assert.deepEqual(row.layer, { top: 0, end: 0 }, `${where}: the pill's layer keeps the stack, from the page's top to the end`);
        assert.ok(Math.abs(row.page.h - (row.room - row.band)) <= 0.5, `${where}: the page is the band shorter than its room (${row.page.h} of ${row.room})`);
      }
      assert.equal(held.rows.length, 5, `every size and layout ran, and the note opened: ${JSON.stringify(held.rows.map(r => [r.size, r.layout, r.hit, r.holds]))}`);
      const wide = held.rows.find(r => r.size === WIDE.join("x"));
      assert.ok(Math.abs(wide.page.h - (before.page.h - wide.band)) <= 0.5, `the page is the band shorter than before the hold (${before.page.h}, then ${wide.page.h})`);
      const narrow = held.rows.find(r => r.size === NARROW.join("x"));
      assert.ok(narrow.page.w < 480, `the narrow page is under 480 px (${narrow.page.w})`);
      assert.equal(narrow.pill.stacked, true, "the narrow page's pill stacks");
      // The band follows the pill's real height: its note opened, then shut.
      const open = held.rows.find(r => r.size === "narrow, note open");
      assert.equal(held.question, "the pill", "the person's click on the '?' lands on the pill");
      assert.ok(open.pill.h > narrow.pill.h, `the open note grows the pill (${narrow.pill.h}, then ${open.pill.h})`);
      assert.ok(held.reopened.open > held.reopened.closed && Math.abs(held.reopened.pageOpen - (held.reopened.open - held.reopened.closed)) <= 0.5, `the band grows with it, and the page shrinks as much: ${JSON.stringify(held.reopened)}`);
      assert.ok(held.reopened.shut === held.reopened.closed && Math.abs(held.reopened.pageShut) <= 0.5, `the band and the page come back as the note shuts: ${JSON.stringify(held.reopened)}`);
      assert.equal(held.saves, saves, "every save happened before Resume agent");

      const { back: history, room, page: height, ...resumed } = held.resumed;
      assert.deepEqual(
        resumed,
        { ownership: "agent", pill: false, url: mark ? "about:blank" : `${h.base}/zoo/edit-dialog.html`, band: false, width: before.page.w },
        mark ? "Resume agent blanks the secret step's tab, and the band goes" : "Resume agent leaves the unmarked step's page, and the band goes"
      );
      assert.equal(height, room, "the page fills its room again");
      if (mark) {
        assert.equal(history, false, "the blanked tab has no history");
      }
      assert.deepEqual(back.viewport, before.viewport, "the page's viewport has its height back");
      if (!mark) {
        assert.equal(back.value, TEXT, "the unmarked page keeps what the person typed");
      }
    } finally {
      await end(id);
    }
  });
}

test("while a band holds, the agent's cursor stays on its page point: its layer keeps the page's origin, and a point just above the band is where the cursor's tip is", async () => {
  const { id } = await h.createSpace({ name: `UI hold band, cursor ${run}` });
  try {
    await h.call("page.goto", { space: id, page: "p1", url: `${h.base}/zoo/edit-dialog.html` });
    const out = await h.chrome(`${P(id)}
      Pages.landOn(tab);
      await gZenWorkspaces.changeWorkspaceWithID(rec.uuid);
      await until(() => gBrowser.selectedTab === tab, 10000);
      const ID = "zenius-test-band";
      try {
        win.resizeTo(${WIDE[0]}, ${WIDE[1]});
        await until(() => win.outerWidth === ${WIDE[0]} && win.outerHeight === ${WIDE[1]}, 5000);
        const free = await settle();
        // A hold pill's band where the agent may still draw: a test pill
        // with band, on a page the agent has.
        const el = N.showNotice(tab, ID, {
          title: "Agent needs you",
          detail: "a test pill",
          note: "A pill that keeps its band, as a hold pill does.",
          buttons: [{ label: "Resume agent", primary: true, onClick() {} }],
          band: true,
        });
        await until(() => stack().hasAttribute("zenius-band"), 5000);
        const pg = await settle();
        const point = { x: 120, y: pg.viewport[1] - 10 };
        await C.moveCursor(tab, point, { label: "Click Save", kind: "click" });
        await until(() => C.cursorState(tab)?.inDom, 5000);
        const cursor = stack().querySelector(":scope > .zenius-cursor-layer > .zenius-cursor");
        const layer = cursor.parentElement.getBoundingClientRect();
        const m = new win.DOMMatrix(win.getComputedStyle(cursor).transform);
        const b = browser.getBoundingClientRect();
        const c = el.getBoundingClientRect();
        const res = {
          shrunk: free.viewport[1] - pg.viewport[1],
          band: parseFloat(stack().style.getPropertyValue("--zenius-band")),
          pill: c.height,
          origin: [layer.left - b.left, layer.top - b.top],
          tip: [layer.left + m.e - (b.left + point.x), layer.top + m.f - (b.top + point.y)],
          aboveBand: layer.top + m.f < b.bottom,
        };
        N.removeNotice(tab, ID);
        await until(() => !stack().hasAttribute("zenius-band"), 5000);
        res.after = (await settle()).viewport[1] - free.viewport[1];
        return res;
      } finally {
        N.removeNotice(tab, ID);
        C.forgetCursor?.(tab);
        await backToUser();
      }
    `);
    assert.ok(Math.abs(out.band - (out.pill + 2 * GAP)) <= 1, `the test pill keeps its band (${out.band}, the pill ${out.pill})`);
    assert.ok(Math.abs(out.shrunk - out.band) <= 1, `the page's viewport is the band shorter (${out.shrunk})`);
    assert.deepEqual(out.origin, [0, 0], "the cursor's layer starts where the page does");
    assert.ok(Math.abs(out.tip[0]) <= 0.5 && Math.abs(out.tip[1]) <= 0.5, `the cursor's tip is on its page point (${out.tip})`);
    assert.equal(out.aboveBand, true, "a point at the page's end draws above the band");
    assert.equal(out.after, 0, "the page's viewport has its height back once the pill goes");
  } finally {
    await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
  }
});

test("while a band holds, the watch chip keeps the page area's top left corner, clear of the band, and a click at the page's top center reaches the page", async () => {
  let id;
  try {
    ({ id } = await handOff("UI hold band, watch chip"));
    const out = await h.chrome(`${P(id)}
      const doc = win.document;
      const expanded = Services.prefs.prefHasUserValue("zen.view.sidebar-expanded") ? Services.prefs.getBoolPref("zen.view.sidebar-expanded") : null;
      try {
        // The chip shows where the strip can't be read: a collapsed sidebar.
        Services.prefs.setBoolPref("zen.view.sidebar-expanded", false);
        await until(() => doc.documentElement.getAttribute("zen-sidebar-expanded") !== "true", 5000);
        await UI.watch(rec);
        await until(() => UI.watching(win) === rec.id && gBrowser.selectedTab === tab && !!pill(), 10000);
        await sleep(400);
        await settle();
        const chip = doc.getElementById("zenius-watch-pill");
        const area = doc.getElementById("tabbrowser-tabpanels").getBoundingClientRect();
        const r = chip && !chip.hidden ? chip.getBoundingClientRect() : null;
        const b = browser.getBoundingClientRect();
        return {
          band: stack().hasAttribute("zenius-band"),
          shown: !!r,
          corner: !!r && r.left - area.left >= 0 && r.left - area.left < 20 && r.top - area.top >= 0 && r.top - area.top < 20,
          clearOfBand: !!r && r.bottom < b.bottom,
          topCenter: landsOn(b.left + b.width / 2, b.top + 20),
        };
      } finally {
        await UI.stopWatching(win, { back: false });
        if (expanded === null) Services.prefs.clearUserPref("zen.view.sidebar-expanded");
        else Services.prefs.setBoolPref("zen.view.sidebar-expanded", expanded);
        await until(() => doc.documentElement.getAttribute("zen-sidebar-expanded") === "true", 5000).catch(() => {});
        await backToUser();
      }
    `);
    assert.deepEqual(out, { band: true, shown: true, corner: true, clearOfBand: true, topCenter: "page" });
  } finally {
    await end(id);
  }
});

test("the band goes whenever the hold ends, not only at Resume agent: at the agent's own takeOver, and at the user's Stop, which ends the task and leaves its page", async () => {
  let id;
  // The page's stack, looked up once: a stopped task's page is the user's.
  const state = `{
    const at = win.__zuBandStack;
    const b = at.querySelector(":scope > browser").getBoundingClientRect();
    const s = at.getBoundingClientRect();
    return { band: at.hasAttribute("zenius-band"), gap: Math.round(s.bottom - b.bottom) };
  }`;
  const gone = `{
    const at = win.__zuBandStack;
    const end = Date.now() + 5000;
    while (at.hasAttribute("zenius-band") && Date.now() < end) await new Promise(r => win.setTimeout(r, 25));
    await new Promise(r => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));
  }`;
  try {
    ({ id } = await handOff("UI hold band, other ends"));
    const on = [];
    const off = [];
    const show = `${P(id)}
      await showTask();
      await settle();
      win.__zuBandStack = stack();
      ${state}
    `;
    on.push(await h.chrome(show));
    // The agent's own way back, on a step no mark holds.
    await h.call("spaces.takeOver", { space: id });
    off.push(await h.chrome(gone + state));
    await h.call("spaces.handOff", { space: id });
    on.push(await h.chrome(show));
    // The user's Stop, as the tasks panel's: the task ends, its page stays.
    off.push(await h.chrome(`${P(id)} UI.stopByUser(rec); ${gone} ${state}`));
    assert.deepEqual(on, [{ band: true, gap: on[0].gap }, { band: true, gap: on[0].gap }], "the band holds while the user does");
    assert.ok(on[0].gap > 2 * GAP, `the band is there (${on[0].gap} px)`);
    assert.deepEqual(off, [
      { band: false, gap: 0 },
      { band: false, gap: 0 },
    ]);
  } finally {
    await h
      .chrome(`
        const stack = win.__zuBandStack;
        delete win.__zuBandStack;
        const tab = stack && gBrowser.getTabForBrowser(stack.querySelector(":scope > browser"));
        if (gZenWorkspaces.activeWorkspace !== ${JSON.stringify(userWs)}) await gZenWorkspaces.changeWorkspaceWithID(${JSON.stringify(userWs)});
        if (tab?.isConnected) gBrowser.removeTab(tab, { animate: false });
      `)
      .catch(() => {});
    await end(id);
  }
});
