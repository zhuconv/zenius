// Dragging a hold pill (issue #14). The pill of a hand-off or a Take over
// floats over the page, which keeps its whole height, at the bottom center,
// and the user drags it off whatever it covers, such as an app's Save at
// the page's bottom edge (notices.sys.mjs, the `movable` option). The
// report: after a secret hand-off, the pill hid a web app's Save at the
// bottom of its edit dialog; a click aimed at Save pressed Resume agent,
// which blanked the page with the edit unsaved, and on an unmarked step one
// ticked "Shows a secret".
//
// On an app's edit dialog whose Save sits at the bottom (a bar fixed to the
// bottom edge, Save centered, and a tall modal with its footer pinned;
// fixtures/pages/edit-dialog.html), at 1440x900 and on a page under 480 px
// wide:
// - the page keeps its height, and the pill opens at the bottom center,
//   16 px above the content area's end, over the bar's Save;
// - a person's drag from the pill's title moves it, at its size, and their
//   click on Save then saves; the drag pressed nothing, in the page or on
//   the pill, and left the page's field focused;
// - a drag that an edge holds, ending with the pointer on Resume agent, on
//   the box, or past the pill on the page, presses none of them, and a press
//   on Resume agent or the box, released off it, drags nothing;
// - arrow keys move it while Resume agent or the box has the keyboard's
//   focus, 16 px a press, 64 with Shift; the page's own script moves
//   nothing, and the agent's own mouse waits while the user holds the task;
// - it stays 8 px inside the content area at every edge, comes back in as
//   the window shrinks, and back to the user's place as it grows; a refill
//   keeps its place; the next hold opens at the bottom center, as does the
//   user's Take over, whose place outlasts the agent's hand-off during it
//   (the hold stays theirs); a permission hold's pill doesn't move;
// - Resume agent still blanks a secret step's tab after a drag.
// (devtoolbar.test.mjs drags it in a split: it stays inside its pane.)
//
// Clicks, drags and keys are a person's: mouse events through the parent
// window (isDOMEventSynthesized false), as takeover.test.mjs's userClick
// sends them, and keys through a text input processor.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { prelude, setup } from "./lib.mjs";
import { untilTakesInput } from "../lib/user-input.mjs";

const WIDE = [1440, 900];
// Under 480 px of page beside Zen's expanded sidebar: the pill's container
// query stacks its parts.
const NARROW = [640, 600];
// The bar first: the pill at the bottom center covers its Save.
const LAYOUTS = ["bar", "modal"];
const TEXT = "Synthetic item one";
// Long enough that the pill's note is cut on the narrow page, with its '?'.
const MESSAGE = "Edit the synthetic item: give it the name from the brief, then save it and come back here";
// The layer's padding: an unmoved pill's margin from the content area's end
// (zenius-ux.css); and a moved pill's margin from every edge (notices.sys.mjs).
const GAP = 16;
const EDGE = 8;
const run = Date.now().toString(36).slice(-5);
let h;
let userWs;
let geometry;

// The page as its privileged actor reads it, two frames after any change:
// its viewport, Save's and the field's rects in its CSS px, its saves, and
// what it heard of the mouse.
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
    focused: doc.activeElement?.id || null,
    saves: Number(root.dataset.saves ?? 0),
    lastSave: root.dataset.lastSave ? JSON.parse(root.dataset.lastSave) : null,
    pressed: root.dataset.pressed ? JSON.parse(root.dataset.pressed) : [],
    heard: root.dataset.heard ? JSON.parse(root.dataset.heard) : [],
  };
`;
// The page's own script (its world, not the privileged actor's): a drag by
// script at arg, a point in its px, and arrow keys at its focus and there.
const PAGE_SCRIPT = `
  const el = document.elementFromPoint(arg.x, arg.y) || document.body;
  const pointer = (type, x, y, buttons) =>
    el.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons, clientX: x, clientY: y, bubbles: true, cancelable: true, composed: true }));
  pointer("pointerdown", arg.x, arg.y, 1);
  pointer("pointermove", arg.x - 100, arg.y - 100, 1);
  pointer("pointerup", arg.x - 100, arg.y - 100, 0);
  for (const target of [document.activeElement || document.body, el]) {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", code: "ArrowUp", keyCode: 38, bubbles: true, cancelable: true }));
  }
  return el.id || el.localName;
`;
const SET_LAYOUT = `
  actor.contentWindow.document.documentElement.dataset.layout = arg;
  return arg;
