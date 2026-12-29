// zenius's agent sidebar (docs/agent-sidebar.md), headless: the tasks' names
// and the list. Renaming a task, the user's name for it winning, and what a
// Rename means to scripts; a chat's rounds, which are one task to the user by
// one name; Remove and Archive, and where an archived task goes;
// Pin and Pinned; and All tasks' right-click menu, on a program's task too,
// but none in the self-check's window. The shared setup is in
// sidebar-lib.mjs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connect } from "../../scripts/lib/rpc.mjs";
import { iso } from "./lib.mjs";
import { agentsFrom, chrome, CLI, config, dir, EXTERNAL, h, IME, otherScript, ownMock, PREF, ROW_MENU, run, startSidebar, stopSidebar, useAdapterMock, useMock } from "./sidebar-lib.mjs";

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

test("renaming a task: More's Rename task, or a double-click on the header's name, makes the name a field; Enter or a click outside keeps it, Esc leaves it as it was, and an empty one goes back to the task's own title; the name shows at once in the header, the directory and its search, and where zenius names the task, its tabs' tags and Watch's hint, while the zenius task keeps the name its agent gave it; it's saved with the task", async () => {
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
      await S.until(() => tag() === "Trip to Kyoto", 5000);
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
      await S.until(() => tag() === arg.name && hint()?.includes(arg.name), 5000);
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
  assert.deepEqual(out.renamed, { header: KYOTO, field: false, user: KYOTO, own: name, zen: name, tag: KYOTO, focus: true }, "Enter keeps it, in one line, and the zenius task's tabs' tags show it; the task keeps its agent's name for it");
  assert.deepEqual(out.directory, { name: KYOTO, tip: KYOTO, found: true }, "the directory's row, its tooltip and its search");
  assert.deepEqual(out.dblclick, { field: true, value: KYOTO });
  assert.deepEqual(out.escaped, { header: KYOTO, field: false, user: KYOTO, own: name, zen: name, tag: KYOTO }, "Esc leaves it as it was");
  assert.equal(out.watched, iso(KYOTO), "Watch's hint names the task by its new name");
  assert.deepEqual(out.emptied, { header: name, field: false, user: null, own: name, zen: name, tag: name, hint: iso(name) }, "an empty name, kept by a click outside, goes back to the task's own title, there too");
  assert.deepEqual(out.saved, { user: KYOTO, own: name }, "saved with the task");
  assert.deepEqual(out.restored, { header: KYOTO, user: KYOTO, own: name }, "and back with it");
});

test("the user's name for a task wins: its first question, the agent's name for the zenius task its open starts, and a name the agent gives that task later (as a claim does) leave it, and zenius shows the user's for the task, which keeps its agent's; a task a script or a terminal agent drives, and a Chat chat, have no Rename", async () => {
  await useMock();
  const name = `Book a table ${run}`;
  const later = `The agent's new name ${run}`;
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
        const tag = () => A.zenius().pages.tabsOf(rec)[0]?.querySelector(".tab-content")?.getAttribute("zenius-task-name") ?? null;
        await S.until(() => tag() === "My errand", 5000);
        res.asked = { header: header(), user: conv.userTitle ?? null, own: conv.title, zen: rec.name, tag: tag(), listed: A.tasks.has(conv.uid) };
        // A later name from the agent, as spaces.claim gives one.
        await A.zenius().spaces.rename(rec, arg.later);
        await S.sleep(200);
        res.claimed = { header: header(), zen: rec.name, tag: tag() };
        // The user's next Rename: that name is no old Rename to give back.
        A.renameTask(conv, "My other errand");
        await S.until(() => header() === "My other errand" && tag() === "My other errand", 5000);
        res.again = { header: header(), zen: rec.name, tag: tag() };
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
      { name, id, ext, later }
    );
    assert.deepEqual(out.menu, ["new-task", "rename-task", "close"], "a new task can be named before its first question");
    assert.deepEqual(out.named, { header: "My errand", user: "My errand" });
    assert.deepEqual(out.asked, { header: "My errand", user: "My errand", own: name, zen: name, tag: "My errand", listed: true }, "the first question and the agent's name for its zenius task leave the user's name, which zenius shows for the task");
    assert.deepEqual(out.claimed, { header: "My errand", zen: later, tag: "My errand" }, "a later name from the agent is its zenius task's, and shows nowhere");
    assert.deepEqual(out.again, { header: "My other errand", zen: later, tag: "My other errand" }, "nor does the user's next Rename take it away");
    assert.deepEqual(out.external, { menu: ["new-task", "close"], field: false, header: ext, user: null }, "a task another program drives has no Rename");
    assert.deepEqual(out.chat, { menu: ["new-chat", "close"], field: false }, "nor has a Chat chat");
  } finally {
    await h.call("spaces.finish", { space: id, keep: [] }).catch(() => {});
  }
});

