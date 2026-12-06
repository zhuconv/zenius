// The restart rebuild and a hand-off with secret (SPI "Restart"; the shared
// setup is in restart-lib.mjs): after a quit or a crash during the user's
// step, the hand back blanks the step's tab and its popup; the user's own
// mark keeps whose it is through a quit; the step's pages leave nothing in
// the HTTP cache; and the hand back saves the session at once, with none
// of the step page's form data.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  crash,
  firstView,
  GUARDED_FIRST,
  guardsIn,
  h,
  inPage,
  killAndStart,
  loadedAt,
  ownershipOf,
  restart,
  resumeByUser,
  saveSession,
  SS,
  startRestart,
  stepBase,
  steps,
  stopRestart,
  TAB,
  tabNow,
  userGoesHome,
  userLoads,
  userViews,
} from "./restart-lib.mjs";

before(async () => {
  await startRestart();
});

after(async () => {
  await stopRestart();
});

/** The task's page whose URL has `part`. */
const pageAt = async (space, part) => {
  let found = null;
  await h.until(
    async () =>
      (found = (
        await h.chrome(`return ctx.pages.list(arg).map(p => ({ label: p.label, url: ctx.pages.tabFor(p)?.linkedBrowser.currentURI.spec ?? "" }));`, space)
      ).find(p => p.url.includes(part))),
    10000
  );
  return found.label;
};

/** Every tab's saved state, in every window and Space, as Zen's session would write it now. */
const savedText = () =>
  h.chrome(
    `${SS} const { allTabs } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/windows.sys.mjs");
     return [...allTabs()].map(t => SessionStore.getTabState(t)).join("\\n");`
  );

/** The agent's takeOver of a step marked secret: refused until the user's Resume, with no retryAfterMs. */
const refusedAsSecret = e => e.code === "ZEN_TASK_SPACE_USER_IN_CONTROL" && e.data?.secret === true && e.data?.retryAfterMs === undefined;
/** The user's own mark on the step they hold (the UI's toggle). */
const markByUser = (space, on) => h.chrome(`return ctx.service.markSecretByUser(ctx.spaces.get(arg.space), arg.on);`, { space, on });
/** The step's page's mark and held value, as the session keeps them. */
const stepValues = (space, page) =>
  h.chrome(
    `${TAB} const { heldStepOf, secretMarkOf } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/pages.sys.mjs");
     return { mark: secretMarkOf(t), held: heldStepOf(t), step: ctx.service.secretStepOf(ctx.spaces.get(arg.space)) };`,
    { space, page: page ?? "p1" }
  );