`;

/** Chrome helpers for the task `space`'s page p1, after the suite's prelude. */
const P = space => `${prelude(space)}
  const N = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
  const Pages = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/pages.sys.mjs");
  const userWs = ${JSON.stringify(userWs)};
  const pill = () => N.noticeElement(tab, "zenius-control");
  const box = () => pill()?.querySelector(".zenius-card-toggle > input") ?? null;
  const resume = () => [...(pill()?.querySelectorAll(".zenius-card-button") ?? [])].find(b => b.textContent === "Resume agent") ?? null;
  const title = () => pill()?.querySelector(".zenius-card-title") ?? null;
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
  // What has the window's keyboard focus: the page (its <browser>), or a
  // part of a pill.
  const focusedWhere = () => {
    const el = Services.focus.getFocusedElementForWindow(win, true, {});
    if (!el) return "nothing";
    if (el === browser) return "page";
    const card = el.closest?.(".zenius-card");
    if (!card) return el.localName + (el.id ? "#" + el.id : "");
    return card.dataset.value + ": " + (el.type === "checkbox" ? "the box" : el.textContent);
  };
  // A person's mouse, through the parent as OS input comes, wherever it lands.
  const mouse = (type, x, y, buttons) => win.synthesizeMouseEvent(type, x, y, { button: 0, buttons, clickCount: type === "mousemove" ? 0 : 1 }, { isDOMEventSynthesized: false });
  const userClick = (x, y) => {
    mouse("mousedown", x, y, 1);
    mouse("mouseup", x, y, 0);
  };
  // A person's drag: a press at from, a move in eight steps, a frame each,
  // to to, and the release there unless asked to hold it.
  const userDrag = async (from, to, { release = true } = {}) => {
    mouse("mousedown", from.x, from.y, 1);
    for (let i = 1; i <= 8; i++) {
      mouse("mousemove", from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8, 1);
      await frames();
    }
    if (release) {
      mouse("mouseup", to.x, to.y, 0);
      await frames();
    }
  };
  // A person's keys, through a text input processor.
  const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  tip.beginInputTransactionForTests(win);
  const typeText = text => {
    for (const key of text) {
      const ev = new win.KeyboardEvent("", { key });
      tip.keydown(ev);
      tip.keyup(ev);
    }
  };
  const ARROW_CODES = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
  const arrow = (key, shift = false) => {
    const sh = new win.KeyboardEvent("", { key: "Shift", code: "ShiftLeft", keyCode: 16 });
    if (shift) tip.keydown(sh);
    const ev = new win.KeyboardEvent("", { key, code: key, keyCode: ARROW_CODES[key] });
    tip.keydown(ev);
    tip.keyup(ev);
    if (shift) tip.keyup(sh);
  };
  const center = el => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  // The window, the page and the pill stay the same for three looks, its
  // entrance over; then the page's viewport is its <browser>'s size.
  const settle = async () => {
    let last = "";
    for (let i = 0, same = 0; i < 120 && same < 3; i++) {
      await frames();
      const el = pill();
      if (el) await Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {})));
      const b = browser.getBoundingClientRect();
      const c = el?.getBoundingClientRect();
      const now = [win.outerWidth, win.outerHeight, b.x, b.y, b.width, b.height, c?.x, c?.y, c?.width, c?.height].join();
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
  // To a tenth of a px, and never -0.
  const px = v => Math.round(v * 10) / 10 + 0;
  // Where the pill sits in its layer, the content area: its top left, its
  // size, its gaps to the layer's right and bottom, whether it's centered,
  // and whether the user moved it.
  const where = () => {
    const el = pill();
    const c = el.getBoundingClientRect();
    const l = el.parentElement.getBoundingClientRect();
    return {
      x: px(c.left - l.left),
      y: px(c.top - l.top),
      w: px(c.width),
      h: px(c.height),
      right: px(l.right - c.right),
      bottom: px(l.bottom - c.bottom),
      centered: Math.abs(c.left + c.width / 2 - (l.left + l.width / 2)) <= 1,
      moved: el.hasAttribute("moved"),
      movable: el.hasAttribute("movable"),
    };
  };
  // Where everything sits: the page, the pill in its layer, the page's Save
  // in window px and what a click at its center lands on.
  const look = async () => {
    const pg = await settle();
    const b = browser.getBoundingClientRect();
    const l = pill().parentElement.getBoundingClientRect();
    const z = browser.fullZoom || 1;
    const save = { x: b.x + pg.save.x * z, y: b.y + pg.save.y * z, w: pg.save.w * z, h: pg.save.h * z };
    const at = { x: save.x + save.w / 2, y: save.y + save.h / 2 };
    return {
      band: stack().hasAttribute("zenius-band"),
      page: { w: px(b.width), h: px(b.height) },
      viewport: pg.viewport,
      layerIsPage: [l.left - b.left, l.top - b.top, l.right - b.right, l.bottom - b.bottom].every(d => Math.abs(d) <= 0.5),
      pill: where(),
      stacked: pill().hasAttribute("stacked"),
      save,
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
 * the window at `size` and the page's viewport before the hold.
 *
 * @param {string} name
 * @param {number[]} size
 * @param {{secret?: boolean}} [options]
 */
async function handOff(name, size, { secret = false } = {}) {
  const { id } = await h.createSpace({ name: `${name} ${run}` });
  await h.call("page.goto", { space: id, page: "p1", url: `${h.base}/zoo/edit-dialog.html` });
  const before = await h.chrome(`${P(id)}
    Pages.landOn(tab);
    await gZenWorkspaces.changeWorkspaceWithID(rec.uuid);
    await until(() => gBrowser.selectedTab === tab, 10000);
    win.resizeTo(${size[0]}, ${size[1]});
    await until(() => win.outerWidth === ${size[0]} && win.outerHeight === ${size[1]}, 5000);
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

/** a is b, give or take a px. */
const near = (a, b, by = 1) => Math.abs(a - b) <= by;

for (const size of [WIDE, NARROW]) {
  const at = size.join("x");
  test(`a hand-off at ${at}: the page keeps its whole height; the pill opens at the bottom center, ${GAP} px above the content area's end, over the bar's Save; a person drags it off by its title, at its size, with nothing pressed and the page's field still focused, and their click on Save then saves; so does the modal's`, async t => {
    let id;
    try {
      let before;
      ({ id, before } = await handOff(`UI hold drag, ${at}`, size));
      const held = await h.chrome(`${P(id)}
        await showTask();
        const out = { rows: [], marked: null };
        try {
          // The pill arms 400 ms after it shows, and Gecko takes a person's
          // input only some time after the page's load.
          await sleep(450);
          ${untilTakesInput("browser.browsingContext")}
          await settle();
          out.marked = mark();
          // The person clicks into the field and types.
          const pg = await settle();
          const b = browser.getBoundingClientRect();
          userClick(b.x + pg.field.x + pg.field.w / 2, b.y + pg.field.y + pg.field.h / 2);
          await sleep(150);
          typeText(${JSON.stringify(TEXT)});
          for (let i = 0; i < 40 && (await page()).value !== ${JSON.stringify(TEXT)}; i++) await sleep(50);
          for (const layout of ${JSON.stringify(LAYOUTS)}) {
            await setLayout(layout);
            const row = { layout, ...(await look()) };
            out.rows.push(row);
            if (row.hit !== "page") {
              // The person drags the pill up by its title, till its end is
              // 16 px above Save's top.
              const was = await page();
              const from = center(title());
              row.grab = landsOn(from.x, from.y);
              row.dy = -Math.ceil(pill().getBoundingClientRect().bottom - row.save.y + 16);
              await userDrag(from, { x: from.x, y: from.y + row.dy });
              await sleep(100);
              const now = await page();
              row.dragged = await look();
              row.after = { heard: now.heard.slice(was.heard.length), saves: now.saves - was.saves, value: now.value, focused: now.focused, chrome: focusedWhere(), holds: holds(), mark: mark() };
            }
            // A person's click at Save's center.
            const spot = (row.dragged ?? row).at;
            row.hitThen = landsOn(spot.x, spot.y);
            const was = await page();
            userClick(spot.x, spot.y);
            let now = was;
            for (let i = 0; i < 40 && holds() && now.saves === was.saves; i++) {
              await sleep(50);
              now = await page();
            }
            Object.assign(row, { saved: now.saves - was.saves, lastSave: now.lastSave, pressed: now.pressed.at(-1) ?? null, holds: holds(), mark: mark() });
            if (!row.holds) return out;
          }
          return out;
        } finally {
          await backToUser();
        }
      `);
      t.diagnostic(
        held.rows
          .map(r => `${at} ${r.layout}: page ${r.page.w}x${r.page.h}, pill ${r.pill.w}x${r.pill.h} at ${r.pill.x},${r.pill.y}, Save under ${r.hit}${r.dragged ? `, dragged ${r.dy} px to ${r.dragged.pill.x},${r.dragged.pill.y}` : ""}`)
          .join("; ")
      );
      assert.equal(held.rows.length, LAYOUTS.length, `every layout ran: ${JSON.stringify(held.rows.map(r => [r.layout, r.hit, r.holds]))}`);
      const [bar] = held.rows;
      // As the hold begins: the page keeps its height, the pill floats at
      // the bottom center, over the bar's Save.
      assert.deepEqual(bar.viewport, before.viewport, "the page keeps its whole height while the user holds the task");
      assert.equal(bar.band, false, "no band under the page");
      assert.equal(bar.layerIsPage, true, "the pill's layer is the page's area");
      assert.deepEqual({ movable: bar.pill.movable, moved: bar.pill.moved, centered: bar.pill.centered }, { movable: true, moved: false, centered: true }, "the hold pill can be dragged, and opens centered");
      assert.ok(near(bar.pill.bottom, GAP, 0.5), `the pill ends ${GAP} px above the content area's end (${bar.pill.bottom})`);
      assert.notEqual(bar.hit, "page", "the pill covers the bar's Save");
      if (size === NARROW) {
        assert.ok(bar.page.w < 480, `the narrow page is under 480 px (${bar.page.w})`);
        assert.equal(bar.stacked, true, "the narrow page's pill stacks");
      }
      for (const row of held.rows) {
        const where = `${at} ${row.layout}`;
        if (row.dragged) {
          assert.equal(row.grab, "the pill", `${where}: the person grabs the pill by its title, not a control`);
          assert.equal(row.dragged.hit, "page", `${where}: dragged off, the pill leaves Save to the page`);
          assert.deepEqual({ w: row.dragged.pill.w, h: row.dragged.pill.h }, { w: row.pill.w, h: row.pill.h }, `${where}: the pill keeps its size`);
          assert.ok(near(row.dragged.pill.x, row.pill.x) && near(row.dragged.pill.y, row.pill.y + row.dy), `${where}: the pill moved with the pointer (${JSON.stringify([row.pill, row.dy, row.dragged.pill])})`);
          assert.equal(row.dragged.pill.moved, true, `${where}: the pill is where the user put it`);
          assert.deepEqual(row.dragged.viewport, before.viewport, `${where}: the page keeps its height`);
          assert.deepEqual(row.after.heard, [], `${where}: the page heard nothing of the drag`);
          assert.equal(row.after.saves, 0, `${where}: the drag saved nothing`);
          assert.equal(row.after.holds, true, `${where}: the drag didn't press Resume agent`);
          assert.deepEqual(row.after.mark, held.marked, `${where}: the drag didn't tick the box`);
          assert.deepEqual({ focused: row.after.focused, chrome: row.after.chrome, value: row.after.value }, { focused: "name", chrome: "page", value: TEXT }, `${where}: the page's field keeps the keyboard, and what the person typed`);
        }
        assert.equal(row.hitThen, "page", `${where}: the window's hit test at Save's center finds the page`);
        assert.equal(row.pressed, "save", `${where}: the person's press reached Save`);
        assert.equal(row.saved, 1, `${where}: a person's click there saves`);
        assert.deepEqual(row.lastSave, { value: TEXT, submitter: "save", trusted: true }, `${where}: Save sent it, with the person's text`);
        assert.equal(row.holds, true, `${where}: the click didn't press Resume agent`);
        assert.deepEqual(row.mark, held.marked, `${where}: the click didn't tick the box`);
      }
      assert.ok(bar.dragged, "the bar's Save took a drag first");
    } finally {
      await end(id);
    }
  });
}

