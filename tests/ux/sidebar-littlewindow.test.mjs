// zenius's agent sidebar (docs/agent-sidebar.md, "Little windows"), headless:
// Zen 1.25's little window, a small window for opening a link or an address
// quickly, never shows the panel. It did before, whenever the window it
// opened from showed it: a new window copies its opener's sidebar state
// (SidebarController.startDelayedLoad), or, opened from none, the state the
// last window to close left, and to the sidebar a little window was a
// browser window like any other. Now every way in does nothing there,
// the user's call, as Zen's own sidebar commands do nothing there (and from
// Zen 1.27 the browser keeps no sidebar state in a little window, a
// single-tab window to it, so there's none to copy or check there); the
// window it came from keeps its panel as it was; its tab, moved into a
// regular window, has the panel there as any tab does; and a remote task's
// arrival card, which a little window doesn't show, shows in the window
// behind it while the little window is in front. Each test opens its
// little windows as Zen does (ZenLittleWindow.open) and closes every window
// it opens. On a Zen with no little window (1.24.3b, which a release's
// candidate check runs) they skip. The shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { iso } from "./lib.mjs";
import { chrome, h, run, startSidebar, stopSidebar, useMock, www } from "./sidebar-lib.mjs";

/** Why this Zen skips the tests: null where it has little windows. */
let noLittleWindow = null;

before(async () => {
  await startSidebar();
  // The '>' row needs an agent to ask, and a chat an agent to answer.
  await useMock();
  noLittleWindow = await chrome(`
    try {
      ChromeUtils.importESModule("resource:///modules/zen/littlewindow/ZenLittleWindow.sys.mjs");
      return null;
    } catch {
      return "Zen " + Services.appinfo.version + " has no little window (no ZenLittleWindow module)";
    }
  `);
});

after(async () => {
  await stopSidebar();
});

const PAGE = "Gecko's sandboxes, explained";

