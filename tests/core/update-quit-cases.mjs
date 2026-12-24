// The update prompt's Quit and update, for real: the UI suite
// (tests/ux/updateprompt.test.mjs, updatepublic.test.mjs) stubs the quit.
// The same cases for both ways a release comes: an installer's waiter offers
// it (update-quit.test.mjs), or zenius's own check has it ready
// (update-quit-public.test.mjs).
//
// The click quits Zen by itself, as the app menu's Quit does, and leaves the
// marker for whoever installs the release. Zen saves its session as at any
// quit, so its next start, with Zen's default browser.startup.page 3 (the dev
// profile's is 0), brings back a tab opened just before the click, which only
// that quit's save can hold.
//
// A quit that doesn't happen has to forget the click: a marker left behind
// would make the user's own quit just after look like it, and Zen would open
// again though they only meant to close it. Zen has three questions for the
// user before it quits, and all are real here: "Quit Zen?" at the quit key,
// one about a download in progress, and that of a page that asks before it's
// left. Each case says which one it answered. While one is up, no other press
// of Quit and update asks Zen to quit again, and only the user's answer, or
// their own quit, settles it.
//
// The user can also quit Zen themselves while the click is still looking
// whether the release can be installed, or with a page's question up from
// before the click. The click then asks for no quit of its own: the end of
// theirs is the click's. A restart forgets the click.
//
// Each case ends with what the release's installer is told: it's started once
// for the quit that Zen goes through with, and Zen opens again only when that
// quit is the click's.
//
// With ZENIUS_QUIT_RESTORED=1 the download case begins from the session that
// the first case brings back, as most users' Zens do, and opens both windows'
// app menus at once, whichever window is in front. One of them failed to open
// that way, for a reason that isn't known yet.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import http from "node:http";
import { after, before, test } from "node:test";

import { connect } from "../../scripts/lib/rpc.mjs";
import { IN_MENU } from "../lib/app-menu.mjs";
import { sleep } from "./lib.mjs";

const PRE = `
const UP = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/updateprompt.sys.mjs");
const { AppMenuNotifications: AMN } = ChromeUtils.importESModule("resource://gre/modules/AppMenuNotifications.sys.mjs");
const { log } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/util.sys.mjs");
const P = UP.updatePrompt;
// \`win\` is the window that was in front last, so the cases keep the one they started in.
const first = (P.__first ??= win);
const offered = () => AMN.notifications.find(x => x.id === "zenius-update");
${IN_MENU}
// zenius's log gets a line for each quit that Zen is asked for from here on, and
// for the one it goes through with. The newest observer hears of a quit first,
// before those that ask the user about it.
const watchQuits = () => {
  const topics = ["quit-application-requested", "quit-application-granted"];
  for (const topic of P.__quits ? topics : []) Services.obs.removeObserver(P.__quits, topic);
  P.__quits = { observe: (_subject, topic) => log("test: " + topic + " at " + Date.now()) };
  for (const topic of topics) Services.obs.addObserver(P.__quits, topic);
};
`;
const RESTORED = process.env.ZENIUS_QUIT_RESTORED === "1";
/**
 * Whether Zen can start again by itself here. On a Mac its restart has macOS
 * open the app, which macOS does in a GUI session alone. An account that's
 * only reached over ssh has none.
 */
const COMES_BACK = process.platform !== "darwin" || spawnSync("launchctl", ["managername"], { encoding: "utf8" }).stdout?.trim() === "Aqua";
/** What the user has typed into the page, and hasn't saved. */
const TYPED = "a letter the user hasn't saved";

/**
 * A server of the test's own. /page asks before it's left once something is
 * typed there, as one with unsaved text does, and /slow is a download that
 * takes longer than the test.
 */
