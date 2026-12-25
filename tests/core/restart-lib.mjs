// The restart rebuild's tests (SPI "Restart"), tests/core/restart-*.test.mjs:
// after Zen quits or crashes, each task comes back from its tabs' session
// values. Its pages stay unloaded until an agent's call uses one, and the
// call loads a page only if agents may load the URL it shows (I5). Each test
// quits and starts the dev Zen with the prefs it needs.
//
// What the files share: each file's before calls startRestart(), which
// connects to the instance and starts the steps' page server, and its after
// calls stopRestart(), which gives the dev profile its prefs back for the
// files after it. `h` and `stepBase` are live bindings, set by
// startRestart().
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import http from "node:http";
import { join } from "node:path";
import { connect } from "../../scripts/lib/rpc.mjs";
import { untilTakesInput } from "../lib/user-input.mjs";
import { setup, sleep } from "./lib.mjs";

export let h;
export const dir = mkdtempSync(join(tmpdir(), "zenius-restart-"));

/** The file's before: this instance's dev Zen, and the steps' page server. */
export async function startRestart() {
  h = await setup();

  await new Promise(resolve => stepServer.listen(0, "127.0.0.1", resolve));
  stepBase = `http://127.0.0.1:${stepServer.address().port}`;
}

/** The file's after: what its tests left goes, and the steps' page server. */
export async function stopRestart() {
  // The dev profile's prefs again, for the test files after this one.
  await h
    ?.chrome(
      `for (const name of ["zenius.autoCloseHours", "zen.workspaces.continue-where-left-off"]) {
         Services.prefs.clearUserPref(name);
       }
       Services.prefs.setIntPref("browser.startup.page", 0);
       Services.prefs.setBoolPref("browser.sessionstore.resume_from_crash", false);
       for (const rec of ctx.spaces.records()) {
         if (rec.kind === "task" && !rec.gone) {
           for (const t of ctx.pages.tabsOf(rec)) ctx.pages.closeTab(t);
           ctx.spaces.remove(rec);
         }
       }
       return true;`
    )
    .catch(() => {});
  await h?.close();
  rmSync(dir, { recursive: true, force: true });

  stepServer.close();
  stepServer.closeAllConnections();
}

export const url = path => `${h.base}${path}`;
export const SS = `const { SessionStore } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionStore.sys.mjs");`;
/** A page's tab, in chrome code with `arg` {space, page}. */
export const TAB = `const t = ctx.pages.tabFor(ctx.pages.get(ctx.spaces.get(arg.space), arg.page));`;

/** The dev profile's user.js lines for these prefs. */
function prefsFile(prefs) {
  const file = join(dir, "prefs.js");
  const lines = Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`);
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

/** Remove what earlier tests left that counts as agent work at a start. */
export async function removeAgentWork() {
  const work = await h.chrome(
    `return ctx.spaces.records().filter(r => !r.gone && (r.kind === "task" || r.ownership !== "user")).map(r => r.id);`
  );
  for (const space of work) {
    await h.remove(space);
  }
}

/** Quit Zen as the user does (it saves its session), then start it with these prefs. */
export async function restart(prefs, opts) {
  await h.chrome(`await ctx.service.flushState(); return true`);
  process.env.ZENIUS_DEV_PREFS = prefsFile(prefs);
  try {
    await h.restart({}, opts);
  } finally {
    delete process.env.ZENIUS_DEV_PREFS;
  }
}

/**
 * This instance's dev Zen, checked before the crash below SIGKILLs it: its
 * command line must name the instance's profile under ~/.zenius-dev. A pid
 * file can be stale and its pid reused by any process, the user's daily Zen
 * included (pids get recycled, on the Mac too). The pid file's pid if it is
 * that Zen, else the one found by the profile's path, as zen-dev.sh's
 * profile_pid finds a Zen that relaunched itself; else a loud error, and no
 * kill.
 */
function devZenPid() {
  const home = process.env.ZENIUS_DEV_HOME || join(homedir(), ".zenius-dev");
  const profile = join(home, "profiles", h.instance);
  const commandOf = pid => {
    try {
      return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim();
    } catch {
      return "";
    }
  };
  // Exact arguments, so profile "x" never matches "x-2"; never a content process.
  const names = command => {
    const args = command.split(/\s+/);
    return !args.includes("-contentproc") && args.some((arg, i) => arg === "--profile" && args[i + 1] === profile);
  };
  const recorded = Number(readFileSync(join(home, "run", `${h.instance}.pid`), "utf8").trim());
  if (Number.isInteger(recorded) && recorded > 1 && names(commandOf(recorded))) {
    return recorded;
  }
  // Every process's command line, which on a busy machine passes
  // execFileSync's 1 MiB default.
  for (const row of execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(row);
    if (m && names(m[2])) {
      return Number(m[1]);
    }
  }
  throw new Error(
    `Not killing pid ${recorded}: the pid file names it, but its command line ` +
      `(${JSON.stringify(commandOf(recorded).slice(0, 200))}) doesn't name the dev profile ${profile}, ` +
      "and no process does. It may be another process, such as the user's own Zen."
  );
}

