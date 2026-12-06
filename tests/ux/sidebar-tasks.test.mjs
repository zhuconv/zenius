// zenius's agent sidebar (docs/agent-sidebar.md), headless: the tasks' names
// and the list. Renaming a task, the user's name for it winning, and a name
// another live task has; Remove and Archive, and where an archived task goes;
// Pin and Pinned; and All tasks' right-click menu, on a program's task too,
// but none in the self-check's window. The shared setup is in
// sidebar-lib.mjs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { iso } from "./lib.mjs";
import { chrome, CLI, config, dir, EXTERNAL, h, IME, PREF, ROW_MENU, run, startSidebar, stopSidebar, useMock } from "./sidebar-lib.mjs";

before(async () => {
  await startSidebar({ holdArticle: () => holdArticle });
});

after(async () => {
  await stopSidebar();
});

// How long the suite's server holds /article.html, in ms: a page still
// loading when the user acts.
let holdArticle = 0;

// Renaming a task: the header's name turns
// into a field, and the user's name shows wherever the task's does.
const RENAME = `
  const g = win.ucAgentSidebar;
  const A = g.AgentService;
  const doc = S.panelDoc();
  const $ = id => doc.getElementById(id);
  const header = () => $("title").textContent;
  const field = () => $("title").querySelector("input");
  const items = () => [...$("menu").querySelectorAll("button:not([hidden])")].map(b => b.id);
  const key = k => field().dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  const dblclick = () => $("title").dispatchEvent(new doc.defaultView.MouseEvent("dblclick", { bubbles: true }));
  const menuRename = () => {
    if ($("menu").hidden) $("more").click();
    $("rename-task").click();
  };
  const endTask = rec => {
    if (!rec) return;
    try { if (!rec.gone && rec.ownership !== "user") A.zeniusUI()?.stopByUser(rec); } catch {}
    for (const t of A.zenius().pages.tabsOf(rec)) win.gBrowser.removeTab(t, { animate: false });
  };
`;

test("renaming a task: More's Rename task, or a double-click on the header's name, makes the name a field; Enter or a click outside keeps it, Esc leaves it as it was, and an empty one goes back to the task's own title; the name shows at once in the header, the directory and its search, and on the task's zenius task: its tabs' tags and Watch's hint; it's saved with the task", async () => {
  await useMock();
  const name = `Pick a flight ${run}`;
  const out = await chrome(
    `
    await S.openPanel();
    ${RENAME}
    const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
    const uid = await startWorkChat(win, { text: "OPENSTAY:" + arg.name, source: "new" });
    const conv = A.tasks.get(uid);
    let rec = null;
    let back = null;
    try {
      await S.until(() => conv && !conv.busy && A.zenRecord(conv), 60000);
      rec = A.zenRecord(conv);
      const tag = () => A.zenius().pages.tabsOf(rec)[0]?.querySelector(".tab-content")?.getAttribute("zenius-task-name") ?? null;
      const shown = () => ({ header: header(), field: !!field(), user: conv.userTitle ?? null, own: conv.title, zen: rec.name, tag: tag() });
      await S.until(() => header() === arg.name && tag() === arg.name, 5000);
      const res = { start: shown() };
      // More's Rename task.
      $("more").click();
      res.menu = items();
      $("rename-task").click();
      const f = field();
      res.field = {
        value: f?.value ?? null,
        focused: !!f && doc.activeElement === f,
        selected: !!f && f.selectionStart === 0 && f.selectionEnd === f.value.length,
        label: f?.getAttribute("aria-label") ?? null,
        placeholder: f?.placeholder ?? null,
        menu: $("menu").hidden,
      };
      f.value = "  Trip to   Kyoto ";
      key("Enter");
      await S.until(() => rec.name === "Trip to Kyoto" && tag() === "Trip to Kyoto", 5000);
      res.renamed = { ...shown(), focus: doc.activeElement === $("input") };
      // The directory, and its search.
      g.toggleDirectory();
      const drawer = V.drawer();
      await S.until(() => drawer && !drawer.hidden);
      const row = () => V.row(uid);
      const search = drawer.querySelector(".asb-dir-search input");
      const find = async (q, want) => {
        search.value = q;
        search.dispatchEvent(new win.Event("input", { bubbles: true }));
        await S.until(() => !!row() === want, 3000);
        return !!row();
      };
      await S.until(() => row());
      res.directory = { name: row()?.querySelector(".asb-dir-rt b")?.textContent ?? null, tip: row()?.title.split("\\n")[0] ?? null, found: await find("kyoto", true) };
      await find("", true);
      g.closeDirectory();
      // A double-click; Esc leaves the name as it was.
      dblclick();
      res.dblclick = { field: !!field(), value: field()?.value ?? null };
      field().value = "Something else";
      key("Escape");
      res.escaped = shown();
      // Watched, the task's hint follows its name.
      const strip = win.document.getElementById("zenius-agents-strip");
      const hint = () => strip?.querySelector(".zenius-strip-name")?.textContent ?? null;
      await g.watch(conv);
      await S.until(() => hint(), 5000);
      res.watched = hint();
      // An empty name, kept by a click outside, goes back to the task's own title.
      dblclick();
      field().value = "";
      $("input").focus();
      await S.until(() => rec.name === arg.name && hint()?.includes(arg.name), 5000);
      res.emptied = { ...shown(), hint: hint() };
      await g.stopWatching();
      // Saved with the task, and back with it.
      menuRename();
      field().value = "Trip to Kyoto";
      key("Enter");
      await A.saveTasks();
      const data = await IOUtils.readJSON(A.tasksPath());
      const saved = data.tasks.find(t => t.uid === uid);
      res.saved = { user: saved.userTitle ?? null, own: saved.title };
      back = A.restoreTask(JSON.parse(JSON.stringify({ ...saved, uid: "restored-" + uid, zen: null })));
      g.showTask(back);
      await S.until(() => header() === "Trip to Kyoto", 5000);
      res.restored = { header: header(), user: back.userTitle ?? null, own: back.title };
      return res;
    } finally {
      g.closeDirectory();
      await g.stopWatching().catch(() => {});
      if (back) A.forget(back);
      endTask(rec);
      A.removeTask(conv);
      g.setMode("chat");
    }
  `,
    { name }
  );
  assert.deepEqual(out.start, { header: name, field: false, user: null, own: name, zen: name, tag: name });
  assert.deepEqual(out.menu, ["new-task", "rename-task", "archive-task", "close"], "More has Rename");
  assert.deepEqual(out.field, { value: name, focused: true, selected: true, label: "Task name", placeholder: name, menu: true }, "the name, selected, in a field where it was; its placeholder is the task's own title");
  const KYOTO = "Trip to Kyoto";
  assert.deepEqual(out.renamed, { header: KYOTO, field: false, user: KYOTO, own: name, zen: KYOTO, tag: KYOTO, focus: true }, "Enter keeps it, in one line, and the zenius task and its tabs' tags take it");
  assert.deepEqual(out.directory, { name: KYOTO, tip: KYOTO, found: true }, "the directory's row, its tooltip and its search");
  assert.deepEqual(out.dblclick, { field: true, value: KYOTO });
  assert.deepEqual(out.escaped, { header: KYOTO, field: false, user: KYOTO, own: name, zen: KYOTO, tag: KYOTO }, "Esc leaves it as it was");
  assert.equal(out.watched, iso(KYOTO), "Watch's hint names the task by its new name");
  assert.deepEqual(out.emptied, { header: name, field: false, user: null, own: name, zen: name, tag: name, hint: iso(name) }, "an empty name, kept by a click outside, goes back to the task's own title, there too");
  assert.deepEqual(out.saved, { user: KYOTO, own: name }, "saved with the task");
  assert.deepEqual(out.restored, { header: KYOTO, user: KYOTO, own: name }, "and back with it");
});

test("the user's name for a task wins: its first question, the agent's name for the zenius task its open starts, and a name the agent gives that task later (as a claim does) leave it, and the zenius task takes the user's; a task a script or a terminal agent drives, and a Chat chat, have no Rename", async () => {
  await useMock();
  const name = `Book a table ${run}`;
  const ext = `sidebar rename external ${run}`;
  const { id } = await h.createSpace({ name: ext, source: { terminal: "laptop/t5x", agent: "Claude Code" } });
  try {
    const out = await chrome(
      `
      await S.openPanel();
      ${RENAME}
      const conv = await g.newTask();
      let rec = null;
      try {
        await S.until(() => g.currentTask === conv && header() === "New task", 5000);
        const res = {};
        $("more").click();
        res.menu = items();
        $("rename-task").click();
        field().value = "My errand";
        key("Enter");
        res.named = { header: header(), user: conv.userTitle ?? null };
        // The first question, whose open starts a zenius task the agent names.
        await A.send(conv, { question: "OPENSTAY:" + arg.name });
        await S.until(() => A.zenRecord(conv), 30000);
        rec = A.zenRecord(conv);
        await S.until(() => rec.name === "My errand", 5000);
        res.asked = { header: header(), user: conv.userTitle ?? null, own: conv.title, zen: rec.name, listed: A.tasks.has(conv.uid) };
        // A later name from the agent, as spaces.claim gives one.
        await A.zenius().spaces.rename(rec, "The agent's new name");
        await S.until(() => rec.name === "My errand", 5000);
        res.claimed = { header: header(), zen: rec.name };
        // A task a script or a terminal agent drives.
        A.syncExternalSoon();
        await S.until(() => A.taskByUid("ext-" + arg.id), 10000);
        const other = A.taskByUid("ext-" + arg.id);
        await g.openTask("ext-" + arg.id);
        await S.until(() => header() === arg.ext, 5000);
        $("more").click();
        res.external = { menu: items() };
        $("more").click();
        dblclick();
        res.external.field = !!field();
        A.renameTask(other, "Not this one");
        res.external.header = header();
        res.external.user = other.userTitle ?? null;
        // A Chat chat.
        g.setMode("chat");
        await S.until(() => doc.documentElement.dataset.mode === "chat");
        $("more").click();
        res.chat = { menu: items() };
        $("more").click();
        dblclick();
        res.chat.field = !!field();
        return res;
      } finally {
        endTask(rec);
        A.removeTask(conv);
        g.setMode("chat");
      }
    `,
      { name, id, ext }
    );
    assert.deepEqual(out.menu, ["new-task", "rename-task", "close"], "a new task can be named before its first question");
    assert.deepEqual(out.named, { header: "My errand", user: "My errand" });
    assert.deepEqual(out.asked, { header: "My errand", user: "My errand", own: name, zen: "My errand", listed: true }, "the first question and the agent's name for its zenius task leave the user's name, which the zenius task takes");
    assert.deepEqual(out.claimed, { header: "My errand", zen: "My errand" }, "a later name from the agent gives way to the user's");
    assert.deepEqual(out.external, { menu: ["new-task", "close"], field: false, header: ext, user: null }, "a task another program drives has no Rename");
    assert.deepEqual(out.chat, { menu: ["new-chat", "close"], field: false }, "nor has a Chat chat");
  } finally {
    await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
  }
});

