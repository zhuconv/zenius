// The hub's socket with the phone's images (PROTOCOL.md, "Hub"): images in
// hub.reply and hub.edit, read as the panel reads an attached image, in a
// Work chat and in a Chat, at once or queued; the refusals that leave the
// chat as it was; and the log, which never has an image's bytes. The limits
// that need no sidebar, and the socket's frame cap, are in
// tests/core/hub.test.mjs. This suite's Zen has the sidebar, with the mock's
// agents only (tests/fixtures/agent-sidebar), on loopback.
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
const ZHOME = guardZeniusHome(process.env, "tests/ux/hub-images.test.mjs");
const KEY_FILE = join(ZHOME, "hub", "key");
// An image's size as attachments.mjs says it, its sign between them.
const BY = String.fromCharCode(0xd7);
// A GIF and a WebP of one pixel each: the browser's canvases write neither.
const GIF = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const WEBP = "UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==";
const run = Date.now().toString(36).slice(-5);

let h;
let server;
let dir;
let socket;
let key;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const www = () => `http://127.0.0.1:${server.address().port}`;
/** A page of this suite's, `name`'s. */
const page = name => `${www()}/hi/${name}-${run}.html`;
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
  const newTask = async text => A.tasks.get(await startWorkChat(win, { text, source: "new" }));
  const answered = (conv, start = "") => S.until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant" && conv.messages.at(-1).text.startsWith(start), 60000);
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
  const ask = async (tab, question) => {
    const conv = g.conversationFor(tab);
    g.submit(conv, { question, selection: "", attachments: [] }).catch(() => {});
    await S.until(() => conv.busy, 5000);
    await S.until(() => !conv.busy, 60000);
    return conv;
  };
  const tabOf = uid => [...win.gBrowser.tabs].find(t => g.chatOfTab(t)?.uid === uid) ?? null;
  /** A picture made in the browser: \`type\`, \`width\` by \`height\` pixels, in base64. */
  const picture = async (type, width, height) => {
    const canvas = new win.OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    context.fillStyle = "#2a7";
    context.fillRect(0, 0, width, height);
    context.fillStyle = "#fd4";
    context.fillRect(0, 0, width / 2, height / 2);
    const blob = await canvas.convertToBlob({ type });
    if (blob.type !== type) throw new Error("the canvas wrote " + blob.type);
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
      images: m.params.prompt.filter(b => b.type === "image").map(b => ({ mimeType: b.mimeType, data: b.data })),
    }));
}

/** The prompts whose question (their text's last line) is `question`. */
const promptFor = question => prompts().filter(p => p.text.trim().split("\n").at(-1) === question);

/** The text that comes just before each image of the latest prompt whose last text block is `question`. */
function imageLeads(question) {
  let lines = [];
  try {
    lines = readFileSync(join(dir, "logs", "mock.log"), "utf8").split("\n").filter(Boolean);
  } catch {}
  const prompt = lines
    .map(line => JSON.parse(line))
    .filter(m => m.method === "session/prompt")
    .map(m => m.params.prompt)
    .findLast(blocks => blocks.filter(b => b.type === "text").at(-1)?.text.trim().split("\n").at(-1) === question);
  return (prompt ?? []).flatMap((b, i) => (b.type === "image" ? [prompt[i - 1]?.type === "text" ? prompt[i - 1].text : null] : []));
}

/** A PNG's width and height, from its header. */
const pngSize = bytes => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });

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

/** A PNG's first bytes and then bytes no decoder reads: past every check but the browser's own. */
const brokenPng = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(400)]).toString("base64");

