// The restart rebuild at Zen's start (SPI "Restart"; the shared setup is in
// restart-lib.mjs): a reply after a restart takes up nothing of a task
// finished before it; a start that restores no tabs ends every task; the
// Agents Space a kill brings back, and Zen's own file; when the method
// modules load; and a start that fails fails only its restart.
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  anyTabAt,
  dir,
  guarded,
  h,
  killAndStart,
  listedIds,
  notRestored,
  restart,
  saveSession,
  startRestart,
  stopRestart,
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

/** Does the Space list in Zen's own session file have this Space now? */
const zenFileHas = uuid =>
  h.chrome(
    `const file = PathUtils.join(PathUtils.profileDir, "zen-sessions.jsonlz4");
     try {
       return (await IOUtils.readJSON(file, { decompress: true })).spaces?.some(s => s.uuid === arg) ?? false;
     } catch {
       return false;
     }`,
    uuid
  );

test("a reply after a restart takes up nothing of a task finished before it: the scope is one Zen session", async () => {
  // A Work chat's id, in the form the sidebar gives it (ZENIUS_SIDEBAR_TASK).
  const chat = "5e1f0c3a-7b2d-4c19-9a8e-2f6d4b1c0a03";
  const task = await h.call("spaces.create", { name: h.unique("restart finish reply"), source: { agent: "core test", sidebar: chat } });
  const kept = url("/zoo/forms.html?finish-reply");
  try {
    await h.call("page.goto", { space: task.id, page: "p1", url: kept });
    await h.call("spaces.finish", { space: task.id, keep: ["p1"] });
    assert.deepEqual(await h.chrome(`return await ctx.service.keptPagesOf(arg);`, task.id), [{ page: "p1", why: null }], "kept, and the chat could take it up now");
    await saveSession([kept]);

    await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": false });

    assert.equal(await h.chrome(`return await ctx.service.keptPagesOf(arg);`, task.id), null, "no kept pages after the restart");
    assert.equal(
      await h.chrome(`return await ctx.service.resumeFinishedTask(arg.space, { sidebar: arg.chat });`, { space: task.id, chat }),
      null,
      "the chat's reply starts a new task"
    );
    assert.equal(await anyTabAt(kept), true, "the kept tab is still open, the user's");
  } finally {
    await h.remove(task.id).catch(() => {});
  }
});

test("a start that restores no tabs ends every task, and the empty Agents Space goes", async () => {
  const one = await task("restart none 1", ["/api/text?n1"]);
  const two = await task("restart none 2", ["/api/text?n2"]);

  await restart({
    "browser.startup.page": 0,
    "browser.sessionstore.resume_from_crash": false,
    "zen.workspaces.continue-where-left-off": false,
  });

  for (const space of [one.space, two.space]) {
    await assert.rejects(h.call("pages.list", { space }), notRestored(space));
  }
  // By zenius's mark: a Space the user named Agents isn't zenius's.
  assert.deepEqual(
    await h.chrome(
      `const uuid = ctx.spaces.agentsSpace.uuid;
       return { uuid, zen: win.gZenWorkspaces.getWorkspaces().some(ws => ws.zenius === "agents-space") };`
    ),
    { uuid: null, zen: false }
  );
});

/** Remove what earlier tests left that counts as agent work at a start. */
async function removeAgentWork() {
  const work = await h.chrome(
    `return ctx.spaces.records().filter(r => !r.gone && (r.kind === "task" || r.ownership !== "user")).map(r => r.id);`
  );
  for (const space of work) {
    await h.remove(space);
  }
}

// A kill or a crash before Zen's own file has caught up brings back its
// Space list from before (SPI, "The Agents Space's mark"). These kill Zen
// with its session saves stubbed out, as if within the 1.5 s between
// zenius's save and Zen's write, or before Zen's own save for an idle user.
// Zen restores its Space list from its own file whether or not it restores
// tabs: without the crashed session's tabs, a Space comes back empty.
const KILL_PREFS = {
  "browser.sessionstore.resume_from_crash": true,
  "browser.sessionstore.max_resumed_crashes": 99,
  "browser.startup.page": 0,
  "zen.workspaces.continue-where-left-off": false,
};
const KILL_PREFS_NO_TABS = { ...KILL_PREFS, "browser.sessionstore.resume_from_crash": false };
// A save that runDelayed armed before the stub still runs: its timer calls
// SessionSaver's private save, which writes Zen's file without the Space. On
// a loaded machine the kill can come after it (15 s after the last save), so
// the stub cancels it too.
const stubSessionSaves = () =>
  h.chrome(
    `const { SessionSaver } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs");
     SessionSaver.run = () => Promise.resolve();
     SessionSaver.runDelayed = () => {};
     SessionSaver.cancel();
     return true;`
  );
