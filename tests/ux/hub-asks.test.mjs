// The hub's socket with the agent's asks and permissions (PROTOCOL.md,
// "Hub"): an ask's credential mark, hub.answer (the ask card's Send, or its
// Skip, from the phone) and hub.permission (a permission card's press).
// tests/ux/hub.test.mjs has the rest of a Work chat and tests/ux/hub-chats
// the Chats; this suite's Zen has the sidebar, with the mock's agents only
// (tests/fixtures/agent-sidebar), on loopback.
//
// The key file is this run's own: run.sh gives the Zen a scratch zenius
// home, and guardZeniusHome refuses any other.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { hubConnect, hubReady } from "../lib/hub-client.mjs";
import { guardZeniusHome } from "../lib/scratch-home.mjs";
import { setup } from "./lib.mjs";

const FIX = new URL("../fixtures/agent-sidebar/", import.meta.url).pathname;
const SCENE = readFileSync(join(FIX, "scene.js"), "utf8");
const PREF = "uc.agent-sidebar.config";
const PREF_UNKNOWN = "zenius.agentSidebar.allowUnknownAgents";
const ZHOME = guardZeniusHome(process.env, "tests/ux/hub-asks.test.mjs");
const KEY_FILE = join(ZHOME, "hub", "key");
// What an answered card shows before its answer.
const ARROW = String.fromCharCode(0x2192);
const run = Date.now().toString(36).slice(-5);

let h;
let server;
let dir;
let socket;
let key;

const www = () => `http://127.0.0.1:${server.address().port}`;
/** A page of this suite's, `name`'s. */
const page = name => `${www()}/ha/${name}-${run}.html`;
/** Chrome JS with the sidebar's scene helpers (`S`) and this file's first; `arg` is bound to `arg`. */
const chrome = (code, arg) => h.client.call("dev.evalChrome", { code: `${SCENE}\n${HELPERS}\n${code}`, arg });
const hub = () => hubConnect(socket, key);
/** A call's error as its code and data, or "ok". */
const refusal = call =>
  call.then(
    () => "ok",
    e => ({ code: e.code, data: e.data ?? null })
  );
const cannot = reason => ({ code: "ZEN_INVALID_ARGUMENT", data: { reason } });

const HELPERS = `
  const g = win.ucAgentSidebar;
  const A = g?.AgentService;
  const AS = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentService.sys.mjs");
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  /** A Work task on the mock whose first question is \`question\`, its turn begun. */
  const startTask = async question => {
    const conv = A.createTask({ source: "new" });
    A.send(conv, { question }).catch(() => {});
    await S.until(() => A.tasks.get(conv.uid) === conv && conv.busy, 10000);
    return conv;
  };
  /** The chat's \`n\`th ask or permission (\`role\`), once it's there. */
  const nth = async (conv, n = 1, role = "ask") => {
    await S.until(() => conv.messages.filter(m => m.role === role).length >= n, 20000);
    return conv.messages.filter(m => m.role === role)[n - 1];
  };
  /** The chat's last answer, the mock's "<lead> outcome: <JSON>" read. */
  const outcome = (conv, lead = "ask") => {
    const text = conv.messages.findLast(m => m.role === "assistant")?.text ?? "";
    return text.startsWith(lead + " outcome: ") ? JSON.parse(text.slice(lead.length + 10)) : text;
  };
  const idle = conv => S.until(() => !conv.busy, 60000);
  const openTab = async url => {
    const tab = win.gBrowser.addTab(url, { triggeringPrincipal: system });
    win.gBrowser.selectedTab = tab;
    await S.until(() => tab.linkedBrowser.currentURI.spec === url && !tab.hasAttribute("busy"), 10000);
    return tab;
  };
  const tabOf = uid => [...win.gBrowser.tabs].find(t => g.chatOfTab(t)?.uid === uid) ?? null;
  /** The panel's answered ask cards: their question line and their answer line. */
  const cards = () => [...S.panelDoc().querySelectorAll("#messages .msg.ask.answered")].map(c => [c.querySelector(".ask-text")?.textContent ?? null, c.querySelector(".ask-answer")?.textContent ?? null]);
  /** The panel's permission cards: their title line and what's under it. */
  const permissions = () => [...S.panelDoc().querySelectorAll("#messages .msg.permission")].map(c => [c.querySelector(".title")?.textContent ?? null, c.querySelector(".options")?.textContent ?? null, c.querySelectorAll(".options button").length]);
`;

