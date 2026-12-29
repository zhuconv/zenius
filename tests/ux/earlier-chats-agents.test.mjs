// The sidebar's agents look at earlier chats with their own zenius servers
// (docs/agent-sidebar.md, "Earlier chats"), on the mock dressed as Claude
// Code and as Codex: which chats' servers offer search_chats and read_chat,
// what a call through one finds, a private window's Chats and Work chats,
// Codex's two Chat processes, Work's rule through real steps, and which
// agents are told to look first. tests/ux/earlier-chats.test.mjs has what a
// look finds and says; Gemini's agent is in tests/observe/sidebarlimits.test.mjs.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { agentsFrom, chrome, CLI, dir, FIX, h, received, run, startSidebar, stopSidebar, www } from "./sidebar-lib.mjs";

const LATE = "search_chats and read_chat work only at the start of a turn in Work, before you read a page: a page could otherwise send the user's earlier chats away. Answer from what you have, or tell the user you can look it up at the start of their next message.";
const REMOTE = "This task came from another program, so it can't read the user's earlier chats.";
const PRIVATE = "This task began in a private window, so it can't read earlier chats.";
const OTHER = "Only the agents of Zen's sidebar can read its earlier chats.";
const NOT_OFFERED = 'There is no tool named "search_chats".';
const RULE = "When the user mentions an earlier chat, look it up with search_chats before anything else.";
const DAY = 86400000;
const now = Date.now();
const FOUND = "ec-a-found";
const AGENTS = ["mockclaude", "mockcodex"];

/** Everything the agents of `harness` got from `from` on: their prompts, and their sessions' settings. */
let logs;
const got = (harness, from) => received(logs[harness]).slice(from);
/** Whether an agent was told the rule, in its session's settings or its first prompt. */
const told = messages => messages.some(m => ["session/new", "session/prompt"].includes(m.method) && JSON.stringify(m.params).includes(RULE));
/** The chat a session's zenius server names (ZENIUS_SIDEBAR_TASK), as claude-agent-acp's session/new carries it; undefined for none. */
const serverChat = messages => {
  const servers = messages.find(m => m.method === "session/new")?.params.mcpServers ?? [];
  return servers.find(s => s.name === "zenius")?.env.find(e => e.name === "ZENIUS_SIDEBAR_TASK")?.value;
};

const call = (tool, args = {}) => `RUNTOOL:${tool} ${JSON.stringify(args)}`;
const LOOK = [call("search_chats", { words: "ryokan" }), call("read_chat", { id: FOUND }), "SAY:Looked."].join("\n");

const HELP = `
  const g = win.ucAgentSidebar;
  const A = g.AgentService;
  const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
  const openTab = async (url, w = win) => {
    const tab = w.gBrowser.addTab(url, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    w.gBrowser.selectedTab = tab;
    await S.until(() => tab.linkedBrowser.currentURI.spec === url && !tab.hasAttribute("busy"), 10000);
    return tab;
  };
  /** Ask in a tab's chat, on \`harness\`, through its window's glue, and wait for the answer. */
  const ask = async (tab, harness, question, w = win) => {
    const glue = w.ucAgentSidebar;
    const conv = glue.conversationFor(tab);
    if (!conv.messages.length) conv.harness = harness;
    glue.submit(conv, { question, selection: "", attachments: [] }).catch(() => {});
    await S.until(() => conv.busy || conv.messages.at(-1)?.role === "assistant", 5000);
    await S.until(() => !conv.busy, 60000);
    return conv;
  };
  /** A new Work chat of this window's on \`harness\`, and wait for its answer. */
  const work = async (harness, question) => {
    const conv = A.createTask({ source: "new", harness });
    A.addTask(conv, question);
    await A.send(conv, { question });
    await S.until(() => !conv.busy, 60000);
    return conv;
  };
  /** Each step of a chat: its line, its status, and the call's own words. */
  const steps = conv => conv.messages.filter(m => m.role === "tool").map(m => [m.step, m.status, String(m.result ?? "").replace(/^\\s*\`\`\`\\n|\\n\`\`\`\\s*$/g, "")]);
  const privateWindow = async () => {
    const pwin = win.OpenBrowserWindow({ private: true });
    await S.until(() => pwin.ucAgentSidebar?.AgentService && pwin.gBrowser, 30000);
    await pwin.delayedStartupPromise;
    return pwin;
  };
`;