/**
 * Save the session as Zen's periodic save would, and wait until Zen's own
 * file (zen-sessions.jsonlz4, from which it restores its Spaces and a
 * crashed session) has every one of these strings: URLs, Space uuids.
 */
export const saveSession = strings =>
  h.chrome(
    `const { SessionSaver } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs");
     const { TabStateFlusher } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs");
     // Zen's periodic save writes the tab states it has collected, which
     // for a tab this new can still lack its history: collect them first,
     // as a save some seconds later would have them.
     await TabStateFlusher.flushWindow(win);
     await SessionSaver.run();
     await ctx.service.flushState();
     // Zen writes its own file in that run, which doesn't wait for it.
     const file = PathUtils.join(PathUtils.profileDir, "zen-sessions.jsonlz4");
     const end = Date.now() + 10000;
     for (;;) {
       let text = "";
       try {
         text = JSON.stringify(await IOUtils.readJSON(file, { decompress: true }));
       } catch {}
       if (arg.every(u => text.includes(u))) {
         return true;
       }
       if (Date.now() > end) {
         throw new Error("Zen's session file never had " + arg.join(", "));
       }
       await new Promise(r => win.setTimeout(r, 50));
     }`,
    strings
  );

/**
 * Kill Zen as a crash would, once its session file has these URLs; then
 * start it with these prefs.
 */
export async function crash(prefs, urls) {
  await saveSession(urls);
  await killAndStart(prefs);
}

/** SIGKILL this instance's Zen (devZenPid checks it's ours), then start it with these prefs. */
export async function killAndStart(prefs) {
  h.client.close();
  const pid = devZenPid();
  process.kill(pid, "SIGKILL");
  for (let alive = true, end = Date.now() + 10000; alive; ) {
    try {
      process.kill(pid, 0);
      assert.ok(Date.now() < end, `Zen (pid ${pid}) still runs 10 s after SIGKILL`);
      await sleep(50);
    } catch (e) {
      if (e.code !== "ESRCH") {
        throw e;
      }
      alive = false;
    }
  }
  execFileSync(process.env.ZENIUS_DEV, [h.instance, "start"], {
    env: { ...process.env, ZENIUS_DEV_PREFS: prefsFile(prefs) },
    stdio: "ignore",
  });
  h.client = await connect(h.instance, { callTimeout: 30000 });
  h.restarted = true;
}

/** A task with one page per path, each loaded by the agent; returns {space, labels}. */
export async function task(name, paths) {
  const space = await h.space(name);
  const labels = [];
  for (const path of paths) {
    const { label } = await h.call("pages.new", { space });
    await h.call("page.goto", { space, page: label, url: url(path) });
    labels.push(label);
  }
  return { space, labels };
}

