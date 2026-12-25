// zenius's agent sidebar (docs/agent-sidebar.md), headless: an IME's keys in
// the sidebar's boxes (the panel's box, the edit box, the agent's question,
// the directory's search, a task's name) and from an open address bar, and
// the sidebar with no agent. The shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ASK_STUB, chrome, dir, h, IME, lastLine, ownMock, PREF, run, startSidebar, STEER_PANEL, stopSidebar, turnsOf, useMock, www } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

// The user's IME in the panel, as nsITextInputProcessor drives one: trusted
// keys and composition events into the focused field. The Enter or Escape the
// IME takes reaches the page as a keydown during the composition, before the
// commit or the cancel, in one of two forms: marked as the IME's ("Process",
// keyCode 229, isComposing), as Gecko marks a key an IME consumes; or as the
// key itself with isComposing (arg.realKeys: the processor's
// KEY_DONT_MARK_KEYDOWN_AS_PROCESSED). Each test runs both, so the panel holds
// whichever a platform's IME sends. Modifiers are the processor's own: held
// with their keydown, let go with their keyup.
const IME_KEYS = [
  ["keys marked as the IME's", false],
  ["the keys themselves, composing", true],
];

for (const [keys, realKeys] of IME_KEYS) test(`IME (${keys}) in the panel's box: an Enter that commits a composition, or the steer key's Enter, only commits, with the agent idle or working: nothing is sent, queued or steered; Shift+Enter makes a new line; Escape in a composition cancels only it, the box keeping the focus; Enter with no composition still sends and queues`, async () => {
  const { file, log } = ownMock(`imebox${realKeys ? "-real" : ""}`);
  const out = await chrome(`${STEER_PANEL}${IME}
    const chat = await tabChat();
    const { conv } = chat;
    const box = $("input");
    const seen = {};
    try {
      box.focus();
      await S.until(() => focusedOn(box));
      // With the agent idle.
      compose("ni");
      commitWith("你");
      compose("hao");
      commitWith("好", ACCEL_KEY);
      seen.idle = { box: box.value, messages: conv.messages.length, focused: focusedOn(box) };
      pressKey("Enter", "Shift");
      seen.shift = { box: box.value, messages: conv.messages.length };
      compose("zai");
      cancelWithEscape();
      seen.escape = { box: box.value, focused: focusedOn(box), messages: conv.messages.length };
      // While the agent works.
      type("SLOW one");
      enter();
      await running(conv, "SLOW one");
      box.focus();
      await S.until(() => focusedOn(box));
      compose("zai");
      commitWith("再");
      compose("jian");
      commitWith("见", ACCEL_KEY);
      await S.sleep(300);
      seen.busy = { box: box.value, queue: conv.queue.length, rows: rows(), focused: focusedOn(box) };
      compose("ma");
      cancelWithEscape();
      seen.busyEscape = { box: box.value, focused: focusedOn(box), queue: conv.queue.length };
      // With no composition, Enter does what it says.
      pressKey("Enter");
      await S.until(() => conv.queue.length === 1);
      seen.queued = { rows: rows(), box: box.value };
      return seen;
    } finally {
      await closeTab(chat);
    }`, { file, id: `imebox${realKeys ? "-real" : ""}`, url: `${www()}/article.html?ime-box`, realKeys });
  assert.deepEqual(out.idle, { box: "你好", messages: 0, focused: true }, "the commits only put the words in the box");
  assert.deepEqual(out.shift, { box: "你好\n", messages: 0 }, "Shift+Enter: a new line");
  assert.deepEqual(out.escape, { box: "你好\n", focused: true, messages: 0 }, "Escape in a composition cancels only it");
  assert.deepEqual(out.busy, { box: "再见", queue: 0, rows: null, focused: true }, "while the agent works, the commits queue nothing");
  assert.deepEqual(out.busyEscape, { box: "再见", focused: true, queue: 0 });
  assert.deepEqual(out.queued, { rows: ["再见"], box: "" }, "Enter with no composition queues");
  // The test's own close stops the turn (session/cancel): leave that out.
  assert.deepEqual(turnsOf(log).filter(m => m.method !== "session/cancel").map(m => [m.method, lastLine(m)]), [["session/prompt", "SLOW one"]], "nothing steered; the one prompt is the turn's own");
  await useMock();
});