/** Every Space Zen has: [uuid, name, zenius's mark or null]. */
const zenSpaces = () =>
  h.chrome(`return win.gZenWorkspaces.getWorkspaces().map(ws => [ws.uuid, ws.name, ws.zenius ?? null]);`);
/**
 * The start logged one restart line matching `re`. A mismatch shows every
 * restart line it logged, so a failure says which heal ran, not only that
 * the count was off.
 */
function assertRestartLine(re) {
  const lines = h.instanceLog(/restart: /);
  assert.equal(lines.filter(line => re.test(line)).length, 1, `one restart line matching ${re}; the start logged ${JSON.stringify(lines)}`);
}

test("an empty Agents Space a kill brings back goes at the start, and a Space the user named Agents stays", async () => {
  await removeAgentWork();
  // The user's own Space named Agents: zenius never touches it.
  const mine = await h.chrome(
    `const ws = await win.gZenWorkspaces.createAndSaveWorkspace("Agents", undefined, true, 0); return ws.uuid;`
  );
  h.madeSpaces.add(mine);
  const t = await h.space("orphan empty");
  const agents = await h.chrome(`return ctx.spaces.agentsSpace.uuid;`);
  assert.notEqual(agents, mine);
  // The only marked Space, so the start has exactly one to remove.
  assert.deepEqual(
    (await zenSpaces()).filter(([, , mark]) => mark === "agents-space"),
    [[agents, "Agents", "agents-space"]]
  );
  await saveSession([agents, mine]);

  // The task ends: zenius removes its Space and records none. Zen dies before its file catches up.
  await stubSessionSaves();
  await h.call("spaces.finish", { space: t, keep: [] });
  assert.equal(await h.chrome(`return ctx.spaces.agentsSpace.uuid;`), null);
  assert.ok(await zenFileHas(agents), "Zen's own file still has the Agents Space at the kill");
  const zenFile = join(process.env.ZENIUS_DEV_HOME || join(homedir(), ".zenius-dev"), "profiles", h.instance, "zen-sessions.jsonlz4");
  const checked = statSync(zenFile).mtimeMs;
  await killAndStart(KILL_PREFS_NO_TABS);

  const spaces = await zenSpaces();
  if (!h.instanceLog(/restart: /).length) {
    // Once seen under load: the start healed nothing. Say whether Zen's file
    // lost the Space before the kill, or the heal ran before Zen listed it.
    const changed = statSync(zenFile).mtimeMs !== checked;
    assert.fail(
      `the start healed no marked Space. Zen's file ${changed ? "changed" : "didn't change"} since the check before the kill, ` +
        `and has the Agents Space now: ${await zenFileHas(agents)}. Zen's Spaces now: ${JSON.stringify(await zenSpaces())}. ` +
        `The rebuild: ${JSON.stringify(h.instanceLog(/restart rebuild/))}`
    );
  }
  assert.ok(!spaces.some(([uuid]) => uuid === agents), "the empty marked Space went at the start");
  assert.ok(spaces.some(([uuid, name, mark]) => uuid === mine && name === "Agents" && mark === null), "the user's own Agents stayed");
  assert.equal(await h.chrome(`return ctx.spaces.agentsSpace.uuid;`), null);
  assertRestartLine(/restart: Agents Space not adopted; removed 1 empty marked Space\(s\); left 0 with tabs/);
  assert.deepEqual((await h.call("browser.health")).strayAgentsSpaces, []);
  // Zen's own file drops it at once (zenius saves after its removal).
  await h.until(async () => !(await zenFileHas(agents)), 10000);
});