test("a drag presses nothing, wherever it ends: one by the pill's title that an edge holds, with the pointer ending on Resume agent, on the box, or past the pill on the page, presses none of them, and the page's field keeps the keyboard; a press on Resume agent or on the box, released off it, drags nothing and presses nothing", async () => {
  let id;
  try {
    ({ id } = await handOff("UI hold drag, presses", WIDE));
    const out = await h.chrome(`${P(id)}
      await showTask();
      // Gecko's own drag and drop stays out of a drag of the pill: a
      // dragstart would go up through Zen's window to its own handlers.
      const dragstarts = [];
      const heardDragStart = event => dragstarts.push(event.target?.nodeName ?? "?");
      win.addEventListener("dragstart", heardDragStart, true);
      try {
        await sleep(450);
        ${untilTakesInput("browser.browsingContext")}
        // The person clicks into the field.
        const pg = await settle();
        const b = browser.getBoundingClientRect();
        userClick(b.x + pg.field.x + pg.field.w / 2, b.y + pg.field.y + pg.field.h / 2);
        await sleep(150);
        await settle();
        const res = { marked: mark(), drags: [], presses: [] };
        const layer = () => pill().parentElement.getBoundingClientRect();
        // The pointer's way from the title to land on a target with the
        // pill held at an edge, on one axis: the pill goes till the edge
        // holds it (lo toward the start, hi toward the end), and the pointer
        // goes on by the target's distance from the title.
        const push = (rel, lo, hi) => (Math.abs(rel) <= 4 ? 0 : rel > 0 ? hi + rel : lo + rel);
        const dragOnto = async (name, target) => {
          const l = layer();
          const c = pill().getBoundingClientRect();
          const from = center(title());
          let to;
          if (target) {
            const at = center(target());
            to = {
              x: from.x + push(at.x - from.x, l.left + ${EDGE} - c.left, l.right - ${EDGE} - c.right),
              y: from.y + push(at.y - from.y, l.top + ${EDGE} - c.top, l.bottom - ${EDGE} - c.bottom),
            };
          } else {
            // Past the pill's left edge, in the content area's last 8 px.
            to = { x: l.left + 4, y: from.y };
          }
          const was = await page();
          const grab = landsOn(from.x, from.y);
          const ds = dragstarts.length;
          await userDrag(from, to, { release: false });
          const landed = landsOn(to.x, to.y);
          mouse("mouseup", to.x, to.y, 0);
          await frames();
          await sleep(150);
          const now = await page();
          res.drags.push({ name, grab, landed, pill: where(), holds: holds(), mark: mark(), heard: now.heard.slice(was.heard.length), saves: now.saves - was.saves, focused: now.focused, chrome: focusedWhere(), dragstarts: dragstarts.slice(ds) });
        };
        await dragOnto("Resume agent", resume);
        await dragOnto("the box", box);
        await dragOnto("the page", null);
        // A press on a control, released off the pill on the page's right
        // (the pill is at its left now).
        const pressOff = async (name, target) => {
          const before = where();
          const from = center(target());
          const to = { x: layer().right - 40, y: from.y };
          const was = await page();
          const grab = landsOn(from.x, from.y);
          const ds = dragstarts.length;
          await userDrag(from, to);
          await sleep(150);
          const now = await page();
          res.presses.push({ name, grab, before, pill: where(), holds: holds(), mark: mark(), heard: now.heard.slice(was.heard.length), saves: now.saves - was.saves, dragstarts: dragstarts.slice(ds) });
        };
        await pressOff("Resume agent", resume);
        await pressOff("the box", box);
        return res;
      } finally {
        win.removeEventListener("dragstart", heardDragStart, true);
        await backToUser();
      }
    `);
    assert.deepEqual(out.marked, { secret: false, by: null, box: false }, "an unmarked step, its box unticked");
    const lands = { "Resume agent": "the pill's Resume agent", "the box": "the pill's box", "the page": "page" };
    for (const d of out.drags) {
      assert.equal(d.grab, "the pill", `the drag toward ${d.name} starts on the pill's title`);
      assert.equal(d.landed, lands[d.name], `the drag's pointer ends on ${d.name}`);
      assert.equal(d.holds, true, `a drag ending on ${d.name} doesn't press Resume agent`);
      assert.deepEqual(d.mark, out.marked, `a drag ending on ${d.name} doesn't tick the box`);
      assert.deepEqual(d.heard, [], `the page hears nothing of a drag ending on ${d.name}`);
      assert.equal(d.saves, 0);
      assert.deepEqual({ focused: d.focused, chrome: d.chrome }, { focused: "name", chrome: "page" }, `after a drag ending on ${d.name}, the page's field keeps the keyboard`);
      assert.equal(d.pill.moved, true);
      assert.deepEqual(d.dragstarts, [], `a drag ending on ${d.name} starts no drag and drop of Gecko's own`);
    }
    // The edges held the pill 8 px inside the content area.
    const [onResume, , onPage] = out.drags;
    assert.ok(near(onResume.pill.right, EDGE) || near(onResume.pill.x, EDGE), `the pill stops ${EDGE} px inside an edge (${JSON.stringify(onResume.pill)})`);
    assert.ok(near(onPage.pill.x, EDGE), `the pill stops ${EDGE} px inside the content area's left edge (${onPage.pill.x})`);
    for (const p of out.presses) {
      assert.equal(p.grab, lands[p.name], `the press is on ${p.name}`);
      assert.deepEqual({ x: p.pill.x, y: p.pill.y }, { x: p.before.x, y: p.before.y }, `a press on ${p.name} drags nothing`);
      assert.equal(p.holds, true, `a press on ${p.name}, released off it, doesn't press Resume agent`);
      assert.deepEqual(p.mark, out.marked, `a press on ${p.name}, released off it, doesn't tick the box`);
      assert.deepEqual(
        p.heard.filter(e => !e.startsWith("mouseup:")),
        [],
        `the page hears no press or click, only the release over it (${p.heard})`
      );
      assert.equal(p.saves, 0);
    }
  } finally {
    await end(id);
  }
});