for (const [keys, realKeys] of IME_KEYS) test(`IME (${keys}) in the edit box: an Enter that commits a composition only commits, the edit staying open; Escape in a composition cancels only it, the editor keeping its words and the focus`, async () => {
  const { file, log } = ownMock(`imeedit${realKeys ? "-real" : ""}`);
  const out = await chrome(`${STEER_PANEL}${IME}
    const chat = await tabChat();
    const { conv } = chat;
    try {
      type("first");
      enter();
      await S.until(() => !conv.busy && conv.messages.some(m => m.role === "assistant"), 15000);
      const question = [...$("messages").querySelectorAll(".msg.user")].at(-1);
      question.querySelector(".actions .edit").click();
      const editor = await S.until(() => question.querySelector(".editor textarea"), 3000);
      await S.until(() => focusedOn(editor));
      compose("hao");
      commitWith("好");
      await S.sleep(300);
      const committed = { text: editor.value, open: question.classList.contains("editing"), messages: conv.messages.length, focused: focusedOn(editor) };
      compose("zai");
      cancelWithEscape();
      await S.sleep(300);
      const escaped = { text: editor.value, open: question.classList.contains("editing") && editor.isConnected, focused: focusedOn(editor) };
      return { committed, escaped };
    } finally {
      await closeTab(chat);
    }`, { file, id: `imeedit${realKeys ? "-real" : ""}`, url: `${www()}/article.html?ime-edit`, realKeys });
  assert.deepEqual(out.committed, { text: "first好", open: true, messages: 2, focused: true }, "the commit didn't send the edit");
  assert.deepEqual(out.escaped, { text: "first好", open: true, focused: true }, "Escape in a composition cancels only it: the editor stays open");
  assert.equal(turnsOf(log).filter(m => m.method === "session/prompt").length, 1, "one prompt: the question itself");
  await useMock();
});

for (const [keys, realKeys] of IME_KEYS) test(`IME (${keys}) on the agent's question: answering in words from the box, an Enter that commits a composition only commits, and Escape in a composition cancels only it; the card waits until Enter with no composition answers`, async () => {
  const { file } = ownMock(`imeask${realKeys ? "-real" : ""}`);
  const out = await chrome(`${STEER_PANEL}${ASK_STUB}${IME}
    const chat = await tabChat();
    const { conv } = chat;
    const box = $("input");
    try {
      type("HOLDTURN");
      enter();
      await running(conv, "HOLDTURN");
      ask(conv, [q("question_0", "Which station do you leave from?")]);
      await S.until(() => cardOf());
      box.focus();
      await S.until(() => focusedOn(box));
      compose("jing");
      commitWith("京都");
      compose("zhan");
      commitWith("站", ACCEL_KEY);
      await S.sleep(300);
      const committed = { box: box.value, answered: answered.length, said: said(cardOf()), focused: focusedOn(box) };
      compose("de");
      cancelWithEscape();
      const escaped = { box: box.value, answered: answered.length, focused: focusedOn(box) };
      pressKey("Enter");
      await S.until(() => said(cardOf()));
      return { committed, escaped, said: said(cardOf()), box: box.value };
    } finally {
      A.answerAsk = realAnswer;
      await closeTab(chat);
    }`, { file, id: `imeask${realKeys ? "-real" : ""}`, url: `${www()}/article.html?ime-ask`, realKeys });
  assert.deepEqual(out.committed, { box: "京都站", answered: 0, said: null, focused: true }, "the commits didn't answer");
  assert.deepEqual(out.escaped, { box: "京都站", answered: 0, focused: true }, "Escape in a composition cancels only it");
  assert.deepEqual(out.said, ["Which station do you leave from?", "→ 京都站"], "Enter with no composition answers");
  assert.equal(out.box, "");
  await useMock();
});

