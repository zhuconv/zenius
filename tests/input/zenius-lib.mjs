// zenius's own checks for page actions, beyond Ego's cases
// (tests/input/zenius-*.test.mjs): what the files share. Each file's
// before calls startZenius(), which opens the input harness and the task
// Space its tests act in, its after calls stopZenius(), and its afterEach
// calls afterZeniusTest(), which closes the pages a test opened and puts
// the agent's pointer id back. `h` and `task` are live bindings, set by
// startZenius().
import assert from "node:assert/strict";
import { untilTakesInput } from "../lib/user-input.mjs";
import { openHarness } from "./harness.mjs";

export let h;
export let task;

/** The file's before: the harness, and the task Space the tests act in. */
export async function startZenius() {
  h = await openHarness("zenius");
  task = await h.taskSpace("zenius checks");
}

/** The file's after: the harness ends its task Spaces. */
export async function stopZenius() {
  await h?.finish();
}

// Pages each test opened, closed after it: a Space holds at most 8.
export const opened = [];
export const track = page => (opened.push(page), page);
export const homePage = async () => track(await h.newPageAt(task, `${h.baseUrl}/?run=${Date.now()}`));

// A test that set the agent's pointer id (setAgentPointerId, shareMousePointerId).
let pointerShared = false;

/** The file's afterEach: the pages the test opened go, and the agent's own pointer id comes back. */
export async function afterZeniusTest() {
  while (opened.length) {
    await opened.pop().close().catch(() => {});
  }
  if (pointerShared) {
    pointerShared = false;
    await h.call("dev.evalChrome", { code: 'Services.prefs.clearUserPref("zenius.input.agentPointerId"); return true;' });
  }
}

export const value = (page, selector) => page.evaluate(sel => document.querySelector(sel).value, selector);

// ---- Input state Gecko shares between a process's tabs: mouse capture,
// pointer capture, IME composition

export const CAPTURE_SERVICE = 'const { ZeniusService } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/service.sys.mjs");';
export const LAB_PAGE = who => `
  document.body.replaceChildren();
  document.body.insertAdjacentHTML("beforeend",
    '<button id=${who}btn style="position:absolute;left:20px;top:20px;width:160px;height:40px">${who} button</button>' +
    '<div id=${who}pad style="position:absolute;left:20px;top:100px;width:200px;height:80px;background:#ddd"></div>' +
    '<p id=${who}text style="position:absolute;left:20px;top:220px;width:600px;margin:0;font:20px sans-serif">${who} text that a press starts to select, line one</p>' +
    '<input id=${who}field style="position:absolute;left:20px;top:300px;width:200px">' +
    '<div id=${who}editable contenteditable style="position:absolute;left:300px;top:300px;width:200px;height:24px;border:1px solid"></div>');
  document.getElementById("${who}pad").addEventListener("pointerdown", e => {
    e.target.setPointerCapture(e.pointerId);
    window.__captured = { el: e.target, id: e.pointerId };
  });
  window.__log = [];
  for (const type of ["mousedown", "mouseup", "click", "mousemove", "pointerdown", "gotpointercapture", "selectstart", "compositionstart", "compositionend", "input"]) {
    addEventListener(type, e => window.__log.push(type + "@" + (e.target.id || e.target.nodeName) + (e.isTrusted ? "" : "?") + (e.data ? " " + e.data : "")), true);
  }
  return true;`;

/**
 * Put the agent's mouse on the real mouse's pointer id for the rest of the
 * test (zenius.input.agentPointerId 0, the switch if a site breaks on the
 * agent's own id). A page's pointer capture of the agent's press then takes
 * the user's mouse too, through the parent, and the guard is what keeps it
 * out of the agent's page. afterEach puts the id back.
 */
export async function shareMousePointerId() {
  await setAgentPointerId(0);
}

/** Set zenius.input.agentPointerId for the rest of the test; afterEach clears it. */
export async function setAgentPointerId(id) {
  pointerShared = true;
  await h.call("dev.evalChrome", { code: `Services.prefs.setIntPref("zenius.input.agentPointerId", ${Number(id)}); return true;` });
}