// Chrome helpers. Every window a test opens goes in `opened`, and the test's
// finally closes them (closeAll).
const LITTLE = `
  const PANEL = "viewAgentSidebar";
  const { ZenLittleWindow } = ChromeUtils.importESModule("resource:///modules/zen/littlewindow/ZenLittleWindow.sys.mjs");
  const A = win.ucAgentSidebar.AgentService;
  const opened = [];
  /** AgentService's listeners: for tasks (the arrival card's), and for chats a purge took. */
  const listeners = () => ({ tasks: A.taskListeners.size, chats: A.chatListeners?.size ?? 0 });
  /** Whether \`w\` shows the panel, by the browser's word and by its box. */
  const panelIn = w => ({
    open: !!(w.SidebarController.isOpen && w.SidebarController.currentID === PANEL),
    box: !w.document.getElementById("sidebar-box").hidden,
  });
  /** What a window has of the sidebar's start. */
  const startIn = w => ({
    start: w.zeniusSidebarStart ? { error: w.zeniusSidebarStart.error } : null,
    glue: "ucAgentSidebar" in w,
    key: !!w.document.getElementById("key_agentSidebarToggle"),
    command: !!w.document.getElementById("cmd_agentSidebarToggle"),
    panel: w.SidebarController.sidebars.has(PANEL) ? { visible: w.SidebarController.sidebars.get(PANEL).visible ?? true } : null,
  });
  /**
   * The panel and its state as the browser keeps them for the window: what a
   * new window copies. Null where it keeps none.
   */
  const stateIn = w => {
    const state = w.SidebarController.getUIState();
    return state ? { command: state.command, panelOpen: state.panelOpen } : null;
  };
  /**
   * Whether the browser keeps a sidebar state in \`w\` at all: not in what the
   * sidebar takes for a single-tab window, which from Zen 1.27 a little
   * window is (SidebarController.inSingleTabWindow).
   */
  const keepsState = w => !w.SidebarController.inSingleTabWindow;
  /**
   * A little window from \`opener\` as Zen opens one, on \`url\`, or, with
   * none, as its address bar alone: once its sidebar has started, the
   * sidebar state it copies is in place, and the sidebar's second pass over
   * the keys is done.
   */
  const openLittle = async (opener, url) => {
    const w = ZenLittleWindow.open({ openerWindow: opener, url });
    if (!w) {
      throw new Error("ZenLittleWindow.open opened no window");
    }
    opened.push(w);
    await S.until(() => w.gBrowser && w.document.readyState === "complete" && w.zeniusSidebarStart, 20000);
    await w.delayedStartupPromise;
    await w.SidebarController.promiseInitialized;
    await S.sleep(1500);
    return w;
  };
  /** Closes every window the test opened; resolves once each has unloaded. */
  const closeAll = async () => {
    for (const w of opened.splice(0)) {
      if (w.closed) {
        continue;
      }
      const unloaded = new Promise(r => w.addEventListener("unload", () => r(true), { once: true }));
      w.close();
      await Promise.race([unloaded, S.sleep(10000)]);
    }
  };
  /** The sidebar's key as Gecko compares keys: modifiers, accel as this system's, and the key. */
  const ACCEL = Services.appinfo.OS === "Darwin" ? "meta" : "control";
  const combo = k =>
    (k.getAttribute("modifiers") || "").split(/[,\\s]+/).filter(Boolean).map(m => (m === "accel" ? ACCEL : m)).sort().join(",") +
    "+" + (k.getAttribute("key") || k.getAttribute("keycode") || "").toUpperCase();
  /** Zen's own keys on the sidebar's (Search tabs, and Add-ons off the Mac), and whether each is off. */
  const zenKeysIn = w => {
    const ours = combo(w.document.getElementById("key_agentSidebarToggle"));
    return [...w.document.querySelectorAll("key")]
      .filter(k => k.id !== "key_agentSidebarToggle" && combo(k) === ours)
      .map(k => ({ id: k.id, command: k.getAttribute("command"), off: k.getAttribute("disabled") === "true" }))
      .sort((a, b) => a.id.localeCompare(b.id));
  };
  /** A key as the user presses it, modifiers held (nsITextInputProcessor): shortcuts go through the window's keys. */
  const press = (w, ch, ...mods) => {
    const tip = Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
    if (!tip.beginInputTransactionForTests(w)) {
      throw new Error("no input transaction");
    }
    const KEY = { Shift: ["ShiftLeft", 16], Control: ["ControlLeft", 17], Meta: ["MetaLeft", 224] };
    const keyOf = key => new w.KeyboardEvent("", { key, code: KEY[key][0], keyCode: KEY[key][1] });
    const letter = new w.KeyboardEvent("", { key: ch, code: "Key" + ch.toUpperCase(), keyCode: ch.toUpperCase().charCodeAt(0) });
    for (const mod of mods) {
      tip.keydown(keyOf(mod));
    }
    try {
      tip.keydown(letter);
      tip.keyup(letter);
    } finally {
      for (const mod of [...mods].reverse()) {
        tip.keyup(keyOf(mod));
      }
    }
  };
  /**
   * \`value\` typed into \`w\`'s address bar, and its rows once the query has
   * ended: whether one is the sidebar's '>' row. As typed: gURLBar.search()
   * would take '>' for Firefox's Actions token. A box that dropped the
   * first text typed into it gets it once more (sidebar-status.test.mjs).
   */
  const typeIn = async (w, value) => {
    const bar = w.gURLBar;
    for (let attempt = 1; ; attempt++) {
      bar.view.close();
      bar.focus();
      bar.value = value;
      bar.inputField.setSelectionRange(value.length, value.length);
      bar.inputField.dispatchEvent(new w.InputEvent("input", { bubbles: true, inputType: "insertText", data: value.slice(-1) }));
      await S.until(() => (bar.view.isOpen && bar.view.visibleResults.length) || bar.value !== value, 5000, { soft: true });
      await bar.lastQueryContextPromise;
      if (bar.value === value && bar.view.isOpen && bar.view.visibleResults.length) {
        break;
      }
      if (attempt === 2) {
        throw new Error("no rows for " + JSON.stringify(value) + " in " + (w === win ? "the regular window" : "the little window"));
      }
    }
    const rows = [...bar.view.panel.querySelectorAll(".urlbarView-row")].filter(r => !r.hidden);
    const res = {
      rows: bar.view.visibleResults.length,
      ours: bar.view.visibleResults.filter(r => r.providerName.startsWith("ZeniusAskAgent")).length,
      dynamic: rows.filter(r => r.getAttribute("dynamicType") === "zeniusAskAgent").length,
    };
    bar.view.close();
    bar.handleRevert?.();
    return res;
  };
`;

