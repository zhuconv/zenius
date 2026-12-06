// zenius's agent sidebar (docs/agent-sidebar.md), headless: what a closed
// sidebar leaves: its panels go when it closes, a draft's too, and a file it
// was still reading doesn't hold up the next send. And a selection sent with
// nothing typed asks in Zen's UI language, and a file read in one window's
// sidebar shows in another's. The shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chrome, run, startSidebar, stopSidebar, useMock, www } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar();
});

after(async () => {
  await stopSidebar();
});

// A leak (as measured): a kept message held objects the panel it
// was sent from had made (its files, an ask's answers), and so that panel's
// whole window, about 0.9 MB, for as long as the chat or the task was kept.
// Each ⌘⇧A that closed a panel the user had asked from left one more.
test("closing the sidebar lets its panel go: ten panels, each asking a task and the tab's chat from its box and then closed with ⌘⇧A, leave no more panel documents after a minimize than before", async () => {
  await useMock();
  const out = await chrome(
    `
    await S.openPanel();
    const g = win.ucAgentSidebar;
    const A = g.AgentService;
    const mgr = Cc["@mozilla.org/memory-reporter-manager;1"].getService(Ci.nsIMemoryReporterManager);
    // The panel documents the parent holds after a minimize: each window
    // reports its own DOM once.
    const panels = async () => {
      await new Promise(r => mgr.minimizeMemoryUsage(() => r()));
      let n = 0, bytes = 0;
      await new Promise(r => mgr.getReports((process, path, kind, units, amount) => {
        if (process || !path.includes("agent-sidebar\\\\panel.html)")) return;
        if (path.endsWith("/dom/other")) n++;
        if (units === 0 && path.startsWith("explicit/")) bytes += amount;
      }, null, () => r(), null, false));
      return { n, mb: Math.round((bytes / 2 ** 20) * 10) / 10 };
    };
    const answers = conv => conv.messages.filter(m => m.role === "assistant").length;
    // A wait that ran out fails at once, with the conversation as it stands.
    const until = async (fn, what, conv = null, ms = 5000) => {
      if (!(await S.until(fn, ms, { soft: true }))) {
        const said = conv?.messages.filter(m => m.role === "error" || m.role === "note").map(m => m.text);
        throw new Error("timed out waiting for " + what + (conv ? ": " + JSON.stringify({ harness: conv.harness, busy: conv.busy, roles: conv.messages.map(m => m.role), said }) : ""));
      }
    };
    // A tab of its own, so its chat starts empty, on the mock's agent: the
    // tab the file leaves selected may hold any chat.
    const tab = win.gBrowser.addTab(arg.url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    win.gBrowser.selectedTab = tab;
    await until(() => tab.linkedBrowser.currentURI.spec === arg.url && !tab.hasAttribute("busy"), "the page");
    const task = await g.newTask();
    const chat = g.conversationFor(tab);
    try {
      const before = await panels();
      for (let i = 1; i <= 10; i++) {
        g.showTask(task);
        await until(() => V.conv() === task && V.$("input"), "the task in the panel");
        V.send("A task's question, " + i + " " + arg.run);
        await until(() => !task.busy && answers(task) >= i, "the task's answer " + i, task, 30000);
        g.setMode("chat");
        await until(() => V.conv() === chat, "the tab's chat in the panel");
        V.send("A chat question, " + i + " " + arg.run);
        await until(() => !chat.busy && answers(chat) >= i, "the chat's answer " + i, chat, 30000);
        await g.toggle();
        await until(() => !win.SidebarController.isOpen, "the sidebar to close");
        await g.toggle();
        await until(() => g.panel && V.$("input"), "the sidebar to open");
      }
      const after = await panels();
      return { before, after, task: answers(task), chat: answers(chat), listed: !!A.taskByUid(task.uid) };
    } finally {
      // What the ten panels asked goes with the test: the task, and the tab
      // with its chat, saved at once.
      A.removeTask(task);
      A.clearChat(chat);
      win.gBrowser.removeTab(tab, { animate: false });
      await A.saveChats();
    }
  `,
    { run, url: `${www()}/zen-ux/links.html?leak` }
  );
  assert.deepEqual([out.task, out.chat, out.listed], [10, 10, true], `ten answers each, the task listed: ${JSON.stringify(out)}`);
  assert.ok(
    out.after.n <= out.before.n + 1,
    `panel documents after a minimize: ${out.before.n} (${out.before.mb} MB) before ten panels asked and closed, ${out.after.n} (${out.after.mb} MB) after`
  );
});