test("a name another live task has already: the sidebar shows it as the user typed it, and the zenius task takes it with a number, as a new task's name gets one ('<name> 2'), so a script's taskSpace(name) still finds the script's own task; the number stays when the agent names the task again, and an empty name gives the zenius task the agent's name back, numbered too while another live task has it", async () => {
  await useMock();
  const name = `Plan a route ${run}`;
  const taken = `sidebar script task ${run}`;
  const { id } = await h.createSpace({ name: taken, source: { agent: "script", folder: "zenius-eval" } });
  try {
    const out = await chrome(
      `
      await S.openPanel();
      ${RENAME}
      const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
      const uid = await startWorkChat(win, { text: "OPENSTAY:" + arg.name, source: "new" });
      const conv = A.tasks.get(uid);
      let rec = null;
      let other = null;
      try {
        await S.until(() => conv && !conv.busy && A.zenRecord(conv) && header() === arg.name, 60000);
        rec = A.zenRecord(conv);
        if (!rec) throw new Error("the open linked no zenius task");
        const spaces = A.zenius().spaces;
        // What a script's taskSpace(name) finds: spaces.list's first live task of that name.
        const found = n => spaces.live().find(r => r.name === n)?.id ?? null;
        const res = {};
        menuRename();
        field().value = arg.taken;
        key("Enter");
        await S.until(() => rec.name !== arg.name, 5000);
        res.renamed = { header: header(), user: conv.userTitle ?? null, zen: rec.name, found: found(arg.taken) === arg.id, alike: spaces.findByName(arg.taken).length };
        // The agent names its task again, as a claim does.
        await spaces.rename(rec, "The agent's new name");
        await S.until(() => rec.name !== "The agent's new name", 5000);
        res.claimed = rec.name;
        // The script's task goes: the number stays, so zenius's name doesn't flip.
        const script = spaces.peek(arg.id);
        endTask(script);
        if (!script.gone) spaces.remove(script);
        A.noteZen(conv);
        await S.sleep(200);
        res.kept = { zen: rec.name, free: spaces.findByName(arg.taken).length === 0 };
        // The agent's own name is another live task's now.
        other = await spaces.create({ name: arg.name, source: { agent: "script", folder: "zenius-eval" } });
        menuRename();
        field().value = "";
        key("Enter");
        await S.until(() => rec.name !== arg.taken + " 2", 5000);
        res.cleared = { header: header(), user: conv.userTitle ?? null, zen: rec.name, found: found(arg.name) === other.id };
        return res;
      } finally {
        if (other) A.zenius().spaces.remove(other);
        endTask(rec);
        A.removeTask(conv);
        g.setMode("chat");
      }
    `,
      { name, taken, id }
    );
    assert.deepEqual(out.renamed, { header: taken, user: taken, zen: `${taken} 2`, found: true, alike: 1 }, "the script's task keeps its name to itself");
    assert.equal(out.claimed, `${taken} 2`, "a later name from the agent gives way to the numbered one");
    assert.deepEqual(out.kept, { zen: `${taken} 2`, free: true }, "the number stays once the other task is gone");
    assert.deepEqual(out.cleared, { header: name, user: null, zen: `${name} 2`, found: true });
  } finally {
    await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
  }
});

test("removing a task (removeTask, for programs and tests; the menu archives instead): it takes the task out of the list and out of the panel, its live card too, though its tab is still open and its agent is answering; the agent stops, its zenius task ends as the strip's Stop ends one, and its tabs stay open; the directory doesn't list that zenius task as another program's, after a restart either; '+ New task' then gives a new task", async () => {
  await useMock();
  const name = `Find a hotel ${run}`;
  const out = await chrome(
    `
    await S.openPanel();
    ${RENAME}
    const card = () => !$("live").hidden;
    // The user's steps: '+ New task', then a question whose page stays open.
    const conv = await g.newTask();
    let rec = null;
    try {
      await A.send(conv, { question: "OPENSTAY:" + arg.name });
      await S.until(() => A.zenRecord(conv) && card() && header() === arg.name, 30000);
      rec = A.zenRecord(conv);
      const tabs = A.zenius().pages.tabsOf(rec);
      const res = { before: { header: header(), card: card(), listed: A.tasks.has(conv.uid), tabs: tabs.length } };
      // The agent answers again, and the task is removed meanwhile.
      const turn = A.send(conv, { question: "HOLDTURN" });
      await S.until(() => conv.busy, 10000);
      A.removeTask(conv);
      g.setMode("work");
      // The card, if one shows, is the task the panel shows now: an earlier
      // test's task may be the newest one, with its own page.
      const cardFollows = () => card() === !!A.zenFrontTab(g.currentTask) && !tabs.includes(A.zenFrontTab(g.currentTask));
      await S.until(() => g.currentTask !== conv && cardFollows(), 5000);
      await turn.catch(() => {});
      const newest = A.taskList()[0];
      const want = newest ? newest.userTitle || newest.title : "New task";
      await S.until(() => header() === want, 5000);
      res.after = {
        shown: g.currentTask === conv,
        cardFollows: cardFollows(),
        listed: A.tasks.has(conv.uid),
        busy: !!conv.busy,
        ownership: rec.ownership,
        ended: rec.endedHow ?? null,
        tabsOpen: tabs.every(t => t.isConnected && !t.closing),
      };
      res.header = { shown: header(), want };
      // Neither the sidebar's task nor another program's in the directory.
      const listed = () => A.directoryList().some(t => t.uid === conv.uid || t.uid === "ext-" + rec.id);
      A.externalTasks().sync();
      res.directory = listed();
      // After a restart: the tasks file keeps the removal.
      await A.saveTasks();
      const file = await IOUtils.readJSON(A.tasksPath());
      res.saved = (file.removed ?? []).filter(r => r.uid === conv.uid).map(r => ({ space: r.space === rec.id, at: typeof r.at }));
      A.removedTasks = [];
      A.restoreRemoved(file.removed);
      A.externalTasks().sync();
      res.restarted = listed();
      // Another program claims the ended task again, as spaces.claim does once
      // the user says yes: a task like any other, listed while it runs and
      // once it ends.
      const spaces = A.zenius().spaces;
      const row = () => A.taskByUid("ext-" + rec.id)?.task.state ?? null;
      spaces.setSource(rec, { agent: "script", folder: "zenius-eval" });
      spaces.setOwnership(rec, "agent", { source: "agent" });
      A.externalTasks().sync();
      res.claimed = row();
      await S.sleep(5);
      A.zeniusUI().stopByUser(rec);
      A.externalTasks().sync();
      res.endedAgain = row();
      // '+ New task': a new task, not the removed one again.
      const fresh = await g.newTask();
      await S.until(() => g.currentTask === fresh && header() === "New task", 5000);
      res.fresh = { same: fresh === conv, uid: fresh.uid === conv.uid, zen: !!fresh.zen, header: header(), card: card() };
      return res;
    } finally {
      endTask(rec);
      A.removeTask(conv);
      g.setMode("chat");
    }
  `,
    { name }
  );
  assert.deepEqual(out.before, { header: name, card: true, listed: true, tabs: 1 });
  assert.deepEqual(out.after, { shown: false, cardFollows: true, listed: false, busy: false, ownership: "user", ended: "stopped", tabsOpen: true }, "the card goes with the task; its agent stops; its zenius task ends, its tab kept");
  assert.equal(out.header.shown, out.header.want, "the panel shows the newest task, else a new one");
  assert.equal(out.directory, false, "its zenius task isn't listed as another program's");
  assert.deepEqual(out.saved, [{ space: true, at: "number" }]);
  assert.equal(out.restarted, false, "nor after a restart");
  assert.equal(out.claimed, "working", "claimed again, it's another program's task, listed");
  assert.equal(out.endedAgain, "done", "and still listed once that run ends");
  assert.deepEqual(out.fresh, { same: false, uid: false, zen: false, header: "New task", card: false });
});