for (const [keys, realKeys] of IME_KEYS) test(`IME (${keys}) in the directory's search: an Enter that commits a composition only commits, opening no task though one matches; Escape in a composition cancels only it, the drawer staying open; Enter with no composition opens the task found`, async () => {
  await useMock();
  const out = await chrome(`${IME}
    await S.openPanel();
    const g = win.ucAgentSidebar;
    const A = g.AgentService;
    const conv = A.createTask();
    A.addTask(conv, "京都 day trip");
    const { drawer } = V;
    try {
      if (!g.directoryOpen) {
        g.toggleDirectory();
      }
      await S.until(() => g.directoryOpen && drawer() && !drawer().hidden);
      const input = drawer().querySelector(".asb-dir-search input");
      const row = () => V.row(conv.uid);
      input.focus();
      await S.until(() => focusedOn(input));
      compose("jing");
      commitWith("京都");
      await S.sleep(300);
      const committed = { search: input.value, open: g.directoryOpen, found: !!row(), focused: focusedOn(input) };
      compose("du");
      cancelWithEscape();
      await S.sleep(300);
      const escaped = { search: input.value, open: g.directoryOpen, focused: focusedOn(input) };
      input.value = "京都";
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
      await S.until(() => row());
      pressKey("Enter");
      await S.until(() => !g.directoryOpen, 5000);
      return { committed, escaped, closed: !g.directoryOpen };
    } finally {
      if (g.directoryOpen) {
        g.toggleDirectory();
      }
      A.removeTask(conv);
    }`, { realKeys });
  // With the keys themselves, Gecko's single-line input takes the commit twice
  // ("京都京都"), with the drawer's code out of the way or not: the words then
  // find nothing, so only the keys marked as the IME's can show the task kept.
  assert.match(out.committed.search, /^(京都)+$/);
  assert.deepEqual({ ...out.committed, search: undefined, found: realKeys || out.committed.found }, { search: undefined, open: true, found: true, focused: true }, "the commit opened no task");
  assert.deepEqual(out.escaped, { search: out.committed.search, open: true, focused: true }, "Escape in a composition cancels only it");
  assert.equal(out.closed, true, "Enter with no composition opens the task found, which closes the drawer");
});

// A task's name as the user renames it (the sidebar's rename): its field in
// the header takes the IME's keys as the boxes above do.
for (const [keys, realKeys] of IME_KEYS) test(`IME (${keys}) in a task's name as the user renames it: an Enter that commits a composition only commits, the field staying open; Escape in a composition cancels only it, the field keeping its words and the focus; Enter with no composition keeps the name`, async () => {
  const id = `imerename${realKeys ? "-real" : ""}`;
  const { file } = ownMock(id);
  // Short enough to be the task's name whole (AgentService.shortName).
  const question = `Rename ${id} ${run}`;
  const out = await chrome(`${STEER_PANEL}${IME}
    const chat = await tabChat();
    const field = () => $("title").querySelector("input");
    const header = () => $("title").textContent;
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    let conv = null;
    try {
      // A task of its own: '+ New task' can hand back a draft an earlier
      // test removed, with its name (the sidebar's Remove fix).
      const uid = await startWorkChat(win, { text: arg.question, source: "new" });
      conv = A.tasks.get(uid);
      await S.until(() => conv && !conv.busy && header() === arg.question, 15000);
      $("more").click();
      $("rename-task").click();
      await S.until(() => field() && focusedOn(field()), 3000);
      const start = { value: field().value, selected: field().selectionStart === 0 && field().selectionEnd === field().value.length };
      compose("lv");
      commitWith("旅");
      compose("xing");
      commitWith("行");
      await S.sleep(300);
      const committed = { open: !!field(), text: field()?.value ?? null, name: conv.userTitle ?? null, focused: !!field() && focusedOn(field()) };
      compose("ma");
      cancelWithEscape();
      await S.sleep(300);
      const escaped = { open: !!field(), text: field()?.value ?? null, name: conv.userTitle ?? null, focused: !!field() && focusedOn(field()) };
      pressKey("Enter");
      const kept = { open: !!field(), header: header(), name: conv.userTitle ?? null };
      return { start, committed, escaped, kept };
    } finally {
      field()?.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      if (conv) A.removeTask(conv);
      g.setMode("chat");
      await closeTab(chat);
    }`, { file, id, question, url: `${www()}/article.html?ime-rename`, realKeys });
  assert.deepEqual(out.start, { value: question, selected: true }, "the field holds the task's name, selected");
  assert.deepEqual(out.committed, { open: true, text: "旅行", name: null, focused: true }, "the commits only put the words in the field");
  assert.deepEqual(out.escaped, { open: true, text: "旅行", name: null, focused: true }, "Escape in a composition cancels only it: the field stays open");
  assert.deepEqual(out.kept, { open: false, header: "旅行", name: "旅行" }, "Enter with no composition keeps the name");
  await useMock();
});