// A chat's rounds: a finish ends a round, and a later round's open starts a
// zenius task of its own. The user has one task all along, by one name.
const ROUNDS = `
  ${RENAME}
  const M = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
  const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
  const spaces = A.zenius().spaces;
  const UI = A.zeniusUI();
  const strip = win.document.getElementById("zenius-agents-strip");
  const tagOf = rec => A.zenius().pages.tabsOf(rec)[0]?.querySelector(".tab-content")?.getAttribute("zenius-task-name") ?? null;
  const N = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/notices.sys.mjs");
  const B = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/badges.sys.mjs");
  /** The hold card in the task's page and the Agents Space's badge, as the user reads them: ui.state has each task's own name in both. */
  const pillOf = rec => N.noticeText(A.zenius().pages.tabsOf(rec)[0], "zenius-control");
  const badgeOf = rec => B.spaceBadge(rec.uuid);
  /** The name of the task's row in zenius's own tasks panel. */
  const panelRow = rec => UI.tasks().find(row => row.id === rec.id)?.name ?? null;
  /** The name of the chat's row in All tasks. */
  const listed = async conv => {
    if (!g.directoryOpen) g.toggleDirectory();
    await S.until(() => g.directoryOpen && V.row(conv.uid), 5000);
    const name = V.row(conv.uid).querySelector(".asb-dir-rt b")?.textContent ?? null;
    g.closeDirectory();
    return name;
  };
  /** The tasks All tasks lists: the chats', and other programs' ("ext-<id>"). */
  const inAllTasks = () => A.directoryList().map(task => task.uid);
  /** What Watch's hint says of the task, from a watch that ends again. */
  const watched = async conv => {
    await g.watch(conv);
    const name = await S.until(() => strip.querySelector(".zenius-strip-name")?.textContent, 5000);
    await g.stopWatching();
    return name;
  };
  /** The turn is over, and the panel has drawn it. */
  const settled = conv => S.until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant" && header() === M.taskName(conv), 60000);
  /** A Work chat with its first question, once round one is over. */
  const start = async text => {
    const conv = A.tasks.get(await startWorkChat(win, { text, source: "new" }));
    await settled(conv);
    return conv;
  };
  /** The user's next message in the chat, once its turn is over. */
  const reply = async (conv, text) => {
    const asked = () => conv.messages.filter(m => m.role === "user").length;
    const n = asked();
    g.showTask(conv);
    await S.until(() => g.currentTask === conv && V.pdoc(), 5000);
    V.send(text);
    await S.until(() => asked() > n, 5000);
    await settled(conv);
  };
  /**
   * Every name zenius shows for the chat's zenius tasks from now on, as each
   * of its events has reached every listener: what a paint could show. The
   * UI hears of a new task before the sidebar names it, in the same step.
   */
  const shownNames = conv => {
    const names = new Set();
    const off = A.zenius().addEventListener((event, params) => {
      const rec = typeof params?.space === "number" ? spaces.peek(params.space) : null;
      if (rec?.source?.sidebar === conv.uid) {
        win.queueMicrotask(() => [panelRow(rec), tagOf(rec)].forEach(name => name && names.add(name)));
      }
    });
    return { names, off };
  };
  /** The chat goes, with every zenius task it started. */
  const dropChat = conv => {
    if (!conv) return;
    for (const rec of spaces.records()) {
      if (rec.id === conv.zen?.id || rec.source?.sidebar === conv.uid) endTask(rec);
    }
    if (A.tasks.has(conv.uid)) A.removeTask(conv);
  };
  const cleanUp = async (...convs) => {
    g.closeDirectory();
    await g.stopWatching().catch(() => {});
    for (const conv of convs) dropChat(conv);
    g.setMode("chat");
  };
`;
/** What one of the SDK's calls that find a task reaches by this name in another program's script: the task's id, else the error's code, with the id it names. */
const reach = (how, name) => otherScript(`try { return (await ${how}(arg)).id; } catch (e) { return e.code + (e.data?.spaceId ? " " + e.data.spaceId : ""); }`, name);
/** End these tasks, leaving nothing of them. */
const finishAll = ids => Promise.all(ids.map(space => h.call("spaces.finish", { space, keep: [] }).catch(() => {})));

