// The hub's socket with the sidebar's Chats (PROTOCOL.md, "Hub"): hub.list
// and its watch, a Chat as its panel shows it (a tab's, and a saved one no
// tab shows), a reply into a Chat from the phone, the offer's Continue in
// Work from the phone (hub.continue), and hub.unwatch for a Chat and the
// list. tests/ux/hub.test.mjs has the Work chats; this suite's Zen has the
// sidebar, with the mock's agents only (tests/fixtures/agent-sidebar), on
// loopback.
//
// The key file is this run's own: run.sh gives the Zen a scratch zenius
// home, and guardZeniusHome refuses any other.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { hubConnect, hubReady } from "../lib/hub-client.mjs";
import { guardZeniusHome } from "../lib/scratch-home.mjs";
import { setup } from "./lib.mjs";

const FIX = new URL("../fixtures/agent-sidebar/", import.meta.url).pathname;
const SCENE = readFileSync(join(FIX, "scene.js"), "utf8");
const PREF = "uc.agent-sidebar.config";
const PREF_UNKNOWN = "zenius.agentSidebar.allowUnknownAgents";
const HUB = "chrome://userscripts/content/zenius/modules/hub.sys.mjs";
const ZHOME = guardZeniusHome(process.env, "tests/ux/hub-chats.test.mjs");
const KEY_FILE = join(ZHOME, "hub", "key");
// The first words of the phone's rules (remote.sys.mjs's PHONE_NOTE).
const PHONE = "The user sent this message from their phone";
// What Continue in Work sends after the turn's question (AgentService's CONTINUE_LINE).
const LINE = "Continue in Work.";
const TAG = "<chat_before_task>";
const run = Date.now().toString(36).slice(-5);

let h;
let server;
let dir;
let socket;
let key;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const www = () => `http://127.0.0.1:${server.address().port}`;
/** A page of this suite's, `name`'s: with a query and a fragment when `secret`, as a token would ride along. */
const page = (name, secret = false) => `${www()}/hc/${name}-${run}.html${secret ? "?token=SECRET#part" : ""}`;
/** The page as the hub gives it: its address without query or fragment, and its title. */
const shown = name => ({ url: `${www()}/hc/${name}-${run}.html`, title: `Hub page ${name}` });
/** Chrome JS with the sidebar's scene helpers (`S`) and this file's first; `arg` is bound to `arg`. */
const chrome = (code, arg) => h.client.call("dev.evalChrome", { code: `${SCENE}\n${HELPERS}\n${code}`, arg });
const hub = () => hubConnect(socket, key);
/** A call's error as its code and data, or "ok". */
const refusal = call =>
  call.then(
    () => "ok",
    e => ({ code: e.code, data: e.data ?? null })
  );

const HELPERS = `
  const g = win.ucAgentSidebar;
  const A = g?.AgentService;
  const AS = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
  const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
  const { sidebarView } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/sidebarview.sys.mjs");
  const V = sidebarView(win, { frameMs: null });
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  /** A Work chat on the mock with its first question, as '+ New task' starts one. */
  const newTask = async text => A.tasks.get(await startWorkChat(win, { text, source: "new" }));
  /** Until the chat's turn is over and its last message is an answer that starts with \`start\`. */
  const answered = (conv, start = "") => S.until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant" && conv.messages.at(-1).text.startsWith(start), 60000);
  const openTab = async (url, w = win) => {
    const tab = w.gBrowser.addTab(url, { triggeringPrincipal: system });
    w.gBrowser.selectedTab = tab;
    await S.until(() => tab.linkedBrowser.currentURI.spec === url && !tab.hasAttribute("busy"), 10000);
    return tab;
  };
  /** The tab goes to \`url\`, as a link the user follows there. */
  const go = async (tab, url) => {
    tab.linkedBrowser.loadURI(Services.io.newURI(url), { triggeringPrincipal: system });
    await S.until(() => tab.linkedBrowser.currentURI.spec === url && !tab.hasAttribute("busy"), 10000);
  };
  /** Ask in the chat of \`tab\` through its window's glue, as the panel's Enter does, and wait for the answer. */
  const ask = async (tab, question, w = win) => {
    const glue = w.ucAgentSidebar;
    const conv = glue.conversationFor(tab);
    glue.submit(conv, { question, selection: "", attachments: [] }).catch(() => {});
    await S.until(() => conv.busy, 5000);
    await S.until(() => !conv.busy, 60000);
    return conv;
  };
  /** The tab of this window whose chat has uid \`uid\`. */
  const tabOf = uid => [...win.gBrowser.tabs].find(t => g.chatOfTab(t)?.uid === uid) ?? null;
  /** The panel's questions: their words and their source line (a file's badge has its kind, "text" among them, as a class). */
  const questions = () => [...V.pdoc().querySelectorAll(".msg.user")].map(el => ({ text: el.querySelector(":scope > .text")?.textContent ?? null, src: el.querySelector(":scope > .src")?.textContent ?? null }));
  /** Where a window is: this one, or another's document by its address without query or fragment. */
  const whereIs = w => (!w ? null : w === win ? "browser window" : String(w.document?.documentURI ?? "other").split(/[?#]/)[0]);
  /** What the user sees of the window: the sidebar, its mode and the task Work shows, the selected tab and Space, the front window, the directory, and the focus. */
  const screen = () => ({
    activeIsWin: Services.focus.activeWindow === win,
    focusedWindow: whereIs(Services.focus.focusedWindow),
    element: Services.focus.focusedElement ? (Services.focus.focusedElement.id || Services.focus.focusedElement.localName) + " in " + whereIs(Services.focus.focusedElement.ownerGlobal) : null,
    panelActive: V.pdoc()?.activeElement?.id ?? null,
    open: win.SidebarController.isOpen,
    panel: win.SidebarController.currentID,
    mode: g.mode,
    task: g.currentTask?.id ?? null,
    tab: win.gBrowser.selectedTab === arg.tabSelected,
    selected: [...win.gBrowser.tabs].indexOf(win.gBrowser.selectedTab),
    space: win.gZenWorkspaces?.activeWorkspace ?? null,
    front: Services.wm.getMostRecentWindow("navigator:browser") === win,
    directory: g.directoryOpen,
    pdocMode: V.pdoc()?.documentElement.dataset.mode ?? null,
  });
`;

/** The prompts the mock's default agent got (its log), each as its text blocks joined, and its resources' URIs. */
function prompts() {
  let lines = [];
  try {
    lines = readFileSync(join(dir, "logs", "mock.log"), "utf8").split("\n").filter(Boolean);
  } catch {}
  return lines
    .map(line => JSON.parse(line))
    .filter(m => m.method === "session/prompt")
    .map(m => ({
      text: m.params.prompt.filter(b => b.type === "text").map(b => b.text).join("\n"),
      resources: m.params.prompt.filter(b => b.type === "resource").map(b => b.resource?.uri ?? null),
    }));
}

/** The prompts whose question (their text's last lines, as many as it has) is `question`. */
const promptFor = question => prompts().filter(p => p.text.trim().split("\n").slice(-question.split("\n").length).join("\n") === question);