/**
 * The little window's own sidebar state as the tests expect it: a copy that
 * names the panel, open, where Zen keeps a sidebar state in a little window
 * (Zen 1.25), and none where it keeps none (Zen 1.27 on, to which a little
 * window is a single-tab window). It checks first that this Zen does the one
 * or the other as its version says, so a check that has nothing to look at
 * says so.
 */
function littleState(out, all) {
  // parseInt: a version such as 1.28b has no patch number.
  const [major, minor] = out.zen.split(".").map(n => parseInt(n, 10));
  assert.equal(out.keepsState, major === 1 && minor < 27, `Zen ${out.zen} ${out.keepsState ? "keeps" : "keeps no"} sidebar state in a little window: ${all}`);
  if (!out.keepsState) {
    console.log(`# Zen ${out.zen} keeps no sidebar state in a little window: there is none to check there`);
  }
  return out.keepsState ? { command: "viewAgentSidebar", panelOpen: true } : null;
}

test("a little window opened from a window with the panel open shows no panel, though it copies that window's sidebar state where Zen keeps one there; nothing brings it up there: ⌘⇧A (its command, and the real keys, with Zen's own keys on them still off), Ctrl+Alt+Z's toggle, another window's show and openChat, the address bar's '>' (no row) or startWorkChat (no sidebar there); it gets no window.ucAgentSidebar and no AgentService listener, and doctor counts its start; the regular window's panel stays as it was", async t => {
  if (noLittleWindow) {
    t.skip(noLittleWindow);
    return;
  }
  const out = await chrome(
    `${LITTLE}
    const R = win;
    const res = {};
    await S.openPanel();
    const kept = { panel: R.ucAgentSidebar.panel, mode: R.ucAgentSidebar.mode, width: R.document.getElementById("sidebar-box").style.width };
    const base = listeners();
    const tasks = A.tasks.size;
    const { sidebarStatus } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/sidebarstatus.sys.mjs");
    const doctorBefore = await sidebarStatus();
    try {
      res.regularBefore = { ...panelIn(R), state: stateIn(R) };
      const lw = await openLittle(R, arg.url);
      res.little = lw.document.documentElement.hasAttribute("zen-little-window") && ZenLittleWindow.isLittleWindow(lw);
      res.keepsState = keepsState(lw);
      res.zen = Services.appinfo.version;
      await S.until(() => lw.gBrowser.selectedBrowser.currentURI.spec === arg.url, 15000);
      res.opened = { ...panelIn(lw), state: stateIn(lw), ...startIn(lw), listeners: { tasks: A.taskListeners.size - base.tasks, chats: (A.chatListeners?.size ?? 0) - base.chats } };
      const doctor = await sidebarStatus();
      res.doctor = { windows: doctor.windows - doctorBefore.windows, open: doctor.open - doctorBefore.open, failed: doctor.failed };

      // ⌘⇧A: the command it runs, as the Linux suite drives it from an
      // address bar, which takes the real keys first there; then the real
      // keys, with the page focused. Zen's own keys on the same keys stay
      // off, as in the regular window: neither of their commands runs.
      res.zenKeys = { little: zenKeysIn(lw), regular: zenKeysIn(R) };
      const runs = { ours: 0, zen: 0 };
      lw.document.getElementById("cmd_agentSidebarToggle").addEventListener("command", () => runs.ours++);
      for (const { command } of res.zenKeys.little) {
        lw.document.getElementById(command)?.addEventListener("command", () => runs.zen++);
      }
      lw.document.getElementById("cmd_agentSidebarToggle").doCommand();
      await S.sleep(500);
      res.command = { runs: runs.ours, ...panelIn(lw) };
      lw.focus();
      lw.gBrowser.selectedBrowser.focus();
      await S.sleep(300);
      press(lw, "A", ACCEL === "meta" ? "Meta" : "Control", "Shift");
      await S.sleep(500);
      res.keys = { runs: { ...runs }, ...panelIn(lw) };

      // Ctrl+Alt+Z runs SidebarController.toggle(), which shows the panel
      // the window's sidebar state names: here the copied state's, the
      // agent panel. And the agent panel by name.
      await lw.SidebarController.toggle();
      res.toggle = panelIn(lw);
      res.toggleByName = { result: await lw.SidebarController.toggle(PANEL), ...panelIn(lw) };

      // Another window's sidebar: its show, and its openChat for a chat
      // whose tab is here (the tab keeps the chat's id, as a restored tab
      // does): the other window's panel is open, so it would open this one's.
      res.show = { result: await lw.SidebarController.show(PANEL), ...panelIn(lw) };
      const tab = lw.gBrowser.selectedTab;
      const uid = "little-window-" + arg.run;
      SessionStore.setCustomTabValue(tab, "zenius-chat", uid);
      try {
        res.openChat = { result: await R.ucAgentSidebar.openChat(uid), ...panelIn(lw) };
      } finally {
        SessionStore.deleteCustomTabValue(tab, "zenius-chat");
      }

      // The address bar's '>': the regular window's has the row; the little
      // window's has none, and its own rows instead.
      res.urlbar = { regular: await typeIn(R, "> " + arg.ask), little: await typeIn(lw, "> " + arg.ask), ...panelIn(lw) };

      // AgentSidebar's startWorkChat, the '>' row's way in: no sidebar there.
      const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
      try {
        res.startWorkChat = "resolved to " + (await startWorkChat(lw, { text: arg.ask, source: "urlbar" }));
      } catch (e) {
        res.startWorkChat = e.message;
      }
      res.tasks = A.tasks.size - tasks;
      res.end = { ...panelIn(lw), state: stateIn(lw) };
      await closeAll();
      res.closed = { tasks: A.taskListeners.size - base.tasks, chats: (A.chatListeners?.size ?? 0) - base.chats };
      res.regularAfter = {
        ...panelIn(R),
        state: stateIn(R),
        samePanel: R.ucAgentSidebar.panel === kept.panel,
        mode: R.ucAgentSidebar.mode === kept.mode,
        width: R.document.getElementById("sidebar-box").style.width === kept.width,
      };
      return res;
    } finally {
      await closeAll();
      if (R.SidebarController.isOpen && R.SidebarController.currentID === PANEL) {
        R.SidebarController.hide();
      }
    }
  `,
    { url: `${www()}/article.html?little-${run}`, run, ask: `summarize this page ${run}` }
  );
  const all = JSON.stringify(out);
  const open = { open: true, box: true };
  const none = { open: false, box: false };
  const copied = littleState(out, all);
  assert.deepEqual(out.regularBefore, { ...open, state: { command: "viewAgentSidebar", panelOpen: true } }, `the regular window shows the panel: ${all}`);
  assert.equal(out.little, true, `Zen opened a little window: ${all}`);
  assert.deepEqual(
    out.opened,
    {
      ...none,
      state: copied,
      start: { error: null },
      glue: false,
      key: true,
      command: true,
      panel: { visible: false },
      listeners: { tasks: 0, chats: 0 },
    },
    `the little window shows no panel, and copied the state that shows it where Zen keeps one: its sidebar started with the panel registered hidden and the key, and nothing else: ${all}`
  );
  assert.deepEqual(out.doctor, { windows: 1, open: 1, failed: 0 }, `doctor counts the little window's start: ${all}`);
  assert.ok(out.zenKeys.little.length > 0, `Zen has keys of its own on the sidebar's: ${all}`);
  assert.deepEqual(out.zenKeys.little, out.zenKeys.regular, `the same of Zen's keys are off in both windows: ${all}`);
  assert.ok(
    out.zenKeys.little.every(k => k.off),
    `Zen's own keys on the sidebar's are off in the little window: ${all}`
  );
  assert.deepEqual(out.command, { runs: 1, ...none }, `⌘⇧A's command ran and did nothing: ${all}`);
  assert.deepEqual(out.keys, { runs: { ours: 2, zen: 0 }, ...none }, `the real keys ran the sidebar's command, not Zen's, and nothing showed: ${all}`);
  assert.deepEqual(out.toggle, none, `Ctrl+Alt+Z's toggle showed nothing: ${all}`);
  assert.deepEqual(out.toggleByName, { result: false, ...none }, `nor the toggle by the panel's name: ${all}`);
  assert.deepEqual(out.show, { result: false, ...none }, `another window's show is refused: ${all}`);
  assert.deepEqual(out.openChat, { result: true, ...none }, `another window's openChat selects the chat's tab here, but its panel stays closed: ${all}`);
  assert.deepEqual(out.urlbar.regular.ours, 1, `the regular window's address bar has the '>' row: ${all}`);
  assert.deepEqual(out.urlbar.regular.dynamic, 1, `as the sidebar's dynamic row: ${all}`);
  assert.ok(out.urlbar.little.rows > 0, `the little window's address bar has its own rows: ${all}`);
  assert.deepEqual({ ours: out.urlbar.little.ours, dynamic: out.urlbar.little.dynamic }, { ours: 0, dynamic: 0 }, `and no '>' row: ${all}`);
  assert.equal(out.startWorkChat, "This window has no agent sidebar", `startWorkChat finds no sidebar in the little window: ${all}`);
  assert.equal(out.tasks, 0, `no task was made: ${all}`);
  assert.deepEqual(out.end, { ...none, state: copied }, `the little window still shows no panel, and keeps the state it copied, if any: ${all}`);
  assert.deepEqual(out.closed, { tasks: 0, chats: 0 }, `closed, nothing of it is left in AgentService: ${all}`);
  assert.deepEqual(
    out.regularAfter,
    { ...open, state: { command: "viewAgentSidebar", panelOpen: true }, samePanel: true, mode: true, width: true },
    `the regular window's panel is as it was: the same panel, mode and width: ${all}`
  );
});