test("a Rename only shows, and scripts go by the name the agent gave its task: taskSpace, takeOverTaskSpace and claimTaskSpace reach it by that name, whatever the Rename, a second one or none, and a new task can't take it; a Rename with the words of another live task, of another chat or of one of the user's Spaces shows as typed, with no number, and is looked up nowhere: each script still finds its own", async () => {
  await useAdapterMock();
  const names = {
    own: `Plan a route ${run}`,
    mine: `My errand ${run}`,
    script: `sidebar script task ${run}`,
    chat: `Ferry times ${run}`,
    chatTask: `Ferry timetable ${run}`,
    space: `Sidebar rename space ${run}`,
  };
  const { id: script } = await h.createSpace({ name: names.script, source: { agent: "script", folder: "zenius-eval" } });
  const space = await h.userSpace(names.space);
  const made = [];
  const uids = [];
  const inChats = (code, arg) => chrome(`${ROUNDS} const [conv, other] = arg.uids.map(uid => A.tasks.get(uid)); const rec = A.zenRecord(conv); ${code}`, { ...arg, uids });
  try {
    const chats = await chrome(
      `
      await S.openPanel();
      ${ROUNDS}
      const conv = await start("OPENSTAY:" + arg.own);
      // Another chat, whose second round's task shows the chat's name.
      const other = await start("ROUND:" + arg.chat);
      await reply(other, "OPENSTAY:" + arg.chatTask);
      return { uids: [conv.uid, other.uid], task: conv.zen.id, otherTask: other.zen.id };
    `,
      names
    );
    uids.push(...chats.uids);
    const rename = name =>
      inChats(
        `
        A.renameTask(conv, arg.name);
        g.showTask(conv);
        const shown = arg.name || arg.own;
        await S.until(() => tagOf(rec) === shown && header() === shown, 5000);
        return { header: header(), row: await listed(conv), panel: panelRow(rec), tag: tagOf(rec), task: rec.name };
      `,
        { name, own: names.own }
      );
    const all = name => ({ header: name, row: name, panel: name, tag: name, task: names.own });
    /** reach, with each task taskSpace starts kept for the end. */
    const lookUp = async (how, name) => {
      const found = await reach(how, name);
      if (typeof found === "number" && ![script, space, chats.task, chats.otherTask].includes(found)) made.push(found);
      return found;
    };

    assert.deepEqual(await rename(names.mine), all(names.mine), "the Rename shows everywhere, and the zenius task keeps its agent's name");
    assert.equal(await lookUp("taskSpace", names.own), chats.task, "the agent's name still reaches the task");
    assert.equal(await lookUp("takeOverTaskSpace", names.mine), "ZEN_TASK_SPACE_NOT_FOUND", "the Rename reaches nothing");
    assert.equal(await lookUp("claimTaskSpace", names.mine), "ZEN_TASK_SPACE_NOT_FOUND");
    const fresh = await lookUp("taskSpace", names.mine);
    assert.ok(made.includes(fresh), `taskSpace(the Rename) starts a task of the script's own, as any new name does: ${fresh}`);

    // A second Rename, with the words of a script's task.
    assert.deepEqual(await rename(names.script), all(names.script), "as typed, with no number, though another live task has the name");
    assert.equal(await lookUp("taskSpace", names.script), script, "the script's task keeps its name to itself");
    assert.equal(await lookUp("taskSpace", names.own), chats.task);
    // So a script goes on in the renamed task by its id, or by its agent's
    // name for it: each call gives it that very task, and starts none.
    const resumed = await otherScript(
      `const live = async () => (await listTaskSpaces()).map(task => task.id).sort((a, b) => a - b);
       const before = await live();
       const found = [];
       for (const nameOrId of arg) found.push({ id: (await taskSpace(nameOrId)).id, live: await live() });
       return { before, found };`,
      [chats.task, names.own]
    );
    assert.ok([chats.task, script].every(id => resumed.before.includes(id)), `both tasks are live: ${resumed.before}`);
    assert.deepEqual(resumed.found, Array(2).fill({ id: chats.task, live: resumed.before }), "by its id, then by its agent's name");
    // Of another chat, whose own task has another name.
    assert.deepEqual(await rename(names.chat), all(names.chat));
    const words = await lookUp("taskSpace", names.chat);
    assert.ok(made.includes(words), `a name two chats show is neither's task: ${words}`);
    assert.equal(await lookUp("taskSpace", names.chatTask), chats.otherTask, "each chat's task by its own agent's name");
    assert.equal(await lookUp("taskSpace", names.own), chats.task);
    // Of one of the user's Spaces.
    assert.deepEqual(await rename(names.space), all(names.space));
    assert.equal(await lookUp("taskSpace", names.space), `ZEN_TASK_SPACE_NAME_IN_USE ${space}`, "the Space's name is the user's Space's");
    assert.equal(await lookUp("taskSpace", names.own), chats.task);
    // A new task can't take the agent's name: a client's is refused, and
    // another chat's agent gets it with a number.
    await assert.rejects(h.call("spaces.create", { name: names.own }), e => e.code === "ZEN_TASK_SPACE_NAME_IN_USE" && e.data?.spaceId === chats.task);
    const third = await inChats(`const c = await start("OPENSTAY:" + arg.own); return { uid: c.uid, task: A.zenRecord(c).name, header: header() };`, { own: names.own });
    uids.push(third.uid);
    assert.deepEqual([third.task, third.header], [`${names.own} 2`, `${names.own} 2`]);

    // Cleared: the chat's own name again. The task never lost its agent's.
    assert.deepEqual(await rename(""), all(names.own));
    assert.equal(await lookUp("taskSpace", names.own), chats.task);

    // Renamed again, with the task in the user's hands, then ended: the
    // script takes it back, and claims it, by the agent's name. The claim's
    // prompt names it as the user knows it.
    assert.deepEqual(await rename(names.mine), all(names.mine));
    await inChats(`spaces.setOwnership(rec, "agentDelegatedToUser", { reason: "manual_takeover", source: "agent" }); return true;`);
    assert.equal(await lookUp("takeOverTaskSpace", names.own), chats.task);
    await inChats(`
      UI.stopByUser(rec);
      A.__claims = [];
      A.__claimsOff = A.zenius().addEventListener((event, params) => { if (event === "claimAsked") A.__claims.push(params.name); });
      return true;
    `);
    const [claimed, answered] = await Promise.all([lookUp("claimTaskSpace", names.own), h.call("dev.answerClaim", { space: chats.task })]);
    assert.deepEqual([claimed, answered.verdict], [chats.task, "allow"]);
    assert.deepEqual(await inChats(`return A.__claims;`), [names.mine], "the user is asked about the task by their name for it");
  } finally {
    await chrome(`${ROUNDS} A.__claimsOff?.(); delete A.__claimsOff; delete A.__claims; await cleanUp(...arg.map(uid => A.tasks.get(uid))); return true;`, uids).catch(() => {});
    await finishAll([script, ...made]);
    await useMock();
  }
});

