// zenius's own checks for page actions, beyond Ego's cases: the user's
// input and the agent's in tabs of one content process. The user's click
// and moves reach an agent page they're looking at once the agent's hold
// has ended, and their press there is a Take over; the agent's press,
// click and wheel wait while the user holds the mouse, composes text or
// scrolls in a tab of its process; and each pointer keeps its own moves,
// wheel motions and hovers. The shared setup is in zenius-lib.mjs.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { untilTakesInput } from "../lib/user-input.mjs";
import {
  afterFrames,
  afterZeniusTest,
  CAPTURE_SERVICE,
  closeUserLab,
  delayedShown,
  h,
  homePage,
  inOneProcess,
  inUserLab,
  LAB_PAGE,
  labPair,
  opened,
  outcome,
  pidOf,
  shareMousePointerId,
  startZenius,
  stopZenius,
  task,
  track,
  until,
  USER_CLICK,
  userIme,
  userMouse,
} from "./zenius-lib.mjs";

before(async () => {
  await startZenius();
});

after(async () => {
  await stopZenius();
});

afterEach(async () => {
  await afterZeniusTest();
});

/**
 * The user's wheel in their tab at (x, y), through the widget as a real one
 * comes: headless Zen's native scroll synthesis (`lines` lines a notch, x3,
 * as headless scales them), `n` notches `gapMs` apart. Linux headless only.
 */
function userWheel({ x = 150, y = 150, lines = 7, n = 1, gapMs = 8 }) {
  return h.call("dev.evalChrome", {
    arg: { x, y, lines, n, gapMs },
    code: `
      const r = win.__zenInputUserTab.linkedBrowser.getBoundingClientRect();
      const sx = Math.round((win.mozInnerScreenX + r.left + arg.x) * win.devicePixelRatio);
      const sy = Math.round((win.mozInnerScreenY + r.top + arg.y) * win.devicePixelRatio);
      for (let i = 0; i < arg.n; i++) {
        win.windowUtils.sendNativeMouseScrollEvent(sx, sy, 0, 0, -arg.lines, 0, 0, 0, null);
        await new Promise(res => win.setTimeout(res, arg.gapMs));
      }
      return true;`,
  });
}

/** Each page's wheel events (rounded deltaY), logged from now on; the page scrolls. */
const LOG_WHEELS = `document.body.style.minHeight = "6000px";
  window.__wheels = [];
  addEventListener("wheel", e => window.__wheels.push(Math.round(e.deltaY)), true);
  return true;`;

/** Show the agent's page to the user, as when they open its tab: its Space's workspace, the tab selected, focus in it. */
function showAgentPage(page) {
  return h.call("dev.evalChrome", {
    arg: { space: page.spaceId, page: page.label },
    code: `const Pages = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/pages.sys.mjs");
      const browser = ctx.resolvePage(arg).browser;
      const tab = win.gBrowser.getTabForBrowser(browser);
      win.__zenInputUserWorkspace ??= win.gZenWorkspaces.activeWorkspace;
      Pages.landOn(tab);
      await win.gZenWorkspaces.changeWorkspaceWithID(tab.getAttribute("zen-workspace-id"));
      win.gBrowser.selectedTab = tab;
      browser.focus();
      // A page loaded hidden may not have had Gecko's refresh ticks yet.
      ${untilTakesInput("browser.browsingContext")}
      return win.gBrowser.selectedTab === tab;`,
  });
}

/** Back to the user's tab in their workspace, with the takeover prompt the user's click opened answered. */
function backToUserTab(page) {
  return h.call("dev.evalChrome", {
    arg: page.spaceId,
    code: `const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;
      const prompt = !!UI.takeover.promptState(arg);
      if (prompt) UI.takeover.resolve(arg, "continue");
      if (win.__zenInputUserWorkspace && win.gZenWorkspaces.activeWorkspace !== win.__zenInputUserWorkspace) {
        await win.gZenWorkspaces.changeWorkspaceWithID(win.__zenInputUserWorkspace);
      }
      delete win.__zenInputUserWorkspace;
      if (win.__zenInputUserTab) {
        win.gBrowser.selectedTab = win.__zenInputUserTab;
        win.__zenInputUserTab.linkedBrowser.focus();
      }
      return prompt;`,
  });
}

/** The user's click on the agent's page they're looking at, through the parent, the press and release at once. */
function userClickOnAgent(page, x, y) {
  return h.call("dev.evalChrome", {
    arg: { at: { space: page.spaceId, page: page.label }, x, y },
    code: `const r = ctx.resolvePage(arg.at).browser.getBoundingClientRect();
      for (const [type, buttons] of [["mousedown", 1], ["mouseup", 0]]) {
        win.synthesizeMouseEvent(type, r.left + arg.x, r.top + arg.y, { identifier: 0, button: 0, buttons, clickCount: 1, modifiers: 0, inputSource: 1 },
          { isDOMEventSynthesized: false, isWidgetEventSynthesized: false, isAsyncEnabled: false });
      }
      return true;`,
  });
}