test("archiving a task: the ⋯ menu says New, Rename, Archive and Close (⌘⇧A), each with a tooltip that says what it does; Archive moves the task to a collapsed Archived group at the bottom of All tasks, with a count, though its tab is still open and its agent is answering: the agent stops, its zenius task ends as the strip's Stop ends one, its tabs stay open, and the panel moves on; a search finds it there; opened, the task reads as it was, without a box, and Unarchive brings it back to the list; it stays archived after a restart", async () => {
  await useMock();
  const name = `Plan a trip ${run}`;
  const out = await chrome(
    `
    await S.openPanel();
    ${RENAME}
    const card = () => !$("live").hidden;
    const shown = el => !!el && !el.hidden && doc.defaultView.getComputedStyle(el).display !== "none";
    // An item's words, its key hint and its tooltip.
    const label = id => ({
      label: [...$(id).childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join("").trim(),
      kbd: $(id).querySelector(".kbd")?.textContent ?? null,
      tip: $(id).title,
    });
    const menu = () => {
      $("more").click();
      const all = Object.fromEntries(items().map(id => [id, label(id)]));
      $("more").click();
      return all;
    };
    const conv = await g.newTask();
    let rec = null;
    let back = null;
    try {
      await A.send(conv, { question: "OPENSTAY:" + arg.name });
      await S.until(() => A.zenRecord(conv) && card() && header() === arg.name, 30000);
      rec = A.zenRecord(conv);
      const tabs = A.zenius().pages.tabsOf(rec);
      const res = { mac: Services.appinfo.OS === "Darwin", menu: menu() };
      // The agent answers again, and the user archives the task meanwhile.
      const turn = A.send(conv, { question: "HOLDTURN" });
      await S.until(() => conv.busy, 10000);
      res.busy = menu()["archive-task"];
      $("more").click();
      $("archive-task").click();
      const cardFollows = () => card() === !!A.zenFrontTab(g.currentTask) && !tabs.includes(A.zenFrontTab(g.currentTask));
      await S.until(() => g.currentTask !== conv && cardFollows(), 5000);
      await turn.catch(() => {});
      A.externalTasks().sync();
      res.after = {
        shown: g.currentTask === conv,
        cardFollows: cardFollows(),
        archived: typeof conv.archivedAt,
        inList: A.taskList().includes(conv),
        inArchive: A.archivedTasks().includes(conv),
        kept: conv.messages.some(m => m.role === "user" && m.text === "OPENSTAY:" + arg.name),
        busy: !!conv.busy,
        ownership: rec.ownership,
        ended: rec.endedHow ?? null,
        tabsOpen: tabs.every(t => t.isConnected && !t.closing),
        external: [...A.directoryList(), ...A.archivedTasks()].some(t => t.uid === "ext-" + rec.id),
      };
      // All tasks: Archived at the bottom, collapsed, with a count.
      g.toggleDirectory();
      const drawer = V.drawer();
      await S.until(() => drawer && !drawer.hidden && drawer.querySelector(".asb-dir-archived"), 5000);
      const head = () => drawer.querySelector(".asb-dir-archived");
      const row = () => V.row(conv.uid);
      res.dir = {
        last: [...drawer.querySelectorAll(".asb-dir-group")].at(-1)?.dataset.group ?? null,
        text: head().querySelector(".asb-dir-label")?.textContent ?? null,
        count: head().querySelector(".asb-dir-count")?.textContent ?? null,
        expanded: head().getAttribute("aria-expanded"),
        row: !!row(),
      };
      head().click();
      await S.until(() => row(), 3000);
      res.expanded = { expanded: head().getAttribute("aria-expanded"), archived: row()?.dataset.archived ?? null, below: !!(head().compareDocumentPosition(row()) & 4) };
      head().click();
      await S.until(() => !row(), 3000);
      res.collapsed = !row();
      // A search finds it, Archived or not.
      const search = drawer.querySelector(".asb-dir-search input");
      search.value = arg.name.split(" ").at(-1);
      search.dispatchEvent(new win.Event("input", { bubbles: true }));
      await S.until(() => row(), 3000);
      res.search = !!row();
      // Opened, it reads as it was, without a box.
      row().click();
      await S.until(() => g.currentTask === conv && header() === arg.name, 5000);
      await S.until(() => doc.documentElement.dataset.archived === "true", 3000);
      res.opened = {
        archived: doc.documentElement.dataset.archived,
        bar: shown($("archived-bar")) ? $("archived-text").textContent : null,
        unarchive: shown($("unarchive")),
        input: shown($("input")),
        send: shown($("send")),
        thread: $("messages").textContent.includes("OPENSTAY:" + arg.name),
      };
      res.archivedMenu = menu();
      // All tasks while the panel shows it: Archived is open, on it.
      search.value = "";
      g.toggleDirectory();
      await S.until(() => g.directoryOpen && row(), 3000).catch(() => {});
      res.openOnIt = { expanded: head()?.getAttribute("aria-expanded") ?? null, current: row()?.dataset.current ?? null };
      g.closeDirectory();
      // Unarchive: back in the list, and the box is back.
      $("unarchive").click();
      await S.until(() => !conv.archivedAt && shown($("input")), 5000);
      res.unarchived = { archived: doc.documentElement.dataset.archived, input: shown($("input")), inList: A.taskList().includes(conv), inArchive: A.archivedTasks().includes(conv), shown: g.currentTask === conv };
      // Chat's menu: New, for a new chat in this tab, and Close.
      g.setMode("chat");
      await S.until(() => doc.documentElement.dataset.mode === "chat");
      res.chat = menu();
      // After a restart, an archived task is still archived.
      A.archiveTask(conv);
      await A.saveTasks();
      const file = await IOUtils.readJSON(A.tasksPath());
      const saved = file.tasks.find(t => t.uid === conv.uid);
      res.saved = typeof saved?.archivedAt;
      back = A.restoreTask(JSON.parse(JSON.stringify({ ...saved, uid: "restored-" + conv.uid, zen: null })));
      res.restored = typeof back.archivedAt;
      // A new turn brings it back: nothing runs in Archived.
      await A.send(conv, { question: "One more thing" });
      res.resent = { archived: conv.archivedAt, inList: A.taskList().includes(conv) };
      return res;
    } finally {
      // The window's drawer keeps its search: the next test's list is whole.
      const field = win.document.querySelector("#zenius-sidebar-directory .asb-dir-search input");
      if (field) field.value = "";
      g.closeDirectory();
      if (back) A.forget(back);
      endTask(rec);
      A.removeTask(conv);
      g.setMode("chat");
    }
  `,
    { name }
  );
  // The sidebar's key, in the platform's form.
  const KEY = out.mac ? "⌘⇧A" : "Ctrl+Shift+A";
  assert.deepEqual(out.menu, {
    "new-task": { label: "New", kbd: null, tip: "New task" },
    "rename-task": { label: "Rename", kbd: null, tip: "Rename the task" },
    "archive-task": { label: "Archive", kbd: null, tip: "Moves the task to Archived, at the bottom of All tasks. Its tabs stay open." },
    close: { label: "Close", kbd: KEY, tip: "Close the sidebar" },
  });
  assert.deepEqual(out.busy, { label: "Archive", kbd: null, tip: "Moves the task to Archived, at the bottom of All tasks, and stops its agent. Its tabs stay open." });
  assert.deepEqual(out.after, { shown: false, cardFollows: true, archived: "number", inList: false, inArchive: true, kept: true, busy: false, ownership: "user", ended: "stopped", tabsOpen: true, external: false }, "the task keeps its thread, its agent stops, its zenius task ends with its tab kept, and the panel moves on");
  assert.deepEqual(out.dir, { last: "archived", text: "Archived", count: "1", expanded: "false", row: false }, "Archived is the last group, collapsed, with a count");
  assert.deepEqual(out.expanded, { expanded: "true", archived: "true", below: true });
  assert.equal(out.collapsed, true);
  assert.equal(out.search, true, "a search finds an archived task");
  assert.deepEqual(out.opened, { archived: "true", bar: "Archived", unarchive: true, input: false, send: false, thread: true });
  assert.deepEqual(out.archivedMenu, {
    "new-task": { label: "New", kbd: null, tip: "New task" },
    "rename-task": { label: "Rename", kbd: null, tip: "Rename the task" },
    "archive-task": { label: "Unarchive", kbd: null, tip: "Brings the task back to the list." },
    close: { label: "Close", kbd: KEY, tip: "Close the sidebar" },
  });
  assert.deepEqual(out.openOnIt, { expanded: "true", current: "true" }, "All tasks opens Archived on the task the panel shows from there");
  assert.deepEqual(out.unarchived, { archived: "false", input: true, inList: true, inArchive: false, shown: true });
  assert.deepEqual(out.chat, {
    "new-chat": { label: "New", kbd: null, tip: "New chat for this tab" },
    close: { label: "Close", kbd: KEY, tip: "Close the sidebar" },
  });
  assert.equal(out.saved, "number");
  assert.equal(out.restored, "number", "a restart keeps it archived");
  assert.deepEqual(out.resent, { archived: null, inList: true }, "a new turn brings it back to the list");
});

