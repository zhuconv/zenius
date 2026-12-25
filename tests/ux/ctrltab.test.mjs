// Ctrl+Tab in Zen's recently used order (browser.ctrlTab.sortByRecentlyUsed,
// off by default) while agents work: a tab an agent opens never comes before
// the user's own (modules/ctrltab.sys.mjs). Each test plays the user, who
// goes between tabs and presses Ctrl+Tab quickly, with trusted keys, and
// looks where the window goes. What was Zen's stays Zen's: the order after a
// switch to the Agents Space, and the place of a tab the user opened, on an
// agent's page too. A watch's Ctrl+Tab still goes back. After a restart:
// tests/core/restart-ctrltab.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { RECENTLY_USED, ctrlTabHelpers } from "../lib/ctrl-tab.mjs";
import { untilTakesInput } from "../lib/user-input.mjs";
import { setup } from "./lib.mjs";

const run = Date.now().toString(36).slice(-5);
let h;
/** The user's own Space, by uuid. */
let home;
/** The tasks of the test that runs. */
const tasks = [];

/** Chrome code, with the helpers of tests/lib/ctrl-tab.mjs and these. */
const chrome = code =>
  h.chrome(`${ctrlTabHelpers(home)}
    const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;
    const agentsSpace = () => ctx.spaces.agentsSpace.uuid;
    const userTab = (name, path) => {
      const triggeringPrincipal = Services.scriptSecurityManager.getSystemPrincipal();
      return nameTab(gBrowser.addTab("${h.base}" + path, { inBackground: true, triggeringPrincipal }), name);
    };
    const focus = async n => {
      nth(n).focus();
      await until(() => Services.focus.activeWindow === nth(n));
    };
    // The user's own click with \`button\` in the page window 0 shows, through the parent as the OS's comes.
    const userClicks = async (selector, button) => (await aimedAt(selector, button))();
    // The same in two halves, for a click that races a time limit: aim first, then click at once.
    const aimedAt = async (selector, button) => {
      const browser = gBrowser.selectedBrowser;
      ${untilTakesInput("browser.browsingContext")}
      const spot = await ctx.content(browser.browsingContext, "dev#evalContent", {
        code: "const r = document.querySelector(" + JSON.stringify(selector) + ").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };",
        privileged: false,
      });
      return () => {
        const r = browser.getBoundingClientRect();
        for (const type of ["mousedown", "mouseup"]) {
          const buttons = type === "mousedown" ? { 0: 1, 1: 4 }[button] : 0;
          win.synthesizeMouseEvent(type, r.x + spot.x, r.y + spot.y, { button, buttons, clickCount: 1 }, { isDOMEventSynthesized: false });
        }
      };
    };
    // Their Cmd+Enter (Ctrl+Enter off the Mac) on a link there, which has the focus as a find leaves it: trusted keys.
    const userPressesEnterOn = async selector => {
      const browser = gBrowser.selectedBrowser;
      browser.focus();
      await ctx.content(browser.browsingContext, "dev#evalContent", { code: "document.querySelector(" + JSON.stringify(selector) + ").focus()", privileged: false });
      const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
      if (!tip.beginInputTransactionForTests(win)) throw new Error("no input transaction");
      const mac = Services.appinfo.OS === "Darwin";
      const held = new win.KeyboardEvent("", mac ? { key: "Meta", code: "MetaLeft", keyCode: 224 } : { key: "Control", code: "ControlLeft", keyCode: 17 });
      const enter = new win.KeyboardEvent("", { key: "Enter", code: "Enter", keyCode: 13 });
      tip.keydown(held);
      tip.keydown(enter);
      tip.keyup(enter);
      tip.keyup(held);
    };
    // The tab that \`open\` opens, named.
    const opened = async (name, open) => {
      const before = new Set([...Win.uniqueTabs()].map(Win.syncId));
      const now = () => [...Win.uniqueTabs()].find(t => Win.syncId(t) && !before.has(Win.syncId(t)));
      await open();
      await until(now);
      return nameTab(now(), name);
    };
    const userHolds = async space => {
      const rec = ctx.spaces.get(space);
      UI.takeOverByUser(rec);
      await until(() => rec.ownership === "agentDelegatedToUser" && !rec.paused);
    };
    ${code}
  `);