test("the click a drag makes presses nothing where Gecko sends it elsewhere: with dom.w3c_pointer_events.dispatch_click_on_pointer_capturing_element off, a drag ending on Resume agent or on the box presses neither; nor does one whose main button is released while another is down, its click coming during the drag, with that pref off or on", async () => {
  let id;
  try {
    ({ id } = await handOff("UI hold drag, clicks", WIDE));
    const out = await h.chrome(`${P(id)}
      await showTask();
      const PREF = "dom.w3c_pointer_events.dispatch_click_on_pointer_capturing_element";
      const had = Services.prefs.prefHasUserValue(PREF);
      const was = Services.prefs.getBoolPref(PREF, true);
      // The right button's press asks for a context menu: none opens here.
      const noMenu = event => event.preventDefault();
      win.addEventListener("contextmenu", noMenu, true);
      try {
        await sleep(450);
        await settle();
        const res = { marked: mark(), drags: [] };
        const layer = () => pill().parentElement.getBoundingClientRect();
        const push = (rel, lo, hi) => (Math.abs(rel) <= 4 ? 0 : rel > 0 ? hi + rel : lo + rel);
        // The pointer's way from the title onto a target, with an edge
        // holding the pill (as in "a drag presses nothing").
        const wayOnto = target => {
          const l = layer();
          const c = pill().getBoundingClientRect();
          const from = center(title());
          const at = center(target());
          return [from, {
            x: from.x + push(at.x - from.x, l.left + ${EDGE} - c.left, l.right - ${EDGE} - c.right),
            y: from.y + push(at.y - from.y, l.top + ${EDGE} - c.top, l.bottom - ${EDGE} - c.bottom),
          }];
        };
        const button = (type, x, y, which, buttons) => win.synthesizeMouseEvent(type, x, y, { button: which, buttons, clickCount: 1 }, { isDOMEventSynthesized: false });
        // Once a drag pressed Resume agent the pill is gone: the rows so far say so.
        drags: for (const [pref, second] of [[false, false], [false, true], [true, true]]) {
          Services.prefs.setBoolPref(PREF, pref);
          for (const [name, target] of [["Resume agent", resume], ["the box", box]]) {
            const [from, to] = wayOnto(target);
            const before = await page();
            await userDrag(from, to, { release: false });
            const landed = landsOn(to.x, to.y);
            if (second) {
              // The right button goes down, the main one comes up first.
              button("mousedown", to.x, to.y, 2, 3);
              await frames();
              button("mouseup", to.x, to.y, 0, 2);
              await frames();
              await sleep(100);
              button("mouseup", to.x, to.y, 2, 0);
            } else {
              mouse("mouseup", to.x, to.y, 0);
            }
            await frames();
            await sleep(150);
            const now = await page();
            res.drags.push({ pref, second, name, landed, holds: holds(), mark: mark(), heard: now.heard.slice(before.heard.length), saves: now.saves - before.saves, dragging: !!pill()?.hasAttribute("dragging") });
            if (!holds()) {
              break drags;
            }
          }
        }
        return res;
      } finally {
        win.removeEventListener("contextmenu", noMenu, true);
        if (had) Services.prefs.setBoolPref(PREF, was);
        else Services.prefs.clearUserPref(PREF);
        await backToUser();
      }
    `);
    assert.deepEqual(out.marked, { secret: false, by: null, box: false }, "an unmarked step, its box unticked");
    const lands = { "Resume agent": "the pill's Resume agent", "the box": "the pill's box" };
    for (const d of out.drags) {
      const what = `${d.second ? "a drag released with the right button down" : "a drag"} ending on ${d.name}, the pref ${d.pref ? "on" : "off"}`;
      assert.equal(d.landed, lands[d.name], `${what}: the pointer ends there`);
      assert.equal(d.holds, true, `${what} doesn't press Resume agent`);
      assert.deepEqual(d.mark, out.marked, `${what} doesn't tick the box`);
      assert.deepEqual(d.heard, [], `the page hears nothing of ${what}`);
      assert.equal(d.saves, 0);
      assert.equal(d.dragging, false, `${what} is over`);
    }
    assert.equal(out.drags.length, 6, "six drags, with the pref off and on");
  } finally {
    await end(id);
  }
});

