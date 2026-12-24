// The restart rebuild (SPI "Restart"; the shared setup is in restart-lib.mjs):
// a quit or a crash brings each task back from its tabs, unloaded, with the
// name its client gave it, the one the user sees it by if that's another, and
// the accounts it noted, and its pages write none of the user's history after.
// A window on the Agents Space at the quit loads its agent page at the
// start, guarded before any call, and a closing tab it shows waits for the
// user to leave it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  anyTabAt,
  crash,
  guarded,
  h,
  listedIds,
  notRestored,
  restart,
  SS,
  startRestart,
  stopRestart,
  TAB,
  task,
  topURL,
  url,
  userGoesHome,
  userViews,
} from "./restart-lib.mjs";

before(async () => {
  await startRestart();
});

after(async () => {
  await stopRestart();
});

const tabsOf = async space => (await h.call("tabs.list", { space })).map(t => [t.label ?? null, t.openedBy]);
/** A task's tabs, home Space first, in strip order: [label (null: not a page), unloaded]. */
const unloaded = space =>
  h.chrome(
    `return ctx.pages
       .tabsOf(ctx.spaces.get(arg))
       .map(t => [ctx.pages.forTab(t)?.label ?? null, !t.linkedPanel || t.hasAttribute("pending")]);`,
    space
  );
/** Every one of these tabs is unloaded, except the pages named. */
const allUnloadedBut = (tabs, loaded = []) => tabs.map(([label]) => [label, !loaded.includes(label)]);

test("a restart brings tasks back from their tabs, unloaded; a call loads a page as the agent's own load", async () => {
  const a = await task("restart a", ["/api/text?a1", "/api/text?a2"]);
  // A tab the user opened in the task, which its chat's name shows for.
  await h.chrome(
    `const rec = ctx.spaces.get(arg);
     ctx.pages.addUnmanaged(rec, ctx.pages.addTab(rec, win), "user");
     ctx.spaces.setDisplayName(rec, "Its chat's name");
     return true;`,
    a.space
  );
  // None of this task's tabs comes back, as if Zen hadn't restored them.
  const gone = await task("restart gone", ["/api/text?g1"]);
  await h.chrome(
    `${SS}
     for (const t of ctx.pages.tabsOf(ctx.spaces.get(arg))) SessionStore.deleteCustomTabValue(t, "zenius");
     return true;`,
    gone.space
  );
  // The user took this page to a browser page.
  const d = await task("restart about", ["/api/text?d1"]);
  await h.chrome(
    `${TAB}
     t.linkedBrowser.fixupAndLoadURIString("about:robots", {
       triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
     });
     const end = Date.now() + 10000;
     while (t.linkedBrowser.currentURI.spec !== "about:robots" && Date.now() < end) {
       await new Promise(r => win.setTimeout(r, 25));
     }
     return true;`,
    { space: d.space, page: d.labels[0] }
  );
  // Zen quit while this page's close waited: its value says closing.
  const e = await task("restart closing", ["/api/text?e1", "/api/text?e2"]);
  await h.chrome(
    `${SS} ${TAB}
     SessionStore.setCustomTabValue(t, "zenius", JSON.stringify({ v: 1, task: arg.space, openedBy: "agent", closing: true, sync: t.id }));
     return true;`,
    { space: e.space, page: e.labels[1] }
  );
  // Nobody has used this one for two hours: the auto-close at start ends it.
  const idle = await task("restart idle", ["/api/text?i1"]);
  await h.chrome(
    `Services.prefs.setIntPref("zenius.autoCloseHours", 1);
     ctx.spaces.get(arg).lastNamedAt = Date.now() - 2 * 3_600_000;
     return true;`,
    idle.space
  );
  const before = await tabsOf(a.space);
  /** Each task's own name and its display name, and the display names spaces.json has, a key it leaves out for a task without one. */
  const names = () =>
    h.chrome(
      `const saved = new Map(ctx.spaces.serialize().records.map(r => [r.id, "displayName" in r ? r.displayName : "no key"]));
       return arg.map(id => { const rec = ctx.spaces.peek(id); return [rec.name, rec.displayName, saved.get(id)]; });`,
      [a.space, d.space]
    );
  const named = await names();
  assert.deepEqual(named.map(([, shown, saved]) => [shown, saved]), [["Its chat's name", "Its chat's name"], [null, "no key"]]);

  await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": false });

  assert.deepEqual(await names(), named, "each by its own name, and its display name");
  assert.deepEqual(await tabsOf(a.space), before);
  assert.deepEqual(await unloaded(a.space), allUnloadedBut(before), "nothing loads until an agent uses it");
  const t0 = Date.now();
  await assert.rejects(h.call("pages.list", { space: gone.space }), notRestored(gone.space));
  assert.ok(Date.now() - t0 < 1000, "a task that didn't come back fails at once");
  assert.ok(!(await tabsOf(e.space)).some(([label]) => label === e.labels[1]), "the closing tab closed");
  assert.equal(await anyTabAt(url("/api/text?e1")), true);
  assert.equal(await anyTabAt(url("/api/text?e2")), false, "the closing tab closed");
  const ids = await listedIds();
  assert.ok(!ids.includes(idle.space), "the auto-close at start ended the idle task");
  assert.ok(ids.includes(a.space) && ids.includes(d.space));

  // The agent's call loads the page first, as its own load, with the guards.
  const page = { space: a.space, page: a.labels[0] };
  assert.equal(
    await h.call("page.evaluate", { ...page, fn: "location.href", isFunction: false }),
    url("/api/text?a1")
  );
  assert.deepEqual(
    await h.chrome(
      `${TAB}
       const sh = t.linkedBrowser.browsingContext.sessionHistory;
       return { pending: t.hasAttribute("pending"), system: sh.getEntryAtIndex(sh.index).triggeringPrincipal.isSystemPrincipal };`,
      page
    ),
    { pending: false, system: false }
  );
  assert.deepEqual(await guarded(a.space, a.labels[0]), [true]);
  assert.deepEqual(await unloaded(a.space), allUnloadedBut(before, [a.labels[0]]), "only the page the agent used loaded");

  // A page agents can't load stays unloaded, and the call says why.
  const robots = { space: d.space, page: d.labels[0] };
  await assert.rejects(h.call("page.evaluate", { ...robots, fn: "1", isFunction: false }), {
    code: "ZEN_URL_NOT_ALLOWED",
    data: { url: "about:robots", scheme: "about", page: d.labels[0], reason: "unloaded" },
  });
  const dTabs = await unloaded(d.space);
  assert.deepEqual(dTabs, allUnloadedBut(dTabs));
  // page.goto leaves it for a web page.
  await h.call("page.goto", { ...robots, url: url("/api/text?d2") });
  assert.equal(await h.call("page.url", robots), url("/api/text?d2"));
  assert.deepEqual(await unloaded(d.space), allUnloadedBut(dTabs, [d.labels[0]]));

  for (const space of [a.space, d.space, e.space]) {
    await h.remove(space);
  }
});

