// The hub's socket with the panel's Edit (PROTOCOL.md, "Hub"): hub.editLoss,
// the edit box's line about what the agent would forget, and hub.edit, the
// Edit and Send of a question from the phone, in a Work chat and in a Chat.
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
import { isDeepStrictEqual } from "node:util";
import { hubConnect, hubReady } from "../lib/hub-client.mjs";
import { guardZeniusHome } from "../lib/scratch-home.mjs";
import { setup } from "./lib.mjs";

const FIX = new URL("../fixtures/agent-sidebar/", import.meta.url).pathname;
const SCENE = readFileSync(join(FIX, "scene.js"), "utf8");
const PREF = "uc.agent-sidebar.config";
const PREF_UNKNOWN = "zenius.agentSidebar.allowUnknownAgents";
const ZHOME = guardZeniusHome(process.env, "tests/ux/hub-edit.test.mjs");
const KEY_FILE = join(ZHOME, "hub", "key");
// The first words of the phone's rules (remote.sys.mjs's PHONE_NOTE).
const PHONE = "The user sent this message from their phone";
// What a task's first prompt carries a chat in (carriedRecord).
const TAG = "<chat_before_task>";
// What the edit box says, and the thread's note, when the agent forgets the
// failed turn before the question: its question and its words.
const LOSS = "Sending this edit takes the agent back before the last 2 messages above, and it forgets them.";
const KEEP = "To keep them, send a new message instead.";
const NOTE = "The agent went back before the last 2 messages above, and forgot them.";
// An image's size as attachments.mjs says it, its sign between them.
const BY = String.fromCharCode(0xd7);
const run = Date.now().toString(36).slice(-5);

let h;
let server;
let dir;
let socket;
let key;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const www = () => `http://127.0.0.1:${server.address().port}`;
/** A page of this suite's, `name`'s. */
const page = name => `${www()}/he/${name}-${run}.html`;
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
  const { startWorkChat } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/AgentSidebar.sys.mjs");
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  /** A Work chat on the mock with its first question, as '+ New task' starts one. */
  const newTask = async text => A.tasks.get(await startWorkChat(win, { text, source: "new" }));
  /** Until the chat's turn is over and its last message is an answer that starts with \`start\`. */
  const answered = (conv, start = "") => S.until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant" && conv.messages.at(-1).text.startsWith(start), 60000);
  /** The mock's turn that fails after its first words (FAILLATER), sent as the panel sends. */
  const failTurn = async (conv, question) => {
    g.submit(conv, { question, selection: "", attachments: [] }).catch(() => {});
    await S.until(() => conv.busy, 5000);
    await S.until(() => !conv.busy && conv.messages.at(-1)?.role === "error", 60000);
  };
  const openTab = async url => {
    const tab = win.gBrowser.addTab(url, { triggeringPrincipal: system });
    win.gBrowser.selectedTab = tab;
    await S.until(() => tab.linkedBrowser.currentURI.spec === url && !tab.hasAttribute("busy"), 10000);
    return tab;
  };
  const go = async (tab, url) => {
    tab.linkedBrowser.loadURI(Services.io.newURI(url), { triggeringPrincipal: system });
    await S.until(() => tab.linkedBrowser.currentURI.spec === url && !tab.hasAttribute("busy"), 10000);
  };
  /** Ask in the chat of \`tab\` through the glue, as the panel's Enter does, and wait for the turn's end. */
  const ask = async (tab, question) => {
    const conv = g.conversationFor(tab);
    g.submit(conv, { question, selection: "", attachments: [] }).catch(() => {});
    await S.until(() => conv.busy, 5000);
    await S.until(() => !conv.busy, 60000);
    return conv;
  };
  const tabOf = uid => [...win.gBrowser.tabs].find(t => g.chatOfTab(t)?.uid === uid) ?? null;
  /** The panel's questions: their words and their source line. */
  const questions = () => [...S.panelDoc().querySelectorAll("#messages .msg.user")].map(el => ({ text: el.querySelector(":scope > .text")?.textContent ?? null, src: el.querySelector(":scope > .src")?.textContent ?? null }));
  /** The panel's Edit of the question that says \`text\`: the edit box's line under it, or null; then its Cancel. */
  const panelLoss = async text => {
    const doc = S.panelDoc();
    const el = await S.until(() => [...doc.querySelectorAll("#messages .msg.user")].find(q => q.querySelector(":scope > .text")?.textContent === text && q.querySelector('[data-action="edit"]')), 10000);
    el.querySelector('[data-action="edit"]').click();
    await S.until(() => doc.querySelector(".editor textarea"), 5000);
    const line = doc.querySelector(".editor .edit-loss")?.textContent ?? null;
    doc.querySelector(".editor .cancel").click();
    await S.until(() => !doc.querySelector(".editor"), 5000);
    return line;
  };
  /** A picture made in the browser: \`type\`, \`width\` by \`height\` pixels, in base64. */
  const picture = async (type, width, height) => {
    const canvas = new win.OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    context.fillStyle = "#2a7";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#fd4";
    context.fillRect(0, 0, width / 2, height / 2);
    const blob = await canvas.convertToBlob({ type });
    return new Uint8Array(await blob.arrayBuffer()).toBase64();
  };
