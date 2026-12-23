// page.look, the image zenius mcp's look_at_page gives the agent: what each
// kind of area shows and where the look says it is (colored squares at known
// CSS positions, tests/fixtures/look-page.mjs), the image's bounds, that no
// look scrolls the page, and the refusals page.screenshot has too. Both take
// the picture by the same code (paintPage, methods/observe.sys.mjs); the
// add-on frames' tests are in tests/observe-vectors/i5.test.mjs.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { setup } from "./lib.mjs";
import { AWAY, CARD, DECODE, FRAME, FRAMES, HALF, LIMITS, LIST, PAGE, PANE, PART, SIDE, SQUARES, startLookPages, TILE } from "../fixtures/look-page.mjs";
import * as L from "../../sdk/src/limits.ts";

let env;
let pages;
before(async () => {
  env = await setup();
  pages = await startLookPages();
});
after(async () => {
  await env.close();
  await pages.close();
});

const tokens = ({ width, height }) => Math.ceil(width / L.LOOK_TOKEN_PX) * Math.ceil(height / L.LOOK_TOKEN_PX);

/**
 * One look, checked for what holds of each: the image decodes to the size it
 * says, within the limits, at a scale of at most one pixel per CSS pixel,
 * and the page hasn't scrolled. `squares`: where the image has each color.
 */
async function look(page, params = {}, limits = {}) {
  const wants = { ...LIMITS, ...limits };
  const scroll = () => page.evaluate("[scrollX, scrollY]");
  const before = await scroll();
  const shot = await page.call("page.look", { ...params, limits: wants });
  assert.deepEqual(await scroll(), before, "a look never scrolls the page");
  assert.deepEqual([shot.sx, shot.sy], before);
  const image = await env.chrome(DECODE, { base64: shot.base64, mimeType: shot.mimeType });
  assert.deepEqual([shot.width, shot.height], [image.width, image.height], "the image has the size the look says");
  const bytes = Buffer.from(shot.base64, "base64").length;
  assert.ok(bytes <= wants.bytes, `${bytes} bytes`);
  assert.ok(Math.max(image.width, image.height) <= wants.edge && tokens(image) <= wants.tokens, `${image.width}x${image.height}`);
  assert.ok(shot.k >= 1, `k ${shot.k}`);
  // The last part of a CSS pixel may be cut off by the paint.
  assert.ok(Math.abs(image.width * shot.k - shot.w) <= shot.k + 0.01 && Math.abs(image.height * shot.k - shot.h) <= shot.k + 0.01, JSON.stringify({ ...shot, base64: bytes }));
  const what = Object.keys(params).length ? JSON.stringify(params) : "the view";
  console.log(`[look] ${what}: ${Math.round(shot.w)}x${Math.round(shot.h)} CSS px, ${image.width}x${image.height} px, k ${Number(shot.k.toFixed(4))}, ${shot.mimeType}, ${bytes} bytes`);
  return { ...shot, squares: image.squares, bytes };
}

/** The square's middle in the image maps back to `at` (its top left, `side` wide) by the look's own numbers. */
function mapsBack(shot, color, at, side = SIDE) {
  const s = shot.squares[color];
  assert.ok(s, `no ${color} square in the image: ${JSON.stringify(shot.squares)}`);
  const point = { x: shot.x + s.x * shot.k, y: shot.y + s.y * shot.k };
  const off = Math.max(Math.abs(point.x - (at.x + side / 2)), Math.abs(point.y - (at.y + side / 2)));
  assert.ok(off <= Math.max(1, shot.k), `${color}: the image's (${s.x}, ${s.y}) maps to (${point.x}, ${point.y}), ${off} px off its square at ${JSON.stringify(at)}`);
}

/** The address of a loopback port nothing listens on. */
async function nowhere() {
  const server = http.createServer();
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  await new Promise(r => server.close(r));
  return `http://127.0.0.1:${port}/`;
}

const near = (a, b, slack, what) => assert.ok(Math.abs(a - b) <= slack, `${what}: ${a}, not ${b}`);