test("a hand-off with secret: after a quit during the user's step, the hand back blanks the step's tab, unloaded since, and its popup, viewed again with the text the session put back", async () => {
  const space = await h.space("restart secret quit");
  const token = `${stepBase}/?r=r1-token&nostore`;
  const popURL = `${stepBase}/?r=r1-pop`;
  // The page's own window.open opens the popup, and in the background, as in handoff.test.mjs.
  await h.chrome(
    `Services.prefs.setBoolPref("dom.disable_open_during_load", false);
     Services.prefs.setBoolPref("browser.tabs.loadDivertedInBackground", true);
     return true;`
  );
  try {
    await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=r1` });
    await h.call("spaces.handOff", { space, secret: true });
    // The user's step: the token's page in place, then the site's popup, where they type.
    await userLoads(space, "p1", token);
    await loadedAt(space, "p1", "r1-token");
    assert.equal(await inPage(space, "p1", `return String(!!window.open(${JSON.stringify(popURL)}));`), "true");
    const pop = await pageAt(space, "r1-pop");
    await loadedAt(space, pop, "r1-pop");
    await inPage(
      space,
      pop,
      `const f = document.querySelector("input[name=nickname]"); f.value = "typed-r1-secret"; f.dispatchEvent(new Event("input", { bubbles: true })); return 1;`
    );
    await saveSession([token, popURL]);
    const tokenLoads = steps.hits.get("/?r=r1-token&nostore");

    await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": false });

    assert.equal(await ownershipOf(space), "agentDelegatedToUser", "still the user's after the restart");
    assert.equal((await tabNow(space, "p1")).unloaded, true, "the step's tab is unloaded since the start");
    // The user views the popup again: it loads from its URL, and the session puts their text back.
    await userViews(space, pop);
    await h.until(
      async () => (await inPage(space, pop, `return document.querySelector("input[name=nickname]")?.value ?? "";`).catch(() => "")) === "typed-r1-secret",
      10000
    );
    await userGoesHome();
    // The step stays the user's past the restart: only their Resume gives it back.
    await assert.rejects(h.call("spaces.takeOver", { space }), refusedAsSecret);
    await resumeByUser(space);
    const back = await h.call("spaces.takeOver", { space });
    assert.deepEqual([...(back.blanked ?? [])].sort(), ["p1", pop].sort());
    for (const page of ["p1", pop]) {
      const now = await tabNow(space, page);
      assert.deepEqual([now.url, now.history], ["about:blank", 1], `${page}: blank, with no history`);
    }
    assert.equal(steps.hits.get("/?r=r1-token&nostore"), tokenLoads, "the step's saved page never loaded again");
    const saved = await savedText();
    assert.ok(!saved.includes("r1-token") && !saved.includes("typed-r1-secret"), "no tab's saved state has the step's page or the user's text");
  } finally {
    // On disk too: the next test's crash would bring the quit's saved values back.
    await h
      .chrome(
        `Services.prefs.clearUserPref("dom.disable_open_during_load");
         Services.prefs.clearUserPref("browser.tabs.loadDivertedInBackground");
         Services.prefs.savePrefFile(null);
         return true;`
      )
      .catch(() => {});
    await h.remove(space).catch(() => {});
  }
});

test("a hand-off with secret: after a crash during the user's step, the hand back blanks the step's tab the same way", async () => {
  const space = await h.space("restart secret crash");
  const token = `${stepBase}/?r=r2-token&nostore`;
  try {
    await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=r2` });
    await h.call("spaces.handOff", { space, secret: true });
    await userLoads(space, "p1", token);
    await loadedAt(space, "p1", "r2-token");
    // Zen's periodic save has the step's page, and the crash comes before the hand back.
    await crash({ "browser.sessionstore.resume_from_crash": true, "browser.startup.page": 0, "zen.workspaces.continue-where-left-off": false }, [token]);
    assert.equal(await ownershipOf(space), "agentDelegatedToUser");
    await assert.rejects(h.call("spaces.takeOver", { space }), refusedAsSecret);
    await resumeByUser(space);
    const back = await h.call("spaces.takeOver", { space });
    assert.deepEqual(back.blanked, ["p1"]);
    const now = await tabNow(space, "p1");
    assert.deepEqual([now.url, now.history], ["about:blank", 1]);
  } finally {
    await h.remove(space).catch(() => {});
  }
});