test("an archived task that was waiting on the user reads as archived in All tasks, not as needing them: no Needs you tint and no orange dot, where a listed one has both", async () => {
  await useMock();
  const out = await chrome(`
    await S.openPanel();
    const g = win.ucAgentSidebar, A = g.AgentService;
    // Two tasks whose answers end with a question: both wait on the user.
    const ask = async () => {
      const conv = A.createTask({ source: "new" });
      await A.send(conv, { question: "QUESTION" });
      await S.until(() => !conv.busy && conv.task.state === "needs", 10000);
      return conv;
    };
    const waiting = await ask();
    const archived = await ask();
    A.archiveTask(archived);
    // Neither is the one the panel shows, whose row has its own tint.
    await g.newTask();
    const { drawer } = V;
    try {
      g.toggleDirectory();
      await S.until(() => g.directoryOpen && drawer()?.querySelector(".asb-dir-archived"), 5000);
      drawer().querySelector(".asb-dir-archived").click();
      const row = conv => V.row(conv.uid);
      await S.until(() => row(archived), 3000);
      const look = el => ({ background: win.getComputedStyle(el).backgroundColor, dot: win.getComputedStyle(el.querySelector(".asb-dot")).backgroundColor });
      return { state: archived.task.state, needs: A.needsCount(), waiting: look(row(waiting)), archived: look(row(archived)) };
    } finally {
      g.closeDirectory();
      A.removeTask(waiting);
      A.removeTask(archived);
      g.setMode("chat");
    }
  `);
  assert.equal(out.state, "needs", "archived as it waited on the user");
  assert.equal(out.needs, 1, "only the listed one counts");
  assert.equal(out.waiting.dot, "rgb(240, 124, 27)", "a listed one has the orange dot");
  assert.notEqual(out.waiting.background, "rgba(0, 0, 0, 0)", "and the Needs you tint");
  assert.deepEqual(out.archived.background, "rgba(0, 0, 0, 0)", "an archived one has no tint");
  assert.notEqual(out.archived.dot, out.waiting.dot, "nor the orange dot");
});

test("Archive and Remove while the agent's first open is still loading its page end the zenius task that open started, though the chat hasn't linked it yet: it's the user's, its tab kept, and All tasks doesn't list it; one zenius creates for an archived or removed chat after the click ends as it starts", async () => {
  // The mock dressed as codex-acp (CODEX_PATH): its zenius server gets the
  // chat's uid (ZENIUS_SIDEBAR_TASK), as both real adapters' servers do.
  const file = join(dir, "config-codex-midopen.json");
  const cfg = JSON.parse(readFileSync(config, "utf8"));
  const mock = cfg.agents.mock;
  cfg.agents.mockcodex = { ...mock, name: "Mock Codex", args: [...mock.args.slice(0, 2), join(dir, "logs", "mock-codex-midopen.log")], env: { ...mock.env, CODEX_PATH: "codex" } };
  cfg.default = "mockcodex";
  writeFileSync(file, JSON.stringify(cfg, null, 2));
  const name = `Mid-open ${run}`;
  holdArticle = 4000;
  let out;
  try {
    out = await chrome(
      `
      const PICK = "uc.agent-sidebar.harness";
      const picked = Services.prefs.prefHasUserValue(PICK) ? Services.prefs.getStringPref(PICK) : null;
      Services.prefs.setStringPref(${JSON.stringify(PREF)}, arg.file);
      // A dev profile names this checkout's CLI (scripts/zen-dev.sh): it goes back after.
      const cliWas = Services.prefs.prefHasUserValue("uc.agent-sidebar.zenius-cli") ? Services.prefs.getStringPref("uc.agent-sidebar.zenius-cli") : null;
      Services.prefs.setStringPref("uc.agent-sidebar.zenius-cli", arg.cli);
      Services.prefs.setStringPref(PICK, "mockcodex");
      try {
        await win.ucAgentSidebar.AgentService.loadConfig();
        await S.openPanel();
        ${RENAME}
        const recs = [];
        const opened = [];
        const late = [];
        let archivedConv = null;
        try {
          const spaces = A.zenius().spaces;
          const listed = rec => [...A.directoryList(), ...A.archivedTasks()].some(t => t.uid === "ext-" + rec.id);
          // The agent's first open, its page held, and the user's click while it loads.
          const midOpen = async (how, taskName) => {
            const conv = await g.newTask();
            conv.harness = "mockcodex";
            A.send(conv, { question: "OPENSTAY:" + taskName }).catch(() => {});
            await S.until(() => spaces.findByName(taskName).length > 0, 20000);
            const rec = spaces.findByName(taskName)[0];
            recs.push(rec);
            const tabs = A.zenius().pages.tabsOf(rec);
            opened.push(...tabs);
            const at = { linked: !!A.zenRecord(conv), busy: !!conv.busy, tabs: tabs.length, ownership: rec.ownership };
            if (how === "archive") {
              $("more").click();
              $("archive-task").click();
            } else {
              A.removeTask(conv);
              g.setMode("work");
            }
            await S.until(() => !conv.busy, 15000);
            await S.until(() => rec.ownership === "user", 8000);
            // The held page loads meanwhile: nothing takes the task back.
            await S.sleep(4500);
            A.externalTasks()?.sync();
            const entry = spaces.feedEntry(rec);
            return {
              conv,
              at,
              after: { ownership: rec.ownership, ended: rec.endedHow ?? null, tabs: tabs.every(t => t.isConnected && !t.closing), feed: entry.state, byChat: entry.source?.sidebar === conv.uid, listed: listed(rec) },
            };
          };
          const archived = await midOpen("archive", arg.name + " archived");
          archivedConv = archived.conv;
          const removed = await midOpen("remove", arg.name + " removed");
          // zenius creates a task for each after the click, as a cut call can.
          for (const [which, conv] of [["archived", archived.conv], ["removed", removed.conv]]) {
            late.push([which, await spaces.create({ name: arg.name + " late " + which, source: { sidebar: conv.uid } })]);
          }
          await S.until(() => late.every(([, rec]) => rec.ownership === "user"), 5000);
          A.externalTasks()?.sync();
          return {
            archive: { at: archived.at, after: archived.after },
            remove: { at: removed.at, after: removed.after },
            late: Object.fromEntries(late.map(([which, rec]) => [which, { ownership: rec.ownership, ended: rec.endedHow ?? null, listed: listed(rec) }])),
          };
        } finally {
          if (archivedConv) A.removeTask(archivedConv);
          for (const rec of recs) endTask(rec);
          for (const tab of opened) {
            if (tab.isConnected && !tab.closing) win.gBrowser.removeTab(tab, { animate: false });
          }
          for (const [, rec] of late) {
            try { if (!rec.gone) A.zenius().spaces.remove(rec); } catch {}
          }
          g.setMode("chat");
        }
      } finally {
        if (cliWas === null) Services.prefs.clearUserPref("uc.agent-sidebar.zenius-cli");
        else Services.prefs.setStringPref("uc.agent-sidebar.zenius-cli", cliWas);
        if (picked === null) Services.prefs.clearUserPref(PICK);
        else Services.prefs.setStringPref(PICK, picked);
      }
    `,
      { file, cli: CLI, name }
    );
  } finally {
    holdArticle = 0;
    await useMock();
  }
  const at = { linked: false, busy: true, tabs: 1, ownership: "agent" };
  const ended = { ownership: "user", ended: "stopped", tabs: true, feed: "done", byChat: true, listed: false };
  assert.deepEqual(out.archive.at, at, "clicked while the open's page loads: zenius has the task and its tab, the chat hasn't linked it");
  assert.deepEqual(out.archive.after, ended, "Archive ends it as the strip's Stop does, its tab kept, and All tasks doesn't list it");
  assert.deepEqual(out.remove.at, at);
  assert.deepEqual(out.remove.after, ended, "so does Remove");
  assert.deepEqual(out.late, { archived: { ownership: "user", ended: "stopped", listed: false }, removed: { ownership: "user", ended: "stopped", listed: false } }, "one zenius creates after the click ends as it starts");
});

test("an archived or removed chat's late pass ends only the zenius tasks whose source names the chat: the task it followed, ended at the click and claimed since by a program the user let have it, goes on, both as the turn the click cut ends and as zenius creates a task for the chat afterwards", async () => {
  await useMock();
  const name = `Claimed ${run}`;
  const out = await chrome(
    `
    await S.openPanel();
    ${RENAME}
    const spaces = A.zenius().spaces;
    const made = [];
    const convs = [];
    // A program claims the task, as spaces.claim does once the user says
    // yes: the source is its own now, without the chat's uid.
    const claim = rec => {
      spaces.setSource(rec, { agent: "script", folder: "zenius-eval" });
      spaces.setOwnership(rec, "agent", { source: "agent" });
    };
    const trial = async how => {
      const conv = await g.newTask();
      convs.push(conv);
      // The task the chat's agent opened, which the chat follows.
      const followed = await spaces.create({ name: arg.name + " " + how, source: { sidebar: conv.uid } });
      made.push(followed);
      A.linkZen(conv, followed);
      A.send(conv, { question: "SLOW " + how }).catch(() => {});
      await S.until(() => conv.busy && conv.messages.findLast(m => m.role === "assistant")?.text.startsWith("word"), 10000);
      if (how === "archive") {
        A.archiveTask(conv);
      } else {
        A.removeTask(conv);
      }
      const res = { click: followed.ownership };
      // Claimed before the turn the click cut has ended (send()'s finally).
      claim(followed);
      await S.until(() => !conv.busy, 10000);
      await S.sleep(200);
      res.turnEnd = followed.ownership;
      if (followed.ownership !== "agent") {
        claim(followed);
      }
      // zenius creates a task for the chat after the click, as a cut call can (spaceCreated).
      const late = await spaces.create({ name: arg.name + " " + how + " late", source: { sidebar: conv.uid } });
      made.push(late);
      await S.until(() => late.ownership === "user", 5000);
      await S.sleep(200);
      res.created = { late: late.ownership, followed: followed.ownership };
      return res;
    };
    try {
      return { archive: await trial("archive"), remove: await trial("remove") };
    } finally {
      for (const conv of convs) A.removeTask(conv);
      for (const rec of made) {
        endTask(rec);
        try { if (!rec.gone) spaces.remove(rec); } catch {}
      }
      g.setMode("chat");
    }
  `,
    { name }
  );
  const goesOn = { click: "user", turnEnd: "agent", created: { late: "user", followed: "agent" } };
  assert.deepEqual(out.archive, goesOn, "Archive: the click ends the task the chat follows; once claimed, it goes on as the cut turn ends and as a late task of the chat's ends");
  assert.deepEqual(out.remove, goesOn, "Remove: the same");
});