test("what's in view, as the page is scrolled: its place, size and scale, and squares where they are", () =>
  env.inSpace("look view", async page => {
    await page.goto(`${pages.base}/squares`);
    const info = await page.call("page.info");
    const top = await look(page);
    assert.deepEqual([top.x, top.y, top.w, top.h, top.k, top.mimeType], [0, 0, info.w, info.h, 1, "image/png"]);
    mapsBack(top, "red", SQUARES.red);
    mapsBack(top, "lime", SQUARES.lime);
    assert.equal(top.squares.blue, undefined, "nothing below the view");
    assert.equal(top.element, undefined);

    await page.evaluate("scrollTo(0, 1200)");
    const lower = await look(page);
    assert.deepEqual([lower.x, lower.y, lower.w, lower.h, lower.sy], [0, 1200, info.w, info.h, 1200]);
    mapsBack(lower, "blue", SQUARES.blue);
    assert.equal(lower.squares.red, undefined);
    // The same picture page.screenshot takes, to the byte.
    const { base64 } = await page.call("page.screenshot");
    assert.ok(lower.base64 === base64, "a look at the view at scale 1 is page.screenshot's PNG");
  }));

test("an element: its box alone, in view, partly out of view and wholly out of it", () =>
  env.inSpace("look element", async page => {
    await page.goto(`${pages.base}/squares`);
    const info = await page.call("page.info");
    const at = { x: CARD.x + CARD.at.x, y: CARD.y + CARD.at.y };
    const check = async (what, target = "#card") => {
      const shot = await look(page, { target });
      assert.deepEqual([shot.x, shot.y, shot.w, shot.h, shot.k], [CARD.x, CARD.y, CARD.w, CARD.h, 1], what);
      assert.deepEqual(shot.element, { w: CARD.w, h: CARD.h, x: 0, y: 0 }, what);
      mapsBack(shot, CARD.color, at, 30);
      // The image's point is the element's: the square starts where it does in the card.
      assert.deepEqual([shot.squares.cyan.left, shot.squares.cyan.top], [CARD.at.x, CARD.at.y], what);
    };
    await page.evaluate(`scrollTo(0, ${CARD.y - 100})`);
    await check("in view");
    // Its top half is above the view, then its bottom half below it.
    await page.evaluate(`scrollTo(0, ${CARD.y + 80})`);
    await check("its top out of view");
    await page.evaluate(`scrollTo(0, ${CARD.y + 80 - info.h})`);
    await check("its bottom out of view");
    await page.evaluate("scrollTo(0, 2000)");
    await check("out of view");
    // A small one is never made larger.
    const small = await look(page, { target: "#magenta" });
    assert.deepEqual([small.width, small.height, small.k], [SIDE, SIDE, 1]);
    assert.equal(small.squares.magenta.n, SIDE * SIDE, "nothing but the square");
  }));

test("a ref from a snapshot names an element to look at, and one that's gone is stale", () =>
  env.inSpace("look ref", async page => {
    await page.goto(`data:text/html,<body style="margin:0"><button style="position:absolute;left:30px;top:40px;width:120px;height:50px">Go</button>`);
    const { refs } = await page.call("page.snapshot", { options: { includeRefs: true } });
    const { ref } = refs.find(r => r.role === "button");
    const shot = await look(page, { target: `ref=${String(ref).replace(/^@/, "")}` });
    assert.deepEqual([shot.x, shot.y, shot.w, shot.h], [30, 40, 120, 50]);
    await page.goto(`${pages.base}/squares`);
    const e = await page.fail("page.look", { target: `ref=${String(ref).replace(/^@/, "")}`, limits: LIMITS });
    assert.equal(e.code, "ZEN_REF_STALE", e.message);
  }));