test("the user's own mark keeps whose it is through a quit, and a hold begun before the quit keeps the sites its step loaded, for a mark made after it", async () => {
  const marked = await h.space("restart user secret before");
  const later = await h.space("restart user secret after");
  const tokenA = `${stepBase}/?r=u1-token&nostore`;
  const tokenB = `${stepBase}/?r=u2-token&nostore`;
  const stepSite = new URL(stepBase).hostname;
  try {
    for (const [space, r] of [[marked, "u1"], [later, "u2"]]) {
      await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=${r}` });
      await h.call("spaces.handOff", { space });
    }
    await userLoads(marked, "p1", tokenA);
    await loadedAt(marked, "p1", "u1-token");
    await userLoads(later, "p1", tokenB);
    await loadedAt(later, "p1", "u2-token");
    assert.equal((await markByUser(marked, true)).secretBy, "user");
    const heldBefore = await stepValues(later);
    assert.ok(heldBefore.held?.sites.includes(stepSite), `the held value noted the step's site: ${JSON.stringify(heldBefore)}`);
    assert.equal(heldBefore.mark, null);
    await saveSession([tokenA, tokenB]);

    await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": false });

    assert.deepEqual((await stepValues(marked)).step, { secret: true, secretBy: "user" }, "whose mark it is came through the quit");
    await assert.rejects(h.call("spaces.takeOver", { space: marked }), refusedAsSecret);
    const kept = await stepValues(later);
    assert.deepEqual([kept.step, kept.held?.sites.includes(stepSite)], [{ secret: false, secretBy: null }, true], JSON.stringify(kept));
    // The mark after the quit finds the step's tab by its held value, with the site it loaded before.
    assert.deepEqual(await markByUser(later, true), { ok: true, secret: true, secretBy: "user" });
    const now = await stepValues(later);
    assert.ok(now.mark?.sites.includes(stepSite) && now.mark.by === "user", JSON.stringify(now));
    await userGoesHome();
    for (const space of [marked, later]) {
      await resumeByUser(space);
      const tab = await tabNow(space, "p1");
      assert.deepEqual([tab.url, tab.history], ["about:blank", 1], `task ${space}: blank, with no history`);
      assert.deepEqual((await h.call("spaces.takeOver", { space })).blanked, ["p1"]);
    }
    assert.equal((await stepValues(later)).held, null, "the held value went with the hold");
  } finally {
    await h.remove(marked).catch(() => {});
    await h.remove(later).catch(() => {});
  }
});

/** Whether a fetch only the HTTP cache can answer, from the task's page p1 on the steps' site, gets the step page `r` back (its query `extra` too). */
const cachedStep = (space, r, extra = "") =>
  h.call("page.fetch", { space, page: "p1", url: `${stepBase}/?r=${r}${extra}`, options: { cache: "only-if-cached", mode: "same-origin" } }).then(
    res => String(res.body ?? "").includes(`<title>${r}</title>`),
    () => false
  );
/**
 * Does the HTTP cache hold the body of an entry whose address has `part`,
 * in any storage or partition? (A step's subresource from another site,
 * which no task's page can read the same way.) A load with INHIBIT_CACHING
 * leaves an entry with no data, which caches nothing.
 */
const inHttpCache = part =>
  h.chrome(
    `return await new Promise(resolve => {
       let found = false;
       let timer = null;
       Services.cache2.asyncVisitAllStorages({
         onCacheStorageInfo() {},
         onCacheEntryInfo(uri, idEnhance, dataSize) { if (uri.spec.includes(arg) && dataSize > 0) found = true; },
         // Once per storage visited: the last one settles it.
         onCacheEntryVisitCompleted() { win.clearTimeout(timer); timer = win.setTimeout(() => resolve(found), 300); },
         QueryInterface: ChromeUtils.generateQI(["nsICacheStorageVisitor"]),
       }, true);
     });`,
    part
  );

test("a hand-off with secret: after a quit, the step's tab that comes back unloaded writes nothing to the HTTP cache when the user views it, before their Resume", async () => {
  const space = await h.space("restart secret cache unloaded");
  const reader = await h.space("restart secret cache unloaded reader");
  try {
    await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=r6` });
    // Another task's page on the steps' site, which reads what its cache has.
    await h.call("page.goto", { space: reader, page: "p1", url: `${stepBase}/?r=r6-reader` });
    await h.call("spaces.handOff", { space, secret: true });
    // The user's step: a cacheable page, loaded only while the step is marked.
    await userLoads(space, "p1", `${stepBase}/?r=r6-step`);
    await loadedAt(space, "p1", "r6-step");
    assert.equal(await cachedStep(reader, "r6-step"), false, "the premise: nothing of the step's page is cached before the quit");
    const loads = steps.hits.get("/?r=r6-step");

    await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": false });

    assert.equal(await ownershipOf(space), "agentDelegatedToUser", "still the user's after the restart");
    assert.equal((await tabNow(space, "p1")).unloaded, true, "the step's tab is unloaded since the start");
    // The user views it: it loads from the server...
    await userViews(space, "p1");
    await h.until(async () => steps.hits.get("/?r=r6-step") > loads, 10000);
    await loadedAt(space, "p1", "r6-step");
    // ...with the guards from its first script...
    assert.deepEqual(await firstView(space, "p1"), GUARDED_FIRST, "its first script had the guards");
    assert.equal(await guardsIn(space, "p1"), true);
    // ...and keeps none of it in the cache, where the other task could read it.
    assert.equal(await cachedStep(reader, "r6-step"), false, "the load after the restart was cached");
    await userGoesHome();
    await resumeByUser(space);
  } finally {
    await h.remove(space).catch(() => {});
    await h.remove(reader).catch(() => {});
  }
});

test("a hand-off with secret: after a quit with the step's tab shown, what the load Zen makes of it at the start cached is gone once zenius is up, a site no mark of the step names included, before the user's Resume", async () => {
  const space = await h.space("restart secret cache");
  const reader = await h.space("restart secret cache reader");
  try {
    await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=r5` });
    // Another task's page on the steps' site, which reads what its cache has.
    await h.call("page.goto", { space: reader, page: "p1", url: `${stepBase}/?r=r5-reader` });
    await h.call("spaces.handOff", { space, secret: true });
    // The user's step: a cacheable page, loaded only while the step is marked,
    // with a subresource from another site.
    await userLoads(space, "p1", `${stepBase}/?r=r5-step&sub`);
    await loadedAt(space, "p1", "r5-step");
    assert.equal(await cachedStep(reader, "r5-step", "&sub"), false, "the premise: nothing of the step's page is cached before the quit");
    assert.equal(await inHttpCache("r5-step-sub"), false, "the premise: nor of its subresource");
    // Shown at the quit, so Zen loads it itself as it starts.
    await userViews(space, "p1");
    const loads = steps.hits.get("/?r=r5-step&sub");
    const subLoads = steps.hits.get("/?r=r5-step-sub") ?? 0;

    await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": true });

    assert.equal(await ownershipOf(space), "agentDelegatedToUser", "still the user's after the restart");
    // Zen asked the server for it at the start, as the window's shown tab,
    // before zenius started, so it cached what it got...
    await h.until(async () => steps.hits.get("/?r=r5-step&sub") > loads && (steps.hits.get("/?r=r5-step-sub") ?? 0) > subLoads, 10000);
    assert.deepEqual(
      await h.chrome(`${TAB} return { selected: win.gBrowser.selectedTab === t, loaded: !t.hasAttribute("pending") };`, { space, page: "p1" }),
      { selected: true, loaded: true }
    );
    // ...which every site's clear takes once zenius is up and that load is
    // done: nothing stays where the other task could read it.
    await h.until(async () => !(await cachedStep(reader, "r5-step", "&sub")) && !(await inHttpCache("r5-step-sub")), 15000).catch(() => {});
    assert.equal(await cachedStep(reader, "r5-step", "&sub"), false, "the load at the start stayed cached");
    assert.equal(await inHttpCache("r5-step-sub"), false, "its subresource from another site stayed cached");
    await userGoesHome();
    await resumeByUser(space);
    // The blank replaced the document from before the start: the agent's
    // next call goes on, on the task's page.
    assert.equal(await h.call("page.url", { space, page: "p1" }), "about:blank");
  } finally {
    await h.remove(space).catch(() => {});
    await h.remove(reader).catch(() => {});
  }
});

