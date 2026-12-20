// Issue #4's second guard: a page that turns away a press coming too soon
// after the pointer came into its document. zenius's presses wait until
// 750 ms after its pointer came into a document of the tab
// (content/capture.sys.mjs, SETTLE_MS), whatever makes them: a click, a
// double click, mouse.down, a drag's start. A later press in the same
// document doesn't wait.
//
// The fixtures are this file's own, in the shape the issue gives: the page
// takes a trusted mouse pointerover that comes from nowhere, or from a
// frame, while the pointer was outside, as the pointer's arrival, and turns
// away a press under 700 ms after it (400 ms if the press is more than
// 64 px from the arrival).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, afterEach, before, test } from "node:test";
import { openHarness } from "./harness.mjs";

const GUARD = `<script>
(() => {
  const presses = (window.__presses = []);
  let arrival = null;
  let outside = !document.documentElement.matches(":hover");
  const isFrame = el => !!el && (el.localName === "iframe" || el.localName === "frame");
  addEventListener("pointerdown", e => {
    if (!e.isTrusted || e.pointerType === "touch") return;
    const since = arrival ? e.timeStamp - arrival.timeStamp : null;
    const far = arrival ? Math.hypot(e.clientX - arrival.clientX, e.clientY - arrival.clientY) > 64 : false;
    presses.push({
      target: e.target.id,
      at: Math.round(e.timeStamp),
      since: since === null ? null : Math.round(since),
      taken: !(since !== null && since < (far ? 400 : 700)),
    });
  }, true);
  const track = e => {
    if (!e.isTrusted || e.pointerType !== "mouse") return;
    if (e.type === "pointerover" && outside && (e.relatedTarget === null || isFrame(e.relatedTarget))) arrival = e;
    outside = (e.type === "pointerout" && e.relatedTarget === null) || isFrame(e.target);
  };
  for (const type of ["pointerover", "pointerout", "pointerdown", "pointerup"]) addEventListener(type, track, true);
})();
</script>`;

// A page that lays a button over the element its <html data-cover> names,
// 150 ms after the pointer came in: while a press waits out the settle.
const COVER = `<script>
(() => {
  let outside = true;
  const cover = () => {
    const el = document.querySelector(document.documentElement.dataset.cover);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const b = document.createElement("button");
    b.id = "cover";
    b.textContent = "Cover";
    b.style.cssText = "position: fixed; margin: 0; z-index: 10; left: " + r.left + "px; top: " + r.top + "px; width: " + r.width + "px; height: " + r.height + "px;";
    document.body.append(b);
  };
  addEventListener("pointerover", e => {
    if (!e.isTrusted || e.pointerType !== "mouse" || !outside) return;
    outside = false;
    setTimeout(cover, 150);
  }, true);
})();
</script>`;

// A field that takes no text until it's pressed, so fill clicks it.
const PICKY = `<script>
(() => {
  const ed = document.getElementById("editor");
  let pressed = false;
  ed.addEventListener("pointerdown", () => { pressed = true; });
  ed.addEventListener("beforeinput", e => { if (!pressed) e.preventDefault(); });
})();
</script>`;

const STYLE = `<style>
  body { margin: 0; font: 16px sans-serif; }
  button, input, .box, iframe { display: block; margin: 24px; }
  #far { margin-left: 420px; }
  .box { width: 80px; height: 40px; border: 1px solid #888; }
  iframe { width: 320px; height: 120px; border: 1px solid #888; }
</style>`;