before(async () => {
  h = await setup();
  // A page for the Chat's tab, on an ephemeral loopback port.
  server = createServer((req, res) => {
    const name = new URL(req.url, "http://x").pathname.match(/^\/ha\/([a-z0-9-]+)-[a-z0-9]+\.html$/)?.[1];
    if (!name) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html><head><meta charset="utf-8"><title>Asks page ${name}</title></head><body><p>The ${name} page.</p></body></html>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  dir = mkdtempSync(join(tmpdir(), "zen-ux-huba-"));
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
        if (tab.linkedBrowser.currentURI.spec.includes("/ha/")) win.gBrowser.removeTab(tab, { animate: false });
      }
      // The chats this file saved go, for the files after it in this Zen.
      await A.purgeChats(chat => {
        const text = JSON.stringify(chat);
        return text.includes("/ha/") && text.includes(${JSON.stringify(run)});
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

/** The chat's messages of `role` as hub.chat gives them. */
async function hubMessages(c, which, role) {
  return (await c.call("hub.chat", which)).messages.filter(m => m.role === role);
}

test("hub.chat's ask has credential, by the panel's own test: true for one with a secret question, one with a question headed 'Code', or one whose words ask for a password or a code, else false; hub.answer leaves such an ask to the computer, its Skip too (credential), and its card stays open there, with the panel's line about passwords and codes", async () => {
  const c = await hub();
  const uids = [];
  try {
    const uid = await chrome(
      `
      await S.openPanel();
      const conv = await startTask("ASKOTP otp " + arg.run);
      await nth(conv);
      g.showTask(conv);
      return conv.uid;
    `,
      { run }
    );
    uids.push(uid);
    const [ask] = await hubMessages(c, { taskId: uid }, "ask");
    assert.deepEqual([ask.credential, ask.answer], [true, null]);
    assert.equal(ask.questions[0].header, "Code");
    for (const answers of [{ question_0: { picks: ["I'll type it"], text: "123456" } }, { question_0: { picks: ["No code yet"] } }, null]) {
      assert.deepEqual(await refusal(c.call("hub.answer", { taskId: uid, id: ask.id, answers })), cannot("credential"), JSON.stringify(answers));
    }
    // Still open at the computer: the agent waits, and the card asks there.
    const open = await chrome(
      `
      const conv = A.tasks.get(arg);
      const ask = conv.messages.find(m => m.role === "ask");
      await S.sleep(300);
      return { busy: conv.busy, answer: ask.answer, guard: !!S.panelDoc().querySelector("#messages .msg.ask:not(.answered) .ask-guard") };
    `,
      uid
    );
    assert.deepEqual(open, { busy: true, answer: null, guard: true });
    // The user answers at the computer: the turn goes on.
    const told = await chrome(
      `
      const conv = A.tasks.get(arg);
      A.answerAsk(conv, conv.messages.find(m => m.role === "ask"), { question_0: { picks: ["No code yet"], text: "" } });
      await idle(conv);
      return outcome(conv);
    `,
      uid
    );
    assert.deepEqual(told, { action: "accept", content: { question_0: "No code yet" } });

    // Each of the panel's marks alone, on asks as the sidebar reads a form
    // (askForm): a secret question (Codex's), a question headed "Code"
    // (Claude Code's), words that ask for a password (a server's own form),
    // and one with none of them. They stand open in an idle task; the
    // phone's answer to each marked one is refused before anything reads it.
    const forms = await chrome(
      `
      const conv = await startTask("first marks " + arg.run);
      await idle(conv);
      const asks = {
        secret: { _meta: { codex: {} }, message: "Codex needs your input to continue.", requestedSchema: { type: "object", properties: { locker: { type: "string", title: "Which locker should I open?", _meta: { codex: { isSecret: true } } } } } },
        header: { toolCallId: "t-header", message: "Which one should I type in?", requestedSchema: { type: "object", properties: { question_0: { type: "string", title: "Code", oneOf: [{ const: "A1", title: "A1" }, { const: "B2", title: "B2" }] } } } },
        words: { message: "Type the password for the router.", requestedSchema: { type: "object", properties: { router: { type: "string", title: "Router" } } } },
        plain: { message: "Pick a cabin.", requestedSchema: { type: "object", properties: { cabin: { type: "string", title: "Cabin", enum: ["economy", "business"] } } } },
      };
      const out = { uid: conv.uid, panel: {} };
      for (const [name, params] of Object.entries(asks)) {
        const form = AS.askForm(params);
        conv.push({ role: "ask", rpcId: 0, conn: null, from: null, toolCallId: null, title: form.title, questions: form.questions, fields: form.fields, answer: null });
        out.panel[name] = AS.isCredentialAsk(form);
      }
      return out;
    `,
      { run }
    );
    uids.push(forms.uid);
    assert.deepEqual(forms.panel, { secret: true, header: true, words: true, plain: false });
    const marked = (await hubMessages(c, { taskId: forms.uid }, "ask")).map(m => [m.questions[0].key, m.credential]);
    assert.deepEqual(marked, [
      ["locker", true],
      ["question_0", true],
      ["router", true],
      ["cabin", false],
    ]);
    const asks = await hubMessages(c, { taskId: forms.uid }, "ask");
    for (const ask of asks.slice(0, 3)) {
      const answers = { [ask.questions[0].key]: { picks: ask.questions[0].options.slice(0, 1).map(o => o.value), text: ask.questions[0].options.length ? "" : "hunter2" } };
      assert.deepEqual(await refusal(c.call("hub.answer", { taskId: forms.uid, id: ask.id, answers })), cannot("credential"), ask.questions[0].key);
      assert.deepEqual(await refusal(c.call("hub.answer", { taskId: forms.uid, id: ask.id, answers: null })), cannot("credential"), ask.questions[0].key);
    }
    assert.deepEqual(
      (await hubMessages(c, { taskId: forms.uid }, "ask")).map(m => m.answer),
      [null, null, null, null],
      "none of them was answered"
    );
  } finally {
    c.close();
    await cleanup(uids);
  }
});

test("hub.answer is the ask card's Send from the phone: one pick, a pick with words in its question's other field, several picks, words alone, a Chat's ask by chatId, and Skip (answers null); the agent gets each in its request's shape, and the card shows it as one given at the computer, an answer the computer gave alike", async () => {
  const c = await hub();
  const uids = [];
  let chat = null;
  try {
    // One pick, then words with a pick, then Skip, then several picks and
    // words alone, each its own turn of one task.
    const uid = await chrome(
      `
      await S.openPanel();
      const conv = await startTask("ASKFORM one " + arg.run);
      await nth(conv);
      g.showTask(conv);
      return conv.uid;
    `,
      { run }
    );
    uids.push(uid);
    const turn = async (n, question, answers) => {
      if (question) {
        await chrome(`const conv = A.tasks.get(arg.uid); A.send(conv, { question: arg.question }).catch(() => {}); await nth(conv, arg.n); return true;`, { uid, question, n });
      }
      const ask = (await hubMessages(c, { taskId: uid }, "ask"))[n - 1];
      assert.equal(ask.answer, null);
      assert.equal(ask.credential, false);
      assert.deepEqual(await c.call("hub.answer", { taskId: uid, id: ask.id, answers }), { taskId: uid });
      return chrome(
        `
        const conv = A.tasks.get(arg.uid);
        await idle(conv);
        const ask = conv.messages.filter(m => m.role === "ask")[arg.n - 1];
        await S.until(() => cards().length >= arg.n, 5000);
        return { answer: ask.answer, outcome: outcome(conv), card: cards()[arg.n - 1] };
      `,
        { uid, n }
      );
    };
    const one = await turn(1, null, { question_0: { picks: ["Uji"] } });
    assert.deepEqual(one, {
      answer: { action: "accept", content: { question_0: "Uji" }, summary: "Uji" },
      outcome: { action: "accept", content: { question_0: "Uji" } },
      card: ["Which day trip do you want?", `${ARROW} Uji`],
    });
    const withWords = await turn(2, `ASKFORM two ${run}`, { question_0: { picks: ["Nara"], text: "  with the deer park  " } });
    assert.deepEqual(withWords, {
      answer: { action: "accept", content: { question_0: "Nara", question_0_custom: "with the deer park" }, summary: "Nara, with the deer park" },
      outcome: { action: "accept", content: { question_0: "Nara", question_0_custom: "with the deer park" } },
      card: ["Which day trip do you want?", `${ARROW} Nara, with the deer park`],
    });
    const skipped = await turn(3, `ASKFORM three ${run}`, null);
    assert.deepEqual(skipped, {
      answer: { action: "decline", content: null, summary: "" },
      outcome: { action: "decline" },
      card: ["Which day trip do you want?", "Skipped"],
    });
    // Several picks, and words alone in the other field of a one-pick question.
    const answers = { question_0: { picks: [], text: "Kobe" }, question_1: { picks: ["Temples", "Food"], text: "a tea house" } };
    const several = await turn(4, `ASKMULTI four ${run}`, answers);
    const content = { question_0_custom: "Kobe", question_1: ["Temples", "Food"], question_1_custom: "a tea house" };
    assert.deepEqual(several, {
      answer: { action: "accept", content, summary: "Kobe; Temples, Food, a tea house" },
      outcome: { action: "accept", content },
      card: ["Which day trip do you want? What should the day include?", `${ARROW} Kobe; Temples, Food, a tea house`],
    });
    // The same answers given at the computer (the card's Send: answerAsk with
    // what the card holds) come out the same, on the card and for the agent.
    const atComputer = await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      A.send(conv, { question: "ASKMULTI five " + arg.run }).catch(() => {});
      const ask = await nth(conv, 5);
      A.answerAsk(conv, ask, arg.answers);
      await idle(conv);
      await S.until(() => cards().length >= 5, 5000);
      return { answer: ask.answer, outcome: outcome(conv), card: cards()[4] };
    `,
      { uid, run, answers }
    );
    assert.deepEqual(atComputer, several);
    // Words alone, for questions of words: a server's own form (a number in
    // words goes back as a number), with a yes or no and a pick by name.
    const words = await turn(6, `ASKSERVER six ${run}`, { seats: { text: "2" }, window: { picks: [true] }, cabin: { picks: ["business"] }, note: { text: "Vegetarian meal" } });
    assert.deepEqual(words.outcome, { action: "accept", content: { seats: 2, window: true, cabin: "business", note: "Vegetarian meal" } });
    assert.deepEqual(words.answer, { action: "accept", content: { seats: 2, window: true, cabin: "business", note: "Vegetarian meal" }, summary: "2, Yes, Business, Vegetarian meal" });
    assert.equal(words.card[1], `${ARROW} 2, Yes, Business, Vegetarian meal`);

    // A Chat's ask, by its chatId.
    chat = await chrome(
      `
      g.setMode("chat");
      const tab = await openTab(arg.url);
      const conv = g.conversationFor(tab);
      g.submit(conv, { question: "ASKFORM chat " + arg.run, selection: "", attachments: [] }).catch(() => {});
      await nth(conv);
      return conv.uid;
    `,
      { run, url: page("chat") }
    );
    const [chatAsk] = await hubMessages(c, { chatId: chat }, "ask");
    assert.deepEqual([chatAsk.answer, chatAsk.credential], [null, false]);
    assert.deepEqual(await c.call("hub.answer", { chatId: chat, id: chatAsk.id, answers: { question_0: { picks: ["Nara"] } } }), { chatId: chat });
    const inChat = await chrome(
      `
      const conv = A.liveChats.get(arg);
      await idle(conv);
      return { answer: conv.messages.find(m => m.role === "ask").answer, outcome: outcome(conv) };
    `,
      chat
    );
    assert.deepEqual(inChat, {
      answer: { action: "accept", content: { question_0: "Nara" }, summary: "Nara" },
      outcome: { action: "accept", content: { question_0: "Nara" } },
    });
    // hub.chat has the card's summary, never the answer's content.
    assert.deepEqual((await hubMessages(c, { chatId: chat }, "ask"))[0].answer, { action: "accept", summary: "Nara" });
    assert.deepEqual(
      (await hubMessages(c, { taskId: uid }, "ask")).map(m => m.answer),
      [
        { action: "accept", summary: "Uji" },
        { action: "accept", summary: "Nara, with the deer park" },
        { action: "decline", summary: "" },
        { action: "accept", summary: "Kobe; Temples, Food, a tea house" },
        { action: "accept", summary: "Kobe; Temples, Food, a tea house" },
        { action: "accept", summary: "2, Yes, Business, Vegetarian meal" },
      ]
    );
  } finally {
    c.close();
    await cleanup(uids, chat ? [chat] : []);
  }
});

test("hub.answer's refusals: not_an_ask, answered (answered, skipped, or ended with its turn), incomplete (a question with neither a pick nor words), bad_answer (a key no question has, a pick no option has, two picks for a one-pick question, words for a question with no field for them); an id the chat doesn't have is ZEN_HUB_NOT_FOUND with data.messageId; none of them answers the ask", async () => {
  const c = await hub();
  const uids = [];
  try {
    const uid = await chrome(
      `
      await S.openPanel();
      const conv = await startTask("ASKMULTI refusals " + arg.run);
      await nth(conv);
      return conv.uid;
    `,
      { run }
    );
    uids.push(uid);
    const chat = await c.call("hub.chat", { taskId: uid });
    const ask = chat.messages.find(m => m.role === "ask");
    const question = chat.messages.find(m => m.role === "user");
    const call = answers => refusal(c.call("hub.answer", { taskId: uid, id: ask.id, answers }));
    assert.deepEqual(await refusal(c.call("hub.answer", { taskId: uid, id: question.id, answers: null })), cannot("not_an_ask"));
    const missing = Math.max(...chat.messages.map(m => m.id)) + 1000;
    assert.deepEqual(await refusal(c.call("hub.answer", { taskId: uid, id: missing, answers: null })), { code: "ZEN_HUB_NOT_FOUND", data: { messageId: missing } });
    const both = { picks: ["Temples"] };
    for (const [why, answers, reason] of [
      ["the second question unanswered", { question_0: { picks: ["Nara"] } }, "incomplete"],
      ["blank words alone", { question_0: { picks: [], text: "   " }, question_1: both }, "incomplete"],
      ["no answers at all", {}, "incomplete"],
      ["a key no question has", { question_0: { picks: ["Nara"] }, question_1: both, question_9: { text: "x" } }, "bad_answer"],
      ["a question's other field named as a key", { question_0: { picks: ["Nara"] }, question_1: both, question_0_custom: { text: "x" } }, "bad_answer"],
      ["a pick no option has", { question_0: { picks: ["Kyoto"] }, question_1: both }, "bad_answer"],
      ["two picks for a one-pick question", { question_0: { picks: ["Nara", "Uji"] }, question_1: both }, "bad_answer"],
    ]) {
      assert.deepEqual(await call(answers), cannot(reason), why);
    }
    // Words where the card has no field: a server's pick of names, and a yes or no.
    const server = await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      A.answerAsk(conv, conv.messages.find(m => m.role === "ask"), null);
      await idle(conv);
      A.send(conv, { question: "ASKSERVER words " + arg.run }).catch(() => {});
      await nth(conv, 2);
      return true;
    `,
      { uid, run }
    );
    assert.equal(server, true);
    const [skippedAsk, serverAsk] = await hubMessages(c, { taskId: uid }, "ask");
    const full = { seats: { text: "2" }, window: { picks: [false] }, cabin: { picks: ["economy"] }, note: { text: "none" } };
    for (const [why, answers] of [
      ["words for a pick of names", { ...full, cabin: { picks: ["economy"], text: "first class" } }],
      ["words for a yes or no", { ...full, window: { picks: [], text: "yes" } }],
      ["a yes as a string", { ...full, window: { picks: ["true"] } }],
    ]) {
      assert.deepEqual(await refusal(c.call("hub.answer", { taskId: uid, id: serverAsk.id, answers })), cannot("bad_answer"), why);
    }
    // Skipped at the computer, it's answered.
    assert.deepEqual(await refusal(c.call("hub.answer", { taskId: uid, id: skippedAsk.id, answers: null })), cannot("answered"));
    // Answered: from the phone, then again.
    assert.deepEqual(await c.call("hub.answer", { taskId: uid, id: serverAsk.id, answers: full }), { taskId: uid });
    assert.deepEqual(await refusal(c.call("hub.answer", { taskId: uid, id: serverAsk.id, answers: full })), cannot("answered"));
    // Ended with its turn: the user's Stop while it waits.
    const ended = await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      await idle(conv);
      A.send(conv, { question: "ASKFORM stop " + arg.run }).catch(() => {});
      const ask = await nth(conv, 3);
      A.cancel(conv);
      await idle(conv);
      return ask.answer;
    `,
      { uid, run }
    );
    assert.deepEqual(ended, { action: "cancel", content: null, summary: "" });
    const stopped = (await hubMessages(c, { taskId: uid }, "ask"))[2];
    assert.deepEqual(await refusal(c.call("hub.answer", { taskId: uid, id: stopped.id, answers: { question_0: { picks: ["Nara"] } } })), cannot("answered"));
    // None of the refusals reached the agent: its asks got the Skip, the
    // phone's one answer, and the Stop.
    const outcomes = await chrome(
      `
      const conv = A.tasks.get(arg);
      return conv.messages.filter(m => m.role === "ask").map(m => m.answer.action);
    `,
      uid
    );
    assert.deepEqual(outcomes, ["decline", "accept", "cancel"]);
  } finally {
    c.close();
    await cleanup(uids);
  }
});

test("hub.permission is the press of a permission card's option in a Work chat: the agent gets that option, its step goes on or doesn't, and the card shows the press as the computer's does; refusals: not_a_permission, answered, no_option; an id the chat doesn't have is ZEN_HUB_NOT_FOUND with data.messageId", async () => {
  const c = await hub();
  const uids = [];
  try {
    const uid = await chrome(
      `
      await S.openPanel();
      const conv = await startTask("PERMCODEX allow " + arg.run);
      await nth(conv, 1, "permission");
      g.showTask(conv);
      return conv.uid;
    `,
      { run }
    );
    uids.push(uid);
    const chat = await c.call("hub.chat", { taskId: uid });
    const [card] = chat.messages.filter(m => m.role === "permission");
    assert.deepEqual(Object.keys(card).sort(), ["answer", "id", "options", "role", "title"]);
    assert.deepEqual(card.options, [
      { id: "allow", name: "Allow", kind: "allow_once" },
      { id: "reject", name: "Reject", kind: "reject_once" },
    ]);
    assert.equal(card.answer, null);
    assert.ok(card.title, "the step the agent wants to take");
    const question = chat.messages.find(m => m.role === "user");
    assert.deepEqual(await refusal(c.call("hub.permission", { taskId: uid, id: question.id, optionId: "allow" })), cannot("not_a_permission"));
    assert.deepEqual(await refusal(c.call("hub.permission", { taskId: uid, id: card.id, optionId: "maybe" })), cannot("no_option"));
    const missing = Math.max(...chat.messages.map(m => m.id)) + 1000;
    assert.deepEqual(await refusal(c.call("hub.permission", { taskId: uid, id: missing, optionId: "allow" })), { code: "ZEN_HUB_NOT_FOUND", data: { messageId: missing } });
    // Still open: the refusals pressed nothing.
    assert.equal((await hubMessages(c, { taskId: uid }, "permission"))[0].answer, null);
    assert.deepEqual(await c.call("hub.permission", { taskId: uid, id: card.id, optionId: "allow" }), { taskId: uid });
    assert.deepEqual(await refusal(c.call("hub.permission", { taskId: uid, id: card.id, optionId: "reject" })), cannot("answered"));
    const allowed = await chrome(
      `
      const conv = A.tasks.get(arg);
      await idle(conv);
      await S.sleep(300);
      return { outcome: outcome(conv, "permission"), step: conv.messages.find(m => m.role === "tool" && m.id === "call_mcp_click")?.status ?? null, cards: permissions() };
    `,
      uid
    );
    assert.deepEqual(allowed.outcome, { outcome: { outcome: "selected", optionId: "allow" } });
    assert.equal(allowed.step, "completed");
    assert.deepEqual(allowed.cards, [[`The agent wants to: ${card.title}`, `${ARROW} Allow`, 0]]);
    assert.equal((await hubMessages(c, { taskId: uid }, "permission"))[0].answer, "allow");

    // Reject from the phone, beside the same press at the computer.
    const rejected = await chrome(
      `
      const conv = A.tasks.get(arg);
      A.send(conv, { question: "PERMCODEX reject" }).catch(() => {});
      await nth(conv, 2, "permission");
      return true;
    `,
      uid
    );
    assert.equal(rejected, true);
    const second = (await hubMessages(c, { taskId: uid }, "permission"))[1];
    assert.deepEqual(await c.call("hub.permission", { taskId: uid, id: second.id, optionId: "reject" }), { taskId: uid });
    const both = await chrome(
      `
      const conv = A.tasks.get(arg);
      await idle(conv);
      const phone = { outcome: outcome(conv, "permission"), step: conv.messages.filter(m => m.role === "tool" && m.id === "call_mcp_click").at(-1)?.status ?? null };
      A.send(conv, { question: "PERMCODEX computer" }).catch(() => {});
      const open = await nth(conv, 3, "permission");
      A.answerPermission(conv, open, "reject");
      await idle(conv);
      await S.sleep(300);
      const computer = { outcome: outcome(conv, "permission"), step: conv.messages.filter(m => m.role === "tool" && m.id === "call_mcp_click").at(-1)?.status ?? null };
      return { phone, computer, cards: permissions() };
    `,
      uid
    );
    assert.deepEqual(both.phone, { outcome: { outcome: { outcome: "selected", optionId: "reject" } }, step: "failed" });
    assert.deepEqual(both.computer, both.phone);
    assert.deepEqual(both.cards.slice(1), [
      [`The agent wants to: ${second.title}`, `${ARROW} Reject`, 0],
      [`The agent wants to: ${second.title}`, `${ARROW} Reject`, 0],
    ]);
  } finally {
    c.close();
    await cleanup(uids);
  }
});

// Issue #13: a Work script's upload card reaches the phone as a permission
// row with two options and the card's files, and hub.permission answers it
// as the card's buttons do (AgentService.answerUpload). The card here is
// made as the core's ask makes it (AgentService.askUpload), on a task of no
// agent's: the runtime's side is in tests/ux/uploads-flow.test.mjs.
test("a Work script's upload card is a permission row on the phone: its question, exactly Upload and Don't upload, each file's name, kind, size and thumbnail, the page's host and a frame's tab; hub.permission answers it as the card's buttons do, once, refusing another option; then the row carries the card's line, and Don't upload's", async () => {
  const c = await hub();
  const uids = [];
  try {
    const uid = await chrome(
      `
      await S.openPanel();
      const conv = A.createTask({ source: "new" });
      conv.push({ role: "user", text: "Upload " + arg.run, selection: "", files: [], attachments: [], page: null, source: null, attached: null, after: null });
      conv.push({ role: "assistant", text: "Seeded.", state: "done" });
      A.addTask(conv, "Upload " + arg.run);
      win.__zeniusTestUploads = [];
      const files = [
        { name: "passport.jpg", kind: "image", info: "1200×800", thumb: "data:image/png;base64,iVBORw0KGgo=", size: 345678 },
        { name: "cv.pdf", kind: "pdf", info: "2 pages", thumb: null, size: 2621440 },
      ];
      A.askUpload(conv, { files, host: "upload.example", frameOf: "travel.example", perform: async () => win.__zeniusTestUploads.push("upload"), onSettle: () => true });
      return conv.uid;
    `,
      { run }
    );
    uids.push(uid);
    // Watched, as the phone keeps its copy of the chat.
    const snap = await c.call("hub.chat", { taskId: uid, watch: true });
    const from = c.frames.length;
    const [row] = snap.messages.filter(m => m.role === "permission");
    assert.deepEqual(Object.keys(row).sort(), ["answer", "files", "frameOf", "host", "id", "options", "result", "role", "title"]);
    // The words of the task's Needs you line, host first (uploadLine): the app's own cut takes the name, never the host.
    assert.equal(row.title, "Upload to \u2068upload.example\u2069: 2 files");
    assert.deepEqual(row.options, [
      { id: "upload", name: "Upload", kind: "allow_once" },
      { id: "skip", name: "Don't upload", kind: "reject_once" },
    ]);
    assert.deepEqual(row.files, [
      { name: "passport.jpg", kind: "image", size: 345678, thumb: "data:image/png;base64,iVBORw0KGgo=" },
      { name: "cv.pdf", kind: "pdf", size: 2621440, thumb: null },
    ]);
    assert.deepEqual([row.host, row.frameOf, row.answer, row.result], ["upload.example", "travel.example", null, null]);
    assert.deepEqual(await refusal(c.call("hub.permission", { taskId: uid, id: row.id, optionId: "allow" })), cannot("no_option"));
    assert.equal((await hubMessages(c, { taskId: uid }, "permission"))[0].answer, null, "a refusal pressed nothing");
    assert.deepEqual(await c.call("hub.permission", { taskId: uid, id: row.id, optionId: "upload" }), { taskId: uid });
    assert.deepEqual(await refusal(c.call("hub.permission", { taskId: uid, id: row.id, optionId: "skip" })), cannot("answered"));
    let done = null;
    for (let i = 0; i < 50 && !done?.result; i++) {
      [done] = await hubMessages(c, { taskId: uid }, "permission");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.deepEqual([done.answer, done.result], ["upload", "Uploaded to upload.example."]);
    const second = await chrome(
      `
      const conv = A.tasks.get(arg);
      const files = [{ name: "notes.txt", kind: "text", info: "", thumb: null, size: 120 }];
      A.askUpload(conv, { files, host: "http://127.0.0.1:8080", frameOf: null, perform: async () => win.__zeniusTestUploads.push("again"), onSettle: () => true });
      return true;
    `,
      uid
    );
    assert.equal(second, true);
    const skip = (await hubMessages(c, { taskId: uid }, "permission"))[1];
    assert.deepEqual([skip.title, skip.frameOf], ["Upload to \u2068http://127.0.0.1:8080\u2069: \u2068notes.txt\u2069", null]);
    assert.deepEqual(await c.call("hub.permission", { taskId: uid, id: skip.id, optionId: "skip" }), { taskId: uid });
    const skipped = (await hubMessages(c, { taskId: uid }, "permission"))[1];
    assert.deepEqual([skipped.answer, skipped.result], ["skip", "Not uploaded: you said Don't upload."]);
    const runs = await chrome(`const out = win.__zeniusTestUploads; delete win.__zeniusTestUploads; return out;`);
    assert.deepEqual(runs, ["upload"], "Upload put the files in once; Don't upload put nothing in");
    // The watch had each change as it came: the first card's answer and
    // line as updates of its row, and the second card as an add.
    const events = () => c.frames.slice(from).filter(f => f.event === "hub.chat").map(f => f.params);
    await c.next((f, i) => i >= from && f.event === "hub.chat" && f.params.change === "update" && f.params.message?.id === skip.id && f.params.message.result, 10000);
    const firstUpdates = events().filter(e => e.change === "update" && e.message?.id === row.id).map(e => [e.message.answer, e.message.result]);
    assert.deepEqual(firstUpdates.at(-1), ["upload", "Uploaded to upload.example."]);
    assert.ok(events().some(e => e.change === "add" && e.message?.id === skip.id && e.message.role === "permission" && e.message.answer === null), "the second card came as an add");
    assert.deepEqual(events().filter(e => e.change === "update" && e.message?.id === skip.id).at(-1).message.result, "Not uploaded: you said Don't upload.");
  } finally {
    c.close();
    await cleanup(uids);
  }
});