`;

/** The prompts the mock's agents got (their log), each as its text blocks joined, its resources' URIs and its images. */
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
      images: m.params.prompt.filter(b => b.type === "image").map(b => ({ mimeType: b.mimeType, bytes: Buffer.from(b.data, "base64") })),
    }));
}

/** The prompts whose question (their text's last line) is `question`. */
const promptFor = question => prompts().filter(p => p.text.trim().split("\n").at(-1) === question);

/** The hub.chat events in `c`'s frames from `from` on. */
function chatEvents(c, from = 0) {
  return c.frames.slice(from).filter(f => f.event === "hub.chat").map(f => f.params);
}

/** A client's copy of the chat: `messages` with `events` applied, as PROTOCOL "Hub" says a client applies them. */
function applied(messages, events) {
  let copy = messages.map(m => ({ ...m }));
  for (const e of events) {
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

/** A PNG's width and height, from its header. */
const pngSize = bytes => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });

before(async () => {
  h = await setup();
  // The Chats' pages, on an ephemeral loopback port.
  server = createServer((req, res) => {
    const name = new URL(req.url, "http://x").pathname.match(/^\/he\/([a-z0-9-]+)-[a-z0-9]+\.html$/)?.[1];
    if (!name) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html><head><meta charset="utf-8"><title>Edit page ${name}</title></head><body><p>The ${name} page: rooms and prices.</p></body></html>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  dir = mkdtempSync(join(tmpdir(), "zen-ux-hube-"));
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
        if (tab.linkedBrowser.currentURI.spec.includes("/he/")) win.gBrowser.removeTab(tab, { animate: false });
      }
      // The chats this file saved go, for the files after it in this Zen.
      await A.purgeChats(chat => {
        const text = JSON.stringify(chat);
        return text.includes("/he/") && text.includes(${JSON.stringify(run)});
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

/** The chat's user messages as hub.chat gives them. */
async function questionsOf(c, which) {
  return (await c.call("hub.chat", which)).messages.filter(m => m.role === "user");
}

test("hub.editLoss: null when the edit makes the agent forget nothing; else the line the panel's edit box shows under the text, word for word: in Work with its pages line, in a Chat without; it's refused as hub.edit would be", async () => {
  const c = await hub();
  let uid = null;
  let chat = null;
  try {
    uid = await chrome(
      `
      await S.openPanel();
      const conv = await newTask("first loss " + arg.run);
      await answered(conv, "Echo: first loss");
      await failTurn(conv, "FAILLATER loss " + arg.run);
      g.submit(conv, { question: "third loss " + arg.run, selection: "", attachments: [] }).catch(() => {});
      await answered(conv, "Echo: third loss");
      g.showTask(conv);
      return conv.uid;
    `,
      { run }
    );
    const [first, failed, third] = await questionsOf(c, { taskId: uid });
    const loss = async id => (await c.call("hub.editLoss", { taskId: uid, id })).loss;
    assert.deepEqual(await c.call("hub.editLoss", { taskId: uid, id: first.id }), { taskId: uid, id: first.id, loss: null });
    assert.equal(await loss(failed.id), null, "the question right after an ended turn");
    const work = `${LOSS} The pages stay as they are. ${KEEP}`;
    assert.equal(await loss(third.id), work, "after the failed turn: its question and its words");
    const panel = await chrome(`return { third: await panelLoss("third loss " + arg.run), first: await panelLoss("first loss " + arg.run) };`, { run });
    assert.deepEqual(panel, { third: work, first: null }, "the panel's own edit box says the same");
    // Asking changes nothing: the chat is as it was.
    assert.equal((await questionsOf(c, { taskId: uid })).length, 3);

    // A Chat: no pages line.
    chat = await chrome(
      `
      g.setMode("chat");
      const tab = await openTab(arg.url);
      const conv = await ask(tab, "first chat loss " + arg.run);
      await failTurn(conv, "FAILLATER chat loss " + arg.run);
      await ask(tab, "third chat loss " + arg.run);
      return conv.uid;
    `,
      { run, url: page("loss") }
    );
    const chatQuestions = await questionsOf(c, { chatId: chat });
    const chatLoss = `${LOSS} ${KEEP}`;
    assert.deepEqual(await c.call("hub.editLoss", { chatId: chat, id: chatQuestions[2].id }), { chatId: chat, id: chatQuestions[2].id, loss: chatLoss });
    assert.equal((await c.call("hub.editLoss", { chatId: chat, id: chatQuestions[0].id })).loss, null);
    assert.equal(await chrome(`await S.openPanel(); g.setMode("chat"); win.gBrowser.selectedTab = tabOf(arg.chat); return panelLoss("third chat loss " + arg.run);`, { chat, run }), chatLoss);

    // Refused as hub.edit would be: an answer isn't a question, and a turn runs.
    const chatMessages = (await c.call("hub.chat", { taskId: uid })).messages;
    const answer = chatMessages.find(m => m.role === "assistant");
    assert.deepEqual(await refusal(c.call("hub.editLoss", { taskId: uid, id: answer.id })), cannot("not_a_question"));
    const missing = Math.max(...chatMessages.map(m => m.id)) + 1000;
    assert.deepEqual(await refusal(c.call("hub.editLoss", { taskId: uid, id: missing })), { code: "ZEN_HUB_NOT_FOUND", data: { messageId: missing } });
    await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      g.submit(conv, { question: "HOLDTURN hold " + arg.run, selection: "", attachments: [] }).catch(() => {});
      await S.until(() => conv.busy && conv.messages.at(-1)?.role === "assistant", 30000);
      return true;
    `,
      { uid, run }
    );
    assert.deepEqual(await refusal(c.call("hub.editLoss", { taskId: uid, id: first.id })), cannot("busy"));
  } finally {
    c.close();
    await cleanup(uid ? [uid] : [], chat ? [chat] : []);
  }
});