for (const [id, frame] of Object.entries(FRAMES)) {
  test(`an element in a frame of ${id === "far" ? "another site" : "the same site"}: its place in the page, and only what the frame shows of it`, () =>
    env.inSpace(`look frame ${id}`, async page => {
      await page.goto(`${pages.base}/squares`);
      const inFrame = e => ({ x: frame.x + FRAME.edge + e.x, y: frame.y + FRAME.edge + e.y });
      const only = id === "far" ? "far" : "near";
      // Each frame has the same page: the other one goes.
      await page.evaluate(`document.getElementById(${JSON.stringify(id === "far" ? "near" : "far")}).remove()`);
      for (const scrolled of [0, frame.y - 50]) {
        await page.evaluate(`scrollTo(0, ${scrolled})`);
        const shot = await look(page, { target: "#tile" });
        const at = inFrame(TILE);
        assert.deepEqual([shot.x, shot.y, shot.w, shot.h, shot.k], [at.x, at.y, TILE.w, TILE.h, 1], `${only}, scrolled ${scrolled}`);
        assert.deepEqual(shot.element, { w: TILE.w, h: TILE.h, x: 0, y: 0 });
        mapsBack(shot, TILE.color, { x: at.x + TILE.at.x, y: at.y + TILE.at.y }, 30);
        // The frame shows the element's top half.
        const half = await look(page, { target: "#half" });
        const halfAt = inFrame(HALF);
        assert.deepEqual([half.x, half.y, half.w, half.h], [halfAt.x, halfAt.y, HALF.w, FRAME.h - HALF.y]);
        assert.deepEqual(half.element, { w: HALF.w, h: HALF.h, x: 0, y: 0 });
        mapsBack(half, HALF.color, { x: halfAt.x + HALF.at.x, y: halfAt.y + HALF.at.y }, 30);
        const low = await page.fail("page.look", { target: "#low", limits: LIMITS });
        assert.equal(low.code, "ZEN_NOT_ACTIONABLE");
        assert.match(low.message, /^page\.look failed: the element is scrolled out of its frame's view.*Scroll to it, then look again$/);
      }
    }));
}

// The page around a frame clips it too. What's there instead is red.
for (const [frame, how] of [
  ["near", "a frame of the same site"],
  ["far", "a frame of another site"],
  ["deep", "a frame in a frame"],
]) {
  test(`an element in ${how} that a scrolled list holds: only what the list shows of it, never the page around the list`, () =>
    env.inSpace(`look clipped ${frame}`, async page => {
      await page.goto(`${pages.base}/clipped?frame=${frame}`);
      const at = { x: PANE.x + PART.x, y: PANE.y + PART.y - PANE.scrolled };
      const shows = PANE.y + PANE.h - at.y;
      assert.equal(shows, PART.h / 2);
      // In view, then with the view's edge across it.
      for (const scrolled of [0, at.y + 20]) {
        await page.evaluate(`scrollTo(0, ${scrolled})`);
        const part = await look(page, { target: "#part" });
        assert.deepEqual([part.x, part.y, part.w, part.h, part.k], [at.x, at.y, PART.w, shows, 1]);
        assert.deepEqual(part.element, { w: PART.w, h: PART.h, x: 0, y: 0 });
        assert.deepEqual([part.squares.lime.n, part.squares.red], [PART.w * shows, undefined], "nothing but the element");
        const away = await page.fail("page.look", { target: "#away", limits: LIMITS });
        assert.deepEqual([away.code, away.data.reason], ["ZEN_NOT_ACTIONABLE", "hidden"], away.message);
        assert.match(away.message, /or of the part of the page that holds it, so none of it shows\. Scroll to it/);
      }
      // Scrolled into the list, it's all there.
      await page.evaluate(`scrollTo(0, 0); document.getElementById("pane").scrollTop = 0`);
      const back = await look(page, { target: "#away" });
      assert.deepEqual([back.x, back.y, back.w, back.h, back.squares.blue.n], [PANE.x, PANE.y + AWAY.y, AWAY.w, AWAY.h, AWAY.w * AWAY.h]);
    }));
}

test("an element in a frame that a carousel hides, in a slide out of its view: an error, never what's beside the carousel", () =>
  env.inSpace("look slide", async page => {
    await page.goto(`${pages.base}/clipped?frame=near`);
    const slid = await page.fail("page.look", { target: "#slid", limits: LIMITS });
    assert.deepEqual([slid.code, slid.data.reason], ["ZEN_NOT_ACTIONABLE", "hidden"], slid.message);
    assert.match(slid.message, /or of the part of the page that holds it, so none of it shows\. Scroll to it/);
  }));

test("an element in a scrolled list: only the rows the list shows, and where they are in the element", () =>
  env.inSpace("look list", async page => {
    await page.goto(`${pages.base}/squares`);
    // The rows, scrolled by one: the list shows a part from there on.
    const rows = await look(page, { target: "#rows" });
    assert.deepEqual([rows.x, rows.y, rows.w, rows.h], [LIST.x, LIST.y, LIST.w, LIST.h]);
    assert.deepEqual(rows.element, { w: LIST.w, h: LIST.row * LIST.rows, x: 0, y: LIST.scrolled });
    // Row 3 begins at 100 of the list's 120 px.
    const third = await look(page, { target: "#row3" });
    assert.deepEqual([third.x, third.y, third.w, third.h], [LIST.x, LIST.y + 3 * LIST.row - LIST.scrolled, LIST.w, LIST.h - 2 * LIST.row]);
    for (const row of ["#row0", "#row9"]) {
      const e = await page.fail("page.look", { target: row, limits: LIMITS });
      assert.equal(e.code, "ZEN_NOT_ACTIONABLE", row);
      assert.match(e.message, /or of the part of the page that holds it, so none of it shows\. Scroll to it/);
      assert.equal(e.data.reason, "hidden");
    }
    // A menu in a row, placed over the list: the list doesn't clip it.
    await page.evaluate(
      `(() => { const m = document.createElement("div"); m.id = "menu"; m.style.cssText = "position:absolute;left:150px;top:10px;width:90px;height:150px;background:lime"; document.getElementById("row2").append(m); })()`
    );
    const menu = await look(page, { target: "#menu" });
    assert.deepEqual([menu.x, menu.y, menu.w, menu.h], [LIST.x + 150, LIST.y + 10, 90, 150]);
    assert.equal(menu.squares.lime.n, 90 * 150);
  }));

test("a part of the page: in view, across the view's edge, out of view, and cut to the page", () =>
  env.inSpace("look rect", async page => {
    await page.goto(`${pages.base}/squares`);
    const info = await page.call("page.info");
    await page.evaluate("scrollTo(0, 100)");
    const cases = [
      ["in view", { x: 60, y: 110, width: 200, height: 90 }, "red"],
      ["across the view's edge", { x: 250, y: 1450, width: 300, height: 200 }, "blue", 1450 - info.h + 60],
      ["out of view", { x: 850, y: 2560, width: 140, height: 120 }, "magenta"],
    ];
    for (const [what, rect, color, scrolled] of cases) {
      if (scrolled !== undefined) {
        await page.evaluate(`scrollTo(0, ${scrolled})`);
      }
      const shot = await look(page, { rect });
      assert.deepEqual([shot.x, shot.y, shot.w, shot.h, shot.k], [rect.x, rect.y, rect.width, rect.height, 1], what);
      assert.equal(shot.element, undefined);
      mapsBack(shot, color, SQUARES[color]);
    }
    const wide = await look(page, { rect: { x: -50, y: 2500, width: 9000, height: 9000 } });
    assert.deepEqual([wide.x, wide.y, wide.h], [0, 2500, PAGE.height - 2500], "nothing past the page's own edges");
    mapsBack(wide, "magenta", SQUARES.magenta);
    const off = await page.fail("page.look", { rect: { x: 0, y: 5000, width: 10, height: 10 }, limits: LIMITS });
    assert.equal(off.code, "ZEN_INVALID_ARGUMENT");
    assert.equal(off.message, `page.look rect is off the page: the page is ${Math.max(info.w, info.pw)} x ${PAGE.height} CSS pixels`);
  }));

test("the whole page, scrolled or not: every square at its place, at the scale that fits", () =>
  env.inSpace("look full", async page => {
    await page.goto(`${pages.base}/squares`);
    const info = await page.call("page.info");
    for (const scrolled of [0, 1300]) {
      await page.evaluate(`scrollTo(0, ${scrolled})`);
      const shot = await look(page, { full: true });
      assert.deepEqual([shot.x, shot.y, shot.w, shot.h, shot.sy], [0, 0, info.pw, info.ph, scrolled]);
      assert.equal(shot.height, L.LOOK_MAX_EDGE, "as large as the longer side may be");
      near(shot.k, PAGE.height / L.LOOK_MAX_EDGE, 0.001, "k");
      for (const [color, at] of Object.entries(SQUARES)) {
        mapsBack(shot, color, at);
      }
    }
  }));

test("a view larger than the caps: within them, and no smaller than it must be", () =>
  env.inSpace("look large", async page => {
    const size = await env.chrome(`return [win.outerWidth, win.outerHeight];`);
    await page.goto(`${pages.base}/squares`);
    const usual = await page.call("page.info");
    // The window takes its new size before the page's view does, and on a
    // busy machine the view can lag well behind it: wait for the view itself,
    // as page.info gives it, on both axes.
    const resize = async ([w, h], ready) => {
      await env.chrome(`win.resizeTo(arg[0], arg[1]); for (let i = 0; i < 100 && (win.outerWidth !== arg[0] || win.outerHeight !== arg[1]); i++) await new Promise(r => win.setTimeout(r, 50)); return [win.outerWidth, win.outerHeight];`, [w, h]);
      let info = await page.call("page.info");
      for (let i = 0; i < 100 && !ready(info); i++) {
        await new Promise(r => setTimeout(r, 50));
        info = await page.call("page.info");
      }
      return info;
    };
    let back;
    try {
      await resize([2400, 1500], info => info.w > 2000 && info.h > 1200);
      await page.goto(`${pages.base}/squares`);
      const info = await page.call("page.info");
      assert.ok(info.w > 2000 && info.h > 1200, JSON.stringify(info));
      const shot = await look(page);
      assert.deepEqual([shot.x, shot.y, shot.w, shot.h], [0, 0, info.w, info.h]);
      assert.ok(shot.k > 1.3, `k ${shot.k}`);
      // One square more each way would be over the limit: the scale is the largest that fits.
      const grown = 1.03 / shot.k;
      const next = { width: Math.ceil(info.w * grown), height: Math.ceil(info.h * grown) };
      assert.ok(Math.max(next.width, next.height) > L.LOOK_MAX_EDGE || tokens(next) > L.LOOK_MAX_TOKENS, `${JSON.stringify(next)} would fit too`);
      mapsBack(shot, "red", SQUARES.red);
      mapsBack(shot, "lime", SQUARES.lime);
      // An element in a view that large is still cut from it at its own scale.
      const card = await look(page, { target: "#card" });
      assert.deepEqual([card.width, card.height, card.k], [CARD.w, CARD.h, 1]);
    } finally {
      back = await resize(size, info => info.w === usual.w && info.h === usual.h);
    }
    // The tests after this one look at the usual view.
    assert.deepEqual([back.w, back.h], [usual.w, usual.h], "the view is back to its usual size");
  }));

test("the byte cap: noise goes from PNG to JPEG at each quality, then to a smaller image, and the numbers still hold", () =>
  env.inSpace("look noise", async page => {
    await page.goto(`${pages.base}/noise`);
    const png = await look(page, {}, { bytes: 50_000_000 });
    assert.equal(png.mimeType, "image/png");
    assert.equal(png.k, 1);
    // By the tool's own cap: PNG's noise is far over it.
    assert.ok(png.bytes > L.LOOK_MAX_BYTES, `${png.bytes} bytes of PNG`);
    const jpeg = await look(page);
    assert.equal(jpeg.mimeType, "image/jpeg");
    // Each quality in its turn, at the same size.
    const at = [];
    for (const quality of L.LOOK_JPEG_QUALITIES) {
      const shot = await look(page, {}, { bytes: png.bytes - 1, qualities: [quality] });
      assert.deepEqual([shot.mimeType, shot.k], ["image/jpeg", 1]);
      at.push(shot.bytes);
    }
    assert.ok(at[0] > at[1] && at[1] > at[2], `${at} bytes`);
    for (const [i, bytes] of at.entries()) {
      const shot = await look(page, {}, { bytes });
      assert.deepEqual([shot.bytes, shot.k], [bytes, 1], `the best quality within ${bytes} bytes is ${L.LOOK_JPEG_QUALITIES[i]}`);
    }
    // Under the last quality's size, the image itself gets smaller, by 0.75 a step.
    const smaller = await look(page, {}, { bytes: at[2] - 1 });
    near(smaller.k, 1 / L.LOOK_SHRINK, 1e-6, "one step");
    assert.equal(smaller.width, Math.floor(png.width * L.LOOK_SHRINK));
    const tiny = await look(page, {}, { bytes: 20_000 });
    const steps = Math.log(1 / tiny.k) / Math.log(L.LOOK_SHRINK);
    assert.ok(steps > 1.5, `k ${tiny.k}`);
    near(steps, Math.round(steps), 1e-6, "whole steps");
    const none = await page.fail("page.look", { limits: { ...LIMITS, bytes: 10 } });
    assert.equal(none.code, "ZEN_INVALID_ARGUMENT");
    assert.equal(none.message, "page.look can't make an image of at most 10 bytes");
  }));

test("a page that scrolls while a look makes its image smaller: the picture and its numbers are of the same moment", () =>
  env.inSpace("look moving", async page => {
    await page.goto(`${pages.base}/noise?h=3000`);
    const { h } = await page.call("page.info");
    const limits = { ...LIMITS, bytes: 20_000 };
    // Once the first paint is there to encode, which is when it scrolls.
    await env.chrome(
      `const { browser } = ctx.resolvePage(arg);
       const proto = win.HTMLCanvasElement.prototype;
       const { toBlob } = proto;
       win.__unhook = () => { proto.toBlob = toBlob; delete win.__unhook; };
       proto.toBlob = function (...args) {
         win.__unhook();
         ctx.content(browser.browsingContext, "dev#evalContent", { privileged: true, code: "actor.contentWindow.scrollTo(0, 1000); return true;" })
           .finally(() => toBlob.apply(this, args));
       };
       return true;`,
      page.P
    );
    let moved;
    try {
      moved = await page.call("page.look", { limits });
    } finally {
      await env.chrome("win.__unhook?.(); return true;");
    }
    assert.ok(moved.k > 1, `k ${moved.k}: smaller than its first paint`);
    assert.deepEqual([moved.y, moved.h, moved.sy], [1000, h, 1000]);
    const { base64, ...facts } = moved;
    const { base64: still, ...now } = await page.call("page.look", { limits });
    assert.deepEqual(facts, now);
    assert.ok(base64 === still, "the picture is the page's as it is now");
  }));

// The user can take the task at any moment of a look, which may paint more
// than once (page.screenshot paints once, by the same code). Between two
// paints they also close what it looks at, which the agent isn't told.
for (const [when, hook, nth, paints, methods, bytes = 20_000] of [
  ["while it waits for the page's checks, before its paint", "check", 1, 0, ["page.look", "page.screenshot"]],
  ["while the page is painted, once", "paint", 1, 1, ["page.look", "page.screenshot"], 50_000_000],
  ["while it makes its image smaller, between two paints", "encode", 1, 1, ["page.look"]],
  ["while it waits for the page's checks again, before its second paint", "check", 2, 1, ["page.look"]],
]) {
  for (const method of methods) {
    test(`the user takes the task from a ${method} ${when}: no picture, and no paint of their turn`, () =>
      env.inSpace(`look taken ${hook}`, async page => {
        await page.goto(`${pages.base}/noise`);
        const params = method === "page.look" ? { target: "#noise", limits: { ...LIMITS, bytes } } : {};
        const watch = taken =>
          env.chrome(
            `const { browser } = ctx.resolvePage(arg.P);
             const { service } = ctx;
             const rec = ctx.spaces.get(arg.P.space);
             const windowGlobal = Object.getPrototypeOf(browser.browsingContext.currentWindowGlobal);
             const canvas = win.HTMLCanvasElement.prototype;
             const { drawSnapshot } = windowGlobal;
             const { toBlob } = canvas;
             const seen = { check: 0, paint: 0, encode: 0 };
             const at = hook => {
               seen[hook]++;
               const taken = !!arg.taken && arg.taken.hook === hook && seen[hook] === arg.taken.nth;
               if (taken) {
                 ctx.spaces.setOwnership(rec, "agentDelegatedToUser", { reason: "manual_takeover", source: "user" });
               }
               return taken;
             };
             windowGlobal.drawSnapshot = function (...args) {
               const painting = drawSnapshot.apply(this, args);
               at("paint");
               return painting;
             };
             canvas.toBlob = function (...args) {
               const closed = at("encode")
                 ? ctx.content(browser.browsingContext, "dev#evalContent", { privileged: true, code: 'actor.document.getElementById("noise").remove(); return true;' })
                 : Promise.resolve();
               closed.finally(() => toBlob.apply(this, args));
             };
             // The class's own method stays under this one.
             service.content = async function (bc, spec, ...rest) {
               const answer = await Object.getPrototypeOf(service).content.call(this, bc, spec, ...rest);
               if (spec === "signinguard#check") at("check");
               return answer;
             };
             win.__unhook = () => {
               windowGlobal.drawSnapshot = drawSnapshot;
               canvas.toBlob = toBlob;
               delete service.content;
               delete win.__unhook;
               return seen;
             };
             return true;`,
            { P: page.P, taken }
          );
        const unhook = () => env.chrome("return win.__unhook();");
        await watch(null);
        try {
          await page.call(method, params);
        } finally {
          const { paint } = await unhook();
          assert.ok(params.limits?.bytes === 20_000 ? paint > 1 : paint === 1, `${paint} paints, undisturbed`);
        }
        await watch({ hook, nth });
        let refused;
        let seen;
        try {
          refused = await page.fail(method, params);
        } finally {
          seen = await unhook();
        }
        try {
          assert.deepEqual(refused, await page.fail(method, params), "as any call in the user's turn");
        } finally {
          await env.chrome(`ctx.spaces.setOwnership(ctx.spaces.get(arg.space), "agent", { source: "user" }); return true;`, page.P);
        }
        assert.equal(refused.code, "ZEN_TASK_SPACE_USER_IN_CONTROL");
        assert.equal(seen.paint, paints, `${JSON.stringify(seen)}: no paint once the user has the task`);
        await page.goto(`${pages.base}/noise`);
        await page.call(method, params);
      }));
  }
}

// Gecko paints no smaller than 0.05, which a page over 31,360 px needs.
for (const h of [9000, 60_000]) {
  test(`a page ${h} px tall is drawn small, its square where it is, and an area thinner than a pixel there still gives an image`, () =>
    env.inSpace(`look tall ${h}`, async page => {
      await page.goto(`${pages.base}/tall?h=${h}`);
      const shot = await look(page, { full: true });
      assert.ok(shot.k > L.LOOK_READABLE_K, `k ${shot.k}`);
      near(shot.k, h / L.LOOK_MAX_EDGE, 0.01, "k");
      assert.equal(shot.height, L.LOOK_MAX_EDGE);
      mapsBack(shot, "lime", { x: 100, y: h - 2000 }, 1000);
      const line = await look(page, { rect: { x: 5, y: 0, width: 1, height: h } });
      assert.deepEqual([line.width, line.height], [1, L.LOOK_MAX_EDGE]);
    }));
}

// At 0.05, 65,535 px, the most Gecko paints a side, is 1,310,700 CSS px.
test("a page too tall for one picture: an error that says to look at a part with rect, which works", () =>
  env.inSpace("look too tall", async page => {
    await page.goto(`${pages.base}/tall?h=1310700`);
    const most = await look(page, { full: true });
    assert.deepEqual([most.h, most.height], [1_310_700, L.LOOK_MAX_EDGE]);
    const h = 1_310_701;
    await page.goto(`${pages.base}/tall?h=${h}`);
    const { pw } = await page.call("page.info");
    for (const [params, width] of [
      [{ full: true }, pw],
      [{ rect: { x: 0, y: 0, width: 10, height: h } }, 10],
      [{ target: "body" }, pw],
    ]) {
      const e = await page.fail("page.look", { ...params, limits: LIMITS });
      assert.deepEqual([e.code, e.message], ["ZEN_INVALID_ARGUMENT", `page.look can't show ${width} x ${h} CSS pixels in one image: look at a smaller part, with rect`]);
    }
    await look(page);
    const end = await look(page, { rect: { x: 50, y: h - 2050, width: 1100, height: 1100 } });
    mapsBack(end, "lime", { x: 100, y: h - 2000 }, 1000);
  }));

test("an element that isn't there, doesn't show, has no size or is off the page", () =>
  env.inSpace("look hidden", async page => {
    await page.goto(`${pages.base}/squares`);
    const fails = async target => page.fail("page.look", { target, limits: LIMITS });
    const none = await fails("#nope");
    assert.deepEqual([none.code, none.message, none.data], ["ZEN_SELECTOR_NOT_FOUND", "Selector #nope matched 0 elements", { matches: 0 }]);
    for (const [target, why] of [
      ["#gone", "element has a zero-sized bounding box"],
      ["#flat", "element has a zero-sized bounding box"],
      ["#unseen", "element has visibility: hidden"],
    ]) {
      const e = await fails(target);
      assert.deepEqual([e.code, e.message, e.data.reason], ["ZEN_NOT_ACTIONABLE", `Selector ${target} matched 1 elements, but none shows; ${why}`, "hidden"]);
    }
    const skip = await fails("#skip");
    assert.equal(skip.code, "ZEN_NOT_ACTIONABLE");
    assert.match(skip.message, /^page\.look failed: the element is off the page, where nothing shows: the page is \d+ x 3000 CSS pixels$/);
    const several = await fails("div");
    assert.equal(several.code, "ZEN_SELECTOR_AMBIGUOUS");
    // One of two that shows is the one, as for a click; an inert one shows too.
    await page.evaluate(`document.getElementById("gone").className = document.getElementById("card").className = "twin"; document.getElementById("card").inert = true; 0`);
    const twin = await look(page, { target: ".twin" });
    assert.deepEqual([twin.w, twin.h], [CARD.w, CARD.h]);
  }));

test("bad arguments: two areas, a rect with no size, and limits that aren't", () =>
  env.inSpace("look arguments", async page => {
    await page.goto(`${pages.base}/squares`);
    const rect = { x: 0, y: 0, width: 10, height: 10 };
    for (const [params, message] of [
      [{ target: "#card", full: true }, "page.look takes one of target, rect and full"],
      [{ rect, full: true }, "page.look takes one of target, rect and full"],
      [{ target: "#card", rect }, "page.look takes one of target, rect and full"],
      [{ rect: { ...rect, width: 0 } }, "page.look rect must be {x, y, width, height}: CSS pixels from the document's top left, with a width and a height above 0"],
      [{ rect: { ...rect, scale: 2 } }, "page.look rect must be {x, y, width, height}: CSS pixels from the document's top left, with a width and a height above 0"],
      [{ target: "" }, "page.look target must be a ref or a selector"],
      [{ full: "yes" }, "page.look full must be a boolean"],
      [{ limits: undefined }, "page.look limits must give edge, tokens, square, bytes, shrink (below 1) and qualities (JPEG's, up to 1)"],
      [{ limits: { ...LIMITS, shrink: 1 } }, "page.look limits must give edge, tokens, square, bytes, shrink (below 1) and qualities (JPEG's, up to 1)"],
    ]) {
      const e = await page.fail("page.look", { limits: LIMITS, ...params });
      assert.deepEqual([e.code, e.message], ["ZEN_INVALID_ARGUMENT", message]);
    }
  }));

test("the refusals page.screenshot has: the user's turn, a tab outside the task, a page that isn't the web's, a sign-in result", () =>
  env.inSpace("look refusals", async page => {
    /** Both calls' error, which must be the same but for the call's name. */
    const both = async (params = {}) => {
      const shot = await page.fail("page.screenshot", params);
      const seen = await page.fail("page.look", { limits: LIMITS, ...params });
      const as = e => JSON.parse(JSON.stringify(e).replaceAll("page.screenshot", "page.look"));
      assert.deepEqual(as(seen), as(shot));
      return seen;
    };
    await page.goto(`${pages.base}/squares`);
    assert.equal((await both({ page: "p9" })).code, "ZEN_PAGE_NOT_FOUND");
    await page.call("spaces.handOff");
    try {
      const held = await both();
      assert.equal(held.code, "ZEN_TASK_SPACE_USER_IN_CONTROL");
    } finally {
      // Else the task's end would fail too, and its error would hide this one's.
      await page.call("spaces.takeOver");
    }
    await look(page);
    // Zen's own error page, where nothing listens, once it's there.
    await page.goto(await nowhere()).catch(() => {});
    for (let i = 0; i < 100 && (await page.call("page.title").then(() => "", e => e.code)) !== "ZEN_PAGE_NOT_WEB_CONTENT"; i++) {
      await new Promise(r => setTimeout(r, 50));
    }
    const own = await both();
    assert.deepEqual([own.code, own.data.method], ["ZEN_PAGE_NOT_WEB_CONTENT", "page.look"], own.message);
    await page.goto(`${pages.base}/cb?code=0a1b2c3d4e5f60718293&state=s`);
    const signedIn = await both();
    assert.equal(signedIn.code, "ZEN_SIGN_IN_PAGE");
    assert.equal(signedIn.data.method, "page.look");
    const inIt = await page.fail("page.look", { target: "#done", limits: LIMITS });
    assert.equal(inIt.code, "ZEN_SIGN_IN_PAGE", "nor an element of it");
    await page.goto(`${pages.base}/cbframe`);
    const framed = await both();
    assert.deepEqual([framed.code, framed.data.frame], ["ZEN_SIGN_IN_PAGE", true]);
    const host = await page.fail("page.look", { target: "#host", limits: LIMITS });
    assert.equal(host.code, "ZEN_SIGN_IN_PAGE", "even an element beside that frame");
  }));

test("a page that goes to another while it's painted: an error that says to take the picture again", () =>
  env.inSpace("look leaving", async page => {
    for (const [method, params] of [
      ["page.look", { limits: LIMITS }],
      ["page.screenshot", {}],
    ]) {
      await page.goto(`${pages.base}/squares`);
      await env.chrome(
        `const { browsingContext } = ctx.resolvePage(arg.P).browser;
         const proto = Object.getPrototypeOf(browsingContext.currentWindowGlobal);
         const { drawSnapshot } = proto;
         win.__unhook = () => { proto.drawSnapshot = drawSnapshot; delete win.__unhook; };
         proto.drawSnapshot = async function (...args) {
           win.__unhook();
           await ctx.content(browsingContext, "dev#evalContent", { privileged: true, arg: arg.to, code: "actor.contentWindow.location.assign(arg); return true;" });
           while (browsingContext.currentWindowGlobal === this) await new Promise(r => win.setTimeout(r, 10));
           return drawSnapshot.apply(this, args);
         };
         return true;`,
        { P: page.P, to: `${pages.base}/tall` }
      );
      try {
        const e = await page.fail(method, params);
        assert.deepEqual([e.code, e.message], ["ZEN_PAGE_UNRESPONSIVE", "the page changed while the screenshot was painted: take it again"], method);
      } finally {
        await env.chrome("win.__unhook?.(); return true;");
      }
    }
  }));

test("page.screenshot takes none of page.look's parameters as options", () =>
  env.inSpace("look not for scripts", async page => {
    await page.goto(`${pages.base}/squares`);
    for (const [name, value] of Object.entries({ limits: LIMITS, target: "#card", rect: { x: 0, y: 0, width: 1, height: 1 }, full: true, quality: 0.5 })) {
      const e = await page.fail("page.screenshot", { options: { [name]: value } });
      assert.equal(e.code, "ZEN_INVALID_ARGUMENT");
      assert.match(e.message, new RegExp(`^page\\.screenshot received unknown option: ${name}\\.`));
    }
  }));