async function startSite() {
  const server = http.createServer((req, res) => {
    if (req.url === "/slow") {
      res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="slow.bin"', "content-length": 1 << 24 });
      const parts = setInterval(() => res.write(Buffer.alloc(1024)), 100);
      res.on("close", () => clearInterval(parts));
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><title>Letter</title><textarea></textarea>
      <script>onbeforeunload = e => { if (document.querySelector("textarea").value) { e.preventDefault(); e.returnValue = "unsaved"; } };</script>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { page: `${base}/page`, slow: `${base}/slow`, close: () => (server.closeAllConnections(), server.close()) };
}

/**
 * @typedef {object} Way  how the release comes, for these cases
 * @property {string} name
 * @property {string} version  the release on offer
 * @property {() => Promise<object>} connect  the file's `h` (./lib.mjs), once
 *   it's connected to the lane's Zen
 * @property {() => Promise<void>} offer  puts the release on offer, with no
 *   older click's marker in the way
 * @property {() => object|null} click  what the click's marker holds, or null
 *   without one. The prompt can take it away at any moment
 * @property {object} [holds]  what the marker holds beside the version and the time
 * @property {string} holdLook  chrome code that makes the next click's look
 *   wait: P.__look is there once it does, and lets it go on, and P.__looked
 *   tells that it has its answer
 * @property {() => Promise<{version: string, reopen: boolean}[]>} installs
 *   what installs now that Zen has ended, and whether Zen opens again after it
 * @property {() => Promise<void>} [afterRestart]  what else has to hold after
 *   a quit with which Zen starts again by itself, during a click
 * @property {() => Promise<void>} close  the file's after
 */

/**
 * @param {Way} way
 * @returns {object} what a file's own cases of this kind need
 */
export function quitCases(way) {
  let h;
  let site;
  const chrome = (code, arg) => h.chrome(`${PRE}\n${code}`, arg);

  const { click } = way;
  const seconds = () => Math.floor(Date.now() / 1000);
  /** Whether `left` is the marker of a click made since `at`. */
  function assertClick(left, at) {
    assert.deepEqual({ ...left, at: null }, { version: way.version, at: null, ...way.holds }, JSON.stringify(left));
    assert.ok(left.at >= at - 1 && left.at <= seconds() + 1, JSON.stringify(left));
  }

  before(async () => {
    h = await way.connect();
    site = await startSite();
  });
  after(async () => {
    // The dev profile's value again, for the test files after this one.
    await h?.chrome(`Services.prefs.setIntPref("browser.startup.page", 0); return true;`).catch(() => {});
    await way.close();
    site?.close();
  });

  /** The release is on offer, and each quit that Zen is asked for counts from here on. */
  async function offer() {
    await way.offer();
    await chrome(`watchQuits(); return true;`);
  }
  /** How many quits Zen was asked for in this start, whoever asked, and how many it went through with. */
  const quits = () => {
    const lines = h.instanceLog(/test: quit-application/);
    return { asked: lines.filter(l => l.includes("requested")).length, went: lines.filter(l => l.includes("granted")).length };
  };
  /** How long the last click took to ask Zen to quit, in ms, by when Zen's observers heard of it. The user sees nothing happen in that time. */
  const took = () => {
    const lines = h.instanceLog(/test: (pressed|quit-application-requested) at \d+$/);
    const at = line => Number(line.split(" at ").at(-1));
    const pressed = lines.findLastIndex(line => line.includes("pressed"));
    const request = lines.slice(pressed).find(line => line.includes("requested"));
    assert.ok(pressed >= 0 && request, `a press, and then a request: ${lines.join("; ")}`);
    return at(request) - at(lines[pressed]);
  };
  /** The same for the report. Past a second, the user wonders whether they pressed it. */
  const reportTime = t => t.diagnostic(`Zen was asked to quit ${took()} ms after the click${took() > 1000 ? ", which is LATE" : ""}`);

  const anyTabAt = u =>
    h.chrome(
      `const { allTabs } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/windows.sys.mjs");
       return [...allTabs()].some(t => t.linkedBrowser.currentURI.spec === arg);`,
      u
    );
  /**
   * Whether this instance's dev Zen runs, by the words of zen-dev.sh status.
   * Anything else that comes of that command is an error, not a Zen that has
   * ended.
   */
  const running = () => {
    const { status, signal, error, stdout, stderr } = spawnSync(process.env.ZENIUS_DEV, [h.instance, "status"], { encoding: "utf8" });
    if (status === 0 && stdout.startsWith(`${h.instance} running (pid `)) {
      return true;
    }
    if (status === 1 && stdout === `${h.instance} not running\n`) {
      return false;
    }
    throw new Error(`zen-dev.sh ${h.instance} status failed (${error?.message ?? signal ?? `exit ${status}`}): ${stdout ?? ""}${stderr ?? ""}`);
  };
  /** Waits until Zen has ended by itself, as after any quit: no kill. */
  async function assertEnds() {
    for (const end = Date.now() + 30000; running() && Date.now() < end; ) {
      await sleep(250);
    }
    assert.equal(running(), false, "Zen quit within 30 s");
  }

  /** The user's click on the popup's Quit and update, a moment after this call answers. */
  const press = () => chrome(`later(() => { watchQuits(); log("test: pressed at " + Date.now()); AMN.callMainAction(first, offered(), true); }, 200); return true;`);
  /** The user quits Zen themselves, by the command of the app menu's Quit, a moment after this call answers. */
  const quitZen = () => chrome(`later(() => { watchQuits(); first.document.getElementById("cmd_quitApplication").doCommand(); }, 200); return true;`);
  /**
   * The same by the quit key, at which Zen asks "Quit Zen?" first. On a Mac
   * the menu bar takes Cmd+Q, and Zen's window has no command for it. There it
   * comes in as the command of the bar's Quit item, with that key held.
   */
  const pressQuitKey = () =>
    chrome(
      `const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
       const key = (key, code, keyCode) => new first.KeyboardEvent("", { key, code, keyCode });
       const accel = key("Control", "ControlLeft", 17);
       const inMenuBar = Services.appinfo.OS === "Darwin";
       later(() => {
         watchQuits();
         if (inMenuBar) {
           const quit = first.document.createEvent("XULCommandEvent");
           const [ctrl, alt, shift, meta] = [false, false, false, true];
           quit.initCommandEvent("command", true, true, first, 0, ctrl, alt, shift, meta, 0, null, 0);
           first.document.getElementById("menu_FileQuitItem").dispatchEvent(quit);
           return;
         }
         if (!tip.beginInputTransactionForTests(first)) throw new Error("no input transaction");
         tip.keydown(accel);
         tip.keydown(key("q", "KeyQ", 81));
         tip.keyup(key("q", "KeyQ", 81));
         tip.keyup(accel);
       }, 200);
       return true;`
    );
  /**
   * The click's look whether the release can be installed waits here, for as
   * long as the case wants. The user sees nothing of it.
   *
   * @returns {Promise<number>} when they pressed Quit and update, in seconds
   */
  async function pressAndHold() {
    await chrome(
      `P.__look = null;
       P.__looked = false;
       ${way.holdLook}
       return true;`
    );
    const at = seconds();
    await press();
    await h.until(() => chrome(`return !!P.__look;`), 15000);
    assertClick(click(), at);
    return at;
  }
  /** The look goes on and has its answer. From here, a click that isn't over would ask for its quit within moments. */
  async function letGo() {
    await chrome(`P.__look(); return true;`);
    await h.until(() => chrome(`return P.__looked;`), 15000);
    await sleep(500);
  }
  /** How the release is on offer, and whether a click still counts. */
  const shown = () => chrome(`return { shown: P.state().shown, quitting: P.quitting };`);

  /** A second window of Zen, behind the first. */
  const openSecond = () =>
    chrome(
      `const w = (P.__second = first.OpenBrowserWindow());
       await new Promise(r => w.addEventListener("load", r, { once: true }));
       await w.delayedStartupPromise;
       await w.gZenWorkspaces.promiseInitialized;
       await until(() => !!row(w), 30000);
       // Once the menu has been open, its row takes a press without it, too.
       if (arg === "at once") {
         for (const each of [first, w]) await inMenu(each, () => {});
         await inFront(first);
         return true;
       }
       // For what Zen still does in a new window by then.
       await sleep(300);
       for (const each of [w, first]) {
         await inFront(each);
         await inMenu(each, () => {});
       }
       return true;`,
      RESTORED ? "at once" : ""
    );

  /**
   * The user's page in the Space on show, the only one whose pages a quit
   * asks, with TYPED typed there. Gecko lets a page ask only once the user has
   * used it. It gives the page's process a second (dom.beforeunload_timeout_ms)
   * to say whether the page asks; what it does when that runs out hasn't been
   * measured. Here the page has a minute, since a loaded server can take longer
   * than a second, until startAfresh().
   */
  const inPage = (code, arg = {}) =>
    chrome(`return ctx.content(P.__asks.linkedBrowser.browsingContext, "dev#evalContent", { privileged: true, code: arg.code, arg: arg.arg });`, { code, arg });
  const typed = () => inPage(`return document.querySelector("textarea").value;`);
  async function openPage() {
    await chrome(
      `Services.prefs.setIntPref("dom.beforeunload_timeout_ms", 60000);
       const tab = (P.__asks = first.gBrowser.addTab(arg, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }));
       const browser = tab.linkedBrowser;
       first.gBrowser.selectedTab = tab;
       await until(() => browser.currentURI.spec === arg && browser.hasBeforeUnload, 10000);
       return true;`,
      site.page
    );
    const used = await inPage(`document.notifyUserGestureActivation(); document.querySelector("textarea").value = arg; return document.hasBeenUserGestureActivated;`, TYPED);
    assert.equal(used, true, "the user has used the page");
    assert.equal(await typed(), TYPED);
  }
  /** The page is still open, with what the user typed. */
  async function assertPageStays() {
    assert.equal(await chrome(`return !!P.__asks?.isConnected && P.__asks.linkedBrowser.currentURI.spec === arg;`, site.page), true, "the page is still there");
    assert.equal(await typed(), TYPED, "with what the user typed");
  }

  /** The user's download from the test's server: how many bytes it has while it's in progress, else null. */
  const DOWNLOAD = `
    const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
    const list = await Downloads.getList(Downloads.ALL);
    const ours = (await list.getAll()).filter(d => d.source.url === arg);
  `;
  const downloading = () => h.chrome(`${DOWNLOAD} return ours.length === 1 && !ours[0].stopped ? ours[0].currentBytes : null;`, site.slow);
  /** Starts it as the user does, by opening its address in a tab. */
  const startDownload = async () => {
    await chrome(`first.gBrowser.addTab(arg, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); return true;`, site.slow);
    await h.until(async () => (await downloading()) > 0, 10000);
  };
  const endDownload = () =>
    h.chrome(
      `${DOWNLOAD}
       for (const d of ours) {
         await list.remove(d);
         await d.finalize(true);
       }
       return true;`,
      site.slow
    );

  /**
   * What Zen asks the user, once its buttons are there: "page" is a page's own
   * question, in its tab, "quit key" is "Quit Zen?", over the window, and
   * "downloads" the one about downloads at a quit, in a window of its own. That
   * window is modal, so the main window's timers stand still. Anything else is
   * told by its title, and so are two questions at once.
   */
  const QUESTIONS = `
    const words = new Localization(["toolkit/downloads/downloadUI.ftl", "branding/brand.ftl", "browser/tabbrowser.ftl"], true);
    const frames = dialogs => dialogs.map(d => d?._frame?.contentWindow).filter(Boolean);
    const inTab = frames(P.__asks?.isConnected ? first.gBrowser.getTabDialogBox(P.__asks.linkedBrowser)._contentDialogManager?._dialogs ?? [] : []);
    const overWindow = frames(browserWindows().map(w => w.gDialogBox?.dialog));
    const KINDS = {
      page: w => inTab.includes(w) && w.args.inPermitUnload === true,
      "quit key": w => overWindow.includes(w) && ["tabbrowser-confirm-close-tabs-with-key-title", "tabbrowser-confirm-close-warn-shortcut-title"].some(id => w.args.title === words.formatValueSync(id)),
      downloads: w => !inTab.includes(w) && !overWindow.includes(w) && w.args.title === words.formatValueSync("download-ui-confirm-quit-title", { downloadsCount: 1 }),
    };
    const questions = [...inTab, ...overWindow, ...Services.wm.getEnumerator(null)]
      .filter(w => w.document?.documentElement?.id === "commonDialogWindow" && w.args && w.document.querySelector("dialog")?.getButton("accept")?.label)
      .map(w => ({ dialog: w.document.querySelector("dialog"), title: w.args.title, kind: Object.keys(KINDS).find(kind => KINDS[kind](w)) ?? "other: " + w.args.title }));
  `;
  const asked = () => chrome(`${QUESTIONS} return questions.map(q => q.kind);`);
  /** Waits for the question, which has to be of this kind and the only one, but for those `beside` it. @returns {Promise<string>} its title */
  async function assertAsked(kind, beside = []) {
    await h.until(async () => (await asked()).length > beside.length, 15000);
    const up = await chrome(`${QUESTIONS} return questions.map(({ kind, title }) => ({ kind, title }));`);
    assert.deepEqual(up.map(q => q.kind), [kind, ...beside], "what Zen asks");
    return up[0].title;
  }
  /**
   * Answers the question that's up: "accept" is its first button, which lets
   * the quit go on, and "cancel" its second, which doesn't (a page's Stay, the
   * Cancel of the other two).
   *
   * @returns {Promise<string>} the question and the button, by their words
   */
  async function answer(kind, button, beside = []) {
    await assertAsked(kind, beside);
    return chrome(
      `${QUESTIONS}
       const pressed = questions[0].dialog.getButton(arg);
       // Once this has answered, since the quit may take Zen away.
       later(() => pressed.click(), 100);
       return JSON.stringify(questions[0].title) + ": " + JSON.stringify(pressed.label);`,
      button
    );
  }

  /**
   * With the question of the first click still up, the user presses Quit and
   * update again in every way there is: the popup's button and the app menu's
   * row, in this window and in the second one. Nothing may come of it: Zen
   * gets no other quit to do, the question stays, and so does the first
   * click's marker. The downloads question keeps input from the window it
   * belongs to, the first: that one can't come to the front, and the row there
   * gets its press without its menu.
   */
  async function pressAgain(kind) {
    const ignored = () => h.instanceLog(/a click on Quit and update is under way already/).length;
    const already = ignored();
    const before = { quits: quits(), click: click() };
    // Another quit would be asked for as long after its press as the first one was.
    const enough = 300 + 3 * took();
    const pressed = await chrome(
      `const pressed = [];
       for (const [name, w] of [["first", first], ["second", P.__second]]) {
         const blocked = arg === "downloads" && w === first;
         if (!blocked) await inFront(w);
         AMN.callMainAction(w, offered(), true);
         pressed.push(name + " window: popup");
         await sleep(100);
         if (blocked) row(w).doCommand();
         else await inMenu(w, () => row(w).click());
         pressed.push(name + " window: row");
         await sleep(100);
       }
       return pressed;`,
      kind
    );
    await sleep(enough);
    assert.equal(running(), true, "Zen runs on");
    assert.deepEqual(await asked(), [kind], "the question is still up, and the only one");
    assert.deepEqual({ quits: quits(), click: click() }, before, "no other quit, and the first click still counts");
    assert.equal(ignored() - already, pressed.length, "each press reached the prompt, which did nothing");
    return pressed.join(", ");
  }

  /** Cancels whatever a step that failed left asked. While the downloads question's window is up, the main window's timers stand still, and so would the next step. */
  const cancelAll = () =>
    h.until(async () => {
      const left = await chrome(
        `${QUESTIONS}
         for (const { dialog } of questions) dialog.getButton("cancel").click();
         return questions.length;`
      );
      return left === 0;
    }, 10000);
  /**
   * After a test, whatever came of it: nothing is asked, the page and the
   * download are gone, Zen starts anew with one window and no tab of the
   * test's, and a page has its usual second to ask.
   *
   * A step that failed can leave Zen on its way out. Once its last window has
   * closed, there's none to clean up in, and every call fails until Zen is
   * gone. The test says so then, with that error, and the clean start follows.
   */
  async function startAfresh(t) {
    try {
      if (running()) {
        await cancelAll();
        await chrome(`if (P.__asks?.isConnected) first.gBrowser.removeTab(P.__asks, { skipPermitUnload: true }); return true;`);
        await endDownload();
      }
    } catch (e) {
      const why = await assertEnds().then(() => null, stays => stays.message);
      t.diagnostic(`the cleanup failed, ${why ? `and Zen's end wasn't seen (${why})` : "since Zen was on its way out, with no window left to clean up in"}: ${e.message}`);
      if (why) {
        throw e;
      }
    } finally {
      try {
        await h.restart();
      } finally {
        await h.chrome(
          `Services.prefs.clearUserPref("dom.beforeunload_timeout_ms");
           // Zen opens its windows again, whatever its setting says about tabs.
           for (const w of [...Services.wm.getEnumerator("navigator:browser")]) if (w !== win) w.close();
           return true;`
        );
      }
    }
  }

  /**
   * From now on quit() throws, once Gecko's own has done what it does, and what
   * it throws names the attempt by `label` and its number. A new start of Zen
   * ends it, and so does no label.
   */
  const quitThrows = label =>
    chrome(
      `const gecko = Services.startup;
       let attempts = 0;
       const startup = {
         quit(mode) {
           gecko.quit(mode);
           throw new Error("quit attempt " + arg + " " + ++attempts + " throws, attemptingQuit " + gecko.attemptingQuit);
         },
         get attemptingQuit() {
           return gecko.attemptingQuit;
         },
       };
       P.quitZen = w => UP.quitLikeAppMenu(w, arg ? startup : undefined);
       return true;`,
      label
    );
  /** The attempts that threw in this start of Zen: zenius logs the error it got, whatever it makes of it. */
  const thrown = () => h.instanceLog(/quit attempt /).map(line => line.match(/quit attempt (\S+ \d+) throws, (attemptingQuit \w+)/)?.slice(1).join(", "));

  /** Zen has ended. The release installs once for that, and Zen opens again after it only when that quit was the click's. */
  async function assertInstalls({ reopen }) {
    assert.deepEqual(await way.installs(), [{ version: way.version, reopen }], reopen ? "one install, and Zen opens again" : "one install, and Zen stays closed");
  }

  test(`${way.name}: Quit and update quits Zen by itself, and Zen's next start has the tab opened just before`, async t => {
    // Its last start of Zen brings a session back. The next test begins without one, as the others do.
    if (!RESTORED) {
      t.after(startAfresh);
    }
    const page = `${h.base}/api/text?update-quit`;
    await h.userSpace("update quit", page);
    await offer();

    assert.equal(running(), true, "zen-dev.sh sees Zen running before the click");
    const at = seconds();
    await press();
    await assertEnds();
    const left = click();
    assert.deepEqual(quits(), { asked: 1, went: 1 });
    reportTime(t);
    await assertInstalls({ reopen: true });

    // Whoever installs the release starts Zen again: here zen-dev.sh, with Zen's default restore.
    await h.restart({ "browser.startup.page": 3 });
    assertClick(left, at);
    assert.equal(await anyTabAt(page), true, "the tab came back");
  });

  /** The click, a question of this kind that no other press settles, and the answer that keeps Zen open: the click is forgotten. */
  async function cancelled(t, kind) {
    const at = seconds();
    await press();
    try {
      t.diagnostic(`Zen asks, in its ${kind} question: ${JSON.stringify(await assertAsked(kind))}`);
      assertClick(click(), at);
      reportTime(t);
      t.diagnostic(`pressed again, with nothing coming of it: ${await pressAgain(kind)}`);
      t.diagnostic(`answered ${await answer(kind, "cancel")}`);
    } catch (e) {
      // The next step goes on, and this failure is the one to report.
      await cancelAll().catch(() => {});
      throw e;
    }
    await assertForgotten();
  }
  /** The quit was called off: Zen runs on and asks nothing, no click is under way, and the release is still on offer. */
  async function assertForgotten() {
    await h.until(async () => (await asked()).length === 0);
    // It takes zenius a number of looks, and longer where this computer is busy.
    await h.until(() => !click(), 15000).catch(() => {});
    assert.equal(click(), null, "the click is forgotten");
    assert.equal(running(), true, "Zen runs on");
    assert.deepEqual(await shown(), { shown: "badge", quitting: false }, "the release stays on offer, for another click");
  }
  /** Then the user quits Zen themselves, and lets the quit go on when the same question comes. Zen was asked for `before` quits until then, and none of them went through. */
  async function ownQuit(t, kind, before) {
    await quitZen();
    t.diagnostic(`their own quit, answered ${await answer(kind, "accept")}`);
    await assertEnds();
    assert.equal(click(), null, "nothing tells whoever installs that this quit was the click");
    assert.deepEqual(quits(), { asked: before + 1, went: 1 }, `${before} quits that were called off, and the user's own`);
    await assertInstalls({ reopen: false });
  }
  /**
   * The user's own quit has a question of this kind up, and there was a click
   * at `at`: that question is the only one, Zen gets no other quit to do, and
   * the click still counts. `before` are the quits until their own.
   */
  async function assertClickWaits(kind, at, before = 0) {
    assert.equal(running(), true, "Zen runs on");
    assert.deepEqual(await asked(), [kind], "the question is still up, and the only one");
    assert.deepEqual(quits(), { asked: before + 1, went: 0 }, "the click asks for no quit of its own");
    assertClick(click(), at);
  }
  /** The user's own quit, whose question has been answered with a yes, is Zen's last one, and the click's. */
  async function assertClicksQuit(at, before = 0) {
    await assertEnds();
    assertClick(click(), at);
    assert.deepEqual(quits(), { asked: before + 1, went: 1 }, "the user's own quit alone");
    await assertInstalls({ reopen: true });
  }
  /** The look of a click that's over goes on and finds that the release could be installed. No quit comes of that, and no marker. */
  async function assertNothingMore(before) {
    await letGo();
    assert.equal(running(), true, "Zen runs on");
    assert.deepEqual(await asked(), []);
    assert.deepEqual(quits(), { asked: before, went: 0 }, "no quit comes of the click any more");
    assert.equal(click(), null);
  }
  /**
   * The user quits Zen themselves and a page asks. With that question up they
   * press Quit and update.
   *
   * @returns {Promise<number>} when they pressed it, in seconds
   */
  async function clickDuringOwnQuit(t) {
    await quitZen();
    t.diagnostic(`Zen asks about their own quit: ${JSON.stringify(await assertAsked("page"))}`);
    const at = seconds();
    await press();
    await h.until(() => click() !== null, 15000);
    // A quit of the click's own would come within its look.
    await sleep(2000);
    await assertClickWaits("page", at);
    return at;
  }
  /** From now on each of zenius's looks at the page that asks is counted. */
  const countLooks = () =>
    chrome(
      `const page = P.__asks.linkedBrowser;
       const { getInPermitUnload } = page;
       P.__looks = 0;
       page.getInPermitUnload = function (...args) {
         P.__looks++;
         return getInPermitUnload.apply(this, args);
       };
       return true;`
    );
  const looks = () => chrome(`return P.__looks;`);
  /**
   * From now on Zen's quit hears a page's answer late: once zenius has looked
   * `more` times after it. Until then nothing is asked any more, and there's no
   * quit yet, as when macOS's own loop has some events run first. Set before the
   * quit, since the call that asks the page is under way once the page asks.
   */
  const hearsLate = more =>
    chrome(
      `const page = P.__asks.linkedBrowser;
       const { permitUnload } = page;
       page.permitUnload = function (...args) {
         const answer = permitUnload.apply(this, args);
         const [from, end] = [P.__looks, Date.now() + 15000];
         // That loop asks again only after an event. Once the click is over, no look brings one.
         later(() => {}, 15100);
         Services.tm.spinEventLoopUntil("test: the quit hears the answer late", () => P.__looks - from >= arg || Date.now() > end);
         log("test: heard late: looks " + (P.__looks - from) + ", quitting " + Services.startup.attemptingQuit);
         return answer;
       };
       return true;`,
      more
    );

  test(`${way.name}: Zen asks about a download in progress and the user cancels the quit, so their own quit just after isn't taken for the click`, async t => {
    t.after(startAfresh);
    await offer();
    await openSecond();
    await startDownload();
    await cancelled(t, "downloads");
    const before = await downloading();
    assert.ok(before > 0, "the download is still in progress");
    await h.until(async () => (await downloading()) > before);
    t.diagnostic(`the download went on, from ${before} to ${await downloading()} bytes`);
    await ownQuit(t, "downloads", 1);
  });

  test(`${way.name}: a page asks and the user stays, so their own quit just after isn't taken for the click`, async t => {
    t.after(startAfresh);
    await offer();
    await openSecond();
    await openPage();

    await t.test("they stay, and quit() throws", async t => {
      await quitThrows("stay");
      try {
        await cancelled(t, "page");
        assert.deepEqual(thrown(), ["stay 1, attemptingQuit false"], "that very attempt threw");
        await assertPageStays();
      } finally {
        await quitThrows("");
      }
    });

    // The last before the user's own quit: a marker it left would be there then.
    await t.test("a later click asks again, and they stay", async t => {
      await cancelled(t, "page");
      assert.equal(thrown().length, 1, "nothing threw this time");
      await assertPageStays();
    });

    await t.test("then they quit Zen themselves, and leave the page", t => ownQuit(t, "page", 2));
  });

  test(`${way.name}: a page asks and the user leaves it: Zen quits once, however often they pressed, and the click's marker stays`, async t => {
    t.after(startAfresh);
    await offer();
    await openSecond();
    await openPage();
    const at = seconds();
    await press();
    await assertAsked("page");
    t.diagnostic(`pressed again, with nothing coming of it: ${await pressAgain("page")}`);
    t.diagnostic(`answered ${await answer("page", "accept")}`);
    await assertEnds();
    assert.deepEqual(thrown(), []);
    assertClick(click(), at);
    assert.deepEqual(quits(), { asked: 1, went: 1 });
    await assertInstalls({ reopen: true });
  });

  test(`${way.name}: the marker stays, too, when quit() throws as the user leaves the page`, async t => {
    t.after(startAfresh);
    await offer();
    await openPage();
    await quitThrows("leave");
    const at = seconds();
    await press();
    t.diagnostic(`answered ${await answer("page", "accept")}`);
    await assertEnds();
    assert.deepEqual(thrown(), ["leave 1, attemptingQuit true"], "what threw");
    assertClick(click(), at);
    await assertInstalls({ reopen: true });
  });

  test(`${way.name}: the user quits Zen themselves while the click's question is up: the click still counts`, async t => {
    t.after(startAfresh);
    await offer();
    await openPage();
    const at = seconds();
    await press();
    await assertAsked("page");
    await quitZen();
    await assertEnds();
    assertClick(click(), at);
    assert.deepEqual(quits(), { asked: 2, went: 1 }, "the click's quit and the user's own");
    await assertInstalls({ reopen: true });
  });

  test(`${way.name}: a page asks about the user's own quit and they press Quit and update: the page still gets its answer, and leaving it makes that quit the click's`, async t => {
    t.after(startAfresh);
    await offer();
    await openPage();
    const at = await clickDuringOwnQuit(t);
    t.diagnostic(`answered ${await answer("page", "accept")}`);
    await assertClicksQuit(at);
  });

  test(`${way.name}: they leave the page, and Zen's quit goes on only several looks later: it's still the click's`, async t => {
    t.after(startAfresh);
    await offer();
    await openPage();
    await countLooks();
    await hearsLate(5);
    const at = await clickDuringOwnQuit(t);
    t.diagnostic(`answered ${await answer("page", "accept")}`);
    await assertClicksQuit(at);
    assert.deepEqual(h.instanceLog(/test: heard late: /).map(line => line.split("heard late: ")[1]), ["looks 5, quitting false"], "what zenius had to see through");
  });

  test(`${way.name}: they leave the page with a dialog open in their other window: Zen quits once that's closed, and it's still the click's`, async t => {
    t.after(startAfresh);
    await offer();
    await openSecond();
    await openPage();
    await countLooks();
    const at = await clickDuringOwnQuit(t);
    const title = "a dialog of Zen's";
    const dialog = `other: ${title}`;
    // alert() waits for its end, on top of the quit's own wait for the page.
    await chrome(`later(() => Services.prompt.alert(P.__second, arg, "in their other window"), 0); return true;`, title);
    t.diagnostic(`answered ${await answer("page", "accept", [dialog])}`);
    await h.until(async () => (await asked()).length === 1, 15000);
    // More looks than end a click. They stop once it's over.
    const enough = (await looks()) + 15;
    await h.until(async () => (await looks()) >= enough, 15000).catch(() => {});
    await assertClickWaits(dialog, at);
    assert.ok((await looks()) >= enough, "zenius has looked that often");
    t.diagnostic(`answered ${await answer(dialog, "accept")}`);
    await assertClicksQuit(at);
  });

  test(`${way.name}: a page asks about the user's own quit, they press Quit and update, and stay: their next quit isn't taken for the click`, async t => {
    t.after(startAfresh);
    await offer();
    await openPage();
    await clickDuringOwnQuit(t);
    t.diagnostic(`answered ${await answer("page", "cancel")}`);
    await assertForgotten();
    await assertPageStays();
    await ownQuit(t, "page", 1);
  });

  // The user presses Quit and update and then quits Zen themselves, before the
  // click has looked whether the release can be installed.

  test(`${way.name}: they quit Zen while the click looks, and a page asks: the look's end asks for no other quit, and leaving the page makes that quit the click's`, async t => {
    t.after(startAfresh);
    await offer();
    await openPage();
    const at = await pressAndHold();
    await quitZen();
    await assertAsked("page");
    await letGo();
    await assertClickWaits("page", at);
    t.diagnostic(`answered ${await answer("page", "accept")}`);
    await assertClicksQuit(at);
  });

  test(`${way.name}: they stay on the page before the click has looked: no quit comes of it later, and their next one isn't taken for it`, async t => {
    t.after(startAfresh);
    await offer();
    await openPage();
    await pressAndHold();
    await quitZen();
    t.diagnostic(`answered ${await answer("page", "cancel")}`);
    await assertForgotten();
    await assertNothingMore(1);
    await assertPageStays();
    await ownQuit(t, "page", 1);
  });

  test(`${way.name}: they leave the page before the click has looked: that quit is the click's`, async t => {
    t.after(startAfresh);
    await offer();
    await openPage();
    const at = await pressAndHold();
    await quitZen();
    t.diagnostic(`answered ${await answer("page", "accept")}`);
    await assertClicksQuit(at);
  });

  test(`${way.name}: they press the quit key while the click looks: a no to "Quit Zen?" ends the click, and a yes makes that quit the click's`, async t => {
    t.after(startAfresh);
    await offer();
    await pressAndHold();
    await pressQuitKey();
    t.diagnostic(`answered ${await answer("quit key", "cancel")}`);
    await assertForgotten();
    await assertNothingMore(1);

    const at = await pressAndHold();
    await pressQuitKey();
    await assertAsked("quit key");
    await letGo();
    await assertClickWaits("quit key", at, 1);
    t.diagnostic(`answered ${await answer("quit key", "accept")}`);
    await assertClicksQuit(at, 1);
  });

  test(`${way.name}: they quit Zen while the click looks, and it asks about a download: no second question comes, a no ends the click, and a yes makes that quit the click's`, async t => {
    t.after(startAfresh);
    await offer();
    await startDownload();
    let at = await pressAndHold();
    await quitZen();
    await assertAsked("downloads");
    await letGo();
    await assertClickWaits("downloads", at);
    t.diagnostic(`answered ${await answer("downloads", "cancel")}`);
    await assertForgotten();
    assert.deepEqual(quits(), { asked: 1, went: 0 });
    assert.ok((await downloading()) > 0, "the download is still in progress");

    at = await pressAndHold();
    await quitZen();
    t.diagnostic(`answered ${await answer("downloads", "accept")}`);
    await assertClicksQuit(at, 1);
  });

  /**
   * Zen starts again by itself, as about:profiles has it do and as it does for
   * an update of its own, and `assertOver` says what holds after that quit.
   * Then the test talks to the new one. Where Zen can't come back by itself,
   * the quit is all there is to see, and zen-dev.sh starts Zen for what
   * follows. That moves the old one's log, so `assertOver` comes first.
   */
  async function zenRestarts(t, assertOver) {
    await chrome(
      `P.__before = true;
       later(() => {
         watchQuits();
         const no = Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool);
         Services.obs.notifyObservers(no, "quit-application-requested", "restart");
         if (!no.data) Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit | Ci.nsIAppStartup.eRestart);
       }, 200);
       return true;`
    );
    h.restarted = true;
    if (!COMES_BACK) {
      await assertEnds();
      await assertOver();
      t.diagnostic("not seen here: that Zen comes back by itself, which takes a GUI session on a Mac. This test started it");
      await h.restart();
      return;
    }
    await h.until(async () => {
      try {
        h.client.close();
        h.client = await connect(h.instance, { callTimeout: 30000 });
        return !(await chrome(`return !!P.__before;`));
      } catch {
        // Neither the old one nor the new one is there.
        await sleep(200);
        return false;
      }
    }, 90000);
    await assertOver();
  }

  test(`${way.name}: Zen restarts while the click looks: that's nobody's quit for good, so the click is forgotten`, async t => {
    t.after(startAfresh);
    await offer();
    await pressAndHold();
    await zenRestarts(t, async () => {
      assert.equal(click(), null, "the click is forgotten");
      assert.match(h.instanceLog(/the click for zenius \S+ is over: /).at(-1) ?? "", /: Zen was asked to start again$/);
      await way.afterRestart?.();
    });
    assert.equal(running(), true, "Zen runs again");
  });

  return {
    answer,
    assertAsked,
    assertClicksQuit,
    assertClickWaits,
    assertEnds,
    chrome,
    letGo,
    offer,
    openPage,
    press,
    pressAndHold,
    quitZen,
    startAfresh,
    startDownload,
    zenRestarts,
  };
}