test("hub.edit in Work: the question and all after it go as a watch's remove, and the edited question comes at once in its place as an add, after the note the panel's edit adds when the agent forgets something; it's marked from the phone (the panel says 'from your phone') and its turn hears the phone's rules; it keeps the question's passage and files, the phone's images after them", async () => {
  const c = await hub();
  let uid = null;
  try {
    uid = await chrome(
      `
      await S.openPanel();
      const conv = await newTask("first edit " + arg.run);
      await answered(conv, "Echo: first edit");
      await failTurn(conv, "FAILLATER edit " + arg.run);
      const notes = await g.readAttachment(new win.File(["Notes for the edit " + arg.run], "notes.txt", { type: "text/plain" }));
      g.submit(conv, { question: "third edit " + arg.run, selection: "a passage " + arg.run, attachments: [notes] }).catch(() => {});
      await answered(conv, "Echo: third edit");
      g.showTask(conv);
      return conv.uid;
    `,
      { run }
    );
    const snap = await c.call("hub.chat", { taskId: uid, watch: true });
    const third = snap.messages.findLast(m => m.role === "user");
    assert.deepEqual([third.text, third.selection, third.files.map(f => [f.name, f.kind])], [`third edit ${run}`, `a passage ${run}`, [["notes.txt", "text"]]]);
    const gone = snap.messages.slice(snap.messages.findIndex(m => m.id === third.id)).map(m => m.id);
    assert.ok(gone.length >= 2, "the question and its answer");
    const png = await chrome(`return picture("image/png", 40, 30);`);
    const from = c.frames.length;
    const text = `edited ${run}`;
    assert.deepEqual(await c.call("hub.edit", { taskId: uid, id: third.id, text, images: [{ mimeType: "image/png", base64: png }] }), { taskId: uid });
    // At once: the note, then the edit in the question's place.
    const now = await c.call("hub.chat", { taskId: uid });
    assert.equal(now.busy, true);
    assert.ok(!now.messages.some(m => gone.includes(m.id)), "what the edit replaced is gone");
    const [note, edited] = now.messages.slice(-2);
    assert.deepEqual([note.role, note.text], ["note", NOTE]);
    assert.deepEqual([edited.role, edited.text, edited.source, edited.selection], ["user", text, "phone", `a passage ${run}`]);
    assert.deepEqual(
      edited.files.map(f => [f.name, f.kind, f.info ?? null]),
      [
        ["notes.txt", "text", third.files[0].info ?? null],
        ["photo.png", "image", `40${BY}30`],
      ]
    );
    assert.match(edited.files[1].thumb, /^data:image\/png;base64,/, "its thumbnail, as an attached image has");
    assert.notEqual(edited.id, third.id);
    await chrome(`await answered(A.tasks.get(arg.uid), "Echo: " + arg.text); return true;`, { uid, text });
    // The answer's last updates come throttled (the hub's UPDATE_MS): poll,
    // for at most 10 s, until the snapshot and its events make the chat as
    // hub.chat gives it, then compare them, so a failure shows the last
    // difference. hub.chat first: the events sent before its result are in
    // by the time it comes.
    const deadline = Date.now() + 10000;
    let final = await c.call("hub.chat", { taskId: uid });
    let events = chatEvents(c, from);
    while (!isDeepStrictEqual(applied(snap.messages, events), final.messages) && Date.now() < deadline) {
      await sleep(100);
      final = await c.call("hub.chat", { taskId: uid });
      events = chatEvents(c, from);
    }
    assert.deepEqual(applied(snap.messages, events), final.messages, "the snapshot and its events make the chat as it is now");
    const removed = events.filter(e => e.change === "remove").flatMap(e => e.ids);
    assert.deepEqual(
      gone.filter(id => !removed.includes(id)),
      [],
      `removed ${removed}`
    );
    const adds = events.filter(e => e.change === "add").map(e => e.message);
    assert.deepEqual(
      adds.slice(0, 2).map(m => [m.role, m.text]),
      [
        ["note", NOTE],
        ["user", text],
      ]
    );
    // The agent: the phone's rules, the passage, the file, then the image.
    const [sent] = promptFor(text);
    assert.ok(sent, "the edited question went");
    assert.ok(sent.text.includes(PHONE), "the phone's rules");
    assert.ok(sent.text.includes(`a passage ${run}`), "the passage");
    assert.deepEqual(sent.resources, ["attachment:notes.txt"]);
    // The image comes after a line naming it (issue #13), as the file's text does.
    assert.ok(sent.text.split("\n").includes("File: photo.png"), "the image's name");
    assert.deepEqual(
      sent.images.map(i => [i.mimeType, pngSize(i.bytes)]),
      [["image/png", { width: 40, height: 30 }]]
    );
    assert.match(final.messages.at(-1).text, /\| images=1$/);
    // The panel: from your phone.
    const rows = await chrome(`await S.until(() => questions().length === 3, 5000); return questions();`);
    assert.deepEqual(rows.at(-1), { text, src: "from your phone" });
  } finally {
    c.close();
    await cleanup(uid ? [uid] : []);
  }
});