test("a question being edited when its task is archived, in another window say, closes its editor: its Send can't run the edit and bring the task back", async () => {
  await useMock();
  const out = await chrome(`
    await S.openPanel();
    ${RENAME}
    const conv = await g.newTask();
    try {
      await A.send(conv, { question: "First question" });
      await S.until(() => !conv.busy, 10000);
      const question = () => doc.querySelector(".msg.user");
      await S.until(() => question()?.querySelector('[data-action="edit"]'), 3000);
      question().querySelector('[data-action="edit"]').click();
      await S.until(() => doc.querySelector(".editor textarea"), 3000);
      doc.querySelector(".editor textarea").value = "An edited question";
      const res = { editing: !!doc.querySelector(".editor") };
      // Archived elsewhere: this panel still shows the task.
      A.archiveTask(conv);
      await S.until(() => doc.documentElement.dataset.archived === "true", 3000);
      await S.sleep(100);
      res.after = { editor: !!doc.querySelector(".editor"), archived: !!conv.archivedAt, questions: conv.messages.filter(m => m.role === "user").map(m => m.text), busy: !!conv.busy };
      return res;
    } finally {
      A.removeTask(conv);
      g.setMode("chat");
    }
  `);
  assert.equal(out.editing, true);
  assert.deepEqual(out.after, { editor: false, archived: true, questions: ["First question"], busy: false });
});

test("the sidebar's key in the panel's hints, Close's and the empty chat's, is the one the window bound, in the platform's form: ⌘⇧A on the Mac, Ctrl+Shift+A on Linux and Windows, and another key the same way", async () => {
  const out = await chrome(`
    await S.openPanel();
    const g = win.ucAgentSidebar;
    const doc = S.panelDoc();
    return {
      mac: Services.appinfo.OS === "Darwin",
      pref: Services.prefs.prefHasUserValue("uc.agent-sidebar.shortcut"),
      bound: g.shortcut,
      close: doc.querySelector("#close .kbd").textContent,
      empty: doc.querySelector("#empty .chat-only kbd")?.textContent ?? null,
      other: g.shortcutLabel({ modifiers: "accel,alt", key: "k" }),
      plain: g.shortcutLabel({ modifiers: "control,shift", key: "VK_F2" }),
    };
  `);
  assert.equal(out.pref, false, "the default key, accel,shift+A");
  const want = out.mac ? "⌘⇧A" : "Ctrl+Shift+A";
  assert.equal(out.bound, want);
  assert.equal(out.close, want, "Close's hint");
  assert.equal(out.empty, want, "the empty chat's");
  assert.equal(out.other, out.mac ? "⌘⌥K" : "Ctrl+Alt+K");
  assert.equal(out.plain, out.mac ? "⌃⇧F2" : "Ctrl+Shift+F2");
});

test("an archived task goes as if done once there are more than 60 tasks, even one left in Needs you: it never counts as needing the user; a listed one in Needs you stays", async () => {
  const out = await chrome(`
    const A = win.ucAgentSidebar.AgentService;
    for (const conv of [...A.tasks.values()]) A.removeTask(conv);
    // A task whose answer ends with a question: it waits on the user.
    const waiting = text => {
      const conv = A.createTask({ source: "new" });
      conv.push({ role: "user", text, selection: "", files: [], attachments: [] });
      conv.push({ role: "assistant", text: "Do you want the morning one or the evening one?", state: "done" });
      A.addTask(conv, text);
      A.refreshTask(conv);
      return conv;
    };
    const archived = waiting("Archived while it waited");
    A.archiveTask(archived);
    const listed = waiting("Listed and waiting");
    const more = [];
    try {
      const res = { archived: archived.task.state, listed: listed.task.state };
      // MAX_TASKS is 60: up to it, then one more.
      while (A.tasks.size < 60) {
        const conv = A.createTask({ source: "new" });
        A.addTask(conv, "Another task " + more.length);
        more.push(conv);
      }
      res.at60 = A.tasks.has(archived.uid);
      const one = A.createTask({ source: "new" });
      A.addTask(one, "One more");
      more.push(one);
      res.after = { archived: A.tasks.has(archived.uid), listed: A.tasks.has(listed.uid), size: A.tasks.size };
      return res;
    } finally {
      for (const conv of [archived, listed, ...more]) {
        if (A.tasks.delete(conv.uid)) A.forget(conv);
      }
      A.tasksChanged(null, { now: true });
    }
  `);
  assert.deepEqual([out.archived, out.listed], ["needs", "needs"], "both wait on the user");
  assert.equal(out.at60, true, "nothing goes at 60");
  assert.deepEqual(out.after, { archived: false, listed: true, size: 60 }, "past it, the archived one goes; the listed one in Needs you stays");
});

// --- All tasks' right-click menu, so a right-click on any task offers at
// least Pin and Rename: Pin or Unpin, Rename, then Archive or Unarchive, on
// each row; Pinned at the top of All tasks.

/** What the menu's items say: the ⋯ menu's words, and Pin's own. */
const PIN_TIP = "Keeps the task in Pinned, at the top of All tasks.";
const UNPIN_TIP = "Takes the task out of Pinned.";
const PIN_FULL_TIP = "Pinned holds 20 tasks at most. Unpin one first.";
const RENAME_TIP = "Rename the task";
const RENAME_EXTERNAL_TIP = "Rename the task in the sidebar. The program that runs it keeps its own name.";
const UNARCHIVE_TIP = "Brings the task back to the list.";

test("All tasks' rows have a right-click menu: Pin, Rename, then Archive, in the ⋯ menu's words; Unpin on a pinned task, and Unarchive without Pin on an archived one; the context-menu key and Shift+F10 open it under the row the arrow keys are on, and nothing opens without one; Esc closes the menu and leaves All tasks open, the search keeping the focus", async () => {
  const out = await chrome(
    `
    ${ROW_MENU}
    const A = g.AgentService;
    await S.openPanel();
    const plain = task("Plan a picnic " + arg.run);
    const pinned = task("A pinned plan " + arg.run);
    const archived = task("An old plan " + arg.run);
    const res = {};
    try {
      A.pinTask(pinned);
      A.archiveTask(archived);
      await openDir();
      drawer().querySelector(".asb-dir-archived").click();
      await S.until(() => row(archived.uid), 3000);
      for (const [name, conv] of Object.entries({ plain, pinned, archived })) {
        await rightClick(conv.uid);
        res[name] = items();
        await hide();
      }
      res.dirOpen = g.directoryOpen;
      // The ⋯ menu's Archive says the same of the same task.
      g.showTask(plain);
      const doc = S.panelDoc();
      await S.until(() => g.currentTask === plain && doc.getElementById("title").textContent.includes("Plan a picnic"), 3000);
      doc.getElementById("more").click();
      res.moreTip = doc.getElementById("archive-task").title;
      doc.getElementById("more").click();
      // The keys, from the search field, which has the focus.
      await openDir();
      search().focus();
      press("ContextMenu");
      await S.sleep(300);
      res.noRow = shown();
      press("ArrowDown");
      await S.until(() => drawer().querySelector(".asb-dir-row.active"), 3000);
      const active = drawer().querySelector(".asb-dir-row.active").dataset.task;
      res.active = active === pinned.uid;
      press("ContextMenu");
      await settle(shown, "the context-menu key didn't open it");
      res.key = { under: menu().anchorNode?.dataset?.task === active, first: items()[0]?.label ?? null };
      press("Escape");
      await settle(() => menu().state === "closed", "Esc didn't close it");
      res.esc = { dirOpen: g.directoryOpen, focus: focused() === search() };
      press("F10", { shift: true });
      await settle(shown, "Shift+F10 didn't open it");
      res.shiftF10 = menu().anchorNode?.dataset?.task === active;
      press("Escape");
      await settle(() => menu().state === "closed", "Esc didn't close it");
      return res;
    } finally {
      if (shown()) menu().hidePopup();
      g.closeDirectory();
      for (const conv of [plain, pinned, archived]) A.removeTask(conv);
      g.setMode("chat");
    }
  `,
    { run }
  );
  assert.deepEqual(out.plain, [
    { id: "pin", label: "Pin", disabled: false, tip: PIN_TIP },
    { id: "rename", label: "Rename", disabled: false, tip: RENAME_TIP },
    "-",
    { id: "archive", label: "Archive", disabled: false, tip: "Moves the task to Archived, at the bottom of All tasks." },
  ]);
  assert.deepEqual(out.pinned[0], { id: "pin", label: "Unpin", disabled: false, tip: UNPIN_TIP });
  assert.deepEqual(out.archived, [{ id: "rename", label: "Rename", disabled: false, tip: RENAME_TIP }, "-", { id: "archive", label: "Unarchive", disabled: false, tip: UNARCHIVE_TIP }]);
  assert.equal(out.dirOpen, true, "All tasks stays open around the menu");
  assert.equal(out.moreTip, out.plain[3].tip, "the ⋯ menu's Archive says the same");
  assert.equal(out.noRow, false, "with no row on the arrows, the key opens nothing");
  assert.equal(out.active, true, "the arrows start at the top, in Pinned");
  assert.deepEqual(out.key, { under: true, first: "Unpin" }, "the context-menu key opens the menu under the row the arrows are on");
  assert.deepEqual(out.esc, { dirOpen: true, focus: true }, "Esc closes the menu only");
  assert.equal(out.shiftF10, true, "Shift+F10 too");
});