test("a hand-off with secret: the hand back saves the session at once, so a crash right after brings none of the step's pages back", async () => {
  const space = await h.space("restart secret after");
  const token = `${stepBase}/?r=r3-token&nostore`;
  // No periodic save meanwhile: only the hand back's own can take the step's page out of the file.
  await h.chrome(`Services.prefs.setIntPref("browser.sessionstore.interval", 600000); return true;`);
  try {
    await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=r3` });
    await h.call("spaces.handOff", { space, secret: true });
    await userLoads(space, "p1", token);
    await loadedAt(space, "p1", "r3-token");
    await saveSession([token]);
    await resumeByUser(space);
    // Zen's own file, which a crash restores, drops the step's page: its write follows the save's at once.
    // On the Linux server the page went 0 to 7 ms after the hand back
    // returned, at a load of 150 to 180 too, or not within 25 s: under
    // load the drop was sometimes missed, not slowed, which a longer wait
    // wouldn't mend. What it missed was the step page's form data, back in
    // the tab's state when the blank's reset of it came late (the test
    // below), and the hand back now drops it. With the save interval at 10
    // minutes (above), no periodic save comes within these 12 s, whatever
    // Zen's own interval: only the hand back's own save can drop the page.
    await h.chrome(
      `const file = PathUtils.join(PathUtils.profileDir, "zen-sessions.jsonlz4");
       for (const end = Date.now() + 12000; ; ) {
         let text = "";
         try {
           text = JSON.stringify(await IOUtils.readJSON(file, { decompress: true }));
         } catch {}
         if (text && !text.includes(arg)) return true;
         if (Date.now() > end) throw new Error("Zen's session file still has the step's page 12 s after the hand back");
         await new Promise(r => win.setTimeout(r, 50));
       }`,
      "r3-token"
    );
    await killAndStart({ "browser.sessionstore.resume_from_crash": true, "browser.startup.page": 0, "zen.workspaces.continue-where-left-off": false });
    assert.ok(!(await savedText()).includes("r3-token"), "no tab came back with the step's page in its history");
  } finally {
    await h.chrome(`Services.prefs.clearUserPref("browser.sessionstore.interval"); Services.prefs.savePrefFile(null); return true;`).catch(() => {});
    await h.remove(space).catch(() => {});
  }
});

test("a hand-off with secret: the hand back's save keeps none of the step page's form data when the blank's reset of it reaches the session late", async () => {
  const space = await h.space("restart secret late reset");
  const token = `${stepBase}/?r=r6-token&nostore`;
  // No periodic save meanwhile: only the hand back's own writes Zen's file.
  await h.chrome(`Services.prefs.setIntPref("browser.sessionstore.interval", 600000); return true;`);
  try {
    await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=r6` });
    await h.call("spaces.handOff", { space, secret: true });
    await userLoads(space, "p1", token);
    await loadedAt(space, "p1", "r6-token");
    await inPage(space, "p1", `const f = document.querySelector("input[name=nickname]"); f.value = "typed-r6-secret"; f.dispatchEvent(new Event("input", { bubbles: true })); return 1;`);
    await saveSession([token, "typed-r6-secret"]);
    // The race the test above meets under load, made to happen: the blank
    // moves the tab to another content process, whose update that the step
    // page's form data is gone (formdata with no url) can reach
    // SessionStore after the hand back's flush has returned that form data.
    // Here it comes 1 s late, after the hand back's save.
    await h.chrome(
      `${SS} ${TAB}
       // The wrapper shadows _SessionStore's own method, which the finally's
       // delete brings back. That delete takes only the wrapper (lateReset):
       // a Zen whose SessionStore has the method as its own fails here, and
       // keeps it.
       if (Object.hasOwn(SessionStore, "updateSessionStoreFromChild")) throw new Error("SessionStore has updateSessionStoreFromChild of its own");
       const key = t.linkedBrowser.permanentKey;
       const update = SessionStore.updateSessionStoreFromChild;
       const wrapper = function (b, bc, pk, u, ...rest) {
         if ((b?.permanentKey ?? pk) === key && u?.data && "formdata" in u.data && !u.data.formdata?.url) {
           win.setTimeout(() => update.call(SessionStore, b, bc, pk, u, ...rest), 1000);
           return undefined;
         }
         return update.call(SessionStore, b, bc, pk, u, ...rest);
       };
       wrapper.lateReset = true;
       SessionStore.updateSessionStoreFromChild = wrapper;
       return true;`,
      { space, page: "p1" }
    );
    await resumeByUser(space);
    // The hand back's save wrote Zen's file before resumeByUser returned.
    const kept = await h.chrome(
      `const text = JSON.stringify(await IOUtils.readJSON(PathUtils.join(PathUtils.profileDir, "zen-sessions.jsonlz4"), { decompress: true }));
       return arg.filter(s => text.includes(s));`,
      ["r6-token", "typed-r6-secret"]
    );
    assert.deepEqual(kept, [], "Zen's file, as the hand back saved it, keeps the step page's URL or the user's typing");
  } finally {
    await h.chrome(`${SS} if (SessionStore.updateSessionStoreFromChild?.lateReset) delete SessionStore.updateSessionStoreFromChild; Services.prefs.clearUserPref("browser.sessionstore.interval"); Services.prefs.savePrefFile(null); return true;`).catch(() => {});
    await h.remove(space).catch(() => {});
  }
});