test("an Agents Space a kill brings back with a tab in it becomes the Agents Space again", async () => {
  await removeAgentWork();
  const t = await task("orphan tab", ["/api/text?orphan-tab"]);
  const agents = await h.chrome(`return ctx.spaces.agentsSpace.uuid;`);
  await saveSession([agents, url("/api/text?orphan-tab")]);

  // finish closes the page and removes the Space, but Zen's file still has both.
  await stubSessionSaves();
  await h.call("spaces.finish", { space: t.space, keep: [] });
  assert.equal(await h.chrome(`return ctx.spaces.agentsSpace.uuid;`), null);
  assert.ok(await zenFileHas(agents), "Zen's own file still has the Agents Space at the kill");
  await killAndStart(KILL_PREFS);

  // The crashed session brings the tab back in its Space; its task is gone,
  // so it stays as an unmanaged tab, and the Space is the Agents Space again.
  assert.equal(await h.chrome(`return ctx.spaces.agentsSpace.uuid;`), agents);
  assert.equal(await anyTabAt(url("/api/text?orphan-tab")), true);
  assertRestartLine(new RegExp(`restart: Agents Space adopted ${agents.replace(/[{}]/g, "\\$&")}; removed 0`));
  assert.ok(!(await listedIds()).includes(t.space));
  // The user closes it: the Space goes as any Agents Space does.
  await h.chrome(
    `const W = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/windows.sys.mjs");
     for (const tab of W.tabsInWorkspace(arg)) tab.ownerDocument.defaultView.gBrowser.removeTab(tab, { animate: false });
     ctx.spaces.maybeRemoveAgentsSpace();
     return true;`,
    agents
  );
  assert.ok(!(await zenSpaces()).some(([uuid]) => uuid === agents));
});

test("a marked Space with a tab that isn't the Agents Space stays at the start, renamed (old), and doctor's list names its place", async () => {
  await removeAgentWork();
  const t = await task("stray kept", ["/api/text?stray-kept"]);
  const agents = await h.chrome(`return ctx.spaces.agentsSpace.uuid;`);
  // As a crash can leave one: zenius's mark, the Agents Space's name, a tab
  // of the user's.
  const stray = await h.chrome(
    `const W = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/windows.sys.mjs");
     const ws = await win.gZenWorkspaces.createAndSaveWorkspace("Agents", undefined, true, 0);
     ws.zenius = "agents-space";
     win.gZenWorkspaces.saveWorkspace(ws);
     W.addBackgroundTab(win, ws.uuid).linkedBrowser.fixupAndLoadURIString(arg, {
       triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
     });
     return ws.uuid;`,
    url("/api/text?stray-tab")
  );
  h.madeSpaces.add(stray);
  await h.until(() => anyTabAt(url("/api/text?stray-tab")), 10000);
  await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": false });

  const spaces = await zenSpaces();
  assert.ok(spaces.some(([uuid, name, mark]) => uuid === agents && name === "Agents" && mark === "agents-space"));
  assert.ok(spaces.some(([uuid, name, mark]) => uuid === stray && name === "Agents (old)" && mark === "agents-space"));
  assert.equal(h.instanceLog(/restart: Agents Space not adopted; removed 0 empty marked Space\(s\); left 1 with tabs/).length, 1);
  const position = spaces.findIndex(([uuid]) => uuid === stray) + 1;
  assert.deepEqual((await h.call("browser.health")).strayAgentsSpaces, [{ uuid: stray, name: "Agents (old)", tabs: 1, position }]);
  // A second start names it once.
  await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": false });
  assert.ok((await zenSpaces()).some(([uuid, name]) => uuid === stray && name === "Agents (old)"));
  await h.remove(t.space);
});

test("zenius's save puts the Agents Space in Zen's own file when it comes and takes it out when it goes", async () => {
  // No test save here: only zenius's own (saveSessionNow). Without it,
  // nothing saves Zen's Space list after a Space's creation or removal.
  await removeAgentWork();
  const t = await h.space("agents saved");
  const agents = await h.chrome(`return ctx.spaces.agentsSpace.uuid;`);
  await h.until(() => zenFileHas(agents), 10000);
  await h.call("spaces.finish", { space: t, keep: [] });
  await h.until(async () => !(await zenFileHas(agents)), 10000);
});