// The draft's pin: what's left in the box, the chat's draft, was
// an object the panel made, with its files and each file's read in the
// panel's realm, so it kept that panel's whole window for as long as the chat
// or the task was kept. One more for each conversation a closed panel had
// left words or a file in.
const DRAFT_SCENE = `
  const g = win.ucAgentSidebar;
  const A = g.AgentService;
  // A wait that ran out fails at once, with what it waited on.
  const until = async (fn, what, ms = 5000) => {
    if (!(await S.until(fn, ms, { soft: true }))) throw new Error("timed out waiting for " + what);
  };
  // A Work task with one question and its answer written in: listed, on the
  // mock, and its own (a new task with nothing asked may be reused).
  const seeded = name => {
    const task = A.createTask({ source: "new" });
    task.push({ role: "user", text: name, selection: "", files: [], attachments: [], page: null, source: null, attached: null, after: null });
    task.push({ role: "assistant", text: "Seeded.", state: "done" });
    A.addTask(task, name);
    return task;
  };
  // Where an object was made: AgentService's own realm, or a panel's window.
  const where = o => {
    try {
      return Cu.getRealmLocation(o);
    } catch {
      const global = Cu.getGlobalForObject(o);
      return String(global.location ?? global);
    }
  };
`;

test("a draft left in the box lets its panel go: ten tasks, each left with words and a read file in the box and the sidebar then closed with ⌘⇧A, leave no more panel documents after a minimize than before; each draft, its files and their read text are AgentService's own, and each comes back whole", async () => {
  await useMock();
  const out = await chrome(
    `
    ${DRAFT_SCENE}
    await S.openPanel();
    const mgr = Cc["@mozilla.org/memory-reporter-manager;1"].getService(Ci.nsIMemoryReporterManager);
    // The panel documents the parent holds after a minimize.
    const panels = async () => {
      await new Promise(r => mgr.minimizeMemoryUsage(() => r()));
      let n = 0, bytes = 0;
      await new Promise(r => mgr.getReports((process, path, kind, units, amount) => {
        if (process || !path.includes("agent-sidebar\\\\panel.html)")) return;
        if (path.endsWith("/dom/other")) n++;
        if (units === 0 && path.startsWith("explicit/")) bytes += amount;
      }, null, () => r(), null, false));
      return { n, mb: Math.round((bytes / 2 ** 20) * 10) / 10 };
    };
    const home = where(A);
    const tasks = [];
    try {
      g.setMode("work");
      const before = await panels();
      for (let i = 1; i <= 10; i++) {
        const task = seeded("Draft " + i + " " + arg.run);
        tasks.push(task);
        g.showTask(task);
        await until(() => V.conv() === task && V.$("input"), "task " + i + " in the panel");
        V.type("Words left in the box, " + i + " " + arg.run);
        const pwin = V.pdoc().defaultView;
        const input = V.$("file-input");
        input.mozSetFileArray([new pwin.File(["notes " + i + " " + arg.run], "notes-" + i + ".txt", { type: "text/plain" })]);
        input.dispatchEvent(new pwin.Event("change", { bubbles: true }));
        await until(() => task.draft?.attachments?.[0]?.state === "ready", "file " + i + " read");
        await g.toggle();
        await until(() => !win.SidebarController.isOpen, "the sidebar to close");
        await g.toggle();
        await until(() => g.panel && V.$("input"), "the sidebar to open");
      }
      const after = await panels();
      const drafts = tasks.map(t => ({
        text: t.draft?.text ?? null,
        files: (t.draft?.attachments ?? []).map(f => [f.name, f.state, f.text ?? null]),
        own: [t.draft, t.draft?.attachments, ...(t.draft?.attachments ?? [])].map(o => (o ? where(o) === home : null)),
      }));
      // The first task's draft back in the box, words and file.
      g.showTask(tasks[0]);
      await until(() => V.conv() === tasks[0], "the first task again");
      await S.sleep(200);
      const back = {
        text: V.$("input").value,
        files: [...V.pdoc().querySelectorAll("#attachments .name")].map(e => e.textContent),
      };
      return { before, after, drafts, back, home };
    } finally {
      for (const t of tasks) A.removeTask(t);
    }
  `,
    { run }
  );
  assert.ok(
    out.after.n <= out.before.n + 1,
    `panel documents after a minimize: ${out.before.n} (${out.before.mb} MB) before ten drafts were left and their panels closed, ${out.after.n} (${out.after.mb} MB) after`
  );
  out.drafts.forEach((d, i) => {
    const n = i + 1;
    assert.deepEqual(
      { text: d.text, files: d.files },
      { text: `Words left in the box, ${n} ${run}`, files: [[`notes-${n}.txt`, "ready", `notes ${n} ${run}`]] },
      `draft ${n} as it was left`
    );
    assert.deepEqual(d.own, [true, true, true], `draft ${n}, its files' list and its file are AgentService's own (${out.home}), not a panel's`);
  });
  assert.deepEqual(out.back, { text: `Words left in the box, 1 ${run}`, files: ["notes-1.txt"] }, "the first draft back in the box, whole");
});