// IME from an open address bar. With its results open, Zen's
// address bar gives the page the focus as it closes (UrlbarInputBase.mjs
// #closePopover). When our code put the cursor in our UI from there, that
// ran inside our focus(): Gecko kept the page's process as the one IME
// compositions go to, and the user's words went into the page's field, not
// our box. A real IME is routed the same way (IMEStateManager decides, below
// the widget). Keys go by the chrome focus either way, so a plain key
// reached the box all along. The routing doesn't depend on how the IME marks
// its keys, so one kind of keys is enough here.
const URLBAR_IME = `
  ${IME}
  const fm = Services.focus;
  const bar = win.gURLBar;
  const SC = win.SidebarController;
  const panelWasOpen = SC.isOpen && SC.currentID === "viewAgentSidebar";
  const letter = ch => new win.KeyboardEvent("", { key: ch, code: "Key" + ch.toUpperCase(), keyCode: ch.toUpperCase().charCodeAt(0) });
  // A key as the user presses it, modifiers held: shortcuts go through the window's keys.
  const press = (ch, ...mods) => {
    for (const mod of mods) {
      tip.keydown(keyOf(mod));
    }
    try {
      tip.keydown(letter(ch));
      tip.keyup(letter(ch));
    } finally {
      for (const mod of [...mods].reverse()) {
        tip.keyup(keyOf(mod));
      }
    }
  };
  // ⌘⇧A. On the Mac the real keys reach the sidebar's key from the address
  // bar. On Linux the address bar takes Ctrl+Shift+A first, so it never
  // gets there; the test runs the command the key runs instead, with the
  // address bar still focused. The Mac suite presses the real keys.
  const sidebarKey = () => {
    if (Services.appinfo.OS === "Darwin") {
      press("A", ACCEL_KEY, "Shift");
    } else {
      win.document.getElementById("cmd_agentSidebarToggle").doCommand();
    }
  };
  // The page, its field having the focus, as after the user typed in it.
  const openPage = async url => {
    const tab = await S.openTab(url);
    const title = () => tab.linkedBrowser.contentTitle ?? "";
    await S.until(() => title().startsWith("F["), 10000);
    tab.linkedBrowser.focus();
    await S.until(() => title().includes("focus"), 5000);
    // What reached its field: its value, and its compositions and input.
    const field = () => {
      const t = title();
      const end = t.indexOf("]");
      const events = t.slice(end + 1).trim().split(",").filter(e => e && e !== "focus" && e !== "blur");
      return { value: t.slice(2, end), events };
    };
    return { tab, field };
  };
  // The address bar with its results open: after ⌘T or ⌘L, a letter typed.
  const openAddressBar = async how => {
    press(how === "⌘T" ? "t" : "l", ACCEL_KEY);
    await S.until(() => bar.focused, 3000);
    press("z");
    await S.until(() => bar.view.isOpen && bar.matches(":popover-open"), 5000);
    return { open: bar.view.isOpen, popover: bar.matches(":popover-open"), focused: bar.focused };
  };
  const box = () => S.panelDoc()?.getElementById("input");
  const cursorInBox = async () => !!(await S.until(() => box() && fm.focusedElement === box(), 10000));
  // A plain key, then an IME's 你: where each goes.
  const typeBoth = async page => {
    const res = {};
    press("a");
    await S.sleep(300);
    res.key = { box: box()?.value ?? null, page: page.field() };
    compose("ni");
    commitWith("你");
    await S.sleep(300);
    res.ime = { box: box()?.value ?? null, page: page.field() };
    return res;
  };
  const click = el => {
    const r = el.getBoundingClientRect();
    const w = el.ownerDocument.defaultView;
    for (const type of ["mousedown", "mouseup"]) {
      w.synthesizeMouseEvent(type, r.x + r.width / 2, r.y + r.height / 2, { button: 0, buttons: type === "mousedown" ? 1 : 0, clickCount: 1 }, { isDOMEventSynthesized: false });
    }
  };
  const tidy = async page => {
    try {
      bar.view.close();
      bar.handleRevert?.();
    } catch {}
    if (page) {
      win.gBrowser.removeTab(page.tab, { animate: false });
    }
    if (!panelWasOpen && SC.isOpen) {
      SC.hide();
    }
    await S.sleep(100);
  };
`;