test("hub.edit of a task's first question keeps the chat it carries, as the panel's Edit does; blank words with images ask the composer's default ('Explain this.'); a task whose zenius task had ended is asked back from zenius as the edit goes, as for the user's Enter", async () => {
  const c = await hub();
  let chat = null;
  let task = null;
  try {
    chat = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      const tab = await openTab(arg.url);
      const conv = await ask(tab, "OFFERWORK carry the room " + arg.run);
      await S.until(() => conv.workOffer, 5000);
      return conv.uid;
    `,
      { run, url: page("carry") }
    );
    ({ taskId: task } = await c.call("hub.continue", { chatId: chat }));
    await chrome(`const t = A.tasks.get(arg); await S.until(() => !t.busy && t.messages.at(-1)?.role === "assistant", 60000); return true;`, task);
    const [first] = await questionsOf(c, { taskId: task });
    assert.ok(first.carried, "the chat it carries");
    const text = `edited carry ${run}`;
    assert.deepEqual(await c.call("hub.edit", { taskId: task, id: first.id, text }), { taskId: task });
    const out = await chrome(
      `
      const t = A.tasks.get(arg.task);
      await S.until(() => !t.busy && t.messages.at(-1)?.role === "assistant", 60000);
      const first = t.messages.find(m => m.role === "user");
      return { text: first.text, source: first.source, carries: first.carried?.uid === arg.chat, questions: t.messages.filter(m => m.role === "user").length };
    `,
      { task, chat }
    );
    assert.deepEqual(out, { text, source: "phone", carries: true, questions: 1 });
    const [edited] = await questionsOf(c, { taskId: task });
    assert.deepEqual(edited.carried, first.carried, "hub.chat reads the same carried chat");
    const [sent] = promptFor(text);
    assert.ok(sent.text.includes(TAG) && sent.text.includes(PHONE), "the chat it carries, and the phone's rules");

    // Blank words with an image: the composer's default question. The
    // task's zenius task had ended: as the edit goes, it asks zenius for the
    // task back, as the user's Enter does (resumeFinishedTask, a stand-in
    // here, as in tests/ux/sidebar-handback.test.mjs).
    await chrome(
      `
      const t = A.tasks.get(arg);
      const svc = A.zenius();
      win.hubEditStandIn = { own: Object.hasOwn(svc, "resumeFinishedTask"), real: svc.resumeFinishedTask, calls: [] };
      svc.resumeFinishedTask = async (space, opts) => {
        win.hubEditStandIn.calls.push({ space, sidebar: opts?.sidebar ?? null });
        return null;
      };
      t.zen = { name: "Book the room", id: 2147480002 };
      return true;
    `,
      task
    );
    const png = await chrome(`return picture("image/png", 20, 20);`);
    assert.deepEqual(await c.call("hub.edit", { taskId: task, id: edited.id, text: "  ", images: [{ mimeType: "image/png", base64: png, name: "room.png" }] }), { taskId: task });
    const blank = await chrome(
      `
      const t = A.tasks.get(arg);
      await S.until(() => !t.busy && t.messages.at(-1)?.role === "assistant", 60000);
      const first = t.messages.find(m => m.role === "user");
      return { text: first.text, files: first.files.map(f => f.name), carries: !!first.carried, asked: win.hubEditStandIn.calls };
    `,
      task
    );
    assert.deepEqual(blank, { text: "Explain this.", files: ["room.png"], carries: true, asked: [{ space: 2147480002, sidebar: task }] });
  } finally {
    c.close();
    await chrome(
      `
      const svc = A.zenius();
      const kept = win.hubEditStandIn;
      if (kept) {
        if (kept.own) svc.resumeFinishedTask = kept.real;
        else delete svc.resumeFinishedTask;
        delete win.hubEditStandIn;
      }
      const t = arg && A.tasks.get(arg);
      if (t) t.zen = null;
      return true;
    `,
      task
    ).catch(() => {});
    await cleanup(task ? [task] : [], chat ? [chat] : []);
  }
});

test("hub.edit in a Chat: through its tab's window, the edited question goes with the page the tab shows then, marked from the phone, with no phone rules for Chat's agent", async () => {
  const c = await hub();
  let chat = null;
  try {
    chat = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      const tab = await openTab(arg.a);
      const conv = await ask(tab, "chat edit one " + arg.run);
      await go(tab, arg.b);
      return conv.uid;
    `,
      { run, a: page("edit-a"), b: page("edit-b") }
    );
    const [first] = await questionsOf(c, { chatId: chat });
    assert.equal(first.page.url, page("edit-a"));
    const text = `chat edited ${run}`;
    assert.deepEqual(await c.call("hub.edit", { chatId: chat, id: first.id, text }), { chatId: chat });
    const sent = await chrome(
      `
      const conv = A.liveChats.get(arg.chat);
      await answered(conv, "Echo: " + arg.text);
      await S.until(() => questions().length === 1, 5000);
      return { questions: conv.messages.filter(m => m.role === "user").map(m => [m.text, m.source, m.page?.url ?? null]), panel: questions() };
    `,
      { chat, text }
    );
    assert.deepEqual(sent.questions, [[text, "phone", page("edit-b")]]);
    assert.deepEqual(sent.panel, [{ text, src: "from your phone" }]);
    const [prompt] = promptFor(text);
    assert.ok(prompt.resources.includes(page("edit-b")), "the page the tab shows now");
    assert.ok(!prompt.text.includes(PHONE), "no phone rules for Chat's agent");
    const [edited] = await questionsOf(c, { chatId: chat });
    assert.deepEqual([edited.text, edited.source, edited.page.url], [text, "phone", page("edit-b")]);
  } finally {
    c.close();
    await cleanup([], chat ? [chat] : []);
  }
});

