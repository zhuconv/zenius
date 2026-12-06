// An agent's tab that a window shows at the quit (SPI "Restart"; the shared
// setup is in restart-lib.mjs): Zen loads it at the start, before the
// agent's first call. The user's typing or clicks there before that call,
// or text the session put back, make the page theirs; untouched, the call
// loads it again first, and acts in a document guarded from its first
// script.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sleep } from "./lib.mjs";
import {
  activatedIn,
  assertTheirs,
  firstView,
  GUARDED_FIRST,
  guardsIn,
  h,
  INPUT_DELAY,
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
  tabNow,
  UI_MODULE,
  unstash,
  userClicks,
  userGoesHome,
  userLoads,
  userPresses,
} from "./restart-lib.mjs";

before(async () => {
  await startRestart();
});

after(async () => {
  await stopRestart();
});

test("an agent's tab shown at the quit that the user typed in before the agent's first call: the page leaves the task as theirs, with their text and the document as they were", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start typed", "t1");
    await stash(space, "p1", "t1");
    const { doc } = await stashed("t1");
    await userClicks(space, "p1", "input[name=nickname]");
    await userPresses(space, "p1", "mine");
    await h.until(async () => (await stashed("t1")).value === "mine", 10000);
    const hits = steps.hits.get("/?r=t1");
    // A reading call, which a takeover prompt the typing opened doesn't hold.
    assertTheirs(await refusalOf("page.snapshot", { space, page: "p1" }), "typed");
    assert.deepEqual(await stashed("t1"), { open: true, doc, value: "mine", task: null }, "the user's tab, as they left it");
    assert.equal(steps.hits.get("/?r=t1"), hits, "nothing loaded it again");
    // Its label named it only.
    assert.match((await refusalOf("page.url", { space, page: "p1" })).message, /page p1 was released/);
  } finally {
    await userGoesHome().catch(() => {});
    await unstash().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit with text the session put back: the agent's first call finds it the user's, though no one typed since", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start restored", "t2", {
      before: s => h.call("page.fill", { space: s, page: "p1", target: "input[name=nickname]", value: "from before" }),
    });
    await stash(space, "p1", "t2");
    assert.equal((await stashed("t2")).value, "from before", "the premise: the session put the text back");
    const { doc } = await stashed("t2");
    assertTheirs(await refusalOf("page.screenshot", { space, page: "p1" }), "typed");
    assert.deepEqual(await stashed("t2"), { open: true, doc, value: "from before", task: null });
  } finally {
    await userGoesHome().catch(() => {});
    await unstash().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit that the user clicked in, or went elsewhere in, before the agent's first call: theirs, either way", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start clicked", "t3");
    await stash(space, "p1", "t3");
    // A click on the page itself, no field.
    await userClicks(space, "p1", "body");
    assertTheirs(await refusalOf("page.title", { space, page: "p1" }), "clicked");
    assert.equal((await stashed("t3")).task, null);
    await unstash();
    await h.remove(space);

    space = await shownAtStart("restart before start navigated", "t3n");
    await stash(space, "p1", "t3n");
    await userLoads(space, "p1", `${stepBase}/?r=t3n-elsewhere`);
    await loadedAt(space, "p1", "t3n-elsewhere");
    assertTheirs(await refusalOf("page.url", { space, page: "p1" }), "navigated");
    assert.equal((await stashed("t3n")).task, null);
  } finally {
    await userGoesHome().catch(() => {});
    await unstash().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

/** The tasks panel's Pause and Resume, as the user presses them. */
const userPausesTask = space => h.chrome(`${UI_MODULE} UI.pauseByUser(ctx.spaces.get(arg)); return ctx.spaces.get(arg).paused;`, space);
const userResumesTask = space => h.chrome(`${UI_MODULE} await UI.resumeByUser(ctx.spaces.get(arg)); return true;`, space);

test("an agent's tab shown at the quit that the user clicked in, a click Gecko kept from the page: theirs, by the click zenius saw", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start click kept", "t3k");
    await stash(space, "p1", "t3k");
    await h.chrome("Services.prefs.setIntPref(arg, 600000); return true;", INPUT_DELAY);
    await userClicks(space, "p1", "body", { wait: false });
    // Long enough for a click Gecko passed on to have reached the page.
    await sleep(300);
    assert.equal(await activatedIn(space, "p1"), false, "the premise: the page never had the click");
    assertTheirs(await refusalOf("page.title", { space, page: "p1" }), "clicked");
    assert.equal((await stashed("t3k")).task, null);
  } finally {
    await h.chrome("Services.prefs.clearUserPref(arg); return true;", INPUT_DELAY).catch(() => {});
    await userGoesHome().catch(() => {});
    await unstash().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit that the user clicked in while their pause held the agent's first call: theirs, as the call looks again before it loads the page", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start paused", "t3p");
    await stash(space, "p1", "t3p");
    assert.equal(await userPausesTask(space), true);
    // Untouched when it asks, so the call would load the page again, which
    // the pause holds; the page stays the user's to use meanwhile.
    let settled = false;
    const refused = refusalOf("page.title", { space, page: "p1" }).finally(() => {
      settled = true;
    });
    // Awaited below; a failed check before that leaves no stray rejection.
    refused.catch(() => {});
    await sleep(1000);
    assert.equal(settled, false, "the premise: the pause holds the agent's call");
    await userClicks(space, "p1", "body");
    await userResumesTask(space);
    assertTheirs(await refused, "clicked");
    assert.equal((await stashed("t3p")).task, null);
  } finally {
    await userGoesHome().catch(() => {});
    await unstash().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit, untouched: the agent's first call loads it again first, and acts in a document guarded from its first script", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start untouched", "t4");
    const before = await h.chrome(`${TAB} return t.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;`, { space, page: "p1" });
    const hits = steps.hits.get("/?r=t4");
    const title = await h.call("page.title", { space, page: "p1" });
    assert.equal(title?.title ?? title, "t4");
    assert.equal(steps.hits.get("/?r=t4"), hits + 1, "loaded again, once");
    const after = await h.chrome(`${TAB} return t.linkedBrowser.browsingContext.currentWindowGlobal.innerWindowId;`, { space, page: "p1" });
    assert.notEqual(after, before, "another document");
    assert.deepEqual(await firstView(space, "p1"), GUARDED_FIRST, "the document the call acted in had the guards from its first script");
    assert.equal(await guardsIn(space, "p1"), true);
    // The next call goes straight on.
    await h.call("page.url", { space, page: "p1" });
    assert.equal(steps.hits.get("/?r=t4"), hits + 1);
  } finally {
    await userGoesHome().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit, untouched: the agent's page.goto as its first call goes, its new document guarded from its first script", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start goto", "t5");
    await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=t5-next` });
    assert.deepEqual(await firstView(space, "p1"), GUARDED_FIRST);
    assert.equal(await guardsIn(space, "p1"), true);
    assert.equal(steps.hits.get("/?r=t5") > 0 && (await tabNow(space, "p1")).url.includes("t5-next"), true);
  } finally {
    await userGoesHome().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});

test("an agent's tab shown at the quit whose frame from another site the user typed in: theirs", async () => {
  let space = null;
  try {
    space = await shownAtStart("restart before start frame", "t6&frame");
    await stash(space, "p1", "t6");
    const frame = `${TAB} const f = t.linkedBrowser.browsingContext.children[0];`;
    await h.until(async () => (await h.chrome(`${frame} return !!f?.currentWindowGlobal?.documentURI?.spec.includes("t6-frame");`, { space, page: "p1" })), 10000);
    // Its field takes the keyboard (headless Zen hands a click into another process's frame to no field), then the user's keys.
    await h.chrome(`${frame} await ctx.content(f, "dev#evalContent", { code: "document.querySelector('input').focus(); return true;", privileged: false }); return true;`, { space, page: "p1" });
    await h.until(async () => (await h.chrome(`${frame} return Services.focus.focusedContentBrowsingContext === f;`, { space, page: "p1" })), 5000);
    await userPresses(space, "p1", "fx");
    await h.until(async () => (await h.chrome(`${frame} return await ctx.content(f, "dev#evalContent", { code: "return document.querySelector('input').value;", privileged: false });`, { space, page: "p1" })) === "fx", 10000);
    assertTheirs(await refusalOf("page.title", { space, page: "p1" }), "typed");
    assert.equal((await stashed("t6")).task, null);
  } finally {
    await userGoesHome().catch(() => {});
    await unstash().catch(() => {});
    if (space) {
      await h.remove(space).catch(() => {});
    }
  }
});