for (const how of ["⌘T", "⌘L"]) {
  for (const panelOpen of [false, true]) {
    const before = panelOpen ? "the panel open, with text newly selected on the page" : "the panel closed";
    test(`IME from an open address bar (after ${how}), ${before}: ⌘⇧A puts the cursor in the panel's box, and a plain key and an IME's 你 go into the box; the page's field, which had the focus, gets no composition and no input`, async () => {
      await useMock();
      const out = await chrome(
        `
        ${URLBAR_IME}
        let page = null;
        try {
          if (arg.panelOpen) {
            await S.openPanel();
          } else if (SC.isOpen) {
            SC.hide();
          }
          page = await openPage(arg.url);
          const res = { bar: await openAddressBar(arg.how) };
          sidebarKey();
          res.cursorInBox = await cursorInBox();
          res.selection = win.ucAgentSidebar.conversationFor(page.tab).draft?.selection ?? "";
          Object.assign(res, await typeBoth(page));
          return res;
        } finally {
          await tidy(page);
        }
      `,
        { url: `${www()}/ime/field.html${panelOpen ? "?select" : ""}`, how, panelOpen, realKeys: false }
      );
      const all = JSON.stringify(out);
      const field = panelOpen ? "Kyoto station" : "";
      assert.deepEqual(out.bar, { open: true, popover: true, focused: true }, `the address bar is open, its results showing: ${all}`);
      assert.equal(out.cursorInBox, true, `⌘⇧A puts the cursor in the panel's box: ${all}`);
      assert.equal(out.selection, field, `newly selected text goes to the composer: ${all}`);
      assert.deepEqual(out.key, { box: "a", page: { value: field, events: [] } }, `a plain key goes into the box: ${all}`);
      assert.deepEqual(out.ime, { box: "a你", page: { value: field, events: [] } }, `the IME's 你 goes into the box, and nothing into the page's field: ${all}`);
    });
  }
}

test("IME from an open address bar, the panel open and nothing newly selected: ⌘⇧A closes the panel as it always has, and the page, whose field has the focus again, takes a plain key and an IME's 你 (where the cursor visibly is)", async () => {
  await useMock();
  const out = await chrome(
    `
    ${URLBAR_IME}
    let page = null;
    try {
      await S.openPanel();
      page = await openPage(arg.url);
      const res = { bar: await openAddressBar("⌘L") };
      sidebarKey();
      await S.until(() => !SC.isOpen, 5000);
      res.panelOpen = SC.isOpen;
      res.pageFocused = fm.focusedElement === page.tab.linkedBrowser;
      press("a");
      compose("ni");
      commitWith("你");
      await S.sleep(300);
      res.page = page.field();
      return res;
    } finally {
      await tidy(page);
    }
  `,
    { url: `${www()}/ime/field.html`, realKeys: false }
  );
  const all = JSON.stringify(out);
  assert.deepEqual(out.bar, { open: true, popover: true, focused: true }, all);
  assert.deepEqual([out.panelOpen, out.pageFocused], [false, true], `the panel closes, and the page has the focus: ${all}`);
  assert.equal(out.page.value, "a你", `the page's field takes the words: ${all}`);
  assert.ok(out.page.events.includes("compositionend:你"), `as a composition: ${all}`);
});

test("IME from an open address bar, the cursor put in our UI by code: the panel's focus() (as All tasks gives it back) and All tasks' open (its search); in each, a plain key and an IME's 你 go there, and the page's field gets nothing", async () => {
  await useMock();
  const out = await chrome(
    `
    ${URLBAR_IME}
    const g = win.ucAgentSidebar;
    let page = null;
    const res = {};
    const search = () => win.document.querySelector("#zenius-sidebar-directory .asb-dir-search input");
    // All tasks keeps its search as it closes, and lists only what matches.
    const clearSearch = () => {
      search().value = "";
      search().dispatchEvent(new win.Event("input", { bubbles: true }));
    };
    try {
      const panel = await S.openPanel();
      page = await openPage(arg.url);
      res.focusBar = await openAddressBar("⌘L");
      panel.focus();
      res.focus = { cursorInBox: await cursorInBox(), ...(await typeBoth(page)) };
      await tidy(page);
      await S.openPanel();
      page = await openPage(arg.url);
      res.dirBar = await openAddressBar("⌘L");
      g.toggleDirectory();
      res.dirFocused = !!(await S.until(() => search() && fm.focusedElement === search(), 5000));
      clearSearch();
      press("a");
      compose("ni");
      commitWith("你");
      await S.sleep(300);
      res.dir = { search: search()?.value ?? null, page: page.field() };
      return res;
    } finally {
      if (search()) {
        clearSearch();
      }
      g.closeDirectory();
      await tidy(page);
    }
  `,
    { url: `${www()}/ime/field.html`, realKeys: false }
  );
  const all = JSON.stringify(out);
  const open = { open: true, popover: true, focused: true };
  assert.deepEqual(out.focusBar, open, all);
  assert.deepEqual(out.focus, { cursorInBox: true, key: { box: "a", page: { value: "", events: [] } }, ime: { box: "a你", page: { value: "", events: [] } } }, `the panel's focus(): ${all}`);
  assert.deepEqual(out.dirBar, open, all);
  assert.equal(out.dirFocused, true, `All tasks' search has the cursor: ${all}`);
  assert.deepEqual(out.dir, { search: "a你", page: { value: "", events: [] } }, `All tasks' search: ${all}`);
});