test("a file a closed sidebar was still reading doesn't hold up the next send: Enter sends the box's question without it", async () => {
  await useMock();
  const out = await chrome(
    `
    ${DRAFT_SCENE}
    await S.openPanel();
    g.setMode("work");
    const task = seeded("Stuck file " + arg.run);
    try {
      // What a panel closed mid-read leaves in the box: a file still
      // "reading", whose read will never end.
      task.draft = { text: "", selection: "", attachments: [{ name: "notes.txt", kind: "text", state: "reading", info: "", error: "", ready: new Promise(() => {}) }] };
      g.showTask(task);
      await until(() => V.conv() === task && V.$("input"), "the task in the panel");
      const question = "Summarize the notes " + arg.run;
      V.send(question);
      const sent = await S.until(() => task.messages.find(m => m.role === "user" && m.text === question), 5000);
      return {
        sent: !!sent,
        files: sent ? sent.files.map(f => f.name) : null,
        box: V.$("input").value,
        hint: V.$("input").placeholder,
      };
    } finally {
      A.removeTask(task);
    }
  `,
    { run }
  );
  assert.equal(out.sent, true, `the question went out: ${JSON.stringify(out)}`);
  assert.deepEqual(out.files, [], "without the file that was never read");
  assert.equal(out.box, "", "the box emptied");
  assert.notEqual(out.hint, "Reading the files…", "nothing left waiting on the file");
});

// What a selection or files sent with nothing typed ask follows Zen's UI
// language: the Chinese question for a Chinese UI, English for any other.
// uc.agent-sidebar.default-question overrides both, which is how an English
// UI keeps the Chinese question.
const ZH_QUESTION = "解释一下这段内容。";

test("a selection sent with nothing typed asks in Zen's UI language: English on an English or French UI, the Chinese question on a Chinese one; uc.agent-sidebar.default-question overrides both, and an empty one counts as unset", async () => {
  await useMock();
  const out = await chrome(
    `
    ${DRAFT_SCENE}
    const PREF = "uc.agent-sidebar.default-question";
    const REQUESTED = "intl.locale.requested";
    const L = Services.locale;
    const available = L.availableLocales;
    const requested = Services.prefs.prefHasUserValue(REQUESTED) ? Services.prefs.getCharPref(REQUESTED) : null;
    // Zen's UI in a language, as a language pack and the Language setting
    // make it: what was asked for, what the UI is in, and the question.
    const ui = locale => {
      L.availableLocales = [...new Set([...available, locale])];
      L.requestedLocales = [locale];
      return [locale, L.appLocaleAsBCP47, g.defaultQuestion()];
    };
    await S.openPanel();
    g.setMode("work");
    const task = seeded("Default question " + arg.run);
    // Enter on an empty box, a selection in the composer.
    const send = async selection => {
      await until(() => !task.busy, "the last turn's end", 10000);
      task.draft = { text: "", selection, attachments: [] };
      g.showTask(task);
      await until(() => V.conv() === task && V.$("input"), "the task in the panel");
      V.send("");
      const mine = m => m.role === "user" && m.selection === selection;
      await until(() => task.messages.some(mine), "the message with " + selection);
      return task.messages.find(mine).text;
    };
    try {
      const res = { ui: L.appLocaleAsBCP47 };
      res.sent = await send("Selected words " + arg.run);
      Services.prefs.setStringPref(PREF, arg.ZH);
      res.kept = await send("More selected words " + arg.run);
      // A new UI language reloads an open sidebar, so the panel stays closed
      // while the language changes; the glue answers without it.
      win.SidebarController.hide();
      Services.prefs.clearUserPref(PREF);
      res.uis = ["zh-CN", "zh-TW", "fr", "en-US"].map(ui);
      res.prefs = [];
      for (const [locale, value] of [["zh-CN", "Summarize this."], ["en-US", " "], ["en-US", ""]]) {
        Services.prefs.setStringPref(PREF, value);
        res.prefs.push([value, ...ui(locale)]);
      }
      return res;
    } finally {
      Services.prefs.clearUserPref(PREF);
      L.availableLocales = available;
      if (requested === null) {
        Services.prefs.clearUserPref(REQUESTED);
      } else {
        Services.prefs.setCharPref(REQUESTED, requested);
      }
      A.removeTask(task);
      await S.openPanel().catch(() => {});
    }
  `,
    { run, ZH: ZH_QUESTION }
  );
  const all = JSON.stringify(out);
  assert.equal(out.ui, "en-US", `the test's Zen has an English UI: ${all}`);
  assert.equal(out.sent, "Explain this.", `Enter under a selection, with nothing typed, asks in English: ${all}`);
  assert.deepEqual(
    out.uis,
    [
      ["zh-CN", "zh-CN", ZH_QUESTION],
      ["zh-TW", "zh-TW", ZH_QUESTION],
      ["fr", "fr", "Explain this."],
      ["en-US", "en-US", "Explain this."],
    ],
    "the question follows Zen's UI language: Chinese for any Chinese UI, English for any other"
  );
  assert.equal(out.kept, ZH_QUESTION, `with the pref set to the Chinese question, the English UI asks it: ${all}`);
  assert.deepEqual(
    out.prefs,
    [
      ["Summarize this.", "zh-CN", "zh-CN", "Summarize this."],
      [" ", "en-US", "en-US", "Explain this."],
      ["", "en-US", "en-US", "Explain this."],
    ],
    "the pref overrides the UI's language, and an empty one counts as unset"
  );
});