/** Whether each document of a page's tab has the page guards, the top one first. */
export const guarded = (space, page) =>
  h.chrome(
    `${TAB}
     return Promise.all(
       t.linkedBrowser.browsingContext.getAllBrowsingContextsInSubtree().map(bc => ctx.content(bc, "guards#installed", {}))
     );`,
    { space, page }
  );
export const topURL = (space, page) =>
  h.chrome(`${TAB} return t.linkedBrowser.browsingContext?.currentWindowGlobal?.documentURI?.spec ?? "";`, {
    space,
    page,
  });
/** The user opens the Agents Space and selects a task's page. */
export const userViews = (space, page) =>
  h.chrome(
    `${TAB}
     await win.gZenWorkspaces.changeWorkspaceWithID(ctx.spaces.agentsSpace.uuid);
     win.gBrowser.selectedTab = t;
     return true;`,
    { space, page }
  );
/** The user goes back to their first Space. */
export const userGoesHome = () =>
  h.chrome(
    `const home = win.gZenWorkspaces.getWorkspaces().find(ws => !ctx.spaces.isAgentsSpace(ws.uuid));
     await win.gZenWorkspaces.changeWorkspaceWithID(home.uuid);
     return true;`
  );
export const listedIds = async () => (await h.call("spaces.list")).taskSpaces.map(s => s.id);
/** Is any tab, in any window and Space, at this URL? Zen's gBrowser.tabs has only the active Space's. */
export const anyTabAt = u =>
  h.chrome(
    `const { allTabs } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/windows.sys.mjs");
     return [...allTabs()].some(t => t.linkedBrowser.currentURI.spec === arg);`,
    u
  );
export const notRestored = space => ({ code: "ZEN_TASK_SPACE_NOT_FOUND", data: { space, reason: "not_restored" } });

/**
 * The secret steps' pages, each request counted by its path and query: ?r=
 * names the page (its title), ?nostore makes it uncacheable, so no load of
 * it comes from the cache unseen. Its form field is one the session saves
 * and puts back. Its dropdown, with no option marked, and its email field,
 * whose value attribute its type cleans up, show other than their markup
 * says, though no one changed them: that's no one's input. Its first
 * script notes what it got (FIRST_SCRIPT). ?frame
 * adds a frame from another site (localhost, this server too) with a page
 * of its own, field included; ?sub, an image from there, a site no mark of
 * a step on this one names; ?design, an editor in designMode.
 */
export const steps = { hits: new Map() };
/** window.__first: the page refusals' natives its first script saw unwrapped, and whether the UI's quiet Notification was there. */
const FIRST_SCRIPT = `window.__first = {
  native: ["Notification", "RTCPeerConnection", "SharedWorker", "BroadcastChannel"].filter(n => Function.prototype.toString.call(window[n]).includes(n)),
  quiet: window.Notification === window.Notification.prototype.constructor && !/function Notification\\(/.test(Function.prototype.toString.call(window.Notification)),
};`;
export const GUARDED_FIRST = { native: [], quiet: true };
const stepServer = http.createServer((req, res) => {
  steps.hits.set(req.url, (steps.hits.get(req.url) ?? 0) + 1);
  const u = new URL(req.url, "http://x");
  const r = u.searchParams.get("r") ?? "step";
  const other = `http://localhost:${stepServer.address().port}`;
  if (r.endsWith("-sub")) {
    // An image: one the browser can't decode it drops from the cache.
    res.writeHead(200, { "content-type": "image/gif" });
    res.end(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));
    return;
  }
  res.writeHead(200, { "content-type": "text/html", ...(u.searchParams.has("nostore") ? { "cache-control": "no-store" } : {}) });
  res.end(
    `<!doctype html><title>${r}</title><script>${FIRST_SCRIPT}</script>` +
      `<form><input name=nickname><select name=size><option>small</option><option>large</option></select><input type=email name=mail value=" a@example.com "></form>` +
      (u.searchParams.has("frame") ? `<iframe src="${other}/?r=${r}-frame"></iframe>` : "") +
      (u.searchParams.has("sub") ? `<img src="${other}/?r=${r}-sub">` : "") +
      (u.searchParams.has("design") ? `<script>document.designMode = "on";</script>` : "")
  );
});
export let stepBase = "";