/**
 * Open each new tab of a site in one content process while `fn` runs, as
 * tests/snapshot/tools/process-input-probe.mjs does: with one process
 * allowed, Gecko's MinTabSelector always picks the site's first.
 */
export async function inOneProcess(fn) {
  const was = await h.call("dev.evalChrome", {
    code: `const n = "dom.ipc.processCount.webIsolated";
      const was = Services.prefs.prefHasUserValue(n) ? Services.prefs.getIntPref(n) : null;
      Services.prefs.setIntPref(n, 1);
      return was;`,
  });
  try {
    return await fn();
  } finally {
    await h.call("dev.evalChrome", {
      arg: was,
      code: `const n = "dom.ipc.processCount.webIsolated";
        if (arg === null) Services.prefs.clearUserPref(n); else Services.prefs.setIntPref(n, arg);
        return true;`,
    });
  }
}

/** The user's own tab on `url`, selected, with the lab page in it. */
export async function openUserLab(url) {
  await h.call("dev.evalChrome", {
    arg: url,
    code: `const tab = win.gBrowser.addTab(arg, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });
      win.__zenInputPrevFocus = win.document.commandDispatcher.focusedElement;
      win.__zenInputUserPrevious = win.gBrowser.selectedTab;
      win.__zenInputUserTab = tab;
      win.gBrowser.selectedTab = tab;
      win.focus();
      tab.linkedBrowser.focus();
      return true;`,
  });
  for (let i = 0; ; i++) {
    const ready = await inUserLab("return document.readyState === 'complete' && location.search.includes('user=')").catch(() => false);
    if (ready) {
      break;
    }
    assert.ok(i < 100, "the user's tab loaded");
    await h.sleep(100);
  }
  await inUserLab(LAB_PAGE("user"));
  await h.sleep(300);
  // Before the flow's user acts in it, and before any race of theirs
  // starts: once it takes a person's input (tests/lib/user-input.mjs).
  await h.call("dev.evalChrome", { code: `${untilTakesInput("win.__zenInputUserTab.linkedBrowser.browsingContext")} return true;` });
}

export function inUserLab(code) {
  return h.call("dev.evalChrome", {
    arg: code,
    code: `${CAPTURE_SERVICE} return await ZeniusService.content(win.__zenInputUserTab.linkedBrowser.browsingContext, "dev#evalContent", { code: arg, privileged: false });`,
  });
}

/** The user's mouse, as the widget sends it: through the parent, at the point over their tab. */
export function userMouse(steps, gap = 40) {
  return h.call("dev.evalChrome", {
    arg: { steps, gap },
    code: `
      const r = win.__zenInputUserTab.linkedBrowser.getBoundingClientRect();
      for (const [type, x, y, buttons] of arg.steps) {
        win.synthesizeMouseEvent(type, r.left + x, r.top + y, { identifier: 0, button: 0, buttons, clickCount: 1, modifiers: 0, inputSource: 1 },
          { isDOMEventSynthesized: false, isWidgetEventSynthesized: false, isAsyncEnabled: false });
        // A gap below 0: the next event at once, with nothing in between.
        if (arg.gap >= 0) await new Promise(resolve => win.setTimeout(resolve, arg.gap));
      }
      return true;`,
  });
}

/** The user's IME, on the chrome window: "start", "commit", "cancel" or "state". */
export function userIme(op) {
  return h.call("dev.evalChrome", {
    arg: op,
    code: `
      const tip = (win.__zenInputTip ??= Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor));
      // Like an IME that is slow to answer: a commit request leaves the composition to the test.
      const cb = (win.__zenInputTipCb ??= { onNotify() { return true; } });
      if (!tip.beginInputTransactionForTests(win, cb)) throw new Error("no IME transaction on the chrome window");
      if (arg === "start" && !tip.hasComposition) {
        tip.setPendingCompositionString("\\u306b");
        tip.appendClauseToPendingComposition(1, tip.ATTR_RAW_CLAUSE);
        tip.flushPendingComposition();
      } else if (arg === "commit" && tip.hasComposition) {
        tip.commitComposition();
      } else if (arg === "cancel" && tip.hasComposition) {
        tip.cancelComposition();
      }
      await new Promise(resolve => win.setTimeout(resolve, 50));
      return tip.hasComposition;`,
  });
}