/** zenius's start and method-loading lines since this start, in order: "listening" or "loaded". */
const startLines = () =>
  h.instanceLog(/\[zenius\] (listening on |loaded \d+ methods in )/).map(line => (/listening on/.test(line) ? "listening" : "loaded"));

/** What loaded the method modules, from their log line: "a connection", "a close waits", … */
const loadReasons = () => h.instanceLog(/\[zenius\] loaded \d+ methods in /).map(line => line.match(/\(([^)]*)\)\s*$/)?.[1] ?? null);

test("with no agent work, the method modules load at the first connection, not at the start", async () => {
  await removeAgentWork();
  await restart({ "browser.startup.page": 0 });
  // The connection's first call: the modules loaded before it ran.
  assert.ok((await h.call("browser.methods")).methods.includes("page.click"));
  assert.deepEqual(startLines(), ["listening", "loaded"], "the socket listened before the modules loaded, at the connection");
  assert.equal(h.instanceLog(/listening on .*\(methods at the first connection,/).length, 1);
  assert.deepEqual(loadReasons(), ["a connection"]);
});

test("a close that waits again after a restart loads the method modules for its pill, with no other agent work", async () => {
  // A finish that kept nothing, while the user looked at its page: the
  // close waits, and spaces.json lists no task.
  await removeAgentWork();
  const w = await task("restart lazy wait", ["/api/text?w1"]);
  await userViews(w.space, w.labels[0]);
  await h.call("spaces.finish", { space: w.space, keep: [] });
  assert.equal(await h.chrome(`return ctx.pages.isDeferred(win.gBrowser.selectedTab);`), true);

  // A connection would load the modules too: none until the rebuild is over.
  await restart(
    { "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": true },
    { beforeConnect: () => untilLogged(/\[zenius\] restart rebuild: /) }
  );
  assert.deepEqual(loadReasons(), ["a close waits"]);
  // The UI's pill on the waiting tab says why it will close.
  await h.until(
    () =>
      h.chrome(
        `const N = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
         const t = win.gBrowser.selectedTab;
         return ctx.pages.isDeferred(t) && t.linkedBrowser.currentURI.spec === arg && !!N.noticeElement(t, "zenius-task-finished");`,
        url("/api/text?w1")
      ),
    10000
  );
  await userGoesHome();
  await h.until(async () => !(await anyTabAt(url("/api/text?w1"))));
});

/** Wait for a line of the instance's log (since its start) that matches `re`. */
async function untilLogged(re, ms = 30000) {
  for (const end = Date.now() + ms; !h.instanceLog(re).length; ) {
    if (Date.now() > end) {
      throw new Error(`no line matching ${re} in the instance log after ${ms} ms`);
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

test("with a task to come back, the method modules load at the start, before the socket listens", async () => {
  const e = await task("restart eager", ["/api/text?e1"]);
  await restart({ "browser.startup.page": 3 });
  assert.deepEqual(startLines(), ["loaded", "listening"], "a restored agent tab must not load before its guards");
  assert.deepEqual(loadReasons(), ["agent work at the start"]);
  // The restored page, unloaded until a call loads it.
  await h.call("page.title", { space: e.space, page: e.labels[0] });
  await h.until(async () => (await topURL(e.space, e.labels[0])) === url("/api/text?e1"), 10000);
  assert.deepEqual(await guarded(e.space, e.labels[0]), [true]);
  await h.remove(e.space);
});

test("a start that fails fails only its restart: the instance is started again for the tests after it", async () => {
  // A ZEN_BIN with no Zen at it fails zen-dev.sh's start at once, as a start
  // that never gets ready fails it after its wait.
  await assert.rejects(h.restart({}, { env: { ZEN_BIN: join(dir, "no-zen-here") } }), e => {
    assert.match(e.message, /zen-dev\.sh \S+ start failed/);
    assert.match(e.message, /Zen not found at /);
    assert.match(e.message, /The instance was started again, without this restart's prefs, for the tests after this one\./);
    return true;
  });
  assert.equal(typeof (await h.call("browser.version")).runtimeVersion, "string");
});