test("a little window that is only its address bar, opened from a window with the panel open, shows no panel either", async t => {
  if (noLittleWindow) {
    t.skip(noLittleWindow);
    return;
  }
  const out = await chrome(`${LITTLE}
    const R = win;
    const res = {};
    await S.openPanel();
    // A little window with no page closes as its address bar loses the
    // focus, unless popups stay up when they lose it.
    const AUTOHIDE = "ui.popup.disable_autohide";
    const had = Services.prefs.prefHasUserValue(AUTOHIDE) ? Services.prefs.getBoolPref(AUTOHIDE) : null;
    Services.prefs.setBoolPref(AUTOHIDE, true);
    try {
      const lw = await openLittle(R);
      res.urlbarOnly = lw.document.documentElement.hasAttribute("zen-little-window-urlbar-only");
      res.keepsState = keepsState(lw);
      res.zen = Services.appinfo.version;
      res.opened = { ...panelIn(lw), state: stateIn(lw), glue: "ucAgentSidebar" in lw };
      lw.document.getElementById("cmd_agentSidebarToggle").doCommand();
      await S.sleep(500);
      res.command = { ...panelIn(lw), closed: lw.closed };
      res.regular = panelIn(R);
      return res;
    } finally {
      await closeAll();
      if (had === null) {
        Services.prefs.clearUserPref(AUTOHIDE);
      } else {
        Services.prefs.setBoolPref(AUTOHIDE, had);
      }
      if (R.SidebarController.isOpen && R.SidebarController.currentID === PANEL) {
        R.SidebarController.hide();
      }
    }
  `);
  const all = JSON.stringify(out);
  const none = { open: false, box: false };
  assert.equal(out.urlbarOnly, true, `the little window is only its address bar: ${all}`);
  assert.deepEqual(out.opened, { ...none, state: littleState(out, all), glue: false }, `it shows no panel, and copied the state that shows it where Zen keeps one: ${all}`);
  assert.deepEqual(out.command, { ...none, closed: false }, `⌘⇧A's command does nothing there, and doesn't close it either: ${all}`);
  assert.deepEqual(out.regular, { open: true, box: true }, `the regular window's panel stays open: ${all}`);
});