const BUTTON_EVENTS = /^(mousedown|mouseup|click)@agentbtn$/;
// A run shows something only if the user's click came well inside the
// hold's 1 s cap, where a hold that ran to it would still drop the click. On
// a slower machine the agent's click, the navigation and the new document's
// input delay can take longer. Such a run still checks that the click
// reached the page, but doesn't count, and another runs.
const COUNTS_WITHIN_MS = 900;
const COUNTING_RUNS = 3;
const MAX_RUNS = 6;

for (const [what, navigates] of [
  ["once the hold after the agent's click there has ended", false],
  ["right after the agent's click navigated it: no hold outlives its document", true],
]) {
  test(`the user's click reaches an agent page they're looking at ${what}, on the real mouse's pointer id`, { timeout: 300_000 }, async t => {
    // On the real mouse's pointer id, each release holds the user's input
    // in its tab's document for a moment: a click there meanwhile is lost. The hold ends two frames
    // after the parent's answer, long before its cap. A page the agent's
    // click navigated to is a new document, which no hold covers: the old
    // document's frames, which would end its hold, may never come. Here
    // they never do: its refresh driver stands still from before the
    // agent's click, so a hold that outlived the old document would run to
    // its cap and drop the user's click on the new one. The old page can't
    // go into the back/forward cache (it listens for unload), so the new
    // document gets the old one's window, as on many sites.
    await shareMousePointerId();
    const before = await h.call("dev.viewState");
    // Gecko drops the user's input in a new document for its first refresh
    // ticks and milliseconds, so that a click can't land on what a page
    // shows the moment it appears. A click on the new page waits that out.
    const newDocumentDelay = await h.call("dev.evalChrome", {
      code: `return { ticks: Services.prefs.getIntPref("dom.input_events.security.minNumTicks", 3),
        ms: Services.prefs.getIntPref("dom.input_events.security.minTimeElapsedInMS", 100) };`,
    });
    const late = [];
    let counted = 0;
    for (let run = 1; counted < COUNTING_RUNS && run <= MAX_RUNS; run++) {
      let page = null;
      try {
        ({ page } = await labPair(`${h.crossUrl}/?user=${Date.now()}`));
        assert.ok(await showAgentPage(page), "the agent's page is shown");
        await until("the agent's page has focus", () => page.evaluate(() => document.hasFocus()));
        let started;
        if (navigates) {
          await page.evaluate(() => {
            addEventListener("unload", () => {});
            document.getElementById("agentbtn").onclick = () => {
              location.search = "?next=" + Date.now();
            };
          });
          await h.call("dev.evalContent", {
            space: page.spaceId,
            page: page.label,
            privileged: true,
            code: "actor.contentWindow.windowUtils.advanceTimeAndRefresh(0); return true;",
          });
          // The agent's raw press and release: a click's checks wait for frames.
          await page.mouse.move(100, 40);
          await page.mouse.down();
          started = Date.now();
          await page.mouse.up();
          await until("the agent's click navigated its page", () =>
            page.evaluate(() => location.search.startsWith("?next=") && document.readyState === "complete").catch(() => false)
          );
          await page.evaluate(new Function(LAB_PAGE("agent")));
          const { ticks, ms } = newDocumentDelay;
          await page.evaluate(new Function(`return new Promise(resolve => {
            const t0 = performance.now();
            let n = 0;
            const frame = () => (++n > ${ticks} + 1 && performance.now() - t0 > ${ms} + 50 ? resolve(true) : requestAnimationFrame(frame));
            requestAnimationFrame(frame);
          });`));
        } else {
          await page.mouse.move(60, 140);
          await page.mouse.down();
          started = Date.now();
          await page.mouse.up();
          // Three frames: past the hold's two, which it asks for after the parent's answer.
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
          await page.evaluate(() => window.__log.splice(0));
        }
        await userClickOnAgent(page, 90, 40);
        const after = Date.now() - started;
        await h.sleep(300);
        const heard = (await page.evaluate(() => window.__log.splice(0))).filter(e => BUTTON_EVENTS.test(e));
        assert.deepEqual(heard, ["mousedown@agentbtn", "mouseup@agentbtn", "click@agentbtn"], `run ${run}: the user's click reached the agent's page (${after} ms after the agent's)`);
        if (after < COUNTS_WITHIN_MS) {
          counted++;
        } else {
          late.push(after);
        }
      } finally {
        await page?.mouse.up().catch(() => {});
        if (page) await backToUserTab(page).catch(() => {});
        await closeUserLab();
        if (page) {
          await page.close().catch(() => {});
          if (opened.includes(page)) opened.splice(opened.indexOf(page), 1);
        }
      }
    }
    assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
    if (late.length) {
      t.diagnostic(`runs that didn't count, the user's click ${late.join(", ")} ms after the agent's`);
    }
    if (!counted) {
      t.skip(`no run's click came within ${COUNTS_WITHIN_MS} ms of the agent's, so none could show a hold that outlived it`);
    }
  });
}