test("a live zenius task that 0.3.0 gave the user's Rename, or the Rename with a number where another task had it, keeps that name through the update, so a script that goes by it still finds the task; the user's next Rename of the chat, or an emptied one, gives the task its agent's name back, with a number while another live task has that name", async () => {
  await useAdapterMock();
  const names = { own: `Plan a hike ${run}`, own2: `Bus times ${run}`, old: `Weekend walk ${run}`, old2: `Weekend walk ${run} 2`, next: `Sunday walk ${run}` };
  const uids = [];
  let script = null;
  const inChats = (code, arg) => chrome(`${ROUNDS} const [conv, other] = arg.uids.map(uid => A.tasks.get(uid)); ${code}`, { ...arg, uids });
  try {
    const loaded = await chrome(
      `
      await S.openPanel();
      ${ROUNDS}
      const out = [];
      // The user gave both chats one Rename.
      const { old } = arg;
      for (const [own, task] of [[arg.own, arg.old], [arg.own2, arg.old2]]) {
        const conv = await start("OPENSTAY:" + own);
        const rec = A.zenRecord(conv);
        await A.saveTasks();
        const { settledName, ...saved } = (await IOUtils.readJSON(A.tasksPath())).tasks.find(task => task.uid === conv.uid);
        // As 0.3.0 leaves a renamed chat: the Rename is the zenius task's own
        // name, with a number where it was taken, the agent's is in the chat
        // alone, and no other name is saved.
        A.tasks.delete(conv.uid);
        A.forget(conv);
        spaces.setDisplayName(rec, null);
        await spaces.rename(rec, task);
        // The update: the chat loads (loadTasks).
        const back = A.restoreTask({ ...saved, userTitle: old });
        A.tasks.set(back.uid, back);
        A.refreshTask(back);
        g.showTask(back);
        await S.until(() => header() === old && tagOf(rec) === old, 5000);
        out.push({ uid: back.uid, id: rec.id, header: header(), row: await listed(back), tag: tagOf(rec), task: rec.name, own: M.ownTaskName(back) });
      }
      return out;
    `,
      names
    );
    uids.push(...loaded.map(chat => chat.uid));
    const [one, two] = loaded.map(chat => chat.id);
    assert.deepEqual(
      loaded.map(({ uid, id, ...rest }) => rest),
      [[names.own, names.old], [names.own2, names.old2]].map(([own, task]) => ({ header: names.old, row: names.old, tag: names.old, task, own })),
      "loaded: nothing renames the task"
    );
    assert.deepEqual([await reach("taskSpace", names.old), await reach("taskSpace", names.old2)], [one, two], "by the name 0.3.0 gave it");
    assert.equal(await reach("takeOverTaskSpace", names.own), "ZEN_TASK_SPACE_NOT_FOUND", "not yet by its agent's");

    // The next Rename.
    const next = await inChats(`
      const rec = A.zenRecord(conv);
      A.renameTask(conv, arg.next);
      g.showTask(conv);
      await S.until(() => rec.name === arg.own && tagOf(rec) === arg.next && header() === arg.next, 5000);
      return { header: header(), tag: tagOf(rec), task: rec.name };
    `, names);
    assert.deepEqual(next, { header: names.next, tag: names.next, task: names.own });
    assert.equal(await reach("taskSpace", names.own), one, "by its agent's name again");
    assert.equal(await reach("takeOverTaskSpace", names.old), "ZEN_TASK_SPACE_NOT_FOUND");

    // An emptied one, with the agent's name taken meanwhile, as 0.3.0 let it be.
    ({ id: script } = await h.createSpace({ name: names.own2, source: { agent: "script", folder: "zenius-eval" } }));
    const cleared = await inChats(`
      const rec = A.zenRecord(other);
      A.renameTask(other, "");
      g.showTask(other);
      await S.until(() => rec.name !== arg.old2 && tagOf(rec) === arg.own2 && header() === arg.own2, 5000);
      return { header: header(), tag: tagOf(rec), task: rec.name };
    `, names);
    assert.deepEqual(cleared, { header: names.own2, tag: names.own2, task: `${names.own2} 2` }, "a number on the task's own name alone");
    assert.deepEqual([await reach("taskSpace", names.own2), await reach("taskSpace", `${names.own2} 2`)], [script, two], "each script its own");
  } finally {
    await chrome(`${ROUNDS} await cleanUp(...arg.map(uid => A.tasks.get(uid))); return true;`, uids).catch(() => {});
    if (script !== null) await finishAll([script]);
    await useMock();
  }
});