test("Pin puts a task in Pinned, at the top of All tasks above Needs you, the last pinned first; one that needs the user keeps its tint and orange dot there; Unpin puts it back in its group; Archive unpins, and Unarchive doesn't pin again; a pin outlives a restart, and a tasks file from before pins loads as it was", async () => {
  const out = await chrome(
    `
    ${ROW_MENU}
    const A = g.AgentService;
    await S.openPanel();
    const waiting = task("Pick a date " + arg.run, "Do you want the morning one or the evening one?");
    const listed = task("Pick a room " + arg.run, "Do you want the big one or the small one?");
    const done = task("Book the hall " + arg.run);
    const ours = new Set([waiting.uid, listed.uid, done.uid]);
    // The groups as All tasks shows them, with this test's rows only.
    const groups = () => {
      const out = [];
      for (const el of drawer().querySelectorAll(".asb-dir-group, .asb-dir-row")) {
        if (el.classList.contains("asb-dir-group")) out.push({ group: el.dataset.group, tasks: [] });
        else if (ours.has(el.dataset.task)) out.at(-1).tasks.push(el.dataset.task === waiting.uid ? "waiting" : el.dataset.task === listed.uid ? "listed" : "done");
      }
      return out.filter(gr => gr.tasks.length);
    };
    const look = el => ({ background: win.getComputedStyle(el).backgroundColor, dot: win.getComputedStyle(el.querySelector(".asb-dot")).backgroundColor });
    const res = { states: [waiting.task.state, listed.task.state, done.task.state] };
    let back = null, old = null;
    try {
      await g.newTask();
      await openDir();
      await rightClick(waiting.uid);
      await choose("pin");
      await rightClick(done.uid);
      await choose("pin");
      await S.until(() => V.groupOf(row(done.uid)) === "pinned", 3000);
      res.pinned = groups();
      res.firstGroup = drawer().querySelector(".asb-dir-group")?.dataset.group ?? null;
      res.heading = drawer().querySelector('.asb-dir-group[data-group="pinned"]')?.textContent ?? null;
      res.look = { pinned: look(row(waiting.uid)), listed: look(row(listed.uid)) };
      await rightClick(done.uid);
      await choose("pin");
      await S.until(() => V.groupOf(row(done.uid)) === "done", 3000);
      res.unpinned = groups();
      // Archive a pinned task: it leaves Pinned for Archived, unpinned.
      await rightClick(waiting.uid);
      await choose("archive");
      await S.until(() => !!waiting.archivedAt, 3000);
      res.archived = { pinned: waiting.pinnedAt ?? null, inList: A.taskList().includes(waiting) };
      A.unarchiveTask(waiting);
      await S.until(() => row(waiting.uid) && V.groupOf(row(waiting.uid)) === "needs", 3000);
      res.unarchived = { pinned: waiting.pinnedAt ?? null, group: V.groupOf(row(waiting.uid)) };
      // A restart: the pin is in the tasks file, and comes back with it.
      A.pinTask(done);
      await A.saveTasks();
      const file = await IOUtils.readJSON(A.tasksPath());
      const saved = file.tasks.find(t => t.uid === done.uid);
      res.file = { version: file.version, pinnedAt: saved?.pinnedAt === done.pinnedAt };
      back = A.restoreTask(JSON.parse(JSON.stringify({ ...saved, uid: "restored-" + done.uid, zen: null })));
      res.restored = back.pinnedAt === done.pinnedAt;
      // A file from before pins has no pinnedAt: its task loads as it was.
      const { pinnedAt, ...before } = saved;
      old = A.restoreTask(JSON.parse(JSON.stringify({ ...before, uid: "older-" + done.uid, zen: null })));
      res.older = { pinned: old.pinnedAt ?? null, title: old.title === done.title, messages: old.messages.length, state: old.task.state };
      return res;
    } finally {
      if (shown()) menu().hidePopup();
      g.closeDirectory();
      for (const conv of [back, old]) if (conv) A.forget(conv);
      for (const conv of [waiting, listed, done]) A.removeTask(conv);
      g.setMode("chat");
    }
  `,
    { run }
  );
  assert.deepEqual(out.states, ["needs", "needs", "done"]);
  assert.equal(out.firstGroup, "pinned", "Pinned is the first group");
  assert.equal(out.heading, "Pinned");
  assert.deepEqual(out.pinned, [{ group: "pinned", tasks: ["done", "waiting"] }, { group: "needs", tasks: ["listed"] }], "the last pinned first, above Needs you");
  assert.deepEqual(out.look.pinned, out.look.listed, "a pinned task that needs the user keeps the tint and the orange dot");
  assert.deepEqual(out.unpinned, [{ group: "pinned", tasks: ["waiting"] }, { group: "needs", tasks: ["listed"] }, { group: "done", tasks: ["done"] }], "Unpin puts it back in its group");
  assert.deepEqual(out.archived, { pinned: null, inList: false }, "Archive unpins");
  assert.deepEqual(out.unarchived, { pinned: null, group: "needs" }, "Unarchive doesn't pin again");
  assert.deepEqual(out.file, { version: 1, pinnedAt: true }, "the pin is in the tasks file, whose version stays");
  assert.equal(out.restored, true, "and comes back after a restart");
  assert.deepEqual(out.older, { pinned: null, title: true, messages: 2, state: "done" }, "a task from a file before pins loads as it was");
});

test("Pinned holds 20 tasks: at 20, Pin is shown disabled, with a tooltip that says to unpin one first, and Unpin frees a place; pinned tasks never go with the 60-task cap, which takes the oldest unpinned done ones", async () => {
  const out = await chrome(
    `
    ${ROW_MENU}
    const A = g.AgentService;
    await S.openPanel();
    for (const conv of [...A.tasks.values()]) A.removeTask(conv);
    const pins = [];
    const more = [];
    const res = {};
    try {
      for (let i = 0; i < 20; i++) {
        const conv = task("Pinned " + i + " " + arg.run);
        A.pinTask(conv);
        pins.push(conv);
      }
      const extra = task("One more " + arg.run);
      more.push(extra);
      await g.newTask();
      await openDir();
      await rightClick(extra.uid);
      res.full = items()[0];
      await hide();
      A.pinTask(extra);
      res.refused = extra.pinnedAt ?? null;
      await rightClick(pins[0].uid);
      await choose("pin");
      await rightClick(extra.uid);
      res.freed = items()[0];
      await hide();
      A.pinTask(pins[0]);
      // The cap: 60 unpinned tasks at most, the oldest finished ones going
      // first; the pinned ones, older than all, stay.
      while ([...A.tasks.values()].filter(c => !c.pinnedAt).length < 60) more.push(task("Another " + more.length));
      res.at60 = A.tasks.has(extra.uid);
      more.push(task("The last one"));
      res.after = {
        pinned: pins.filter(c => A.tasks.has(c.uid)).length,
        extra: A.tasks.has(extra.uid),
        unpinned: [...A.tasks.values()].filter(c => !c.pinnedAt).length,
      };
      return res;
    } finally {
      if (shown()) menu().hidePopup();
      g.closeDirectory();
      for (const conv of [...pins, ...more]) {
        if (A.tasks.delete(conv.uid)) A.forget(conv);
      }
      A.tasksChanged(null, { now: true });
      g.setMode("chat");
    }
  `,
    { run }
  );
  assert.deepEqual(out.full, { id: "pin", label: "Pin", disabled: true, tip: PIN_FULL_TIP }, "at 20, Pin is disabled and says why");
  assert.equal(out.refused, null, "and AgentService pins no 21st");
  assert.deepEqual(out.freed, { id: "pin", label: "Pin", disabled: false, tip: PIN_TIP }, "Unpin frees a place");
  assert.equal(out.at60, true, "nothing goes at 60 unpinned");
  assert.deepEqual(out.after, { pinned: 20, extra: false, unpinned: 60 }, "past it, the oldest unpinned done task goes, and every pinned one stays");
});