/** The user's mouse over the agent's page they're looking at, through the parent, all at once. */
function userMouseOnAgent(page, steps) {
  return h.call("dev.evalChrome", {
    arg: { at: { space: page.spaceId, page: page.label }, steps },
    code: `const r = ctx.resolvePage(arg.at).browser.getBoundingClientRect();
      for (const [type, x, y, buttons] of arg.steps) {
        win.synthesizeMouseEvent(type, r.left + x, r.top + y, { identifier: 0, button: 0, buttons, clickCount: 1, modifiers: 0, inputSource: 1 },
          { isDOMEventSynthesized: false, isWidgetEventSynthesized: false, isAsyncEnabled: false });
      }
      return true;`,
  });
}

/** Whether the task's Take over prompt is open; `reset` first closes any and ends the grace after "continue". */
function takeoverPrompt(page, reset = false) {
  return h.call("dev.evalChrome", {
    arg: { space: page.spaceId, reset },
    code: `const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;
      if (arg.reset) UI.takeover.reset();
      return !!UI.takeover.promptState(arg.space);`,
  });
}

// The agent page's frames stand still from before the agent's click, so a
// hold after its release, which ends two frames after the parent's answer,
// would run to its 1 s cap and drop the user's input meanwhile. On the
// agent's own pointer id there is no hold: nothing comes to the page by a
// capture of the agent's press, so the user's input in a page they're
// looking at goes through the guard as any of theirs does. The parent sees
// their press at the <browser> either way: a Take over.
for (const [id, shared] of [
  ["the agent's own pointer id", false],
  ["the real mouse's pointer id", true],
]) {
  test(`on ${id}, the user's moves and click in an agent page they're looking at, right after the agent's click, ${shared ? "wait out the hold" : "reach it at once"}, and their press is a Take over`, { timeout: 120_000 }, async () => {
    if (shared) {
      await shareMousePointerId();
    }
    const before = await h.call("dev.viewState");
    let page = null;
    try {
      ({ page } = await labPair(`${h.crossUrl}/?user=${Date.now()}`));
      assert.ok(await showAgentPage(page), "the agent's page is shown");
      await until("the agent's page has focus", () => page.evaluate(() => document.hasFocus()));
      assert.equal(await takeoverPrompt(page, true), false, "no Take over prompt yet");
      const refresh = how =>
        h.call("dev.evalContent", { space: page.spaceId, page: page.label, privileged: true, code: `actor.contentWindow.windowUtils.${how}; return true;` });
      await refresh("advanceTimeAndRefresh(0)");
      try {
        // The agent's raw press and release: a click's checks wait for frames.
        await page.mouse.move(60, 140);
        await page.mouse.down();
        await page.mouse.up();
        await page.evaluate(() => window.__log.splice(0));
        await userMouseOnAgent(page, [["mousemove", 60, 30, 0], ["mousemove", 90, 40, 0], ["mousedown", 90, 40, 1], ["mouseup", 90, 40, 0]]);
        // Behind the user's input, which runs first there.
        await page.evaluate(() => 1);
      } finally {
        await refresh("restoreNormalRefresh()");
      }
      await afterFrames(page);
      const heard = await page.evaluate(() => window.__log.splice(0));
      const moves = heard.filter(e => e.startsWith("mousemove@"));
      const buttons = heard.filter(e => BUTTON_EVENTS.test(e));
      if (shared) {
        assert.deepEqual([...moves, ...buttons], [], "the hold dropped the user's moves and click");
      } else {
        assert.ok(moves.length, `the user's moves reached the page: ${JSON.stringify(heard)}`);
        assert.deepEqual(buttons, ["mousedown@agentbtn", "mouseup@agentbtn", "click@agentbtn"], "the user's click reached the page");
      }
      assert.equal(await takeoverPrompt(page), true, "the user's press in the agent's page asks them to take over");
    } finally {
      await page?.mouse.up().catch(() => {});
      if (page) await backToUserTab(page).catch(() => {});
      await closeUserLab();
      if (page) {
        await page.close().catch(() => {});
        if (opened.includes(page)) opened.splice(opened.indexOf(page), 1);
      }
    }
    assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
  });
}