test("a chat of several rounds is one task to the user, by round one's name: a second zenius task in the same round, and a later round's own, after a finish that left no tab, rename nothing; the header, All tasks' one row, zenius's tasks panel, Watch and the tab's tag show the chat's name for the later task from its start, which keeps the name its agent gave it; New task starts another task, by a name of its own", async () => {
  await useAdapterMock();
  const names = { one: `Tokyo flights ${run}`, again: `Osaka flights ${run}`, two: `Kyoto hotels ${run}`, other: `Desk lamp ${run}` };
  let out;
  try {
    out = await chrome(
      `
      await S.openPanel();
      ${ROUNDS}
      let conv = null;
      let other = null;
      let seen = null;
      try {
        const res = {};
        const before = inAllTasks();
        const added = () => inAllTasks().filter(uid => !before.includes(uid));
        // Round one: two zenius tasks, each finished with no tab kept.
        conv = await start("ROUND:" + arg.one + "|" + arg.again);
        res.one = { header: header(), row: await listed(conv), tasks: added().map(uid => uid === conv.uid), followed: conv.zen.name, left: !!A.zenRecord(conv) };
        seen = shownNames(conv);
        const asked = Date.now();
        await reply(conv, "OPENSTAY:" + arg.two);
        const rec = A.zenRecord(conv);
        await S.until(() => tagOf(rec), 5000);
        res.two = { header: header(), row: await listed(conv), tasks: added().map(uid => uid === conv.uid), panel: panelRow(rec), tag: tagOf(rec), watch: await watched(conv), task: rec.name };
        // The later round's task is its own: its start is what the one-time
        // code rule counts visits before (input/codes.sys.mjs).
        res.own = { live: spaces.records().filter(r => r.source?.sidebar === conv.uid && !r.gone).length, startedInRoundTwo: rec.createdAt >= asked };
        res.seen = [...seen.names];
        other = await start("OPENSTAY:" + arg.other);
        res.other = { header: header(), row: await listed(other), tasks: added().length, first: await listed(conv) };
        return res;
      } finally {
        seen?.off();
        await cleanUp(conv, other);
      }
    `,
      names
    );
  } finally {
    await useMock();
  }
  assert.deepEqual(out.one, { header: names.one, row: names.one, tasks: [true], followed: names.again, left: false }, "round one: its first zenius task names the chat, which follows the second");
  assert.deepEqual(
    out.two,
    { header: names.one, row: names.one, tasks: [true], panel: names.one, tag: names.one, watch: iso(names.one), task: names.two },
    "round two: the chat's name everywhere the user looks, one row in All tasks, and its zenius task's own name on the task"
  );
  assert.deepEqual(out.own, { live: 1, startedInRoundTwo: true }, "the later round has a zenius task of its own, as before");
  assert.deepEqual(out.seen, [names.one], "zenius never showed the later task by its own name");
  assert.deepEqual(out.other, { header: names.other, row: names.other, tasks: 2, first: names.one }, "New task: another task, named by its own round one");
});

test("a later round's task shows the user's Rename from its start, and where it waits for the user: the strip's line, the page's pill, the sidebar's hand-off card and the Agents Space's badge name it so; an emptied Rename gives them all round one's name back, at once, with the cards up", async () => {
  await useAdapterMock();
  const names = { one: `Tokyo trains ${run}`, two: `Kyoto rooms ${run}`, mine: `Japan in March ${run}` };
  let out;
  try {
    out = await chrome(
      `
      await S.openPanel();
      ${ROUNDS}
      let conv = null;
      let seen = null;
      try {
        conv = await start("ROUND:" + arg.one);
        A.renameTask(conv, arg.mine);
        seen = shownNames(conv);
        await reply(conv, "OPENSTAY:" + arg.two);
        const rec = A.zenRecord(conv);
        spaces.setOwnership(rec, "agentDelegatedToUser", { reason: "sign_in", source: "agent" });
        const card = () => (doc.getElementById("handoff").hidden ? null : doc.getElementById("handoff-title").textContent);
        const look = async name => {
          await S.until(() => header() === name && tagOf(rec) === name && strip.getAttribute("aria-label")?.includes(name) && card()?.includes(name) && pillOf(rec)?.includes(name), 5000);
          return { header: header(), row: await listed(conv), tag: tagOf(rec), strip: strip.getAttribute("aria-label"), card: card(), pill: pillOf(rec), badge: badgeOf(rec)?.name ?? null, task: rec.name };
        };
        const res = { mine: await look(arg.mine) };
        res.seen = [...seen.names];
        A.renameTask(conv, "");
        res.cleared = await look(arg.one);
        return res;
      } finally {
        seen?.off();
        await cleanUp(conv);
      }
    `,
      names
    );
  } finally {
    await useMock();
  }
  const look = name => ({
    header: name,
    row: name,
    tag: name,
    strip: `${iso(name)} needs a sign-in`,
    card: `${iso(name)} needs a sign-in`,
    pill: out.mine.pill.replaceAll(names.mine, name),
    badge: name,
    task: names.two,
  });
  assert.ok(out.mine.pill.includes(iso(names.mine)), out.mine.pill);
  assert.deepEqual(out.mine, look(names.mine), "the user's name, and the zenius task keeps its agent's");
  assert.deepEqual(out.cleared, look(names.one), "cleared: round one's name");
  assert.deepEqual(out.seen, [names.mine], "zenius never showed the later task by its own name");
});

