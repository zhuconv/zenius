// The hub's socket with the sidebar (PROTOCOL.md, "Hub"): a Work chat as the
// panel shows it and its changes as events, a reply from the phone, a
// picture of a task's page, and Stop for a task the sidebar drives, a remote
// one's included. tests/core/hub.test.mjs has the socket, the key file,
// hub.auth, the steps and Stop for a task the sidebar doesn't drive; this
// suite's Zen has the sidebar, with the mock's agents only
// (tests/fixtures/agent-sidebar), on loopback.
//
// The key file is this run's own: run.sh gives the Zen a scratch zenius
// home, and guardZeniusHome refuses any other.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { after, before, test } from "node:test";
import { IMAGE_BYTES } from "../fixtures/look-page.mjs";
import { hubConnect, hubReady } from "../lib/hub-client.mjs";
import { guardZeniusHome } from "../lib/scratch-home.mjs";
import { setup } from "./lib.mjs";

const FIX = new URL("../fixtures/agent-sidebar/", import.meta.url).pathname;
const SCENE = readFileSync(join(FIX, "scene.js"), "utf8");
const PREF = "uc.agent-sidebar.config";
const PREF_UNKNOWN = "zenius.agentSidebar.allowUnknownAgents";
const HUB = "chrome://userscripts/content/zenius/modules/hub.sys.mjs";
const ZHOME = guardZeniusHome(process.env, "tests/ux/hub.test.mjs");
const KEY_FILE = join(ZHOME, "hub", "key");
const PHONE = "The user sent this message from their phone";
const run = Date.now().toString(36).slice(-5);

let h;
let server;
let dir;
let socket;
let key;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const www = () => `http://127.0.0.1:${server.address().port}`;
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
  /** A Work chat on the mock with its first question, as '+ New task' starts one. */
  const newChat = async text => A.tasks.get(await startWorkChat(win, { text, source: "new" }));
  /** Until the chat's turn is over and its last message is an answer that starts with \`start\`. */
  const answered = (conv, start = "") => S.until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant" && conv.messages.at(-1).text.startsWith(start), 60000);
  /** The panel's questions: their words and their source line. */
  const questions = () => [...S.panelDoc().querySelectorAll(".msg.user")].map(el => ({ text: el.querySelector(".text")?.textContent ?? null, src: el.querySelector(".src")?.textContent ?? null }));
`;

/** The prompts the mock's default agent got (its log), each as its text blocks joined. */
function prompts() {
  let lines = [];
  try {
    lines = readFileSync(join(dir, "logs", "mock.log"), "utf8").split("\n").filter(Boolean);
  } catch {}
  return lines
    .map(line => JSON.parse(line))
    .filter(m => m.method === "session/prompt")
    .map(m => m.params.prompt.filter(b => b.type === "text").map(b => b.text).join("\n"));
}

/** The prompt whose question (its text's last line) is `question`. */
const promptFor = question => prompts().filter(text => text.trim().split("\n").at(-1) === question);

/** The hub.chat events in `c`'s frames from `from` on, each with when it came. */
function chatEvents(c, from = 0) {
  const events = [];
  for (let i = from; i < c.frames.length; i++) {
    if (c.frames[i].event === "hub.chat") {
      events.push({ ...c.frames[i].params, at: c.times[i] });
    }
  }
  return events;
}

/** A client's copy of the chat: `messages` with `events` applied, as PROTOCOL "Hub" says a client applies them. */
function applied(messages, events) {
  let list = messages.map(m => ({ ...m }));
  for (const e of events) {
    if (e.change === "add") {
      list.push(e.message);
    } else if (e.change === "update") {
      const id = e.message?.id ?? e.id;
      const i = list.findIndex(m => m.id === id);
      assert.ok(i >= 0, `an update of a message the client doesn't have: ${JSON.stringify(e)}`);
      list[i] = e.message ?? { ...list[i], text: list[i].text + e.append };
    } else if (e.change === "remove") {
      list = list.filter(m => !e.ids.includes(m.id));
    }
  }
  return list;
}

/** A JPEG's own width and height, from its frame header. */
function jpegSize(bytes) {
  for (let i = 2; i + 9 < bytes.length; ) {
    if (bytes[i] !== 0xff) {
      return null;
    }
    const marker = bytes[i + 1];
    const length = bytes.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5) };
    }
    i += 2 + length;
  }
  return null;
}