/** A task with this many pages; its name for each of them. */
async function task(name, pages = 1) {
  const { id: space } = await h.createSpace({ name: `UI ctrltab ${name} ${run}` });
  tasks.push(space);
  while (pages-- > 1) {
    await h.call("pages.new", { space });
  }
  return { space, of: label => `${label} of task ${space}` };
}
const newPage = ({ space }) => h.call("pages.new", { space });
/** What the runtime has logged about a tab's place in the order that it couldn't change. */
const failures = () =>
  readFileSync(join(homedir(), ".zenius-dev", "logs", `${process.env.ZENIUS_INSTANCE}.log`), "utf8")
    .split("\n")
    .filter(line => line.includes("Ctrl+Tab's order"));
const js = JSON.stringify;
/** A plain link of the page the tests' user reads. */
const PAGE = "/zoo/semantics.html";
const LINK = "a[href='/nav-target']";

before(async () => {
  h = await setup();
  home = (await h.call("dev.viewState")).windows[0].activeWorkspace;
  // Zen goes by its list only with more than two tabs in view.
  await chrome(`
    const tabs = ["U1", "U2", "U3"].map(name => userTab(name, "${PAGE}?" + name));
    await until(() => tabs.every(t => t.linkedBrowser.currentURI.spec.includes("?U")));
    return true;
  `);
});

after(async () => {
  await chrome(`
    for (const w of [...Services.wm.getEnumerator("navigator:browser")].slice(1)) w.close();
    for (const t of gZenWorkspaces.allStoredTabs) if (givenName(t)) gBrowser.removeTab(t, { animate: false });
    Services.prefs.clearUserPref("${RECENTLY_USED}");
    return true;
  `).catch(() => {});
  await h?.close();
});

// Each test starts at home on U3, with U2 used before it and U1 before that.
beforeEach(async () => {
  await chrome(`Services.prefs.setBoolPref("${RECENTLY_USED}", true); await visit("U1", "U2", "U3"); return true;`);
});

// The user goes home, with their three tabs, and the test's tasks end.
afterEach(async () => {
  await chrome(`
    for (const n of nth(1) ? [1, 0] : [0]) {
      await focus(n);
      await show(n, home);
    }
    for (const t of gZenWorkspaces.allStoredTabs) {
      if (givenName(t) && !["U1", "U2", "U3"].includes(givenName(t))) gBrowser.removeTab(t, { animate: false });
    }
    UI.takeover.reset();
    for (const id of ${js(tasks)}) {
      const rec = ctx.spaces.peek(id);
      if (rec?.ownership === "agentDelegatedToUser") ctx.spaces.setOwnership(rec, "agent", { source: "user" });
    }
    return true;
  `);
  for (const space of tasks.splice(0)) {
    await h.call("spaces.finish", { space, keep: [] });
  }
});

test("at home, after an agent opens a task: the tab the user used last", async () => {
  await task("first page");
  assert.deepEqual(await chrome(`return [list(), await ctrlTab()];`), [["U3", "U2", "U1"], "U2, at home"]);
});

// pages.new runs straight from the socket, with no script under it: Gecko
// then runs promise jobs inside addTab, before the tab's in its own Space.
test("at home, after an agent opens its task's next page: the tab the user used last", async () => {
  const t = await task("next page");
  await chrome(`await visit("U2", "U3"); return true;`);
  await newPage(t);
  assert.deepEqual(await chrome(`return [list().slice(0, 2), await ctrlTab()];`), [["U3", "U2"], "U2, at home"]);
});

test("at home, after an agent's page opens a tab, by a plain link, by window.open and as a small window: the tab the user used last", async () => {
  const t = await task("popups");
  const ways = {
    link: `<a id="link" target="_blank" href="/api/text?link">link</a>`,
    open: `<button id="open" onclick="window.open('/api/text?open')">open</button>`,
    small: `<button id="small" onclick="window.open('/api/text?small', '', 'width=320,height=240')">small</button>`,
  };
  await h.call("page.goto", { space: t.space, page: "p1", url: `${h.base}/api/text` });
  await h.call("page.evaluate", {
    space: t.space,
    page: "p1",
    isFunction: false,
    fn: `(document.body.innerHTML = ${js(Object.values(ways).join(" "))}, true)`,
  });
  const went = {};
  for (const [i, way] of Object.keys(ways).entries()) {
    await chrome(`await show(0, home); await visit("U2", "U3"); return true;`);
    await h.call("page.click", { space: t.space, page: "p1", target: `#${way}` });
    went[way] = await chrome(`
      await until(() => tabNamed(${js(t.of(`p${i + 2}`))})?.linkedBrowser.currentURI.spec.endsWith("?${way}"));
      return [list().slice(0, 2), await ctrlTab()];
    `);
  }
  const theirs = [["U3", "U2"], "U2, at home"];
  assert.deepEqual(went, { link: theirs, open: theirs, small: theirs });
});