test("hub.edit's refusals leave the chat as it was: not_a_question (an answer, a note), busy (a turn runs: the edit never waits in the queue), archived, remote, tab_closed (a saved Chat), an id the chat doesn't have (ZEN_HUB_NOT_FOUND, data.messageId), and blank words with no passage, files or images (malformed)", async () => {
  const c = await hub();
  let uid = null;
  let chat = null;
  let remote = null;
  try {
    uid = await chrome(
      `
      await S.openPanel();
      const conv = await newTask("refuse one " + arg.run);
      await answered(conv, "Echo: refuse one");
      await failTurn(conv, "FAILLATER refuse " + arg.run);
      return conv.uid;
    `,
      { run }
    );
    const before1 = await c.call("hub.chat", { taskId: uid });
    const [question] = before1.messages.filter(m => m.role === "user");
    const answer = before1.messages.find(m => m.role === "assistant");
    const error = before1.messages.find(m => m.role === "error");
    assert.ok(error, "the failed turn's error line");
    for (const id of [answer.id, error.id]) {
      assert.deepEqual(await refusal(c.call("hub.edit", { taskId: uid, id, text: "x" })), cannot("not_a_question"));
    }
    const missing = Math.max(...before1.messages.map(m => m.id)) + 1000;
    assert.deepEqual(await refusal(c.call("hub.edit", { taskId: uid, id: missing, text: "x" })), { code: "ZEN_HUB_NOT_FOUND", data: { messageId: missing } });
    // Blank words for a question with no passage or files, and no images.
    for (const text of [undefined, "", "   "]) {
      const r = await refusal(c.call("hub.edit", { taskId: uid, id: question.id, ...(text === undefined ? {} : { text }) }));
      assert.deepEqual(r, { code: "ZEN_INVALID_ARGUMENT", data: null }, JSON.stringify(text));
    }
    // A turn runs.
    await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      g.submit(conv, { question: "HOLDTURN refuse " + arg.run, selection: "", attachments: [] }).catch(() => {});
      await S.until(() => conv.busy && conv.messages.at(-1)?.role === "assistant", 30000);
      return true;
    `,
      { uid, run }
    );
    const busy = await c.call("hub.chat", { taskId: uid });
    assert.deepEqual(await refusal(c.call("hub.edit", { taskId: uid, id: question.id, text: "while busy" })), cannot("busy"));
    // Archived (its Archive stops the turn).
    await chrome(`const conv = A.tasks.get(arg); A.archiveTask(conv); await S.until(() => !conv.busy, 30000); return true;`, uid);
    const archived = await c.call("hub.chat", { taskId: uid });
    assert.deepEqual(await refusal(c.call("hub.edit", { taskId: uid, id: question.id, text: "while archived" })), cannot("archived"));
    assert.deepEqual(await refusal(c.call("hub.editLoss", { taskId: uid, id: question.id })), cannot("archived"));
    // None of them changed the chat, the busy one's included.
    assert.deepEqual(
      busy.messages.map(m => m.id),
      archived.messages.filter(m => busy.messages.some(b => b.id === m.id)).map(m => m.id)
    );
    assert.ok(!JSON.stringify(archived.messages).includes("while "), "no refused words in the chat");

    // A remote task: its caller sends its messages.
    await chrome(`await S.openPanel(); return true;`);
    ({ taskId: remote } = await h.call("sidebar.start", { text: `remote edit ${run}`, source: { address: "desk/t9", label: "hub edit check" } }));
    await chrome(`const conv = await S.until(() => A.tasks.get(arg), 10000); await answered(conv, "Echo: remote edit"); return true;`, remote);
    const [remoteQuestion] = await questionsOf(c, { taskId: remote });
    assert.deepEqual(await refusal(c.call("hub.edit", { taskId: remote, id: remoteQuestion.id, text: "from the phone" })), cannot("remote"));
    assert.deepEqual(await refusal(c.call("hub.editLoss", { taskId: remote, id: remoteQuestion.id })), cannot("remote"));

    // A saved Chat no tab shows.
    chat = await chrome(
      `
      g.setMode("chat");
      const tab = await openTab(arg.url);
      const conv = await ask(tab, "saved chat edit " + arg.run);
      await A.saveChats();
      const uid = conv.uid;
      win.gBrowser.removeTab(tab, { animate: false });
      await S.until(() => !A.liveChats.has(uid), 5000);
      return uid;
    `,
      { run, url: page("saved") }
    );
    const [savedQuestion] = await questionsOf(c, { chatId: chat });
    assert.deepEqual(await refusal(c.call("hub.edit", { chatId: chat, id: savedQuestion.id, text: "no tab" })), cannot("tab_closed"));
    assert.deepEqual(await refusal(c.call("hub.editLoss", { chatId: chat, id: savedQuestion.id })), cannot("tab_closed"));
    // An unknown chatId, or a task's id as a chatId.
    for (const chatId of ["no-such-chat", uid]) {
      assert.deepEqual(await refusal(c.call("hub.edit", { chatId, id: 1, text: "x" })), { code: "ZEN_HUB_NOT_FOUND", data: { chatId } });
      assert.deepEqual(await refusal(c.call("hub.editLoss", { chatId, id: 1 })), { code: "ZEN_HUB_NOT_FOUND", data: { chatId } });
    }
  } finally {
    c.close();
    await cleanup([uid, remote].filter(Boolean));
    if (chat) {
      await chrome(`await A.purgeChats(saved => saved.uid === arg); return true;`, chat).catch(() => {});
    }
  }
});