before(async () => {
  h = await setup();
  // The Chats' pages, on an ephemeral loopback port.
  server = createServer((req, res) => {
    const name = new URL(req.url, "http://x").pathname.match(/^\/hi\/([a-z0-9-]+)-[a-z0-9]+\.html$/)?.[1];
    if (!name) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><html><head><meta charset="utf-8"><title>Images page ${name}</title></head><body><p>The ${name} page.</p></body></html>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  dir = mkdtempSync(join(tmpdir(), "zen-ux-hubi-"));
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
        if (tab.linkedBrowser.currentURI.spec.includes("/hi/")) win.gBrowser.removeTab(tab, { animate: false });
      }
      // The chats this file saved go, for the files after it in this Zen.
      await A.purgeChats(chat => {
        const text = JSON.stringify(chat);
        return text.includes("/hi/") && text.includes(${JSON.stringify(run)});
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

/** Parts of `base64` from its middle, which no other text would have. */
const pieces = base64 => [0.25, 0.5, 0.75].map(at => base64.slice(Math.floor(base64.length * at), Math.floor(base64.length * at) + 48)).filter(piece => piece.length === 48);

test("hub.reply's images in a Work chat, with words and with none: each is read as the panel reads an attached image, so hub.chat's question has it as an attached image (its size and thumbnail), a big one is scaled to 1568 px on its longer side, the agents' four types go as they are, and names default to photo.<ext>; with no words, the question is the composer's default; a reply that waits in the queue waits with its images", async () => {
  const c = await hub();
  let uid = null;
  try {
    uid = await chrome(
      `
      await S.openPanel();
      const conv = await newTask("first images " + arg.run);
      await answered(conv, "Echo: first images");
      return conv.uid;
    `,
      { run }
    );
    const made = await chrome(`return { png: await picture("image/png", 200, 150), wide: await picture("image/jpeg", 3000, 1000) };`);
    const images = [
      { mimeType: "image/png", base64: made.png },
      { mimeType: "image/jpeg", base64: made.wide, name: "wide view.jpg" },
      { mimeType: "image/webp", base64: WEBP },
      { mimeType: "image/gif", base64: GIF },
    ];
    const text = `look at these ${run}`;
    assert.deepEqual(await c.call("hub.reply", { taskId: uid, text, images }), { taskId: uid, queued: false });
    await chrome(`await answered(A.tasks.get(arg.uid), "Echo: " + arg.text); return true;`, { uid, text });
    const asked = (await questionsOf(c, { taskId: uid })).at(-1);
    assert.deepEqual([asked.text, asked.source], [text, "phone"]);
    assert.deepEqual(
      asked.files.map(f => [f.name, f.kind, f.info]),
      [
        ["photo.png", "image", `200${BY}150`],
        ["wide view.jpg", "image", `1568${BY}523`],
        ["photo.webp", "image", `1${BY}1`],
        ["photo.gif", "image", `1${BY}1`],
      ]
    );
    for (const file of asked.files) {
      assert.match(file.thumb, /^data:image\/png;base64,/, file.name);
      assert.deepEqual(Object.keys(file).sort(), ["info", "kind", "name", "thumb"], "no image's bytes but its thumbnail");
    }
    const [sent] = promptFor(text);
    assert.deepEqual(
      sent.images.map(i => i.mimeType),
      ["image/png", "image/jpeg", "image/webp", "image/gif"]
    );
    // As they are, but the big one, scaled as the panel scales it.
    assert.equal(sent.images[0].data, made.png);
    assert.deepEqual(jpegSize(Buffer.from(sent.images[1].data, "base64")), { width: 1568, height: 523 });
    assert.deepEqual([sent.images[2].data, sent.images[3].data], [WEBP, GIF]);
    // Issue #13: each image comes after a line naming it, as a PDF's or a
    // text file's text does, so the agent can name it in an upload; and a
    // Work task keeps each as it came, the big one unscaled, for that.
    assert.deepEqual(imageLeads(text), ["File: photo.png", "File: wide view.jpg", "File: photo.webp", "File: photo.gif"]);
    const kept = await chrome(
      `
      const conv = A.tasks.get(arg);
      const files = conv.messages.filter(m => m.role === "user").at(-1).attachments;
      const root = PathUtils.join(PathUtils.profileDir, "zenius-attachments");
      const out = [];
      for (const f of files) {
        const bytes = await IOUtils.read(PathUtils.join(root, f.kept));
        let bin = "";
        for (const b of bytes) bin += String.fromCharCode(b);
        out.push([f.upload, btoa(bin)]);
      }
      return out;
    `,
      uid
    );
    assert.deepEqual(kept, [
      ["photo.png", made.png],
      ["wide view.jpg", made.wide],
      ["photo.webp", WEBP],
      ["photo.gif", GIF],
    ]);

    // No words: the composer's default question; and queued while a turn runs.
    // Its name is the task's second photo.gif: the agent gets it as
    // photo (2).gif, so an upload names one file; the chat shows the user's.
    assert.deepEqual(await c.call("hub.reply", { taskId: uid, images: [{ mimeType: "image/gif", base64: GIF, name: "photo.gif" }] }), { taskId: uid, queued: false });
    await chrome(`await answered(A.tasks.get(arg), "Echo: Explain this."); return true;`, uid);
    await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      g.submit(conv, { question: "SLOW images " + arg.run, selection: "", attachments: [] }).catch(() => {});
      await S.until(() => conv.busy && conv.messages.at(-1)?.role === "assistant", 20000);
      return true;
    `,
      { uid, run }
    );
    const later = `later images ${run}`;
    assert.deepEqual(await c.call("hub.reply", { taskId: uid, text: later, images: [{ mimeType: "image/png", base64: made.png, name: "later.png" }] }), { taskId: uid, queued: true });
    const queue = await chrome(
      `
      const conv = A.tasks.get(arg.uid);
      const waiting = conv.queue.map(item => [item.question, item.source, item.files.map(f => f.name)]);
      await answered(conv, "Echo: " + arg.later);
      return waiting;
    `,
      { uid, later }
    );
    assert.deepEqual(queue, [[later, "phone", ["later.png"]]]);
    const questions = await questionsOf(c, { taskId: uid });
    assert.deepEqual(
      questions.slice(-3).map(q => [q.text, q.source, q.files.map(f => f.name)]),
      [
        ["Explain this.", "phone", ["photo.gif"]],
        [`SLOW images ${run}`, null, []],
        [later, "phone", ["later.png"]],
      ]
    );
    assert.equal(promptFor(later)[0].images.length, 1);
    assert.equal(promptFor("Explain this.").at(-1).images[0].data, GIF);
    assert.deepEqual(imageLeads("Explain this."), ["File: photo (2).gif"]);
  } finally {
    c.close();
    await cleanup(uid ? [uid] : []);
  }
});

test("hub.reply's images into a Chat, at once and queued: its question has each by its name, as a Chat keeps files; one that waits in the queue waits with its images, and goes with them and with its tab's page then", async () => {
  const c = await hub();
  let chat = null;
  try {
    chat = await chrome(
      `
      await S.openPanel();
      g.setMode("chat");
      const tab = await openTab(arg.url);
      const conv = await ask(tab, "chat images " + arg.run);
      return conv.uid;
    `,
      { run, url: page("chat-a") }
    );
    const png = await chrome(`return picture("image/png", 120, 90);`);
    const now = `chat look ${run}`;
    assert.deepEqual(await c.call("hub.reply", { chatId: chat, text: now, images: [{ mimeType: "image/png", base64: png, name: "room.png" }] }), { chatId: chat, queued: false });
    await chrome(`await answered(A.liveChats.get(arg.chat), "Echo: " + arg.now); return true;`, { chat, now });
    let asked = (await questionsOf(c, { chatId: chat })).at(-1);
    assert.deepEqual([asked.text, asked.source, asked.files], [now, "phone", [{ name: "room.png", kind: "image" }]]);
    assert.equal(promptFor(now)[0].images.length, 1);
    // Busy: it waits, with its image, and goes with the tab's page then.
    await chrome(
      `
      const conv = A.liveChats.get(arg.chat);
      g.submit(conv, { question: "SLOW chat images " + arg.run, selection: "", attachments: [] }).catch(() => {});
      await S.until(() => conv.busy && conv.messages.at(-1)?.role === "assistant", 20000);
      return true;
    `,
      { chat, run }
    );
    const later = `chat later ${run}`;
    assert.deepEqual(await c.call("hub.reply", { chatId: chat, text: later, images: [{ mimeType: "image/png", base64: png }] }), { chatId: chat, queued: true });
    const out = await chrome(
      `
      const conv = A.liveChats.get(arg.chat);
      const waiting = conv.queue.map(item => [item.question, item.source, item.files.map(f => f.name)]);
      await go(tabOf(arg.chat), arg.b);
      await answered(conv, "Echo: " + arg.later);
      const last = conv.messages.filter(m => m.role === "user").at(-1);
      return { waiting, page: last.page?.url ?? null };
    `,
      { chat, later, b: page("chat-b") }
    );
    assert.deepEqual(out, { waiting: [[later, "phone", ["photo.png"]]], page: page("chat-b") });
    asked = (await questionsOf(c, { chatId: chat })).at(-1);
    assert.deepEqual([asked.text, asked.files], [later, [{ name: "photo.png", kind: "image" }]]);
    const [sent] = promptFor(later);
    assert.equal(sent.images.length, 1);
    assert.ok(sent.resources.includes(page("chat-b")), "the page its tab showed as it went");
  } finally {
    c.close();
    await cleanup([], chat ? [chat] : []);
  }
});

test("an image the browser can't open is image_unreadable, and then none of the call's images reaches the chat or the agent, the good ones before it included: hub.reply sends nothing, and hub.edit leaves the question and all after it where they were; a remote or archived task refuses images with its reason; zenius's log has each call's method, time and outcome, and its files neither an image's bytes nor the words", async () => {
  const c = await hub();
  let uid = null;
  let chat = null;
  let remote = null;
  const sentImages = [];
  try {
    uid = await chrome(
      `
      await S.openPanel();
      const conv = await newTask("unreadable one " + arg.run);
      await answered(conv, "Echo: unreadable one");
      return conv.uid;
    `,
      { run }
    );
    const good = await chrome(`return picture("image/png", 300, 200);`);
    sentImages.push(good);
    const broken = brokenPng();
    const before1 = await c.call("hub.chat", { taskId: uid });
    const text = `broken reply ${run}`;
    const pair = [
      { mimeType: "image/png", base64: good },
      { mimeType: "image/png", base64: broken },
    ];
    assert.deepEqual(await refusal(c.call("hub.reply", { taskId: uid, text, images: pair })), cannot("image_unreadable"));
    const [question] = before1.messages.filter(m => m.role === "user");
    assert.deepEqual(await refusal(c.call("hub.edit", { taskId: uid, id: question.id, text: `broken edit ${run}`, images: pair })), cannot("image_unreadable"));
    await sleep(500);
    const after1 = await c.call("hub.chat", { taskId: uid });
    assert.deepEqual(after1.messages, before1.messages, "the chat as it was: nothing sent, nothing taken out");
    assert.deepEqual([after1.busy, after1.queued], [false, 0]);
    assert.deepEqual([promptFor(text).length, promptFor(`broken edit ${run}`).length], [0, 0]);
    // In a Chat too, through its tab's window.
    chat = await chrome(
      `
      g.setMode("chat");
      const tab = await openTab(arg.url);
      const conv = await ask(tab, "unreadable chat " + arg.run);
      return conv.uid;
    `,
      { run, url: page("broken") }
    );
    const chatBefore = await c.call("hub.chat", { chatId: chat });
    assert.deepEqual(await refusal(c.call("hub.reply", { chatId: chat, images: pair })), cannot("image_unreadable"));
    const [chatQuestion] = chatBefore.messages.filter(m => m.role === "user");
    assert.deepEqual(await refusal(c.call("hub.edit", { chatId: chat, id: chatQuestion.id, images: [{ mimeType: "image/png", base64: broken }] })), cannot("image_unreadable"));
    assert.deepEqual((await c.call("hub.chat", { chatId: chat })).messages, chatBefore.messages);

    // A remote task, and an archived one: their reasons, images or not.
    await chrome(`await S.openPanel(); return true;`);
    ({ taskId: remote } = await h.call("sidebar.start", { text: `remote images ${run}`, source: { address: "desk/t9", label: "hub images check" } }));
    await chrome(`const conv = await S.until(() => A.tasks.get(arg), 10000); await answered(conv, "Echo: remote images"); return true;`, remote);
    const gif = [{ mimeType: "image/gif", base64: GIF }];
    assert.deepEqual(await refusal(c.call("hub.reply", { taskId: remote, images: gif })), cannot("remote"));
    await chrome(`A.archiveTask(A.tasks.get(arg)); return true;`, uid);
    assert.deepEqual(await refusal(c.call("hub.reply", { taskId: uid, images: gif })), cannot("archived"));
    assert.deepEqual(await refusal(c.call("hub.reply", { taskId: uid, text: "words alone" })), cannot("archived"));

    // What zenius wrote: its log, its tasks file and its chats file.
    const files = await chrome(
      `
      await A.saveTasks();
      await A.saveChats();
      return { tasks: await IOUtils.readUTF8(A.tasksPath()), chats: await IOUtils.readUTF8(A.chatsPath()) };
    `
    );
    const log = readFileSync(join(homedir(), ".zenius-dev", "logs", `${process.env.ZENIUS_INSTANCE}.log`), "utf8");
    for (const method of ["hub.reply", "hub.edit"]) {
      assert.match(log, new RegExp(`rpc ${method.replace(".", "\\.")} [\\d.]+ms ZEN_INVALID_ARGUMENT \\(hub socket\\)`), method);
    }
    for (const [name, written] of [
      ["log", log],
      ["tasks file", files.tasks],
      ["chats file", files.chats],
    ]) {
      for (const base64 of [...sentImages, broken]) {
        for (const piece of pieces(base64)) {
          assert.ok(!written.includes(piece), `no image's bytes in the ${name}`);
        }
      }
    }
    assert.ok(!log.includes(text) && !log.includes(`broken edit ${run}`), "no words in the log");
  } finally {
    c.close();
    await cleanup([uid, remote].filter(Boolean), chat ? [chat] : []);
  }
});