test("a press the agent holds on its text leaves the user's press and release in their tab", { timeout: 90_000 }, async () => {
  // The snapshot layer's replay: Gecko's press on text captures the mouse for
  // the whole process, so the user's press, their first event there, went
  // to the agent's page, where the guard dropped it. Their page got the
  // release alone.
  const before = await h.call("dev.viewState");
  const BUTTONS = new Set(["pointerdown", "mousedown", "mouseup", "click"]);
  for (const [what, x, y, at] of [
    ["a click on their button", 90, 40, "userbtn"],
    ["a press on their text", 60, 230, "usertext"],
  ]) {
    let page = null;
    try {
      const pair = await labPair(`${h.baseUrl}/?user=${Date.now()}`);
      assert.ok(pair.same, `${what}: one process`);
      page = pair.page;
      await page.mouse.move(30, 230);
      await page.mouse.down();
      await page.evaluate(() => window.__log.splice(0));
      await inUserLab("window.__log.splice(0); return true;");
      // The user's pointer rests over their tab: the press is their first event here.
      await userMouse([["mousedown", x, y, 1], ["mouseup", x, y, 0]]);
      await h.sleep(300);
      const userLog = await inUserLab("return window.__log.splice(0)");
      assert.deepEqual(
        userLog.filter(e => BUTTONS.has(e.split("@")[0])),
        ["pointerdown", "mousedown", "mouseup", "click"].map(type => `${type}@${at}`),
        `${what}: the user's page got their whole click: ${JSON.stringify(userLog)}`
      );
      assert.deepEqual(await page.evaluate(() => window.__log.splice(0)), [], `${what}: the agent's page heard none of it`);
      // The agent's press holds on: its drag selects its text, and its release lands.
      await page.mouse.move(400, 232);
      const selected = await page.evaluate(() => String(getSelection()));
      assert.ok(/text that a press/.test(selected), `${what}: the agent's drag still selects: ${JSON.stringify(selected)}`);
      await page.mouse.up();
      assert.ok((await page.evaluate(() => window.__log.splice(0))).includes("mouseup@agenttext"), `${what}: the agent's release lands on its text`);
    } finally {
      await page?.mouse.up().catch(() => {});
      await closeUserLab();
    }
  }
  assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
});

test("an agent's click waits while the user holds the mouse in a tab of its process, and never lands there", { timeout: 90_000 }, async () => {
  // While the user held a selection drag, the agent's click landed its
  // press in the user's tab: focus moved there and their selection jumped.
  const before = await h.call("dev.viewState");
  try {
    const { page, same } = await labPair(`${h.baseUrl}/?user=${Date.now()}`);
    assert.ok(same, "one process");
    await userMouse([["mousemove", 30, 230, 0], ["mousedown", 30, 230, 1], ["mousemove", 200, 232, 1]]);
    await inUserLab("window.__log.splice(0); return true;");
    await page.evaluate(() => window.__log.splice(0));
    const t0 = Date.now();
    let settled = null;
    const click = page.click("#agentbtn", { timeout: 6000 }).then(
      () => (settled = "clicked"),
      e => (settled = e.message)
    );
    await h.sleep(800);
    assert.equal(settled, null, "the click waits while the user holds the mouse");
    assert.deepEqual(await inUserLab("return window.__log.splice(0)"), [], "the user's page heard nothing of the agent's click");
    await userMouse([["mousemove", 300, 232, 1], ["mouseup", 300, 232, 0]]);
    await click;
    assert.equal(settled, "clicked", `the click went on once the user let go (${Date.now() - t0} ms)`);
    assert.ok((await page.evaluate(() => window.__log.splice(0))).includes("click@agentbtn"), "the agent's click reached its own button");
    // From the user's press (just after the "u") to their release, and no
    // further: the agent's moves toward its button never reached the drag.
    const selected = await inUserLab("return String(getSelection())");
    assert.ok(/^u?ser text that a press starts/.test(selected), `the user's selection is theirs: ${JSON.stringify(selected)}`);
  } finally {
    await closeUserLab();
  }
  assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
});

test("one task's held press doesn't take another task's click in its process", { timeout: 60_000 }, async () => {
  const otherTask = await h.taskSpace("input capture, task two");
  const [one, two] = await inOneProcess(async () => [await homePage(), track(await h.newPageAt(otherTask, `${h.baseUrl}/?two=${Date.now()}`))]);
  assert.equal(await pidOf(one), await pidOf(two), "one process");
  await one.evaluate(new Function(LAB_PAGE("one")));
  await two.evaluate(new Function(LAB_PAGE("two")));
  await one.mouse.move(30, 230);
  await one.mouse.down();
  try {
    await one.evaluate(() => window.__log.splice(0));
    let settled = null;
    const click = two.click("#twobtn", { timeout: 6000 }).then(
      () => (settled = "clicked"),
      e => (settled = e.message)
    );
    await h.sleep(600);
    assert.equal(settled, null, "the second task's click waits for the first one's press");
    assert.deepEqual(await one.evaluate(() => window.__log.splice(0)), [], "the first task's page heard nothing of it");
    await one.mouse.up();
    await click;
    assert.equal(settled, "clicked");
    assert.ok((await two.evaluate(() => window.__log.splice(0))).includes("click@twobtn"));
  } finally {
    await one.mouse.up().catch(() => {});
  }
});