test("a task's noted accounts come back with it, and the first noted for a site still wins", async () => {
  const a = await task("restart accounts", ["/api/text?n1"]);
  const C = { site: "claude.ai", account: "c@example.com" };
  await h.call("spaces.noteAccount", { space: a.space, ...C });
  await h.call("spaces.noteAccount", { space: a.space, site: "github.com", account: "cuser" });
  await h.call("spaces.noteAccount", { space: a.space, site: "github.com", restored: true });

  await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": false });

  assert.deepEqual((await h.call("spaces.list")).taskSpaces.find(s => s.id === a.space)?.accountsToRestore, [C]);
  assert.deepEqual((await h.call("spaces.noteAccount", { space: a.space, site: "claude.ai", account: "a@example.com" })).accountsToRestore, [C]);
  const receipt = await h.call("spaces.finish", { space: a.space, keep: [] });
  assert.deepEqual(receipt.accountsToRestore, [C], "its end still says one is left");
  await h.remove(a.space);
});

const PU = `const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");`;
const hasVisit = u => h.chrome(`${PU} return await PlacesUtils.history.hasVisits(arg);`, u);
let controls = 0;
/**
 * Whether each of these URLs is in the user's history, asked once a load of
 * the user's own, made after their loads, is in: a visit coming from those
 * is in by then.
 */
async function visited(urls, name) {
  const control = url(`/api/text?control-${process.pid}-${Date.now()}-${++controls}`);
  await h.userSpace(name, control);
  await h.until(() => hasVisit(control), 10000);
  return Promise.all(urls.map(hasVisit));
}