/** The events named `event` in `c`'s frames from `from` on, each its params with when it came. */
function events(c, event, from = 0) {
  const out = [];
  for (let i = from; i < c.frames.length; i++) {
    if (c.frames[i].event === event) {
      out.push({ ...c.frames[i].params, at: c.times[i] });
    }
  }
  return out;
}

/** A client's copy of the chat: `messages` with `events` applied, as PROTOCOL "Hub" says a client applies them. */
function applied(messages, list) {
  let copy = messages.map(m => ({ ...m }));
  for (const e of list) {
    if (e.change === "add") {
      copy.push(e.message);
    } else if (e.change === "update") {
      const id = e.message?.id ?? e.id;
      const i = copy.findIndex(m => m.id === id);
      assert.ok(i >= 0, `an update of a message the client doesn't have: ${JSON.stringify(e)}`);
      copy[i] = e.message ?? { ...copy[i], text: copy[i].text + e.append };
    } else if (e.change === "remove") {
      copy = copy.filter(m => !e.ids.includes(m.id));
    }
  }
  return copy;
}

const ROW_KEYS = ["activeAt", "busy", "harness", "id", "kind", "queued", "title"];
const WORK_ROW = [...ROW_KEYS, "archived", "pinned", "pinnedAt", "remote", "spaces", "state"].sort();
const CHAT_ROW = [...ROW_KEYS, "offer", "page", "tabOpen", "tabPage", "text"].sort();
const CHAT_STATE = ["at", "busy", "change", "chatId", "offer", "page", "queued", "tabOpen", "tabPage", "title"];

