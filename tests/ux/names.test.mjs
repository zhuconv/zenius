// The names of the sidebar's chats and tasks (docs/agent-sidebar.md, "A
// task's name"): the title an agent gives its session, which Claude Code
// sends during the first turn and Codex once that turn has ended (ACP's
// session_info_update; agy's comes from its session list, which
// tests/observe/sidebarlimits.test.mjs covers), else the first question cut
// short. A task's Rename comes first, then the name its agent gave its
// first zenius task. Round one settles the name: nothing the agent does later
// changes it. What 0.3.0 saved keeps the names it showed. The agents are the
// sidebar's mock (tests/fixtures/agent-sidebar), on loopback only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connect } from "../../scripts/lib/rpc.mjs";

const FIX = new URL("../fixtures/agent-sidebar/", import.meta.url).pathname;
const SCENE = readFileSync(join(FIX, "scene.js"), "utf8");
const instance = process.env.ZENIUS_INSTANCE;
const PREF = "uc.agent-sidebar.config";
const PREF_UNKNOWN = "zenius.agentSidebar.allowUnknownAgents";
const run = Date.now().toString(36).slice(-5);
// A question too long for a name, which is cut at a word's end.
const LONG = "Find the cheapest flight from Austin to Tokyo in March and book the morning one";
const LONG_CUT = "Find the cheapest flight…";
// Two questions in Chinese, as escapes: a wide character takes two
// columns, and the CJK comma ends a clause wherever it is.
const WIDE = "\u5e2e\u6211\u67e5\u4e00\u4e0b\u4e0b\u5468\u4ece\u5965\u65af\u6c40\u98de\u4e1c\u4eac\u6700\u4fbf\u5b9c\u7684\u822a\u73ed\uff0c\u7136\u540e\u8ba2\u65e9\u4e0a\u90a3\u73ed";
const WIDE_CUT = "\u5e2e\u6211\u67e5\u4e00\u4e0b\u4e0b\u5468\u4ece\u5965\u65af\u6c40\u98de\u4e1c\u2026";
const WIDE_CLAUSE = "\u67e5\u4e00\u4e0b\u4e1c\u4eac\u7684\u5929\u6c14\uff0c\u7136\u540e\u544a\u8bc9\u6211\u660e\u5929\u8981\u4e0d\u8981\u5e26\u4f1e\u548c\u5916\u5957";
const WIDE_CLAUSE_CUT = "\u67e5\u4e00\u4e0b\u4e1c\u4eac\u7684\u5929\u6c14\u2026";
// A question asked on two lines: its first names it.
const LINES = "Tokyo trip\nFind the cheapest flight from Austin in March, mornings only";

let client;
let server;
let dir;

const www = () => `http://127.0.0.1:${server.address().port}`;
/** Chrome JS with the sidebar's scene helpers (`S`) first; `arg` is bound to `arg`. */
const chrome = (code, arg) => client.call("dev.evalChrome", { code: `${SCENE}\n${HELPERS}\n${code}`, arg });

// Chrome helpers: the panel's header, a row of the directory, its search, a
// task with no agent run, and a question in a tab's chat.
const HELPERS = `
  const g = win.ucAgentSidebar;
  const A = g?.AgentService;
  const M = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
  const { sidebarView } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/sidebarview.sys.mjs");
  const V = sidebarView(win, { frameMs: null });
  const $ = id => V.$(id);
  const header = () => ({ name: $("title").textContent, tip: $("title").title });
  const rowOf = uid => V.drawer()?.querySelector('.asb-dir-row[data-task="' + uid + '"], .asb-dir-row[data-chat="' + uid + '"]') ?? null;
  const shownRow = uid => {
    const row = rowOf(uid);
    return row && { name: row.querySelector(".asb-dir-rt > b")?.textContent ?? null, tip: row.title };
  };
  const search = query => {
    const field = V.drawer().querySelector(".asb-dir-search input");
    field.value = query;
    field.dispatchEvent(new win.Event("input", { bubbles: true }));
  };
  const openDirectory = async () => {
    if (!g.directoryOpen) g.toggleDirectory();
    await S.until(() => g.directoryOpen && !V.drawer().hidden, 3000);
  };
  /** A task of the user's that no agent ran: its question and an answer. */
  const task = text => {
    const conv = A.createTask({ source: "new" });
    conv.push({ role: "user", text, selection: "", files: [], attachments: [] });
    conv.push({ role: "assistant", text: "Done.", state: "done" });
    A.addTask(conv, text);
    A.refreshTask(conv);
    return conv;
  };
  const openTab = async url => {
    const tab = win.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    win.gBrowser.selectedTab = tab;
    await S.until(() => tab.linkedBrowser.currentURI.spec === url && !tab.hasAttribute("busy"), 10000);
    return tab;
  };
  /** Ask in the chat of \`tab\`, through the glue as the panel does, and wait for the answer. */
  const ask = async (tab, question) => {
    const conv = g.conversationFor(tab);
    g.submit(conv, { question, selection: "", attachments: [] }).catch(() => {});
    await S.until(() => conv.busy, 5000);
    await S.until(() => !conv.busy, 30000);
    return conv;
  };
`;