test("a task's page writes none of the user's history after a restart either, from its first load since", async () => {
  const marker = `history-${process.pid}-${Date.now()}`;
  const first = url(`/api/text?${marker}-a`);
  const other = url(`/api/text?${marker}-b`).replace("127.0.0.1", "localhost");
  const a = await task("restart history", [`/api/text?${marker}-a`]);

  await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": false });

  const page = { space: a.space, page: a.labels[0] };
  // The agent's call loads the page, unloaded since the restart, then goes to another site.
  assert.equal(await h.call("page.evaluate", { ...page, fn: "location.href", isFunction: false }), first);
  await h.call("page.goto", { ...page, url: other });
  assert.deepEqual(await visited([first, other], "restart history control"), [false, false]);
  await h.remove(a.space);
});

test("a window on the Agents Space at the quit loads its agent page at start, guarded before any call, and the load writes no visit", async () => {
  // A page no run loaded before, for the visit check (a kept profile keeps its history).
  const path = `/api/text?f1-${process.pid}-${Date.now()}`;
  const f = await task("restart shown", [path]);
  await userViews(f.space, f.labels[0]);

  await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": true });

  // The first call after the start: Zen loaded the page itself, and the
  // rebuild guarded its documents before answering.
  assert.deepEqual(
    await h.chrome(
      `${TAB}
       const bc = t.linkedBrowser.browsingContext;
       const docs = bc.getAllBrowsingContextsInSubtree();
       return {
         selected: win.gBrowser.selectedTab === t,
         loaded: !t.hasAttribute("pending"),
         guards: await Promise.all(docs.map(c => ctx.content(c, "guards#installed", {}))),
       };`,
      { space: f.space, page: f.labels[0] }
    ),
    { selected: true, loaded: true, guards: [true] }
  );
  await h.until(async () => (await topURL(f.space, f.labels[0])) === url(path), 10000);
  assert.deepEqual(await guarded(f.space, f.labels[0]), [true]);
  // Zen's load came before the rebuild marked the page, but it's a
  // session-history load, which writes no visit (history.test.mjs has the
  // redirect that writes one).
  assert.deepEqual(await visited([url(path)], "restart shown control"), [false]);
  await h.remove(f.space);
});

test("a closing tab a window shows at the start waits for the user to leave it", async () => {
  const c = await task("restart wait", ["/api/text?c1", "/api/text?c2"]);
  await userViews(c.space, c.labels[1]);
  assert.deepEqual(await h.call("pages.close", { space: c.space, page: c.labels[1] }), { ok: true, deferred: true });

  await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": true });

  const waiting = () =>
    h.chrome(
      `const t = win.gBrowser.selectedTab;
       return { waits: ctx.pages.isDeferred(t), url: t.linkedBrowser.currentURI.spec };`
    );
  assert.deepEqual(await waiting(), { waits: true, url: url("/api/text?c2") });
  assert.ok(!(await tabsOf(c.space)).some(([label]) => label === c.labels[1]));
  assert.equal(await anyTabAt(url("/api/text?c2")), true);
  await h.chrome(
    `${TAB} win.gBrowser.selectedTab = t; return true;`,
    { space: c.space, page: c.labels[0] }
  );
  await h.until(async () => !(await anyTabAt(url("/api/text?c2"))));
  await userGoesHome();
  await h.remove(c.space);
});

test("after a crash, tasks come back the same way", async () => {
  const g = await task("restart crash", ["/api/text?k1", "/api/text?k2"]);
  const before = await tabsOf(g.space);

  // The dev profile's startup.page is 0: only the crash restore brings tabs back.
  await crash(
    {
      "browser.sessionstore.resume_from_crash": true,
      "browser.startup.page": 0,
      "zen.workspaces.continue-where-left-off": false,
    },
    [url("/api/text?k1"), url("/api/text?k2")]
  );

  assert.deepEqual(await tabsOf(g.space), before);
  assert.deepEqual(await unloaded(g.space), allUnloadedBut(before));
  assert.equal(
    await h.call("page.evaluate", { space: g.space, page: g.labels[1], fn: "location.href", isFunction: false }),
    url("/api/text?k2")
  );
  await h.remove(g.space);
});
