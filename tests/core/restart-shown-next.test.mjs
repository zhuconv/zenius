// An agent's tab that a window shows at the quit, and what comes next (SPI
// "Restart"; the shared setup is in restart-lib.mjs): the agent's hand-off
// as its first call; its finish, or the idle auto-close, on a page the user
// typed or clicked in; the user's unload of it; an editor in designMode; a
// hand-off's step in such a tab; and an unloaded agent tab the user views.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { connect } from "../../scripts/lib/rpc.mjs";
import { sleep } from "./lib.mjs";
import {
  activatedIn,
  assertTheirs,
  firstView,
  GUARDED_FIRST,
  guardsIn,
  h,
  inPage,
  INPUT_DELAY,
  listedIds,
  loadedAt,
  ownershipOf,
  refusalOf,
  restart,
  resumeByUser,
  shownAtStart,
  startRestart,
  stash,
  stashed,
  stepBase,
  steps,
  stopRestart,
  TAB,
  tabNow,
  UI_MODULE,
  unstash,
  userClicks,
  userGoesHome,
  userLoads,
  userPresses,
  userViews,
} from "./restart-lib.mjs";

before(async () => {
  await startRestart();
});

after(async () => {
  await stopRestart();
});

/** Is zenius's window creator in? While a task is live (I4). */
const popupGuardOn = () =>
  h.chrome(`return ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/guards.sys.mjs").popupWindowGuardOn();`);
/** The user's Unload Tab, in the background, as Zen's Unload Space does it. */
const userUnloads = async (space, page) => {
  await h.chrome(`${TAB} win.gBrowser.explicitUnloadTabs([t]); return true;`, { space, page });
  await h.until(async () => (await tabNow(space, page)).unloaded, 5000);
};

