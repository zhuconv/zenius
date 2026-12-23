// zenius's agent sidebar and runtime (docs/agent-sidebar.md, "Attachments a
// Work script uploads"; PROTOCOL "Uploads"; issue #13's C), headless: a Work
// task's attachments, uploaded by name into its own pages only after the
// user's click on the sidebar's card. The files are attached in the panel as
// the user attaches them and go with a question to the mock agent; the
// task's calls come over the agents' socket as a script's would
// (page.setInputFiles, filechooser.setFiles and uploads.wait with
// `attachments`); the clicks are the panel's. Each page reads what its input
// got, name, size, type and SHA-256, into its title. The card itself is in
// uploads.test.mjs; the shared setup is in sidebar-lib.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { after, afterEach, before, test } from "node:test";
import { connect } from "../../scripts/lib/rpc.mjs";
import { chrome, h, onePagePdf, run, startSidebar, stopSidebar, useMock } from "./sidebar-lib.mjs";

let server;
let base;
let cross;
let uid;
let space;
let other;
const originals = {};

// A page with a one-file input, a multiple one, a folder one, and a button
// that opens a hidden input's chooser. Each change writes what the input got
// into the title, and a frame's into its top page's.
const INPUTS = `<!doctype html><html><head><meta charset="utf-8"><title>U[]</title></head><body>
<label for="one">Passport photo</label> <input id="one" type="file">
<input id="many" type="file" multiple aria-label="Documents">
<input id="dir" type="file" webkitdirectory aria-label="Folder">
<input id="off" type="file" disabled aria-label="Closed">
<input id="hidden" type="file" style="display:none">
<button id="pick" onclick="document.getElementById('hidden').click()">Choose a file</button>
<button id="swap" onclick="const o = document.getElementById('one'); const n = o.cloneNode(); o.replaceWith(n); n.addEventListener('change', () => show(n));">Swap the input</button>
<script>
const log = [];
async function show(input) {
  const parts = [];
  for (const f of input.files) {
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await f.arrayBuffer()))].map(b => b.toString(16).padStart(2, "0")).join("");
    parts.push(f.name + "|" + f.size + "|" + f.type + "|" + hash);
  }
  log.push(input.id + "=" + parts.join(","));
  const text = "U[" + log.join(";") + "]";
  document.title = text;
  if (parent !== window) parent.postMessage(text, "*");
}
for (const input of document.querySelectorAll("input")) {
  input.addEventListener("change", () => show(input));
  // A chooser answered with nothing: the page hears cancel.
  input.addEventListener("cancel", () => {
    log.push(input.id + "=cancel");
    document.title = "U[" + log.join(";") + "]";
  });
}
</script></body></html>`;
const FRAMED = port => `<!doctype html><html><head><meta charset="utf-8"><title>T[]</title></head><body>
<iframe src="http://localhost:${port}/up/inputs.html" style="width:500px;height:300px"></iframe>
<button id="reframe" onclick="const f = document.querySelector('iframe'); f.src = f.src;">Reload the frame</button>
<script>addEventListener("message", e => (document.title = "T" + String(e.data)));</script></body></html>`;

// Chrome helpers: the task, its cards in the panel, and the user's click on
// an open card's armed button.
const SCENE = `
  const g = win.ucAgentSidebar;
  const A = g.AgentService;
  const until = async (fn, what, ms = 10000) => {
    const value = await S.until(fn, ms, { soft: true });
    if (!value) throw new Error("timed out waiting for " + what);
    return value;
  };
  const task = () => A.tasks.get(arg.uid);
  const show = async () => {
    await S.openPanel();
    g.setMode("work");
    g.showTask(task());
    await until(() => V.conv() === task() && V.$("input"), "the task in the panel");
  };
  // The open upload message's own card, painted open. The panel paints a
  // settled card done only at its next render (panel.js, scheduleRender), so
  // a card that settled a moment ago can still show open: it isn't the one a
  // new call asks with. Cards come one per upload message, in order.
  const openCard = () => {
    const open = A.openUpload(task());
    const cards = open ? [...V.pdoc().querySelectorAll(".msg.upload")] : [];
    const uploads = task().messages.filter(m => m.role === "upload");
    const card = cards.length === uploads.length ? cards[uploads.indexOf(open)] : null;
    return card?.dataset.state === "open" ? card : null;
  };
  const press = async action => {
    const b = await until(() => {
      const x = openCard()?.querySelector('button[data-action="' + action + '"]');
      return x && !x.disabled && x;
    }, "the card's armed " + action);
    b.click();
  };
  const hex = async bytes => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(b => b.toString(16).padStart(2, "0")).join("");
`;

/** The user's answer on the card that's open now: its words first. */
const answer = (action, extra = "") =>
  chrome(
    `${SCENE}
    await show();
    const card = await until(() => openCard(), "the card");
    const seen = {
      title: card.querySelector(".upload-title").textContent,
      frame: card.querySelector(".upload-frame")?.textContent ?? null,
      files: [...card.querySelectorAll(".upload-files .upload-name")].map(e => e.textContent),
    };
    ${extra}
    await press(arg.action);
    return seen;
  `,
    { uid, action }
  );

/** A call's error, as its code, reason and data. */
async function failure(promise) {
  try {
    await promise;
  } catch (e) {
    return { code: e.code, data: e.data ?? null, message: e.message };
  }
  return { code: null };
}