// IME_KEYS's two kinds of keys, written out: that list is sidebar-ime.test.mjs's.
for (const [label, realKeys] of [
  ["keys marked as the IME's", false],
  ["the keys themselves, composing", true],
]) {
  test(`Rename in All tasks' menu edits the row's name in place, as the ⋯ menu's Rename does, with ${label}: the name is selected in a field; an IME composition's Enter and Esc only compose; Enter keeps the new name and Esc the old one; a click outside keeps it; an empty one gives the task its own title back; the list changing meanwhile keeps the field; the name shows in the row, the header and the search`, async () => {
    const out = await chrome(
      `
      ${ROW_MENU}
      ${IME}
      const A = g.AgentService;
      await S.openPanel();
      const conv = task("Plan a trip " + arg.run);
      const other = task("Something else " + arg.run);
      const doc = S.panelDoc();
      const header = () => doc.getElementById("title").textContent;
      const calls = [];
      const rename = A.renameTask;
      A.renameTask = function (c, name) {
        calls.push(name);
        return rename.call(this, c, name);
      };
      const res = {};
      const start = async () => {
        await openDir();
        await rightClick(conv.uid);
        await choose("rename");
        await S.until(() => field(conv.uid), 3000);
      };
      try {
        g.showTask(conv);
        await start();
        const f = field(conv.uid);
        res.field = { value: f.value, selected: f.selectionStart === 0 && f.selectionEnd === f.value.length, focused: focused() === f, placeholder: f.placeholder, label: f.getAttribute("aria-label") };
        // The list changes meanwhile: the field stays, with what it holds.
        f.value = "Trip to";
        other.task = { ...other.task, since: Date.now() };
        A.tasksChanged(null, { now: true });
        await S.sleep(200);
        res.kept = { same: field(conv.uid) === f, value: f.value, focused: focused() === f };
        // A composition: its Enter commits the words, and its Esc cancels them.
        f.setSelectionRange(f.value.length, f.value.length);
        compose(" 京都");
        commitWith(" 京都");
        await S.sleep(100);
        res.composed = { open: !!field(conv.uid), value: f.value, calls: calls.length };
        compose("x");
        cancelWithEscape();
        await S.sleep(100);
        res.cancelled = { open: !!field(conv.uid), value: f.value, calls: calls.length };
        // Enter keeps it: the row, the header and a search show it.
        pressKey("Enter");
        await S.until(() => !field(conv.uid), 3000);
        // The header renders its name in its next frame.
        await S.until(() => header() === nameOf(conv.uid), 3000).catch(() => {});
        res.enter = { name: nameOf(conv.uid), header: header(), calls: [...calls], dirOpen: g.directoryOpen, focus: focused() === search() };
        const input = search();
        input.value = "京都";
        input.dispatchEvent(new win.Event("input", { bubbles: true }));
        await S.until(() => !row(other.uid), 3000);
        res.found = !!row(conv.uid);
        input.value = "";
        input.dispatchEvent(new win.Event("input", { bubbles: true }));
        await S.until(() => row(other.uid), 3000);
        // Esc leaves it as it was, and All tasks open.
        await start();
        field(conv.uid).value = "Not this one";
        pressKey("Escape");
        await S.until(() => !field(conv.uid), 3000);
        res.esc = { name: nameOf(conv.uid), calls: calls.length, dirOpen: g.directoryOpen };
        // A click outside keeps it.
        await start();
        field(conv.uid).value = "Kept by a click";
        search().focus();
        await S.until(() => !field(conv.uid), 3000);
        await S.until(() => header() === nameOf(conv.uid), 3000).catch(() => {});
        res.blur = { name: nameOf(conv.uid), header: header() };
        // An empty one gives the task its own title back.
        await start();
        field(conv.uid).value = "";
        pressKey("Enter");
        await S.until(() => !field(conv.uid), 3000);
        res.empty = { name: nameOf(conv.uid), own: conv.title, userTitle: conv.userTitle };
        return res;
      } finally {
        A.renameTask = rename;
        if (shown()) menu().hidePopup();
        g.closeDirectory();
        A.removeTask(conv);
        A.removeTask(other);
        g.setMode("chat");
      }
    `,
      { run, realKeys }
    );
    assert.deepEqual(out.field, { value: `Plan a trip ${run}`, selected: true, focused: true, placeholder: `Plan a trip ${run}`, label: "Task name" });
    assert.deepEqual(out.kept, { same: true, value: "Trip to", focused: true }, "the list's changes keep the field");
    assert.deepEqual(out.composed, { open: true, value: "Trip to 京都", calls: 0 }, "a composition's Enter only commits it");
    assert.deepEqual(out.cancelled, { open: true, value: "Trip to 京都", calls: 0 }, "and its Esc only cancels it");
    assert.deepEqual(out.enter, { name: "Trip to 京都", header: "Trip to 京都", calls: ["Trip to 京都"], dirOpen: true, focus: true }, "Enter keeps the name, through AgentService.renameTask");
    assert.equal(out.found, true, "a search finds the new name");
    assert.deepEqual(out.esc, { name: "Trip to 京都", calls: 1, dirOpen: true }, "Esc leaves the name as it was, and All tasks open");
    assert.deepEqual(out.blur, { name: "Kept by a click", header: "Kept by a click" }, "a click outside keeps it");
    assert.deepEqual(out.empty, { name: `Plan a trip ${run}`, own: `Plan a trip ${run}`, userTitle: null }, "an empty name gives the task its own title back");
  });
}

test("a task another program drives has Pin and Rename in All tasks' menu, and Archive once it ended, as the ⋯ menu has it; its Rename names it in the sidebar only, its zenius task keeping its program's name; pinned, it stays in Pinned while zenius's feed keeps it, through a restart as an archive does; and tasks that share an id share no marks: it takes none of an earlier task's, and a new task given its id later none of its own", async () => {
  const name = `UI row menu external ${run}`;
  const { id } = await h.createSpace({ name });
  const out = await chrome(
    `
    ${EXTERNAL}
    ${ROW_MENU}
    await S.openPanel();
    const uid = "ext-" + arg.id;
    const created = Date.now() - 60000;
    const entry = { space: arg.id, name: arg.name, kind: "task", source: { terminal: "laptop/t5x", agent: "Claude Code" }, state: "working", createdAt: created, updatedAt: created };
    entries.set(arg.id, entry);
    // An earlier task's pin and name under the same id, as a profile the
    // suite keeps between runs has them (the Mac's): space ids repeat from
    // run to run there, and marks go by a task's id and start.
    const earlier = created - 86400000;
    A.marks.pin(arg.id, earlier, earlier + 1000);
    A.marks.label(arg.id, earlier, "An earlier task's name");
    // The feed can also drop it, as the core's does a task it forgot.
    const gone = new Set();
    const withEntries = spaces.feed;
    spaces.feed = () => withEntries().filter(e => !gone.has(e.space));
    ext.sync();
    const res = {};
    try {
      await g.newTask();
      await openDir();
      await S.until(() => unfoldExternal() && row(uid), 3000);
      res.listed = { name: nameOf(uid), group: V.groupOf(row(uid)) };
      await rightClick(uid);
      res.running = items();
      await hide();
      // Rename: the sidebar's own name for it.
      await rightClick(uid);
      await choose("rename");
      await S.until(() => field(uid), 3000);
      field(uid).value = "My label";
      press("Enter");
      await S.until(() => !field(uid), 3000);
      const t = A.taskByUid(uid);
      res.renamed = { row: nameOf(uid), title: t.title, zen: spaces.peek(arg.id)?.name ?? null };
      ext.sync();
      res.afterSync = nameOf(uid);
      // Pin: in Pinned while the feed keeps it.
      await rightClick(uid);
      await choose("pin");
      await S.until(() => V.groupOf(row(uid)) === "pinned", 3000);
      ext.sync();
      res.pinned = V.groupOf(row(uid));
      // Ended: Archive is there, as in the ⋯ menu.
      entries.set(arg.id, { ...entry, state: "done", ended: "finished", endedAt: Date.now(), updatedAt: Date.now() });
      ext.sync();
      await S.until(() => A.taskByUid(uid)?.task.state === "done", 3000);
      await rightClick(uid);
      res.ended = items();
      await hide();
      // A restart: the pin and the name are in the tasks file, by the task's
      // id and start, and come back from it; a new task with the same id
      // doesn't take them.
      await A.saveTasks();
      const file = await IOUtils.readJSON(A.tasksPath());
      // A task's marks go by its id and start: this task's, and beside them
      // the earlier task's, as they were.
      const marksOf = (list, start) => (list ?? []).filter(m => m.space === arg.id && m.createdAt === start);
      res.file = {
        pinned: marksOf(file.pinned, created).map(p => ({ at: typeof p.at })),
        labels: marksOf(file.labels, created).map(l => ({ label: l.label })),
        earlier: { pinned: marksOf(file.pinned, earlier).length, labels: marksOf(file.labels, earlier).length },
      };
      const marks = new A.marks.constructor();
      marks.restore(file);
      res.restart = { pinned: typeof marks.pinnedAtOf(arg.id, created), label: marks.labelOf(arg.id, created) };
      const reused = Date.now();
      res.reused = { pinned: marks.pinnedAtOf(arg.id, reused), label: marks.labelOf(arg.id, reused) };
      // The feed drops it: it leaves All tasks, and Pinned counts it no more.
      gone.add(arg.id);
      ext.sync();
      await S.until(() => !row(uid), 3000);
      res.dropped = A.directoryList().filter(c => c.pinnedAt).some(c => c.uid === uid);
      return res;
    } finally {
      if (shown()) menu().hidePopup();
      g.closeDirectory();
      spaces.feed = withEntries;
      restoreFeed();
      // A profile the suite keeps between runs keeps none of these marks.
      for (const start of [earlier, created]) {
        A.marks.unpin(arg.id, start);
        A.marks.label(arg.id, start, null);
      }
      await A.saveTasks();
      g.setMode("chat");
    }
  `,
    { id, name, run }
  );
  assert.deepEqual(out.listed, { name, group: "external" }, "an earlier task's pin and name under the same id aren't its: it's in External agents, not Pinned");
  assert.deepEqual(out.running, [
    { id: "pin", label: "Pin", disabled: false, tip: PIN_TIP },
    { id: "rename", label: "Rename", disabled: false, tip: RENAME_EXTERNAL_TIP },
  ], "while its program runs it: Pin and Rename, no Archive");
  assert.deepEqual(out.renamed, { row: "My label", title: name, zen: name }, "Rename names it in the sidebar; the zenius task keeps its program's name");
  assert.equal(out.afterSync, "My label", "and the feed's next word keeps the sidebar's name");
  assert.equal(out.pinned, "pinned", "pinned, it stays in Pinned while the feed keeps it");
  assert.deepEqual(out.ended.map(i => (i === "-" ? i : i.label)), ["Unpin", "Rename", "-", "Archive"], "once it ended, Archive");
  assert.deepEqual(
    out.file,
    { pinned: [{ at: "number" }], labels: [{ label: "My label" }], earlier: { pinned: 1, labels: 1 } },
    "the tasks file keeps the pin and the name by the task's id and start, beside the earlier task's"
  );
  assert.deepEqual(out.restart, { pinned: "number", label: "My label" }, "they come back after a restart");
  assert.deepEqual(out.reused, { pinned: null, label: null }, "a new task given the same id takes neither");
  assert.equal(out.dropped, false, "once the feed drops it, Pinned counts it no more");
});