test("an agent's press waits while the user composes text in a tab of its process, and never commits their word", { timeout: 90_000 }, async () => {
  // One IMEStateManager per process: any mouse button event zenius sent
  // there committed the user's composition.
  const before = await h.call("dev.viewState");
  try {
    const { page, same } = await labPair(`${h.baseUrl}/?user=${Date.now()}`);
    assert.ok(same, "one process");
    for (const field of ["userfield", "usereditable"]) {
      // The user clicks into their field and starts a word.
      const box = await inUserLab(`const r = document.getElementById("${field}").getBoundingClientRect(); return [r.x + 10, r.y + r.height / 2];`);
      await userMouse([["mousemove", ...box, 0], ["mousedown", ...box, 1], ["mouseup", ...box, 0]]);
      assert.equal(await userIme("start"), true, `${field}: the user is composing`);
      await inUserLab("window.__log.splice(0); return true;");
      await page.evaluate(() => window.__log.splice(0));

      // Held back until its timeout, with the cause named; the word stays open.
      const t0 = Date.now();
      const failed = await outcome(page.click("#agentbtn", { timeout: 1200 }));
      assert.equal(failed.code, "ZEN_TIMEOUT", `${field}: ${failed.message ?? failed}`);
      assert.equal(failed.data?.reason, "user_composing");
      assert.match(failed.message, /page\.click timed out after \d+ms: the user is composing text in another tab of the browser, and a mouse press would commit their word/);
      assert.ok(Date.now() - t0 >= 1100, "it waited out its timeout");
      const raw = await outcome(page.mouse.click(60, 30));
      assert.equal(raw.data?.reason, "user_composing", `${field}: page.mouse.click too: ${raw.message ?? raw}`);
      assert.equal(await userIme("state"), true, `${field}: the user is still composing`);
      assert.deepEqual(await inUserLab("return window.__log.splice(0)"), [], `${field}: nothing reached the user's page, and nothing committed`);
      assert.ok(!(await page.evaluate(() => window.__log.splice(0))).some(e => /^(mousedown|mouseup|click)@/.test(e)), `${field}: no press reached the agent's page`);

      // A click that waits goes on once the user commits their word, which stays theirs, once.
      const click = page.click("#agentbtn", { timeout: 8000 });
      await h.sleep(500);
      assert.equal(await userIme("state"), true, `${field}: still composing while the click waits`);
      assert.equal(await userIme("commit"), false);
      await click;
      assert.ok((await page.evaluate(() => window.__log.splice(0))).includes("click@agentbtn"), `${field}: the click landed`);
      const userLog = await inUserLab("return window.__log.splice(0)");
      assert.equal(userLog.filter(e => e.startsWith("compositionend@")).length, 1, `${field}: one compositionend, the user's: ${JSON.stringify(userLog)}`);
      const text = await inUserLab(`const el = document.getElementById("${field}"); return el.value ?? el.textContent;`);
      assert.equal(text, "に", `${field}: the user's word, once`);
    }
  } finally {
    await closeUserLab();
  }
  assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
});

test("a press the agent holds isn't let go while the user composes, and goes once they're done", { timeout: 60_000 }, async () => {
  // A held press's release is a mouse button event too: the user's move
  // reaches the hidden agent page through its capture, and the release that
  // follows waits for the word.
  try {
    const { page, same } = await labPair(`${h.baseUrl}/?user=${Date.now()}`);
    assert.ok(same, "one process");
    const box = await inUserLab(`const r = document.getElementById("userfield").getBoundingClientRect(); return [r.x + 10, r.y + r.height / 2];`);
    await userMouse([["mousemove", ...box, 0], ["mousedown", ...box, 1], ["mouseup", ...box, 0]]);
    await page.mouse.move(30, 230);
    await page.mouse.down();
    assert.equal(await userIme("start"), true);
    await inUserLab("window.__log.splice(0); return true;");
    await page.evaluate(() => window.__log.splice(0));
    await userMouse([["mousemove", 60, 30, 0], ["mousemove", 70, 35, 0], ["mousemove", 80, 40, 0]]);
    await h.sleep(300);
    assert.equal(await userIme("state"), true, "the user's word is still open");
    // None of the user's events reach the agent's page while the release
    // waits. Gecko's own handling of the first one still steps the press's
    // selection drag (selectstart): ending the drag first, as when nobody
    // composes, would commit the word (a known limit).
    const during = await page.evaluate(() => window.__log.splice(0));
    assert.deepEqual(during.filter(e => !e.startsWith("selectstart@")), [], "while the release waits, none of the user's input reaches the agent's page");
    const up = await outcome(page.mouse.up());
    assert.equal(up.data?.reason, "user_composing", `the agent's release waits too: ${up.message ?? up}`);
    assert.equal(await userIme("commit"), false);
    await h.sleep(300);
    await userMouse(USER_CLICK);
    await h.sleep(200);
    const userLog = await inUserLab("return window.__log.splice(0)");
    assert.equal(userLog.filter(e => e.startsWith("compositionend@")).length, 1, `one compositionend: ${JSON.stringify(userLog)}`);
    assert.ok(userLog.includes("click@userbtn"), `the user's next click is theirs: ${JSON.stringify(userLog)}`);
    assert.deepEqual(await page.evaluate(() => window.__log.splice(0)), [], "nor afterwards, and the release went unseen");
    await page.mouse.up();
  } finally {
    await closeUserLab();
  }
});