test("what isn't the user's second message leaves round one open, so the chat's first zenius task still names it: a steer that goes as a question of its own, to an agent that can't take one during its turn, though that turn gave a title; and an edit of the first question", async () => {
  const names = { asked: `Flights to Tokyo ${run}`, title: `Quick trip ${run}`, steered: `Morning flights ${run}`, edited: `Evening flights ${run}` };
  const { file } = ownMock("rounds-nosteer", ["--no-steer"]);
  let out;
  try {
    await agentsFrom(file);
    out = await chrome(
      `
      await S.openPanel();
      ${ROUNDS}
      const named = conv => ({ name: M.taskName(conv), settled: conv.settledName });
      const made = [];
      const newTask = async () => {
        const conv = await g.newTask();
        made.push(conv);
        return conv;
      };
      try {
        g.setMode("work");
        const res = {};
        // The turn stops for the steer, which goes as the next prompt.
        const one = await newTask();
        const first = A.send(one, { question: arg.asked + " HOLDTURN TITLE:" + arg.title });
        await S.until(() => one.sessionTitle && one.messages.at(-1).role === "assistant", 15000);
        res.titled = named(one);
        await A.steer(one, { question: "OPENSTAY:" + arg.steered });
        await first;
        await S.until(() => !one.busy && A.zenRecord(one), 30000);
        res.steered = { steers: one.messages.filter(m => m.role === "user").map(m => !!m.steered), ...named(one) };
        const two = await newTask();
        await A.send(two, { question: arg.asked });
        res.asked = named(two);
        await A.send(two, { question: "OPENSTAY:" + arg.edited, replace: two.messages.find(m => m.role === "user") });
        res.edited = { questions: two.messages.filter(m => m.role === "user").length, task: A.zenRecord(two)?.name, ...named(two) };
        return res;
      } finally {
        await cleanUp(...made);
      }
    `,
      names
    );
  } finally {
    await useMock();
  }
  assert.deepEqual(out.titled, { name: names.title, settled: null }, "a title in round one names the task, and settles nothing yet");
  assert.deepEqual(out.steered, { steers: [false, true], name: names.steered, settled: names.steered }, "the steer is part of round one: its zenius task names the chat");
  assert.deepEqual(out.asked, { name: names.asked, settled: null });
  assert.deepEqual(out.edited, { questions: 1, task: names.edited, name: names.edited, settled: names.edited }, "and so is the edited question");
});