const EC_LIST = /^\d+\. .*\(id ([^,)]+),/gm;
const idsOf = text => [...text.matchAll(EC_LIST)].map(m => m[1]);

before(async () => {
  await startSidebar();
  logs = Object.fromEntries(AGENTS.map(name => [name, join(dir, "logs", `looks-${name}.log`)]));
  const file = join(dir, "config-looks.json");
  const base = { command: "/usr/bin/env", cwd: dir };
  const env = { PATH: process.env.PATH, MOCK_WWW: www(), ZENIUS_INSTANCE: process.env.ZENIUS_INSTANCE, MOCK_ZENIUS_MCP: `${process.execPath} ${CLI} mcp` };
  const args = name => ["python3", join(FIX, "mock_agent.py"), logs[name]];
  writeFileSync(
    file,
    JSON.stringify({
      default: "mockclaude",
      agents: {
        mockclaude: { ...base, name: "Mock Claude", args: [...args("mockclaude"), "--claude", "--uuid"], env: { ...env, CLAUDE_CODE_EXECUTABLE: "/nonexistent/claude" } },
        mockcodex: { ...base, name: "Mock Codex", args: args("mockcodex"), env: { ...env, CODEX_PATH: "/nonexistent/codex", CODEX_HOME: join(dir, "codex-home") } },
      },
    })
  );
  await chrome(
    `const { AgentService: A } = win.ucAgentSidebar;
     A.earlierChatsTest = {
       cli: Services.prefs.prefHasUserValue("uc.agent-sidebar.zenius-cli") ? Services.prefs.getStringPref("uc.agent-sidebar.zenius-cli") : null,
       chats: [...A.savedChats.values()],
     };
     Services.prefs.setStringPref("uc.agent-sidebar.zenius-cli", arg.cli);
     A.savedChats.clear();
     A.savedChats.set(arg.found.uid, arg.found);
     return true;`,
    {
      cli: CLI,
      found: {
        uid: FOUND,
        harness: "mock",
        createdAt: now - 3 * DAY,
        activeAt: now - 3 * DAY,
        page: null,
        settledName: "Hotels near Gion",
        sessionTitle: null,
        session: null,
        instructed: false,
        instructedBy: null,
        lineage: [],
        messages: [
          { role: "user", text: "Which is closest?", selection: "", files: [], page: null },
          { role: "assistant", text: "The Yasaka ryokan is five minutes away.", state: "done", session: null, messageId: null },
        ],
      },
    }
  );
  await agentsFrom(file);
});

after(async () => {
  try {
    await h?.call("dev.evalChrome", {
      code: `const { AgentService: A } = win.ucAgentSidebar;
       const was = A.earlierChatsTest;
       delete A.earlierChatsTest;
       for (const conv of [...A.tasks.values()]) A.removeTask(conv);
       A.savedChats.clear();
       for (const chat of was?.chats ?? []) A.savedChats.set(chat.uid, chat);
       if (was?.cli) Services.prefs.setStringPref("uc.agent-sidebar.zenius-cli", was.cli);
       else Services.prefs.clearUserPref("uc.agent-sidebar.zenius-cli");
       Services.prefs.clearUserPref("zenius.agentSidebar.allowRemoteTasks");
       return true;`,
    });
  } finally {
    await stopSidebar();
  }
});