/** Run `code` (a function body) as the page's own script. */
export const inPage = (space, page, code) =>
  h.chrome(`${TAB} return ctx.content(t.linkedBrowser.browsingContext, "dev#evalContent", { code: arg.code, privileged: false });`, {
    space,
    page,
    code,
  });
/** A load the user makes in the held tab. */
export const userLoads = (space, page, u) =>
  h.chrome(
    `${TAB} t.linkedBrowser.loadURI(Services.io.newURI(arg.url), { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); return true;`,
    { space, page, url: u }
  );
/** A page's tab now: its top document's URL, its history's length, and whether it's unloaded. */
export const tabNow = (space, page) =>
  h.chrome(
    `${TAB} const bc = t.linkedBrowser.browsingContext;
     return { url: bc?.currentWindowGlobal?.documentURI?.spec ?? "", history: bc?.sessionHistory?.count ?? 0, unloaded: !t.linkedPanel || t.hasAttribute("pending") };`,
    { space, page }
  );

export const loadedAt = (space, page, part) =>
  h.until(async () => {
    const now = await tabNow(space, page).catch(() => null);
    return !!now?.url.includes(part) && (await inPage(space, page, "return document.readyState;").catch(() => "")) === "complete";
  }, 10000);

/** The user's Resume, as the UI's button does it. */
export const resumeByUser = space =>
  h.chrome(
    `const s = ctx.spaces.get(arg); await ctx.service.beforeHandBack(s); ctx.spaces.setOwnership(s, "agent", { source: "user" }); return true;`,
    space
  );

export const ownershipOf = async space => (await h.call("spaces.list")).taskSpaces.find(s => s.id === space)?.ownership ?? null;

/** The page's first script's note (FIRST_SCRIPT), from its document now. */
export const firstView = (space, page) => inPage(space, page, "return JSON.parse(JSON.stringify(window.__first ?? null));");
/** The guard actor's own answer for the page's top document. */
export const guardsIn = (space, page) => h.chrome(`${TAB} return ctx.content(t.linkedBrowser.browsingContext, "guards#installed", {});`, { space, page });
/**
 * The user's click on `selector` in the shown page, and their keys, entering
 * through the parent like OS input, as the input suite's harness plays them
 * (tests/input/harness.mjs). Each waits first until the page takes a
 * person's input (tests/lib/user-input.mjs): a click right after the agent's
 * first call loaded the page again (the settle's page.goto) was lost. With
 * wait false the click goes at once, for one Gecko keeps from the page. The
 * click is in Zen when the helper returns (isAsyncEnabled false), so the
 * agent's call after it comes after it there too; the page may not have it
 * yet.
 */
export const userClicks = (space, page, selector, { wait = true } = {}) =>
  h.chrome(
    `${TAB} const browser = t.linkedBrowser;
     if (win.gBrowser.selectedBrowser !== browser) throw new Error("the page isn't shown");
     if (arg.wait) {
       ${untilTakesInput("browser.browsingContext")}
     }
     const p = await ctx.content(browser.browsingContext, "dev#evalContent", { privileged: false,
       code: "const r = document.querySelector(" + JSON.stringify(arg.selector) + ").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };" });
     const r = browser.getBoundingClientRect();
     for (const type of ["mousedown", "mouseup"]) {
       win.synthesizeMouseEvent(type, r.x + p.x, r.y + p.y, { button: 0, buttons: type === "mousedown" ? 1 : 0, clickCount: 1 }, { isDOMEventSynthesized: false, isAsyncEnabled: false });
     }
     return true;`,
    { space, page, selector, wait }
  );