test("a little window opened from no window (as a link from another app opens one when no browser window is open) shows no panel, though, where Zen keeps a sidebar state there, it takes the one the last window to close left with the panel open", async t => {
  if (noLittleWindow) {
    t.skip(noLittleWindow);
    return;
  }
  const out = await chrome(
    `${LITTLE}
    const R = win;
    const res = {};
    await S.openPanel();
    // What the last browser window to close leaves for the next one opened
    // from none (SidebarController.uninit, SidebarManager's backup state):
    // here the regular window's state, with its panel open.
    const BACKUP = "sidebar.backupState";
    const had = Services.prefs.prefHasUserValue(BACKUP) ? Services.prefs.getStringPref(BACKUP) : null;
    Services.prefs.setStringPref(BACKUP, JSON.stringify(R.SidebarController.getUIState()));
    try {
      const { command, panelOpen } = JSON.parse(Services.prefs.getStringPref(BACKUP));
      res.backup = { command, panelOpen };
      const lw = await openLittle(null, arg.url);
      res.opener = lw.opener ? (lw.opener === R ? "the regular window" : "another window") : null;
      res.keepsState = keepsState(lw);
      res.zen = Services.appinfo.version;
      res.opened = { ...panelIn(lw), state: stateIn(lw), glue: "ucAgentSidebar" in lw, panel: startIn(lw).panel };
      await lw.SidebarController.toggle();
      res.toggle = panelIn(lw);
      res.regular = panelIn(R);
      return res;
    } finally {
      await closeAll();
      if (had === null) {
        Services.prefs.clearUserPref(BACKUP);
      } else {
        Services.prefs.setStringPref(BACKUP, had);
      }
      if (R.SidebarController.isOpen && R.SidebarController.currentID === PANEL) {
        R.SidebarController.hide();
      }
    }
  `,
    { url: `${www()}/article.html?no-opener-${run}` }
  );
  const all = JSON.stringify(out);
  const none = { open: false, box: false };
  assert.deepEqual(out.backup, { command: "viewAgentSidebar", panelOpen: true }, `the state left names the panel, open: ${all}`);
  assert.equal(out.opener, null, `the little window has no opener: ${all}`);
  assert.deepEqual(
    out.opened,
    { ...none, state: littleState(out, all), glue: false, panel: { visible: false } },
    `it shows no panel, and took the state that shows it where Zen keeps one: ${all}`
  );
  assert.deepEqual(out.toggle, none, `Ctrl+Alt+Z's toggle shows nothing there: ${all}`);
  assert.deepEqual(out.regular, { open: true, box: true }, `the regular window's panel stays open: ${all}`);
});