test("a Chat's agent, Claude Code's or Codex's, finds an earlier chat and reads it through its own server; Claude Code's names the chat, so only that one is left out, and Codex's shared one leaves out every Codex Chat answering now, and says how many", async () => {
  for (const harness of AGENTS) {
    const from = received(logs[harness]).length;
    const out = await chrome(
      `${HELP}
       const url = arg.url + "?" + arg.harness;
       const tab = await openTab(url);
       // Another Codex Chat, whose turn runs meanwhile.
       const other = arg.harness === "mockcodex" ? await openTab(url + "-other") : null;
       let held = null;
       try {
         if (other) {
           held = g.conversationFor(other);
           held.harness = arg.harness;
           g.submit(held, { question: "ryokan HOLDTOOL:docs {}", selection: "", attachments: [] }).catch(() => {});
           await S.until(() => held.messages.some(m => m.role === "tool" && m.status === "in_progress"), 10000);
         }
         const conv = await ask(tab, arg.harness, arg.question);
         const looked = conv.messages.filter(m => m.role === "tool").map(m => m.looked ?? null);
         return { uid: conv.uid, held: held?.uid ?? null, steps: steps(conv), looked, said: conv.messages.at(-1).text, look: conv.conn.lookFrom ?? null };
       } finally {
         if (held) {
           A.cancel(held);
           await S.until(() => !held.busy, 5000);
         }
         for (const t of [tab, other]) if (t) win.gBrowser.removeTab(t, { animate: false });
       }`,
      { url: `${www()}/article.html`, harness, question: LOOK }
    );
    const [search, read] = out.steps;
    assert.deepEqual([search[0], search[1], read[0], read[1]], ['Search earlier chats for "ryokan"', "completed", 'Read the earlier chat "Hotels near Gion"', "completed"], harness);
    // The Chat the loop before this one left may be there too: it says ryokan.
    assert.ok(idsOf(search[2]).includes(FOUND), search[2]);
    assert.ok(![out.uid, out.held].some(uid => idsOf(search[2]).includes(uid)), `${harness}: not its own chat, nor the other one's, though both say ryokan`);
    assert.match(read[2], /^> The Yasaka ryokan is five minutes away\.$/m);
    // Which chats each look gave, for the links in the answers: every one of
    // the server's rows, with the name on it.
    assert.deepEqual(out.looked[0], [...search[2].matchAll(/^\d+\. (?:Work chat|Chat) "(.*)" \(id ([^,)]+),/gm)].map(([, name, uid]) => ({ uid, name })), harness);
    assert.ok(out.looked[0].some(({ uid }) => uid === FOUND));
    assert.deepEqual(out.looked[1], [{ uid: FOUND, name: "Hotels near Gion" }], harness);
    assert.equal(out.said, "Looked.");
    const note = /^Left out: .*$/m.exec(search[2])?.[0] ?? null;
    const mine = got(harness, from);
    assert.ok(told(mine), `${harness}'s kept Chat hears the rule`);
    if (harness === "mockclaude") {
      assert.equal(serverChat(mine), out.uid, "Claude Code's server names its Chat");
      assert.deepEqual([out.look, note], [null, null]);
    } else {
      assert.equal(note, "Left out: 2 Codex Chats answering now.");
      assert.match(out.look, /^[0-9a-f-]{36}$/, "Codex's names its process, by a value of this run of it");
      // Once no Chat of the process has a turn running, the value reads nothing.
      assert.equal((await h.call("chats.search", { from: out.look, words: "ryokan" })).refused, OTHER);
    }
  }
});