before(async () => {
  h = await setup();
  // The mock's pages, on an ephemeral loopback port.
  const root = join(FIX, "www");
  const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml" };
  server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
    try {
      const body = await readFile(join(root, path === "/" ? "article.html" : path));
      res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" }).end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  dir = mkdtempSync(join(tmpdir(), "zen-ux-hub-"));
  const config = join(dir, "config.json");
  execFileSync(process.execPath, [join(FIX, "config.mjs"), "--instance", process.env.ZENIUS_INSTANCE, "--out", config, "--www", www(), "--logs", join(dir, "logs")]);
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

/** Remove the sidebar's tasks `uids` (the zenius tasks they started end with them), and end the zenius tasks `spaces`. */
async function cleanup(uids, spaces = []) {
  await chrome(
    `
    for (const uid of arg.uids) {
      const conv = uid && A.tasks.get(uid);
      if (conv) {
        A.cancel(conv);
        A.removeTask(conv);
      }
    }
    g.setMode("chat");
    return true;
  `,
    { uids }
  ).catch(() => {});
  // The tasks end leaving nothing in the Agents Space, which goes only once
  // it's empty. One that hub.stop ended keeps its tabs for the user: they go
  // here, as close() takes a created task's (tests/ux/lib.mjs).
  for (const space of spaces) {
    await h.call("spaces.finish", { space, keep: [] }).catch(() => {});
    await h
      .chrome(`
        const rec = ctx.spaces.peek(${Number(space)});
        if (rec && !rec.gone && rec.kind === "task") {
          for (const t of ctx.service.pages.tabsOf(rec)) if (t !== gBrowser.selectedTab) gBrowser.removeTab(t, { animate: false });
        }
        return true;
      `)
      .catch(() => {});
  }
}

test("hub.chat: a Work chat as the panel shows it, in the tasks file's form with ids of the hub's own and none of the sidebar's bookkeeping; another agent's task has no chat (ZEN_HUB_NOT_A_CHAT); an unknown id, or a Space of the user's own, is ZEN_HUB_NOT_FOUND", async () => {
  const ext = await h.createSpace({ name: `UI hub external ${run}` });
  const own = await h.userSpace(`UI hub own ${run}`);
  const c = await hub();
  let uid = null;
  try {
    const out = await chrome(
      `
      await S.openPanel();
      const conv = await newChat("THINKSTEPS one " + arg.run);
      await answered(conv, "Here's what I found.");
      // The task the core's spaces.create made, as All tasks lists it.
      await S.until(() => A.externalTasks()?.get("ext-" + arg.ext), 10000);
      return {
        uid: conv.uid,
        title: AS.taskName(conv),
        state: { ...conv.task },
        saved: conv.messages.filter(m => !m.hidden).map(m => AS.serializeMessage(m)).filter(Boolean),
      };
    `,
      { run, ext: ext.id }
    );
    uid = out.uid;
    const { messages, ...chat } = await c.call("hub.chat", { taskId: uid });
    assert.deepEqual(chat, { taskId: uid, spaces: [], title: out.title, state: out.state, busy: false, queued: 0, archived: false, pinned: false, pinnedAt: null });
    const ids = messages.map(m => m.id);
    assert.ok(ids.every(id => Number.isSafeInteger(id) && id > 0) && new Set(ids).size === ids.length, `ids: ${ids}`);
    for (const m of messages) {
      for (const field of ["after", "session", "messageId", "rawTitle", "detail"]) {
        assert.equal(field in m, false, `${m.role} has ${field}`);
      }
    }
    // Once the turn is over, what the tasks file keeps, less the sidebar's
    // bookkeeping; a step's call id gives way to the hub's.
    const bare = ({ id, after, session, messageId, rawTitle, detail, ...m }) => m;
    assert.deepEqual(messages.map(bare), out.saved.map(bare));
    assert.deepEqual(
      messages.filter(m => m.role !== "tool").map(m => m.role),
      ["user", "thought", "assistant"]
    );
    assert.equal(messages[0].text, `THINKSTEPS one ${run}`);
    // Again, the same ids.
    assert.deepEqual(
      (await c.call("hub.chat", { taskId: uid })).messages.map(m => m.id),
      ids
    );

    const extId = `ext-${ext.id}`;
    assert.deepEqual(await refusal(c.call("hub.chat", { taskId: extId })), { code: "ZEN_HUB_NOT_A_CHAT", data: { taskId: extId } });
    assert.deepEqual(await refusal(c.call("hub.chat", { space: ext.id })), { code: "ZEN_HUB_NOT_A_CHAT", data: { space: ext.id } });
    assert.deepEqual(await refusal(c.call("hub.reply", { taskId: extId, text: "hi" })), { code: "ZEN_HUB_NOT_A_CHAT", data: { taskId: extId } });
    assert.deepEqual(await refusal(c.call("hub.chat", { taskId: "no-such-task" })), { code: "ZEN_HUB_NOT_FOUND", data: { taskId: "no-such-task" } });
    assert.deepEqual(await refusal(c.call("hub.reply", { taskId: "no-such-task", text: "hi" })), { code: "ZEN_HUB_NOT_FOUND", data: { taskId: "no-such-task" } });
    // The methods that act on a chat's message or on a task's menu name a task the same way.
    for (const [method, params] of [
      ["hub.editLoss", { id: 1 }],
      ["hub.edit", { id: 1, text: "hi" }],
      ["hub.answer", { id: 1, answers: null }],
      ["hub.permission", { id: 1, optionId: "allow" }],
      ["hub.rename", { name: "x" }],
      ["hub.pin", { pinned: true }],
      ["hub.archive", { archived: true }],
    ]) {
      assert.deepEqual(await refusal(c.call(method, { taskId: extId, ...params })), { code: "ZEN_HUB_NOT_A_CHAT", data: { taskId: extId } }, method);
      assert.deepEqual(await refusal(c.call(method, { taskId: "no-such-task", ...params })), { code: "ZEN_HUB_NOT_FOUND", data: { taskId: "no-such-task" } }, method);
    }
    for (const method of ["hub.chat", "hub.peek", "hub.stop", "hub.steps"]) {
      assert.deepEqual(await refusal(c.call(method, { space: own })), { code: "ZEN_HUB_NOT_FOUND", data: { space: own } }, method);
      assert.deepEqual(await refusal(c.call(method, { space: 987654 })), { code: "ZEN_HUB_NOT_FOUND", data: { space: 987654 } }, method);
    }
  } finally {
    c.close();
    await cleanup([uid]);
  }
});

test("hub.chat with watch, and hub.reply: the phone's message goes at once when the agent is idle and waits for the turn's end when it works; the chat's changes come as events, an answer's words as appends at most every 150 ms, and applied to the snapshot they give the chat as hub.chat has it; the panel says 'from your phone', after a restore too, and the agent hears the phone's rules; an edit's remove drops what it replaced", async () => {
  const c = await hub();
  let uid = null;
  let restored = null;
  try {
    uid = await chrome(
      `
      await S.openPanel();
      const conv = await newChat("first " + arg.run);
      await answered(conv, "Echo: first");
      return conv.uid;
    `,
      { run }
    );
    const snap = await c.call("hub.chat", { taskId: uid, watch: true });
    const from = c.frames.length;
    const second = `SLOW second ${run}`;
    const third = `third ${run}`;
    assert.deepEqual(await c.call("hub.reply", { taskId: uid, text: second }), { taskId: uid, queued: false });
    // The answer streams: then the phone's next message waits.
    await c.next((f, i) => i >= from && f.event === "hub.chat" && f.params.change === "update" && typeof f.params.append === "string", 20000);
    const live = await c.call("hub.chat", { taskId: uid });
    assert.deepEqual(await c.call("hub.reply", { taskId: uid, text: third }), { taskId: uid, queued: true });
    await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      await answered(conv, "Echo: " + arg.third);
      return true;
    `,
      { uid, third }
    );
    // An update is due at most 150 ms after the last change.
    await sleep(500);
    const events = chatEvents(c, from);
    const now = await c.call("hub.chat", { taskId: uid });
    assert.deepEqual(applied(snap.messages, events), now.messages, "the snapshot and its events make the chat as it is now");

    // An answer still streaming says so, where the tasks file would have it stopped.
    assert.equal(live.busy, true);
    assert.equal(live.messages.at(-1).role, "assistant");
    assert.equal(live.messages.at(-1).state, "streaming");
    // Its words, as appends: at most one update per 150 ms over the stream,
    // plus the last. Each state event meanwhile may send one sooner (the
    // updates due go before it), and one more is for a loaded machine's
    // delivery, which can bunch frames: so counted, not timed apart.
    const answer = now.messages.find(m => m.role === "assistant" && m.text.startsWith("word0 "));
    assert.ok(answer, JSON.stringify(now.messages.map(m => [m.role, m.text?.slice(0, 40)])));
    assert.equal(answer.text, `${Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ")} `);
    assert.equal(answer.state, "done");
    const added = events.find(e => e.change === "add" && e.message.id === answer.id);
    const updates = events.filter(e => e.change === "update" && (e.message?.id ?? e.id) === answer.id);
    const appends = updates.filter(e => typeof e.append === "string");
    assert.ok(added && appends.length >= 10, `${appends.length} appends for 60 words`);
    const first = events.indexOf(added);
    const last = events.indexOf(updates.at(-1));
    const span = updates.at(-1).at - added.at;
    const statesMeanwhile = events.slice(first, last).filter(e => e.change === "state").length;
    const most = Math.floor(span / 150) + 1 + statesMeanwhile + 1;
    assert.ok(updates.length <= most, `${updates.length} updates over ${span} ms, at most ${most}`);
    // A turn's end comes after its answer's last words: at the state event
    // that says the turn ended, the client's copy has the whole answer.
    const ended = events.findIndex((e, i) => i > first && e.change === "state" && !e.busy);
    assert.ok(ended >= 0, "the turn's end");
    const atEnd = applied(snap.messages, events.slice(0, ended)).find(m => m.id === answer.id);
    assert.deepEqual([atEnd?.text, atEnd?.state], [answer.text, "done"]);
    // The turn's state: busy, the phone's message queued, then neither.
    const states = events.filter(e => e.change === "state").map(e => [e.busy, e.queued]);
    assert.deepEqual(states.at(-1), [false, 0]);
    assert.ok(
      states.some(([busy, queued]) => busy && queued === 1),
      JSON.stringify(states)
    );
    for (const e of events.filter(e => e.change === "state")) {
      assert.deepEqual(Object.keys(e).sort(), ["archived", "at", "busy", "change", "pinned", "pinnedAt", "queued", "spaces", "state", "taskId", "title"]);
    }
    // The phone's messages, the user's own words, from the phone; the first isn't.
    assert.deepEqual(
      now.messages.filter(m => m.role === "user").map(m => [m.text, m.source]),
      [
        [`first ${run}`, "new"],
        [second, "phone"],
        [third, "phone"],
      ]
    );
    for (const question of [second, third]) {
      assert.equal(promptFor(question).length, 1, question);
      assert.ok(promptFor(question)[0].includes(PHONE), `the phone's rules before ${question}`);
    }
    assert.ok(!promptFor(`first ${run}`)[0].includes(PHONE), "no phone rules for a question typed here");

    // The panel, and a restore from the tasks file.
    const shown = await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      g.showTask(conv);
      await S.until(() => questions().length === 3, 5000);
      const res = { live: questions() };
      await A.saveTasks();
      const saved = (await IOUtils.readJSON(A.tasksPath())).tasks.find(t => t.uid === conv.uid);
      res.file = saved.messages.filter(m => m.role === "user").map(m => m.source);
      const back = A.restoreTask(JSON.parse(JSON.stringify({ ...saved, uid: "restored-" + conv.uid, zen: null })));
      A.tasks.set(back.uid, back);
      g.showTask(back);
      await S.until(() => g.currentTask === back && questions().length === 3, 5000);
      res.restored = questions();
      res.uid = back.uid;
      g.showTask(conv);
      return res;
    `,
      { uid }
    );
    restored = shown.uid;
    const rows = [
      { text: `first ${run}`, src: null },
      { text: second, src: "from your phone" },
      { text: third, src: "from your phone" },
    ];
    assert.deepEqual(shown.live, rows);
    assert.deepEqual(shown.file, ["new", "phone", "phone"]);
    assert.deepEqual(shown.restored, rows);

    // The user edits the phone's last message: what it replaced goes.
    const dropped = now.messages.slice(now.messages.findIndex(m => m.role === "user" && m.text === third)).map(m => m.id);
    const mark = c.frames.length;
    await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      g.submit(conv, { question: "edited " + arg.run, selection: "", attachments: [], replace: conv.messages.filter(m => m.role === "user").at(-1) }).catch(() => {});
      await answered(conv, "Echo: edited " + arg.run);
      return true;
    `,
      { uid, run }
    );
    await sleep(500);
    const edits = chatEvents(c, mark);
    const removed = edits.filter(e => e.change === "remove").flatMap(e => e.ids);
    assert.deepEqual(
      dropped.filter(id => !removed.includes(id)),
      [],
      `removed ${removed}`
    );
    const final = await c.call("hub.chat", { taskId: uid });
    assert.deepEqual(applied(now.messages, edits), final.messages);
    const edited = final.messages.filter(m => m.role === "user").at(-1);
    assert.deepEqual([edited.text, edited.source], [`edited ${run}`, null], "an edit is the user's own words, here");
  } finally {
    c.close();
    await cleanup([uid, restored]);
  }
});

test("a watched chat's state event carries its title and whether it's archived: a Rename, an archive and an unarchive each send one; the chat's removal ends its watch with a last state event with removed: true, and no remove for its messages", async () => {
  const c = await hub();
  let uid = null;
  const watching = () => h.chrome(`return ChromeUtils.importESModule(${JSON.stringify(HUB)}).Hub.watches.chats;`);
  /** The next state event from frame `mark` on that `match` takes. */
  const stateFrom = (mark, match) => c.next((f, i) => i >= mark && f.event === "hub.chat" && f.params.change === "state" && match(f.params), 10000);
  try {
    uid = await chrome(
      `
      await S.openPanel();
      const conv = await newChat("watched " + arg.run);
      await answered(conv, "Echo: watched");
      return conv.uid;
    `,
      { run }
    );
    const snap = await c.call("hub.chat", { taskId: uid, watch: true });
    assert.equal(snap.archived, false);
    const start = await watching();
    const name = `Renamed ${run}`;
    let mark = c.frames.length;
    await chrome(`A.renameTask(A.tasks.get(arg.uid), arg.name); return true;`, { uid, name });
    const renamed = await stateFrom(mark, p => p.title === name);
    assert.equal(renamed.params.archived, false);
    mark = c.frames.length;
    await chrome(`A.archiveTask(A.tasks.get(arg.uid)); return true;`, { uid });
    const archived = await stateFrom(mark, p => p.archived === true);
    assert.equal(archived.params.title, name);
    assert.equal((await c.call("hub.chat", { taskId: uid })).archived, true);
    mark = c.frames.length;
    await chrome(`A.unarchiveTask(A.tasks.get(arg.uid)); return true;`, { uid });
    await stateFrom(mark, p => p.archived === false);
    // Removed: one last state event says so, and the watch ends with it.
    mark = c.frames.length;
    await chrome(`A.removeTask(A.tasks.get(arg.uid)); return true;`, { uid });
    const removed = await stateFrom(mark, p => p.removed === true);
    assert.equal(removed.params.taskId, uid);
    await sleep(300);
    const after = c.frames.slice(mark).filter(f => f.event === "hub.chat");
    assert.deepEqual(after.filter(f => f.params.change === "remove"), [], "no remove for a removed chat's messages");
    assert.equal(after.at(-1).params.removed, true, "the removal's state event is the last");
    assert.equal(await watching(), start - 1, "the watch ended with the chat");
    assert.deepEqual(await c.call("hub.unwatch", { taskId: uid }), { ok: false });
    await assert.rejects(c.call("hub.chat", { taskId: uid }), e => e.code === "ZEN_HUB_NOT_FOUND");
    uid = null;
  } finally {
    c.close();
    await cleanup([uid]);
  }
});

test("hub.chat gives what the tasks file doesn't keep: a thought still open has ms null, then its time once it closes (one kept: the sidebar drops a thought under a second long)", async () => {
  const c = await hub();
  let uid = null;
  try {
    const out = await chrome(
      `
      await S.openPanel();
      const conv = await newChat("THINKSTOP " + arg.run);
      await S.until(() => conv.busy && conv.messages.some(m => m.role === "thought" && m.text.trim()), 30000);
      return { uid: conv.uid, file: AS.serializeMessage(conv.messages.find(m => m.role === "thought")).ms };
    `,
      { run }
    );
    uid = out.uid;
    const open = (await c.call("hub.chat", { taskId: uid })).messages.find(m => m.role === "thought");
    assert.equal(typeof out.file, "number", "the tasks file keeps its time so far");
    assert.equal(open.ms, null);
    assert.ok(open.text.includes("Reading the paper"), open.text);
    await sleep(1200);
    await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      A.cancel(conv);
      await S.until(() => !conv.busy, 30000);
      return true;
    `,
      { uid }
    );
    const closed = (await c.call("hub.chat", { taskId: uid })).messages.find(m => m.role === "thought");
    assert.equal(closed.id, open.id);
    assert.ok(Number.isFinite(closed.ms) && closed.ms >= 0, `ms ${closed.ms}`);
  } finally {
    c.close();
    await cleanup([uid]);
  }
});

test("hub.reply while the agent works: it waits for the turn's end, as the composer's Enter waits; at most 5 of the phone's wait (ZEN_HUB_LIMIT), the user's own still queue, and Stop puts them all back in the box; an archived task is refused", async () => {
  const c = await hub();
  let uid = null;
  try {
    uid = await chrome(
      `
      await S.openPanel();
      const conv = await newChat("HOLDTURN " + arg.run);
      await S.until(() => conv.busy && conv.messages.some(m => m.role === "assistant" && m.text), 30000);
      return conv.uid;
    `,
      { run }
    );
    const texts = [1, 2, 3, 4, 5].map(i => `queued ${i} ${run}`);
    for (const text of texts) {
      assert.deepEqual(await c.call("hub.reply", { taskId: uid, text }), { taskId: uid, queued: true });
    }
    assert.deepEqual(await refusal(c.call("hub.reply", { taskId: uid, text: `sixth ${run}` })), {
      code: "ZEN_HUB_LIMIT",
      data: { limit: "queued", max: 5 },
    });
    const chat = await c.call("hub.chat", { taskId: uid });
    assert.deepEqual([chat.busy, chat.queued], [true, 5]);
    const out = await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      // The user's own Enter queues still.
      A.enqueue(conv, { question: "mine " + arg.run });
      const queue = conv.queue.map(item => [item.question, item.source]);
      const back = A.cancel(conv).length;
      await S.until(() => !conv.busy, 30000);
      return { queue, back, draft: conv.draft?.text ?? null, left: conv.queue.length };
    `,
      { uid, run }
    );
    assert.deepEqual(out.queue, [...texts.map(text => [text, "phone"]), [`mine ${run}`, null]]);
    assert.deepEqual([out.back, out.left], [6, 0]);
    assert.equal(out.draft, [...texts, `mine ${run}`].join("\n\n"));
    assert.equal(promptFor(texts[0]).length, 0, "nothing that waited went out after the Stop");
    await chrome(`A.archiveTask(A.tasks.get(arg.uid)); return true;`, { uid });
    assert.deepEqual(await refusal(c.call("hub.reply", { taskId: uid, text: `late ${run}` })), { code: "ZEN_INVALID_ARGUMENT", data: { reason: "archived" } });
    // Its chat still reads.
    assert.equal((await c.call("hub.chat", { taskId: uid })).taskId, uid);
  } finally {
    c.close();
    await cleanup([uid]);
  }
});

test("a queued message the user takes back into the box at the computer (its row's Edit) leaves the queue the phone sees: a watch hears one fewer wait, hub.chat and hub.list say so, and the phone's place is free again; sent again from the box, it's the user's own message there, not one from the phone", async () => {
  const c = await hub();
  let uid = null;
  try {
    uid = await chrome(
      `
      await S.openPanel();
      const conv = await newChat("HOLDTURN edit " + arg.run);
      await S.until(() => conv.busy && conv.messages.some(m => m.role === "assistant" && m.text), 30000);
      return conv.uid;
    `,
      { run }
    );
    const texts = [1, 2, 3, 4, 5].map(i => `waits ${i} ${run}`);
    for (const text of texts) {
      assert.deepEqual(await c.call("hub.reply", { taskId: uid, text }), { taskId: uid, queued: true });
    }
    const before = await c.call("hub.chat", { taskId: uid, watch: true });
    assert.deepEqual([before.busy, before.queued], [true, 5]);
    const from = c.frames.length;
    const edited = await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      const doc = S.panelDoc();
      const rows = () => [...doc.querySelectorAll("#queue-list li")].map(li => li.querySelector(".text").textContent);
      await S.until(() => rows().length === 5, 5000);
      doc.querySelectorAll("#queue-list li")[1].querySelector(".edit").click();
      return { rows: rows(), box: doc.getElementById("input").value };
    `,
      { uid }
    );
    const [first, second, ...rest] = texts;
    assert.deepEqual(edited, { rows: [first, ...rest], box: second });
    const heard = await c.next((f, i) => i >= from && f.event === "hub.chat" && f.params.change === "state", 5000);
    assert.deepEqual([heard.params.busy, heard.params.queued], [true, 4]);
    const chat = await c.call("hub.chat", { taskId: uid });
    const row = (await c.call("hub.list", {})).conversations.find(r => r.id === uid);
    assert.deepEqual([chat.queued, row.queued], [4, 4]);
    assert.deepEqual(chat.messages.map(m => m.text), before.messages.map(m => m.text), "the message isn't in the chat");
    assert.deepEqual(await c.call("hub.reply", { taskId: uid, text: `sixth ${run}` }), { taskId: uid, queued: true });
    const again = await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      const input = S.panelDoc().getElementById("input");
      input.dispatchEvent(new (input.ownerDocument.defaultView.KeyboardEvent)("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await S.until(() => conv.queue.length === 6, 5000);
      return conv.queue.map(item => [item.question, item.source]);
    `,
      { uid }
    );
    assert.deepEqual(again, [...[first, ...rest, `sixth ${run}`].map(text => [text, "phone"]), [second, null]]);
    assert.equal(promptFor(second).length, 0, "it never went to the agent meanwhile");
  } finally {
    c.close();
    await cleanup([uid]);
  }
});

test("hub.peek: a JPEG of the task's own page (never another task's) at the width asked, its address without query or fragment and its title; calls meanwhile share one paint, and a picture under a second old at that width goes again; none while the user holds the task, it is paused or has ended, or its front tab is one the user opened (ZEN_HUB_NO_PICTURE)", async () => {
  const task = await h.createSpace({ name: `UI hub peek ${run}` });
  await h.call("page.goto", { space: task.id, page: "p1", url: `${www()}/flights.html?token=SECRET#part` });
  const c = await hub();
  const space = task.id;
  const peek = (width, conn = c) => conn.call("hub.peek", width ? { space, width } : { space });
  try {
    const p = await peek();
    assert.deepEqual(Object.keys(p).sort(), ["at", "base64", "height", "mimeType", "title", "url", "width"]);
    assert.equal(p.mimeType, "image/jpeg");
    const bytes = Buffer.from(p.base64, "base64");
    assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
    assert.equal(p.width, 480);
    assert.ok(p.height >= 1 && p.height <= 1024, `height ${p.height}`);
    assert.deepEqual(jpegSize(bytes), { width: p.width, height: p.height });
    assert.equal(p.url, `${www()}/flights.html`);
    assert.equal(p.title, "SkyFare – Search flights");
    assert.ok(Math.abs(Date.now() - p.at) < 10000);
    // At another width: painted again. Two calls at once share it, and a
    // third within the second gets it again.
    const [a, b] = await Promise.all([peek(320), peek(320)]);
    assert.equal(a.width, 320);
    assert.ok(a.at >= p.at);
    assert.deepEqual(b, a);
    assert.deepEqual(await peek(320), a);
    await sleep(1100);
    const later = await peek(320);
    assert.ok(later.at > a.at, "painted again after a second");
    // Another task shares the Agents Space: each task's picture is its own
    // page, never the other's.
    const other = await h.createSpace({ name: `UI hub peek other ${run}` });
    await h.call("page.goto", { space: other.id, page: "p1", url: `${www()}/article.html` });
    const theirs = await c.call("hub.peek", { space: other.id, width: 320 });
    assert.equal(theirs.url, `${www()}/article.html`);
    assert.notEqual(theirs.base64, later.base64);
    assert.equal((await peek(320)).url, `${www()}/flights.html`);
    await h.call("spaces.finish", { space: other.id, keep: [] });

    const rec = `ctx.spaces.peek(${space})`;
    const until = `const until = async fn => { for (const end = Date.now() + 10000; !fn(); ) { if (Date.now() > end) throw new Error("timed out: " + fn); await new Promise(r => win.setTimeout(r, 50)); } };`;
    const held = { code: "ZEN_HUB_NO_PICTURE", data: { reason: "held" } };
    // The user holds it (a hand-off): not even the picture painted a moment ago.
    await h.chrome(`ctx.spaces.setOwnership(${rec}, "agentDelegatedToUser", { source: "agent" }); return true;`);
    assert.deepEqual(await refusal(peek(320)), held);
    assert.deepEqual(await refusal(peek(400)), held);
    await h.chrome(`
      ${until}
      ctx.spaces.setOwnership(${rec}, "agent", { source: "user" });
      const { tab } = ctx.resolvePage({ space: ${space}, page: "p1" });
      await until(() => !tab.hasAttribute("busy"));
      return true;
    `);
    assert.equal((await peek(400)).width, 400);
    // Paused (a takeover prompt is open on it).
    await h.chrome(`ctx.spaces.setPaused(${rec}, true); return true;`);
    assert.deepEqual(await refusal(peek(400)), held);
    await h.chrome(`ctx.spaces.setPaused(${rec}, false); return true;`);
    // A tab the user opens from the task's page while they hold it joins
    // the task as theirs (while the agent has it, a tab its page opens is
    // the agent's). The agent has the task again, and the user picks that
    // tab: as the task's front tab, it is never painted.
    const joined = await h.chrome(
      `
      ${until}
      const r = ${rec};
      const { tab: agentTab } = ctx.resolvePage({ space: ${space}, page: "p1" });
      const pages = ctx.service.pages;
      ctx.spaces.setOwnership(r, "agentDelegatedToUser", { source: "user" });
      const tab = win.gBrowser.addTab(arg, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), openerBrowser: agentTab.linkedBrowser, inBackground: true });
      // The front tab goes by the tab's sync id, which Zen gives it a moment after it opens.
      await until(() => pages.tabsOf(r).includes(tab) && tab.id);
      ctx.spaces.setOwnership(r, "agent", { source: "user" });
      await until(() => !agentTab.hasAttribute("busy"));
      pages.noteFront(tab);
      return { page: !!pages.forTab(tab), front: pages.frontTab(r) === tab };
    `,
      `${www()}/article.html?mine`
    );
    assert.deepEqual(joined, { page: false, front: true }, "the user's tab is the task's front tab");
    assert.deepEqual(await refusal(peek(360)), { code: "ZEN_HUB_NO_PICTURE", data: { reason: "no_page" } });
    await h.chrome(`
      const { tab: agentTab } = ctx.resolvePage({ space: ${space}, page: "p1" });
      ctx.service.pages.noteFront(agentTab);
      for (const tab of ctx.service.pages.tabsOf(${rec})) if (tab !== agentTab) win.gBrowser.removeTab(tab, { animate: false });
      return true;
    `);
    assert.equal((await peek(360)).url, `${www()}/flights.html`);
    // Ended: its pages are the user's.
    await h.call("spaces.finish", { space, keep: [] });
    assert.deepEqual(await refusal(peek(360)), { code: "ZEN_HUB_NO_PICTURE", data: { reason: "ended" } });
    assert.deepEqual(await refusal(peek()), { code: "ZEN_HUB_NO_PICTURE", data: { reason: "ended" } });
    assert.deepEqual(await c.call("hub.stop", { space }), { space, stopped: false });
  } finally {
    c.close();
    await h.call("spaces.finish", { space, keep: [] }).catch(() => {});
  }
});

test("hub.stop of a task the sidebar drives is the panel's Stop: its turn ends, the step it held stops, and the watch hears it; hub.chat and hub.peek find the chat and the page by the task's space; again, stopped is false", async () => {
  const c = await hub();
  let uid = null;
  let space = null;
  try {
    ({ uid, space } = await chrome(`
      await S.openPanel();
      // The flights scene holds its last click until the Stop.
      const conv = await newChat("SCENARIO:flights");
      await S.until(() => conv.busy && A.zenRecord(conv) && conv.messages.some(m => m.role === "tool" && m.zen === "click" && m.status === "in_progress"), 60000);
      return { uid: conv.uid, space: A.zenRecord(conv).id };
    `));
    const chat = await c.call("hub.chat", { space, watch: true });
    assert.equal(chat.taskId, uid);
    assert.deepEqual(chat.spaces, [space]);
    assert.equal(chat.busy, true);
    assert.equal(chat.messages.at(-1).role, "tool");
    assert.equal(chat.messages.at(-1).status, "in_progress", "a step still running says so");
    const p = await c.call("hub.peek", { space });
    assert.equal(p.url, `${www()}/flights.html`);
    const { steps } = await c.call("hub.steps", { space });
    assert.ok(steps.length >= 3, JSON.stringify(steps));
    assert.ok(!JSON.stringify(steps).includes("SECRET"), "the steps show the page's origin alone");
    const from = c.frames.length;
    assert.deepEqual(await c.call("hub.stop", { space }), { space, stopped: true });
    const out = await chrome(
      `
      const conv = A.tasks.get(arg);
      await S.until(() => !conv.busy, 30000);
      const held = conv.messages.find(m => m.role === "tool" && m.zen === "click");
      return { stopped: conv.stopped, held: held.status, cut: !!held.cut };
    `,
      uid
    );
    assert.deepEqual(out, { stopped: true, held: "failed", cut: true });
    await c.next((f, i) => i >= from && f.event === "hub.chat" && f.params.change === "state" && f.params.busy === false, 10000);
    assert.deepEqual(await c.call("hub.stop", { space }), { space, stopped: false });
  } finally {
    c.close();
    await cleanup([uid], space === null ? [] : [space]);
  }
});

test("the agent's looks at its page reach the phone as steps alone: no frame has a look's image, as claude-agent-acp or as codex-acp sends it", async () => {
  const c = await hub();
  const uids = [];
  const spaces = [];
  try {
    for (const [scenario, more] of [
      ["look", []],
      ["look-codex", ["Look at the page"]],
    ]) {
      const from = c.frames.length;
      const uid = await chrome(`await S.openPanel(); return (await newChat("SCENARIO:" + arg)).uid;`, scenario);
      uids.push(uid);
      await c.call("hub.chat", { taskId: uid, watch: true });
      const space = await chrome(`const conv = A.tasks.get(arg); await answered(conv, "The search form"); return A.zenRecord(conv).id;`, uid);
      spaces.push(space);
      await c.next((f, i) => i >= from && f.event === "hub.chat" && f.params.taskId === uid && f.params.change === "state" && f.params.busy === false, 10000);
      const looks = ["Look at the page", 'Look at "Search"', "Look at part of the page", "Look at the whole page", ...more];
      const { messages } = await c.call("hub.chat", { taskId: uid });
      assert.deepEqual(messages.filter(m => m.role === "tool").map(m => [m.step, m.status]), [`Open ${new URL(www()).host}/flights.html`, ...looks].map(step => [step, "completed"]));
      const { steps } = await c.call("hub.steps", { space });
      // The runtime's own lines, which name an element as the page does.
      assert.deepEqual(steps.filter(s => s.method === "page.look").map(s => [s.text, s.outcome]), looks.map(text => [text, "ok"]));
      const frames = c.frames.slice(from);
      assert.ok(frames.length > looks.length, "its changes came as events");
      assert.deepEqual(frames.filter(f => IMAGE_BYTES.test(JSON.stringify(f))), []);
      await c.call("hub.unwatch", { taskId: uid });
    }
  } finally {
    c.close();
    await cleanup(uids, spaces);
  }
});

test("hub.stop of a remote task ends it for its caller as the panel's Stop does (sidebar.status: stopped, by the user); the phone can't send it a message", async () => {
  const c = await hub();
  let taskId = null;
  let space = null;
  try {
    await chrome(`await S.openPanel(); return true;`);
    ({ taskId } = await h.call("sidebar.start", { text: "SCENARIO:flights", source: { address: "desk/t2", label: "hub check" } }));
    space = await chrome(
      `
      const conv = await S.until(() => A.tasks.get(arg), 10000);
      await S.until(() => conv.busy && A.zenRecord(conv) && conv.messages.some(m => m.role === "tool" && m.zen === "click" && m.status === "in_progress"), 60000);
      return A.zenRecord(conv).id;
    `,
      taskId
    );
    assert.deepEqual(await refusal(c.call("hub.reply", { taskId, text: `from the phone ${run}` })), { code: "ZEN_INVALID_ARGUMENT", data: { reason: "remote" } });
    assert.equal((await c.call("hub.chat", { space })).taskId, taskId);
    assert.deepEqual(await c.call("hub.stop", { space }), { space, stopped: true });
    const status = await h.call("sidebar.status", { taskId });
    assert.equal(status.state, "stopped");
    assert.equal(status.stopReason, "user");
  } finally {
    c.close();
    await cleanup([taskId], space === null ? [] : [space]);
  }
});

test("a connection watches at most 16 chats (ZEN_HUB_LIMIT), watching one again takes no other place, a chat the user removed frees its place, and a closed connection's watches end", async () => {
  const uids = await chrome(
    `
    const uids = [];
    for (let i = 0; i < 17; i++) {
      const conv = A.createTask({ source: "new" });
      A.addTask(conv, "hub watch " + i + " " + arg);
      uids.push(conv.uid);
    }
    return uids;
  `,
    run
  );
  const c = await hub();
  const watching = () => h.chrome(`return ChromeUtils.importESModule(${JSON.stringify(HUB)}).Hub.watches.chats;`);
  try {
    for (const taskId of uids.slice(0, 16)) {
      assert.equal((await c.call("hub.chat", { taskId, watch: true })).taskId, taskId);
    }
    assert.deepEqual(await refusal(c.call("hub.chat", { taskId: uids[16], watch: true })), { code: "ZEN_HUB_LIMIT", data: { limit: "chats", max: 16 } });
    // Without watch, it reads.
    assert.equal((await c.call("hub.chat", { taskId: uids[16] })).taskId, uids[16]);
    assert.equal((await c.call("hub.chat", { taskId: uids[3], watch: true })).taskId, uids[3]);
    assert.equal(await watching(), 16);
    await chrome(`A.removeTask(A.tasks.get(arg)); return true;`, uids[0]);
    assert.equal((await c.call("hub.chat", { taskId: uids[16], watch: true })).taskId, uids[16]);
    assert.equal(await watching(), 16);
    assert.deepEqual(await c.call("hub.unwatch", { taskId: uids[16] }), { ok: true });
    assert.deepEqual(await c.call("hub.unwatch", { taskId: uids[16] }), { ok: false });
    assert.equal(await watching(), 15);
  } finally {
    c.close();
  }
  for (let i = 0; i < 100 && (await watching()) > 0; i++) {
    await sleep(50);
  }
  assert.equal(await watching(), 0, "the closed connection's watches ended");
  await cleanup(uids);
});

test("hub.rename is the Rename box's Enter for a task hub.list lists: the name made one line of at most 80 characters, a blank one gives the task its own name back, and a name left as the task shows it renames nothing; title is the name it shows now, and a watched chat and a watched list hear it; a remote task has it too", async () => {
  const c = await hub();
  let uid = null;
  let remote = null;
  try {
    const out = await chrome(
      `
      await S.openPanel();
      const conv = await newChat("rename me " + arg.run);
      await answered(conv, "Echo: rename me");
      return { uid: conv.uid, own: AS.taskName(conv) };
    `,
      { run }
    );
    uid = out.uid;
    await c.call("hub.chat", { taskId: uid, watch: true });
    await c.call("hub.list", { watch: true });
    const mark = c.frames.length;
    const name = `Trip to Kyoto ${run}`;
    assert.deepEqual(await c.call("hub.rename", { taskId: uid, name }), { taskId: uid, title: name });
    await c.next((f, i) => i >= mark && f.event === "hub.chat" && f.params.change === "state" && f.params.title === name, 10000);
    await c.next((f, i) => i >= mark && f.event === "hub.list" && f.params.row?.id === uid && f.params.row.title === name, 10000);
    assert.equal(await chrome(`return A.tasks.get(arg).userTitle;`, uid), name, "the user's own name, as the box's Enter makes it");
    // One line, at most 80 characters, as the box takes it (renameTask).
    const long = `First line ${run}\nsecond line ${"x".repeat(100)}`;
    const cut = await chrome(`return AS.oneLine(arg, 80);`, long);
    assert.ok(!cut.includes("\n") && [...cut].length === 80, cut);
    assert.deepEqual(await c.call("hub.rename", { taskId: uid, name: long }), { taskId: uid, title: cut });
    // Blank: the task's own name back.
    assert.deepEqual(await c.call("hub.rename", { taskId: uid, name: "   " }), { taskId: uid, title: out.own });
    assert.equal(await chrome(`return A.tasks.get(arg).userTitle;`, uid), null);
    // The name it shows, left as it is: nothing renamed, so the agent's later titles still name it.
    assert.deepEqual(await c.call("hub.rename", { taskId: uid, name: out.own }), { taskId: uid, title: out.own });
    assert.equal(await chrome(`return A.tasks.get(arg).userTitle;`, uid), null);
    // A remote task's menu has Rename too.
    await chrome(`await S.openPanel(); return true;`);
    ({ taskId: remote } = await h.call("sidebar.start", { text: `remote rename ${run}`, source: { address: "desk/t9", label: "hub menu check" } }));
    await chrome(`const conv = await S.until(() => A.tasks.get(arg), 10000); await answered(conv, "Echo: remote rename"); return true;`, remote);
    assert.deepEqual(await c.call("hub.rename", { taskId: remote, name: `Remote ${run}` }), { taskId: remote, title: `Remote ${run}` });
  } finally {
    c.close();
    await cleanup([uid, remote]);
  }
});

test("a chat of several rounds has one name on the phone, the one round one settled: when its second round starts a zenius task of its own, hub.list's row, hub.chat by the chat's uid and by that task's space, every state event and every row a watched list hears have it, and none has the task's own name; with a Rename they all have the user's, a third round's task included, and an emptied one gives round one's name back", async () => {
  const c = await hub();
  const names = { one: `Tokyo trains ${run}`, two: `Kyoto rooms ${run}`, three: `Osaka maps ${run}`, mine: `Japan in March ${run}` };
  let uid = null;
  const spaces = [];
  /** The user's next message from the phone, which starts the zenius task `name`: its space, once the turn is over. */
  const round = async name => {
    const mark = c.frames.length;
    assert.deepEqual(await c.call("hub.reply", { taskId: uid, text: `OPENSTAY:${name}` }), { taskId: uid, queued: false });
    const space = await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      return await S.until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant" && A.zenRecord(conv)?.name === arg.name && A.zenRecord(conv).id, 60000);
    `,
      { uid, name }
    );
    assert.ok(!spaces.includes(space), "a zenius task of its own");
    spaces.push(space);
    // The turn's last events, with that task among the chat's.
    await c.next((f, i) => i >= mark && f.event === "hub.chat" && f.params.change === "state" && !f.params.busy && f.params.spaces.includes(space), 10000);
    await c.next((f, i) => i >= mark && f.event === "hub.list" && f.params.row?.id === uid && !f.params.row.busy && f.params.row.spaces.includes(space), 10000);
    return space;
  };
  /** The chat's name in each answer that has it: the list's row, and the chat by its uid and by its task's space. */
  const answers = async space => {
    const row = (await c.call("hub.list", {})).conversations.find(r => r.id === uid);
    const chat = await c.call("hub.chat", { taskId: uid });
    const bySpace = await c.call("hub.chat", { space });
    assert.equal(bySpace.taskId, uid);
    for (const one of [row, chat, bySpace]) assert.ok(one.spaces.includes(space), JSON.stringify(one.spaces));
    return { row: row.title, chat: chat.title, bySpace: bySpace.title };
  };
  /** Every name the events from frame `from` on gave the chat. */
  const heard = from => {
    const rows = c.frames.slice(from).filter(f => f.event === "hub.list" && f.params.row?.id === uid);
    const states = c.frames.slice(from).filter(f => f.event === "hub.chat" && f.params.change === "state");
    return { rows: [...new Set(rows.map(f => f.params.row.title))], states: [...new Set(states.map(f => f.params.title))] };
  };
  const rename = async (name, shown) => {
    const mark = c.frames.length;
    assert.deepEqual(await c.call("hub.rename", { taskId: uid, name }), { taskId: uid, title: shown });
    await c.next((f, i) => i >= mark && f.event === "hub.chat" && f.params.change === "state" && f.params.title === shown, 10000);
    await c.next((f, i) => i >= mark && f.event === "hub.list" && f.params.row?.id === uid && f.params.row.title === shown, 10000);
  };
  const all = name => ({ row: name, chat: name, bySpace: name });
  try {
    // Round one: its zenius task ends with no tab kept.
    uid = await chrome(
      `
      await S.openPanel();
      const conv = await newChat("ROUND:" + arg);
      await answered(conv, "Here's what I found");
      return conv.uid;
    `,
      names.one
    );
    assert.equal((await c.call("hub.chat", { taskId: uid, watch: true })).title, names.one);
    await c.call("hub.list", { watch: true });
    let from = c.frames.length;
    const second = await round(names.two);
    assert.deepEqual(await answers(second), all(names.one));
    assert.deepEqual(heard(from), { rows: [names.one], states: [names.one] }, "nothing the phone heard named the chat after its later task");

    await rename(names.mine, names.mine);
    assert.deepEqual(await answers(second), all(names.mine));
    // The third round's own task, after a finish that kept no tab.
    from = c.frames.length;
    assert.deepEqual(await c.call("hub.reply", { taskId: uid, text: `ROUND:${names.two}` }), { taskId: uid, queued: false });
    assert.equal(await chrome(`const conv = A.tasks.get(arg); await answered(conv, "Here's what I found"); return !A.zenRecord(conv);`, uid), true, "the second round's task is over");
    const third = await round(names.three);
    assert.deepEqual(await answers(third), all(names.mine));
    assert.deepEqual(heard(from), { rows: [names.mine], states: [names.mine] });

    await rename("", names.one);
    assert.deepEqual(await answers(third), all(names.one));
    // All the while the task itself has its agent's name, by which a script finds it.
    assert.equal((await h.call("spaces.list")).taskSpaces.find(task => task.id === third)?.name, names.three);
  } finally {
    c.close();
    await cleanup([uid], spaces);
  }
});

test("hub.pin is All tasks' Pin and Unpin: hub.list's Work row and hub.chat, its result and its state event, have pinned and pinnedAt, and a watched list hears the row; already so, nothing changes; Pinned holds 20 tasks (ZEN_HUB_LIMIT, pins); an archived task can't be pinned (archived)", async () => {
  const c = await hub();
  let uids = [];
  try {
    uids = await chrome(
      `
      await S.openPanel();
      const one = await newChat("pin me " + arg);
      await answered(one, "Echo: pin me");
      const others = [];
      for (let i = 0; i < 20; i++) {
        const conv = A.createTask({ source: "new" });
        A.addTask(conv, "hub pin " + i + " " + arg);
        others.push(conv.uid);
      }
      return [one.uid, ...others];
    `,
      run
    );
    const [uid] = uids;
    const row = async id => (await c.call("hub.list", {})).conversations.find(r => r.id === id);
    assert.deepEqual([(await row(uid)).pinned, (await row(uid)).pinnedAt], [false, null]);
    const snap = await c.call("hub.chat", { taskId: uid, watch: true });
    assert.deepEqual([snap.pinned, snap.pinnedAt], [false, null]);
    await c.call("hub.list", { watch: true });
    let mark = c.frames.length;
    const t0 = Date.now();
    assert.deepEqual(await c.call("hub.pin", { taskId: uid, pinned: true }), { taskId: uid, pinned: true });
    const pinned = await row(uid);
    assert.equal(pinned.pinned, true);
    assert.ok(Number.isSafeInteger(pinned.pinnedAt) && pinned.pinnedAt >= t0 - 5000 && pinned.pinnedAt <= Date.now() + 5000, `pinnedAt ${pinned.pinnedAt}`);
    const read = await c.call("hub.chat", { taskId: uid });
    assert.deepEqual([read.pinned, read.pinnedAt], [true, pinned.pinnedAt]);
    const state = await c.next((f, i) => i >= mark && f.event === "hub.chat" && f.params.change === "state" && f.params.pinned === true, 10000);
    assert.equal(state.params.pinnedAt, pinned.pinnedAt);
    await c.next((f, i) => i >= mark && f.event === "hub.list" && f.params.row?.id === uid && f.params.row.pinned === true, 10000);
    // The menu's own Pin keeps the same: AgentService has it pinned since then.
    assert.equal(await chrome(`return A.tasks.get(arg).pinnedAt;`, uid), pinned.pinnedAt);
    // Already pinned: nothing changes.
    assert.deepEqual(await c.call("hub.pin", { taskId: uid, pinned: true }), { taskId: uid, pinned: true });
    assert.equal((await row(uid)).pinnedAt, pinned.pinnedAt);
    // Pinned holds 20: 19 more by the menu's Pin, then the phone's 21st is refused.
    await chrome(`for (const uid of arg) A.pinTask(A.tasks.get(uid)); return true;`, uids.slice(1, 20));
    assert.deepEqual(await refusal(c.call("hub.pin", { taskId: uids[20], pinned: true })), { code: "ZEN_HUB_LIMIT", data: { limit: "pins", max: 20 } });
    assert.equal((await row(uids[20])).pinned, false);
    // Unpin: the row and the chat say so, and the place is free again.
    mark = c.frames.length;
    assert.deepEqual(await c.call("hub.pin", { taskId: uid, pinned: false }), { taskId: uid, pinned: false });
    assert.deepEqual([(await row(uid)).pinned, (await row(uid)).pinnedAt], [false, null]);
    await c.next((f, i) => i >= mark && f.event === "hub.chat" && f.params.change === "state" && f.params.pinned === false && f.params.pinnedAt === null, 10000);
    assert.deepEqual(await c.call("hub.pin", { taskId: uid, pinned: false }), { taskId: uid, pinned: false });
    assert.deepEqual(await c.call("hub.pin", { taskId: uids[20], pinned: true }), { taskId: uids[20], pinned: true });
    // Archived: no Pin in its menu.
    await chrome(`A.archiveTask(A.tasks.get(arg)); return true;`, uid);
    assert.deepEqual(await refusal(c.call("hub.pin", { taskId: uid, pinned: true })), { code: "ZEN_INVALID_ARGUMENT", data: { reason: "archived" } });
    assert.deepEqual(await c.call("hub.pin", { taskId: uid, pinned: false }), { taskId: uid, pinned: false });
  } finally {
    c.close();
    await cleanup(uids);
  }
});

test("hub.archive is the menu's Archive and Unarchive: a turn that runs stops as at the panel's Stop and the pin goes; hub.list keeps listing the task, archived, and the watched chat's state says so; Unarchive brings it back; already so, nothing changes; a remote task's turn ends for its caller as for the user's Stop", async () => {
  const c = await hub();
  let uid = null;
  let remote = null;
  try {
    const made = await chrome(
      `
      await S.openPanel();
      const conv = await newChat("archive me " + arg.run);
      await answered(conv, "Echo: archive me");
      A.pinTask(conv);
      const pinnedAt = conv.pinnedAt;
      g.submit(conv, { question: "HOLDTURN archive " + arg.run, selection: "", attachments: [] }).catch(() => {});
      await S.until(() => conv.busy && conv.messages.at(-1)?.role === "assistant", 30000);
      return { uid: conv.uid, pinnedAt };
    `,
      { run }
    );
    uid = made.uid;
    // pinTask does nothing once Pinned is full: with no pin made, "the pin
    // goes" below would hold all the same.
    assert.ok(Number.isSafeInteger(made.pinnedAt), `the pin took: ${made.pinnedAt}`);
    await c.call("hub.chat", { taskId: uid, watch: true });
    let mark = c.frames.length;
    assert.deepEqual(await c.call("hub.archive", { taskId: uid, archived: true }), { taskId: uid, archived: true });
    const out = await chrome(
      `
      const conv = A.tasks.get(arg);
      await S.until(() => !conv.busy, 30000);
      return { stopped: conv.stopped, pinnedAt: conv.pinnedAt, archivedAt: conv.archivedAt, inArchived: A.archivedTasks().includes(conv) };
    `,
      uid
    );
    assert.deepEqual([out.stopped, out.pinnedAt, out.inArchived], [true, null, true]);
    assert.ok(Number.isSafeInteger(out.archivedAt));
    const row = async () => (await c.call("hub.list", {})).conversations.find(r => r.id === uid);
    assert.deepEqual(
      (({ archived, pinned, pinnedAt, busy }) => ({ archived, pinned, pinnedAt, busy }))(await row()),
      { archived: true, pinned: false, pinnedAt: null, busy: false }
    );
    await c.next((f, i) => i >= mark && f.event === "hub.chat" && f.params.change === "state" && f.params.archived === true && f.params.pinned === false, 10000);
    // Already archived: nothing changes.
    assert.deepEqual(await c.call("hub.archive", { taskId: uid, archived: true }), { taskId: uid, archived: true });
    assert.equal(await chrome(`return A.tasks.get(arg).archivedAt;`, uid), out.archivedAt);
    // Unarchive.
    mark = c.frames.length;
    assert.deepEqual(await c.call("hub.archive", { taskId: uid, archived: false }), { taskId: uid, archived: false });
    assert.equal((await row()).archived, false);
    await c.next((f, i) => i >= mark && f.event === "hub.chat" && f.params.change === "state" && f.params.archived === false, 10000);
    assert.deepEqual(await c.call("hub.archive", { taskId: uid, archived: false }), { taskId: uid, archived: false });
    // A remote task: its turn ends for its caller, as at the Stop.
    await chrome(`await S.openPanel(); return true;`);
    ({ taskId: remote } = await h.call("sidebar.start", { text: `HOLDTURN remote archive ${run}`, source: { address: "desk/t9", label: "hub menu check" } }));
    await chrome(`const conv = await S.until(() => A.tasks.get(arg), 10000); await S.until(() => conv.busy && conv.messages.at(-1)?.role === "assistant", 30000); return true;`, remote);
    assert.deepEqual(await c.call("hub.archive", { taskId: remote, archived: true }), { taskId: remote, archived: true });
    await chrome(`const conv = A.tasks.get(arg); await S.until(() => !conv.busy, 30000); return true;`, remote);
    const status = await h.call("sidebar.status", { taskId: remote });
    assert.deepEqual([status.state, status.stopReason], ["stopped", "user"]);
  } finally {
    c.close();
    await cleanup([uid, remote]);
  }
});