test("in the Agents Space, gone there by hand: the agents' latest tab, as Zen has it; and the tab the user used last there, once an agent opens another, which goes last", async () => {
  const t = await task("agents", 3);
  const [p1, p2, p3, p4, p5] = ["p1", "p2", "p3", "p4", "p5"].map(t.of);
  await chrome(`await show(0, agentsSpace()); await visit(${js(p1)}, ${js(p2)}); await show(0, home); return true;`);
  await newPage(t);
  const byHand = await chrome(`
    await show(0, agentsSpace());
    // Its place in the strip, which zenius may change to put a task's tabs together, says nothing.
    gBrowser.moveTabAfter(tabNamed(${js(p4)}), tabNamed(${js(p1)}));
    return [list(), await ctrlTab()];
  `);
  await newPage(t);
  const then = await chrome(`return [list(), await ctrlTab()];`);
  assert.deepEqual({ byHand, then }, { byHand: [[p2, p4, p1, p3], `${p4}, away`], then: [[p4, p2, p1, p3, p5], `${p2}, away`] });
});

test("in a Space of the user's that an agent claimed: the tab they used last there; the agent's new one goes last, and again once they come back to the Space", async () => {
  const { id: space, page } = await h.claimedSpace(`UI ctrltab claimed ${run}`);
  const [p1, p2, p3, p4] = [page, "p2", "p3", "p4"].map(label => `${label} of task ${space}`);
  const uuid = `ctx.spaces.get(${space}).uuid`;
  await chrome(`
    await show(0, ${uuid});
    nameTab(gBrowser.tabs.find(t => !t.hasAttribute("zen-empty-tab") && nameOf(t) === "another tab"), "C1");
    userTab("C2", "/healthz");
    await visit("C1", "C2");
    return true;
  `);
  await newPage({ space });
  const there = await chrome(`return [list(), await ctrlTab()];`);
  // Zen builds the list anew, by when each tab was last used, or opened.
  const away = async () => {
    await chrome(`await visit("C1", "C2"); return true;`);
    await newPage({ space });
    return chrome(`await show(0, home); await show(0, ${uuid}); return [list(), await ctrlTab()];`);
  };
  const back = await away();
  // A Space that an earlier version's task made is the agents', as the Agents Space is.
  await chrome(`ctx.spaces.get(${space}).createdBy = "agent"; return true;`);
  const agents = await away();
  assert.deepEqual(
    { there, back, agents },
    {
      there: [["C2", "C1", p1, p2], "C1, away"],
      back: [["C2", "C1", p3, p2, p1], "C1, away"],
      agents: [["C2", p4, "C1", p3, p2, p1], `${p4}, away`],
    }
  );
});

test("the user's own copies of agents' tabs, made in the background: where Zen has them, and again once they come back to the Space", async () => {
  const { id: space, page } = await h.claimedSpace(`UI ctrltab duplicates ${run}`);
  const [p1, p2] = [page, "p2"].map(label => `${label} of task ${space}`);
  const uuid = `ctx.spaces.get(${space}).uuid`;
  await chrome(`
    await show(0, ${uuid});
    nameTab(gBrowser.tabs.find(t => !t.hasAttribute("zen-empty-tab") && nameOf(t) === "another tab"), "C1");
    userTab("C2", "/healthz");
    await visit("C1", "C2");
    return true;
  `);
  await newPage({ space });
  for (const label of [page, "p2"]) {
    await h.call("page.goto", { space, page: label, url: `${h.base}/api/text?${label}` });
  }
  // On the agent's p1 for the first time, and never on its p2.
  const lists = await chrome(`
    await visit(${js(p1)});
    // As Duplicate Tabs does for several selected tabs, and a Shift + middle click on Reload.
    for (const [name, from] of [["copy of p1", ${js(p1)}], ["copy of p2", ${js(p2)}]]) {
      const url = tabNamed(from).linkedBrowser.currentURI.spec;
      const copy = await opened(name, () => win.duplicateTabIn(tabNamed(from), "tabshifted"));
      await until(() => copy.linkedBrowser.currentURI.spec === url);
    }
    const there = list();
    await show(0, home);
    await show(0, ${uuid});
    return [there, list(), await ctrlTab()];
  `);
  // Zen's list goes by when each tab was last used, or opened, and a copy has its original's time.
  assert.deepEqual(lists, [
    [p1, "copy of p2", "copy of p1", "C2", "C1", p2],
    [p1, "copy of p1", "C2", "copy of p2", "C1", p2],
    "copy of p1, away",
  ]);
});