test("the name round one settled, which may be the user's own question, and their Rename are for the user alone: no list, answer, error or event of another program's carries one, nor does ui.state, which answers from what the user sees, for the chat's own agent or any other; another task may have the same words, and two chats the same name, and each script still finds its own task", async () => {
  await useAdapterMock();
  const secret = `Which museum opens late ${run}`;
  const names = { a: `Museum hours ${run}`, b: `Ferry rates ${run}`, c: `Ferry fares ${run}`, d: `Packing list ${run}`, space: `Weekend plans ${run}`, mine: `For her birthday ${run}` };
  const space = await h.userSpace(names.space);
  const other = await connect(process.env.ZENIUS_INSTANCE);
  // The first chat's own agent, as its zenius server takes its task up again.
  const itsAgent = await connect(process.env.ZENIUS_INSTANCE);
  const heard = [];
  other.onEvent((event, params) => heard.push(JSON.stringify([event, params])));
  let uids = [];
  let script = null;
  try {
    await other.call("events.subscribe", {});
    // Round one opens nothing, so each chat is named by its question.
    const rounds = await chrome(
      `
      await S.openPanel();
      ${ROUNDS}
      const convs = [];
      for (const question of arg.questions) convs.push(await start(question));
      return convs.map(conv => ({ uid: conv.uid, name: M.taskName(conv) }));
    `,
      { questions: [secret, `Compare the ferry rates to the islands ${run}`, `Compare the ferry rates to the islands ${run}`, names.space, `Which clinic opens on Sunday ${run} QUESTION`] }
    );
    uids = rounds.map(chat => chat.uid);
    const [a, b, c, d, last] = rounds.map(chat => chat.name);
    assert.deepEqual([b === c, d], [true, names.space], "two chats by one name, and one by a user Space's");
    assert.match(last, /clinic/, "and one that opens nothing: it only asks the user something");
    // The other program's own live task has the two chats' name as its own.
    ({ id: script } = await other.call("spaces.create", { name: b, source: { agent: "script", folder: "zenius-eval" } }));
    const tasks = await chrome(
      `
      ${ROUNDS}
      const out = [];
      for (const [i, uid] of arg.uids.entries()) {
        const conv = A.tasks.get(uid);
        await reply(conv, "OPENSTAY:" + arg.own[i]);
        const rec = A.zenRecord(conv);
        await S.until(() => tagOf(rec) === arg.names[i], 5000);
        out.push({ id: rec.id, name: rec.name, shown: [M.taskName(conv), panelRow(rec), tagOf(rec)] });
      }
      return out;
    `,
      { uids: uids.slice(0, 4), own: [names.a, names.b, names.c, names.d], names: [a, b, c, d] }
    );
    assert.deepEqual(
      tasks.map(task => [task.name, ...new Set(task.shown)]),
      [[names.a, a], [names.b, b], [names.c, c], [names.d, d]],
      "each task shows its chat's name, with no number, and keeps its agent's"
    );
    const found = await otherScript(
      `const ids = [];
       for (const name of arg) ids.push(await taskSpace(name).then(task => task.id, e => e.code + " " + e.data?.spaceId));
       return { ids, list: JSON.stringify(await listTaskSpaces()) };`,
      [names.a, names.b, names.c, names.d, b, names.space]
    );
    assert.deepEqual(found.ids, [...tasks.map(task => task.id), script, `ZEN_TASK_SPACE_NAME_IN_USE ${space}`], "each by its agent's name; the chats' own names are the script's task and the user's Space");
    const [task, renamed] = tasks;
    const answers = [found.list];

    // ui.state: a task's badge, its hold card, and the Agents Space's badge,
    // which names every task that waits for the user, whichever is asked
    // about. The first chat's waits, by the question that names it, and the
    // second's, by the user's Rename.
    await itsAgent.call("spaces.open", { space: task.id });
    await itsAgent.call("spaces.handOff", { space: task.id, reason: "sign_in" });
    await h.call("spaces.handOff", { space: renamed.id, reason: "sign_in" });
    const waiting = await chrome(
      `
      ${ROUNDS}
      const [first, second, last] = arg.uids.map(uid => A.tasks.get(uid));
      A.renameTask(second, arg.mine);
      const recs = [first, second].map(conv => A.zenRecord(conv));
      const shown = [first, second].map(conv => M.taskName(conv));
      await S.until(() => recs.every((rec, i) => pillOf(rec)?.includes(shown[i]) && badgeOf(rec)?.label?.includes(shown[i])), 5000);
      return { shown, cards: recs.map(pillOf), badge: badgeOf(recs[0]), last: { state: last.task.state, task: !!last.zen } };
    `,
      { uids: [uids[0], uids[1], uids[4]], mine: names.mine }
    );
    assert.deepEqual(waiting.shown, [a, names.mine], "what the user reads on both cards and in the badge");
    assert.deepEqual(waiting.last, { state: "needs", task: false }, "the last chat waits too, with no zenius task");
    /** What the user reads, with each task's own name in it. */
    const inOwnNames = words => words.replaceAll(a, names.a).replaceAll(names.mine, names.b);
    /** What ui.state tells this client of the two tasks and the other program's. */
    const statesFor = async client => {
      const states = [];
      for (const id of [task.id, renamed.id, script]) {
        const state = await client.call("ui.state", { space: id });
        answers.push(JSON.stringify(state));
        states.push({ badge: state.badge, name: state.taskBadge?.name, card: state.controlNotice });
      }
      return states;
    };
    const badge = { ...waiting.badge, text: inOwnNames(waiting.badge.text), label: inOwnNames(waiting.badge.label) };
    const states = [
      { badge, name: names.a, card: inOwnNames(waiting.cards[0]) },
      { badge, name: names.b, card: inOwnNames(waiting.cards[1]) },
      { badge, name: b, card: null },
    ];
    assert.deepEqual(await statesFor(itsAgent), states, "the first chat's own agent, about its own task and the others");
    assert.deepEqual(await statesFor(other), states, "another program, about its own task and the chats'");
    // One waits alone: the badge has its name by itself as well.
    await h.call("spaces.takeOver", { space: renamed.id });
    const alone = await chrome(`${ROUNDS} const rec = A.zenRecord(A.tasks.get(arg)); await S.until(() => badgeOf(rec)?.name, 5000); return badgeOf(rec);`, uids[0]);
    assert.equal(alone.name, a);
    assert.deepEqual((await statesFor(other)).map(state => state.badge), Array(3).fill({ ...alone, name: names.a, text: inOwnNames(alone.text), label: inOwnNames(alone.label) }));
    await itsAgent.call("spaces.takeOver", { space: task.id });

    // Everything else another program can hear of the first chat's task.
    answers.push(JSON.stringify(await other.call("spaces.list")), JSON.stringify(await other.call("spaces.open", { space: task.id })));
    answers.push(JSON.stringify(await other.call("spaces.takeOver", { space: task.id })));
    answers.push(JSON.stringify(await other.call("page.snapshot", { space: task.id, page: "p1" })));
    const refused = await other.call("spaces.create", { name: names.a }).then(() => null, e => e);
    assert.equal(refused?.code, "ZEN_TASK_SPACE_NAME_IN_USE");
    answers.push(refused.message + JSON.stringify(refused.data));
    assert.ok(heard.some(event => event.includes(`"spaceCreated"`) && event.includes(String(task.id))), "the other program did hear of the task");
    for (const text of [...answers, ...heard]) {
      assert.doesNotMatch(text, /museum|birthday|clinic/, "the user's own words reached another program");
    }
  } finally {
    other.close();
    itsAgent.close();
    await chrome(`${ROUNDS} await cleanUp(...arg.map(uid => A.tasks.get(uid))); return true;`, uids).catch(() => {});
    if (script !== null) await finishAll([script]);
    await useMock();
  }
});