before(async () => {
  if (!instance) {
    throw new Error("ZENIUS_INSTANCE is not set; run tests/ux/run.sh");
  }
  client = await connect(instance, { callTimeout: 60000 });
  server = createServer((req, res) => {
    const name = new URL(req.url, "http://x").pathname.match(/^\/names\/([a-z0-9-]+)\.html$/)?.[1];
    if (!name) {
      res.writeHead(404).end("not found");
      return;
    }
    res
      .writeHead(200, { "content-type": "text/html; charset=utf-8" })
      .end(`<!doctype html><html><head><meta charset="utf-8"><title>Prices ${name}</title></head><body><p>This year's prices for ${name}.</p></body></html>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  dir = mkdtempSync(join(tmpdir(), "zen-ux-names-"));
  const base = join(dir, "config-base.json");
  execFileSync(process.execPath, [join(FIX, "config.mjs"), "--instance", instance, "--out", base, "--www", www(), "--logs", join(dir, "logs")]);
  // A mock that looks like claude-agent-acp and forks as it does (--uuid),
  // titling a fork as Claude Code does.
  const cfg = JSON.parse(readFileSync(base, "utf8"));
  const claude = cfg.agents.mockclaude;
  cfg.agents.mockfork = {
    ...claude,
    name: "Mock Fork",
    args: [...claude.args.slice(0, 2), join(dir, "logs", "mock-fork.log"), "--claude", "--uuid"],
    env: { ...claude.env, CLAUDE_CODE_EXECUTABLE: "claude" },
  };
  const config = join(dir, "config.json");
  writeFileSync(config, JSON.stringify(cfg, null, 2));
  await chrome(
    `
    await A.tasksReady;
    Services.prefs.setBoolPref(${JSON.stringify(PREF_UNKNOWN)}, true);
    Services.prefs.setStringPref(${JSON.stringify(PREF)}, arg);
    await A.loadConfig();
    return true;
  `,
    config
  );
});

after(async () => {
  try {
    await chrome(`
      Services.prefs.setStringPref(${JSON.stringify(PREF)}, "none");
      Services.prefs.clearUserPref(${JSON.stringify(PREF_UNKNOWN)});
      // This file's agents log into its folder, which goes below: they end
      // here, as continuework.test.mjs's do.
      for (const conn of [...A.conns.values()]) A.stop(conn);
      g.closeDirectory();
      g.setMode("chat");
      if (win.SidebarController.isOpen && win.SidebarController.currentID === "viewAgentSidebar") win.SidebarController.hide();
      return true;
    `).catch(() => {});
  } finally {
    client?.close();
    server?.closeAllConnections();
    server?.close();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("a question cut short names a chat or a task until its agent's title comes: its first line's first sentence, at most 28 columns with a wide character taking two, cut at a clause's end (an ASCII mark's before a space only), else a word's, with …; a task shows the user's name, else its agent's zenius task's or its program's, else its session's title, else its question as asked cut short, and its tooltip has the question on one line", async () => {
  const out = await chrome(
    `
    const names = conv => ({ name: M.taskName(conv), own: M.ownTaskName(conv), tip: M.taskTip(conv) });
    return {
      short: {
        fits: M.shortName("Plan a picnic"),
        stop: M.shortName("Summarize this page."),
        early: M.shortName("Mr. Lee's trip notes"),
        sentence: M.shortName("What is the refund policy? I bought it last week."),
        line: M.shortName("\\n  Compare the two plans  \\nwith their prices"),
        word: M.shortName(arg.long),
        edge: M.shortName("Show me the cheapest hotels near the station tonight"),
        clause: M.shortName("Book a room in Kyoto, near the station, for two nights"),
        time: M.shortName("Remind me at 10:30 to call the bank about my card"),
        number: M.shortName("Compare prices for 2,000 and 3,500 units of paper"),
        ratio: M.shortName("Resize the photo to 16:9 and then crop the edges a bit"),
        wide: M.shortName(arg.wide),
        wideClause: M.shortName(arg.wideClause),
        oneWord: M.shortName("a".repeat(50)),
        empty: M.shortName(""),
      },
      names: {
        asked: names({ title: arg.long }),
        short: names({ title: "Plan a picnic" }),
        titled: names({ title: arg.long, sessionTitle: "Tokyo flights" }),
        renamed: names({ title: arg.long, sessionTitle: "Tokyo flights", userTitle: "March trip" }),
        renamedUntitled: names({ title: arg.long, userTitle: "March trip" }),
        lines: names({ title: M.oneLine(arg.lines, 80), question: arg.lines }),
        linesTitled: names({ title: M.oneLine(arg.lines, 80), question: arg.lines, sessionTitle: "Tokyo flights" }),
        zen: names({ title: "Tokyo flights 2", named: true, sessionTitle: "Flights to Tokyo" }),
        external: names({ title: "nightly-report", external: true, sessionTitle: "Nightly report" }),
        none: names(null),
      },
    };
  `,
    { long: LONG, wide: WIDE, wideClause: WIDE_CLAUSE, lines: LINES }
  );
  const asked = LINES.replace("\n", " ");
  assert.deepEqual(out.short, {
    fits: "Plan a picnic",
    stop: "Summarize this page",
    early: "Mr. Lee's trip notes",
    sentence: "What is the refund policy?",
    line: "Compare the two plans",
    word: LONG_CUT,
    edge: "Show me the cheapest hotels…",
    clause: "Book a room in Kyoto…",
    time: "Remind me at 10:30 to call…",
    number: "Compare prices for 2,000…",
    ratio: "Resize the photo to 16:9…",
    wide: WIDE_CUT,
    wideClause: WIDE_CLAUSE_CUT,
    oneWord: `${"a".repeat(27)}…`,
    empty: "",
  });
  assert.deepEqual(out.names, {
    asked: { name: LONG_CUT, own: LONG_CUT, tip: LONG },
    short: { name: "Plan a picnic", own: "Plan a picnic", tip: "Plan a picnic" },
    titled: { name: "Tokyo flights", own: "Tokyo flights", tip: `Tokyo flights\n${LONG}` },
    renamed: { name: "March trip", own: "Tokyo flights", tip: `March trip\n${LONG}` },
    renamedUntitled: { name: "March trip", own: LONG_CUT, tip: `March trip\n${LONG}` },
    lines: { name: "Tokyo trip", own: "Tokyo trip", tip: asked },
    linesTitled: { name: "Tokyo flights", own: "Tokyo flights", tip: `Tokyo flights\n${asked}` },
    zen: { name: "Tokyo flights 2", own: "Tokyo flights 2", tip: "Tokyo flights 2" },
    external: { name: "nightly-report", own: "nightly-report", tip: "nightly-report" },
    none: { name: "", own: "", tip: "" },
  });
});

test("a Work task shows the title its agent gives the session, which Claude Code sends during the first turn, and its question cut short until one comes: in the header and its row, whose tooltips have the question whole, and the search finds it by the question's words too; a Rename left as it was renames nothing; a Rename wins, its field offers the title back, and an empty one brings it back; the tasks file keeps the title, and a task restored from it shows it", async () => {
  const title = `Tokyo flights ${run}`;
  const out = await chrome(
    `
    await S.openPanel();
    g.setMode("work");
    const plain = task(arg.long + " " + arg.run);
    const conv = await g.newTask();
    const res = {};
    let back = null;
    try {
      // No agent has titled it: its question cut short, whole in the tooltips.
      g.showTask(plain);
      await S.until(() => header().name === arg.cut, 3000);
      res.plain = { header: header() };
      // A Rename left as it was renames nothing, so the agent's title can
      // still come, and the name shown keeps no "…" as the user's.
      const pview = V.pdoc().defaultView;
      $("title").dispatchEvent(new pview.MouseEvent("dblclick", { bubbles: true }));
      await S.until(() => $("title").querySelector("input"), 3000);
      const kept = $("title").querySelector("input");
      res.leftAsItWas = { value: kept.value };
      kept.dispatchEvent(new pview.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await S.until(() => !$("title").querySelector("input"), 3000);
      Object.assign(res.leftAsItWas, { header: header().name, user: plain.userTitle ?? null });
      await openDirectory();
      await S.until(() => rowOf(plain.uid), 3000);
      res.plainRow = shownRow(plain.uid);
      g.closeDirectory();
      // Claude Code's title comes during the first turn.
      g.showTask(conv);
      await A.send(conv, { question: arg.long + ", then email me the times TITLE:" + arg.title });
      await S.until(() => header().name === arg.title, 5000);
      res.titled = { header: header(), title: conv.sessionTitle };
      await openDirectory();
      await S.until(() => shownRow(conv.uid)?.name === arg.title, 3000);
      res.row = shownRow(conv.uid);
      // Found by the question's words, which its name doesn't show.
      search("austin to tokyo in march");
      await S.until(() => rowOf(conv.uid), 3000);
      res.found = !!rowOf(conv.uid);
      search("");
      g.closeDirectory();
      // The user's name wins; the field offers the agent's title back, and
      // an empty name brings it.
      A.renameTask(conv, "March trip " + arg.run);
      await S.until(() => header().name === "March trip " + arg.run, 3000);
      res.renamed = { header: header().name, tip: header().tip.split("\\n").slice(0, 2) };
      const view = V.pdoc().defaultView;
      $("title").dispatchEvent(new view.MouseEvent("dblclick", { bubbles: true }));
      await S.until(() => $("title").querySelector("input"), 3000);
      const field = $("title").querySelector("input");
      res.field = { value: field.value, placeholder: field.placeholder };
      field.value = "";
      field.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await S.until(() => header().name === arg.title, 3000);
      res.emptied = { header: header().name, user: conv.userTitle ?? null };
      // Saved with the task, and back with it.
      await A.saveTasks();
      const data = await IOUtils.readJSON(A.tasksPath());
      const saved = data.tasks.find(t => t.uid === conv.uid);
      res.saved = saved?.sessionTitle ?? null;
      back = A.restoreTask(JSON.parse(JSON.stringify({ ...saved, uid: "restored-" + conv.uid, zen: null })));
      res.restored = { title: back.sessionTitle, name: M.taskName(back) };
      return res;
    } finally {
      g.closeDirectory();
      if (back) A.forget(back);
      A.removeTask(plain);
      A.removeTask(conv);
      g.setMode("chat");
    }
  `,
    { long: LONG, cut: LONG_CUT, run, title }
  );
  // The tooltips have the questions whole: neither is 200 characters long.
  const plain = `${LONG} ${run}`;
  const asked = `${LONG}, then email me the times TITLE:${title}`;
  assert.equal(out.plain.header.name, LONG_CUT, "an untitled task's header: its question cut short");
  assert.equal(out.plain.header.tip.split("\n")[0], plain, "and its tooltip, the question whole");
  assert.deepEqual(out.leftAsItWas, { value: LONG_CUT, header: LONG_CUT, user: null }, "a Rename left as it was renames nothing");
  assert.deepEqual(out.plainRow, { name: LONG_CUT, tip: out.plainRow.tip }, "its row too");
  assert.equal(out.plainRow.tip.split("\n")[0], plain, "with the question whole in the row's tooltip");
  assert.equal(out.titled.title, title, "the agent's title, from its session_info_update");
  assert.equal(out.titled.header.name, title, "names the task in the header");
  assert.deepEqual(out.titled.header.tip.split("\n").slice(0, 2), [title, asked], "whose tooltip has the question after it");
  assert.deepEqual([out.row.name, ...out.row.tip.split("\n").slice(0, 2)], [title, title, asked], "and in its row");
  assert.equal(out.found, true, "the search finds the task by its question's words");
  assert.deepEqual(out.renamed, { header: `March trip ${run}`, tip: [`March trip ${run}`, asked] }, "a Rename wins");
  assert.deepEqual(out.field, { value: `March trip ${run}`, placeholder: title }, "Rename's field offers the agent's title as what an empty name brings back");
  assert.deepEqual(out.emptied, { header: title, user: null }, "and an empty name brings it back");
  assert.equal(out.saved, title, "the tasks file keeps the title");
  assert.deepEqual(out.restored, { title, name: title }, "and a task restored from it shows it");
});

test("a title comes to a task the directory shows at once, on one line and at most 80 characters, and the search finds the task by it; a title that is no text, or only spaces, changes nothing", async () => {
  const out = await chrome(
    `
    await S.openPanel();
    g.setMode("work");
    const conv = task("Plan a picnic " + arg.run);
    const res = {};
    try {
      await openDirectory();
      await S.until(() => rowOf(conv.uid), 3000);
      res.before = shownRow(conv.uid).name;
      A.takeSessionTitle(conv, "Weekend\\n  picnic   plan " + arg.run);
      await S.until(() => shownRow(conv.uid)?.name !== res.before, 3000);
      res.after = shownRow(conv.uid).name;
      search("weekend picnic plan");
      await S.until(() => rowOf(conv.uid), 3000);
      res.found = !!rowOf(conv.uid);
      search("");
      for (const junk of [42, null, undefined, "   ", { title: "x" }]) A.takeSessionTitle(conv, junk);
      res.junk = conv.sessionTitle;
      A.takeSessionTitle(conv, "x".repeat(200));
      res.long = conv.sessionTitle;
      return res;
    } finally {
      g.closeDirectory();
      A.removeTask(conv);
      g.setMode("chat");
    }
  `,
    { run }
  );
  assert.deepEqual(
    { before: out.before, after: out.after, found: out.found, junk: out.junk },
    { before: `Plan a picnic ${run}`, after: `Weekend picnic plan ${run}`, found: true, junk: `Weekend picnic plan ${run}` }
  );
  assert.equal(out.long, `${"x".repeat(79)}…`, "a title of 200 characters is cut at 80");
});

test("a chat shows the title its agent gives the session, as Codex's comes once the first turn has ended, and its first question cut short while it has none: in the directory's chats, whose tooltip has the question whole; a title that comes while the directory is open shows at once, and the search finds the chat by it; the chats file keeps the title, and a chat restored from it has it", async () => {
  const title = `Price changes ${run}`;
  const out = await chrome(
    `
    await S.openPanel();
    g.setMode("chat");
    const tabs = [];
    const res = {};
    const uids = [];
    try {
      tabs.push(await openTab(arg.www + "/names/plain-" + arg.run + ".html"));
      const plain = await ask(tabs[0], "Compare the prices on this page with last year's and tell me which went up the most " + arg.run);
      tabs.push(await openTab(arg.www + "/names/titled-" + arg.run + ".html"));
      const titled = await ask(tabs[1], "Which prices went up since last year AFTERTITLE:" + arg.title);
      uids.push(plain.uid, titled.uid);
      // Codex's title, after the turn.
      await S.until(() => titled.sessionTitle, 5000);
      res.title = titled.sessionTitle;
      await openDirectory();
      await S.until(() => shownRow(titled.uid)?.name === arg.title && rowOf(plain.uid), 3000);
      res.plain = shownRow(plain.uid);
      res.titled = shownRow(titled.uid);
      // A title while the drawer is open: the row follows at once.
      A.takeSessionTitle(plain, "Price rises " + arg.run);
      await S.until(() => shownRow(plain.uid)?.name === "Price rises " + arg.run, 3000);
      res.live = shownRow(plain.uid)?.name ?? null;
      // The search, by a title alone: its question has none of these words.
      search("price rises " + arg.run);
      await S.until(() => rowOf(plain.uid), 3000);
      res.found = !!rowOf(plain.uid);
      search("");
      g.closeDirectory();
      // Saved with the chat, and back with it.
      await A.saveChats();
      const data = await IOUtils.readJSON(A.chatsPath());
      const saved = data.chats.find(c => c.uid === titled.uid);
      res.saved = saved?.sessionTitle ?? null;
      const back = A.restoreChat(JSON.parse(JSON.stringify({ ...saved, uid: "restored-" + titled.uid })));
      res.restored = back.sessionTitle;
      A.forget(back);
      // A chat that starts over (New chat) has no title: it was the old thread's.
      A.reset(titled);
      res.reset = titled.sessionTitle;
      return res;
    } finally {
      g.closeDirectory();
      for (const tab of tabs) win.gBrowser.removeTab(tab, { animate: false });
      for (const uid of uids) A.savedChats.delete(uid);
      await A.saveChats();
    }
  `,
    { www: www(), run, title }
  );
  const question = `Compare the prices on this page with last year's and tell me which went up the most ${run}`;
  assert.equal(out.title, title, "Codex's title, which comes once the turn has ended");
  assert.deepEqual([out.plain.name, out.plain.tip.split("\n")[0]], ["Compare the prices on this…", question], "an untitled chat's row: its question cut short, and whole in the tooltip");
  assert.deepEqual([out.titled.name, ...out.titled.tip.split("\n").slice(0, 2)], [title, title, `Which prices went up since last year AFTERTITLE:${title}`], "a titled chat's row: the title, then the question whole in the tooltip");
  assert.equal(out.live, `Price rises ${run}`, "a title shows in the open directory at once");
  assert.equal(out.found, true, "and the search finds the chat by it");
  assert.equal(out.saved, title, "the chats file keeps the title");
  assert.equal(out.restored, title, "and a chat restored from it has it");
  assert.equal(out.reset, null, "a chat that starts over has no title");
});

test("a question asked on two lines names its task and its chat by its first line, in the task's header and row and in the chat's row, whose tooltips have the question on one line; a title that is only a question asked so far, whole or cut with an ellipsis, as Claude Code's is when it can't make one, names nothing, where a title no wider than a question cut short, or one that only begins with the question's words, names the task; the tasks file keeps the question as asked", async () => {
  const question = `${LINES} ${run}`;
  const second = `And which of the morning flights is the cheapest of all ${run}`;
  const out = await chrome(
    `
    await S.openPanel();
    g.setMode("work");
    const conv = task(arg.question);
    const tabs = [];
    const uids = [];
    const res = {};
    let back = null;
    try {
      g.showTask(conv);
      await S.until(() => header().name === "Tokyo trip", 3000);
      res.header = header();
      await openDirectory();
      await S.until(() => rowOf(conv.uid), 3000);
      res.row = shownRow(conv.uid);
      g.closeDirectory();
      // Claude Code's title when it can't make one: the question on one
      // line, whole or cut. Neither names the task.
      A.takeSessionTitle(conv, M.oneLine(arg.question, 200));
      A.takeSessionTitle(conv, M.oneLine(arg.question, 60));
      A.takeSessionTitle(conv, M.oneLine(arg.question, 200).slice(0, 50) + "...");
      res.again = { title: conv.sessionTitle ?? null, name: M.taskName(conv) };
      // Saved with the task, and back with it.
      await A.saveTasks();
      const data = await IOUtils.readJSON(A.tasksPath());
      const saved = data.tasks.find(t => t.uid === conv.uid);
      res.saved = saved?.question ?? null;
      back = A.restoreTask(JSON.parse(JSON.stringify({ ...saved, uid: "restored-" + conv.uid, zen: null })));
      res.restored = { question: back.question, name: M.taskName(back) };
      // An agent's title that only begins with the question's words, with
      // no ellipsis, names the task; so does one as short as a question cut
      // short, though it is the question's start.
      A.takeSessionTitle(conv, "Tokyo trip Find the cheapest flight");
      res.begins = conv.sessionTitle ?? null;
      A.takeSessionTitle(conv, "Tokyo trip");
      res.short = conv.sessionTitle ?? null;
      // A chat asked the same.
      g.setMode("chat");
      tabs.push(await openTab(arg.www + "/names/lines-" + arg.run + ".html"));
      const chat = await ask(tabs[0], arg.question);
      uids.push(chat.uid);
      A.takeSessionTitle(chat, M.oneLine(arg.question, 200));
      // From its second turn on, Claude Code's is the newest question.
      await ask(tabs[0], arg.second);
      A.takeSessionTitle(chat, M.oneLine(arg.second, 200));
      A.takeSessionTitle(chat, M.oneLine(arg.second, 40));
      res.chatTitle = chat.sessionTitle ?? null;
      await openDirectory();
      await S.until(() => rowOf(chat.uid), 3000);
      res.chatRow = shownRow(chat.uid);
      return res;
    } finally {
      g.closeDirectory();
      if (back) A.forget(back);
      A.removeTask(conv);
      for (const tab of tabs) win.gBrowser.removeTab(tab, { animate: false });
      for (const uid of uids) A.savedChats.delete(uid);
      await A.saveChats();
      g.setMode("chat");
    }
  `,
    { question, second, run, www: www() }
  );
  const asked = question.replace("\n", " ");
  assert.deepEqual([out.header.name, out.header.tip.split("\n")[0]], ["Tokyo trip", asked], "the task's header: the question's first line, and the question on one line in the tooltip");
  assert.deepEqual([out.row.name, out.row.tip.split("\n")[0]], ["Tokyo trip", asked], "and its row");
  assert.deepEqual(out.again, { title: null, name: "Tokyo trip" }, "a title that is only the question again names nothing");
  assert.equal(out.saved, question, "the tasks file keeps the question as asked");
  assert.deepEqual(out.restored, { question, name: "Tokyo trip" }, "and a task restored from it is named by its first line");
  assert.equal(out.begins, "Tokyo trip Find the cheapest flight", "a title that only begins with the question's words names the task");
  assert.equal(out.short, "Tokyo trip", "a title no wider than a question cut short names the task");
  assert.equal(out.chatTitle, null, "a chat's title that is only its first or its newest question again, whole or cut, names nothing");
  assert.deepEqual([out.chatRow.name, out.chatRow.tip.split("\n")[0]], ["Tokyo trip", asked], "the chat's row: its question's first line, and the question on one line in the tooltip");
});

test("a title that is a part of the prompt names nothing, as Claude Code's is when it can't make one and the prompt began with something else than the question: the page's address, a query and all, or an attached file's link, by its path or, for a file with none, its attachment: URI; zenius's own tags too, in case; a title like that in the tasks or chats file names nothing either", async () => {
  const address = "https://docs.example/q3?token=abc123#part";
  const out = await chrome(
    `
    g.setMode("work");
    const conv = task(arg.long);
    const uid = "names-prompt-" + arg.run;
    const res = {};
    let back = null;
    try {
      for (const title of [
        arg.address,
        "http://127.0.0.1:8080/report",
        "file:///srv/docs/Report.pdf",
        "[@Report.pdf](file:///srv/docs/Report.pdf)",
        "[@Q3 [final].pdf](file:///srv/docs/Q3%20%5Bfinal%5D.pdf)",
        "attachment:Report%20Q3.pdf",
        "[@Report Q3.pdf](attachment:Report%20Q3.pdf)",
        "<zenius-note> The user had taken over this task's pages and gave them back to you with this message.",
      ]) {
        A.takeSessionTitle(conv, title);
      }
      res.taken = { title: conv.sessionTitle ?? null, name: M.taskName(conv) };
      // One a tasks file kept from before: back without it.
      await A.saveTasks();
      const data = await IOUtils.readJSON(A.tasksPath());
      const saved = data.tasks.find(t => t.uid === conv.uid);
      back = A.restoreTask(JSON.parse(JSON.stringify({ ...saved, uid: "restored-" + conv.uid, zen: null, sessionTitle: arg.address })));
      res.restored = { title: back.sessionTitle ?? null, name: M.taskName(back) };
      // And a chats file's.
      const page = { url: arg.address, title: "Q3 plan" };
      A.savedChats.set(uid, {
        uid, harness: "mock", createdAt: Date.now(), activeAt: Date.now(), page, session: null, instructed: false, instructedBy: null, lineage: [],
        messages: [{ role: "user", text: arg.long, selection: "", files: [], page }, { role: "assistant", text: "Here it is.", state: "done" }],
        sessionTitle: arg.address,
      });
      res.chat = A.chats().find(c => c.uid === uid)?.name ?? null;
      // A title of the agent's own still names the task, one about attachments too.
      A.takeSessionTitle(conv, "Attachment: size limits");
      res.about = conv.sessionTitle ?? null;
      A.takeSessionTitle(conv, "Tokyo flight prices");
      res.named = conv.sessionTitle ?? null;
      return res;
    } finally {
      if (back) A.forget(back);
      A.removeTask(conv);
      A.savedChats.delete(uid);
      g.setMode("chat");
    }
  `,
    { long: LONG, address, run }
  );
  assert.deepEqual(out.taken, { title: null, name: LONG_CUT }, "neither the page's address nor a file's link names the task, nor zenius's own tags");
  assert.deepEqual(out.restored, { title: null, name: LONG_CUT }, "nor one the tasks file kept");
  assert.equal(out.chat, LONG_CUT, "nor one the chats file kept");
  assert.equal(out.about, "Attachment: size limits", "a title about attachments isn't an attachment's URI");
  assert.equal(out.named, "Tokyo flight prices");
});

test("an edit of a chat's earlier question keeps the chat's name: Claude Code titles the session each edit forks after the one it forked, with ' (fork)' added, and the chat is named without it; a title with a fork's marks, counted or not, names a task without them, marks alone name nothing, only the marks at a title's end go, before the 80-character cut, and a title the chats or tasks file kept with them comes back without them", async () => {
  const title = `Tokyo flights ${run}`;
  // Titles that keep what looks like a mark: inside a title, another word
  // or case, glued to a word.
  const kept = ["Spoon (fork) and knife", "Garden tools (Fork)", "Road trip forks (forks)", "Spoon(fork)"];
  // 74 characters: with its mark, past the 80-character cut.
  const nearCut = "Picnic plan for a weekend at the lake, with sandwiches, lemonade and games";
  assert.equal(nearCut.length, 74);
  const out = await chrome(
    `
    await S.openPanel();
    g.setMode("chat");
    const tabs = [];
    const uids = [];
    const res = { sent: [] };
    const take = A.takeSessionTitle;
    let conv = null;
    let back = null;
    let restored = null;
    try {
      tabs.push(await openTab(arg.www + "/names/fork-" + arg.run + ".html"));
      const chat = g.conversationFor(tabs[0]);
      A.setHarness(chat, "mockfork", { pick: false });
      uids.push(chat.uid);
      // Each title the chat's agent sends, as it sent it.
      A.takeSessionTitle = function (c, t) {
        if (c === chat) res.sent.push(t);
        return take.call(this, c, t);
      };
      await ask(tabs[0], "Find the cheapest flight to Tokyo in March TITLE:" + arg.title);
      await ask(tabs[0], "And which of them leaves in the morning " + arg.run);
      res.first = chat.sessionTitle;
      // The user edits the second question twice: each edit forks the
      // session at the first answer.
      for (const n of [1, 2]) {
        const last = chat.messages.filter(m => m.role === "user").at(-1);
        g.submit(chat, { question: "And which of them leaves before noon, edit " + n + " " + arg.run, selection: "", attachments: [], replace: last }).catch(() => {});
        await S.until(() => chat.busy, 5000);
        await S.until(() => !chat.busy, 30000);
      }
      A.takeSessionTitle = take;
      res.edited = chat.sessionTitle;
      await openDirectory();
      await S.until(() => rowOf(chat.uid), 3000);
      res.row = shownRow(chat.uid).name;
      g.closeDirectory();
      // Saved with the chat; one a chats file kept with the marks comes
      // back without them, and the directory names it without them.
      await A.saveChats();
      const data = await IOUtils.readJSON(A.chatsPath());
      const saved = data.chats.find(c => c.uid === chat.uid);
      res.saved = saved?.sessionTitle ?? null;
      back = A.restoreChat(JSON.parse(JSON.stringify({ ...saved, uid: "restored-" + chat.uid, sessionTitle: arg.title + " (fork) (fork)" })));
      res.restored = back.sessionTitle;
      const uid = "names-fork-" + arg.run;
      uids.push(uid);
      A.savedChats.set(uid, { ...JSON.parse(JSON.stringify(saved)), uid, sessionTitle: arg.title + " (fork 3)" });
      res.listed = A.chats().find(c => c.uid === uid)?.name ?? null;
      // A task's titles.
      g.setMode("work");
      conv = task(arg.long);
      A.takeSessionTitle(conv, "Picnic plan (fork 2)");
      res.counted = conv.sessionTitle ?? null;
      A.takeSessionTitle(conv, "Weekend picnic (fork) (fork 3)");
      res.several = conv.sessionTitle ?? null;
      A.takeSessionTitle(conv, "(fork)");
      A.takeSessionTitle(conv, " (fork 2) ");
      res.marksAlone = conv.sessionTitle ?? null;
      // Only Claude Code's marks at the end go: not one inside a title, nor
      // another word or case, nor one glued to a word.
      res.kept = [];
      for (const title of arg.kept) {
        A.takeSessionTitle(conv, title);
        res.kept.push(conv.sessionTitle ?? null);
      }
      // The marks go before the 80-character cut, which would keep part of one.
      A.takeSessionTitle(conv, arg.nearCut + " (fork)");
      res.cut = conv.sessionTitle ?? null;
      await A.saveTasks();
      const tasks = await IOUtils.readJSON(A.tasksPath());
      const kept = tasks.tasks.find(t => t.uid === conv.uid);
      restored = A.restoreTask(JSON.parse(JSON.stringify({ ...kept, uid: "restored-" + conv.uid, zen: null, sessionTitle: "Picnic plan (fork)" })));
      res.task = { title: restored.sessionTitle ?? null, name: M.taskName(restored) };
      return res;
    } finally {
      A.takeSessionTitle = take;
      g.closeDirectory();
      if (back) A.forget(back);
      if (restored) A.forget(restored);
      if (conv) A.removeTask(conv);
      for (const tab of tabs) win.gBrowser.removeTab(tab, { animate: false });
      for (const uid of uids) A.savedChats.delete(uid);
      await A.saveChats();
      g.setMode("chat");
    }
  `,
    { www: www(), run, title, long: LONG, kept, nearCut }
  );
  const forks = readFileSync(join(dir, "logs", "mock-fork.log"), "utf8")
    .trim()
    .split("\n")
    .map(line => JSON.parse(line))
    .filter(m => m.method === "session/fork");
  assert.equal(out.first, title, "the agent's title names the chat");
  assert.equal(forks.length, 2, "each edit forked the session");
  assert.deepEqual(out.sent, [title, `${title} (fork)`, `${title} (fork) (fork)`], "the agent titled each fork after the one it forked, with ' (fork)' added");
  assert.equal(out.edited, title, "the chat keeps its name through both edits");
  assert.equal(out.row, title, "and so does its row in the directory");
  assert.equal(out.saved, title, "the chats file keeps the name");
  assert.equal(out.restored, title, "a chat the file kept with the marks comes back without them");
  assert.equal(out.listed, title, "and the directory names it without them");
  assert.equal(out.counted, "Picnic plan", "a counted mark names a task by the rest");
  assert.equal(out.several, "Weekend picnic", "so do several marks");
  assert.equal(out.marksAlone, "Weekend picnic", "marks alone name nothing");
  assert.deepEqual(out.kept, kept, "a title keeps a mark inside it, another word or case, and a mark glued to a word");
  assert.equal(out.cut, nearCut, "the marks go before the 80-character cut");
  assert.deepEqual(out.task, { title: "Picnic plan", name: "Picnic plan" }, "a task the file kept with a mark comes back without it");
});

test("round one settles a chat's name, and only the user's Rename changes it after, for a Work task and for a Chat: the agent's title settles it once round one's turn has ended, which it had come before or comes after, as Codex's does; with no title by the user's second message, that message settles it on the first question cut short; a later title and a compaction leave it; an emptied Rename gives it back; and it's saved, and back with the task or the chat", async () => {
  const titles = { first: `Tokyo flights ${run}`, late: `Osaka trains ${run}`, mine: `My trip ${run}` };
  const out = await chrome(
    `
    await S.openPanel();
    const res = {};
    const made = [];
    const uids = [];
    const back = [];
    const take = A.takeSessionTitle;
    // Each title a task's agent sends, with the name and what's settled as it came.
    const came = [];
    A.takeSessionTitle = function (conv, title) {
      take.call(this, conv, title);
      came.push({ uid: conv.uid, busy: conv.busy, name: conv.kind === "work" ? M.taskName(conv) : M.earlierEntry(conv).name, settled: conv.settledName });
    };
    const titlesOf = conv => came.filter(c => c.uid === conv.uid).map(({ uid, ...rest }) => rest);
    const named = conv => ({ name: M.taskName(conv), settled: conv.settledName });
    try {
      g.setMode("work");
      const newTask = async () => {
        const conv = await g.newTask();
        made.push(conv);
        return conv;
      };
      // The title comes during round one's turn (Claude Code's timing).
      const during = await newTask();
      await A.send(during, { question: arg.long + " TITLE:" + arg.first });
      await S.until(() => header().name === M.taskName(during), 5000);
      res.during = { came: titlesOf(during), after: named(during), header: header().name };
      await A.send(during, { question: "COMPACT and go on TITLE:" + arg.late });
      res.compacted = { ...named(during), latest: during.sessionTitle, step: during.messages.some(m => m.role === "tool" && m.title === "Compact conversation") };
      A.renameTask(during, arg.mine);
      await A.send(during, { question: "And back TITLE:" + arg.late + " again" });
      res.renamed = named(during);
      await S.until(() => header().name === arg.mine, 5000);
      A.renameTask(during, "");
      await S.until(() => header().name !== arg.mine, 5000);
      res.emptied = { ...named(during), header: header().name };
      // After it (Codex's), once the time between the two has been seen: the
      // agent holds its title until this file is there.
      const after = await newTask();
      await A.send(after, { question: arg.long + " GATETITLE:" + arg.first });
      res.open = named(after);
      await IOUtils.writeUTF8(arg.gate, "");
      await S.until(() => after.sessionTitle, 10000);
      res.after = { came: titlesOf(after), after: named(after) };
      await A.send(after, { question: "And the return AFTERTITLE:" + arg.late });
      await S.until(() => after.sessionTitle === arg.late, 5000);
      res.later = named(after);
      // Never, by the second message.
      const none = await newTask();
      await A.send(none, { question: arg.long });
      res.untitled = named(none);
      await A.saveTasks();
      const saved = async uid => (await IOUtils.readJSON(A.tasksPath())).tasks.find(t => t.uid === uid);
      const restore = async (conv, extra = {}) => {
        const task = A.restoreTask(JSON.parse(JSON.stringify({ ...(await saved(conv.uid)), uid: "restored-" + conv.uid, zen: null, ...extra })));
        back.push(task);
        return task;
      };
      // Saved in round one, still open: back, a title still names it.
      const early = await restore(none);
      res.early = named(early);
      A.takeSessionTitle(early, arg.first);
      res.earlyTitled = named(early);
      await A.send(none, { question: "And the return TITLE:" + arg.late });
      res.cut = { came: titlesOf(none), after: named(none), tip: M.taskTip(none) };
      await A.saveTasks();
      res.back = [named(await restore(during)), named(await restore(none))];

      // A Chat's name, by the same rule. It has no zenius task and no Rename.
      g.setMode("chat");
      const row = async uid => {
        await openDirectory();
        await S.until(() => shownRow(uid), 3000);
        const name = shownRow(uid).name;
        g.closeDirectory();
        return name;
      };
      const chats = {};
      for (const [key, first] of [["titled", "Which prices went up TITLE:" + arg.first], ["untitled", arg.long]]) {
        const tab = await openTab(arg.www + "/names/settle-" + key + "-" + arg.run + ".html");
        made.push(tab);
        const chat = await ask(tab, first);
        uids.push(chat.uid);
        const once = chat.settledName;
        await ask(tab, "And which went down TITLE:" + arg.late);
        await A.saveChats();
        const kept = (await IOUtils.readJSON(A.chatsPath())).chats.find(c => c.uid === chat.uid);
        const copy = A.restoreChat(JSON.parse(JSON.stringify({ ...kept, uid: "restored-" + chat.uid })));
        back.push(copy);
        chats[key] = { once, settled: chat.settledName, row: await row(chat.uid), latest: chat.sessionTitle, back: M.earlierEntry(copy).name };
        // New chat: the next question starts round one again.
        A.reset(chat);
        chats[key].reset = chat.settledName;
      }
      res.chats = chats;
      return res;
    } finally {
      A.takeSessionTitle = take;
      g.closeDirectory();
      for (const conv of back) A.forget(conv);
      for (const one of made) {
        if (one.linkedBrowser) win.gBrowser.removeTab(one, { animate: false });
        else A.removeTask(one);
      }
      for (const uid of uids) A.savedChats.delete(uid);
      await A.saveChats();
      g.setMode("chat");
    }
  `,
    { long: LONG, run, www: www(), gate: join(dir, "logs", "gate-title"), ...titles }
  );
  const { first, late, mine } = titles;
  assert.deepEqual(out.during, { came: [{ busy: true, name: first, settled: null }], after: { name: first, settled: first }, header: first }, "a title in round one names the task at once, and settles as the turn ends: a zenius task could still name it");
  assert.deepEqual(out.compacted, { name: first, settled: first, latest: late, step: true }, "a compaction and a later title leave the name");
  assert.deepEqual(out.renamed, { name: mine, settled: first }, "a Rename wins");
  assert.deepEqual(out.emptied, { name: first, settled: first, header: first }, "and an emptied one gives the settled name back");
  assert.deepEqual(out.open, { name: LONG_CUT, settled: null }, "no title yet: the question cut short, not settled");
  assert.deepEqual(out.after, { came: [{ busy: false, name: first, settled: first }], after: { name: first, settled: first } }, "a title after round one's turn names the task, for good");
  assert.deepEqual(out.later, { name: first, settled: first }, "the next one doesn't");
  assert.deepEqual(out.untitled, { name: LONG_CUT, settled: null });
  assert.deepEqual(out.early, { name: LONG_CUT, settled: null }, "saved in round one, it's still open");
  assert.deepEqual(out.earlyTitled, { name: first, settled: first });
  assert.deepEqual(out.cut, { came: [{ busy: true, name: LONG_CUT, settled: LONG_CUT }], after: { name: LONG_CUT, settled: LONG_CUT }, tip: LONG }, "the second message settles an untitled task on its first question, before that turn's title");
  assert.deepEqual(out.back, [{ name: first, settled: first }, { name: LONG_CUT, settled: LONG_CUT }], "saved, and back with the task");
  assert.deepEqual(out.chats.titled, { once: first, settled: first, row: first, latest: late, back: first, reset: null }, "a Chat too, titled in round one");
  assert.deepEqual(out.chats.untitled, { once: null, settled: LONG_CUT, row: LONG_CUT, latest: late, back: LONG_CUT, reset: null }, "and one with no title in round one");
});

/**
 * What 0.3.0 saved, as if it had saved it just now: its times all move by
 * one offset, the last of them to this moment. zenius keeps an ended task's
 * entry for a day (spaces.sys.mjs, keptEndedFeed), so at their own times the
 * two in it would be gone a day after the file was made.
 */
function savedJustNow() {
  const text = readFileSync(join(FIX, "saved-0.3.0.json"), "utf8");
  // In ms since 1970; no other number in the file is near that size.
  const isTime = value => Number.isInteger(value) && value > 1e12;
  const times = [];
  JSON.parse(text, (key, value) => {
    if (isTime(value)) {
      times.push(value);
    }
    return value;
  });
  const offset = Date.now() - Math.max(...times);
  return JSON.parse(text, (key, value) => (isTime(value) ? value + offset : value));
}

test("tasks and chats 0.3.0 saved keep the names it showed, settled as they load, each Rename over its task's own; a later title or zenius task renames none; saved again, nothing else of them changes; and the zenius tasks it saved, two of them with a Rename for their own name, load as it saved them, with nothing rewritten", async () => {
  const saved = savedJustNow();
  const out = await chrome(
    `
    const { Spaces } = ChromeUtils.importESModule("chrome://userscripts/content/zenius/modules/spaces.sys.mjs");
    const copy = value => JSON.parse(JSON.stringify(value));
    const back = [];
    try {
      const res = { tasks: {}, later: {}, tasksAgain: [], chats: {}, chatsAgain: [] };
      for (const one of copy(arg.tasks)) {
        // This Zen's zenius tasks have low ids too: these name none of them.
        if (one.zen) one.zen.id += 1e6;
        const conv = A.restoreTask(one);
        back.push(conv);
        A.tasks.set(conv.uid, conv);
        res.tasks[conv.uid] = { name: M.taskName(conv), own: M.ownTaskName(conv), tip: M.taskTip(conv), settled: conv.settledName };
      }
      await A.saveTasks();
      const again = (await IOUtils.readJSON(A.tasksPath())).tasks;
      for (const { uid } of arg.tasks) {
        const { settledName, ...one } = again.find(task => task.uid === uid);
        if (one.zen) one.zen.id -= 1e6;
        res.tasksAgain.push(one);
      }
      for (const conv of back) {
        A.takeSessionTitle(conv, "A later title");
        A.linkZen(conv, { id: 2e6, name: "A later task" });
        res.later[conv.uid] = { name: M.taskName(conv), own: M.ownTaskName(conv) };
      }
      for (const one of arg.chats) {
        const conv = A.restoreChat(copy(one));
        back.push(conv);
        const { settledName, ...rest } = M.serializeChat(conv);
        res.chatsAgain.push(rest);
        A.takeSessionTitle(conv, "A later title");
        res.chats[one.uid] = { unread: M.earlierEntry(one).name, settled: settledName, later: M.earlierEntry(M.serializeChat(conv)).name };
      }
      const registry = new Spaces();
      registry.restore(copy(arg.spaces));
      res.spaces = registry.serialize();
      return res;
    } finally {
      for (const conv of back) {
        A.tasks.delete(conv.uid);
        A.forget(conv);
      }
      await A.saveTasks();
    }
  `,
    saved
  );
  for (const [uid, { is, name, own, tip }] of Object.entries(saved.shown)) {
    if (own === undefined) {
      assert.deepEqual(out.chats[uid], { unread: name, settled: name, later: name }, is);
    } else {
      assert.deepEqual(out.tasks[uid], { name, own, tip, settled: own }, is);
      assert.deepEqual(out.later[uid], { name, own }, `${is}, after a later title and zenius task`);
    }
  }
  assert.deepEqual(out.tasksAgain, saved.tasks, "the tasks saved again");
  assert.deepEqual(out.chatsAgain, saved.chats, "the chats saved again");
  assert.deepEqual(out.spaces, saved.spaces, "zenius's own records");
  assert.deepEqual(saved.spaces.records.filter(rec => rec.kind === "task").map(rec => rec.name), ["Kyoto hotels", "My trip in spring", "My trip in spring 2"], "0.3.0 gave two of them the Rename");
});