test("the user's own copy of a task's first page, made in the background: where Zen has it, also as the setting goes off and on", async () => {
  const read = await task("read", 2);
  await chrome(`await show(0, agentsSpace()); await visit(${js(read.of("p2"))}, ${js(read.of("p1"))}); return true;`);
  // A task's first page gets its sync id, which its mark names, only after zenius has marked it.
  const t = await task("copied");
  const first = t.of("p1");
  await h.call("page.goto", { space: t.space, page: "p1", url: `${h.base}/api/text?copied` });
  const lists = await chrome(`
    const url = tabNamed(${js(first)}).linkedBrowser.currentURI.spec;
    const copy = await opened("the copy", () => win.duplicateTabIn(tabNamed(${js(first)}), "tabshifted"));
    await until(() => copy.linkedBrowser.currentURI.spec === url);
    const there = list();
    for (const on of [false, true]) Services.prefs.setBoolPref("${RECENTLY_USED}", on);
    return [there, list()];
  `);
  const [p1, p2] = ["p1", "p2"].map(read.of);
  assert.deepEqual(lists, [
    [p1, "the copy", p2, first],
    [p1, "the copy", p2, first],
  ]);
});

test("watching a task, and once it has ended: back to the user's tab, and from there the tab they used last, whatever opens meanwhile", async () => {
  const t = await task("watched");
  const other = await task("beside the watched");
  const watch = () => chrome(`await show(0, home); await visit("U2", "U3"); await UI.watch(ctx.spaces.get(${t.space}), win); await settled(); return UI.watching(win);`);
  const press = () => chrome(`return ctrlTab();`);
  const went = {};
  assert.equal(await watch(), t.space);
  await newPage(t);
  went.watching = await press();
  await newPage(other);
  went.thenAtHome = await press();
  await watch();
  tasks.splice(tasks.indexOf(t.space), 1);
  await h.call("spaces.finish", { space: t.space, keep: [] });
  await chrome(`await until(() => UI.watchingDone(win) === ${t.space}); return true;`);
  await newPage(other);
  went.ended = await press();
  await newPage(other);
  went.thenAtHomeAgain = await press();
  assert.deepEqual(went, { watching: "U3, at home", thenAtHome: "U2, at home", ended: "U3, at home", thenAtHomeAgain: "U2, at home" });
});

test("a link the user opens in the background: that tab, whatever an agent opens after it", async () => {
  const t = await task("their link");
  await chrome(`await opened("link", () => userClicks("${LINK}", 1)); return true;`);
  await newPage(t);
  assert.deepEqual(await chrome(`return [list(), await ctrlTab()];`), [["U3", "link", "U2", "U1"], "link, at home"]);
});

/** The user is on p1 of a new task, a page with a plain link, and was on its p2 before; another agent works beside it. */
async function onAgentsPage(name) {
  const t = await task(name, 2);
  const other = await task(`beside ${name}`);
  await h.call("page.goto", { space: t.space, page: "p1", url: `${h.base}${PAGE}` });
  await chrome(`await show(0, agentsSpace()); await visit(${js(t.of("p2"))}, ${js(t.of("p1"))}); return true;`);
  return { t, other, p1: t.of("p1"), p2: t.of("p2") };
}