// A task another program drives, in the feed the test controls (EXTERNAL),
// and what a test of its Rename needs.
const EXTERNAL_ROW = `
  const uid = "ext-" + arg.id;
  const created = Date.now() - 60000;
  const entry = { space: arg.id, name: arg.name, kind: "task", source: { terminal: "laptop/t5x", agent: "Claude Code" }, state: "working", createdAt: created, updatedAt: created };
  entries.set(arg.id, entry);
  ext.sync();
  // Its program renames it: the feed's next word has the new name.
  const programNames = name => {
    entries.set(arg.id, { ...entry, name, updatedAt: Date.now() });
    ext.sync();
  };
  // The list after the feed's word: All tasks renders afresh as it opens.
  const settled = async () => {
    await S.until(() => A.taskByUid(uid)?.title === entries.get(arg.id).name, 3000);
    g.closeDirectory();
    await openDir();
    await S.until(() => unfoldExternal() && row(uid), 3000);
  };
  // Rename from the row's menu; Enter, or a click outside (the search takes the focus).
  const rename = async (id, how, value = null) => {
    await rightClick(id);
    await choose("rename");
    await S.until(() => field(id), 3000);
    if (value !== null) field(id).value = value;
    if (how === "enter") press("Enter");
    else search().focus();
    await S.until(() => !field(id), 3000);
  };
`;

test("a sidebar name with emoji is kept whole: a name of 54 characters, 94 UTF-16 units, and one cut at 80 characters, 159 units, stay through the feed's next word, in the tasks file, and after a restart", async () => {
  const name = `UI row menu emoji ${run}`;
  const { id } = await h.createSpace({ name });
  try {
    const out = await chrome(
      `
      ${EXTERNAL}
      ${ROW_MENU}
      ${EXTERNAL_ROW}
      await S.openPanel();
      const res = [];
      try {
        await g.newTask();
        await openDir();
        await S.until(() => unfoldExternal() && row(uid), 3000);
        for (const typed of ["Weekly report " + "🔥".repeat(40), "🔥".repeat(100)]) {
          await rename(uid, "enter", typed);
          const label = nameOf(uid);
          ext.sync();
          await settled();
          await A.saveTasks();
          const marks = new A.marks.constructor();
          marks.restore(await IOUtils.readJSON(A.tasksPath()));
          res.push({
            chars: Array.from(label).length,
            units: label.length,
            cut: label.endsWith("…"),
            afterSync: nameOf(uid) === label,
            kept: A.marks.labelOf(arg.id, created) === label,
            restart: marks.labelOf(arg.id, created) === label,
          });
        }
        return res;
      } finally {
        if (shown()) menu().hidePopup();
        g.closeDirectory();
        A.marks.label(arg.id, created, null);
        restoreFeed();
        g.setMode("chat");
      }
    `,
      { id, name, run }
    );
    assert.deepEqual(out, [
      { chars: 54, units: 94, cut: false, afterSync: true, kept: true, restart: true },
      { chars: 80, units: 159, cut: true, afterSync: true, kept: true, restart: true },
    ], "the sidebar's name is kept as Rename showed it");
  } finally {
    await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
  }
});

test("a Rename left as it was names nothing: Enter or a click outside on a program's task's name keeps no name of the sidebar's, so its program's later names show; its program's own name typed in clears the sidebar's; a task of the user's left as it was isn't renamed at all", async () => {
  const name = `UI row menu as it was ${run}`;
  const { id } = await h.createSpace({ name });
  try {
    const out = await chrome(
      `
      ${EXTERNAL}
      ${ROW_MENU}
      ${EXTERNAL_ROW}
      await S.openPanel();
      const own = task("Plan a picnic " + arg.run);
      const marked = () => ({ label: A.marks.labelOf(arg.id, created), row: nameOf(uid) });
      const res = {};
      const renameTask = A.renameTask;
      const calls = [];
      try {
        await g.newTask();
        await openDir();
        await S.until(() => unfoldExternal() && row(uid) && row(own.uid), 3000);
        await rename(uid, "enter");
        res.enter = marked();
        await rename(uid, "blur");
        res.blur = marked();
        programNames(arg.name + " v2");
        await settled();
        res.followed = marked();
        await rename(uid, "enter", "Mine");
        programNames(arg.name + " v3");
        await settled();
        res.mine = marked();
        await rename(uid, "enter", arg.name + " v3");
        res.cleared = marked();
        programNames(arg.name + " v4");
        await settled();
        res.followsAgain = marked();
        // The user's own task: nothing to rename, and nothing done.
        A.renameTask = function (conv, value) {
          calls.push(value);
          return renameTask.call(this, conv, value);
        };
        await rename(own.uid, "enter");
        await rename(own.uid, "blur");
        res.own = { calls, user: own.userTitle ?? null, row: nameOf(own.uid) };
        return res;
      } finally {
        A.renameTask = renameTask;
        if (shown()) menu().hidePopup();
        g.closeDirectory();
        A.marks.label(arg.id, created, null);
        A.removeTask(own);
        restoreFeed();
        g.setMode("chat");
      }
    `,
      { id, name, run }
    );
    assert.deepEqual(out.enter, { label: null, row: name }, "Enter on the program's name keeps no name of the sidebar's");
    assert.deepEqual(out.blur, { label: null, row: name }, "nor does a click outside");
    assert.deepEqual(out.followed, { label: null, row: `${name} v2` }, "so the program's later name shows");
    assert.deepEqual(out.mine, { label: "Mine", row: "Mine" }, "a name of the user's stays over the program's");
    assert.deepEqual(out.cleared, { label: null, row: `${name} v3` }, "the program's own name typed in clears the sidebar's");
    assert.deepEqual(out.followsAgain, { label: null, row: `${name} v4` }, "and the program's names show again");
    assert.deepEqual(out.own, { calls: [], user: null, row: `Plan a picnic ${run}` }, "a task of the user's left as it was isn't renamed");
  } finally {
    await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
  }
});

test("the self-check's window has no row menu: a right-click on a row of its All tasks, or the context-menu key or Shift+F10 on the row the arrows are on, opens nothing; AgentService pins, unpins and names none of its tasks; the user's tasks file stays as it was, byte for byte, and their All tasks has no pin", async () => {
  const out = await chrome(`
    const g = win.ucAgentSidebar;
    const A = g.AgentService;
    const SC = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/selfcheck.sys.mjs");
    const WINDOW_URL = "chrome://userscripts/content/zenius/selfcheck/window.xhtml";
    await S.openPanel();
    const pins = () => A.directoryList().filter(c => c.pinnedAt).map(c => c.uid);
    const res = { pinsBefore: pins() };
    // The user's tasks file as it stands, to compare byte for byte.
    await A.saveTasks();
    const before = await IOUtils.read(A.tasksPath());
    // The runner's window, filled as the runner has it (the sidebar's prepare).
    const w = Services.ww.openWindow(null, WINDOW_URL, "_blank", "chrome,dialog=no,resizable", null);
    try {
      await S.until(() => w.document?.documentURI === WINDOW_URL && w.document.readyState === "complete", 10000);
      const scope = await SC.prepare(w);
      const wg = w.ucAgentSidebar;
      w.document.getElementById("sidebar").contentDocument.getElementById("dir").click();
      await S.until(() => wg.directoryOpen && wg.directory?.drawer.querySelector(".asb-dir-row[data-task]"), 10000);
      const drawer = wg.directory.drawer;
      const row = drawer.querySelector(".asb-dir-row[data-task]");
      const uid = row.dataset.task;
      const menus = () => [...w.document.querySelectorAll("menupopup")].filter(m => m.state !== "closed").length;
      // A right-click on the row.
      const box = row.getBoundingClientRect();
      const x = box.left + 24, y = box.top + box.height / 2;
      const click = new w.MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y, screenX: w.mozInnerScreenX + x, screenY: w.mozInnerScreenY + y });
      row.dispatchEvent(click);
      // The keys, on the row the arrows are on.
      const key = (k, shiftKey = false) => drawer.querySelector(".asb-dir-search input").dispatchEvent(new w.KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true, cancelable: true }));
      key("ArrowDown");
      await S.until(() => drawer.querySelector(".asb-dir-row.active"), 3000);
      key("ContextMenu");
      key("F10", true);
      await S.sleep(300);
      res.window = {
        rows: drawer.querySelectorAll(".asb-dir-row[data-task]").length,
        active: drawer.querySelector(".asb-dir-row.active")?.dataset.task === uid,
        menu: !!w.document.getElementById("zenius-sidebar-directory-menu"),
        open: menus(),
        taken: click.defaultPrevented,
      };
      // Nor does AgentService pin, unpin or name one of its tasks.
      const conv = A.taskByUid(uid, scope);
      A.pinTask(conv);
      A.unpinTask(conv);
      A.labelTask(conv, "Not the user's");
      res.store = { scoped: conv.scope === scope, pinned: conv.pinnedAt ?? null, name: conv.userTitle ?? null, canPin: A.canPin(scope) };
    } finally {
      SC.cleanup();
      w.close();
    }
    // The save comes 1 s after a change: wait past it.
    await S.sleep(1500);
    const after = await IOUtils.read(A.tasksPath());
    res.file = before.length === after.length && before.every((b, i) => b === after[i]);
    res.pinsAfter = pins();
    res.userMenu = win.document.getElementById("zenius-sidebar-directory-menu")?.state ?? "closed";
    return res;
  `);
  assert.deepEqual(out.window, { rows: 1, active: true, menu: false, open: 0, taken: false }, "the self-check's All tasks has no row menu: neither the right-click nor the keys open one");
  assert.deepEqual(out.store, { scoped: true, pinned: null, name: null, canPin: false }, "AgentService pins, unpins and names none of its tasks");
  assert.equal(out.file, true, "the user's tasks file stays as it was, byte for byte");
  assert.deepEqual(out.pinsAfter, out.pinsBefore, "their All tasks has the pins it had");
  assert.equal(out.userMenu, "closed", "and their own window opens no menu either");
});