test("movementX counts from each pointer's own last point, not from the other's in another tab of the process", { timeout: 60_000 }, async () => {
  // Gecko counts a move's movementX/Y from the process's last move,
  // whatever tab it was in: the agent's first move
  // read the user's pointer in another tab, and the user's next move jumped
  // by the distance to the agent's.
  const LOG_MOVES = `window.__moves = [];
    for (const type of ["pointermove", "mousemove"]) {
      addEventListener(type, e => window.__moves.push([type, e.clientX, e.clientY, e.movementX, e.movementY].join(" ")), true);
    }
    return true;`;
  const agentMoves = page => page.evaluate(() => window.__moves.splice(0));
  const userMoves = () => inUserLab("return window.__moves.splice(0)");
  let page = null;
  try {
    ({ page } = await labPair(`${h.baseUrl}/?user=${Date.now()}`).then(p => {
      assert.ok(p.same, "the user's tab is in the agent's process");
      return p;
    }));
    await page.evaluate(new Function(LOG_MOVES));
    await inUserLab(LOG_MOVES);
    // Earlier tests' moves in this process may hide the first one.
    await userMouse([["mousemove", 90, 95, 0]]);
    await userMoves();
    await userMouse([["mousemove", 100, 100, 0], ["mousemove", 110, 105, 0]]);
    assert.deepEqual(await userMoves(), ["pointermove 100 100 10 5", "mousemove 100 100 10 5", "pointermove 110 105 10 5", "mousemove 110 105 10 5"]);

    await page.mouse.move(300, 300);
    await page.mouse.move(310, 304);
    assert.deepEqual(
      await agentMoves(page),
      ["pointermove 300 300 0 0", "mousemove 300 300 0 0", "pointermove 310 304 10 4", "mousemove 310 304 10 4"],
      "the agent's first move in a tab counts 0, not from the user's pointer, and its next from its own"
    );
    // The agent's pointer left its tab when the call ended, as a real one
    // leaves the window: the user's next move counts from nothing, the one
    // after from theirs.
    await userMouse([["mousemove", 112, 106, 0], ["mousemove", 114, 107, 0]]);
    assert.deepEqual(
      await userMoves(),
      ["pointermove 112 106 0 0", "mousemove 112 106 0 0", "pointermove 114 107 2 1", "mousemove 114 107 2 1"],
      "the user's moves count from their own point, never from the agent's"
    );
    await page.mouse.move(320, 310, { steps: 2 });
    assert.deepEqual(
      await agentMoves(page),
      ["pointermove 315 307 5 3", "mousemove 315 307 5 3", "pointermove 320 310 5 3", "mousemove 320 310 5 3"],
      "after the user's moves, the agent's count from its own last point"
    );
    // A wheel ends its transaction with hidden moves of zenius's.
    await page.mouse.wheel(0, 40);
    await userMouse([["mousemove", 116, 108, 0], ["mousemove", 118, 109, 0]]);
    assert.deepEqual(
      await userMoves(),
      ["pointermove 116 108 0 0", "mousemove 116 108 0 0", "pointermove 118 109 2 1", "mousemove 118 109 2 1"],
      "after the agent's wheel too"
    );
    assert.deepEqual(await agentMoves(page), [], "the agent's page heard none of the user's moves, nor zenius's hidden ones");
  } finally {
    await closeUserLab();
  }
});

test("the user's wheel during an agent's wheel motion stays in the user's page, and the agent's in the agent's", { timeout: 60_000 }, async t => {
  // Gecko keeps one wheel transaction per content process. On the Mac (the
  // user's hands-on stretch), the tail of the user's momentum scroll went to
  // the agent's hidden page during an agent's motion: the user's page
  // scrolled (APZ) but never heard it, and the agent's page did.
  if (h.platform !== "linux") {
    t.skip("the user's wheel comes through headless Zen's native scroll synthesis");
    return;
  }
  let page;
  try {
    ({ page } = await labPair(`${h.baseUrl}/?user=${Date.now()}`).then(p => {
      assert.ok(p.same, "the two tabs share a process");
      return track(p.page), p;
    }));
    await page.evaluate(new Function(LOG_WHEELS));
    await inUserLab(LOG_WHEELS);
    await userWheel({});
    const [mine] = await inUserLab("return window.__wheels.splice(0)");
    assert.ok(mine > 0, "the user's own wheel reached their page");
    const [agent] = await Promise.all([
      page.mouse.wheel(0, 900).then(() => "ok", e => e),
      h.sleep(15).then(() => userWheel({ n: 12 })),
    ]);
    assert.equal(agent, "ok");
    const agentHeard = await page.evaluate(() => window.__wheels.splice(0));
    assert.equal(agentHeard.length, 12, "the agent's page heard its own motion, every event of it");
    assert.ok(!agentHeard.includes(mine), `none of the user's wheel reached the agent's page: ${agentHeard}`);
    assert.deepEqual(await inUserLab("return window.__wheels.splice(0)"), Array(12).fill(mine), "the user's page heard all of theirs, and none of the agent's");
  } finally {
    await closeUserLab();
  }
});