test("a link the user opens in the background on a page the agent drives: that tab, whatever another agent opens after it", async () => {
  const { t, other, p1, p2 } = await onAgentsPage("their link there");
  const paused = await chrome(`await opened("link", () => userClicks("${LINK}", 1)); return ctx.spaces.get(${t.space}).paused;`);
  assert.equal(paused, true, "the premise: the click pauses the task whose page it's on");
  await newPage(other);
  assert.deepEqual(await chrome(`return [list().slice(0, 3), await ctrlTab()];`), [[p1, "link", p2], "link, away"]);
});

test("a link the user opens with Cmd or Ctrl+Enter on a page the agent drives, which pauses nothing: that tab, whatever agents open after it", async () => {
  const { t, other, p1, p2 } = await onAgentsPage("their Enter there");
  const paused = await chrome(`
    await opened("link", () => userPressesEnterOn("${LINK}"));
    // The agent's pages open tabs too: another one at once, and this one a second later.
    const opens = name => {
      const triggeringPrincipal = Services.scriptSecurityManager.getSystemPrincipal();
      gBrowser.addTab("${h.base}/api/text", { inBackground: true, openerBrowser: tabNamed(name).linkedBrowser, triggeringPrincipal });
    };
    opens(${js(p2)});
    await sleep(1000);
    opens(${js(p1)});
    return ctx.spaces.get(${t.space}).paused;
  `);
  assert.equal(paused, false, "the task goes on");
  await newPage(other);
  assert.deepEqual(await chrome(`return [list().slice(0, 3), await ctrlTab()];`), [[p1, "link", p2], "link, away"]);
});

test("a link the user opens in the background there right after Resume agent, when a click pauses nothing: that tab, whatever another agent opens after it", async () => {
  const { t, other, p1, p2 } = await onAgentsPage("their link after a resume");
  const paused = await chrome(`
    const { noticeElement } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
    const { PROMPT } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/takeover.sys.mjs");
    const rec = ctx.spaces.get(${t.space});
    // Aimed at before the resume: a click pauses nothing only in the 3 s after it.
    const clickLink = await aimedAt("${LINK}", 1);
    await userClicks("h1", 0);
    await until(() => rec.paused && noticeElement(gBrowser.selectedTab, PROMPT));
    // The prompt takes no click in its first 400 ms.
    await sleep(450);
    [...noticeElement(gBrowser.selectedTab, PROMPT).querySelectorAll("button")].find(b => b.textContent.trim() === "Resume agent").click();
    await until(() => !rec.paused);
    await opened("link", clickLink);
    return rec.paused;
  `);
  assert.equal(paused, false, "the task goes on");
  await newPage(other);
  assert.deepEqual(await chrome(`return [list().slice(0, 3), await ctrlTab()];`), [[p1, "link", p2], "link, away"]);
});

test("a link the user opens in the background on a page they hold: that tab, whatever another agent opens after it", async () => {
  const { t, other, p1, p2 } = await onAgentsPage("their link in a hold");
  await chrome(`await userHolds(${t.space}); await opened("link", () => userClicks("${LINK}", 1)); return true;`);
  await newPage(other);
  assert.deepEqual(await chrome(`return [list().slice(0, 3), await ctrlTab()];`), [[p1, "link", p2], "link, away"]);
});

test("a tab the page the user holds opens, which joins the task: that tab, where Zen puts it", async () => {
  const { t, other, p1, p2 } = await onAgentsPage("a popup in a hold");
  await chrome(`
    await userHolds(${t.space});
    // The site's own button.
    await ctx.content(gBrowser.selectedBrowser.browsingContext, "dev#evalContent", {
      code: "const b = document.createElement('button'); b.id = 'pop'; b.style = 'position:fixed;top:9px;left:9px'; b.textContent = 'pop'; b.onclick = () => window.open('/api/text?pop'); document.body.append(b);",
      privileged: false,
    });
    // Behind the page, as Firefox opens it for a user who set this.
    Services.prefs.setBoolPref("browser.tabs.loadDivertedInBackground", true);
    try {
      await userClicks("#pop", 0);
      await until(() => tabNamed(${js(t.of("p3"))}));
    } finally {
      Services.prefs.clearUserPref("browser.tabs.loadDivertedInBackground");
    }
    return true;
  `);
  await newPage(other);
  assert.deepEqual(await chrome(`return [list().slice(0, 3), await ctrlTab()];`), [[p1, t.of("p3"), p2], `${t.of("p3")}, away`]);
});