const PAGES = {
  "/": `<!doctype html><meta charset="utf-8"><title>settle</title>${STYLE}
    <button id="near">Near</button><button id="far">Far</button>
    <div id="src" class="box" draggable="true">Drag</div><div id="dst" class="box">Drop</div>${GUARD}`,
  "/framed": `<!doctype html><meta charset="utf-8"><title>settle, framed</title>${STYLE}
    <button id="top-button">Top</button><iframe id="frame" src="/inner"></iframe>${GUARD}`,
  "/inner": `<!doctype html><meta charset="utf-8"><title>settle, inner</title>${STYLE}
    <button id="inner-button">Inner</button>${GUARD}`,
  "/cover-click": `<!doctype html><html data-cover="#near"><meta charset="utf-8"><title>settle, covered</title>${STYLE}
    <button id="near">Near</button>${GUARD}${COVER}`,
  "/cover-drag": `<!doctype html><html data-cover="#src"><meta charset="utf-8"><title>settle, covered</title>${STYLE}
    <div id="src" class="box" draggable="true">Drag</div><div id="dst" class="box">Drop</div>${GUARD}${COVER}`,
  "/cover-fill": `<!doctype html><html data-cover="#editor"><meta charset="utf-8"><title>settle, covered</title>${STYLE}
    <input id="editor">${GUARD}${COVER}${PICKY}`,
  "/cover-framed": `<!doctype html><meta charset="utf-8"><title>settle, covered frame</title>${STYLE}
    <div id="dst" class="box">Drop</div><iframe id="frame" src="/cover-inner"></iframe>${GUARD}`,
  "/cover-inner": `<!doctype html><html data-cover="#src"><meta charset="utf-8"><title>settle, covered inner</title>${STYLE}
    <div id="src" class="box" draggable="true">Drag</div>${GUARD}${COVER}`,
};

let h;
let task;
let server;
let base;