test("a private window's Chat has neither tool and isn't told of them, with Claude Code and with Codex, whose private Chats run in a process of their own, never the one of the tabs' Chats", async () => {
  for (const harness of AGENTS) {
    const from = received(logs[harness]).length;
    const out = await chrome(
      `${HELP}
       const url = arg.url + "?private-" + arg.harness;
       const tab = await openTab(url + "-tab");
       const pwin = await privateWindow();
       try {
         // A Chat of a tab's first, so both of Codex's processes run.
         const kept = await ask(tab, arg.harness, "hello");
         const ptab = await openTab(url, pwin);
         const conv = await ask(ptab, arg.harness, arg.question, pwin);
         const env = conn => JSON.parse(conn.config.env.CODEX_CONFIG ?? "null")?.mcp_servers.zenius.env ?? {};
         return {
           steps: steps(conv),
           uid: conv.uid ?? null,
           same: conv.conn === kept.conn,
           slots: [...A.conns.keys()].filter(slot => slot.startsWith(arg.harness)).sort(),
           looks: [kept, conv].map(c => c.conn.lookFrom ?? null),
           envs: [kept, conv].map(c => env(c.conn).ZENIUS_SIDEBAR_TASK ?? null),
           owned: [kept, conv].map(c => c.conn.ownedBy ?? null),
         };
       } finally {
         pwin.close();
         win.gBrowser.removeTab(tab, { animate: false });
       }`,
      { url: `${www()}/article.html`, harness, question: `ryokan\n${LOOK}` }
    );
    const [search, read] = out.steps;
    assert.deepEqual([search[1], search[2]], ["failed", NOT_OFFERED], harness);
    assert.deepEqual([read[1], read[2]], ["failed", NOT_OFFERED.replace("search_chats", "read_chat")], harness);
    assert.equal(out.uid, null);
    const mine = got(harness, from);
    // The tab's Chat, then the private window's.
    const sessions = mine.filter(m => m.method === "session/new");
    const prompts = mine.filter(m => m.method === "session/prompt");
    assert.equal(sessions.length, 2);
    assert.ok(told([sessions[0], prompts[0]]), `${harness}: the tab's hears the rule`);
    assert.ok(!told([sessions[1], prompts.at(-1)]), `${harness}: the private window's doesn't`);
    if (harness === "mockclaude") {
      assert.equal(serverChat([sessions[1]]), undefined);
      assert.deepEqual(out.slots, ["mockclaude"]);
    } else {
      assert.equal(out.same, false);
      assert.deepEqual(out.slots, ["mockcodex#chat", "mockcodex#chat-private"]);
      assert.deepEqual([out.looks[1], out.envs[1]], [null, null], "the private process has no value to look with");
      assert.equal(out.envs[0], out.looks[0], "the tabs' has its own");
      assert.deepEqual(out.owned, [null, null], "neither is one chat's own process");
    }
  }
  // The value ends with the process it names.
  const value = await chrome(
    `const { AgentService: A } = win.ucAgentSidebar;
     const conn = A.conns.get("mockcodex#chat");
     const conv = A.createConversation("chat");
     Object.assign(conv, { uid: "ec-a-live", keep: true, busy: true, harness: "mockcodex", conn });
     A.liveChats.set(conv.uid, conv);
     return conn.lookFrom;`
  );
  const refusal = async () => (await h.call("chats.search", { from: value, words: "ryokan" })).refused ?? "answered";
  assert.equal(await refusal(), "answered", "a control: one of its Chats has a turn running");
  await chrome(`const { AgentService: A } = win.ucAgentSidebar; A.stop(A.conns.get("mockcodex#chat")); await S.until(() => !A.conns.has("mockcodex#chat"), 10000); return true;`);
  assert.equal(await refusal(), OTHER);
  await chrome(`const { AgentService: A } = win.ucAgentSidebar; const conv = A.liveChats.get("ec-a-live"); conv.busy = false; A.liveChats.delete(conv.uid); A.conversations.delete(conv.id); return true;`);
});