test("IME from an open address bar, the cases that were right already: a click into the panel's box, and the address bar's '>' row with no text (a new task, ready to type), each put the cursor in the box, and a plain key and an IME's 你 go there; the page's field gets nothing", async () => {
  await useMock();
  const out = await chrome(
    `
    ${URLBAR_IME}
    const A = win.ucAgentSidebar.AgentService;
    let page = null;
    let task = null;
    const res = {};
    try {
      // A click: its mousedown closes the address bar before the focus moves.
      await S.openPanel();
      page = await openPage(arg.url);
      res.clickBar = await openAddressBar("⌘L");
      click(box());
      res.click = { cursorInBox: await cursorInBox(), ...(await typeBoth(page)) };
      await tidy(page);
      page = null;
      // The '>' row: it closes the address bar before the sidebar takes the focus.
      if (SC.isOpen) {
        SC.hide();
      }
      page = await openPage(arg.url);
      res.rowBar = await openAddressBar("⌘L");
      bar.value = ">";
      bar.inputField.setSelectionRange(1, 1);
      bar.inputField.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "insertText", data: ">" }));
      await S.until(() => bar.view.isOpen && bar.view.selectedResult?.providerName === "ZeniusAskAgent", 5000);
      bar.handleCommand(new win.KeyboardEvent("keydown", { key: "Enter" }));
      const cursor = await cursorInBox();
      task = win.ucAgentSidebar.currentTask;
      res.row = { cursorInBox: cursor, ...(await typeBoth(page)) };
      return res;
    } finally {
      if (task) {
        A.removeTask(task);
      }
      win.ucAgentSidebar.setMode("chat");
      await tidy(page);
    }
  `,
    { url: `${www()}/ime/field.html`, realKeys: false }
  );
  const all = JSON.stringify(out);
  const clean = { cursorInBox: true, key: { box: "a", page: { value: "", events: [] } }, ime: { box: "a你", page: { value: "", events: [] } } };
  assert.deepEqual(out.clickBar, { open: true, popover: true, focused: true }, all);
  assert.deepEqual(out.click, clean, `a click into the box: ${all}`);
  assert.deepEqual(out.rowBar, { open: true, popover: true, focused: true }, all);
  assert.deepEqual(out.row, clean, `the '>' row: ${all}`);
});

test("with no agent, the sidebar starts cleanly and the address bar offers no 'Ask agent' row", async () => {
  const gone = join(dir, "no-config.json");
  try {
    for (const value of ["none", gone]) {
      await chrome(`Services.prefs.setStringPref(${JSON.stringify(PREF)}, ${JSON.stringify(value)}); await win.ucAgentSidebar.AgentService.loadConfig().catch(() => null); return true;`);
      const status = await h.call("ui.sidebarStatus", {});
      assert.equal(status.error, undefined, `${value}: no startup error`);
      assert.equal(status.loaded, true);
      const rows = await chrome(`
        const bar = win.gURLBar;
        bar.view.close();
        bar.focus();
        bar.value = "> plan a trip";
        bar.inputField.setSelectionRange(13, 13);
        bar.inputField.dispatchEvent(new win.InputEvent("input", { bubbles: true, inputType: "insertText", data: "p" }));
        await S.sleep(1500);
        const providers = bar.view.visibleResults.map(r => r.providerName);
        bar.view.close();
        bar.handleRevert?.();
        return providers;
      `);
      assert.ok(!rows.some(p => /^ZeniusAskAgent/.test(p)), `${value}: ${rows.join(", ")}`);
    }
  } finally {
    await chrome(`Services.prefs.setStringPref(${JSON.stringify(PREF)}, "none"); return true;`);
  }
});