export async function closeUserLab() {
  await userIme("cancel").catch(() => {});
  await h.call("dev.evalChrome", {
    code: `if (win.__zenInputUserTab) {
        win.gBrowser.selectedTab = win.__zenInputUserPrevious;
        win.gBrowser.removeTab(win.__zenInputUserTab);
        if (win.__zenInputPrevFocus?.isConnected) win.__zenInputPrevFocus.focus(); else Services.focus.clearFocus(win);
      }
      delete win.__zenInputUserTab;
      delete win.__zenInputUserPrevious;
      delete win.__zenInputPrevFocus;
      return true;`,
  });
}

export const pidOf = page =>
  h.call("dev.evalChrome", { code: "return ctx.resolvePage(arg).browser.browsingContext.currentWindowGlobal.osPid", arg: { space: page.spaceId, page: page.label } });
export const userPid = () => h.call("dev.evalChrome", { code: "return win.__zenInputUserTab.linkedBrowser.browsingContext.currentWindowGlobal.osPid" });
export const USER_CLICK = [["mousemove", 60, 30, 0], ["mousemove", 90, 40, 0], ["mousedown", 90, 40, 1], ["mouseup", 90, 40, 0]];
export const outcome = p => p.then(() => "ok", e => e);

/** An agent page and the user's selected tab on `userUrl`, both with the lab page; in one process unless the URL is another site's. */
export async function labPair(userUrl) {
  const pair = await inOneProcess(async () => {
    const page = await homePage();
    await openUserLab(userUrl);
    return { page };
  });
  await pair.page.evaluate(new Function(LAB_PAGE("agent")));
  // The user's input may reach it later, in a race that must keep its timing.
  await h.untilTakesInput(pair.page);
  pair.same = (await userPid()) === (await pidOf(pair.page));
  return pair;
}

export async function until(what, fn, ms = 5000) {
  for (const end = Date.now() + ms; ; ) {
    const v = await fn();
    if (v) {
      return v;
    }
    assert.ok(Date.now() < end, what);
    await h.sleep(50);
  }
}

/**
 * Resolve once `page`'s document has drawn `n` frames after this request
 * reaches it, or fail after `ms`. A request sent after the user's input
 * reaches the page's process behind that input, which runs there at input
 * priority, so the moves it coalesced are already waiting. Gecko sends them
 * out at the next refresh tick, before that tick's animation frames. By the
 * first frame, then, every move the user sent there has come: dropped by a
 * hold still on, or heard after one, wherever the hold ended. Ask the
 * document whose process got the input, the agent tab's top document: a
 * frame in another process draws on its own ticks and could read too early.
 * Frames that stop fail here instead of passing unseen.
 */
export async function afterFrames(page, n = 3, ms = 5000) {
  const drew = await page.evaluate(
    ([n, ms]) =>
      new Promise(resolve => {
        const timer = setTimeout(() => resolve(false), ms);
        let left = n;
        const frame = () => (--left > 0 ? requestAnimationFrame(frame) : (clearTimeout(timer), resolve(true)));
        requestAnimationFrame(frame);
      }),
    [n, ms]
  );
  assert.ok(drew, `the agent's page drew no ${n} frames in ${ms} ms, so the read can't show input that came after the hold`);
}

/**
 * The fixture home page shows its #delayed line (19 px) 350 ms after load,
 * above the 900 px a motion reaches: if it comes after the motion, scroll
 * anchoring moves the page 19 px further (click-speed.md). Wait it out.
 */
export const delayedShown = page =>
  h.until(() => page.evaluate(() => getComputedStyle(document.querySelector("#delayed")).display === "block"), "the page's own delayed line");