test(`the '?' opens and shuts its note under a person's mouse, and a press on it that moves off drags nothing; a hold that changes in place (the agent's hand-off becoming its hold for a sign-in, then the user's Take over) opens its pill at the bottom center again, ${GAP} px up, though the user moved it`, async () => {
  let id;
  try {
    ({ id } = await handOff("UI hold drag, hands", NARROW));
    const out = await h.chrome(`${P(id)}
      await showTask();
      try {
        await sleep(450);
        await settle();
        const more = () => pill().querySelector(".zenius-card-more");
        const res = { shown: more().getClientRects().length > 0 };
        let at = center(more());
        res.under = !!win.document.elementFromPoint(at.x, at.y)?.closest(".zenius-card-more");
        userClick(at.x, at.y);
        await settle();
        res.opened = pill().hasAttribute("note-open");
        at = center(more());
        userClick(at.x, at.y);
        await settle();
        res.shut = !pill().hasAttribute("note-open");
        const before = where();
        at = center(more());
        await userDrag(at, { x: at.x - 60, y: at.y - 80 });
        await settle();
        const after = where();
        res.pressOff = { before: [before.x, before.y], after: [after.x, after.y], moved: after.moved, open: pill().hasAttribute("note-open") };
        res.hands = [];
        // Each a change the core makes (a new reason; the same one is no change).
        for (const [source, reason] of [["agent", "login"], ["user", "manual_takeover"]]) {
          const from = center(title());
          await userDrag(from, { x: from.x - 90, y: from.y - 90 });
          const moved = where();
          const was = rec.reason;
          ctx.spaces.setOwnership(rec, "agentDelegatedToUser", { source, reason });
          await settle();
          res.hands.push({ source, was, now: [rec.heldBy, rec.reason], moved: moved.moved, place: where(), title: title().textContent });
        }
        return res;
      } finally {
        await backToUser();
      }
    `);
    assert.deepEqual({ shown: out.shown, under: out.under }, { shown: true, under: true }, "the narrow pill shows its '?', and a click at its center lands on it");
    assert.equal(out.opened, true, "a person's press on the '?' opens its note");
    assert.equal(out.shut, true, "a second press shuts it");
    assert.deepEqual(out.pressOff.after, out.pressOff.before, "a press on the '?' that moves off drags nothing");
    assert.deepEqual({ moved: out.pressOff.moved, open: out.pressOff.open }, { moved: false, open: false });
    assert.deepEqual(
      out.hands.map(x => [x.was, ...x.now]),
      [
        ["manual_takeover", "agent", "login"],
        ["login", "user", "manual_takeover"],
      ],
      "each change is one the core made"
    );
    for (const x of out.hands) {
      assert.equal(x.moved, true, `the user moved the pill before the hold went to the ${x.source}'s`);
      assert.deepEqual({ moved: x.place.moved, centered: x.place.centered }, { moved: false, centered: true }, `the ${x.source}'s hold opens its pill at the bottom center (${JSON.stringify(x.place)})`);
      assert.ok(near(x.place.bottom, GAP), `${GAP} px up (${x.place.bottom})`);
    }
    assert.match(out.hands[1].title, /You're in control/, "the user's Take over shows its own pill");
  } finally {
    await end(id);
  }
});

test(`arrow keys move the pill while its Resume agent or its box has the keyboard's focus, 16 px a press and 64 with Shift, till ${EDGE} px inside the content area's edge, and press nothing; the page's own events move nothing, and the agent's own mouse waits`, async () => {
  let id;
  try {
    ({ id } = await handOff("UI hold drag, keys", WIDE));
    const out = await h.chrome(`${P(id)}
      await showTask();
      try {
        await sleep(450);
        await settle();
        const res = { marked: mark(), steps: [] };
        const press = async (on, key, shift) => {
          const was = where();
          arrow(key, shift);
          await frames();
          const now = where();
          res.steps.push({ on, key: (shift ? "Shift+" : "") + key, dx: px(now.x - was.x), dy: px(now.y - was.y), size: now.w === was.w && now.h === was.h, moved: now.moved });
        };
        Services.focus.setFocus(resume(), Services.focus.FLAG_BYKEY);
        await settle();
        res.focusOne = focusedWhere();
        await press("Resume agent", "ArrowUp", false);
        await press("Resume agent", "ArrowLeft", true);
        await press("Resume agent", "ArrowRight", false);
        await press("Resume agent", "ArrowDown", false);
        Services.focus.setFocus(box(), Services.focus.FLAG_BYKEY);
        await settle();
        res.focusTwo = focusedWhere();
        await press("the box", "ArrowUp", true);
        await press("the box", "ArrowRight", true);
        res.after = { holds: holds(), mark: mark(), focus: focusedWhere() };
        // Down till the edge holds it.
        for (let i = 0; i < 20; i++) arrow("ArrowDown", true);
        await frames();
        res.edge = where();
        // The page's own script, at the pill's title: a drag and arrow
        // keys, which stay in the page. (Chrome can't stand in for it: an
        // event that chrome dispatches is trusted, whatever made it.)
        const u = where();
        const tb = center(title());
        const b = browser.getBoundingClientRect();
        const z = browser.fullZoom || 1;
        res.titleInPage = { x: Math.round((tb.x - b.x) / z), y: Math.round((tb.y - b.y) / z) };
        res.pageTarget = await ctx.content(browser.browsingContext, "dev#evalContent", { code: ${JSON.stringify(PAGE_SCRIPT)}, arg: res.titleInPage });
        await frames();
        const v = where();
        res.pageScript = { moved: [v.x - u.x, v.y - u.y], holds: holds(), mark: mark() };
        res.last = v;
        return res;
      } finally {
        await backToUser();
      }
    `);
    assert.equal(out.focusOne, "zenius-control: Resume agent", "Resume agent has the keyboard's focus");
    const expect = [
      ["Resume agent", "ArrowUp", 0, -16],
      ["Resume agent", "Shift+ArrowLeft", -64, 0],
      ["Resume agent", "ArrowRight", 16, 0],
      ["Resume agent", "ArrowDown", 0, 16],
      ["the box", "Shift+ArrowUp", 0, -64],
      ["the box", "Shift+ArrowRight", 64, 0],
    ];
    assert.equal(out.focusTwo, "zenius-control: the box", "then the box has it");
    assert.equal(out.steps.length, expect.length);
    out.steps.forEach((s, i) => {
      const [on, key, dx, dy] = expect[i];
      assert.ok(s.on === on && s.key === key && near(s.dx, dx) && near(s.dy, dy) && s.size && s.moved, `${key} from ${on} moves the pill by ${dx},${dy} at its size (${JSON.stringify(s)})`);
    });
    assert.deepEqual(out.after, { holds: true, mark: out.marked, focus: "zenius-control: the box" }, "the keys pressed nothing and left the focus where it was");
    assert.ok(near(out.edge.bottom, EDGE), `Shift+ArrowDown stops the pill ${EDGE} px above the content area's end (${out.edge.bottom})`);
    assert.equal(typeof out.pageTarget, "string", "the page's script ran");
    assert.deepEqual(out.pageScript, { moved: [0, 0], holds: true, mark: out.marked }, `the page's own pointer events and keys at the pill's title move nothing (on its ${out.pageTarget})`);
    // The agent's own mouse, at the pill's title: refused during the hold.
    const refused = [];
    for (const [action, dx, dy] of [
      ["down", 0, 0],
      ["move", -100, -100],
      ["up", -100, -100],
    ]) {
      refused.push(
        await h.call("page.mouse", { space: id, page: "p1", action, x: out.titleInPage.x + dx, y: out.titleInPage.y + dy, options: {} }).then(
          () => "ok",
          e => e.code
        )
      );
    }
    assert.deepEqual(refused, Array(3).fill("ZEN_TASK_SPACE_USER_IN_CONTROL"), "the agent's mouse waits while the user holds the task");
    const still = await h.chrome(`${P(id)}
      await showTask();
      try {
        await settle();
        return where();
      } finally {
        await backToUser();
      }
    `);
    assert.deepEqual([still.x, still.y, still.moved], [out.last.x, out.last.y, true], "the pill stays where the user put it");
  } finally {
    await end(id);
  }
});

test(`the pill stays ${EDGE} px inside the content area at every edge, comes back in as the window shrinks and back to the user's place as it grows, and keeps its place through refills; the next hold opens at the bottom center, as does the user's Take over, whose place outlasts the agent's hand-off during it; a permission hold's pill doesn't move`, async () => {
  let id;
  try {
    ({ id } = await handOff("UI hold drag, places", WIDE));
    const grabAndMove = `
      // The person drags the pill by its title so its top left goes to (x, y)
      // in its layer.
      const moveTo = async (x, y) => {
        const l = pill().parentElement.getBoundingClientRect();
        const c = pill().getBoundingClientRect();
        const from = center(title());
        await userDrag(from, { x: from.x + (l.left + x - c.left), y: from.y + (l.top + y - c.top) });
        await sleep(100);
        return where();
      };
    `;
    const first = await h.chrome(`${P(id)} ${grabAndMove}
      await showTask();
      try {
        await sleep(450);
        await settle();
        const res = { opened: where() };
        // Past the top left, and past the bottom right, the pointer staying
        // in the window.
        const l = pill().parentElement.getBoundingClientRect();
        let from = center(title());
        await userDrag(from, { x: l.left + 2, y: l.top + 2 });
        await sleep(100);
        res.topLeft = where();
        from = center(title());
        await userDrag(from, { x: l.right - 2, y: l.bottom - 2 });
        await sleep(100);
        res.bottomRight = where();
        // 40 px from the right edge, 120 px from the top.
        res.spot = await moveTo(l.width - res.bottomRight.w - 40, 120);
        await resize(${JSON.stringify(NARROW)});
        res.shrunk = where();
        await resize(${JSON.stringify(WIDE)});
        res.grown = where();
        return res;
      } finally {
        await backToUser();
      }
    `);
    // A refill: the agent's new words.
    await h.call("spaces.setState", { space: id, text: "A second synthetic message, for the same hold" });
    const refills = await h.chrome(`${P(id)}
      await showTask();
      try {
        await until(() => pill().textContent.includes("A second synthetic message"), 5000);
        await settle();
        const res = { stateText: where() };
        // The person ticks the box, then unticks it.
        for (const on of [true, false]) {
          const at = center(box());
          userClick(at.x, at.y);
          await until(() => mark().box === on, 5000);
          await settle();
          res[on ? "ticked" : "unticked"] = where();
        }
        return res;
      } finally {
        await backToUser();
      }
    `);
    // The agent's own way back, then a new hand-off.
    await h.call("spaces.takeOver", { space: id });
    await h.call("spaces.handOff", { space: id });
    const again = await h.chrome(`${P(id)} ${grabAndMove}
      await showTask();
      try {
        await sleep(450);
        await settle();
        const res = { next: where() };
        // The user's Take over, after the agent's way back.
        ctx.spaces.setOwnership(rec, "agent", { source: "agent" });
        await until(() => !pill(), 5000);
        ctx.spaces.setOwnership(rec, "agentDelegatedToUser", { source: "user" });
        await until(() => !!pill(), 5000);
        await sleep(450);
        await settle();
        res.takeOver = where();
        res.takeOverTitle = title().textContent;
        res.takeOverMoved = await moveTo(res.takeOver.x, res.takeOver.y - 100);
        return res;
      } finally {
        await backToUser();
      }
    `);
    // The agent's hand-off during the user's Take over: the hold stays
    // theirs, as it was (spaces.handOff).
    await h.call("spaces.handOff", { space: id, reason: "login" });
    const during = await h.chrome(`${P(id)} ${grabAndMove}
      await showTask();
      try {
        await settle();
        const res = { handOff: where(), title: title().textContent, ownership: rec.ownership, heldBy: rec.heldBy };
        // A page's permission prompt holds the task: its pill stays put.
        ctx.spaces.setOwnership(rec, "agent", { source: "agent" });
        await until(() => !pill(), 5000);
        ctx.spaces.setOwnership(rec, "agentDelegatedToUser", { source: "permission" });
        await until(() => !!pill(), 5000);
        await sleep(450);
        await settle();
        res.permission = where();
        res.permissionDragged = await moveTo(res.permission.x, res.permission.y - 100);
        return res;
      } finally {
        await backToUser();
      }
    `);
    const atBottom = p => p.movable && !p.moved && p.centered && near(p.bottom, GAP, 0.5);
    assert.ok(atBottom(first.opened), `the pill opens at the bottom center (${JSON.stringify(first.opened)})`);
    assert.ok(near(first.topLeft.x, EDGE) && near(first.topLeft.y, EDGE), `past the top left, it stops ${EDGE} px inside (${JSON.stringify(first.topLeft)})`);
    assert.ok(near(first.bottomRight.right, EDGE) && near(first.bottomRight.bottom, EDGE), `past the bottom right, it stops ${EDGE} px inside (${JSON.stringify(first.bottomRight)})`);
    assert.ok(near(first.spot.right, 40) && near(first.spot.y, 120), `the user's place: 40 px from the right, 120 from the top (${JSON.stringify(first.spot)})`);
    const s = first.shrunk;
    assert.ok(s.x >= EDGE - 1 && s.y >= EDGE - 1 && s.right >= EDGE - 1 && s.bottom >= EDGE - 1 && near(s.right, EDGE), `the narrow window brings it in, ${EDGE} px from the right (${JSON.stringify(s)})`);
    assert.ok(near(first.grown.x, first.spot.x) && near(first.grown.y, first.spot.y), `the wide window gives the user's place back (${JSON.stringify([first.spot, first.grown])})`);
    for (const [name, p] of Object.entries(refills)) {
      assert.ok(p.moved && near(p.x, first.spot.x) && near(p.y, first.spot.y), `a refill (${name}) keeps the user's place (${JSON.stringify(p)})`);
    }
    assert.ok(atBottom(again.next), `the next hold opens at the bottom center (${JSON.stringify(again.next)})`);
    assert.ok(atBottom(again.takeOver), `the user's Take over opens at the bottom center (${JSON.stringify(again.takeOver)})`);
    assert.ok(again.takeOverMoved.moved && near(again.takeOverMoved.y, again.takeOver.y - 100), `the Take over's pill drags too (${JSON.stringify(again.takeOverMoved)})`);
    assert.deepEqual(
      { title: during.title, ownership: during.ownership, heldBy: during.heldBy, moved: during.handOff.moved, x: during.handOff.x, y: during.handOff.y },
      { title: again.takeOverTitle, ownership: "agentDelegatedToUser", heldBy: "user", moved: true, x: again.takeOverMoved.x, y: again.takeOverMoved.y },
      "the agent's hand-off during the Take over leaves the user's hold, and its pill where they put it"
    );
    assert.deepEqual(
      { movable: during.permission.movable, moved: during.permissionDragged.moved, x: during.permissionDragged.x, y: during.permissionDragged.y },
      { movable: false, moved: false, x: during.permission.x, y: during.permission.y },
      "a permission hold's pill doesn't move"
    );
  } finally {
    await end(id);
  }
});

test("a hand-off with the agent's secret mark: after the person drags the pill, Resume agent still blanks the tab, with no history", async () => {
  let id;
  try {
    ({ id } = await handOff("UI hold drag, secret", WIDE, { secret: true }));
    const out = await h.chrome(`${P(id)}
      await showTask();
      try {
        await sleep(450);
        ${untilTakesInput("browser.browsingContext")}
        await settle();
        const res = { marked: mark() };
        const from = center(title());
        await userDrag(from, { x: from.x - 120, y: from.y - 160 });
        await sleep(100);
        res.dragged = where();
        res.held = holds();
        const at = center(resume());
        res.hit = landsOn(at.x, at.y);
        userClick(at.x, at.y);
        await until(() => rec.ownership === "agent" && !pill(), 15000);
        const url = () => tab.linkedBrowser.currentURI.spec;
        await until(() => url() === "about:blank" && !tab.linkedBrowser.canGoBack, 10000);
        res.resumed = { ownership: rec.ownership, pill: !!pill(), url: url(), back: tab.linkedBrowser.canGoBack };
        return res;
      } finally {
        await backToUser();
      }
    `);
    assert.deepEqual(out.marked, { secret: true, by: "agent", box: true }, "the agent's mark, the box ticked");
    assert.equal(out.dragged.moved, true, "the person dragged the pill");
    assert.equal(out.held, true, "the drag pressed nothing");
    assert.equal(out.hit, "the pill's Resume agent");
    assert.deepEqual(out.resumed, { ownership: "agent", pill: false, url: "about:blank", back: false }, "Resume agent blanks the secret step's tab");
  } finally {
    await end(id);
  }
});