test("a little window's tab, moved into a regular window (Zen's open in a Space), shows there as any tab does, and the panel works there: it shows that tab's chat, a question there gets its answer, and ⌘⇧A closes and opens it", async t => {
  if (noLittleWindow) {
    t.skip(noLittleWindow);
    return;
  }
  const out = await chrome(
    `${LITTLE}
    const R = win;
    const res = {};
    await S.openPanel();
    R.ucAgentSidebar.setMode("chat");
    let tab = null;
    try {
      const lw = await openLittle(R, arg.url);
      await S.until(() => lw.gBrowser.selectedBrowser.currentURI.spec === arg.url && !lw.gBrowser.selectedTab.hasAttribute("busy"), 15000);
      res.little = panelIn(lw);
      const target = await ZenLittleWindow.openInSpace(lw);
      await S.until(() => lw.closed, 10000);
      res.target = target === R ? "the regular window" : String(target);
      tab = R.gBrowser.selectedTab;
      res.tab = { url: tab.linkedBrowser.currentURI.spec === arg.url, listed: R.gBrowser.tabs.includes(tab) };
      // The panel, open in Chat, shows the moved tab's chat: its header names the tab's page.
      await S.until(() => V.$("title")?.textContent === arg.title, 10000);
      res.panel = { ...panelIn(R), title: V.$("title").textContent, conv: V.conv() === R.ucAgentSidebar.chatOfTab(tab) };
      V.send(arg.ask);
      const conv = V.conv();
      await S.until(() => !conv.busy && conv.messages.some(m => m.role === "assistant" && m.text), 30000);
      // Its bubble, which the panel may draw a frame after the answer.
      const bubble = await S.until(() => V.lastUser()?.textContent.includes(arg.ask), 5000, { soft: true });
      res.answered = { question: conv.messages.find(m => m.role === "user")?.text === arg.ask, answer: !!V.lastAnswer(), shown: !!bubble };
      // ⌘⇧A, as its command: closes the panel, then opens it again on the tab's chat.
      const cmd = R.document.getElementById("cmd_agentSidebarToggle");
      cmd.doCommand();
      await S.until(() => !panelIn(R).open, 5000);
      res.closedByKey = panelIn(R);
      cmd.doCommand();
      await S.until(() => panelIn(R).open && R.ucAgentSidebar.panel, 10000);
      await S.until(() => V.$("title")?.textContent === arg.title, 10000);
      res.openedByKey = { ...panelIn(R), conv: V.conv() === conv };
      return res;
    } finally {
      await closeAll();
      if (tab && !tab.closing && tab.isConnected) {
        R.gBrowser.removeTab(tab, { animate: false });
      }
      if (R.SidebarController.isOpen && R.SidebarController.currentID === PANEL) {
        R.SidebarController.hide();
      }
    }
  `,
    { url: `${www()}/article.html?moved-${run}`, title: PAGE, ask: `what is this page about ${run}` }
  );
  const all = JSON.stringify(out);
  const open = { open: true, box: true };
  assert.deepEqual(out.little, { open: false, box: false }, `the little window showed no panel: ${all}`);
  assert.equal(out.target, "the regular window", `Zen moved the tab into the regular window: ${all}`);
  assert.deepEqual(out.tab, { url: true, listed: true }, `the moved tab is there, selected, on its page: ${all}`);
  assert.deepEqual(out.panel, { ...open, title: PAGE, conv: true }, `the panel there shows the moved tab's chat: ${all}`);
  assert.deepEqual(out.answered, { question: true, answer: true, shown: true }, `a question there gets its answer: ${all}`);
  assert.deepEqual(out.closedByKey, { open: false, box: false }, `⌘⇧A closes the panel: ${all}`);
  assert.deepEqual(out.openedByKey, { ...open, conv: true }, `and opens it again on the tab's chat: ${all}`);
});