test("the tab of the user's own that Open it yourself opens: from it to the tab they used last, and back, whatever an agent opens", async () => {
  const { t } = await onAgentsPage("own tab");
  await chrome(`
    const N = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
    const card = () => N.noticeElement(gBrowser.selectedTab, "zenius-localnet");
    UI.userLoadRefused({ browser: gBrowser.selectedBrowser, url: "${h.base}${PAGE}?own", origin: "${h.base}", reason: "a private address", typed: true });
    await until(card);
    // A card takes no click in its first 400 ms.
    await sleep(450);
    const own = await opened("own", () => [...card().querySelectorAll("button")].find(b => b.textContent === "Open it yourself").click());
    await until(() => own.selected);
    await settled();
    return true;
  `);
  await newPage(t);
  const from = await chrome(`return [list(), await ctrlTab()];`);
  await chrome(`await show(0, home); await visit("own", "U3"); return true;`);
  await newPage(t);
  const back = await chrome(`return [list(), await ctrlTab()];`);
  assert.deepEqual({ from, back }, { from: [["own", "U3", "U2", "U1"], "U3, at home"], back: [["U3", "own", "U2", "U1"], "own, at home"] });
});

test("with the setting off, agents' tabs open as ever and Ctrl+Tab is the strip's; as it goes on, agents' tabs go last, but not those the user has used, and at home their next one stays out of the way", async () => {
  const t = await task("setting", 2);
  const [p1, p2, p3, p4] = ["p1", "p2", "p3", "p4"].map(t.of);
  await chrome(`Services.prefs.setBoolPref("${RECENTLY_USED}", false); return true;`);
  await newPage(t);
  assert.deepEqual(
    await chrome(`
      const strip = gBrowser.visibleTabs.map(nameOf);
      const next = strip[(strip.indexOf("U3") + 1) % strip.length];
      return { list: list(), next: (await ctrlTab()) === next + ", at home" };
    `),
    { list: null, next: true }
  );
  assert.deepEqual(failures(), []);
  // The user uses p3, and a copy they make of p1, which the agent opened too.
  await chrome(`
    await show(0, agentsSpace());
    await visit(${js(p3)});
    await opened("copy", () => gBrowser.duplicateTab(tabNamed(${js(p1)}), true, { inBackground: false }));
    await settled();
    await visit(${js(p2)});
    return true;
  `);
  await newPage(t);
  assert.deepEqual(
    await chrome(`
      Services.prefs.setBoolPref("${RECENTLY_USED}", true);
      const on = [list(), await ctrlTab()];
      Services.prefs.setBoolPref("${RECENTLY_USED}", false);
      Services.prefs.setBoolPref("${RECENTLY_USED}", true);
      return { on, again: [list(), await ctrlTab()] };
    `),
    { on: [[p2, "copy", p3, p4, p1], "copy, away"], again: [["copy", p2, p3, p4, p1], `${p2}, away`] }
  );
  await chrome(`await show(0, home); await visit("U2", "U3"); return true;`);
  await newPage(t);
  assert.deepEqual(await chrome(`return [list(), await ctrlTab()];`), [["U3", "U2", "U1"], "U2, at home"]);
});

test("once a window's session is restored, and Zen builds its list anew: the tab the user used last, not one an agent opened since", async () => {
  const t = await task("restored", 2);
  const [p1, p2, p3, p4] = ["p1", "p2", "p3", "p4"].map(t.of);
  await chrome(`await show(0, agentsSpace()); return true;`);
  await newPage(t);
  // On p3 for the first time.
  await chrome(`await visit(${js(p1)}, ${js(p2)}, ${js(p3)}); return true;`);
  await newPage(t);
  assert.deepEqual(
    await chrome(`
      // As the session store says it.
      const restored = win.document.createEvent("Events");
      restored.initEvent("SSWindowRestored", true, false);
      win.dispatchEvent(restored);
      return [list(), await ctrlTab()];
    `),
    [[p3, p2, p1, p4], `${p2}, away`]
  );
});