test("an agent's tab shown at the quit, untouched, that the agent hands off as its first call: the user's step is in a document guarded from its first script", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start handoff", "t8");
    const hits = steps.hits.get("/?r=t8");
    await h.call("spaces.handOff", { space });
    assert.equal(steps.hits.get("/?r=t8"), hits + 1, "loaded again before the hold");
    assert.deepEqual(await firstView(space, "p1"), GUARDED_FIRST);
    // The user works in it, then hands it back: it's the agent's again, as they left it.
    await userClicks(space, "p1", "input[name=nickname]");
    await userPresses(space, "p1", "ok");
    await h.until(async () => (await inPage(space, "p1", "return document.querySelector('input').value;")) === "ok", 10000);
    await userGoesHome();
    await resumeByUser(space);
    const value = await h.call("page.evaluate", { space, page: "p1", fn: "document.querySelector('input').value", isFunction: false });
    assert.equal(value?.result ?? value, "ok", "the agent has the page the user handed back");
  } finally {
    await userGoesHome().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit that the user typed in, when the agent's finish would close it: it stays open, the user's, with their text", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start finish", "t9");
    await stash(space, "p1", "t9");
    await userClicks(space, "p1", "input[name=nickname]");
    await userPresses(space, "p1", "keep");
    await h.until(async () => (await stashed("t9")).value === "keep", 10000);
    await userGoesHome();
    // Resolve the takeover prompt the typing opened: the user lets the agent go on.
    await h.chrome(`ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI?.takeover?.resolve(arg, "continue"); return true;`, space);
    await h.call("spaces.finish", { space, keep: [] });
    assert.deepEqual({ ...(await stashed("t9")), doc: null }, { open: true, doc: null, value: "keep", task: null }, "the user's tab stays, with their text");
    // The task ended as a finish ends one, though the check made it wait:
    // with no task live, the window creator is the app's again.
    await h.until(async () => !(await popupGuardOn()), 5000);
  } finally {
    await userGoesHome().catch(() => {});
    await unstash().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit that the user clicked in, a click Gecko kept from the page, when the agent's finish would close it: it stays open, the user's", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start finish click kept", "t9k");
    await stash(space, "p1", "t9k");
    await h.chrome("Services.prefs.setIntPref(arg, 600000); return true;", INPUT_DELAY);
    await userClicks(space, "p1", "body", { wait: false });
    await sleep(300);
    assert.equal(await activatedIn(space, "p1"), false, "the premise: the page never had the click");
    await userGoesHome();
    // Resolve the takeover prompt the click opened: the user lets the agent go on.
    await h.chrome(`${UI_MODULE} UI?.takeover?.resolve(arg, "continue"); return true;`, space);
    await h.call("spaces.finish", { space, keep: [] });
    const kept = await stashed("t9k");
    assert.deepEqual({ open: kept.open, task: kept.task }, { open: true, task: null }, "the user's tab stays, out of the task");
  } finally {
    await h.chrome("Services.prefs.clearUserPref(arg); return true;", INPUT_DELAY).catch(() => {});
    await userGoesHome().catch(() => {});
    await unstash().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit that the user typed in, when the idle auto-close ends its task: it stays open, the user's, with their text", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start idle close", "t9i");
    await stash(space, "p1", "t9i");
    await userClicks(space, "p1", "input[name=nickname]");
    await userPresses(space, "p1", "mine");
    await h.until(async () => (await stashed("t9i")).value === "mine", 10000);
    await userGoesHome();
    // The user lets the agent go on from the takeover prompt their typing
    // opened; a paused task isn't idle.
    await h.chrome(`${UI_MODULE} UI?.takeover?.resolve(arg, "continue"); return true;`, space);
    await h.until(async () => !(await h.chrome("return ctx.spaces.get(arg).paused;", space)), 5000);
    // No client has named the task for two hours, with the auto-close at
    // one: the next client's connect ends it.
    await h.chrome(
      `Services.prefs.setIntPref("zenius.autoCloseHours", 1);
       ctx.spaces.get(arg).lastNamedAt = Date.now() - 2 * 3_600_000;
       return true;`,
      space
    );
    await (await connect(h.instance, { callTimeout: 30000 })).close();
    await h.until(async () => !(await listedIds()).includes(space), 10000);
    assert.deepEqual({ ...(await stashed("t9i")), doc: null }, { open: true, doc: null, value: "mine", task: null }, "the user's tab stays, with their text");
  } finally {
    await h.chrome(`Services.prefs.clearUserPref("zenius.autoCloseHours"); return true;`).catch(() => {});
    await userGoesHome().catch(() => {});
    await unstash().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit that the user unloads and views again before the agent's first call: the call goes on, in the document guarded from its first script", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start unloaded", "t10");
    await userGoesHome();
    await userUnloads(space, "p1");
    await userViews(space, "p1");
    await loadedAt(space, "p1", "r=t10");
    assert.deepEqual(await firstView(space, "p1"), GUARDED_FIRST, "the document that came back had the guards from its first script");
    await userGoesHome();
    const hits = steps.hits.get("/?r=t10");
    assert.equal(await h.call("page.title", { space, page: "p1" }), "t10", "still the task's page");
    assert.equal(steps.hits.get("/?r=t10"), hits, "not loaded again");
  } finally {
    await userGoesHome().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit that is an editor in designMode: the agent's first call finds it the user's, as the session put its body back", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start design", "t11&design");
    assert.equal(await inPage(space, "p1", "return document.designMode;"), "on", "the premise: an editor");
    assertTheirs(await refusalOf("page.title", { space, page: "p1" }), "typed");
  } finally {
    await userGoesHome().catch(() => {});
    await unstash().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("a hand-off whose step's tab a window showed at the quit: the user's own load in it during the step, then their Resume, gives the agent the page they left", async () => {
  const space = await h.space("restart before start held");
  try {
    await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=t12` });
    await h.call("spaces.handOff", { space });
    await userViews(space, "p1");
    await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": true });
    await loadedAt(space, "p1", "r=t12");
    assert.notDeepEqual(await firstView(space, "p1"), GUARDED_FIRST, "the premise: Zen loaded it before zenius started");
    assert.equal(await ownershipOf(space), "agentDelegatedToUser", "still the user's step");
    // The step goes on: the user loads the next page in it, and resumes
    // from there, viewing it.
    await userLoads(space, "p1", `${stepBase}/?r=t12-next`);
    await loadedAt(space, "p1", "r=t12-next");
    await resumeByUser(space);
    assert.equal(await h.call("page.url", { space, page: "p1" }), `${stepBase}/?r=t12-next`, "the agent has the page the user left");
  } finally {
    await userGoesHome().catch(() => {});
    await h.remove(space).catch(() => {});
  }
});

test("after a quit, an agent's tab that comes back unloaded and that the user views: guarded from its first script, before any call of the agent's", async () => {
  const space = await h.space("restart unloaded viewed");
  try {
    await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=t7` });
    await userGoesHome();
    await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": false });
    assert.equal((await tabNow(space, "p1")).unloaded, true, "unloaded since the start");
    await userViews(space, "p1");
    await loadedAt(space, "p1", "r=t7");
    assert.deepEqual(await firstView(space, "p1"), GUARDED_FIRST, "its first script had the guards");
    assert.equal(await guardsIn(space, "p1"), true);
    await userGoesHome();
    await h.call("page.title", { space, page: "p1" });
  } finally {
    await userGoesHome().catch(() => {});
    await h.remove(space).catch(() => {});
  }
});