test("in Work a look answers before a page is read, after open and goto too, and is skipped after a read, as a finished step that says so, not a failed one; the next message's turn may look again", async () => {
  const page = `${www()}/article.html`;
  for (const harness of AGENTS) {
    const from = received(logs[harness]).length;
    const out = await chrome(
      `${HELP}
       await S.openPanel();
       const conv = await work(arg.harness, arg.first);
       const first = steps(conv);
       g.setMode("work");
       g.showTask(conv);
       const marks = () => [...S.panelDoc().querySelectorAll(".steps > .step")].map(el => [el.querySelector(".label").textContent, el.dataset.status]);
       await S.until(() => marks().length === first.length, 5000);
       const shown = marks();
       await A.send(conv, { question: arg.second });
       await S.until(() => !conv.busy, 60000);
       return { uid: conv.uid, first, shown, second: steps(conv).slice(first.length) };`,
      {
        harness,
        first: [
          call("search_chats", { words: "ryokan" }),
          call("open", { url: page, task: `Looks ${harness} ${run}` }),
          call("goto", { url: `${page}?two` }),
          call("search_chats", { words: "Yasaka" }),
          call("read_page"),
          call("search_chats", { words: "ryokan" }),
          call("read_chat", { id: FOUND }),
          "SAY:Done looking.",
        ].join("\n"),
        second: [call("search_chats", { words: "ryokan" }), call("finish", { keep: "none" }), "SAY:Again."].join("\n"),
      }
    );
    assert.ok(out.first.every(([, status]) => status === "completed"), JSON.stringify(out.first));
    for (const [, , words] of [out.first[0], out.first[3]]) {
      assert.ok(idsOf(words).includes(FOUND) && !idsOf(words).includes(out.uid), words);
    }
    // The server's own first line, then the refusal, word for word.
    assert.deepEqual(out.first.slice(5).map(([, , words]) => words), [`Search earlier chats for "ryokan" failed.\n${LATE}`, `Read an earlier chat failed.\n${LATE}`]);
    assert.deepEqual(out.shown.slice(5), [
      ['Search earlier chats for "ryokan": skipped after reading a page', "done"],
      ['Read the earlier chat "Hotels near Gion": skipped after reading a page', "done"],
    ]);
    assert.equal(out.second[0][1], "completed", JSON.stringify(out.second));
    assert.ok(idsOf(out.second[0][2]).includes(FOUND));
    const mine = got(harness, from);
    assert.ok(told(mine), `${harness}'s Work chat hears the rule`);
    if (harness === "mockclaude") {
      assert.equal(serverChat(mine), out.uid);
    }
  }
});

test("in Work a steer that joins the running turn starts no new one: after a page was read in it, the look the steer asks for comes too late", async () => {
  const out = await chrome(
    `${HELP}
     const conv = A.createTask({ source: "new", harness: "mockclaude" });
     A.addTask(conv, arg.question);
     const sent = A.send(conv, { question: arg.question });
     // The page is read, and the turn goes on: it waits 2 s.
     await S.until(() => conv.messages.some(m => m.role === "tool" && m.zen === "wait"), 30000);
     const { turn } = conv;
     await A.steer(conv, { question: "What did we say about the ryokan?" });
     const look = A.lookBack(conv.uid, { tool: "search_chats", args: { words: "ryokan" } });
     const res = { busy: conv.busy, steered: conv.messages.some(m => m.steered), sameTurn: conv.turn === turn, refused: look.refused ?? null };
     await sent;
     return res;`,
    { question: [call("open", { url: `${www()}/article.html`, task: `Steered look ${run}` }), call("read_page"), call("wait", { seconds: 2 }), "SAY:Waited."].join("\n") }
  );
  assert.deepEqual(out, { busy: true, steered: true, sameTurn: true, refused: LATE });
});