const title = label => h.call("page.title", { space, page: label }).then(r => (typeof r === "string" ? r : r?.title));
// Each test's pages close after it: a task holds 8 at most.
const opened = [];
const newPage = async path => {
  const { label } = await h.call("pages.new", { space, url: `${base}${path}` });
  opened.push(label);
  return label;
};
const fileLine = (input, name, type, key) => `${input}=${name}|${originals[key].size}|${type}|${originals[key].hash}`;

before(async () => {
  await startSidebar();
  await useMock();
  server = createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    if (path === "/up/inputs.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(INPUTS);
    } else if (path === "/up/framed.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(FRAMED(server.address().port));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  cross = `http://localhost:${server.address().port}`;
  const pdf = onePagePdf(`UPLOAD_PDF_LINE ${run}`);
  // A Work task, its question with three files attached in the panel as the
  // user attaches them: a PNG past the size the agent gets (1568 px), a PDF
  // and a text file. Then a zenius task of its own, as its agent's open
  // starts one.
  const out = await chrome(
    `${SCENE}
    await S.openPanel();
    g.setMode("work");
    const conv = await g.newTask();
    g.showTask(conv);
    await until(() => V.conv() === conv && V.$("input"), "the new task");
    const pwin = V.pdoc().defaultView;
    const c = win.document.createElementNS("http://www.w3.org/1999/xhtml", "canvas");
    c.width = 2000;
    c.height = 1200;
    const x = c.getContext("2d");
    for (let i = 0; i < 40; i++) {
      x.fillStyle = "hsl(" + (i * 37) % 360 + ", 70%, 50%)";
      x.fillRect((i * 97) % 2000, (i * 53) % 1200, 300, 200);
    }
    const png = new Uint8Array(await (await new Promise(r => c.toBlob(r, "image/png"))).arrayBuffer());
    const pdf = Uint8Array.from(atob(arg.pdf), ch => ch.charCodeAt(0));
    const text = new TextEncoder().encode("Notes for the upload " + arg.run);
    const input = V.$("file-input");
    input.mozSetFileArray([
      new pwin.File([png], "photo.png", { type: "image/png" }),
      new pwin.File([pdf], "doc.pdf", { type: "application/pdf" }),
      new pwin.File([text], "notes.txt", { type: "text/plain" }),
    ]);
    input.dispatchEvent(new pwin.Event("change", { bubbles: true }));
    await until(() => conv.draft?.attachments?.length === 3 && conv.draft.attachments.every(f => f.state === "ready" && f.kept), "the files read and kept");
    V.send("Upload my files " + arg.run);
    await until(() => !conv.busy && conv.messages.some(m => m.role === "assistant"), "the agent's answer", 20000);
    const rec = await A.zenius().spaces.create({ name: "Uploads " + arg.run, source: { sidebar: conv.uid } });
    A.linkZen(conv, rec);
    const sent = conv.messages.find(m => m.role === "user").attachments;
    const root = PathUtils.join(PathUtils.profileDir, "zenius-attachments");
    const kept = [];
    for (const f of sent) {
      const path = PathUtils.join(root, f.kept);
      kept.push({ upload: f.upload, mode: (await IOUtils.stat(path)).permissions, hash: await hex(await IOUtils.read(path)) });
    }
    // A second Work task with an attachment of its own: never the first's.
    const second = await g.newTask();
    g.showTask(second);
    await until(() => V.conv() === second && V.$("input"), "the second task");
    const pwin2 = V.pdoc().defaultView;
    const input2 = V.$("file-input");
    input2.mozSetFileArray([new pwin2.File(["other " + arg.run], "elsewhere.txt", { type: "text/plain" })]);
    input2.dispatchEvent(new pwin2.Event("change", { bubbles: true }));
    await until(() => second.draft?.attachments?.[0]?.kept, "the second task's file kept");
    V.send("Another task " + arg.run);
    await until(() => !second.busy && second.messages.some(m => m.role === "assistant"), "the second answer", 20000);
    return {
      uid: conv.uid,
      other: second.uid,
      space: rec.id,
      originals: { png: { hash: await hex(png), size: png.length }, pdf: { hash: await hex(pdf), size: pdf.length }, text: { hash: await hex(text), size: text.length } },
      kept,
      rootMode: (await IOUtils.stat(root)).permissions,
    };
  `,
    { run, pdf: pdf.toString("base64") }
  );
  ({ uid, space, other } = out);
  Object.assign(originals, out.originals);
  originals.kept = out.kept;
  originals.rootMode = out.rootMode;
  assert.equal(createHash("sha256").update(pdf).digest("hex"), originals.pdf.hash);
});

afterEach(async () => {
  for (const label of opened.splice(0)) {
    await h.call("pages.close", { space, page: label }).catch(() => {});
  }
});

after(async () => {
  await chrome(
    `const A = win.ucAgentSidebar.AgentService;
    for (const id of [arg.uid, arg.other]) {
      const conv = A.tasks.get(id);
      if (conv) A.removeTask(conv);
    }
    return true;`,
    { uid, other }
  ).catch(() => {});
  server?.closeAllConnections();
  server?.close();
  await stopSidebar();
});

test("a Work question's attachments are kept byte for byte as the user attached them, 0600 in a 0700 folder of the profile's, each by its name in the task; the prompt names every file, an image too", async () => {
  assert.equal(originals.rootMode, 0o700);
  assert.deepEqual(
    originals.kept,
    [
      { upload: "photo.png", mode: 0o600, hash: originals.png.hash },
      { upload: "doc.pdf", mode: 0o600, hash: originals.pdf.hash },
      { upload: "notes.txt", mode: 0o600, hash: originals.text.hash },
    ],
    "the PNG over 1568 px is kept as attached, not as the agent got it"
  );
  assert.ok(originals.png.size > 20000);
});

test("Upload puts the original bytes into the page's one-file input: the call returns what it uploaded, the card named the file and the page's host, and the task's ring has the ask and the upload", async () => {
  const label = await newPage("/up/inputs.html");
  const call = h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["photo.png"], timeout: 20000 });
  const seen = await answer("upload");
  const result = await call;
  assert.deepEqual(seen, { title: `Upload photo.png to ${base}?`, frame: null, files: ["photo.png"] });
  assert.deepEqual([result.uploaded, result.host], [["photo.png"], base]);
  await waitFor(async () => (await title(label)).includes("one="), "the page's change");
  assert.equal(await title(label), `U[${fileLine("one", "photo.png", "image/png", "png")}]`);
  const steps = await chrome(
    `return ChromeUtils.importESModule("chrome://userscripts/content/zenius/input/steps.sys.mjs").stepsOf(arg.space).map(s => [s.text, s.outcome]);`,
    { space }
  );
  assert.deepEqual(steps.slice(-2), [
    ['Ask to upload 1 attached file to "Passport photo"', "ok"],
    [`Upload 1 attached file to ${base}`, "ok"],
  ]);
});