// Another window on the same task: only the panel that read a file drew it
// again as the read ended, so another window's sidebar on that task said
// "Reading…" until something else drew its files.
test("a file read in one window's sidebar shows as read in another window's on the same task once the read ends, and that window's box keeps its words and its caret", async () => {
  await useMock();
  const out = await chrome(
    `
    ${DRAFT_SCENE}
    await S.openPanel();
    g.setMode("work");
    const task = seeded("Two windows " + arg.run);
    // This window's read is held where it hands what it read to
    // AgentService, so the other window finds the file still being read.
    const fileRead = A.fileRead;
    let held = null;
    A.fileRead = (...args) => {
      held = args;
    };
    const endRead = () => {
      A.fileRead = fileRead;
      if (held) {
        const args = held;
        held = null;
        fileRead.apply(A, args);
      }
    };
    // A sidebar's files as it shows them: name, state, and the line under the name.
    const files = view => [...view.pdoc().querySelectorAll("#attachments .attachment")].map(el => [
      el.querySelector(".name").textContent,
      ["reading", "ready", "error"].find(state => el.classList.contains(state)) ?? el.className,
      el.querySelector(".info").textContent,
    ]);
    const w2 = win.OpenBrowserWindow();
    try {
      await until(() => w2.ucAgentSidebar?.AgentService && w2.gBrowser, "the other window", 30000);
      await w2.delayedStartupPromise;
      await w2.SidebarController.show("viewAgentSidebar");
      await until(() => w2.ucAgentSidebar.panel, "the other window's sidebar", 10000);
      const g2 = w2.ucAgentSidebar;
      const V2 = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/sidebarview.sys.mjs").sidebarView(w2, { frameMs: null });
      g2.setMode("work");
      // This window: a file in the task's box, its read not ended.
      g.showTask(task);
      await until(() => V.conv() === task && V.$("input"), "the task in this window");
      const pwin = V.pdoc().defaultView;
      const input = V.$("file-input");
      input.mozSetFileArray([new pwin.File(["notes " + arg.run], "notes.txt", { type: "text/plain" })]);
      input.dispatchEvent(new pwin.Event("change", { bubbles: true }));
      await until(() => held, "this window's read");
      // The other window: the same task, words typed in its box, the caret in them.
      g2.showTask(task);
      await until(() => V2.conv() === task && V2.$("input"), "the task in the other window");
      V2.type("Words in the other window");
      V2.$("input").setSelectionRange(5, 5);
      const res = { before: files(V2) };
      endRead();
      await S.until(() => files(V2)[0]?.[1] === "ready", 3000);
      res.other = files(V2);
      res.here = files(V);
      res.info = task.draft?.attachments?.[0]?.info ?? null;
      res.box = { value: V2.$("input").value, caret: [V2.$("input").selectionStart, V2.$("input").selectionEnd] };
      return res;
    } finally {
      endRead();
      w2.close();
      await S.until(() => w2.closed, 5000);
      A.removeTask(task);
    }
  `,
    { run }
  );
  assert.deepEqual(out.before, [["notes.txt", "reading", "Reading…"]], `the other window's sidebar shows the file still being read: ${JSON.stringify(out)}`);
  assert.ok(out.info, `the read gave the file its line: ${JSON.stringify(out)}`);
  assert.deepEqual(out.other, [["notes.txt", "ready", out.info]], `the other window's sidebar shows the file read once the read ends: ${JSON.stringify(out)}`);
  assert.deepEqual(out.here, [["notes.txt", "ready", out.info]], "and so does this window's, which read it");
  assert.deepEqual(out.box, { value: "Words in the other window", caret: [5, 5] }, "the other window's box keeps its words and its caret");
});