/** A second window, with its copy of every tab, open from the first test that needs it on. */
const twoWindows = () =>
  chrome(`
    if (!nth(1)) {
      const w = win.OpenBrowserWindow();
      await new Promise(r => w.addEventListener("load", r, { once: true }));
      await w.gZenStartup.promiseInitialized;
      await until(() => ["U1", "U2", "U3"].every(name => tabNamed(name, 1)));
    }
    await focus(1);
    await show(1, home);
    await visitIn(1, "U3", "U2", "U1");
    await focus(0);
    await visit("U1", "U3");
    return true;
  `);
/** Each window's list and where Ctrl+Tab goes there, once the second has its copy of this page. */
const inBoth = name =>
  chrome(`
    await until(() => tabNamed(${js(name)}, 1));
    const lists = [list(0), list(1)];
    await focus(1);
    const second = await ctrlTab(1);
    await focus(0);
    return [[lists[0], await ctrlTab(0)], [lists[1], second]];
  `);

test("in two windows at home, after an agent opens a task, and its next page: agents' tabs are in the list of neither", async () => {
  await twoWindows();
  const t = await task("two windows");
  const first = await inBoth(t.of("p1"));
  await twoWindows();
  await newPage(t);
  const next = await inBoth(t.of("p2"));
  const theirs = [[["U3", "U1", "U2"], "U1, at home"], [["U1", "U2", "U3"], "U2, at home"]];
  assert.deepEqual({ first, next }, { first: theirs, next: theirs });
});

test("in two windows, one in the Agents Space: an agent's new tabs go last there, also as the setting goes off and on, and stay out of the other's list", async () => {
  const t = await task("one there", 2);
  const [p1, p2] = ["p1", "p2"].map(t.of);
  await twoWindows();
  await chrome(`await focus(1); await show(1, agentsSpace()); await visitIn(1, ${js(p1)}, ${js(p2)}); await focus(0); return true;`);
  // A new task's first page: window sync opens its copy only after the page is in its Space.
  const first = await task("first there");
  const opened = await inBoth(first.of("p1"));
  await chrome(`await visitIn(1, ${js(p1)}, ${js(p2)}); await visit("U1", "U3"); return true;`);
  const second = await task("second there");
  await chrome(`
    await until(() => tabNamed(${js(second.of("p1"))}, 1));
    Services.prefs.setBoolPref("${RECENTLY_USED}", false);
    Services.prefs.setBoolPref("${RECENTLY_USED}", true);
    return true;
  `);
  const again = await inBoth(second.of("p1"));
  const theirs = [["U3", "U1", "U2"], "U1, at home"];
  assert.deepEqual(
    { opened, again },
    {
      opened: [theirs, [[p2, p1, first.of("p1")], `${p1}, away`]],
      again: [theirs, [[p2, p1, second.of("p1"), first.of("p1")], `${p1}, away`]],
    }
  );
});

test("the copies window sync leaves out of a window, or in the Space it shows, aren't in its list once zenius has put them right, but for one the user went to there", async () => {
  const t = await task("copies", 3);
  await twoWindows();
  assert.deepEqual(
    await chrome(`
      const w = nth(1);
      const tabs = [${js(t.of("p2"))}, ${js(t.of("p3"))}].map(name => tabNamed(name));
      const copies = () => tabs.map(tab => Win.copyIn(tab, w));
      const inTheirSpace = () => copies().every(copy => copy?.getAttribute("zen-workspace-id") === agentsSpace());
      await until(inTheirSpace);
      const lists = [];
      // Left out: they go without window sync closing the others.
      w._zenClosingWindow = true;
      try {
        for (const copy of copies()) w.gBrowser.removeTab(copy, { animate: false });
      } finally {
        w._zenClosingWindow = false;
      }
      await until(() => copies().every(copy => !copy));
      // As zenius does after it places the second.
      Win.repairCopiesSoon(tabs[1]);
      await until(inTheirSpace);
      lists.push(list(1));
      // Left where they opened, in the Space the window shows, and in its list.
      const strip = w.gZenWorkspaces.workspaceElement(home).tabsContainer;
      for (const copy of copies()) {
        copy.setAttribute("zen-workspace-id", home);
        strip.insertBefore(copy, strip.lastElementChild);
        w.ctrlTab.attachTab(copy, 1);
      }
      w.gBrowser.tabContainer._invalidateCachedTabs();
      await focus(1);
      await visitIn(1, ${js(t.of("p2"))}, "U1");
      Win.repairCopiesSoon(tabs[1]);
      await until(inTheirSpace);
      lists.push(list(1));
      return [...lists, await ctrlTab(1)];
    `),
    [["U1", "U2", "U3"], ["U1", t.of("p2"), "U2", "U3"], `${t.of("p2")}, away`]
  );
});

