// An agent's tab that a window shows at the quit, whose restored document
// reaches the parent late (SPI "Restart"; the shared setup is in
// restart-lib.mjs): after the rebuild, while the agent's first call waits,
// past that call's timeout, during its page.goto, or never before it. The
// call finds the page theirs if the user typed in it, and otherwise acts in
// a document guarded from its first script.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  assertTheirs,
  firstView,
  GUARDED_FIRST,
  guardsIn,
  h,
  inPage,
  loadedAt,
  refusalOf,
  shownAtStart,
  startRestart,
  stash,
  stashed,
  stepBase,
  steps,
  stopRestart,
  TAB,
  unstash,
  userClicks,
  userGoesHome,
  userPresses,
} from "./restart-lib.mjs";

before(async () => {
  await startRestart();
});

after(async () => {
  await stopRestart();
});

/**
 * The race the rebuild can lose: Zen's restore made the shown tab's document
 * in its content process before zenius's task set reached it, so its first
 * script ran with no guard, but its commit reached the parent only after the
 * rebuild had looked at the tab, which then showed its initial document.
 * The test-only pref makes the rebuild look as if the commit hadn't come.
 */
const LATE_COMMIT = { "zenius.test.rebuildBeforeCommit": true };
/** And the commit still on its way at the agent's first call: the document counts as not there until a call waits on it. */
const COMMIT_AT_FIRST_CALL = { ...LATE_COMMIT, "zenius.test.holdRestoredUntilCall": 1 };
/** Or until a call has waited past its timeout, and the next waits. */
const COMMIT_AFTER_A_TIMEOUT = { ...LATE_COMMIT, "zenius.test.holdRestoredUntilCall": 2 };
/** Or until the agent's first call replaces the page: the commit comes as that call goes on, and zenius checks it before the call's own load. */
const COMMIT_DURING_GOTO = { ...LATE_COMMIT, "zenius.test.holdRestoredUntilCall": 3 };
/** The page's top document now, by its id. */
const topDoc = (space, page) => h.chrome(`${TAB} return t.linkedBrowser.browsingContext.currentWindowGlobal?.innerWindowId ?? null;`, { space, page });

test("an agent's tab shown at the quit whose restored document reached the parent after the rebuild, then the user typed in it: the agent's first call finds it theirs", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start late commit typed", "t9", { prefs: LATE_COMMIT });
    await stash(space, "p1", "t9");
    const { doc } = await stashed("t9");
    await userClicks(space, "p1", "input[name=nickname]");
    await userPresses(space, "p1", "late");
    await h.until(async () => (await stashed("t9")).value === "late", 10000);
    const hits = steps.hits.get("/?r=t9");
    assertTheirs(await refusalOf("page.title", { space, page: "p1" }), "typed");
    assert.deepEqual(await stashed("t9"), { open: true, doc, value: "late", task: null }, "the user's tab, as they left it");
    assert.equal(steps.hits.get("/?r=t9"), hits, "nothing loaded it again");
  } finally {
    await userGoesHome().catch(() => {});
    await unstash().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit whose restored document reached the parent after the rebuild, untouched: its guards come before any call, and the agent's first call loads it again first", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start late commit untouched", "t10", { prefs: LATE_COMMIT });
    await h.until(async () => (await guardsIn(space, "p1")) === true, 5000).catch(() => {});
    assert.equal(await guardsIn(space, "p1"), true, "the document has its guards once zenius sees it, before any call");
    const hits = steps.hits.get("/?r=t10");
    const title = await h.call("page.title", { space, page: "p1" });
    assert.equal(title?.title ?? title, "t10");
    assert.equal(steps.hits.get("/?r=t10"), hits + 1, "loaded again, once");
    assert.deepEqual(await firstView(space, "p1"), GUARDED_FIRST, "the document the call acted in had the guards from its first script");
  } finally {
    await userGoesHome().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit whose restored document hasn't reached the parent when the agent's first call comes: the click waits for it, meets the gate, and acts in a document guarded from its first script", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start held commit", "t11", { prefs: COMMIT_AT_FIRST_CALL });
    const hits = steps.hits.get("/?r=t11");
    await h.call("page.click", { space, page: "p1", target: "input[name=nickname]" });
    assert.equal(steps.hits.get("/?r=t11"), hits + 1, "loaded again before the click");
    assert.deepEqual(await firstView(space, "p1"), GUARDED_FIRST, "the document the click acted in had the guards from its first script");
  } finally {
    await userGoesHome().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit whose restored document doesn't reach the parent within the agent's call's timeout: the call fails without running, and the next waits for it and meets the gate", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start commit after a timeout", "t12", { prefs: COMMIT_AFTER_A_TIMEOUT });
    const hits = steps.hits.get("/?r=t12");
    const failed = await refusalOf("page.click", { space, page: "p1", target: "input[name=nickname]", options: { timeout: 300 } });
    assert.equal(failed.code, "ZEN_TIMEOUT", failed.message);
    assert.deepEqual({ page: failed.data.page, reason: failed.data.reason }, { page: "p1", reason: "restored_unseen" });
    assert.equal(steps.hits.get("/?r=t12"), hits, "nothing loaded it");
    assert.notDeepEqual(await firstView(space, "p1"), GUARDED_FIRST, "still the document from before the start: the click never reached it");
    await h.call("page.click", { space, page: "p1", target: "input[name=nickname]" });
    assert.equal(steps.hits.get("/?r=t12"), hits + 1, "loaded again before the second click");
    assert.deepEqual(await firstView(space, "p1"), GUARDED_FIRST, "the document the second click acted in had the guards from its first script");
  } finally {
    await userGoesHome().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit whose restored document reaches the parent while the agent's first call, a page.goto, loads another page: the agent's load settles it, the page stays the task's, and what Back brings acts as one guarded from its first script", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start commit during goto", "t13", { prefs: COMMIT_DURING_GOTO });
    await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=n13` });
    // The agent's own load replaced the document from before the start: that's no navigation of the user's.
    assert.equal(await h.call("page.title", { space, page: "p1" }), "n13", "still the task's page, at the agent's load");
    // The page's own Back: the document from before the start, which then meets the gate, or a fresh one.
    await inPage(space, "p1", "history.back(); return true;");
    await loadedAt(space, "p1", "r=t13");
    assert.equal(await h.call("page.title", { space, page: "p1" }), "t13");
    assert.deepEqual(await firstView(space, "p1"), GUARDED_FIRST, "the document the call acted in had the guards from its first script");
  } finally {
    await userGoesHome().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit whose restored document zenius never sees before the agent's first call, a page.goto, replaces it: the page's own Back brings it back loaded again, never as it was", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start commit unseen before goto", "t14", { prefs: COMMIT_AT_FIRST_CALL });
    const early = await topDoc(space, "p1");
    // The goto doesn't wait for a document still to come; the next call's check finds the goto's, guarded from its start.
    await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=n14` });
    assert.equal(await h.call("page.title", { space, page: "p1" }), "n14");
    await inPage(space, "p1", "history.back(); return true;");
    await loadedAt(space, "p1", "r=t14");
    assert.notEqual(await topDoc(space, "p1"), early, "the document from before the start came back as it was, out of the back-forward cache");
    assert.deepEqual(await firstView(space, "p1"), GUARDED_FIRST, "the document that came back had the guards from its first script");
  } finally {
    await userGoesHome().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});