test("a remote task that starts while a little window is in front has its arrival card in the regular window behind it, not in the little window, which stays in front; with the regular window in front, the card is there, as before", async t => {
  if (noLittleWindow) {
    t.skip(noLittleWindow);
    return;
  }
  const taskIds = [];
  // The card in each window, once the task has had its time to arrive: over
  // zenius's strip, the regular window's panel being closed.
  const ARRIVED = `${LITTLE}
    const R = win;
    const lw = win.__littleWindowTest;
    await S.until(() => R.document.getElementById("zenius-arrival"), 10000, { soft: true });
    await S.sleep(500);
    const card = R.document.getElementById("zenius-arrival");
    const front = Services.wm.getMostRecentWindow("navigator:browser");
    const res = {
      regular: card?.querySelector(".zenius-arrival-text")?.textContent ?? null,
      little: !!lw.document.getElementById("zenius-arrival") || !!lw.SidebarController.isOpen,
      front: front === R ? "regular" : front === lw ? "little" : "another window",
    };
    card?.querySelector('button[aria-label="Dismiss"]')?.click();
    return res;
  `;
  /** Puts the little window ("little") or the regular one in front. */
  const toFront = which =>
    chrome(
      `
      const w = arg.which === "little" ? win.__littleWindowTest : win;
      w.focus();
      return !!(await S.until(() => Services.wm.getMostRecentWindow("navigator:browser") === w, 5000, { soft: true }));
    `,
      { which }
    );
  const start = async label => {
    const { taskId } = await h.call("sidebar.start", { text: "SCENARIO:weather", source: { address: "devbox/t5", label } });
    taskIds.push(taskId);
    return taskId;
  };
  try {
    await chrome(
      `${LITTLE}
      const R = win;
      if (R.SidebarController.isOpen) {
        R.SidebarController.hide();
      }
      await S.until(() => !R.SidebarController.isOpen);
      Services.prefs.setIntPref("uc.agent-sidebar.arrival-ms", 60000);
      win.__littleWindowTest = await openLittle(R, arg.url);
      return true;
    `,
      { url: `${www()}/article.html?arrival-${run}` }
    );
    const out = { littleInFront: await toFront("little") };
    const first = await start("little in front");
    out.behind = await chrome(ARRIVED);
    await h.call("sidebar.stop", { taskId: first });
    out.regularInFront = await toFront("regular");
    await start("regular in front");
    out.asBefore = await chrome(ARRIVED);
    const all = JSON.stringify(out);
    assert.equal(out.littleInFront, true, `the little window was in front: ${all}`);
    assert.deepEqual(
      out.behind,
      { regular: `Task from ${iso("little in front")} on ${iso("devbox/t5")}`, little: false, front: "little" },
      `the card showed in the regular window behind the little window, none in the little window, which stayed in front: ${all}`
    );
    assert.equal(out.regularInFront, true, `the regular window was in front: ${all}`);
    assert.deepEqual(
      out.asBefore,
      { regular: `Task from ${iso("regular in front")} on ${iso("devbox/t5")}`, little: false, front: "regular" },
      `with the regular window in front, the card showed there, as before: ${all}`
    );
  } finally {
    for (const taskId of taskIds) {
      await h.call("sidebar.stop", { taskId }).catch(() => {});
    }
    await chrome(
      `${LITTLE}
      for (const taskId of arg.taskIds) {
        const conv = A.tasks.get(taskId);
        if (!conv) continue;
        const rec = A.zenRecord(conv);
        if (rec) {
          try { A.zeniusUI()?.stopByUser(rec); } catch {}
          for (const tab of A.zenius().pages.tabsOf(rec)) win.gBrowser.removeTab(tab, { animate: false });
        }
        A.removeTask(conv);
      }
      for (const w of Services.wm.getEnumerator("navigator:browser")) {
        w.document.getElementById("zenius-arrival")?.querySelector('button[aria-label="Dismiss"]')?.click();
      }
      Services.prefs.clearUserPref("uc.agent-sidebar.arrival-ms");
      win.ucAgentSidebar.setMode("chat");
      // The little window, and any other this test opened before a failed
      // step could keep it.
      delete win.__littleWindowTest;
      for (const w of Services.wm.getEnumerator("navigator:browser")) {
        if (w !== win && w.document.documentElement.hasAttribute("zen-little-window")) {
          opened.push(w);
        }
      }
      await closeAll();
      return true;
    `,
      { taskIds }
    );
  }
});