export const userPresses = (space, page, keys) =>
  h.chrome(
    `${TAB} const browser = t.linkedBrowser;
     if (win.gBrowser.selectedBrowser !== browser) throw new Error("the page isn't shown");
     ${untilTakesInput("browser.browsingContext")}
     browser.focus();
     const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
     if (!tip.beginInputTransactionForTests(win)) throw new Error("no input transaction");
     for (const key of arg.keys) {
       const ev = new win.KeyboardEvent("", { key });
       tip.keydown(ev);
       tip.keyup(ev);
     }
     return true;`,
    { space, page, keys: [...keys] }
  );
/**
 * Keep a page's tab for after it leaves its task (stash), then read it:
 * whether it's open, its top document, its field's value and whose it is
 * (stashed); close what's kept (unstash).
 */
export const stash = (space, page, key) => h.chrome(`${TAB} win.__zrTabs ??= {}; win.__zrTabs[arg.key] = t; return true;`, { space, page, key });
export const stashed = key =>
  h.chrome(
    `const t = win.__zrTabs[arg];
     // A closed tab has no browser: it reads as closed, with nothing in it.
     const bc = t.linkedBrowser?.browsingContext ?? null;
     const value = bc ? await ctx.content(bc, "dev#evalContent", { code: "return document.querySelector('input[name=nickname]')?.value ?? null;", privileged: false }).catch(() => null) : null;
     return { open: t.isConnected && !t.closing, doc: bc?.currentWindowGlobal?.innerWindowId ?? null, value, task: ctx.pages.forTab(t)?.spaceId ?? null };`,
    key
  );
export const unstash = () =>
  h.chrome(
    `const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;
     for (const t of Object.values(win.__zrTabs ?? {})) {
       if (t.isConnected && !t.closing && !ctx.pages.forTab(t)) win.gBrowser.removeTab(t, { animate: false, skipPermitUnload: true });
     }
     delete win.__zrTabs;
     // A takeover prompt the user's input opened in the agent's tab.
     for (const rec of ctx.spaces.records()) UI?.takeover?.resolve(rec.id, "cancel");
     return true;`
  );
/** The call's failure as the agent gets it, or a failed test if it succeeds. */
export const refusalOf = (method, params) =>
  h.call(method, params).then(
    r => assert.fail(`${method} succeeded: ${JSON.stringify(r)}`),
    e => ({ code: e.code, message: e.message, data: e.data ?? {} })
  );
/** A task whose page p1 shows `r` at the quit, shown by the window, with Zen started again; its document Zen's own load from before zenius started. */
export async function shownAtStart(name, r, { before = async () => {}, prefs = {} } = {}) {
  const space = await h.space(name);
  await h.call("page.goto", { space, page: "p1", url: `${stepBase}/?r=${r}` });
  await before(space);
  await userViews(space, "p1");
  await restart({ "browser.startup.page": 3, "zen.workspaces.continue-where-left-off": true, ...prefs });
  // From the HTTP cache, which kept the agent's page.
  await loadedAt(space, "p1", `r=${r}`);
  assert.notDeepEqual(await firstView(space, "p1"), GUARDED_FIRST, "the premise: Zen loaded it before zenius started, so its first script had no guard");
  return space;
}
/** The agent's first call on a page the user touched since the start: the page left the task as theirs, saying why. */
export function assertTheirs(refused, why) {
  assert.equal(refused.code, "ZEN_PAGE_NOT_FOUND", refused.message);
  assert.deepEqual({ page: refused.data.page, reason: refused.data.reason, why: refused.data.why }, { page: "p1", reason: "theirs", why });
}

// The before-start gate asks the page what the user did there, and the page
// can lack a click zenius saw enter Zen: one still on its way when the gate
// asks, or one Gecko keeps from the page as too soon after its load (against
// clickjacking: dom.input_events.security.*). Set long, the delay keeps
// every person's click from the page, which the gate's question can't see.
export const INPUT_DELAY = "dom.input_events.security.minTimeElapsedInMS";
/** Has the page had a person's click or key (its user activation)? */
export const activatedIn = (space, page) => inPage(space, page, "return navigator.userActivation.hasBeenActive;");
export const UI_MODULE = `const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;`;