test("a remote task's caller reads round one's name too, as sidebar.status's title: its first zenius task's, which a later round's leaves; where round one opened nothing, the caller's own words, whatever a later round opens; and the user's Rename while there is one", async () => {
  await useMock();
  const names = { one: `Tokyo ferries ${run}`, two: `Kyoto trams ${run}`, mine: `Japan by train ${run}`, asked: `Which museum opens late ${run}`, three: `Osaka lifts ${run}` };
  const source = { address: "desk/t3", label: "rounds check" };
  const taskIds = [];
  const read = async taskId => {
    const { title, turn } = await h.call("sidebar.status", { taskId });
    return { title, turn };
  };
  /** The caller's message for the task's `turn`th turn: what it reads once that's over. */
  const ask = async (method, params, turn) => {
    const { taskId } = await h.call(method, params);
    if (!taskIds.includes(taskId)) taskIds.push(taskId);
    await chrome(
      `
      const conv = win.ucAgentSidebar.AgentService.tasks.get(arg.taskId);
      const asked = () => conv.messages.filter(m => m.role === "user").length;
      await S.until(() => !conv.busy && asked() === arg.turn && conv.messages.at(-1)?.role === "assistant", 60000);
      return true;
    `,
      { taskId, turn }
    );
    return read(taskId);
  };
  const rename = (taskId, name) => chrome(`const A = win.ucAgentSidebar.AgentService; A.renameTask(A.tasks.get(arg.taskId), arg.name); return true;`, { taskId, name });
  try {
    await chrome(`await S.openPanel(); return true;`);
    assert.deepEqual(await ask("sidebar.start", { text: `ROUND:${names.one}`, source }, 1), { title: names.one, turn: 1 });
    const [first] = taskIds;
    assert.deepEqual(await ask("sidebar.send", { taskId: first, text: `OPENSTAY:${names.two}` }, 2), { title: names.one, turn: 2 }, "a later round's zenius task");
    await rename(first, names.mine);
    assert.equal((await read(first)).title, names.mine);
    await rename(first, "");
    assert.equal((await read(first)).title, names.one);

    assert.deepEqual(await ask("sidebar.start", { text: names.asked, source }, 1), { title: names.asked, turn: 1 });
    assert.deepEqual(await ask("sidebar.send", { taskId: taskIds[1], text: `OPENSTAY:${names.three}` }, 2), { title: names.asked, turn: 2 }, "the caller's own words");
  } finally {
    await chrome(`${ROUNDS} $("arrival-close").click(); await cleanUp(...arg.map(uid => A.tasks.get(uid))); return true;`, taskIds).catch(() => {});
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
      // zenius shows its zenius task by the user's name for it until it goes.
      A.renameTask(conv, "Somewhere to sleep");
      res.zenShows = rec.displayName;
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
        zen: { name: rec.name, shows: rec.displayName },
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
  assert.deepEqual(out.after, { shown: false, cardFollows: true, listed: false, busy: false, ownership: "user", ended: "stopped", tabsOpen: true, zen: { name, shows: null } }, "the card goes with the task; its agent stops; its zenius task ends, its tab kept, and shows its own name again");
  assert.equal(out.zenShows, "Somewhere to sleep");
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

test("an archived task goes as if done once there are more than 100 tasks, even one left in Needs you: it never counts as needing the user; a listed one in Needs you stays", async () => {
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
      // MAX_TASKS is 100: up to it, then one more.
      while (A.tasks.size < 100 && more.length < 100) {
        const conv = A.createTask({ source: "new" });
        A.addTask(conv, "Another task " + more.length);
        more.push(conv);
      }
      res.at100 = A.tasks.has(archived.uid);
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
  assert.equal(out.at100, true, "nothing goes at 100");
  assert.deepEqual(out.after, { archived: false, listed: true, size: 100 }, "past it, the archived one goes; the listed one in Needs you stays");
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

test("Pinned holds 20 tasks: at 20, Pin is shown disabled, with a tooltip that says to unpin one first, and Unpin frees a place; pinned tasks never go with the 100-task cap, which takes the oldest unpinned done ones", async () => {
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
      // The cap: 100 unpinned tasks at most, the oldest finished ones going
      // first; the pinned ones, older than all, stay.
      while ([...A.tasks.values()].filter(c => !c.pinnedAt).length < 100 && more.length < 100) more.push(task("Another " + more.length));
      res.at100 = A.tasks.has(extra.uid);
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
  assert.equal(out.at100, true, "nothing goes at 100 unpinned");
  assert.deepEqual(out.after, { pinned: 20, extra: false, unpinned: 100 }, "past it, the oldest unpinned done task goes, and every pinned one stays");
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
