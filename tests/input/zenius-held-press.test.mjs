// zenius's own checks for page actions, beyond Ego's cases: input state
// Gecko shares between a process's tabs (mouse capture, pointer capture),
// while the agent holds a press. The user's clicks, moves and presses in
// their own tab of that process stay out of the agent's page, on the real
// mouse's pointer id too, and the agent's release makes no click but its
// own. The shared setup is in zenius-lib.mjs.
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import {
  afterFrames,
  afterZeniusTest,
  CAPTURE_SERVICE,
  closeUserLab,
  h,
  homePage,
  inOneProcess,
  inUserLab,
  labPair,
  opened,
  openUserLab,
  outcome,
  pidOf,
  shareMousePointerId,
  startZenius,
  stopZenius,
  task,
  track,
  until,
  USER_CLICK,
  userMouse,
  userPid,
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

/** Chrome-privileged code in the user's tab, with `actor` as dev#evalContent gives it. */
function inUserTabChrome(code) {
  return h.call("dev.evalChrome", {
    arg: code,
    code: `${CAPTURE_SERVICE} return await ZeniusService.content(win.__zenInputUserTab.linkedBrowser.browsingContext, "dev#evalContent", { code: arg, privileged: true });`,
  });
}

test("the input guard listens only in processes where a task page lives, and leaves with the last one (I4)", { timeout: 60_000 }, async () => {
  // In an earlier version, ZeniusInput's capture listeners were on every
  // tab's chrome event handler from the start, and with no agent connected
  // they handled every mouse, pointer and wheel event of the user's tabs.
  // Only the guard adds these two in the capture phase.
  const GUARD_LISTENERS = `return Services.els.getListenerInfoFor(actor.docShell.chromeEventHandler)
    .filter(i => i.capturing && !i.inSystemEventGroup && (i.type === "pointerrawupdate" || i.type === "gotpointercapture")).length;`;
  const guardInUserTab = () => inUserTabChrome(GUARD_LISTENERS);
  try {
    await inOneProcess(() => openUserLab(`${h.crossUrl}/?user=${Date.now()}`));
    assert.equal(await guardInUserTab(), 0, "no task page in the process: no guard listener in the user's tab");

    // A text document has no frames, so the page lives in one process.
    const elsewhere = track(await h.newPageAt(task, `${h.baseUrl}/api/text?elsewhere=${Date.now()}`));
    assert.notEqual(await pidOf(elsewhere), await userPid(), "that task page is in another process");
    await h.sleep(300);
    assert.equal(await guardInUserTab(), 0, "a task page in another process: still none");

    const here = await inOneProcess(async () => track(await h.newPageAt(task, `${h.crossUrl}/api/text?here=${Date.now()}`)));
    assert.equal(await pidOf(here), await userPid(), "this one shares the user's tab's process");
    await until("a task page in the process: the guard listens in the user's tab", async () => (await guardInUserTab()) === 2);

    await here.close();
    opened.splice(opened.indexOf(here), 1);
    await until("its last task page gone, so are the guard's listeners", async () => (await guardInUserTab()) === 0);
  } finally {
    await closeUserLab();
  }
});

test("a press the agent holds keeps the user's mouse in the user's tab: a selection in its process, a pointer capture in any, on the real mouse's pointer id", { timeout: 90_000 }, async () => {
  // While zenius held a press in a hidden agent page, a selection drag there
  // took the user's moves and first press in the same process, and the
  // page's pointer capture took the user's whole gesture in any process.
  await shareMousePointerId();
  const before = await h.call("dev.viewState");
  for (const [where, url, target] of [
    ["same process, a selection drag", `${h.baseUrl}/?user=${Date.now()}`, [30, 230]],
    ["another process, a pointer capture", `${h.crossUrl}/?user=${Date.now()}`, [60, 140]],
  ]) {
    let page = null;
    try {
      ({ page } = await labPair(url).then(p => {
        assert.equal(p.same, where.startsWith("same"), `${where}: the user's tab is ${p.same ? "in" : "outside"} the agent's process`);
        return p;
      }));
      await page.mouse.move(...target);
      await page.mouse.down();
      await page.evaluate(() => window.__log.splice(0));
      const selection = await page.evaluate(() => String(getSelection()));
      if (where.endsWith("a pointer capture")) {
        assert.ok(await page.evaluate(() => window.__captured?.el.hasPointerCapture(window.__captured.id)), `${where}: the agent's page holds the pointer`);
      }
      // The user's first event ends the press. The parent sends the user's
      // input to the process whose page holds the pointer capture until
      // that process says the capture is gone, so the rest of the click
      // waits until the page has lost it: the page's answer comes after
      // that word.
      await userMouse(USER_CLICK.slice(0, 1));
      await until(`${where}: the agent's page let go of the pointer`, () =>
        page.evaluate(() => !window.__captured?.el.hasPointerCapture(window.__captured.id))
      );
      await userMouse(USER_CLICK.slice(1));
      await h.sleep(300);
      const userLog = await inUserLab("return window.__log.splice(0)");
      assert.ok(userLog.includes("click@userbtn"), `${where}: the user's click reached their button: ${JSON.stringify(userLog)}`);
      // Not even through what Gecko does with the user's first event there:
      // a selection drag step, or the page's pending pointer capture taken
      // at the user's point (the snapshot layer's rerun).
      assert.deepEqual(await page.evaluate(() => window.__log.splice(0)), [], `${where}: the agent's page heard none of the user's input`);
      assert.equal(await page.evaluate(() => String(getSelection())), selection, `${where}: the agent's selection didn't move to the user's point`);
      await page.mouse.up();
      assert.ok((await page.evaluate(() => window.__log.splice(0))).some(e => e.startsWith("mouseup@")), `${where}: the agent's own release still reaches its page`);
    } finally {
      await page?.mouse.up().catch(() => {});
      await closeUserLab();
    }
  }
  assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
});

for (const [when, release] of [
  ["as the user's first event ends the agent's press", null],
  ["right behind the agent's own release", page => page.mouse.up()],
]) {
  test(`the user's quickest click ${when} stays out of the agent's page, whose pointer capture the parent still follows, on the real mouse's pointer id`, { timeout: 120_000 }, async () => {
    await shareMousePointerId();
    // The parent sends the user's mouse to the process of a page that holds
    // the pointer capture until a message from that process says it's gone.
    // Each release, the guard's or the agent's, holds the user's input in
    // the tab until the parent has heard: what comes meanwhile is dropped.
    // The user's click may be lost then, but the agent's page never gets it.
    const before = await h.call("dev.viewState");
    for (let run = 1; run <= 5; run++) {
      let page = null;
      try {
        const pair = await labPair(`${h.crossUrl}/?user=${Date.now()}`);
        page = pair.page;
        assert.ok(!pair.same, "the user's tab is in another process");
        await page.mouse.move(60, 140);
        await page.mouse.down();
        assert.ok(await page.evaluate(() => window.__captured?.el.hasPointerCapture(window.__captured.id)), "the agent's page holds the pointer");
        await page.evaluate(() => window.__log.splice(0));
        const agentCall = release?.(page);
        await userMouse(USER_CLICK, -1);
        await agentCall;
        // Its moves go out at the button events, so none can come after the hold.
        await h.sleep(300);
        // Its own release and click are on its pad; the user's input would come at their point.
        const heard = (await page.evaluate(() => window.__log.splice(0))).filter(e => !e.endsWith("@agentpad"));
        assert.deepEqual(heard, [], `run ${run}: the agent's page heard none of the user's input`);
      } finally {
        await page?.mouse.up().catch(() => {});
        await closeUserLab();
        if (page) {
          await page.close().catch(() => {});
          if (opened.includes(page)) opened.splice(opened.indexOf(page), 1);
        }
      }
    }
    assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
  });
}

// The agent's process coalesces the mouse moves it gets and dispatches them
// at its next frame; only a button event sends them out sooner. So input
// that ends in moves tests the hold past the parent's answer: none of it may
// reach the agent's page either. Every run is recorded, so a failure shows
// how often the user's input got through. Each run reads the agent's log
// three frames after the input (afterFrames), by when any move its process
// coalesced has gone out; the test after these checks that order.
const USER_MOVES = [["mousemove", 60, 30, 0], ["mousemove", 90, 40, 0], ["mousemove", 100, 50, 0]];
const USER_CLICK_THEN_MOVES = [...USER_CLICK, ["mousemove", 100, 50, 0], ["mousemove", 110, 60, 0]];
for (const [when, release] of [
  ["as the user's first event ends the agent's press", null],
  ["right behind the agent's own release", page => page.mouse.up()],
]) {
  for (const [what, steps] of [
    ["moves", USER_MOVES],
    ["click and then moves", USER_CLICK_THEN_MOVES],
  ]) {
    test(`the user's ${what}, with no button after them, ${when}, stay out of the agent's page, on the real mouse's pointer id`, { timeout: 180_000 }, async () => {
      await shareMousePointerId();
      const before = await h.call("dev.viewState");
      const heard = [];
      for (let run = 1; run <= 10; run++) {
        let page = null;
        try {
          const pair = await labPair(`${h.crossUrl}/?user=${Date.now()}`);
          page = pair.page;
          assert.ok(!pair.same, "the user's tab is in another process");
          await page.mouse.move(60, 140);
          await page.mouse.down();
          assert.ok(await page.evaluate(() => window.__captured?.el.hasPointerCapture(window.__captured.id)), "the agent's page holds the pointer");
          await page.evaluate(() => window.__log.splice(0));
          const agentCall = release?.(page);
          await userMouse(steps, -1);
          await agentCall;
          // Counted from a request sent once the user's input and the agent's call are done.
          await afterFrames(page);
          // Its own release and click are on its pad; the user's input would come at their point.
          const events = (await page.evaluate(() => window.__log.splice(0))).filter(e => !e.endsWith("@agentpad"));
          if (events.length) heard.push(`run ${run}: ${events.join(" ")}`);
        } finally {
          await page?.mouse.up().catch(() => {});
          await closeUserLab();
          if (page) {
            await page.close().catch(() => {});
            if (opened.includes(page)) opened.splice(opened.indexOf(page), 1);
          }
        }
      }
      assert.deepEqual(heard, [], "the agent's page heard the user's input");
      assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
    });
  }
}

// Gecko keeps each document's last press of each button, a press the guard
// dropped too, and makes a click of the next release there on what that
// press's target and the release's have in common. The user's press that a
// capture brought to the agent's page, dropped there, came before the
// agent's own release: the agent's release made a trusted click on the
// page's body, at the agent's point, where a page that closes a dialog on a
// click outside it closed it.
for (const [when, agentClick, clicks] of [
  // The user's first move ended the agent's press out of the page's sight,
  // so its release has no click of its own. The user's press reaches the
  // agent's process ahead of the release: input comes ahead of a request
  // sent after it (as the next test shows).
  [
    "between its calls",
    async (page, userPress) => {
      await page.mouse.move(60, 140);
      await page.mouse.down();
      await userPress();
      await page.mouse.up();
    },
    [],
  ],
  // The guard leaves a press inside a call to that call. The page's pointer
  // capture, still on, brings the user's press to the agent's own target,
  // so the agent's click is the one its own press makes.
  [
    "inside its click",
    async (page, userPress) => {
      const click = outcome(page.mouse.click(60, 140, { delay: 800 }));
      await until("the agent's press", () => page.evaluate(() => window.__log.includes("mousedown@agentpad")));
      await userPress();
      assert.equal(await click, "ok");
    },
    ["click@agentpad"],
  ],
]) {
  test(`the agent's release ${when}, after the user's press that the guard dropped in its page, makes no click but its own (the real mouse's pointer id)`, { timeout: 120_000 }, async () => {
    // The parent sends the user's press there by the page's capture of the agent's press.
    await shareMousePointerId();
    const before = await h.call("dev.viewState");
    for (let run = 1; run <= 3; run++) {
      let page = null;
      let userHeld = false;
      try {
        const pair = await labPair(`${h.crossUrl}/?user=${Date.now()}`);
        page = pair.page;
        assert.ok(!pair.same, "the user's tab is in another process");
        await page.evaluate(() => {
          window.__clicks = [];
          for (const type of ["click", "auxclick", "dblclick"]) {
            addEventListener(type, e => window.__clicks.push(`${type}@${e.target.id || e.target.nodeName}`), true);
          }
        });
        await agentClick(page, async () => {
          assert.ok(await page.evaluate(() => window.__captured?.el.hasPointerCapture(window.__captured.id)), "the agent's page holds the pointer");
          await page.evaluate(() => window.__log.splice(0));
          userHeld = true;
          await userMouse([["mousemove", 60, 30, 0], ["mousemove", 90, 40, 0], ["mousedown", 90, 40, 1]], -1);
          await page.evaluate(() => 1);
        });
        userHeld = false;
        await userMouse([["mouseup", 90, 40, 0]], -1);
        await afterFrames(page);
        const got = await page.evaluate(() => ({ log: window.__log.filter(e => !e.startsWith("mousemove")), clicks: window.__clicks }));
        assert.deepEqual(got.clicks, clicks, `run ${run}: the agent's release made no click but its own`);
        assert.deepEqual(got.log, ["mouseup@agentpad", ...clicks], `run ${run}: the page heard the agent's release, and none of the user's input`);
      } finally {
        if (userHeld) {
          await userMouse([["mouseup", 90, 40, 0]], -1).catch(() => {});
        }
        await page?.mouse.up().catch(() => {});
        await closeUserLab();
        if (page) {
          await page.close().catch(() => {});
          if (opened.includes(page)) opened.splice(opened.indexOf(page), 1);
        }
      }
    }
    assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
  });
}

test("the release that ends the agent's double press unseen makes no click or dblclick in its page (the real mouse's pointer id)", { timeout: 120_000 }, async () => {
  // Gecko makes a dblclick of a release whose press counted two clicks, and
  // the hidden release stopped only the click. The user's move that ends
  // the press comes there by the page's capture of the agent's press.
  await shareMousePointerId();
  const before = await h.call("dev.viewState");
  for (let run = 1; run <= 3; run++) {
    let page = null;
    try {
      const pair = await labPair(`${h.crossUrl}/?user=${Date.now()}`);
      page = pair.page;
      assert.ok(!pair.same, "the user's tab is in another process");
      await page.evaluate(() => {
        window.__clicks = [];
        for (const type of ["click", "auxclick", "dblclick"]) {
          addEventListener(type, e => window.__clicks.push(`${type}@${e.target.id || e.target.nodeName}`), true);
        }
      });
      await page.mouse.move(60, 140);
      await page.mouse.down({ clickCount: 2 });
      assert.ok(await page.evaluate(() => window.__captured?.el.hasPointerCapture(window.__captured.id)), "the agent's page holds the pointer");
      await page.evaluate(() => window.__log.splice(0));
      // The user's first move ends the press.
      await userMouse([["mousemove", 60, 30, 0], ["mousemove", 90, 40, 0]], -1);
      await afterFrames(page);
      const got = await page.evaluate(() => ({ log: window.__log.filter(e => !e.startsWith("mousemove")), clicks: window.__clicks }));
      assert.deepEqual(got.clicks, [], `run ${run}: no click from the hidden release`);
      assert.deepEqual(got.log, [], `run ${run}: the page heard nothing of the release, nor of the user's input`);
    } finally {
      await page?.mouse.up().catch(() => {});
      await closeUserLab();
      if (page) {
        await page.close().catch(() => {});
        if (opened.includes(page)) opened.splice(opened.indexOf(page), 1);
      }
    }
  }
  assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
});

// Under load, the user's release came after the hold that dropped their
// press, and reached the agent's page with Gecko's click of the two. The
// parent sends a press's whole gesture where it sent the press, so the
// guard drops the rest of a press it dropped, whenever it comes. Here the
// user's events go straight to the agent's process, as the parent sends
// them there by the page's capture, with the release well after the hold.
test("the rest of the user's press that the guard dropped in an agent page stays out of it after the hold, its release and click too (the real mouse's pointer id)", { timeout: 60_000 }, async () => {
  await shareMousePointerId();
  const page = await homePage();
  await page.evaluate(() => {
    window.__heard = [];
    for (const type of ["pointerdown", "mousedown", "pointermove", "mousemove", "pointerup", "mouseup", "click", "auxclick"]) {
      addEventListener(type, e => e.isTrusted && window.__heard.push(type), true);
    }
  });
  // The user's mouse as the parent sends it to the agent's process: trusted, and not zenius's.
  const user = steps =>
    h.call("dev.evalContent", {
      space: page.spaceId,
      page: page.label,
      privileged: true,
      arg: steps,
      code: `const win = actor.contentWindow;
        for (const [type, x, y, buttons] of arg) {
          win.synthesizeMouseEvent(type, x, y, { identifier: 0, button: 0, buttons, clickCount: 1, modifiers: 0, inputSource: 1 },
            { isDOMEventSynthesized: false, isWidgetEventSynthesized: false, isAsyncEnabled: false });
        }
        return true;`,
    });
  const heard = () => page.evaluate(() => window.__heard.splice(0));
  try {
    await page.mouse.move(60, 140);
    await page.mouse.down();
    await heard();
    // The user's press ends the agent's out of the page's sight, and the
    // guard drops it, as it drops what the hold after that release meets.
    await user([["mousedown", 90, 40, 1]]);
    // Past the hold's 1 s cap: its move with the button down, then its release.
    await h.sleep(1500);
    await user([["mousemove", 95, 45, 1], ["mouseup", 95, 45, 0]]);
    await afterFrames(page);
    assert.deepEqual(await heard(), [], "the agent's page heard nothing of the user's press: not its move, its release or a click");
    // The guard forgot it: the user's next press there is the page's.
    await user([["mousedown", 100, 50, 1], ["mouseup", 100, 50, 0]]);
    await afterFrames(page);
    const later = await heard();
    assert.ok(["mousedown", "mouseup", "click"].every(type => later.includes(type)), `the page heard the user's next click: ${later}`);

    // A press dropped the same way, whose release goes where this process
    // can't see it: the user's next press there is a new one, the page's.
    await page.mouse.down();
    await heard();
    await user([["mousedown", 90, 40, 1]]);
    await h.sleep(1500);
    await user([["mousedown", 100, 50, 1], ["mouseup", 100, 50, 0]]);
    await afterFrames(page);
    const next = await heard();
    assert.ok(["mousedown", "mouseup", "click"].every(type => next.includes(type)), `the page heard the user's click after a release elsewhere: ${next}`);
  } finally {
    await page.mouse.up().catch(() => {});
  }
});

// zenius's mouse events carry a pointer id of their own, so a page's pointer
// capture of the agent's press holds the agent's pointer only: the parent
// never sends the user's mouse there, and nothing ends the agent's drag.
for (const [where, site] of [
  ["another process", () => h.crossUrl],
  ["the same process", () => h.baseUrl],
]) {
  test(`the agent's drag on a page that captures its pointer leaves the user's mouse with their tab in ${where}, and ends on the capturing element`, { timeout: 120_000 }, async () => {
    const before = await h.call("dev.viewState");
    for (let run = 1; run <= 2; run++) {
      let page = null;
      try {
        const pair = await labPair(`${site()}/?user=${Date.now()}`);
        page = pair.page;
        assert.equal(pair.same, where === "the same process", `the user's tab is ${pair.same ? "in" : "outside"} the agent's process`);
        await page.mouse.move(60, 140);
        await page.mouse.down();
        const id = await page.evaluate(() => (window.__captured?.el.hasPointerCapture(window.__captured.id) ? window.__captured.id : null));
        assert.ok(id !== null && id !== 0, `run ${run}: the page holds the agent's own pointer, not the real mouse's: ${id}`);
        await page.evaluate(() => window.__log.splice(0));
        await inUserLab("window.__log.splice(0); return true;");
        await userMouse(USER_CLICK_THEN_MOVES, -1);
        await afterFrames(page);
        await h.sleep(200);
        const userLog = await inUserLab("return window.__log.splice(0)");
        assert.ok(userLog[0]?.startsWith("mousemove@"), `run ${run}: the user's first event, a move, reached their tab: ${JSON.stringify(userLog)}`);
        for (const e of ["mousedown@userbtn", "mouseup@userbtn", "click@userbtn"]) {
          assert.ok(userLog.includes(e), `run ${run}: ${e} reached the user's tab: ${JSON.stringify(userLog)}`);
        }
        assert.deepEqual(await page.evaluate(() => window.__log.splice(0)), [], `run ${run}: the agent's page heard none of the user's input`);
        assert.ok(await page.evaluate(() => window.__captured.el.hasPointerCapture(window.__captured.id)), `run ${run}: the agent's press still holds the capture`);
        await page.mouse.move(300, 250, { steps: 3 });
        await page.mouse.up();
        // The page's pending capture is taken at the agent's own next move,
        // as at a real mouse's: every move past the pad goes to the pad.
        assert.deepEqual(
          await page.evaluate(() => window.__log.splice(0)),
          ["gotpointercapture@agentpad", "mousemove@agentpad", "mousemove@agentpad", "mousemove@agentpad", "mouseup@agentpad", "click@agentpad"],
          `run ${run}: the drag went on on the pad and ended there, with its click`
        );
      } finally {
        await page?.mouse.up().catch(() => {});
        await closeUserLab();
        if (page) {
          await page.close().catch(() => {});
          if (opened.includes(page)) opened.splice(opened.indexOf(page), 1);
        }
      }
    }
    assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
  });
}

test("the user's moves that a tab's process coalesced reach its page by the first frame after a later request, as the moves cases' read needs", { timeout: 60_000 }, async () => {
  // afterFrames rests on two things: the user's input reaches a page's
  // process ahead of a request sent after it, and Gecko sends out the moves
  // it coalesced at the next refresh tick, before that tick's animation
  // frames. The user's own tab, with no hold, shows both: by the first frame
  // after the request, their page has had their last move (coalesced moves
  // arrive as one event, at the last point). Should Gecko ever send it
  // later, this fails, and the moves cases' read must wait longer.
  const before = await h.call("dev.viewState");
  const [, lastX, lastY] = USER_MOVES.at(-1);
  try {
    await openUserLab(`${h.crossUrl}/?user=${Date.now()}`);
    await inUserLab("addEventListener('mousemove', e => (window.__lastMove = [e.clientX, e.clientY]), true); return true;");
    for (let run = 1; run <= 5; run++) {
      await inUserLab("window.__lastMove = null; return true;");
      await userMouse(USER_MOVES, -1);
      const seen = await inUserLab("return await new Promise(resolve => requestAnimationFrame(() => resolve(window.__lastMove)));");
      assert.ok(
        Array.isArray(seen) && Math.abs(seen[0] - lastX) <= 1 && Math.abs(seen[1] - lastY) <= 1,
        `run ${run}: the user's last move, at ${lastX},${lastY}, was in their page by the first frame (its last move: ${JSON.stringify(seen)})`
      );
    }
  } finally {
    await closeUserLab();
  }
  assert.deepEqual(await h.call("dev.viewState"), before, "the user's view is back as it was");
});