test("an agent's wheel motion keeps scrolling what its first event scrolled, as one gesture does", async () => {
  // Gecko sends a gesture's events to its first one's target, so a page
  // keeps scrolling when a scroll box comes under the pointer. zenius ends
  // its gesture after each event, so the user's wheel can't join it.
  const page = track(await h.newPageAt(task, `${h.baseUrl}/?latch=${Date.now()}`));
  await delayedShown(page);
  await page.evaluate(() => {
    document.body.style.minHeight = "6000px";
    const box = document.createElement("div");
    box.id = "latch-box";
    box.style.cssText = "position: absolute; left: 0; top: 400px; width: 400px; height: 200px; overflow: auto;";
    box.innerHTML = '<div style="height: 3000px"></div>';
    document.body.append(box);
    scrollTo(0, 0);
  });
  await page.mouse.move(100, 100);
  await page.mouse.wheel(0, 900);
  const state = await page.evaluate(() => ({ scrollY: Math.round(scrollY), box: document.querySelector("#latch-box").scrollTop }));
  assert.equal(state.box, 0, "the box that came under the pointer didn't scroll");
  assert.equal(state.scrollY, 900, "the page scrolled the whole motion");
});

test("a click doesn't wait out frames its hidden tab can't get (back-to-back clicks took 110 ms)", async () => {
  // A hidden agent tab paints, and the compositor acknowledges its paints
  // only when it renders for another reason, so after two of them its
  // refresh driver waits and no frame comes for 200 to 500 ms. The click's
  // settle waited out its 100 ms cap each time. Here the page's refresh
  // driver is held under test control: no frame comes at all.
  const page = await homePage();
  await page.evaluate(() => {
    const b = document.createElement("button");
    b.id = "frameless";
    b.textContent = "frameless";
    document.body.append(b);
  });
  await page.click("#frameless");
  const frames = on =>
    h.call("dev.evalChrome", {
      arg: { space: page.spaceId, page: page.label, code: `const u = actor.contentWindow.windowUtils; ${on ? "u.restoreNormalRefresh()" : "u.advanceTimeAndRefresh(0)"}; return true;` },
      code: `${CAPTURE_SERVICE} const { browser } = ZeniusService.resolvePage(arg); return await ZeniusService.content(browser.browsingContext, "dev#evalContent", { code: arg.code, privileged: true });`,
    });
  await frames(false);
  try {
    const took = [];
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      await page.click("#frameless");
      took.push(Math.round(performance.now() - start));
    }
    took.sort((a, b) => a - b);
    assert.ok(took[2] < 90, `with no frames, the median click took ${took[2]} ms (the old settle: 100 ms or more): ${took}`);
  } finally {
    await frames(true);
  }
});

test("an agent's wheel motion that scrolls a same-site frame under the pointer keeps scrolling the page, and never stalls", async () => {
  // zenius ends its gesture after each event, so an event of the motion
  // lands in whatever is under the pointer, a same-site frame's document
  // too. zenius's check that the event went out didn't see that document:
  // each such step waited 1.6 s as if lost.
  const page = track(await h.newPageAt(task, `${h.baseUrl}/?latchframe=${Date.now()}`));
  await delayedShown(page);
  await page.evaluate(
    src =>
      new Promise(resolve => {
        document.body.style.minHeight = "6000px";
        const f = document.createElement("iframe");
        f.id = "latch-frame";
        f.src = src;
        f.style.cssText = "position: absolute; left: 0; top: 400px; width: 400px; height: 300px; border: 0;";
        f.onload = () => resolve(true);
        document.body.append(f);
        scrollTo(0, 0);
      }),
    `${h.baseUrl}/?inner=${Date.now()}`
  );
  await page.evaluate(() => {
    document.querySelector("#latch-frame").contentDocument.body.style.minHeight = "3000px";
    return true;
  });
  await page.mouse.move(100, 100);
  const t0 = Date.now();
  await page.mouse.wheel(0, 900);
  const took = Date.now() - t0;
  const state = await page.evaluate(() => ({
    scrollY: Math.round(scrollY),
    frame: Math.round(document.querySelector("#latch-frame").contentWindow.scrollY),
  }));
  assert.equal(state.frame, 0, "the frame that came under the pointer didn't take the motion");
  assert.equal(state.scrollY, 900, "the page scrolled the whole motion");
  assert.ok(took < 1000, `no step waited as if lost: ${took} ms`);
});