test("one card lists two files for a multiple input, and Upload puts both in", async () => {
  const label = await newPage("/up/inputs.html");
  const call = h.call("page.setInputFiles", { space, page: label, target: "#many", attachments: ["doc.pdf", "notes.txt"], timeout: 20000 });
  const seen = await answer("upload");
  assert.deepEqual(seen, { title: `Upload 2 files to ${base}?`, frame: null, files: ["doc.pdf", "notes.txt"] });
  assert.deepEqual((await call).uploaded, ["doc.pdf", "notes.txt"]);
  await waitFor(async () => (await title(label)).includes("many="), "the page's change");
  assert.equal(await title(label), `U[many=${fileLine("x", "doc.pdf", "application/pdf", "pdf").slice(2)},${fileLine("x", "notes.txt", "text/plain", "text").slice(2)}]`);
});

test("only this task's attachments upload: an unknown name, another task's file and a Chat's are not found, and the error lists the task's names; a folder input, two files for a one-file input, and files with attachments are refused before any card", async () => {
  const label = await newPage("/up/inputs.html");
  const ask = (target, attachments, extra = {}) => failure(h.call("page.setInputFiles", { space, page: label, target, attachments, timeout: 1000, ...extra }));
  const unknown = await ask("#one", ["passport.jpg"]);
  assert.equal(unknown.code, "ZEN_ATTACHMENT_NOT_FOUND");
  assert.deepEqual(unknown.data.attachments, ["photo.png", "doc.pdf", "notes.txt"]);
  assert.equal((await ask("#one", ["elsewhere.txt"])).code, "ZEN_ATTACHMENT_NOT_FOUND", "another task's file");
  assert.equal((await ask("#dir", ["notes.txt"])).code, "ZEN_INVALID_ARGUMENT", "a folder input");
  assert.equal((await ask("#one", ["doc.pdf", "notes.txt"])).code, "ZEN_INVALID_ARGUMENT", "two files for a one-file input");
  const both = await failure(
    h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes.txt"], files: [{ name: "x.txt", base64: "eA==" }] })
  );
  assert.equal(both.code, "ZEN_INVALID_ARGUMENT");
  const cards = await chrome(`${SCENE} return task().messages.filter(m => m.role === "upload" && m.answer === null).length;`, { uid });
  assert.equal(cards, 0, "a refused ask left a card");
  assert.equal(await title(label), "U[]");
});

test("Don't upload refuses the call (declined) and sets nothing", async () => {
  const label = await newPage("/up/inputs.html");
  const call = failure(h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes.txt"], timeout: 20000 }));
  await answer("skip");
  const out = await call;
  assert.deepEqual([out.code, out.data?.reason], ["ZEN_UPLOAD_REFUSED", "declined"]);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await title(label), "U[]");
});