test("a Work chat that begins in a private window, or goes on from its Chat, is marked for good: no look finds it, its own agent may not look and isn't told to, and both hold after a restart; one an older release saved counts as marked when its Chat had no uid", async () => {
  const from = received(logs.mockclaude).length;
  const word = `PRIVWORD${run}`;
  const out = await chrome(
    `${HELP}
     const pwin = await privateWindow();
     try {
       const started = A.tasks.get(await startWorkChat(pwin, { text: arg.word + "\\n" + arg.look, source: "new" }));
       await S.until(() => !started.busy && started.messages.at(-1)?.role === "assistant", 60000);
       const ptab = await openTab(arg.url, pwin);
       const chat = await ask(ptab, "mockclaude", arg.word + " in a private Chat", pwin);
       const continued = await pwin.ucAgentSidebar.branchIntoWork(chat, { question: arg.look });
       await S.until(() => !continued.busy && continued.messages.at(-1)?.role === "assistant", 60000);
       // One started in this window at the same time, a control.
       const plain = await work("mockclaude", arg.word + " here\\n" + arg.look);
       await A.saveTasks();
       const file = (await IOUtils.readJSON(A.tasksPath())).tasks;
       const saved = conv => file.find(t => t.uid === conv.uid);
       const back = one => { const { fromPrivate } = A.restoreTask(JSON.parse(JSON.stringify({ ...one, uid: "restored-" + one.uid, zen: null }))); return fromPrivate; };
       const older = conv => { const one = { ...saved(conv) }; delete one.fromPrivate; return back(one); };
       const res = {
         marked: [started, continued, plain].map(c => c.fromPrivate),
         carried: continued.messages[0].carried?.uid === null,
         kept: [started, continued, plain].map(c => saved(c).fromPrivate ?? null),
         back: [started, continued, plain].map(c => back(saved(c))),
         // Saved by 0.3.3: only the continued one can be told.
         older: [started, continued, plain].map(older),
         steps: [started, continued, plain].map(c => steps(c).map(([, status, words]) => [status, words])),
         uids: [started, continued, plain].map(c => c.uid),
       };
       for (const conv of [...A.conversations.values()]) if (conv.uid?.startsWith("restored-")) A.forget(conv);
       return res;
     } finally {
       pwin.close();
     }`,
    { word, look: LOOK, url: `${www()}/article.html?marks` }
  );
  assert.deepEqual([out.marked, out.kept, out.back, out.older, out.carried], [[true, true, false], [true, true, null], [true, true, false], [false, true, false], true]);
  const refused = [["failed", `Search earlier chats for "ryokan" failed.\n${PRIVATE}`], ["failed", `Read an earlier chat failed.\n${PRIVATE}`]];
  assert.deepEqual(out.steps.slice(0, 2), [refused, refused]);
  assert.deepEqual(out.steps[2].map(([status]) => status), ["completed", "completed"]);
  const sessions = got("mockclaude", from).filter(m => ["session/new", "session/prompt"].includes(m.method));
  const [startedAt, continuedAt, plainAt] = out.uids.map(uid => sessions.findIndex(m => m.method === "session/new" && serverChat([m]) === uid));
  assert.ok(startedAt >= 0 && continuedAt > startedAt && plainAt > continuedAt, "each Work chat has its own session, whose server names it");
  const of = at => sessions.slice(at).slice(0, sessions.slice(at).findIndex(m => m.method === "session/prompt") + 1);
  assert.deepEqual([startedAt, continuedAt, plainAt].map(at => told(of(at))), [false, false, true]);

  // From a Chat of this window's: neither, by a word they both say.
  const look = await chrome(
    `${HELP}
     const tab = await openTab(arg.url);
     const conv = await ask(tab, "mockclaude", arg.question);
     // Before the tab closes, which lets go of its chat.
     const looks = steps(conv).map(([, status, words]) => [status, words]);
     win.gBrowser.removeTab(tab, { animate: false });
     return looks;`,
    { url: `${www()}/article.html?look`, question: [call("search_chats", { words: word }), ...out.uids.map(uid => call("read_chat", { id: uid }))].join("\n") }
  );
  assert.deepEqual(idsOf(look[0][1]), [out.uids[2]], "the control's alone");
  assert.deepEqual(look.slice(1).map(([status]) => status), ["failed", "failed", "completed"]);
  for (const [i, uid] of out.uids.slice(0, 2).entries()) {
    assert.match(look[1 + i][1], new RegExp(`No earlier chat has the id "${uid}": find it with search_chats\\.$`));
  }
});

test("a task another program sent may not look, and isn't told to", async () => {
  const from = received(logs.mockclaude).length;
  await chrome(`Services.prefs.setBoolPref("zenius.agentSidebar.allowRemoteTasks", true); return true;`);
  const { taskId } = await h.call("sidebar.start", { text: LOOK, source: { address: "lab/t5" } });
  const out = await chrome(
    `${HELP}
     const conv = A.tasks.get(arg);
     await S.until(() => conv.messages.at(-1)?.role === "assistant" && !conv.busy, 60000);
     return steps(conv).map(([, status, words]) => [status, words]);`,
    taskId
  );
  assert.deepEqual(out, [["failed", `Search earlier chats for "ryokan" failed.\n${REMOTE}`], ["failed", `Read an earlier chat failed.\n${REMOTE}`]]);
  assert.ok(!told(got("mockclaude", from)));
});