test("an agent's wheel waits while the user scrolls in a tab of its process, and fails with user_scrolling past its deadline", { timeout: 60_000 }, async t => {
  // It stalled for 1.6 s a lost event, and three calls ended 8 s later with
  // ZEN_PAGE_UNRESPONSIVE (the hands-on stretch).
  if (h.platform !== "linux") {
    t.skip("the user's wheel comes through headless Zen's native scroll synthesis");
    return;
  }
  let page;
  try {
    ({ page } = await labPair(`${h.baseUrl}/?user=${Date.now()}`).then(p => {
      assert.ok(p.same, "the two tabs share a process");
      return track(p.page), p;
    }));
    await page.evaluate(new Function(LOG_WHEELS));
    await inUserLab(LOG_WHEELS);
    // A short scroll: the agent's wheel goes out once the user's has been quiet.
    const start = Date.now();
    const [short] = await Promise.all([
      h.sleep(100).then(() => page.mouse.wheel(0, 300).then(() => Date.now() - start, e => e)),
      userWheel({ n: 50, gapMs: 16 }),
    ]);
    assert.equal(typeof short, "number", `the wheel went through: ${short?.message}`);
    const agentHeard = await page.evaluate(() => window.__wheels.splice(0));
    assert.equal(agentHeard.length, 4, "all of the agent's motion, after the user's scroll");
    // Each of the user's events has the same delta, but a busy content
    // process merges wheel events its page hasn't heard yet (Gecko coalesces
    // them): under test-all's load their page heard 1596 for two of 798.
    const userHeard = await inUserLab("return window.__wheels.splice(0)");
    const unit = Math.min(...userHeard);
    assert.ok(
      userHeard.length > 0 && userHeard.every(d => d % unit === 0) && !userHeard.some(d => agentHeard.includes(d)),
      `the user's page heard only their own wheel: ${[...new Set(userHeard)]} (the agent's page: ${agentHeard})`
    );
    // A scroll longer than the call's 3 s: the call fails at its deadline.
    let took = null;
    const [long] = await Promise.all([
      h.sleep(100).then(() => {
        const t0 = Date.now();
        return page.mouse.wheel(0, 300).then(
          () => null,
          e => ((took = Date.now() - t0), e)
        );
      }),
      userWheel({ n: 280, gapMs: 16 }),
    ]);
    assert.equal(long?.code, "ZEN_TIMEOUT", `the wheel failed for the user's scroll: ${long?.code} ${long?.message}`);
    assert.equal(long.data?.reason, "user_scrolling");
    assert.ok(took >= 2800 && took < 4500, `at its deadline, not the 8 s backstop: ${took} ms`);
    assert.deepEqual(await page.evaluate(() => window.__wheels.splice(0)), [], "nothing of it reached the agent's page");
  } finally {
    await closeUserLab();
  }
});

test("a reflow re-hovers neither page at the other's pointer: the agent's pointer leaves its tab after each call", { timeout: 60_000 }, async () => {
  // Gecko re-hit-tests a page the pointer is in after a reflow, and puts
  // pointerover/out and :hover at the process's last pointer point. After
  // an agent's move, a reflow in the user's same-site tab moved their :hover
  // to the agent's point, where a hover menu opened (I1). After the user's
  // move, a reflow in the agent's page did so at the user's point.
  const MENU = `
    document.head.insertAdjacentHTML("beforeend", "<style>#menu { display: none } #menuhost:hover #menu { display: block }</style>");
    document.body.insertAdjacentHTML("beforeend", '<div id=menuhost style="position:absolute;left:280px;top:280px;width:100px;height:60px"><div id=menu>menu</div></div>');
    window.__heard = [];
    for (const type of ["pointerover", "pointerout", "pointerenter", "pointerleave", "mouseover", "mouseout"]) {
      addEventListener(type, e => window.__heard.push(type + "@" + (e.target.id || e.target.nodeName)), true);
    }
    return true;`;
  const STATE = `return {
    heard: window.__heard.splice(0),
    hover: [...document.querySelectorAll(":hover")].map(e => e.id || e.nodeName).join(">"),
    menu: getComputedStyle(document.getElementById("menu")).display,
  };`;
  const REFLOW = `document.body.insertAdjacentHTML("afterbegin", '<div style="height:30px">shim</div>'); document.body.offsetHeight; return true;`;
  let page = null;
  try {
    ({ page } = await labPair(`${h.baseUrl}/?user=${Date.now()}`).then(p => {
      assert.ok(p.same, "the user's tab is in the agent's process");
      return p;
    }));
    await page.evaluate(new Function(MENU));
    await inUserLab(MENU);
    await userMouse([["mousemove", 100, 100, 0], ["mousemove", 110, 105, 0]]);
    const user = await inUserLab(STATE);
    assert.equal(user.hover, "HTML>BODY>userpad");
    await page.mouse.move(300, 300);
    const agent = await page.evaluate(new Function(STATE));
    assert.deepEqual([agent.hover, agent.menu], ["HTML>BODY>menuhost", "block"], "the agent's pointer opened its page's hover menu");

    await inUserLab(REFLOW);
    await h.sleep(300);
    assert.deepEqual(await inUserLab(STATE), { heard: [], hover: user.hover, menu: "none" }, "a reflow under the user's still pointer leaves their hover where it is");
    assert.deepEqual(await page.evaluate(new Function(STATE)), { heard: [], hover: agent.hover, menu: "block" }, "the agent's page kept its hover, and heard nothing of the pointer leaving");

    await userMouse([["mousemove", 112, 106, 0]]);
    await inUserLab(STATE);
    await page.evaluate(new Function(REFLOW));
    await h.sleep(300);
    assert.deepEqual(await page.evaluate(new Function(STATE)), { heard: [], hover: agent.hover, menu: "block" }, "a reflow in the agent's page after the user's move doesn't hover it at the user's point");

    await page.mouse.move(310, 304);
    assert.deepEqual(await page.evaluate(new Function(STATE)), { heard: [], hover: agent.hover, menu: "block" }, "the agent's next move comes back in without a boundary event");
  } finally {
    await closeUserLab();
  }
});