before(async () => {
  server = createServer((req, res) => {
    const page = PAGES[new URL(req.url, "http://x").pathname];
    res.writeHead(page ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    res.end(page ?? "");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  h = await openHarness("settle");
  task = await h.taskSpace("settle checks");
});

after(async () => {
  try {
    await h?.finish();
  } finally {
    // Closed even when finish()'s checks throw: a server left listening
    // keeps the file's process alive, and the lane then hangs.
    await new Promise(resolve => (server ? server.close(resolve) : resolve()));
  }
});

// Pages each test opened, closed after it: a Space holds at most 8.
const opened = [];
afterEach(async () => {
  while (opened.length) {
    await opened.pop().close().catch(() => {});
  }
});

let runs = 0;
const urlOf = path => `${base}${path}?run=${Date.now()}-${++runs}`;
const fresh = async (path = "/") => {
  const page = await task.newPage();
  opened.push(page);
  await page.goto(urlOf(path));
  return page;
};
const pressesOf = (page, frame = null) =>
  frame ? h.frameJs(page, frame, "return window.__presses;") : page.evaluate(() => window.__presses);
const centerOf = (page, selector) =>
  page.evaluate(sel => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  }, selector);

const assertTaken = (list, what) => {
  assert.ok(list.length > 0, `${what}: the page heard no press`);
  for (const p of list) {
    assert.equal(p.taken, true, `${what}: a press ${p.since} ms after the pointer came in was turned away (${JSON.stringify(list)})`);
  }
};

test("the first click in a document waits for the pointer to settle, and an arrival guard takes it; the next click doesn't wait", async () => {
  const page = await fresh();
  const t0 = Date.now();
  await page.click("#near");
  const first = Date.now() - t0;
  const t1 = Date.now();
  await page.click("#far");
  const second = Date.now() - t1;
  const list = await pressesOf(page);
  // What the settle adds, for the record (the issue asks for it).
  console.log(`settle: first click ${first} ms, second ${second} ms; the page saw ${list.map(p => p.since).join(" and ")} ms since the pointer came in`);
  assert.deepEqual(
    list.map(p => p.target),
    ["near", "far"]
  );
  assertTaken(list, "two clicks");
  assert.ok(list[0].since >= 700, `the first press came ${list[0].since} ms after the pointer came in`);
  assert.ok(list[1].at - list[0].at < 700, `the second press came ${list[1].at - list[0].at} ms after the first, as if it waited for a settle`);
});

test("a double click, mouse.down, mouse.click and a drag's start wait for the pointer to settle too", async () => {
  const cases = [
    ["dblclick", page => page.dblclick("#near")],
    [
      "mouse.move, then mouse.down",
      async page => {
        const { x, y } = await centerOf(page, "#near");
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.up();
      },
    ],
    ["mouse.click", async page => {
      const { x, y } = await centerOf(page, "#far");
      await page.mouse.click(x, y);
    }],
    ["dragAndDrop", page => page.dragAndDrop("#src", "#dst")],
  ];
  for (const [what, act] of cases) {
    const page = await fresh();
    await act(page);
    const list = await pressesOf(page);
    assertTaken(list, what);
    if (what === "dblclick") {
      assert.equal(list.length, 2, "dblclick: both presses reached the page");
    }
  }
});

test("mouse.down in a document that replaced the last one brings the pointer in first, and waits for it to settle", async () => {
  const page = await fresh();
  await page.click("#near");
  await page.goto(urlOf("/"));
  // No move since this document loaded: the press would come with the
  // pointer's arrival.
  await page.mouse.down();
  await page.mouse.up();
  assertTaken(await pressesOf(page), "mouse.down after a navigation");
});

test("a pointer that crosses into a frame or back waits to settle in the document it came into", async () => {
  const page = await fresh("/framed");
  await h.until(async () => (await h.frameJs(page, "/inner", "return !!window.__presses;").catch(() => false)) === true, "the frame's guard");
  // Into the top, the frame (its own document) and the top again, by selector.
  await page.click("#top-button");
  await page.click("#inner-button");
  await page.click("#top-button");
  // Raw moves, dispatched in the top document: over the frame, then back.
  const frame = await centerOf(page, "#frame");
  const top = await centerOf(page, "#top-button");
  await page.mouse.move(frame.x, frame.y);
  await page.mouse.move(top.x, top.y);
  await page.mouse.down();
  await page.mouse.up();
  const topPresses = await pressesOf(page);
  const framePresses = await pressesOf(page, "/inner");
  assert.deepEqual(
    topPresses.map(p => p.target),
    ["top-button", "top-button", "top-button"]
  );
  assertTaken(topPresses, "the top document");
  assert.deepEqual(
    framePresses.map(p => p.target),
    ["inner-button"]
  );
  assertTaken(framePresses, "the frame's document");
});

test("a press waiting for the pointer to settle stays unsent once the user holds the page", async () => {
  const page = await fresh();
  const clicking = page.click("#near").then(
    () => null,
    e => e
  );
  // The click's move is out and its press waits out the settle.
  await h.sleep(150);
  await h.call("spaces.handOff", { space: task.spaceId, reason: "other" });
  const error = await clicking;
  try {
    assert.equal(error?.code, "ZEN_TASK_SPACE_USER_IN_CONTROL", `the click ended with ${error?.code ?? "no error"}: ${error?.message}`);
  } finally {
    await h.call("spaces.takeOver", { space: task.spaceId });
  }
  assert.deepEqual(await pressesOf(page), [], "no press reached the page");
});

test("a control the page lays over the point while a press waits for the pointer to settle takes no press", async () => {
  const covered = async (what, page, act, frame = null) => {
    const error = await act(page).then(
      () => null,
      e => e
    );
    assert.equal(error?.code, "ZEN_NOT_ACTIONABLE", `${what}: ended with ${error?.code ?? "no error"}: ${error?.message}`);
    assert.equal(error.data?.reason, "covered", `${what}: ${error.message}`);
    assert.deepEqual(await pressesOf(page), [], `${what}: a press reached the page`);
    if (frame) {
      assert.deepEqual(await pressesOf(page, frame), [], `${what}: a press reached the frame`);
    }
  };
  const cases = [
    ["click", "/cover-click", page => page.click("#near", { timeout: 2500 })],
    ["dragAndDrop", "/cover-drag", page => page.dragAndDrop("#src", "#dst", { timeout: 2500 })],
    ["fill's click", "/cover-fill", page => page.fill("#editor", "hello", { timeout: 2500 })],
  ];
  // Hidden, and watched by the user: a watched drag presses in a phase of its own.
  for (const [what, path, act] of cases) {
    await h.bothViews(task, urlOf(path), (page, how) => covered(`${what}, ${how}`, page, act));
  }
  // A drag whose source is in a frame presses at the point its frame staged.
  const page = await fresh("/cover-framed");
  await h.until(async () => (await h.frameJs(page, "/cover-inner", "return !!window.__presses;").catch(() => false)) === true, "the frame's guard");
  await covered("a drag from a frame", page, p => p.dragAndDrop("#src", "#dst", { timeout: 2500 }), "/cover-inner");
});