before(async () => {
  h = await setup();
  // This suite's pages, on an ephemeral loopback port: each named page has a
  // title of its own.
  server = createServer((req, res) => {
    const name = new URL(req.url, "http://x").pathname.match(/^\/hc\/([a-z0-9-]+)-[a-z0-9]+\.html$/)?.[1];
    if (!name) {
      res.writeHead(404).end("not found");
      return;
    }
    res
      .writeHead(200, { "content-type": "text/html; charset=utf-8" })
      .end(`<!doctype html><html><head><meta charset="utf-8"><title>Hub page ${name}</title></head><body><p>The ${name} page: rooms, dates and prices.</p></body></html>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  dir = mkdtempSync(join(tmpdir(), "zen-ux-hubc-"));
  const config = join(dir, "config.json");
  execFileSync(process.execPath, [join(FIX, "config.mjs"), "--instance", process.env.ZENIUS_INSTANCE, "--out", config, "--www", www(), "--logs", join(dir, "logs")]);
  await chrome(
    `
    await A.tasksReady;
    await A.chatsReady;
    Services.prefs.setBoolPref(${JSON.stringify(PREF_UNKNOWN)}, true);
    Services.prefs.setStringPref(${JSON.stringify(PREF)}, arg);
    await A.loadConfig();
    return true;
  `,
    config
  );
  socket = join(ZHOME, "hub", `${process.env.ZENIUS_INSTANCE}.sock`);
  await hubReady(socket);
  // As the hub's own setup writes it.
  key = randomBytes(32).toString("base64url");
  writeFileSync(KEY_FILE, key, { mode: 0o600 });
  chmodSync(KEY_FILE, 0o600);
});

after(async () => {
  try {
    await chrome(`
      Services.prefs.setStringPref(${JSON.stringify(PREF)}, "none");
      Services.prefs.clearUserPref(${JSON.stringify(PREF_UNKNOWN)});
      for (const tab of [...win.gBrowser.tabs]) {
        if (tab.linkedBrowser.currentURI.spec.includes("/hc/")) win.gBrowser.removeTab(tab, { animate: false });
      }
      // The chats this file saved go, for the files after it in this Zen.
      await A.purgeChats(chat => {
        const text = JSON.stringify(chat);
        return text.includes("/hc/") && text.includes(${JSON.stringify(run)});
      });
      // This file's agents log into its folder, which goes below.
      for (const conn of [...A.conns.values()]) A.stop(conn);
      g.setMode("chat");
      if (win.SidebarController.isOpen && win.SidebarController.currentID === "viewAgentSidebar") win.SidebarController.hide();
      return true;
    `).catch(() => {});
    rmSync(KEY_FILE, { force: true });
    await h?.close();
  } finally {
    server?.closeAllConnections();
    server?.close();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

/** Remove the sidebar's tasks `uids`, and close this suite's tabs whose chats are `chats`. */
async function cleanup(uids = [], chats = []) {
  await chrome(
    `
    for (const uid of arg.uids) {
      const conv = uid && A.tasks.get(uid);
      if (conv) {
        A.cancel(conv);
        A.removeTask(conv);
      }
    }
    for (const uid of arg.chats) {
      const tab = uid && tabOf(uid);
      if (tab) {
        const conv = g.chatOfTab(tab);
        A.cancel(conv);
        A.setDraft(conv, null);
        win.gBrowser.removeTab(tab, { animate: false });
      }
    }
    g.setMode("chat");
    return true;
  `,
    { uids, chats }
  ).catch(() => {});
}

test("hub.list: the sidebar's Work chats and Chats, newest first, each in its row's shape; a Chat's page and its tab's page without query or fragment, its preview its last answer's first line (its question's while a turn runs), and its offer; a saved Chat no tab shows is listed, with tabOpen false; since leaves out the older ones; a task another program drives isn't listed", async () => {
  // The task the core's spaces.create makes: All tasks lists it under External agents.
  const ext = await h.createSpace({ name: `UI hub chats external ${run}` });
  const c = await hub();
  let ids = null;
  try {
    ids = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      await S.until(() => A.externalTasks()?.get("ext-" + arg.ext), 10000);
      const task = await newTask("list work " + arg.run);
      await answered(task, "Echo: list work");
      await S.sleep(30);
      const t1 = await openTab(arg.a);
      const one = await ask(t1, "list chat one " + arg.run);
      // The chat's tab goes on to another page: its page is still the one asked on.
      await go(t1, arg.b);
      await S.sleep(30);
      const t2 = await openTab(arg.c);
      const two = await ask(t2, "OFFERWORK book the list room " + arg.run);
      await S.until(() => two.workOffer, 5000);
      return { task: task.uid, one: one.uid, two: two.uid };
    `,
      { run, ext: ext.id, a: page("list-a", true), b: page("list-b", true), c: page("list-c") }
    );
    const { conversations } = await c.call("hub.list", {});
    assert.doesNotMatch(JSON.stringify(conversations), /SECRET|token|#part/, "no URL carries its query or fragment");
    assert.ok(
      !conversations.some(r => r.id === `ext-${ext.id}` || (r.kind === "work" && r.spaces.includes(ext.id))),
      "another program's task has no chat, and no row"
    );
    const row = id => conversations.find(r => r.id === id);
    const expected = await chrome(
      `
      const task = A.tasks.get(arg.task);
      const chat = uid => A.liveChats.get(uid);
      const named = uid => g.chats().find(entry => entry.uid === uid)?.name ?? null;
      return {
        task: { title: AS.taskName(task), harness: task.harness, state: { ...task.task }, activeAt: task.activeAt },
        one: { title: named(arg.one), activeAt: chat(arg.one).activeAt, answer: chat(arg.one).messages.findLast(m => m.role === "assistant").text },
        two: { title: named(arg.two), activeAt: chat(arg.two).activeAt },
      };
    `,
      ids
    );
    assert.deepEqual(Object.keys(row(ids.task)).sort(), WORK_ROW);
    assert.deepEqual(row(ids.task), {
      kind: "work",
      id: ids.task,
      title: expected.task.title,
      harness: expected.task.harness,
      busy: false,
      queued: 0,
      activeAt: expected.task.activeAt,
      state: expected.task.state,
      spaces: [],
      archived: false,
      pinned: false,
      pinnedAt: null,
      remote: false,
    });
    assert.deepEqual(Object.keys(row(ids.one)).sort(), CHAT_ROW);
    assert.deepEqual(row(ids.one), {
      kind: "chat",
      id: ids.one,
      title: expected.one.title,
      harness: "mock",
      busy: false,
      queued: 0,
      activeAt: expected.one.activeAt,
      page: shown("list-a"),
      tabPage: shown("list-b"),
      tabOpen: true,
      offer: false,
      text: expected.one.answer.split("\n")[0],
    });
    assert.ok(expected.one.title, "the directory names the chat");
    assert.equal(row(ids.two).offer, true, "its Continue in Work offer is up");
    assert.deepEqual(row(ids.two).page, shown("list-c"));
    // Newest activeAt first.
    const times = conversations.map(r => r.activeAt);
    assert.deepEqual(
      times,
      [...times].sort((a, b) => b - a)
    );
    assert.ok(expected.task.activeAt < expected.one.activeAt && expected.one.activeAt < expected.two.activeAt);
    // since: those active at or after it.
    const since = (await c.call("hub.list", { since: expected.one.activeAt })).conversations.map(r => r.id);
    assert.ok(since.includes(ids.one) && since.includes(ids.two) && !since.includes(ids.task), JSON.stringify(since));
    assert.deepEqual((await c.call("hub.list", { since: Date.now() + 60000 })).conversations, []);

    // While a turn runs, the preview is its question's first line.
    await chrome(
      `
      const conv = A.liveChats.get(arg.one);
      g.submit(conv, { question: "HOLDTURN hold the list " + arg.run + "\\nits second line", selection: "", attachments: [] }).catch(() => {});
      await S.until(() => conv.busy && conv.messages.at(-1)?.role === "assistant" && conv.messages.at(-1).text, 30000);
      return true;
    `,
      { one: ids.one, run }
    );
    const busy = (await c.call("hub.list", {})).conversations.find(r => r.id === ids.one);
    assert.deepEqual([busy.busy, busy.text], [true, `HOLDTURN hold the list ${run}`]);
    await chrome(
      `
      const conv = A.liveChats.get(arg);
      A.cancel(conv);
      await S.until(() => !conv.busy, 30000);
      A.setDraft(conv, null);
      return true;
    `,
      ids.one
    );

    // Its tab closed, the chat is saved, and still listed, with no tab.
    await chrome(
      `
      win.gBrowser.removeTab(tabOf(arg), { animate: false });
      await S.until(() => !A.liveChats.has(arg) && A.savedChats.has(arg), 5000);
      return true;
    `,
      ids.one
    );
    const saved = (await c.call("hub.list", {})).conversations.find(r => r.id === ids.one);
    assert.deepEqual([saved.tabOpen, saved.tabPage, saved.busy, saved.offer], [false, null, false, false]);
    assert.deepEqual(saved.page, shown("list-b"), "the page its last question was asked about");
  } finally {
    c.close();
    await cleanup(ids ? [ids.task] : [], ids ? [ids.two] : []);
    await h.call("spaces.finish", { space: ext.id, keep: [] }).catch(() => {});
  }
});

test("hub.list with watch: a new Chat goes in as an update, its row's updates come at most once a second, each with the row as it is then; an older Chat active again goes in; a removed task and a cleared Chat go out, and the cleared Chat's watch ends with removed: true; a second watch replaces the first, and hub.unwatch {list: true} ends it", async () => {
  const c = await hub();
  const lists = () => h.chrome(`return ChromeUtils.importESModule(${JSON.stringify(HUB)}).Hub.watches.lists;`);
  let ids = null;
  try {
    const old = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      const t0 = await openTab(arg.old);
      const conv = await ask(t0, "older chat " + arg.run);
      await S.sleep(30);
      return { uid: conv.uid, since: Date.now() };
    `,
      { run, old: page("watch-old") }
    );
    const start = await lists();
    const first = await c.call("hub.list", { since: old.since, watch: true });
    assert.equal(first.conversations.some(r => r.id === old.uid), false, "older than since");
    assert.equal(await lists(), start + 1);
    // A second watch replaces the first: one list watch per connection.
    const answer = await c.call("hub.list", { since: old.since, watch: true });
    assert.deepEqual(answer, first);
    assert.equal(await lists(), start + 1);
    const from = c.frames.length;
    ids = await chrome(
      `
      const t1 = await openTab(arg.url);
      const conv = g.conversationFor(t1);
      g.submit(conv, { question: "SLOW stream the list " + arg.run, selection: "", attachments: [] }).catch(() => {});
      await S.until(() => conv.busy, 5000);
      await answered(conv, "word0 ");
      return { chat: conv.uid };
    `,
      { run, url: page("watch-new", true) }
    );
    // The turn's end comes as an update with busy false, up to a second
    // after it (ROW_MS): after the update that said it began.
    const began = c.frames.findIndex((f, i) => i >= from && f.event === "hub.list" && f.params.row?.id === ids.chat && f.params.row.busy === true);
    assert.ok(began >= 0, "an update said the turn began");
    await c.next((f, i) => i > began && f.event === "hub.list" && f.params.row?.id === ids.chat && f.params.row.busy === false, 10000);
    const mine = events(c, "hub.list", from).filter(e => e.row?.id === ids.chat);
    assert.ok(mine.length >= 3, `${mine.length} updates over a 6 s answer`);
    assert.ok(
      mine.every(e => e.change === "update"),
      JSON.stringify(mine.map(e => e.change))
    );
    assert.deepEqual(Object.keys(mine[0].row).sort(), CHAT_ROW);
    assert.doesNotMatch(JSON.stringify(events(c, "hub.list", from)), /SECRET|token|#part/, "no URL carries its query or fragment, its tab's while it loads included");
    // At most one a second (a loaded machine's delivery can bunch frames:
    // counted, not timed apart).
    const span = mine.at(-1).at - mine[0].at;
    assert.ok(mine.length <= Math.floor(span / 1000) + 2, `${mine.length} updates over ${span} ms`);
    // The last is the row as it is now.
    const now = (await c.call("hub.list", { since: old.since })).conversations.find(r => r.id === ids.chat);
    assert.deepEqual(mine.at(-1).row, now);
    assert.equal(now.busy, false);
    assert.ok(mine.some(e => e.row.busy === true), "the turn's start");

    // An older Chat active again goes in.
    let mark = c.frames.length;
    await chrome(`await ask(tabOf(arg.uid), "older again " + arg.run); return true;`, { uid: old.uid, run });
    const again = await c.next((f, i) => i >= mark && f.event === "hub.list" && f.params.row?.id === old.uid, 10000);
    assert.equal(again.params.change, "update");

    // A removed task goes out, and so does a cleared Chat.
    const task = await chrome(`const t = await newTask("watch work " + arg); await answered(t, "Echo: watch work"); return t.uid;`, run);
    ids.task = task;
    await c.next((f, i) => i >= mark && f.event === "hub.list" && f.params.row?.id === task, 10000);
    mark = c.frames.length;
    await chrome(`A.removeTask(A.tasks.get(arg)); return true;`, task);
    const gone = await c.next((f, i) => i >= mark && f.event === "hub.list" && f.params.change === "remove" && f.params.id === task, 10000);
    assert.deepEqual(gone.params, { change: "remove", kind: "work", id: task });
    // The Chat watched too: the clearing is the user's removal of it.
    assert.equal((await c.call("hub.chat", { chatId: ids.chat, watch: true })).chatId, ids.chat);
    mark = c.frames.length;
    // A clearing that covers this chat alone (Forget About This Site's path).
    await chrome(`await A.purgeChats(chat => chat.uid === arg); return true;`, ids.chat);
    const cleared = await c.next((f, i) => i >= mark && f.event === "hub.list" && f.params.change === "remove" && f.params.id === ids.chat, 10000);
    assert.deepEqual(cleared.params, { change: "remove", kind: "chat", id: ids.chat });
    const last = await c.next((f, i) => i >= mark && f.event === "hub.chat" && f.params.chatId === ids.chat && f.params.removed === true, 10000);
    assert.deepEqual(Object.keys(last.params).sort(), [...CHAT_STATE.filter(k => k !== "at"), "removed"].sort());
    assert.equal(last.params.change, "state");
    assert.deepEqual(
      events(c, "hub.chat", mark).filter(e => e.chatId === ids.chat && e.change === "remove"),
      [],
      "no remove for its messages"
    );
    assert.deepEqual(await refusal(c.call("hub.chat", { chatId: ids.chat })), { code: "ZEN_HUB_NOT_FOUND", data: { chatId: ids.chat } });

    // hub.unwatch {list: true} ends it: nothing more comes.
    assert.deepEqual(await c.call("hub.unwatch", { list: true }), { ok: true });
    assert.deepEqual(await c.call("hub.unwatch", { list: true }), { ok: false });
    assert.equal(await lists(), start);
    mark = c.frames.length;
    await chrome(`await ask(tabOf(arg.uid), "after the unwatch " + arg.run); return true;`, { uid: old.uid, run });
    await sleep(1500);
    assert.deepEqual(events(c, "hub.list", mark), []);
  } finally {
    c.close();
    await cleanup(ids?.task ? [ids.task] : [], []);
    await chrome(`
      for (const tab of [...win.gBrowser.tabs]) if (tab.linkedBrowser.currentURI.spec.includes("/hc/watch-")) win.gBrowser.removeTab(tab, { animate: false });
      return true;
    `).catch(() => {});
  }
  for (let i = 0; i < 100 && (await lists()) > 0; i++) {
    await sleep(50);
  }
});

test("hub.chat for a Chat a tab shows, with watch: its messages in the chats file's form (an attached file by its name alone, no page text), its page without query or fragment; the phone's message goes at once when the agent is idle and waits for the turn's end when it works, marked from the phone, with no phone rules for Chat's agent; the answer streams as appends; the tab going to another page is a state event with its tabPage; the panel says 'from your phone' over the phone's questions", async () => {
  const c = await hub();
  let uid = null;
  try {
    uid = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      const tab = await openTab(arg.url);
      const conv = g.conversationFor(tab);
      // A file with it, as the panel attaches one: its contents and its
      // thumbnail go to the agent, never to the hub.
      const file = { name: "notes-" + arg.run + ".txt", kind: "text", uri: "file:///tmp/notes.txt", text: "FILEBODY-" + arg.run, info: "1 KB", thumb: "data:image/png;base64,THUMB" + arg.run };
      g.submit(conv, { question: "first chat " + arg.run, selection: "", attachments: [file] }).catch(() => {});
      await S.until(() => conv.busy, 5000);
      await S.until(() => !conv.busy, 60000);
      return conv.uid;
    `,
      { run, url: page("chat-a", true) }
    );
    const snap = await c.call("hub.chat", { chatId: uid, watch: true });
    assert.deepEqual(Object.keys(snap).sort(), ["busy", "chatId", "harness", "messages", "offer", "page", "queued", "tabOpen", "tabPage", "title"]);
    assert.deepEqual(
      { ...snap, messages: null },
      { chatId: uid, title: snap.title, harness: "mock", page: shown("chat-a"), tabPage: shown("chat-a"), tabOpen: true, busy: false, queued: 0, offer: false, messages: null }
    );
    assert.doesNotMatch(JSON.stringify(snap), /SECRET|token|#part/);
    assert.doesNotMatch(JSON.stringify(snap), /FILEBODY|THUMB|rooms, dates and prices/, "no file's contents or thumbnail, and no page text");
    const [question, answer] = snap.messages;
    assert.deepEqual(question, {
      id: question.id,
      role: "user",
      text: `first chat ${run}`,
      selection: "",
      files: [{ name: `notes-${run}.txt`, kind: "text" }],
      page: shown("chat-a"),
      attached: question.attached,
      source: null,
    });
    assert.equal(answer.role, "assistant");
    assert.equal(answer.state, "done");
    for (const m of snap.messages) {
      for (const field of ["after", "session", "messageId", "rawTitle", "detail"]) {
        assert.equal(field in m, false, `${m.role} has ${field}`);
      }
    }
    const from = c.frames.length;
    const second = `SLOW second chat ${run}`;
    const third = `third chat ${run}`;
    assert.deepEqual(await c.call("hub.reply", { chatId: uid, text: second }), { chatId: uid, queued: false });
    await c.next((f, i) => i >= from && f.event === "hub.chat" && f.params.change === "update" && typeof f.params.append === "string", 20000);
    assert.deepEqual(await c.call("hub.reply", { chatId: uid, text: third }), { chatId: uid, queued: true });
    await chrome(`await answered(A.liveChats.get(arg.uid), "Echo: " + arg.third); return true;`, { uid, third });
    // The tab goes to another page: a state event says which.
    const mark = c.frames.length;
    await chrome(`await go(tabOf(arg.uid), arg.url); return true;`, { uid, url: page("chat-b", true) });
    // The page's title may come a moment after its address: a state event
    // for each, at most one a second.
    const moved = await c.next((f, i) => i >= mark && f.event === "hub.chat" && f.params.change === "state" && JSON.stringify(f.params.tabPage) === JSON.stringify(shown("chat-b")), 10000);
    assert.deepEqual(moved.params.page, shown("chat-a"), "its last question's page stays");
    await sleep(500);
    const list = events(c, "hub.chat", from);
    const now = await c.call("hub.chat", { chatId: uid });
    assert.deepEqual(applied(snap.messages, list), now.messages, "the snapshot and its events make the chat as it is now");
    assert.doesNotMatch(JSON.stringify([now, ...list]), /SECRET|token|#part/, "no URL carries its query or fragment");
    for (const e of list.filter(e => e.change === "state")) {
      assert.deepEqual(Object.keys(e).sort(), CHAT_STATE);
      assert.equal(e.chatId, uid);
    }
    const states = list.filter(e => e.change === "state").map(e => [e.busy, e.queued]);
    assert.ok(
      states.some(([busy, queued]) => busy && queued === 1),
      JSON.stringify(states)
    );
    assert.deepEqual(states.at(-1), [false, 0]);
    const streamed = now.messages.find(m => m.role === "assistant" && m.text.startsWith("word0 "));
    assert.ok(list.filter(e => e.change === "update" && e.id === streamed.id && typeof e.append === "string").length >= 10, "its words as appends");
    // The phone's questions: marked, each with the page its tab showed as it went.
    assert.deepEqual(
      now.messages.filter(m => m.role === "user").map(m => [m.text, m.source, m.page]),
      [
        [`first chat ${run}`, null, shown("chat-a")],
        [second, "phone", shown("chat-a")],
        [third, "phone", shown("chat-a")],
      ]
    );
    for (const q of [second, third]) {
      assert.equal(promptFor(q).length, 1, q);
      assert.ok(!promptFor(q)[0].text.includes(PHONE), `no phone rules for Chat's agent: ${q}`);
    }
    // The panel, on the chat's tab in Chat.
    const panel = await chrome(
      `
      win.gBrowser.selectedTab = tabOf(arg);
      g.setMode("chat");
      await S.until(() => questions().length === 3, 5000);
      return questions();
    `,
      uid
    );
    assert.deepEqual(panel, [
      { text: `first chat ${run}`, src: null },
      { text: second, src: "from your phone" },
      { text: third, src: "from your phone" },
    ]);
  } finally {
    c.close();
    await cleanup([], [uid]);
  }
});

test("hub.chat for a saved Chat no tab shows reads its saved messages, with the ids its tab's had; a watch on it stays as its tab closes (tabOpen false, no remove), and follows it once a tab shows it again under the same uid, where the phone's reply streams through it; once the chats file lets it go, its watch ends with removed: true and the list removes it", async () => {
  const c = await hub();
  const c2 = await hub();
  let uid = null;
  try {
    uid = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      const tab = await openTab(arg.url);
      const conv = await ask(tab, "saved chat " + arg.run);
      return conv.uid;
    `,
      { run, url: page("saved", true) }
    );
    const snap = await c.call("hub.chat", { chatId: uid, watch: true });
    let from = c.frames.length;
    await chrome(
      `
      win.gBrowser.removeTab(tabOf(arg), { animate: false });
      await S.until(() => !A.liveChats.has(arg) && A.savedChats.has(arg), 5000);
      return true;
    `,
      uid
    );
    const closed = await c.next((f, i) => i >= from && f.event === "hub.chat" && f.params.change === "state" && f.params.tabOpen === false, 10000);
    assert.deepEqual([closed.params.tabPage, closed.params.busy, closed.params.page], [null, false, shown("saved")]);
    await sleep(300);
    assert.deepEqual(
      events(c, "hub.chat", from).filter(e => e.change !== "state"),
      [],
      "the client keeps its messages"
    );
    // Read again, on another connection: the saved messages, the same ids.
    const read = await c2.call("hub.chat", { chatId: uid });
    assert.deepEqual([read.tabOpen, read.tabPage], [false, null]);
    assert.deepEqual(read.messages, snap.messages);
    assert.deepEqual(await refusal(c.call("hub.reply", { chatId: uid, text: "no tab" })), { code: "ZEN_INVALID_ARGUMENT", data: { reason: "tab_closed" } });

    // A tab shows it again, under the same uid (Recent chats' Open).
    from = c.frames.length;
    const back = await chrome(
      `
      const shown = await g.openChat(arg);
      const tab = await S.until(() => tabOf(arg), 5000);
      await S.until(() => !tab.hasAttribute("busy") && !tab.hasAttribute("pending"), 10000);
      return { shown, same: g.chatOfTab(tab).uid === arg };
    `,
      uid
    );
    assert.deepEqual(back, { shown: true, same: true });
    await c.next((f, i) => i >= from && f.event === "hub.chat" && f.params.change === "state" && f.params.tabOpen === true, 10000);
    // Its tab shows its page once that loads: a state event says so (one came
    // as the tab took the chat, while it was still blank).
    await c.next((f, i) => i >= from && f.event === "hub.chat" && f.params.change === "state" && JSON.stringify(f.params.tabPage) === JSON.stringify(shown("saved")), 10000);
    const reply = `back again ${run}`;
    assert.deepEqual(await c.call("hub.reply", { chatId: uid, text: reply }), { chatId: uid, queued: false });
    await chrome(`await answered(A.liveChats.get(arg.uid), "Echo: " + arg.reply); return true;`, { uid, reply });
    await sleep(500);
    const now = await c.call("hub.chat", { chatId: uid });
    assert.deepEqual(applied(snap.messages, events(c, "hub.chat")), now.messages, "one copy, from the first snapshot on");
    assert.deepEqual(
      now.messages.filter(m => m.role === "user").map(m => [m.text, m.source]),
      [
        [`saved chat ${run}`, null],
        [reply, "phone"],
      ]
    );
    assert.deepEqual(
      now.messages.slice(0, snap.messages.length).map(m => m.id),
      snap.messages.map(m => m.id)
    );
    // Not even while its tab loaded the page, whose label was its URL then.
    assert.doesNotMatch(JSON.stringify([now, ...events(c, "hub.chat")]), /SECRET|token|#part/, "no URL carries its query or fragment");

    // The sidebar lets it go: its tab closed, the chats file keeps none
    // unused for 30 days. Its watch ends with a last state that says so, and
    // the list's watch removes its row.
    assert.ok((await c2.call("hub.list", { watch: true })).conversations.some(r => r.id === uid));
    const at = c.frames.length;
    const at2 = c2.frames.length;
    const pruned = await chrome(
      `
      win.gBrowser.removeTab(tabOf(arg), { animate: false });
      await S.until(() => !A.liveChats.has(arg) && A.savedChats.has(arg), 5000);
      A.savedChats.get(arg).activeAt = Date.now() - 31 * 864e5;
      await A.saveChats();
      return !A.savedChats.has(arg);
    `,
      uid
    );
    assert.equal(pruned, true);
    const last = await c.next((f, i) => i >= at && f.event === "hub.chat" && f.params.chatId === uid && f.params.removed === true, 10000);
    assert.equal(last.params.change, "state");
    const out = await c2.next((f, i) => i >= at2 && f.event === "hub.list" && f.params.change === "remove" && f.params.id === uid, 10000);
    assert.deepEqual(out.params, { change: "remove", kind: "chat", id: uid });
    assert.deepEqual(await refusal(c.call("hub.chat", { chatId: uid })), { code: "ZEN_HUB_NOT_FOUND", data: { chatId: uid } });
  } finally {
    c.close();
    c2.close();
    await cleanup([], [uid]);
  }
});

test("a Chat has one name on the phone too, the one round one settled: a later title of its agent's changes neither hub.list's row nor hub.chat, no state event and no row a watched list hears has it, and the saved Chat keeps the name once its tab is closed", async () => {
  const c = await hub();
  const names = { first: `Kyoto rooms ${run}`, later: `Osaka maps ${run}` };
  let uid = null;
  const answers = async () => {
    const row = (await c.call("hub.list", {})).conversations.find(r => r.id === uid);
    return { row: row.title, chat: (await c.call("hub.chat", { chatId: uid })).title };
  };
  try {
    uid = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      const tab = await openTab(arg.url);
      return (await ask(tab, "Which rooms are free TITLE:" + arg.first)).uid;
    `,
      { url: page("settled"), first: names.first }
    );
    assert.equal((await c.call("hub.chat", { chatId: uid, watch: true })).title, names.first);
    await c.call("hub.list", { watch: true });
    const from = c.frames.length;
    assert.deepEqual(await c.call("hub.reply", { chatId: uid, text: `And in April TITLE:${names.later}` }), { chatId: uid, queued: false });
    const latest = await chrome(`const conv = A.liveChats.get(arg.uid); await S.until(() => !conv.busy && conv.sessionTitle === arg.later, 60000); return conv.sessionTitle;`, { uid, later: names.later });
    assert.equal(latest, names.later, "the agent did retitle its session");
    assert.deepEqual(await answers(), { row: names.first, chat: names.first });
    await chrome(`win.gBrowser.removeTab(tabOf(arg), { animate: false }); await S.until(() => !A.liveChats.has(arg) && A.savedChats.has(arg), 5000); return true;`, uid);
    await c.next((f, i) => i >= from && f.event === "hub.chat" && f.params.change === "state" && f.params.tabOpen === false, 10000);
    await c.next((f, i) => i >= from && f.event === "hub.list" && f.params.row?.id === uid && f.params.row.tabOpen === false, 10000);
    assert.deepEqual(await answers(), { row: names.first, chat: names.first }, "saved, with no tab");
    const heard = events(c, "hub.list", from).filter(e => e.row?.id === uid).map(e => e.row.title);
    heard.push(...events(c, "hub.chat", from).filter(e => e.change === "state").map(e => e.title));
    assert.deepEqual([...new Set(heard)], [names.first]);
  } finally {
    c.close();
    await cleanup([], [uid]);
  }
});

test("hub.reply into a Chat: at once when idle with its tab's page then, and when it waits for the turn's end, with its tab's page as it goes out; at most 5 of the phone's wait (ZEN_HUB_LIMIT), as the list's row counts them; no tab, tab_closed; an unknown chatId, or a taskId given as one, ZEN_HUB_NOT_FOUND", async () => {
  const c = await hub();
  let uid = null;
  let task = null;
  try {
    uid = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      const tab = await openTab(arg.url);
      const conv = await ask(tab, "reply chat " + arg.run);
      return conv.uid;
    `,
      { run, url: page("reply-a", true) }
    );
    const idle = `idle reply ${run}`;
    assert.deepEqual(await c.call("hub.reply", { chatId: uid, text: idle }), { chatId: uid, queued: false });
    await chrome(`await answered(A.liveChats.get(arg.uid), "Echo: " + arg.idle); return true;`, { uid, idle });
    // Busy: the phone's message waits, and goes with the page its tab shows then.
    await chrome(
      `
      const conv = A.liveChats.get(arg.uid);
      g.submit(conv, { question: "SLOW reply stream " + arg.run, selection: "", attachments: [] }).catch(() => {});
      await S.until(() => conv.busy && conv.messages.at(-1)?.role === "assistant", 20000);
      return true;
    `,
      { uid, run }
    );
    const later = `later reply ${run}`;
    assert.deepEqual(await c.call("hub.reply", { chatId: uid, text: later }), { chatId: uid, queued: true });
    const sent = await chrome(
      `
      const conv = A.liveChats.get(arg.uid);
      await go(tabOf(arg.uid), arg.b);
      await answered(conv, "Echo: " + arg.later);
      return conv.messages.filter(m => m.role === "user").map(m => [m.text, m.source, m.page?.url ?? null]);
    `,
      { uid, later, b: page("reply-b", true) }
    );
    assert.deepEqual(sent, [
      [`reply chat ${run}`, null, page("reply-a", true)],
      [idle, "phone", page("reply-a", true)],
      [`SLOW reply stream ${run}`, null, page("reply-a", true)],
      [later, "phone", page("reply-b", true)],
    ]);
    assert.ok(promptFor(later)[0].resources.includes(page("reply-b", true)), "the agent got the page the tab showed as it went");
    assert.equal(promptFor(idle).length, 1);

    // At most 5 of the phone's wait.
    await chrome(
      `
      const conv = A.liveChats.get(arg.uid);
      g.submit(conv, { question: "HOLDTURN hold replies " + arg.run, selection: "", attachments: [] }).catch(() => {});
      await S.until(() => conv.busy && conv.messages.at(-1)?.role === "assistant" && conv.messages.at(-1).text, 30000);
      return true;
    `,
      { uid, run }
    );
    for (let i = 1; i <= 5; i++) {
      assert.deepEqual(await c.call("hub.reply", { chatId: uid, text: `queued ${i} ${run}` }), { chatId: uid, queued: true });
    }
    assert.deepEqual(await refusal(c.call("hub.reply", { chatId: uid, text: `sixth ${run}` })), {
      code: "ZEN_HUB_LIMIT",
      data: { limit: "queued", max: 5 },
    });
    assert.deepEqual([(await c.call("hub.chat", { chatId: uid })).queued], [5]);
    const waiting = (await c.call("hub.list", {})).conversations.find(r => r.id === uid);
    assert.deepEqual([waiting.busy, waiting.queued], [true, 5]);
    await chrome(
      `
      const conv = A.liveChats.get(arg);
      A.cancel(conv);
      await S.until(() => !conv.busy, 30000);
      A.setDraft(conv, null);
      win.gBrowser.removeTab(tabOf(arg), { animate: false });
      await S.until(() => !A.liveChats.has(arg), 5000);
      return true;
    `,
      uid
    );
    // No tab shows it now.
    const closed = { code: "ZEN_INVALID_ARGUMENT", data: { reason: "tab_closed" } };
    assert.deepEqual(await refusal(c.call("hub.reply", { chatId: uid, text: `closed ${run}` })), closed);
    assert.deepEqual(await refusal(c.call("hub.continue", { chatId: uid })), closed);
    // Unknown, and a Work task's id given as a chatId (and a Chat's as a taskId).
    task = await chrome(`const t = await newTask("not a chat " + arg); await answered(t, "Echo: not a chat"); return t.uid;`, run);
    for (const chatId of ["no-such-chat", task]) {
      for (const [method, params] of [
        ["hub.chat", { chatId }],
        ["hub.reply", { chatId, text: "hi" }],
        ["hub.continue", { chatId }],
        ["hub.editLoss", { chatId, id: 1 }],
        ["hub.edit", { chatId, id: 1, text: "hi" }],
        ["hub.answer", { chatId, id: 1, answers: null }],
      ]) {
        assert.deepEqual(await refusal(c.call(method, params)), { code: "ZEN_HUB_NOT_FOUND", data: { chatId } }, `${method} ${chatId}`);
      }
    }
    assert.deepEqual(await refusal(c.call("hub.chat", { taskId: uid })), { code: "ZEN_HUB_NOT_FOUND", data: { taskId: uid } });
    assert.deepEqual(await refusal(c.call("hub.reply", { taskId: uid, text: "hi" })), { code: "ZEN_HUB_NOT_FOUND", data: { taskId: uid } });
  } finally {
    c.close();
    await cleanup(task ? [task] : [], [uid]);
  }
});

test("a private window's Chat is never listed and can't be named: no uid, absent from hub.list while it's there, and its window's glue gives the hub neither its tab nor a Continue in Work", async () => {
  const c = await hub();
  try {
    const out = await chrome(
      `
      const pwin = win.OpenBrowserWindow({ private: true });
      // Open for the hub's calls below; the finally closes it.
      win.hubChatsPrivateWindow = pwin;
      await S.until(() => pwin.ucAgentSidebar?.AgentService && pwin.gBrowser, 30000);
      await pwin.delayedStartupPromise;
      await pwin.gZenWorkspaces?.promiseInitialized;
      const tab = await openTab(arg.url, pwin);
      const conv = await ask(tab, "PRIVATE chat " + arg.run, pwin);
      // As if the agent had offered Work: the phone's press does nothing here.
      conv.workOffer = { question: conv.messages.find(m => m.role === "user") };
      const tasks = A.tasks.size;
      const res = {
        answered: conv.messages.some(m => m.role === "assistant"),
        uid: conv.uid,
        keep: conv.keep,
        live: [...A.liveChats.values()].includes(conv),
        tab: pwin.ucAgentSidebar.tabOfChat(conv),
        continued: pwin.ucAgentSidebar.continueFromPhone(conv),
        newTasks: A.tasks.size - tasks,
        offer: !!conv.workOffer,
        id: String(conv.id),
      };
      conv.workOffer = null;
      return res;
    `,
      { url: page("private", true), run }
    );
    assert.equal(out.answered, true);
    assert.deepEqual(
      { uid: out.uid, keep: out.keep, live: out.live, tab: out.tab, continued: out.continued, newTasks: out.newTasks, offer: out.offer },
      { uid: null, keep: false, live: false, tab: null, continued: null, newTasks: 0, offer: true }
    );
    // The window and its chat are still there.
    assert.equal(await chrome(`return !win.hubChatsPrivateWindow.closed;`), true);
    const { conversations } = await c.call("hub.list", {});
    assert.doesNotMatch(JSON.stringify(conversations), /PRIVATE chat|\/hc\/private-/);
    for (const chatId of [out.id, "null", "undefined"]) {
      assert.deepEqual(await refusal(c.call("hub.chat", { chatId })), { code: "ZEN_HUB_NOT_FOUND", data: { chatId } });
      assert.deepEqual(await refusal(c.call("hub.reply", { chatId, text: "hi" })), { code: "ZEN_HUB_NOT_FOUND", data: { chatId } });
      assert.deepEqual(await refusal(c.call("hub.continue", { chatId })), { code: "ZEN_HUB_NOT_FOUND", data: { chatId } });
      // Nor its messages: no edit, no answer from the phone.
      assert.deepEqual(await refusal(c.call("hub.editLoss", { chatId, id: 1 })), { code: "ZEN_HUB_NOT_FOUND", data: { chatId } });
      assert.deepEqual(await refusal(c.call("hub.edit", { chatId, id: 1, text: "hi" })), { code: "ZEN_HUB_NOT_FOUND", data: { chatId } });
      assert.deepEqual(await refusal(c.call("hub.answer", { chatId, id: 1, answers: null })), { code: "ZEN_HUB_NOT_FOUND", data: { chatId } });
    }
  } finally {
    c.close();
    await chrome(`
      win.hubChatsPrivateWindow?.close();
      delete win.hubChatsPrivateWindow;
      return true;
    `).catch(() => {});
  }
});

test("hub.continue: without the offer, no_offer; with it, the offer's press in the tab's window with nothing on the screen changing: a new task asks the offer's question, then Continue in Work., carrying the chat, marked as from the phone and under the phone's rules; the Chat's offer goes and its note leads to the task, in its panel too; the window's new task stays as it was", async () => {
  const c = await hub();
  let uid = null;
  const tasks = [];
  try {
    uid = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      const tab = await openTab(arg.url);
      const conv = await ask(tab, "plain question " + arg.run);
      return conv.uid;
    `,
      { run, url: page("go-a", true) }
    );
    assert.deepEqual(await refusal(c.call("hub.continue", { chatId: uid })), { code: "ZEN_INVALID_ARGUMENT", data: { reason: "no_offer" } });

    // The sidebar closed, and a new task waiting in Work's box.
    const asked = `OFFERWORK book the room ${run}`;
    const before1 = await chrome(
      `
      const waiting = await g.newTask();
      // Typed, as the user would: the box keeps them as the panel turns to Chat.
      V.type("mine, not sent");
      g.setMode("chat");
      const tab = tabOf(arg.uid);
      win.gBrowser.selectedTab = tab;
      const conv = await ask(tab, arg.asked);
      await S.until(() => conv.workOffer, 5000);
      win.SidebarController.hide();
      await S.until(() => !win.SidebarController.isOpen, 5000);
      win.gBrowser.selectedBrowser.focus();
      await S.sleep(200);
      arg.tabSelected = tab;
      return { screen: screen(), waiting: waiting.uid, draft: waiting.draft?.text ?? null };
    `,
      { uid, asked }
    );
    assert.equal(before1.draft, "mine, not sent");
    assert.equal((await c.call("hub.chat", { chatId: uid })).offer, true);
    const result = await c.call("hub.continue", { chatId: uid });
    assert.deepEqual(Object.keys(result).sort(), ["chatId", "taskId"]);
    assert.equal(result.chatId, uid);
    tasks.push(result.taskId);
    const after1 = await chrome(
      `
      const task = A.tasks.get(arg.taskId);
      const chat = A.liveChats.get(arg.uid);
      arg.tabSelected = tabOf(arg.uid);
      const screenNow = screen();
      await S.until(() => !task.busy && task.messages.at(-1)?.role === "assistant", 60000);
      await S.until(() => chat.messages.some(m => m.role === "note" && m.task === task.uid), 10000);
      await S.sleep(500);
      const first = task.messages.find(m => m.role === "user");
      const waiting = [...A.conversations.values()].find(conv => conv.uid === arg.waiting);
      return {
        screen: screenNow,
        screenLater: screen(),
        task: { kind: task.kind, harness: task.harness, listed: A.isListed(task), text: first.text, source: first.source, carries: first.carried?.uid === chat.uid },
        offer: chat.workOffer,
        note: chat.messages.filter(m => m.role === "note").map(m => ({ text: m.text, task: m.task === task.uid })),
        waiting: { listed: A.tasks.has(arg.waiting), messages: waiting.messages.length, draft: waiting.draft?.text ?? null, current: g.currentTask === waiting },
      };
    `,
      { uid, taskId: result.taskId, waiting: before1.waiting }
    );
    assert.deepEqual(after1.screen, before1.screen, "nothing on the screen changed, the focus on the page included");
    assert.deepEqual(after1.screenLater, before1.screen, "nor once the task's turn ended");
    assert.deepEqual(after1.task, { kind: "work", harness: "mock", listed: true, text: `${asked}\n${LINE}`, source: "phone", carries: true });
    assert.equal(after1.offer, null, "the offer went");
    assert.deepEqual(after1.note, [{ text: "Continued in Work", task: true }]);
    assert.deepEqual(after1.waiting, { listed: false, messages: 0, draft: "mine, not sent", current: true });
    // The task's first prompt: the chat it carries, the phone's rules, then the question.
    const sentPrompt = promptFor(`${asked}\n${LINE}`);
    assert.equal(sentPrompt.length, 1);
    assert.ok(sentPrompt[0].text.includes(TAG), "the chat it carries");
    assert.ok(sentPrompt[0].text.includes(PHONE), "the phone's rules");
    // hub.chat reads the task: its first question from the phone, its carried chat's pages without query or fragment.
    const read = await c.call("hub.chat", { taskId: result.taskId });
    const first = read.messages.find(m => m.role === "user");
    assert.equal(first.source, "phone");
    assert.deepEqual([first.carried.url, first.carried.title], [shown("go-a").url, shown("go-a").title]);
    assert.ok(
      first.carried.messages.filter(m => m.role === "user").every(m => m.page.url === shown("go-a").url),
      JSON.stringify(first.carried.messages)
    );
    assert.doesNotMatch(JSON.stringify(read), /SECRET|token|#part/);
    assert.deepEqual(await refusal(c.call("hub.continue", { chatId: uid })), { code: "ZEN_INVALID_ARGUMENT", data: { reason: "no_offer" } }, "the offer went with the press");

    // The panel open on the chat, in Chat: it goes on showing it, with the note.
    const before2 = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      const tab = tabOf(arg.uid);
      win.gBrowser.selectedTab = tab;
      const conv = await ask(tab, "OFFERWORK book it again " + arg.run);
      await S.until(() => conv.workOffer && V.visible(V.$("offer")), 5000);
      // The offer shows at once, the thread at the panel's next render.
      await S.until(() => questions().length === conv.messages.filter(m => m.role === "user").length, 5000);
      V.$("input").focus();
      await S.sleep(200);
      arg.tabSelected = tab;
      return { screen: screen(), questions: questions().length };
    `,
      { uid, run }
    );
    const second = await c.call("hub.continue", { chatId: uid });
    tasks.push(second.taskId);
    const after2 = await chrome(
      `
      const task = A.tasks.get(arg.taskId);
      arg.tabSelected = tabOf(arg.uid);
      const screenNow = screen();
      await S.until(() => !task.busy && task.messages.at(-1)?.role === "assistant", 60000);
      const note = await S.until(() => [...V.pdoc().querySelectorAll("#messages .msg.note")].find(n => n.querySelector(".note-task") && n.textContent.includes(AS.taskName(task))), 10000);
      await S.sleep(500);
      return { screen: screenNow, screenLater: screen(), offer: V.visible(V.$("offer")), questions: questions().length, note: note.textContent, mode: g.mode };
    `,
      { uid, taskId: second.taskId }
    );
    assert.deepEqual(after2.screen, before2.screen, "nothing on the screen changed, the focus in the Chat's box included");
    assert.deepEqual(after2.screenLater, before2.screen, "nor once the task's turn ended");
    assert.deepEqual([after2.offer, after2.questions, after2.mode], [false, 3, "chat"]);
    assert.equal(before2.questions, 3);
    assert.ok(after2.note.startsWith("Continued in Work"), after2.note);
  } finally {
    c.close();
    await chrome(
      `
      // The window's new task as '+ New task' left it: nothing of the user's in it.
      for (const conv of A.conversations.values()) if (conv.kind === "work" && !A.tasks.has(conv.uid) && conv.draft?.text === "mine, not sent") A.setDraft(conv, null);
      return true;
    `
    ).catch(() => {});
    await cleanup(tasks, [uid]);
  }
});

test("hub.unwatch {chatId} ends a Chat's watch, and Chats count with Work chats toward a connection's 16 watched chats; the log has each new method's call, never its params", async () => {
  const c = await hub();
  let ids = null;
  try {
    ids = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      const tab = await openTab(arg.url);
      const conv = await ask(tab, "unwatch chat " + arg.run);
      const tasks = [];
      for (let i = 0; i < 16; i++) {
        const task = A.createTask({ source: "new" });
        A.addTask(task, "hub chats watch " + i + " " + arg.run);
        tasks.push(task.uid);
      }
      return { chat: conv.uid, tasks };
    `,
      { run, url: page("unwatch") }
    );
    assert.deepEqual(await c.call("hub.unwatch", { chatId: ids.chat }), { ok: false });
    await c.call("hub.chat", { chatId: ids.chat, watch: true });
    // Watched again, it takes no other place.
    await c.call("hub.chat", { chatId: ids.chat, watch: true });
    for (const taskId of ids.tasks.slice(0, 15)) {
      await c.call("hub.chat", { taskId, watch: true });
    }
    assert.deepEqual(await refusal(c.call("hub.chat", { taskId: ids.tasks[15], watch: true })), { code: "ZEN_HUB_LIMIT", data: { limit: "chats", max: 16 } });
    assert.deepEqual(await c.call("hub.unwatch", { chatId: ids.chat }), { ok: true });
    assert.deepEqual(await c.call("hub.unwatch", { chatId: ids.chat }), { ok: false });
    assert.equal((await c.call("hub.chat", { taskId: ids.tasks[15], watch: true })).taskId, ids.tasks[15]);
    assert.deepEqual(await refusal(c.call("hub.chat", { chatId: ids.chat, watch: true })), { code: "ZEN_HUB_LIMIT", data: { limit: "chats", max: 16 } });
    // Unwatched: its changes no longer come.
    const mark = c.frames.length;
    await chrome(`await ask(tabOf(arg.chat), "after its unwatch " + arg.run); return true;`, { chat: ids.chat, run });
    await sleep(500);
    assert.deepEqual(
      c.frames.slice(mark).filter(f => f.event === "hub.chat" && f.params.chatId === ids.chat),
      []
    );
  } finally {
    c.close();
    await cleanup(ids?.tasks ?? [], ids ? [ids.chat] : []);
  }
  const log = readFileSync(join(homedir(), ".zenius-dev", "logs", `${process.env.ZENIUS_INSTANCE}.log`), "utf8");
  for (const method of ["hub.list", "hub.chat", "hub.reply", "hub.continue", "hub.unwatch"]) {
    assert.match(log, new RegExp(`rpc ${method.replace(".", "\\.")} [\\d.]+ms (?:ok|ZEN_[A-Z_]+) \\(hub socket\\)`), method);
  }
  const hubLines = log.split("\n").filter(line => line.includes("(hub socket)"));
  assert.ok(hubLines.length > 0);
  for (const line of hubLines) {
    assert.match(line, /rpc (?:hub\.[A-Za-z]+|\(unknown method\)) [\d.]+ms [A-Za-z_]+ \(hub socket(?:, before hub\.auth|, a frame over \d+ bytes)?\)$/, line);
  }
  assert.ok(!log.includes(ids?.chat ?? "no chat"), "no chatId in the log");
  assert.ok(!log.includes(`idle reply ${run}`), "no reply's text in the log");
});