test("agents' tabs the user moves to their own Space, one used and one not, in one window: last in the other, which shows that Space, until they use them there", async () => {
  const t = await task("moved", 3);
  const [p2, p3] = ["p2", "p3"].map(t.of);
  await twoWindows();
  const moved = await chrome(`
    await focus(1);
    await show(1, agentsSpace());
    await visitIn(1, ${js(p3)});
    // One at a time: of two moved at once, Zen leaves the second in its old Space's strip in the other window.
    for (const name of [${js(p2)}, ${js(p3)}]) {
      await show(1, agentsSpace());
      // Move to Space, in the tab's menu: the window goes there too, to the tab.
      await nth(1).gZenWorkspaces.changeTabWorkspace(home, [tabNamed(name, 1)]);
      await settled(1);
    }
    return [at(1), list(0)];
  `);
  await newPage(t);
  const then = await chrome(`
    const went = [await ctrlTab(1)];
    await focus(0);
    went.push(await ctrlTab(0));
    await visit(${js(p2)}, "U3");
    return [...went, list(0).slice(0, 2), await ctrlTab(0)];
  `);
  assert.deepEqual(
    { moved, then },
    {
      moved: [`${p3}, at home`, ["U3", "U1", "U2", p2, p3]],
      then: [`${p2}, at home`, "U1, at home", ["U3", p2], `${p2}, at home`],
    }
  );
});

test("an agent's tab the user has used, moved out of the Space another window shows and back: in its place there all along", async () => {
  // The second window first: its copies give way as the tabs open.
  await twoWindows();
  const t = await task("used and moved", 3);
  const [p1, p2, p3] = ["p1", "p2", "p3"].map(t.of);
  assert.deepEqual(
    await chrome(`
      await show(0, agentsSpace());
      await focus(1);
      await show(1, agentsSpace());
      await visitIn(1, ${js(p1)}, ${js(p2)}, ${js(p3)});
      await focus(0);
      const lists = [];
      for (const uuid of [home, agentsSpace()]) {
        await gZenWorkspaces.changeTabWorkspace(uuid, [tabNamed(${js(p2)})]);
        await until(() => tabNamed(${js(p2)}, 1).getAttribute("zen-workspace-id") === uuid);
        await settled();
        lists.push(list(1));
      }
      await focus(1);
      return [...lists, await ctrlTab(1)];
    `),
    [[p3, p2, p1], [p3, p2, p1], `${p2}, away`]
  );
});

test("an agent's tab the user is on for the first time in one window: as one of theirs in the other, once Zen builds its list anew", async () => {
  const t = await task("first time", 3);
  const [p1, p2, p3] = ["p1", "p2", "p3"].map(t.of);
  await twoWindows();
  assert.deepEqual(
    await chrome(`
      await focus(1);
      await show(1, agentsSpace());
      await visitIn(1, ${js(p1)});
      await focus(0);
      await show(0, agentsSpace());
      await visit(${js(p2)});
      for (const on of [false, true]) Services.prefs.setBoolPref("${RECENTLY_USED}", on);
      return list(1);
    `),
    [p1, p2, p3]
  );
});

test("an agent's tab the user drags into another window: as one of theirs there, and its task's next tab is in the list of neither window", async () => {
  const t = await task("dragged", 2);
  const p2 = t.of("p2");
  await twoWindows();
  await chrome(`
    // What Zen's drop into another window's strip does (ZenPinnedTabManager.mjs); it selects the tab there.
    const tab = tabNamed(${js(p2)});
    gZenWorkspaces.moveTabToWorkspace(tab, home);
    nth(1).gBrowser.adoptTab(tab, { elementIndex: 1, selectTab: true, spaceId: home });
    await settled(1);
    return true;
  `);
  await newPage(t);
  assert.deepEqual(await inBoth(t.of("p3")), [
    [["U3", "U1", "U2", p2], "U1, at home"],
    [[p2, "U1", "U2", "U3"], "U1, at home"],
  ]);
});