test("away: past its timeout the call says ZEN_UPLOAD_PENDING and the card stays; a second ask waits behind it; the user's later Upload uploads, and uploads.wait reports it once", async () => {
  const label = await newPage("/up/inputs.html");
  const pending = await failure(h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes.txt"], timeout: 800 }));
  assert.equal(pending.code, "ZEN_UPLOAD_PENDING");
  assert.match(pending.data.upload, /^u\d+$/);
  const second = await failure(h.call("page.setInputFiles", { space, page: label, target: "#many", attachments: ["doc.pdf"], timeout: 800 }));
  assert.deepEqual([second.code, second.data?.upload], ["ZEN_UPLOAD_PENDING", pending.data.upload]);
  // The first ask's step is ok while its card waits; the second showed no
  // card, so its step keeps why it ended.
  const asks = await chrome(
    `return ChromeUtils.importESModule("chrome://userscripts/content/zenius/input/steps.sys.mjs").stepsOf(arg.space).filter(s => s.text.startsWith("Ask to upload")).slice(-2).map(s => s.outcome);`,
    { space }
  );
  assert.deepEqual(asks, ["ok", "ZEN_UPLOAD_PENDING"]);
  const open = await h.call("uploads.wait", { space, timeout: 300 });
  assert.deepEqual([open.state, open.upload], ["open", pending.data.upload]);
  // The task needs the user, and zenius's strip says what for (the strip
  // names the one task that waits).
  const needs = await chrome(
    `${SCENE}
    const strip = await until(() => {
      const el = win.document.getElementById("zenius-agents-strip");
      return el?.getAttribute("aria-label")?.includes("upload") && el;
    }, "the strip's line");
    return { ...task().task, strip: strip.getAttribute("aria-label") };
  `,
    { uid }
  );
  assert.deepEqual([needs.state, needs.why], ["needs", "upload"]);
  assert.match(needs.strip, /^\u2068Uploads \w+\u2069 needs your OK to upload$/);
  await answer("upload");
  // No call heard the click: the chat's agent gets a turn of its own, as
  // after Resume agent, with zenius's note on what the click did.
  const woke = await chrome(
    `${SCENE}
    const conv = task();
    const note = await until(() => conv.messages.findLast(m => m.role === "user" && m.hidden && m.text.includes("pressed Upload")), "the turn's note");
    await until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant", "the turn's answer", 20000);
    return note.text;
  `,
    { uid }
  );
  assert.equal(
    woke,
    `<zenius-note>\nThe user pressed Upload on the card that asked to upload "notes.txt" to ${base}: zenius uploaded it. Read the page again and go on with the task.\n</zenius-note>`
  );
  const done = await h.call("uploads.wait", { space, timeout: 10000 });
  assert.deepEqual([done.state, done.outcome, done.files, done.upload], ["settled", "uploaded", ["notes.txt"], pending.data.upload]);
  await waitFor(async () => (await title(label)).includes("one="), "the page's change");
  assert.equal(await title(label), `U[${fileLine("one", "notes.txt", "text/plain", "text")}]`);
  assert.equal((await h.call("uploads.wait", { space, timeout: 100 })).state, "none", "the answer was reported twice");
});

test("a call stopped while it waits leaves the card open and stops listening: the user's Upload within that call's timeout gives the chat its turn, and uploads.wait reports the card once", async () => {
  const label = await newPage("/up/inputs.html");
  // A script's own connection, which ends while its call waits (20 s): the
  // runtime stops the call, as at the client's cancel.
  const script = await connect(process.env.ZENIUS_INSTANCE);
  let stopped;
  try {
    const call = failure(script.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes.txt"], timeout: 20000 }));
    await chrome(`${SCENE} await show(); await until(() => openCard(), "the card"); return true;`, { uid });
    script.close();
    stopped = await call;
  } finally {
    script.close();
  }
  assert.equal(stopped.message, "connection closed");
  const open = await h.call("uploads.wait", { space, timeout: 0 });
  assert.equal(open.state, "open", "the stop left the card open");
  // Time for the runtime to hear the close, well within the call's 20 s.
  await new Promise(resolve => setTimeout(resolve, 1500));
  // The chat's notes so far: an earlier test's click left one of the same words.
  const NOTES = `const notes = () => task().messages.filter(m => m.role === "user" && m.hidden && m.text.includes("pressed Upload"));`;
  const before = await chrome(`${SCENE}${NOTES} return notes().length;`, { uid });
  await answer("upload");
  // No call waits now, so none heard the click: the chat's agent gets its
  // turn, as after a call's ZEN_UPLOAD_PENDING.
  const woke = await chrome(
    `${SCENE}${NOTES}
    await until(() => notes().length > arg.before, "the turn's note");
    await until(() => !task().busy && task().messages.at(-1)?.role === "assistant", "the turn's answer", 20000);
    return notes().at(-1).text;
  `,
    { uid, before }
  );
  assert.equal(
    woke,
    `<zenius-note>\nThe user pressed Upload on the card that asked to upload "notes.txt" to ${base}: zenius uploaded it. Read the page again and go on with the task.\n</zenius-note>`
  );
  const done = await h.call("uploads.wait", { space, timeout: 10000 });
  assert.deepEqual([done.state, done.outcome, done.files, done.upload], ["settled", "uploaded", ["notes.txt"], open.upload]);
  assert.equal((await h.call("uploads.wait", { space, timeout: 100 })).state, "none", "the answer was reported twice");
  await waitFor(async () => (await title(label)).includes("one="), "the page's change");
  assert.equal(await title(label), `U[${fileLine("one", "notes.txt", "text/plain", "text")}]`);
});

test("between the ask and the click: a navigation settles the card (page_changed), a closed tab too (closed), and nothing is set", async () => {
  const label = await newPage("/up/inputs.html");
  const moved = failure(h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes.txt"], timeout: 20000 }));
  await chrome(`${SCENE} await show(); await until(() => openCard(), "the card"); return true;`, { uid });
  await h.call("page.goto", { space, page: label, url: `${base}/up/inputs.html?again` });
  const out = await moved;
  assert.deepEqual([out.code, out.data?.reason], ["ZEN_UPLOAD_REFUSED", "page_changed"]);
  assert.equal(await title(label), "U[]");
  const label2 = await newPage("/up/inputs.html");
  const closed = failure(h.call("page.setInputFiles", { space, page: label2, target: "#one", attachments: ["notes.txt"], timeout: 20000 }));
  await chrome(`${SCENE} await show(); await until(() => openCard(), "the card"); return true;`, { uid });
  await h.call("pages.close", { space, page: label2 });
  const gone = await closed;
  assert.deepEqual([gone.code, gone.data?.reason], ["ZEN_UPLOAD_REFUSED", "closed"]);
  const lines = await chrome(`${SCENE} return task().messages.filter(m => m.role === "upload").slice(-2).map(m => [m.answer, m.why]);`, { uid });
  assert.deepEqual(lines, [
    ["cancelled", "page_changed"],
    ["cancelled", "closed"],
  ]);
});

test("a page where the agent's own code ran takes no attachment until it loads again (page_code); after the reload it asks as usual", async () => {
  const label = await newPage("/up/inputs.html");
  await h.call("page.evaluate", { space, page: label, fn: "1 + 1", isFunction: false });
  const refused = await failure(h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes.txt"], timeout: 1000 }));
  assert.deepEqual([refused.code, refused.data?.reason], ["ZEN_UPLOAD_REFUSED", "page_code"]);
  assert.match(refused.message, /reload the page/i);
  await h.call("page.reload", { space, page: label });
  const call = h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes.txt"], timeout: 20000 });
  await answer("upload");
  assert.deepEqual((await call).uploaded, ["notes.txt"]);
});

test("the agent's code in the page between the ask and the click: the click uploads nothing (page_code)", async () => {
  const label = await newPage("/up/inputs.html");
  const pending = await failure(h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes.txt"], timeout: 500 }));
  assert.equal(pending.code, "ZEN_UPLOAD_PENDING");
  await h.call("page.evaluate", { space, page: label, fn: "2 + 2", isFunction: false });
  await answer("upload");
  const done = await h.call("uploads.wait", { space, timeout: 10000 });
  assert.deepEqual([done.state, done.outcome], ["settled", "page_code"]);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await title(label), "U[]");
});

test("a file chooser the page opened takes attachments by the same card: Upload answers it with the original bytes", async () => {
  const label = await newPage("/up/inputs.html");
  const opened = h.call("page.waitForEvent", { space, page: label, event: "filechooser", options: { timeout: 10000 } });
  await h.call("page.click", { space, page: label, target: "#pick", options: {} });
  const chooser = await opened;
  const id = chooser?.chooser ?? chooser?.id;
  const call = h.call("filechooser.setFiles", { chooser: id, attachments: ["doc.pdf"], timeout: 20000 });
  const seen = await answer("upload");
  assert.deepEqual(seen.files, ["doc.pdf"]);
  assert.deepEqual((await call).uploaded, ["doc.pdf"]);
  await waitFor(async () => (await title(label)).includes("hidden="), "the page's change");
  assert.equal(await title(label), `U[${fileLine("hidden", "doc.pdf", "application/pdf", "pdf")}]`);
});

test("a chooser's card outlives the script that asked: the end of its connection leaves the card and the chooser open, and Upload answers it; Don't upload cancels the chooser, and the page hears cancel", async () => {
  // A script of its own, whose connection ends with the card still open.
  const script = await connect(process.env.ZENIUS_INSTANCE);
  const label = await newPage("/up/inputs.html");
  let pending;
  try {
    const opened = script.call("page.waitForEvent", { space, page: label, event: "filechooser", options: { timeout: 10000 } });
    await script.call("page.click", { space, page: label, target: "#pick", options: {} });
    const chooser = await opened;
    pending = await failure(script.call("filechooser.setFiles", { chooser: chooser?.chooser ?? chooser?.id, attachments: ["notes.txt"], timeout: 500 }));
  } finally {
    script.close();
  }
  assert.equal(pending.code, "ZEN_UPLOAD_PENDING");
  // Time for the runtime to hear the close, which cancels a chooser the
  // script took and no card holds.
  await new Promise(resolve => setTimeout(resolve, 1500));
  const open = await h.call("uploads.wait", { space, upload: pending.data.upload, timeout: 0 });
  assert.equal(open.state, "open");
  assert.equal(await title(label), "U[]", "the page heard no cancel");
  const waited = h.call("uploads.wait", { space, upload: pending.data.upload, timeout: 20000 });
  await answer("upload");
  const done = await waited;
  assert.deepEqual([done.state, done.outcome], ["settled", "uploaded"]);
  await waitFor(async () => (await title(label)).includes("hidden="), "the page's change");
  assert.equal(await title(label), `U[${fileLine("hidden", "notes.txt", "text/plain", "text")}]`);

  // Don't upload: the card cancels its chooser, and a later answer hears why.
  const again = await newPage("/up/inputs.html");
  const opened = h.call("page.waitForEvent", { space, page: again, event: "filechooser", options: { timeout: 10000 } });
  await h.call("page.click", { space, page: again, target: "#pick", options: {} });
  const chooser = await opened;
  const id = chooser?.chooser ?? chooser?.id;
  const call = failure(h.call("filechooser.setFiles", { chooser: id, attachments: ["notes.txt"], timeout: 20000 }));
  await answer("skip");
  const declined = await call;
  assert.deepEqual([declined.code, declined.data?.reason], ["ZEN_UPLOAD_REFUSED", "declined"]);
  await waitFor(async () => (await title(again)) === "U[hidden=cancel]", "the page's cancel");
  const late = await failure(h.call("filechooser.setFiles", { chooser: id, files: [] }));
  assert.match(late.message ?? "", /cancelled when its upload card settled with nothing uploaded/);
});

test("an input in a frame of another site: the card names the frame's host and the tab's, and the file goes into the frame's input", async () => {
  const label = await newPage("/up/framed.html");
  const call = h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes.txt"], timeout: 20000 });
  const seen = await answer("upload");
  assert.deepEqual([seen.title, seen.frame], [`Upload notes.txt to ${cross}?`, `In a frame on ${base}`]);
  assert.deepEqual((await call).uploaded, ["notes.txt"]);
  await waitFor(async () => (await title(label)).includes("one="), "the frame's change");
  assert.equal(await title(label), `TU[${fileLine("one", "notes.txt", "text/plain", "text")}]`);
});

test("between the ask and the click: the frame's reload settles its card (page_changed); an input the page replaced takes nothing at the click (page_changed); a chooser the hand-off cancelled settles its card (chooser_gone)", async () => {
  // The frame's own page loads again: its card settles at once.
  const framed = await newPage("/up/framed.html");
  const first = await failure(h.call("page.setInputFiles", { space, page: framed, target: "#one", attachments: ["notes.txt"], timeout: 500 }));
  assert.equal(first.code, "ZEN_UPLOAD_PENDING");
  await h.call("page.click", { space, page: framed, target: "#reframe", options: {} });
  const reloaded = await h.call("uploads.wait", { space, upload: first.data.upload, timeout: 10000 });
  assert.deepEqual([reloaded.state, reloaded.outcome], ["settled", "page_changed"]);

  // The page swaps the input for a new one: the click finds the asked one gone.
  const label = await newPage("/up/inputs.html");
  const second = await failure(h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes.txt"], timeout: 500 }));
  assert.equal(second.code, "ZEN_UPLOAD_PENDING");
  await h.call("page.click", { space, page: label, target: "#swap", options: {} });
  const waited = h.call("uploads.wait", { space, upload: second.data.upload, timeout: 20000 });
  await answer("upload");
  const swapped = await waited;
  assert.deepEqual([swapped.state, swapped.outcome], ["settled", "page_changed"]);
  assert.equal(await title(label), "U[]");

  // The hand-off cancels the page's chooser, as the user's Cancel would.
  const picking = await newPage("/up/inputs.html");
  const opened = h.call("page.waitForEvent", { space, page: picking, event: "filechooser", options: { timeout: 10000 } });
  await h.call("page.click", { space, page: picking, target: "#pick", options: {} });
  const chooser = await opened;
  const third = await failure(h.call("filechooser.setFiles", { chooser: chooser?.chooser ?? chooser?.id, attachments: ["notes.txt"], timeout: 500 }));
  assert.equal(third.code, "ZEN_UPLOAD_PENDING");
  await h.call("spaces.handOff", { space });
  const gone = await h.call("uploads.wait", { space, upload: third.data.upload, timeout: 10000 });
  assert.deepEqual([gone.state, gone.outcome], ["settled", "chooser_gone"]);
  // The user's Resume agent: the task is the agent's again for what follows.
  await chrome(
    `${SCENE}
    const UI = ChromeUtils.importESModule("chrome://userscripts/content/zenius/ui/index.sys.mjs").ZeniusUI;
    await UI.handBackByUser(A.zenius().spaces.peek(arg.space));
    await until(() => !task().busy && A.zenius().spaces.peek(arg.space).ownership === "agent", "the task back", 20000);
    return true;
  `,
    { uid, space }
  );
});

test("the next start's sweep removes what an earlier run left in the store, and spares the files this run keeps", async () => {
  const out = await chrome(
    `
    const { keptTestHooks, keptRoot } = ChromeUtils.importESModule("chrome://userscripts/content/agent-sidebar/attached.sys.mjs");
    const root = keptRoot();
    const left = PathUtils.join(root, "leftover-" + arg.run);
    await IOUtils.writeUTF8(left, "left by a crash", { mode: "create" });
    const A = win.ucAgentSidebar.AgentService;
    const ours = A.tasks.get(arg.uid).messages.find(m => m.role === "user").attachments.map(f => PathUtils.join(root, f.kept));
    await keptTestHooks.sweep();
    const stays = [];
    for (const path of ours) stays.push(await IOUtils.exists(path));
    return { left: await IOUtils.exists(left), stays };
  `,
    { uid, run }
  );
  assert.deepEqual(out, { left: false, stays: [true, true, true] });
});

test("a second notes.txt in the task is notes (2).txt to the agent and on the card, and the page gets it under the user's own name, with its own bytes", async () => {
  const second = await chrome(
    `${SCENE}
    await show();
    const conv = task();
    const pwin = V.pdoc().defaultView;
    const input = V.$("file-input");
    const bytes = new TextEncoder().encode("second notes " + arg.run);
    input.mozSetFileArray([new pwin.File([bytes], "notes.txt", { type: "text/plain" })]);
    input.dispatchEvent(new pwin.Event("change", { bubbles: true }));
    await until(() => conv.draft?.attachments?.[0]?.kept && conv.draft.attachments[0].state === "ready", "the file kept");
    V.send("More notes " + arg.run);
    await until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant", "the answer", 20000);
    const file = conv.messages.filter(m => m.role === "user" && !m.hidden).at(-1).attachments[0];
    return { name: file.name, upload: file.upload, size: bytes.length, hash: await hex(bytes) };
  `,
    { uid, run }
  );
  assert.deepEqual([second.name, second.upload], ["notes.txt", "notes (2).txt"]);
  const label = await newPage("/up/inputs.html");
  const call = h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes (2).txt"], timeout: 20000 });
  const seen = await answer("upload");
  assert.deepEqual(seen.files, ["notes (2).txt"]);
  assert.deepEqual((await call).uploaded, ["notes (2).txt"]);
  await waitFor(async () => (await title(label)).includes("one="), "the page's change");
  assert.equal(await title(label), `U[one=notes.txt|${second.size}|text/plain|${second.hash}]`);
});

test("a file the user takes off the draft, and a queued message they remove, drop the bytes kept for an upload; a sent question's stay", async () => {
  const out = await chrome(
    `${SCENE}
    await show();
    const conv = task();
    const root = PathUtils.join(PathUtils.profileDir, "zenius-attachments");
    const exists = id => IOUtils.exists(PathUtils.join(root, id));
    const gone = async id => {
      for (let i = 0; i < 50 && (await exists(id)); i++) await S.sleep(100);
      return !(await exists(id));
    };
    const attach = name => {
      const pwin = V.pdoc().defaultView;
      const input = V.$("file-input");
      input.mozSetFileArray([new pwin.File([name + " " + arg.run], name, { type: "text/plain" })]);
      input.dispatchEvent(new pwin.Event("change", { bubbles: true }));
      return until(() => conv.draft?.attachments?.find(f => f.name === name && f.state === "ready" && f.kept), name + " kept");
    };
    // Off the draft, by its chip's ✕.
    const off = (await attach("draft.txt")).kept;
    const draft = { kept: await exists(off) };
    [...V.pdoc().querySelectorAll("#attachments .remove")].find(b => b.parentElement.textContent.includes("draft.txt")).click();
    draft.gone = await gone(off);
    // Queued while a turn runs, then taken out by its row's ✕.
    V.send("SLOW queue " + arg.run);
    await until(() => conv.busy, "the turn");
    const queued = (await attach("queued.txt")).kept;
    V.send("later " + arg.run);
    await until(() => conv.queue.length === 1, "the queued message");
    const queue = { kept: await exists(queued) };
    // The row's ✕ (Steer is its pill, Edit its pencil).
    (await until(() => V.pdoc().querySelector("#queue li button.remove"), "the row's remove")).click();
    queue.gone = await gone(queued);
    await until(() => !conv.busy, "the turn's end", 20000);
    const sent = [];
    for (const f of conv.messages.find(m => m.role === "user").attachments) sent.push(await exists(f.kept));
    return { draft, queue, sent, asked: conv.messages.filter(m => m.role === "user" && !m.hidden).map(m => m.text).slice(-1) };
  `,
    { uid, run }
  );
  assert.deepEqual(out.draft, { kept: true, gone: true }, "the draft's file");
  assert.deepEqual(out.queue, { kept: true, gone: true }, "the queued message's file");
  assert.deepEqual(out.sent, [true, true, true], "the first question's files");
  assert.deepEqual(out.asked, [`SLOW queue ${run}`], "the removed message never went");
});

test("a queued message's Edit keeps the bytes its file kept for an upload: back in the box, then sent again, it's the same file, which a script uploads by its name", async () => {
  const out = await chrome(
    `${SCENE}
    await show();
    const conv = task();
    const root = PathUtils.join(PathUtils.profileDir, "zenius-attachments");
    const stored = async id => ((await IOUtils.exists(PathUtils.join(root, id))) ? hex(await IOUtils.read(PathUtils.join(root, id))) : null);
    const bytes = new TextEncoder().encode("taken back " + arg.run);
    V.send("SLOW edit " + arg.run);
    await until(() => conv.busy, "the turn");
    const pwin = V.pdoc().defaultView;
    const input = V.$("file-input");
    input.mozSetFileArray([new pwin.File([bytes], "back.txt", { type: "text/plain" })]);
    input.dispatchEvent(new pwin.Event("change", { bubbles: true }));
    const { kept } = await until(() => conv.draft?.attachments?.find(f => f.name === "back.txt" && f.state === "ready" && f.kept), "the file kept");
    V.send("later " + arg.run);
    await until(() => conv.queue.length === 1 && !conv.draft, "the queued message");
    (await until(() => V.pdoc().querySelector("#queue li button.edit"), "the row's Edit")).click();
    const box = { text: V.$("input").value, files: (conv.draft?.attachments ?? []).map(f => [f.name, f.state, f.kept === kept]), queue: conv.queue.length };
    // Longer than a drop of its bytes takes (the test before this one).
    await S.sleep(500);
    box.stored = await stored(kept);
    await until(() => !conv.busy, "the turn's end", 20000);
    V.send("now " + arg.run);
    await until(() => !conv.busy && conv.messages.at(-1)?.role === "assistant" && conv.messages.findLast(m => m.role === "user").text === "now " + arg.run, "the answer", 20000);
    const file = conv.messages.findLast(m => m.role === "user").attachments[0];
    return { box, sent: [file.name, file.upload, file.kept === kept], stored: await stored(kept), size: bytes.length, hash: await hex(bytes) };
  `,
    { uid, run }
  );
  assert.deepEqual(out.box, { text: `later ${run}`, files: [["back.txt", "ready", true]], queue: 0, stored: out.hash }, "back in the box, its bytes still kept");
  assert.deepEqual([out.sent, out.stored], [["back.txt", "back.txt", true], out.hash], "and in the question it goes with");
  const label = await newPage("/up/inputs.html");
  const call = h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["back.txt"], timeout: 20000 });
  assert.deepEqual((await answer("upload")).files, ["back.txt"]);
  assert.deepEqual((await call).uploaded, ["back.txt"]);
  await waitFor(async () => (await title(label)).includes("one="), "the page's change");
  assert.equal(await title(label), `U[one=back.txt|${out.size}|text/plain|${out.hash}]`);
});

test("a Chat's file, and the names a task carries from its chat by Continue in Work, are no task's attachments: not found, and the Chat kept no bytes", async () => {
  const out = await chrome(
    `${SCENE}
    await S.openPanel();
    const system = Services.scriptSecurityManager.getSystemPrincipal();
    const tab = win.gBrowser.addTab(arg.url, { triggeringPrincipal: system });
    win.gBrowser.selectedTab = tab;
    await until(() => tab.linkedBrowser.currentURI.spec === arg.url && !tab.hasAttribute("busy"), "the chat's page");
    g.setMode("chat");
    const chat = g.conversationFor(tab);
    const file = { name: "chat-notes.txt", kind: "text", info: "1 KB", uri: "attachment:chat-notes.txt", text: "chat notes " + arg.run, truncated: false };
    g.submit(chat, { question: "Read my notes " + arg.run, selection: "", attachments: [file] }).catch(() => {});
    await until(() => !chat.busy && chat.messages.some(m => m.role === "assistant"), "the chat's answer", 20000);
    const work = A.createTask({ source: "new" });
    A.continueInWork(work, chat);
    await until(() => !work.busy && work.messages.some(m => m.role === "assistant"), "the task's answer", 20000);
    const rec = await A.zenius().spaces.create({ name: "Carried " + arg.run, source: { sidebar: work.uid } });
    A.linkZen(work, rec);
    const first = work.messages.find(m => m.role === "user");
    return {
      work: work.uid,
      space: rec.id,
      carries: JSON.stringify(first.carried ?? null).includes("chat-notes.txt"),
      chatKept: chat.messages.find(m => m.role === "user").attachments.map(f => f.kept ?? null),
      chatTab: g.chatOfTab(tab) === chat,
    };
  `,
    { run, url: `${base}/up/inputs.html` }
  );
  let label = null;
  try {
    assert.equal(out.carries, true, "the task's first question carries the chat, its file's name with it");
    assert.deepEqual(out.chatKept, [null], "a Chat's file keeps no bytes");
    ({ label } = await h.call("pages.new", { space: out.space, url: `${base}/up/inputs.html` }));
    const missing = await failure(h.call("page.setInputFiles", { space: out.space, page: label, target: "#one", attachments: ["chat-notes.txt"], timeout: 1000 }));
    assert.equal(missing.code, "ZEN_ATTACHMENT_NOT_FOUND");
    assert.deepEqual(missing.data.attachments, [], "the task's own questions attached nothing");
    assert.equal(await title(label).catch(() => "U[]"), "U[]");
  } finally {
    await chrome(
      `${SCENE}
      const work = A.tasks.get(arg.work);
      const rec = A.zenius().spaces.peek(arg.space);
      for (const tab of rec ? A.zenius().pages.tabsOf(rec) : []) win.gBrowser.removeTab(tab, { animate: false });
      if (work) A.removeTask(work);
      for (const tab of [...win.gBrowser.tabs]) {
        if (tab.linkedBrowser.currentURI.spec === arg.url && !A.zenius().pages.forBrowser(tab.linkedBrowser)) win.gBrowser.removeTab(tab, { animate: false });
      }
      g.setMode("work");
      return true;
    `,
      { work: out.work, space: out.space, url: `${base}/up/inputs.html` }
    ).catch(() => {});
  }
});

test("archiving a task drops the bytes its questions kept, and leaves another task's", async () => {
  const out = await chrome(
    `
    const A = win.ucAgentSidebar.AgentService;
    const root = PathUtils.join(PathUtils.profileDir, "zenius-attachments");
    const keptOf = conv => conv.messages.filter(m => m.role === "user").flatMap(m => m.attachments ?? []).map(f => PathUtils.join(root, f.kept));
    const other = A.tasks.get(arg.other);
    const mine = A.tasks.get(arg.uid);
    const theirs = keptOf(other);
    const ours = keptOf(mine);
    const before = [];
    for (const path of theirs) before.push(await IOUtils.exists(path));
    A.archiveTask(other);
    const gone = async path => {
      for (let i = 0; i < 50 && (await IOUtils.exists(path)); i++) await new Promise(r => win.setTimeout(r, 100));
      return !(await IOUtils.exists(path));
    };
    const after = [];
    for (const path of theirs) after.push(await gone(path));
    const stays = [];
    for (const path of ours) stays.push(await IOUtils.exists(path));
    return { before, after, stays };
  `,
    { uid, other }
  );
  assert.deepEqual(out, { before: [true], after: [true], stays: [true, true, true, true, true] });
});

test("the task's end settles an open card (ended) and drops the bytes its questions kept", async () => {
  const label = await newPage("/up/inputs.html");
  const pending = await failure(h.call("page.setInputFiles", { space, page: label, target: "#one", attachments: ["notes.txt"], timeout: 500 }));
  assert.equal(pending.code, "ZEN_UPLOAD_PENDING");
  // The tabs stay, so the end itself settles the card: a finish that closes
  // the tab first settles it as closed.
  await h.call("spaces.finish", { space, keep: "all" });
  const out = await chrome(
    `${SCENE}
    await until(() => !A.openUpload(task()), "the card to settle");
    const card = task().messages.findLast(m => m.role === "upload");
    const root = PathUtils.join(PathUtils.profileDir, "zenius-attachments");
    const kept = [];
    for (const m of task().messages.filter(m => m.role === "user")) {
      for (const f of m.attachments ?? []) kept.push(await IOUtils.exists(PathUtils.join(root, f.kept)));
    }
    // The kept tabs are the user's now: closed here, as the user would.
    const rec = A.zenius().spaces.peek(arg.space);
    for (const tab of rec ? A.zenius().pages.tabsOf(rec) : []) win.gBrowser.removeTab(tab, { animate: false });
    return { card: [card.answer, card.why], kept };
  `,
    { uid, space }
  );
  assert.deepEqual(out.card, ["cancelled", "ended"]);
  assert.deepEqual(out.kept, [false, false, false, false, false], "the first question's three, the second's, and the one taken back and sent again");
  // An ended task has no card to wait on.
  const after = await failure(h.call("uploads.wait", { space, timeout: 100 }));
  assert.equal(after.code, "ZEN_TASK_SPACE_NOT_FOUND");
});

/** Polls `fn` until it's true, for at most 5 s. */
async function waitFor(fn, what) {
  const end = Date.now() + 5000;
  for (;;) {
    if (await fn()) {
      return;
    }
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
